//! Local wall-clock schedules. Only local operators may install or run jobs.
use crate::{
    NodeHandle, Op, Origin,
    config::enriched_path,
    local_ops::capture,
    settings_store::{load, save},
};
use anyhow::{Context, Result, bail, ensure};
use chrono::{Datelike, Local, Timelike};
use negiko_protocol::CronJobEntry as Job;
use std::{
    collections::HashSet,
    path::Path,
    process::Stdio,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    process::Command,
    task::JoinHandle,
    time::{sleep, timeout},
};

pub struct Schedule {
    fields: [u64; 5],
    either_day: bool,
}
fn field(text: &str, min: u32, max: u32) -> Result<u64> {
    let mut bits = 0;
    let number = |s: &str| -> Result<u32> {
        ensure!(s.bytes().all(|b| b.is_ascii_digit()), "invalid cron number");
        Ok(s.parse()?)
    };
    for term in text.split(',') {
        let (range, step) = match term.split_once('/') {
            Some((r, s)) => (r, number(s)?),
            None => (term, 1),
        };
        ensure!(step > 0 && step <= max + 1, "invalid cron step");
        let (first, last) = if range == "*" {
            (min, max)
        } else if let Some((a, b)) = range.split_once('-') {
            (number(a)?, number(b)?)
        } else {
            let n = number(range)?;
            (n, n)
        };
        ensure!(
            min <= first && first <= last && last <= max,
            "invalid cron range"
        );
        for n in (first..=last).step_by(step as usize) {
            bits |= 1u64 << n;
        }
    }
    Ok(bits)
}
impl Schedule {
    pub fn parse(spec: &str) -> Result<Self> {
        let parts: Vec<_> = spec.split_whitespace().collect();
        ensure!(parts.len() == 5, "expected five cron fields");
        let mut fields = [0; 5];
        for (i, (min, max)) in [(0, 59), (0, 23), (1, 31), (1, 12), (0, 7)]
            .into_iter()
            .enumerate()
        {
            fields[i] = field(parts[i], min, max)?;
        }
        fields[4] |= fields[4] >> 7; // Both 0 and 7 denote Sunday.
        Ok(Self {
            fields,
            either_day: !parts[2].starts_with('*') && !parts[4].starts_with('*'),
        })
    }
    pub fn matches(&self, minute: u32, hour: u32, day: u32, month: u32, weekday: u32) -> bool {
        let has = |i: usize, v: u32| v < 64 && self.fields[i] & (1u64 << v) != 0;
        let (dom, dow) = (has(2, day), has(4, weekday));
        has(0, minute)
            && has(1, hour)
            && has(3, month)
            && if self.either_day {
                dom || dow
            } else {
                dom && dow
            }
    }
}

#[derive(Default)]
pub(crate) struct Scheduler {
    task: Mutex<Option<JoinHandle<()>>>,
    running: Mutex<HashSet<String>>,
}
impl Drop for Scheduler {
    fn drop(&mut self) {
        if let Some(task) = self.task.get_mut().unwrap().take() {
            task.abort();
        }
    }
}
struct Running<'a>(&'a Scheduler, &'a str);
impl Drop for Running<'_> {
    fn drop(&mut self) {
        self.0.running.lock().unwrap().remove(self.1);
    }
}

impl NodeHandle {
    pub(crate) fn start_scheduler(&self) {
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let mut task = self.0.intel.cron.task.lock().unwrap();
        if task.as_ref().is_some_and(|h| !h.is_finished()) {
            return;
        }
        let weak = Arc::downgrade(&self.0);
        *task = Some(runtime.spawn(async move {
            loop {
                let ms = Local::now().timestamp_millis();
                sleep(Duration::from_millis((60000 - ms.rem_euclid(60000)) as u64)).await;
                let Some(core) = weak.upgrade() else { break };
                let node = NodeHandle(core);
                let now = Local::now();
                let Ok(Op::CronEntries { jobs }) = node.edit_jobs(Op::CronList) else {
                    continue;
                };
                for job in jobs {
                    if job.enabled
                        && Schedule::parse(&job.schedule).is_ok_and(|s| {
                            s.matches(
                                now.minute(),
                                now.hour(),
                                now.day(),
                                now.month(),
                                now.weekday().num_days_from_sunday(),
                            )
                        })
                    {
                        let owner = node.clone();
                        tokio::spawn(async move {
                            let _ = owner.run_job(job.id, Some(job.schedule)).await;
                        });
                    }
                }
            }
        }));
    }
    pub(crate) async fn cron(&self, op: Op) -> Result<Op> {
        self.start_scheduler();
        if let Op::CronRunNow { id } = op {
            self.run_job(id, None).await
        } else {
            self.edit_jobs(op)
        }
    }
    fn edit_jobs(&self, op: Op) -> Result<Op> {
        let path = self.0.intel.dir.join("cron_jobs.json");
        let running = self.0.intel.cron.running.lock().unwrap();
        let mut jobs: Vec<Job> = load(&path)?.unwrap_or_default();
        match op {
            Op::CronList => return Ok(Op::CronEntries { jobs }),
            Op::CronUpsert { mut job } => {
                ensure!(
                    !job.id.trim().is_empty() && !job.name.trim().is_empty(),
                    "missing job id or name"
                );
                ensure!(!running.contains(&job.id), "job is running");
                Schedule::parse(&job.schedule)?;
                job.cwd = self.cwd(&job.cwd)?.display().to_string();
                match job.kind.as_str() {
                    "recipe" => {
                        self.job_recipe(&job)?;
                    }
                    "command" => ensure!(
                        job.command.as_deref().is_some_and(|s| !s.trim().is_empty()),
                        "missing job command"
                    ),
                    _ => bail!("unknown job kind"),
                }
                let old = jobs.iter().find(|j| j.id == job.id);
                job.last_run_ms = old.and_then(|j| j.last_run_ms);
                job.last_status = old.and_then(|j| j.last_status.clone());
                job.last_output = old.and_then(|j| j.last_output.clone());
                jobs.retain(|j| j.id != job.id);
                jobs.push(job);
            }
            Op::CronDelete { id } => {
                ensure!(!running.contains(&id), "job is running");
                jobs.retain(|j| j.id != id);
            }
            _ => bail!("invalid cron request"),
        }
        save(&path, &jobs)?;
        Ok(Op::CronEntries { jobs })
    }
    fn job_recipe(&self, job: &Job) -> Result<crate::config::Recipe> {
        let id = job.recipe_id.as_ref().context("missing recipe ID")?;
        self.0
            .definitions
            .lock()
            .unwrap()
            .recipes
            .iter()
            .find(|r| r.id == *id)
            .cloned()
            .context("unknown job recipe")
    }
    async fn run_job(&self, id: String, scheduled: Option<String>) -> Result<Op> {
        let scheduler = &self.0.intel.cron;
        let path = self.0.intel.dir.join("cron_jobs.json");
        let now = Local::now().timestamp_millis();
        let job = {
            let mut running = scheduler.running.lock().unwrap();
            let jobs: Vec<Job> = load(&path)?.unwrap_or_default();
            let job = jobs
                .into_iter()
                .find(|j| j.id == id)
                .context("unknown cron job")?;
            if let Some(schedule) = scheduled {
                ensure!(
                    job.enabled
                        && job.schedule == schedule
                        && job.last_run_ms.is_none_or(|ms| ms / 60000 != now / 60000),
                    "schedule changed or already ran"
                );
            }
            ensure!(running.insert(id.clone()), "job is running");
            job
        };
        let _guard = Running(scheduler, &id);
        let (success, output) =
            match timeout(Duration::from_secs(300), self.execute_job(&job)).await {
                Ok(Ok(result)) => result,
                Ok(Err(err)) => (false, err.to_string()),
                Err(_) => (false, "job timed out".into()),
            };
        let _lock = scheduler.running.lock().unwrap();
        let mut jobs: Vec<Job> = load(&path)?.unwrap_or_default();
        let record = jobs
            .iter_mut()
            .find(|j| j.id == id)
            .context("job removed")?;
        record.last_run_ms = Some(now);
        record.last_status = Some(if success { "success" } else { "error" }.into());
        record.last_output = Some(
            negiko_toksave::compress_command_output(job.command.as_deref(), &output, 1024)
                .text
                .chars()
                .take(16384)
                .collect(),
        );
        save(&path, &jobs)?;
        drop(_lock);
        self.notify_cron(&job.name, success);
        Ok(Op::CronEntries { jobs })
    }
    async fn execute_job(&self, job: &Job) -> Result<(bool, String)> {
        let cwd = self.cwd(&job.cwd)?;
        if job.kind == "command" {
            let program = job.command.as_deref().context("missing command")?;
            let command = if job.args.is_empty() {
                program.to_owned()
            } else {
                std::iter::once(program)
                    .chain(job.args.iter().map(String::as_str))
                    .map(crate::ssh::posix_single_quote)
                    .collect::<Vec<_>>()
                    .join(" ")
            };
            // Use the same confined shell, process-group cleanup and output caps as local.exec.
            let Op::LocalExecOutput {
                exit_code,
                stdout,
                stderr,
                timed_out,
            } = self
                .workspace_op(
                    Origin::Local,
                    Op::LocalExec {
                        workspace: job.cwd.clone(),
                        command,
                        timeout_ms: Some(120_000),
                    },
                )
                .await?
            else {
                bail!("unexpected shell response")
            };
            ensure!(!timed_out, "command timed out");
            return Ok((exit_code == Some(0), stdout + &stderr));
        }
        ensure!(job.kind == "recipe", "unknown job kind");
        let recipe = self.job_recipe(job)?;
        let (env, mask) = self.recipe_env(&recipe.id, Origin::Local)?;
        // Recipes require an argv/env launch. Never interpolate secrets into shell text.
        let mut cmd = confined_recipe(&cwd)?;
        cmd.arg(recipe.command)
            .args(recipe.args)
            .env_clear()
            .env("PATH", enriched_path())
            .env("HOME", &cwd)
            .env("TMPDIR", &cwd)
            .envs(env);
        #[cfg(unix)]
        cmd.process_group(0);
        let mut child = cmd
            .current_dir(cwd)
            .kill_on_drop(true)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?;
        #[cfg(unix)]
        let _group = crate::mcp::Group(
            rustix::process::Pid::from_raw(child.id().context("no PID")? as i32)
                .context("invalid PID")?,
        );
        let out = child.stdout.take().context("missing stdout")?;
        let err = child.stderr.take().context("missing stderr")?;
        let (status, out, err) = tokio::join!(child.wait(), capture(out), capture(err));
        let mut output = out + &err;
        mask.clean(&mut output);
        Ok((status?.success(), output))
    }
}

// Like sandbox::shell, but without a shell or a command string containing environment values.
#[cfg(target_os = "macos")]
fn confined_recipe(cwd: &Path) -> Result<Command> {
    let mut cmd = Command::new("/usr/bin/sandbox-exec");
    cmd.arg("-D")
        .arg(format!("ROOT={}", cwd.to_str().context("invalid path")?))
        .args([
            "-p",
            r#"(version 1)
        (deny default)
        (allow process-exec process-fork sysctl-read)
        (allow file-read* (literal "/") (literal "/private/var/select/sh") (subpath "/dev")
          (subpath "/bin") (subpath "/usr") (subpath "/opt/homebrew") (subpath "/System/Library")
          (subpath "/private/preboot") (subpath "/Library/Developer/CommandLineTools/usr")
          (subpath "/Applications/Xcode.app/Contents/Developer/usr") (subpath (param "ROOT")))
        (allow file-write* (literal "/dev/null") (subpath (param "ROOT")))"#,
        ]);
    Ok(cmd)
}
#[cfg(target_os = "linux")]
fn confined_recipe(cwd: &Path) -> Result<Command> {
    let mut cmd = Command::new("/usr/bin/bwrap");
    cmd.args([
        "--die-with-parent",
        "--unshare-all",
        "--new-session",
        "--dev",
        "/dev",
        "--proc",
        "/proc",
    ]);
    for path in ["/bin", "/usr/bin", "/usr/lib", "/lib", "/lib64"] {
        if Path::new(path).exists() {
            cmd.args(["--ro-bind", path, path]);
        }
    }
    cmd.arg("--bind")
        .arg(cwd)
        .arg(cwd)
        .arg("--chdir")
        .arg(cwd)
        .arg("--");
    Ok(cmd)
}
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn confined_recipe(_: &Path) -> Result<Command> {
    bail!("no supported recipe sandbox on this OS")
}
