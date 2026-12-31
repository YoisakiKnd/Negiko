//! Persistent local Studio DAGs. Only the scheduler owns task runtime fields.
use crate::{
    NodeHandle, Op, Origin, Packet,
    cli_host::Launch,
    config::NodeConfig,
    engine_load, engine_save,
    git_ops::{self, git},
};
use anyhow::{Context, Result, bail, ensure};
use futures_util::TryStreamExt;
use negiko_llm::{LlmRequest, TurnTarget};
use negiko_protocol::{
    CanonicalMessage, CanonicalThread, ContentBlock, MissionBoard as Board,
    MissionStatus as Status, MissionTask as Task, MissionTaskStatus as State, PromptDelivery, Role,
    UnifiedEvent as Event,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};
use tokio::time::timeout;
use uuid::Uuid;

#[derive(Clone, Serialize, Deserialize)]
struct Record {
    #[serde(flatten)]
    board: Board,
    // Keep exact dependency commits even after removing a merged worktree.
    #[serde(default)]
    bases: HashMap<String, String>,
    #[serde(default)]
    tips: HashMap<String, String>,
}

pub(super) struct Missions {
    path: Option<PathBuf>,
    records: Mutex<Vec<Record>>,
    // Serialize destructive Git operations against operator edits and starts.
    controls: tokio::sync::Mutex<()>,
}

fn now() -> u64 {
    chrono::Utc::now().timestamp_millis() as u64
}
fn busy(task: &Task) -> bool {
    matches!(task.status, State::Running | State::Verifying)
}
fn idle(board: &Board) -> Result<()> {
    ensure!(
        board.status != Status::Running && !board.tasks.iter().any(busy),
        "pause and wait for running tasks first"
    );
    Ok(())
}
fn task_mut<'a>(board: &'a mut Board, id: &str) -> Result<&'a mut Task> {
    board
        .tasks
        .iter_mut()
        .find(|t| t.id == id)
        .context("unknown mission task")
}
fn validate(tasks: &[Task]) -> Result<()> {
    ensure!(tasks.len() <= 256, "too many mission tasks");
    let mut ids = HashSet::new();
    for t in tasks {
        ensure!(
            !t.id.trim().is_empty() && ids.insert(&t.id),
            "missing or duplicate task ID"
        );
        ensure!(
            !t.agent.trim().is_empty() && !t.prompt.trim().is_empty(),
            "missing task prompt or agent"
        );
    }
    ensure!(
        tasks
            .iter()
            .flat_map(|t| &t.depends_on)
            .all(|d| ids.contains(d)),
        "unknown dependency"
    );
    // Kahn's algorithm; the graph is small and bounded, no recursion needed.
    while !ids.is_empty() {
        let before = ids.len();
        for t in tasks {
            if !t.depends_on.iter().any(|d| ids.contains(d)) {
                ids.remove(&t.id);
            }
        }
        ensure!(ids.len() < before, "mission dependency cycle");
    }
    Ok(())
}

impl Missions {
    pub(super) fn load(config: &NodeConfig) -> Result<Self> {
        let path = config
            .paths
            .as_ref()
            .map(|p| p.directory.join("missions.json"));
        let mut records: Vec<Record> = engine_load(path.as_deref())?;
        for r in &mut records {
            validate(&r.board.tasks)?;
            r.board.max_parallel = r.board.max_parallel.clamp(1, 6);
            if r.board.status == Status::Running {
                r.board.status = Status::Paused;
            }
            for task in &mut r.board.tasks {
                if busy(task) {
                    task.status = State::Failed;
                    task.error = Some("Node restarted; retry this task".into());
                }
            }
        }
        Ok(Self {
            path,
            records: Mutex::new(records),
            controls: Default::default(),
        })
    }
    fn list(&self, workspace: Option<&str>) -> Op {
        let mut missions: Vec<_> = self
            .records
            .lock()
            .unwrap()
            .iter()
            .filter(|r| workspace.is_none_or(|w| w == r.board.workspace_dir))
            .map(|r| r.board.clone())
            .collect();
        missions.sort_by_key(|b| std::cmp::Reverse(b.updated_at_ms));
        Op::MissionsEntries { missions }
    }
    fn get(&self, id: &str) -> Result<Record> {
        self.records
            .lock()
            .unwrap()
            .iter()
            .find(|r| r.board.id == id)
            .cloned()
            .context("unknown mission")
    }
}

fn updated(board: Board) -> Op {
    Op::MissionsUpdated {
        mission: Box::new(board),
    }
}

impl NodeHandle {
    // Publish in the same order as durable writes. No process or network wait
    // under the records lock, and no client-supplied worktree paths are trusted.
    fn change(
        &self,
        id: &str,
        new: Option<Board>,
        edit: impl FnOnce(&mut Record) -> Result<()>,
    ) -> Result<Record> {
        let store = &self.0.missions;
        let mut records = store.records.lock().unwrap();
        let index = records.iter().position(|r| r.board.id == id);
        let mut record = match index {
            Some(i) => records[i].clone(),
            None => Record {
                board: new.context("unknown mission")?,
                bases: HashMap::new(),
                tips: HashMap::new(),
            },
        };
        edit(&mut record)?;
        record.board.updated_at_ms = now();
        let mut next: Vec<_> = records.iter().collect();
        if let Some(i) = index {
            next[i] = &record;
        } else {
            next.push(&record);
        }
        engine_save(store.path.as_deref(), &next)?;
        if let Some(i) = index {
            records[i] = record.clone();
        } else {
            records.push(record.clone());
        }
        self.0.bus.scoped(Origin::Local).emit(
            id,
            Op::MissionsEvent {
                mission: Box::new(record.board.clone()),
            },
        );
        Ok(record)
    }

    fn save_board(&self, mut board: Board) -> Result<Op> {
        board.workspace_dir = self
            .cwd(&board.workspace_dir)?
            .to_string_lossy()
            .into_owned();
        if board.id.trim().is_empty() {
            board.id = Uuid::new_v4().to_string();
        }
        if let Some(base) = &board.base_branch {
            git_ops::validate_git_ref(base)?;
        }
        board.max_parallel = board.max_parallel.clamp(1, 6);
        validate(&board.tasks)?;
        let id = board.id.clone();
        let empty = Board {
            tasks: vec![],
            created_at_ms: now(),
            status: Status::Draft,
            ..board.clone()
        };
        let record = self.change(&id, Some(empty), |r| {
            let old = &r.board;
            idle(old)?;
            board.created_at_ms = old.created_at_ms;
            board.status = old.status;
            for prev in &old.tasks {
                if prev.worktree_path.is_some() {
                    ensure!(
                        board.workspace_dir == old.workspace_dir
                            && board.base_branch == old.base_branch
                            && board
                                .tasks
                                .iter()
                                .any(|t| t.id == prev.id && t.isolate_worktree),
                        "cannot detach an owned worktree"
                    );
                }
            }
            for task in &mut board.tasks {
                let mut clean = fresh_task(
                    &task.id,
                    &task.title,
                    &task.prompt,
                    &task.agent,
                    task.depends_on.clone(),
                );
                clean.isolate_worktree = task.isolate_worktree;
                clean.verify_command = task.verify_command.clone();
                if let Some(prev) = old.tasks.iter().find(|p| p.id == task.id) {
                    if matches!(prev.status, State::Review | State::Merged) {
                        ensure!(
                            prev.prompt == task.prompt
                                && prev.depends_on == task.depends_on
                                && prev.verify_command == task.verify_command
                                && prev.isolate_worktree == task.isolate_worktree,
                            "cannot edit completed task inputs"
                        );
                    }
                    clean = Task {
                        title: clean.title,
                        prompt: clean.prompt,
                        agent: clean.agent,
                        depends_on: clean.depends_on,
                        isolate_worktree: clean.isolate_worktree,
                        verify_command: clean.verify_command,
                        ..prev.clone()
                    };
                }
                *task = clean;
            }
            if board.status == Status::Completed
                && board.tasks.iter().any(|t| t.status == State::Pending)
            {
                board.status = Status::Draft;
            }
            r.bases
                .retain(|id, _| board.tasks.iter().any(|t| &t.id == id));
            r.tips
                .retain(|id, _| board.tasks.iter().any(|t| &t.id == id));
            r.board = board;
            Ok(())
        })?;
        Ok(updated(record.board))
    }

    pub(super) async fn mission_request(&self, op: Op) -> Result<Op> {
        let store = &self.0.missions;
        let op = match op {
            Op::MissionsList { workspace_dir } => {
                let path = workspace_dir.as_deref().map(|s| self.cwd(s)).transpose()?;
                return Ok(store.list(path.as_deref().and_then(Path::to_str)));
            }
            Op::MissionsPlanAi {
                workspace_dir,
                goal,
                provider_id,
                model,
                preferred_agents,
            } => {
                self.cwd(&workspace_dir)?;
                ensure!(!goal.trim().is_empty(), "empty goal");
                let board = self
                    .plan(workspace_dir, goal, provider_id, model, preferred_agents)
                    .await;
                Op::MissionsUpsert {
                    mission: Box::new(board),
                }
            }
            other => other,
        };
        let _guard = store.controls.lock().await;
        match op {
            Op::MissionsUpsert { mission } => self.save_board(*mission),
            Op::MissionsDelete {
                mission_id,
                cleanup_worktrees,
            } => {
                let record = store.get(&mission_id)?;
                idle(&record.board)?;
                if cleanup_worktrees {
                    for task in &record.board.tasks {
                        if let Some(path) = &task.worktree_path
                            && Path::new(path).try_exists()?
                        {
                            self.check_tree(task).await?;
                            self.worktree_remove(
                                Origin::Local,
                                &record.board.workspace_dir,
                                path.clone(),
                                false,
                            )
                            .await?;
                        }
                    }
                }
                {
                    let mut records = store.records.lock().unwrap();
                    let next: Vec<_> = records
                        .iter()
                        .filter(|r| r.board.id != mission_id)
                        .collect();
                    engine_save(store.path.as_deref(), &next)?;
                    records.retain(|r| r.board.id != mission_id);
                }
                Ok(store.list(None))
            }
            Op::MissionsPause { mission_id } => Ok(updated(
                self.change(&mission_id, None, |r| {
                    ensure!(r.board.status == Status::Running, "mission is not running");
                    r.board.status = Status::Paused;
                    Ok(())
                })?
                .board,
            )),
            Op::MissionsStart { mission_id } => self.drive(&mission_id, |r| {
                ensure!(!r.board.tasks.is_empty(), "mission has no tasks");
                ensure!(
                    matches!(
                        r.board.status,
                        Status::Draft | Status::Paused | Status::Failed
                    ),
                    "mission already running or completed"
                );
                self.cwd(&r.board.workspace_dir)?;
                r.board.status = Status::Running;
                Ok(())
            }),
            Op::MissionsTaskRetry {
                mission_id,
                task_id,
            } => self.drive(&mission_id, |r| {
                let task = task_mut(&mut r.board, &task_id)?;
                ensure!(
                    task.status == State::Failed,
                    "only failed tasks can be retried"
                );
                task.status = State::Pending;
                for t in &mut r.board.tasks {
                    if t.status == State::Skipped {
                        t.status = State::Pending;
                    }
                }
                r.board.status = Status::Running;
                Ok(())
            }),
            Op::MissionsTaskMerge {
                mission_id,
                task_id,
                remove_worktree,
            } => {
                let mut r = store.get(&mission_id)?;
                idle(&r.board)?;
                let cwd = self.cwd(&r.board.workspace_dir)?;
                if let Some(branch) = &r.board.base_branch {
                    ensure!(
                        git_text(&cwd, &["branch", "--show-current"]).await? == *branch,
                        "check out the mission base branch before merging"
                    );
                }
                let task = task_mut(&mut r.board, &task_id)?;
                ensure!(task.status == State::Review, "task is not ready for review");
                let tree = self.check_tree(task).await?;
                ensure!(
                    r.tips.get(&task_id) == Some(&head(&tree).await?),
                    "worktree commit changed since review"
                );
                self.worktree_merge(
                    Origin::Local,
                    &r.board.workspace_dir,
                    tree.to_string_lossy().into_owned(),
                    remove_worktree,
                )
                .await?;
                Ok(updated(
                    self.change(&mission_id, None, |r| {
                        let task = task_mut(&mut r.board, &task_id)?;
                        task.status = State::Merged;
                        if remove_worktree {
                            task.worktree_path = None;
                        }
                        Ok(())
                    })?
                    .board,
                ))
            }
            _ => bail!("invalid mission operation"),
        }
    }
}

// Reserve slots and persist Running atomically. Pause drains reserved slots but
// never starts a successor. Review (not merge into the user's checkout) unlocks
// dependencies; isolated children integrate the pinned parent commits locally.
fn reserve(board: &mut Board) -> Vec<usize> {
    if board.status != Status::Running {
        return vec![];
    }
    let done: HashSet<_> = board
        .tasks
        .iter()
        .filter(|t| matches!(t.status, State::Review | State::Merged))
        .map(|t| t.id.clone())
        .collect();
    let mut used = board.tasks.iter().filter(|t| busy(t)).count();
    let mut shared = board.tasks.iter().any(|t| busy(t) && !t.isolate_worktree);
    let mut jobs = vec![];
    for (i, t) in board.tasks.iter_mut().enumerate() {
        if !matches!(t.status, State::Pending | State::Ready)
            || !t.depends_on.iter().all(|id| done.contains(id))
        {
            continue;
        }
        t.status = State::Ready;
        if used >= board.max_parallel as usize || (!t.isolate_worktree && shared) {
            continue;
        }
        used += 1;
        shared |= !t.isolate_worktree;
        t.status = State::Running;
        t.session_id = None;
        t.error = None;
        t.summary_text.clear();
        t.verify_passed = None;
        t.verify_output.clear();
        t.changed_files.clear();
        t.diff_additions = 0;
        t.diff_deletions = 0;
        t.duration_ms = 0;
        jobs.push(i);
    }
    if used == 0 {
        for t in &mut board.tasks {
            if t.status == State::Pending {
                t.status = State::Skipped;
            }
        }
        board.status = if done.len() == board.tasks.len() {
            Status::Completed
        } else {
            Status::Failed
        };
    }
    jobs
}

async fn git_text(cwd: &Path, args: &[&str]) -> Result<String> {
    Ok(String::from_utf8(git(cwd, args).await?)?.trim().to_owned())
}
async fn head(cwd: &Path) -> Result<String> {
    git_text(cwd, &["rev-parse", "HEAD"]).await
}

impl NodeHandle {
    fn drive(&self, id: &str, edit: impl FnOnce(&mut Record) -> Result<()>) -> Result<Op> {
        let mut jobs = vec![];
        let record = self.change(id, None, |r| {
            edit(r)?;
            jobs = reserve(&mut r.board);
            Ok(())
        })?;
        for i in jobs {
            self.launch_task(record.clone(), i);
        }
        Ok(updated(record.board))
    }

    fn launch_task(&self, r: Record, i: usize) {
        let node = self.clone();
        tokio::spawn(async move {
            let mut task = r.board.tasks[i].clone();
            let start = Instant::now();
            let result = node.run_task(&r, &mut task).await;
            task.duration_ms = start.elapsed().as_millis() as u64;
            let id = task.id.clone();
            let finish = node.drive(&r.board.id, |current| {
                match result {
                    Ok(tip) => {
                        if let Some(commit) = tip {
                            current.tips.insert(id.clone(), commit);
                        }
                        task.status = State::Review;
                    }
                    Err(err) => {
                        task.status = State::Failed;
                        task.error = Some(err.to_string().chars().take(2048).collect());
                    }
                }
                *task_mut(&mut current.board, &id)? = task;
                Ok(())
            });
            if let Err(err) = finish {
                node.0
                    .bus
                    .scoped(Origin::Local)
                    .send(Packet::error(&r.board.id, err));
            }
        });
    }

    async fn check_tree(&self, task: &Task) -> Result<PathBuf> {
        let path = task
            .worktree_path
            .as_deref()
            .context("task has no isolated worktree")?;
        let cwd = self.cwd(path)?;
        ensure!(
            cwd == Path::new(path)
                && task.branch.as_deref()
                    == Some(&git_text(&cwd, &["branch", "--show-current"]).await?),
            "mission worktree changed"
        );
        Ok(cwd)
    }
    fn progress(&self, id: &str, task: &Task) -> Result<()> {
        self.change(id, None, |r| {
            *task_mut(&mut r.board, &task.id)? = task.clone();
            Ok(())
        })?;
        Ok(())
    }
    async fn prepare(&self, r: &Record, task: &mut Task) -> Result<PathBuf> {
        let board = &r.board;
        let base = self.cwd(&board.workspace_dir)?;
        if !task.isolate_worktree {
            return Ok(base);
        }
        if task.worktree_path.is_none() {
            let repo = self.cwd(&git_text(&base, &["rev-parse", "--show-toplevel"]).await?)?;
            for sub in [".negiko", ".negiko/worktrees"] {
                ensure!(
                    !repo.join(sub).is_symlink(),
                    "managed worktree directory may not be a symlink"
                );
            }
            let wt = self
                .create_worktree_info(
                    Origin::Local,
                    &board.workspace_dir,
                    &format!("mission-{}", Uuid::new_v4()),
                    board.base_branch.clone(),
                )
                .await?;
            task.worktree_path = Some(wt.path);
            task.branch = wt.branch;
            self.progress(&board.id, task)?;
        }
        let cwd = self.check_tree(task).await?;
        if !r.bases.contains_key(&task.id) {
            for parent in &task.depends_on {
                if let Some(commit) = r.tips.get(parent)
                    && let Err(e) = git(&cwd, &["merge", "--no-edit", commit]).await
                {
                    let _ = git(&cwd, &["merge", "--abort"]).await;
                    return Err(e.context("could not integrate dependency branch"));
                }
            }
        }
        Ok(cwd)
    }

    async fn run_task(&self, r: &Record, task: &mut Task) -> Result<Option<String>> {
        let id = &r.board.id;
        let cwd = self.prepare(r, task).await?;
        let base = if let Some(base) = r.bases.get(&task.id) {
            Some(base.clone())
        } else {
            let base = head(&cwd).await;
            if task.isolate_worktree {
                let base = base?;
                self.change(id, None, |current| {
                    current.bases.insert(task.id.clone(), base.clone());
                    Ok(())
                })?;
                Some(base)
            } else {
                base.ok()
            }
        };
        let agent = self.agent_turn(id, &cwd, task).await;
        if task.isolate_worktree {
            self.check_tree(task).await?;
            // Include new files in numstat, but never stage the operator's checkout.
            git(&cwd, &["add", "-A", "--", "."]).await?;
        }
        if let Some(base) = base {
            stats(&cwd, &base, task).await?;
        }
        agent?;
        if let Some(command) = task.verify_command.clone().filter(|s| !s.trim().is_empty()) {
            task.status = State::Verifying;
            self.progress(id, task)?;
            task.verify_passed = Some(false);
            let Op::LocalExecOutput {
                exit_code,
                stdout,
                stderr,
                timed_out,
            } = self
                .workspace_op(
                    Origin::Local,
                    Op::LocalExec {
                        workspace: cwd.to_string_lossy().into_owned(),
                        command,
                        timeout_ms: Some(120_000),
                    },
                )
                .await?
            else {
                bail!("missing verification output")
            };
            task.verify_output = format!("{stdout}\n{stderr}")
                .trim()
                .chars()
                .take(8192)
                .collect();
            ensure!(!timed_out, "verification timed out after 120s");
            ensure!(
                exit_code == Some(0),
                "verification failed (exit {exit_code:?})"
            );
            task.verify_passed = Some(true);
        }
        if !task.isolate_worktree {
            return Ok(None);
        }
        self.check_tree(task).await?;
        // Verification may generate files. Never blindly add those to a commit.
        if !git(&cwd, &["diff", "--cached", "--name-only", "-z"])
            .await?
            .is_empty()
        {
            git(&cwd, &["commit", "-m", &format!("Mission: {}", task.title)]).await?;
        }
        Ok(Some(head(&cwd).await?))
    }

    async fn agent_turn(&self, id: &str, cwd: &Path, task: &mut Task) -> Result<()> {
        let (config, mcp_servers) = {
            let defs = self.0.definitions.lock().unwrap();
            (
                defs.acp_agents
                    .get(&task.agent)
                    .context("unknown mission agent")?
                    .clone(),
                defs.mcp_servers.clone(),
            )
        };
        let mut events = self.subscribe();
        let frame_id = Uuid::new_v4().to_string();
        let Op::AcpSpawned { session_id, .. } = self
            .0
            .acp
            .spawn(
                Launch {
                    agent: task.agent.clone(),
                    cwd: cwd.into(),
                    ssh_host: None,
                    remote_cwd: None,
                    bus: self.0.bus.scoped(Origin::Local),
                    origin: Origin::Local,
                    policy: self.0.policy.subscribe(),
                    resume: None,
                    mcp_servers,
                },
                config,
                frame_id.clone(),
            )
            .await?
        else {
            bail!("unexpected CLI spawn response")
        };
        task.session_id = Some(session_id);
        let result = timeout(Duration::from_secs(3600), async {
            self.progress(id, task)?;
            self.0.acp.prompt(
                session_id,
                frame_id,
                vec![ContentBlock::Text {
                    text: task.prompt.clone(),
                }],
                PromptDelivery::Immediate,
            )?;
            loop {
                let Packet::Control(frame) = events
                    .recv()
                    .await
                    .context("mission event stream interrupted")?
                else {
                    continue;
                };
                match frame.payload {
                    Op::AcpEvent {
                        session_id: s,
                        event,
                    } if s == session_id => match event {
                        Event::TextDelta { text } => {
                            let left = 16384 - task.summary_text.len();
                            task.summary_text
                                .push_str(&text[..text.floor_char_boundary(left)]);
                        }
                        Event::TurnCompleted { stop_reason, .. } => {
                            ensure!(
                                matches!(
                                    stop_reason.as_str(),
                                    "end_turn" | "stop" | "completed" | "handled" | "stop_sequence"
                                ),
                                "agent stopped: {stop_reason}"
                            );
                            return Ok(());
                        }
                        Event::Error { message, .. } => bail!("agent: {message}"),
                        _ => (),
                    },
                    Op::AcpClosed {
                        session_id: s,
                        reason,
                    } if s == session_id => bail!("agent closed: {reason}"),
                    _ => (),
                }
            }
        })
        .await;
        let _ = self.0.acp.close(session_id);
        result.context("agent turn timed out")?
    }
}

async fn stats(cwd: &Path, base: &str, task: &mut Task) -> Result<()> {
    let diff = git(
        cwd,
        &[
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--numstat",
            "-z",
            "--no-renames",
            base,
            "--",
            ".",
        ],
    )
    .await?;
    for item in String::from_utf8_lossy(&diff)
        .split('\0')
        .filter(|s| !s.is_empty())
    {
        let mut cols = item.splitn(3, '\t');
        let mut count = || cols.next().and_then(|n| n.parse().ok()).unwrap_or(0);
        task.diff_additions = task.diff_additions.saturating_add(count());
        task.diff_deletions = task.diff_deletions.saturating_add(count());
        if let Some(path) = cols.next() {
            task.changed_files.push(path.into());
        }
    }
    if !task.isolate_worktree {
        task.changed_files.extend(git_ops::changed_files(cwd).await);
        task.changed_files.sort();
        task.changed_files.dedup();
    }
    Ok(())
}

fn fresh_task(id: &str, title: &str, prompt: &str, agent: &str, depends_on: Vec<String>) -> Task {
    Task {
        id: id.into(),
        title: title.into(),
        prompt: prompt.into(),
        agent: agent.into(),
        depends_on,
        status: State::Pending,
        isolate_worktree: true,
        worktree_path: None,
        branch: None,
        session_id: None,
        verify_command: None,
        verify_passed: None,
        verify_output: String::new(),
        summary_text: String::new(),
        changed_files: vec![],
        diff_additions: 0,
        diff_deletions: 0,
        duration_ms: 0,
        error: None,
    }
}

fn offline(goal: &str, agents: &[String]) -> Vec<Task> {
    let clauses: Vec<_> = goal
        .split(['\n', ';', '；', '。', ',', '，'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    let mut tasks = Vec::new();
    for i in 0..clauses.len().clamp(1, 3) {
        let clause = if i == 2 {
            clauses[i..].join("; ")
        } else {
            clauses.get(i).copied().unwrap_or(goal).into()
        };
        let title: String = clause.chars().take(72).collect();
        tasks.push(fresh_task(
            &format!("T{}", i + 1),
            &title,
            &clause,
            &agents[i % agents.len()],
            vec![],
        ));
    }
    let deps = tasks.iter().map(|t| t.id.clone()).collect();
    tasks.push(fresh_task(
        &format!("T{}", tasks.len() + 1),
        "Integrate and test",
        &format!("Review the combined changes, fix integration issues and test: {goal}"),
        &agents[tasks.len() % agents.len()],
        deps,
    ));
    tasks
}

#[derive(Deserialize)]
struct Proposal {
    id: String,
    title: String,
    prompt: String,
    #[serde(default)]
    agent: String,
    #[serde(default)]
    depends_on: Vec<String>,
}

impl NodeHandle {
    async fn plan(
        &self,
        workspace_dir: String,
        goal: String,
        provider_id: Option<String>,
        model: Option<String>,
        mut agents: Vec<String>,
    ) -> Board {
        agents.retain(|a| !a.trim().is_empty());
        if agents.is_empty() {
            let defs = self.0.definitions.lock().unwrap();
            agents.push(if defs.acp_agents.contains_key("pi") {
                "pi".into()
            } else {
                defs.acp_agents
                    .keys()
                    .next()
                    .cloned()
                    .unwrap_or_else(|| "pi".into())
            });
        }
        let tasks = if let Some(id) = provider_id {
            timeout(
                Duration::from_secs(35),
                self.model_plan(&id, model.as_deref(), &goal, &agents),
            )
            .await
            .ok()
            .and_then(Result::ok)
        } else {
            None
        }
        .unwrap_or_else(|| offline(&goal, &agents));
        Board {
            id: Uuid::new_v4().to_string(),
            title: goal.trim().chars().take(72).collect(),
            goal,
            workspace_dir,
            base_branch: None,
            max_parallel: 3,
            status: Status::Draft,
            tasks,
            created_at_ms: now(),
            updated_at_ms: now(),
        }
    }
    async fn model_plan(
        &self,
        id: &str,
        model: Option<&str>,
        goal: &str,
        agents: &[String],
    ) -> Result<Vec<Task>> {
        let provider = self
            .0
            .providers
            .lock()
            .unwrap()
            .iter()
            .find(|p| p.provider_id == id && !p.disabled)
            .cloned()
            .context("provider unavailable")?;
        let model = model
            .filter(|m| !m.trim().is_empty())
            .or_else(|| provider.models.first().map(|m| m.id.as_str()))
            .context("no model")?;
        let thread = CanonicalThread {
            id: Uuid::new_v4(),
            title: String::new(),
            messages: vec![CanonicalMessage {
                id: Uuid::new_v4(),
                role: Role::User,
                blocks: vec![ContentBlock::Text { text: goal.into() }],
                created_at_ms: now() as i64,
                model_tag: None,
            }],
        };
        let mut req = LlmRequest::new(model, &thread);
        req.system_prompt = Some(format!(
            "Return only a JSON array of 2-12 coding tasks forming an acyclic DAG. Each has string id, title, prompt, agent (choose from {agents:?}), and depends_on (array of task IDs). Separate independent work and end with integration tests."
        ));
        req.max_output_tokens = Some(4096);
        let target = TurnTarget {
            provider: &provider,
            model,
            cap: None,
        };
        let mut stream = self
            .0
            .client
            .stream_turn_with_fallbacks(&req, target, &[])
            .await
            .1?;
        let mut json = String::new();
        while let Some(event) = stream.try_next().await? {
            match event {
                Event::TextDelta { text } => {
                    json.push_str(&text);
                    ensure!(json.len() <= 65536, "oversized plan");
                }
                Event::Error { .. } => bail!("planner error"),
                Event::TurnCompleted { .. } => break,
                _ => (),
            }
        }
        let start = json.find('[').context("expected tasks")?;
        let end = json.rfind(']').context("incomplete tasks")?;
        let proposals: Vec<Proposal> =
            serde_json::from_str(json.get(start..=end).context("invalid plan")?)?;
        ensure!((2..=12).contains(&proposals.len()), "invalid task count");
        let tasks: Vec<_> = proposals
            .into_iter()
            .enumerate()
            .map(|(i, t)| {
                let agent = if agents.contains(&t.agent) {
                    &t.agent
                } else {
                    &agents[i % agents.len()]
                };
                fresh_task(&t.id, &t.title, &t.prompt, agent, t.depends_on)
            })
            .collect();
        validate(&tasks)?;
        Ok(tasks)
    }
}
