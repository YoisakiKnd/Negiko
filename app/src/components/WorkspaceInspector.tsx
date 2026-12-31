import { cleanup, effect, signal, Scroll, Text, View } from 'nsh';
import { Editor, Input, Popover } from 'nsh/base';
import { colors } from '../theme';
import { appLocale, t, type MessageKey } from '../i18n';
import { joinPath, type Pane, type Studio } from '../studio';
import { compactAge, leaf } from '../sessions';
import { useTitleBar } from './Chrome';
import { Icon } from './icons';
import { Action, Flag, Segments, card, row, wrap } from './kit';
import { Patch } from './StreamMessage';
import type { InspectorTab } from '../workspace';
import type {
  FileEntry,
  GitCommitEntry,
  GitStashEntry,
  GitSyncAction,
  MonitorData,
  WorktreeInfo,
} from '../types';

function formatBytes(bytes: number): string {
  const gib = 1024 * 1024 * 1024;
  const mib = 1024 * 1024;
  if (bytes >= gib) return (bytes / gib).toFixed(1) + ' GiB';
  if (bytes >= mib) return Math.round(bytes / mib) + ' MiB';
  return Math.round(bytes / 1024) + ' KiB';
}

function formatRate(bps: number | null | undefined): string {
  if (bps == null) return '—';
  const mb = 1024 * 1024;
  if (bps >= mb) return (bps / mb).toFixed(1) + ' MB/s';
  if (bps >= 1024) return (bps / 1024).toFixed(1) + ' KB/s';
  return bps + ' B/s';
}

function pctOf(used: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(100, Math.max(0, (used / total) * 100));
}

function meterColor(pct: number): string {
  if (pct >= 90) return colors().danger;
  if (pct >= 75) return colors().amber;
  return colors().jade;
}

function MeterBar(props: { label: string; meta: string; pct: number; testID?: string }) {
  const clamped = () => Math.min(100, Math.max(0, props.pct));
  const color = () => meterColor(clamped());
  return (
    <View testID={props.testID} style={{ gap: 4 }}>
      <View style={{ ...row, gap: 6 }}>
        <Text style={{ fontSize: 11.5, fontWeight: 600, color: colors().ink, flex: 1 }}>
          {props.label}
        </Text>
        <Text
          style={{
            fontSize: 11,
            color: colors().secondary,
            fontVariant: ['tabular-nums'],
          }}
        >
          {props.meta}
        </Text>
        <Text
          style={{
            fontSize: 11.5,
            fontWeight: 700,
            color: color(),
            fontVariant: ['tabular-nums'],
            minWidth: 40,
            textAlign: 'right',
          }}
        >
          {clamped().toFixed(0) + '%'}
        </Text>
      </View>
      <View
        style={{
          height: 6,
          borderRadius: 3,
          backgroundColor: colors().subtle,
          overflow: 'hidden',
        }}
      >
        <View
          style={{
            height: 6,
            width: `${Number(clamped().toFixed(1))}%`,
            borderRadius: 3,
            backgroundColor: color(),
          }}
        />
      </View>
    </View>
  );
}

async function sha256Hex(text: string): Promise<string | null> {
  try {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

export function WorkspaceInspector(props: { studio: Studio; pane: Pane; close: () => void }) {
  const { studio: s, pane: p, close } = props;
  const tb = useTitleBar();
  const tab = s.w.inspectorTab;

  // Monitor tab state (zero idle polling when hidden or on another tab)
  const monitorSnap = signal<MonitorData | null>(null),
    monitorError = signal(''),
    monitorLoading = signal(false);

  // Files tab state
  const dir = signal(p.cwd),
    entries = signal<FileEntry[]>([]),
    selectedPath = signal(''),
    editorText = signal(''),
    expectedSha = signal<string | null>(null),
    dirty = signal(false),
    saving = signal(false),
    newName = signal(''),
    renameTo = signal(''),
    renaming = signal(false),
    statusMsg = signal('');

  // Git & Source Control tab state
  const currentBranch = signal<string | null>(null),
    branches = signal<string[]>([]),
    worktrees = signal<WorktreeInfo[]>([]),
    commits = signal<GitCommitEntry[]>([]),
    stashes = signal<GitStashEntry[]>([]),
    newBranch = signal(''),
    commitMsg = signal(''),
    stashMsg = signal(''),
    wtName = signal(''),
    diffPath = signal(''),
    diffPatch = signal(''),
    diffTruncated = signal(false),
    branchPopoverOpen = signal(false),
    stashPopoverOpen = signal(false),
    stagedOpen = signal(true),
    changesOpen = signal(true),
    commitsOpen = signal(false),
    worktreesOpen = signal(false),
    confirmDiscardPath = signal<string | null>(null),
    busy = signal(false);

  const isSsh = () => !!p.sshHostId;
  const loadDir = (path: string) => {
    dir.set(path);
    const req = p.sshHostId
      ? { op: 'sftp.list_dir', ssh_host_id: p.sshHostId, path }
      : { op: 'local.fs_tree', path };
    void s
      .request(p.node, req)
      .then((r) => {
        if (r.op === 'sftp.entries' && dir() === path) {
          if (r.path) dir.set(r.path);
          entries.set(r.entries);
        } else if (r.op === 'local.fs_entries' && dir() === path) {
          entries.set(r.entries);
        }
      })
      .catch(s.fail);
  };

  const openFile = (path: string) => {
    statusMsg.set('');
    renaming.set(false);
    const req = p.sshHostId
      ? { op: 'sftp.read_file', ssh_host_id: p.sshHostId, path, max_bytes: 262144 }
      : { op: 'local.fs_read', path, max_bytes: 262144 };
    void s
      .request(p.node, req)
      .then(async (r) => {
        if (r.op === 'local.fs_content') {
          selectedPath.set(path);
          editorText.set(r.content);
          dirty.set(false);
          expectedSha.set(r.truncated ? null : await sha256Hex(r.content));
        }
      })
      .catch(s.fail);
  };

  const saveFile = () => {
    const path = selectedPath();
    if (!path || saving()) return;
    saving.set(true);
    statusMsg.set('');
    const req = p.sshHostId
      ? { op: 'sftp.write_file', ssh_host_id: p.sshHostId, path, content: editorText() }
      : {
          op: 'local.fs_save',
          path,
          content: editorText(),
          expected_sha256: expectedSha(),
        };
    void s
      .request(p.node, req)
      .then((r) => {
        if (r.op === 'local.fs_saved') {
          expectedSha.set(r.sha256);
          dirty.set(false);
          statusMsg.set(t('inspector.saved'));
          if (p.sshHostId) {
            s.w.pushNotification({
              kind: 'sftp',
              title: t('notice.sftpSaved', { name: leaf(path) }),
              detail: `ssh://${s.sshHostLabel(p.node, p.sshHostId)}:${path}`,
              tone: 'success',
              paneId: p.id,
            });
          }
          s.refreshGit(p);
        }
      })
      .catch(s.fail)
      .finally(() => saving.set(false));
  };

  const createFile = () => {
    const name = newName().trim();
    if (!name) return;
    const path = joinPath(dir(), name);
    const req = p.sshHostId
      ? { op: 'sftp.write_file', ssh_host_id: p.sshHostId, path, content: '' }
      : { op: 'local.fs_save', path, content: '', expected_sha256: 'absent' };
    void s
      .request(p.node, req)
      .then((r) => {
        if (r.op === 'local.fs_saved') {
          newName.set('');
          loadDir(dir());
          selectedPath.set(path);
          editorText.set('');
          expectedSha.set(r.sha256);
          dirty.set(false);
          s.refreshGit(p);
        }
      })
      .catch(s.fail);
  };

  const createFolder = () => {
    const name = newName().trim();
    if (!name) return;
    const path = joinPath(dir(), name);
    const req = p.sshHostId
      ? { op: 'sftp.mkdir', ssh_host_id: p.sshHostId, path }
      : { op: 'local.mkdir', path };
    void s
      .request(p.node, req)
      .then(() => {
        newName.set('');
        loadDir(dir());
      })
      .catch(s.fail);
  };

  const doRename = () => {
    const from = selectedPath(),
      name = renameTo().trim();
    if (!from || !name) return;
    const slash = Math.max(from.lastIndexOf('/'), from.lastIndexOf('\\'));
    const to = joinPath(from.slice(0, slash), name);
    const req = p.sshHostId
      ? { op: 'sftp.rename', ssh_host_id: p.sshHostId, from_path: from, to_path: to }
      : { op: 'local.fs_rename', from_path: from, to_path: to };
    void s
      .request(p.node, req)
      .then(() => {
        selectedPath.set(to);
        renaming.set(false);
        renameTo.set('');
        loadDir(dir());
        s.refreshGit(p);
      })
      .catch(s.fail);
  };

  const doDelete = (path: string) => {
    const req = p.sshHostId
      ? { op: 'sftp.remove', ssh_host_id: p.sshHostId, path }
      : { op: 'local.fs_delete', path };
    void s
      .request(p.node, req)
      .then(() => {
        if (selectedPath() === path) {
          selectedPath.set('');
          editorText.set('');
          expectedSha.set(null);
        }
        loadDir(dir());
        s.refreshGit(p);
      })
      .catch(s.fail);
  };

  const loadCommits = () => {
    if (p.sshHostId || p.git()?.is_repo === false) {
      commits.set([]);
      return;
    }
    void s
      .request(p.node, { op: 'local.git_log', cwd: p.cwd, limit: 20 })
      .then((r) => {
        if (r.op === 'local.git_commits') commits.set(r.commits);
      })
      .catch(() => {});
  };

  const loadStashes = () => {
    if (p.sshHostId || p.git()?.is_repo === false) {
      stashes.set([]);
      return;
    }
    void s
      .request(p.node, { op: 'local.git_stash', cwd: p.cwd, action: { kind: 'list' } })
      .then((r) => {
        if (r.op === 'local.git_stashes') stashes.set(r.entries);
      })
      .catch(() => {});
  };

  const refreshBranches = () => {
    s.refreshGit(p);
    confirmDiscardPath.set(null);
    if (p.sshHostId) {
      currentBranch.set(null);
      branches.set([]);
      worktrees.set([]);
      commits.set([]);
      stashes.set([]);
      return;
    }
    void s
      .request(p.node, { op: 'local.git_branches', cwd: p.cwd })
      .then((r) => {
        if (r.op === 'local.git_branch_list') {
          currentBranch.set(r.current);
          branches.set(r.branches);
          worktrees.set(r.worktrees);
        }
      })
      .catch(() => {
        currentBranch.set(null);
        branches.set([]);
        worktrees.set([]);
      });
    if (commitsOpen()) loadCommits();
  };

  const inspectDiff = (
    path: string | null,
    staged: boolean,
    baseRef?: string | null,
    cwdOverride?: string,
    commitHash?: string | null,
  ) => {
    const req = p.sshHostId
      ? { op: 'ssh.git_diff', ssh_host_id: p.sshHostId, cwd: cwdOverride ?? p.cwd, path }
      : {
          op: 'local.git_diff',
          cwd: cwdOverride ?? p.cwd,
          path,
          staged,
          base_ref: baseRef ?? null,
          ...(commitHash ? { commit: commitHash } : {}),
        };
    void s
      .request(p.node, req)
      .then((r) => {
        if (r.op === 'local.git_diff_preview') {
          diffPath.set(path || commitHash?.slice(0, 7) || baseRef || t('inspector.workspaceDiff'));
          diffPatch.set(r.unified_diff || t('inspector.noDiff'));
          diffTruncated.set(r.truncated);
        }
      })
      .catch(s.fail);
  };

  const initRepo = () => {
    if (busy() || p.sshHostId) return;
    busy.set(true);
    void s
      .request(p.node, { op: 'local.git_init', cwd: p.cwd })
      .then((r) => {
        if (r.op === 'local.git_state') {
          p.git.set(r);
          p.gitError.set('');
          s.w.pushToast({ title: t('git.initialized'), tone: 'success' });
          refreshBranches();
        }
      })
      .catch(s.fail)
      .finally(() => busy.set(false));
  };

  const stageFiles = (paths: string[], stage: boolean) => {
    if (!paths.length || busy()) return;
    busy.set(true);
    void s
      .request(p.node, { op: 'local.git_stage', cwd: p.cwd, paths, stage })
      .then((r) => {
        if (r.op === 'local.git_state') p.git.set(r);
      })
      .catch(s.fail)
      .finally(() => busy.set(false));
  };

  const discardFile = (path: string) => {
    if (busy() || p.sshHostId) return;
    busy.set(true);
    confirmDiscardPath.set(null);
    void s
      .request(p.node, { op: 'local.git_discard', cwd: p.cwd, paths: [path] })
      .then((r) => {
        if (r.op === 'local.git_state') {
          p.git.set(r);
          if (diffPath() === path) {
            diffPath.set('');
            diffPatch.set('');
          }
          s.w.pushToast({ title: t('git.discarded', { path: leaf(path) }), tone: 'info' });
        }
      })
      .catch(s.fail)
      .finally(() => busy.set(false));
  };

  const syncRepo = (action: GitSyncAction) => {
    if (busy() || p.sshHostId) return;
    busy.set(true);
    void s
      .request(p.node, { op: 'local.git_sync', cwd: p.cwd, action })
      .then((r) => {
        if (r.op === 'local.git_state') {
          p.git.set(r);
          s.w.pushToast({
            title: t('git.synced', { action: action.toUpperCase() }),
            tone: 'success',
          });
          refreshBranches();
        }
      })
      .catch(s.fail)
      .finally(() => busy.set(false));
  };

  const runStash = (
    action: { kind: 'push'; message?: string | null } | { kind: 'pop'; index: number } | { kind: 'drop'; index: number },
  ) => {
    if (busy() || p.sshHostId) return;
    busy.set(true);
    void s
      .request(p.node, { op: 'local.git_stash', cwd: p.cwd, action })
      .then((r) => {
        if (r.op === 'local.git_stashes') {
          stashes.set(r.entries);
          if (action.kind === 'push') stashMsg.set('');
          s.w.pushToast({ title: t('git.stashed'), tone: 'success' });
          refreshBranches();
        }
      })
      .catch(s.fail)
      .finally(() => busy.set(false));
  };

  const openChangedFile = (relPath: string) => {
    const full = joinPath(p.cwd, relPath);
    tab.set('Files');
    openFile(full);
  };

  const commit = () => {
    const msg = commitMsg().trim();
    if (!msg || busy()) return;
    busy.set(true);
    const runCommit = async () => {
      // VS Code convenience: if nothing is staged yet, stage all unstaged changes first.
      if (stagedChanges().length === 0 && unstagedChanges().length > 0) {
        const stageReply = await s.request(p.node, {
          op: 'local.git_stage',
          cwd: p.cwd,
          paths: unstagedChanges().map((c) => c.path),
          stage: true,
        });
        if (stageReply.op === 'local.git_state') p.git.set(stageReply);
      }
      const r = await s.request(p.node, { op: 'local.git_commit', cwd: p.cwd, message: msg });
      if (r.op === 'local.git_committed') {
        commitMsg.set('');
        diffPatch.set('');
        diffPath.set('');
        s.w.pushToast({
          title: t('inspector.committed', { hash: r.commit_hash }),
          detail: r.summary,
          tone: 'success',
        });
        refreshBranches();
        if (commitsOpen()) loadCommits();
      }
    };
    void runCommit()
      .catch(s.fail)
      .finally(() => busy.set(false));
  };

  const checkout = (branch: string, create: boolean) => {
    if (!branch.trim() || busy()) return;
    busy.set(true);
    void s
      .request(p.node, { op: 'local.git_checkout', cwd: p.cwd, branch: branch.trim(), create })
      .then((r) => {
        if (r.op === 'local.git_state') {
          p.git.set(r);
          newBranch.set('');
          branchPopoverOpen.set(false);
          refreshBranches();
        }
      })
      .catch(s.fail)
      .finally(() => busy.set(false));
  };

  const addWorktree = () => {
    const name = wtName().trim();
    if (!name || busy()) return;
    busy.set(true);
    void s
      .request(p.node, { op: 'local.worktree_create', cwd: p.cwd, name, base_ref: null })
      .then((r) => {
        if (r.op === 'local.worktree_created') {
          wtName.set('');
          refreshBranches();
          s.w.pushToast({
            title: t('inspector.worktreeCreated'),
            detail: r.worktree.branch ?? leaf(r.worktree.path),
            tone: 'success',
          });
        }
      })
      .catch(s.fail)
      .finally(() => busy.set(false));
  };

  const mergeWorktree = (wt: WorktreeInfo) => {
    if (busy()) return;
    busy.set(true);
    void s
      .request(p.node, {
        op: 'local.worktree_merge',
        cwd: p.cwd,
        worktree_path: wt.path,
        remove_after: true,
      })
      .then((r) => {
        if (r.op === 'local.worktree_merged') {
          s.w.pushToast({
            title: t('inspector.worktreeMerged'),
            detail: `${wt.branch ?? leaf(wt.path)} → ${r.commit_hash}`,
            tone: 'success',
          });
          refreshBranches();
        }
      })
      .catch(s.fail)
      .finally(() => busy.set(false));
  };

  const removeWorktree = (wt: WorktreeInfo) => {
    if (busy()) return;
    busy.set(true);
    void s
      .request(p.node, {
        op: 'local.worktree_remove',
        cwd: p.cwd,
        worktree_path: wt.path,
        force: false,
      })
      .then(() => refreshBranches())
      .catch(s.fail)
      .finally(() => busy.set(false));
  };

  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let pollEpoch = 0;
  let disposed = false;

  const checkThresholdAlerts = (snap: MonitorData) => {
    if (!s.w.monitorAlertsEnabled()) return;
    const threshold = s.w.monitorAlertThreshold();
    const targetName = p.sshHostId ? s.sshHostLabel(p.node, p.sshHostId) : s.machine(p.node);
    const targetKey = `${p.node}:${p.sshHostId ?? 'local'}`;
    const checks: { key: string; metric: string; value: number }[] = [
      { key: 'cpu', metric: t('monitor.cpu'), value: snap.cpu_percent },
      { key: 'mem', metric: t('monitor.memory'), value: pctOf(snap.mem_used_bytes, snap.mem_total_bytes) },
    ];
    if (snap.disk_total_bytes > 0) {
      checks.push({
        key: 'disk',
        metric: t('monitor.disk'),
        value: pctOf(snap.disk_used_bytes, snap.disk_total_bytes),
      });
    }
    for (const c of checks) {
      if (c.value >= threshold && s.shouldAlertMonitor(`${targetKey}:${c.key}`)) {
        const title = t('monitor.alertTitle', { metric: c.metric, pct: threshold });
        const detail = t('monitor.alertDetail', {
          target: targetName,
          value: Math.round(c.value),
        });
        s.w.pushNotification({
          kind: 'monitor',
          title,
          detail,
          tone: 'danger',
          paneId: p.id,
        });
        s.w.pushToast({
          title,
          detail,
          tone: 'warning',
        });
      }
    }
  };

  const queryMonitor = (includeDisk: boolean, epoch: number, showBusy = false) => {
    if (disposed || epoch !== pollEpoch) return;
    if (showBusy) monitorLoading.set(true);
    void s
      .request(p.node, {
        op: 'monitor.query',
        ...(p.sshHostId ? { ssh_host_id: p.sshHostId } : {}),
        include_disk: includeDisk,
      })
      .then((r) => {
        if (disposed || epoch !== pollEpoch) return;
        if (r.op === 'monitor.snapshot') {
          monitorSnap.set(r);
          monitorError.set('');
          checkThresholdAlerts(r);
        }
      })
      .catch((err) => {
        if (disposed || epoch !== pollEpoch) return;
        monitorError.set(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (showBusy && !disposed && epoch === pollEpoch) monitorLoading.set(false);
      });
  };

  const stopMonitorPolling = () => {
    pollEpoch++;
    if (pollTimer !== undefined) {
      clearInterval(pollTimer);
      pollTimer = undefined;
    }
  };

  cleanup(() => {
    disposed = true;
    stopMonitorPolling();
  });

  effect(() => {
    const current = tab();
    stopMonitorPolling();
    if (current === 'Files') {
      queueMicrotask(() => {
        if (!disposed && tab() === 'Files') loadDir(p.cwd);
      });
    } else if (current === 'Git & Worktrees') {
      queueMicrotask(() => {
        if (!disposed && tab() === 'Git & Worktrees') refreshBranches();
      });
    } else if (current === 'Monitor') {
      const epoch = pollEpoch;
      let tick = 0;
      const poll = () => {
        const includeDisk = tick === 0 || tick % 6 === 0;
        tick++;
        queryMonitor(includeDisk, epoch);
      };
      queueMicrotask(() => {
        if (!disposed && epoch === pollEpoch) poll();
      });
      pollTimer = setInterval(poll, p.sshHostId ? 3000 : 1500);
    }
  });

  const parentDir = () =>
    dir().slice(0, Math.max(p.cwd.length, dir().lastIndexOf('/'), dir().lastIndexOf('\\')));
  const machine = () => s.w.nodes.find((n) => n.node_id === p.node);
  const git = () => p.git();
  const isNotGitRepo = () =>
    git()?.is_repo === false || (!git() && p.gitError().toLowerCase().includes('not a git'));
  const totalChanges = () => git()?.changes.length ?? 0;
  const stagedChanges = () =>
    (p.git()?.changes ?? []).filter((c) => c.index_status !== ' ' && c.index_status !== '?');
  const unstagedChanges = () =>
    (p.git()?.changes ?? []).filter((c) => c.worktree_status !== ' ' || c.index_status === '?');
  const splitRelPath = (rel: string) => {
    const slash = rel.lastIndexOf('/');
    if (slash < 0) return { name: rel, dir: '' };
    return { name: rel.slice(slash + 1), dir: rel.slice(0, slash) };
  };
  const statusBadgeColor = (code: string) => {
    if (code === 'D') return colors().danger;
    if (code === 'A' || code === 'U' || code === '?') return colors().jade;
    return colors().amber;
  };

  const compactInputStyle = () => ({
    flex: 1,
    height: 28,
    fontSize: 12,
    paddingHorizontal: 8,
    borderRadius: 7,
    borderCurve: 'continuous' as const,
    borderWidth: 1,
    borderColor: colors().lineStrong,
    color: colors().ink,
    placeholderColor: colors().muted,
    backgroundColor: colors().subtle,
  });

  return (
    <View
      testID="workspace-inspector"
      style={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        backgroundColor: colors().sidebar,
        borderLeftWidth: 1,
        borderColor: colors().line,
      }}
    >
      <View
        desktop={{ windowDrag: true }}
        style={{
          ...row,
          height: 42,
          paddingLeft: 12,
          paddingRight: Math.max(10, (tb().right ?? 0) + 10),
          borderBottomWidth: 1,
          borderColor: colors().line,
          gap: 6,
        }}
      >
        <Text
          style={{
            color: colors().ink,
            fontWeight: 600,
            fontSize: 13,
            flex: 1,
            numberOfLines: 1,
            fontSmoothing: 'antialiased',
          }}
        >
          {t('inspector.title', { name: leaf(p.cwd) })}
        </Text>
        <Action
          size="xs"
          compact
          icon="close"
          id="Close inspector"
          text={t('inspector.close')}
          on={close}
        />
      </View>

      <View style={{ flex: 1, minHeight: 0, padding: 10, gap: 8 }}>
        <View style={{ ...row, gap: 4, paddingBottom: 6, borderBottomWidth: 1, borderColor: colors().line }}>
          <Text style={{ fontSize: 11, color: colors().muted, numberOfLines: 1, flex: 1 }}>
            {(isSsh() ? 'ssh://' + s.sshHostLabel(p.node, p.sshHostId) : s.machine(p.node)) +
              ' · ' +
              p.cwd}
          </Text>
          <If when={!isSsh()}>
            <Action
              size="xs"
              variant="ghost"
              compact
              icon="folder"
              id="reveal-in-finder"
              text={t('inspector.revealInFinder')}
              on={() => s.openApp(p, 'finder')}
            />
          </If>
        </View>

        <Segments
          size="xs"
          items={['Files', 'Git & Worktrees', 'Monitor', 'Recipes']}
          labels={{
            Files: isSsh() ? t('ssh.sftpFiles') : t('inspector.tab.files'),
            'Git & Worktrees':
              totalChanges() > 0
                ? `${t('inspector.tab.git')} (${totalChanges()})`
                : t('inspector.tab.git'),
            Monitor: t('inspector.tab.monitor'),
            Recipes: t('inspector.tab.recipes'),
          }}
          value={tab()}
          set={(v) => tab.set(v as InspectorTab)}
        />

        <If when={tab() === 'Files'}>
          <View style={{ flex: 1, minHeight: 0, gap: 6 }}>
            <View style={{ ...row, gap: 4 }}>
              <Text style={{ fontSize: 11, color: colors().muted, flex: 1, numberOfLines: 1 }}>
                {dir()}
              </Text>
              <If when={dir() !== p.cwd}>
                <Action size="xs" id="Up" text={t('inspector.up')} on={() => loadDir(parentDir())} />
              </If>
              <Action
                size="xs"
                compact
                icon="refresh"
                id="Refresh files"
                text={t('inspector.refreshFiles')}
                on={() => loadDir(dir())}
              />
            </View>
            <View style={{ ...row, gap: 4 }}>
              <Input
                testID="inspector-new-name"
                placeholder={t('inspector.newNamePlaceholder')}
                value={newName()}
                onChange={(e) => newName.set(e.value)}
                style={compactInputStyle()}
              />
              <Action size="xs" variant="subtle" id="+ File" text={t('inspector.addFile')} on={createFile} />
              <Action
                size="xs"
                variant="subtle"
                id="+ Folder"
                text={t('inspector.addFolder')}
                on={createFolder}
              />
            </View>
            <Scroll
              style={{ maxHeight: selectedPath() ? 150 : undefined, flex: selectedPath() ? 0 : 1 }}
            >
              <View style={{ gap: 1 }}>
                <Each of={entries()} key={(e) => e.name}>
                  {(entry) => (
                    <View style={{ ...row, gap: 2, minHeight: 28 }}>
                      <View style={{ flex: 1 }}>
                        <Action
                          size="xs"
                          active={selectedPath() === joinPath(dir(), entry().name)}
                          icon={entry().is_dir ? 'folder' : 'fileText'}
                          text={entry().name}
                          on={() => {
                            const target = joinPath(dir(), entry().name);
                            if (entry().is_dir) loadDir(target);
                            else openFile(target);
                          }}
                        />
                      </View>
                      <Action
                        size="xs"
                        compact
                        danger
                        icon="trash"
                        id={'Delete ' + entry().name}
                        text={t('inspector.deleteEntry', { name: entry().name })}
                        on={() => doDelete(joinPath(dir(), entry().name))}
                      />
                    </View>
                  )}
                </Each>
              </View>
            </Scroll>
            <If when={selectedPath()}>
              <View style={{ flex: 1, minHeight: 160, gap: 6 }}>
                <View style={{ ...wrap, gap: 4 }}>
                  <Text style={{ fontSize: 11.5, color: colors().secondary, flex: 1, numberOfLines: 1 }}>
                    {leaf(selectedPath()) +
                      (dirty() ? ' •' : '') +
                      (statusMsg() ? ' · ' + statusMsg() : '')}
                  </Text>
                  <Action
                    size="xs"
                    primary
                    id="Save file"
                    text={saving() ? t('inspector.saving') : t('inspector.saveFile')}
                    disabled={saving()}
                    on={saveFile}
                  />
                  <Action
                    size="xs"
                    variant="subtle"
                    id="Rename file"
                    text={t('inspector.renameFile')}
                    on={() => {
                      renameTo.set(leaf(selectedPath()));
                      renaming.set(!renaming());
                    }}
                  />
                </View>
                <If when={renaming()}>
                  <View style={{ ...row, gap: 4 }}>
                    <Input
                      testID="inspector-rename-input"
                      value={renameTo()}
                      onChange={(e) => renameTo.set(e.value)}
                      onSubmit={doRename}
                      style={compactInputStyle()}
                    />
                    <Action
                      size="xs"
                      primary
                      id="Apply rename"
                      text={t('inspector.applyRename')}
                      on={doRename}
                    />
                  </View>
                </If>
                <Editor
                  testID="inspector-editor"
                  value={editorText()}
                  language={selectedPath().split('.').at(-1) ?? 'txt'}
                  lineNumbers
                  highlighting
                  softWrap
                  onChange={(e) => {
                    editorText.set(e.value);
                    dirty.set(true);
                    statusMsg.set('');
                  }}
                  style={{
                    flex: 1,
                    minHeight: 130,
                    borderRadius: 9,
                    borderWidth: 1,
                    borderColor: colors().lineStrong,
                    backgroundColor: colors().canvas,
                  }}
                />
              </View>
            </If>
          </View>
        </If>

        <If when={tab() === 'Git & Worktrees'}>
          <If
            when={isNotGitRepo()}
            else={
              <View style={{ flex: 1, minHeight: 0, gap: 8 }}>
                {/* Compact VS Code Source Control Toolbar */}
                <View
                  style={{
                    ...row,
                    height: 30,
                    gap: 4,
                    paddingBottom: 4,
                    borderBottomWidth: 1,
                    borderColor: colors().line,
                  }}
                >
                  <If
                    when={!isSsh()}
                    else={
                      <View style={{ ...row, flex: 1, minWidth: 0, gap: 5 }}>
                        <Icon name="gitBranch" size={13} color={colors().jade} />
                        <Text
                          style={{
                            fontSize: 12,
                            fontWeight: 600,
                            color: colors().ink,
                            numberOfLines: 1,
                            flexShrink: 1,
                          }}
                        >
                          {p.git()?.branch || t('inspector.detached')}
                        </Text>
                        <Text
                          testID="remote-git-readonly"
                          style={{
                            fontSize: 10,
                            fontWeight: 600,
                            color: colors().amber,
                            backgroundColor: colors().subtle,
                            borderWidth: 1,
                            borderColor: colors().amber,
                            paddingHorizontal: 5,
                            paddingVertical: 1,
                            borderRadius: 5,
                          }}
                        >
                          {t('ssh.remoteReadOnly')}
                        </Text>
                      </View>
                    }
                  >
                    <Popover
                      open={branchPopoverOpen()}
                      onOpenChange={(e) => branchPopoverOpen.set(e.open)}
                      placement="bottom"
                      popupStyle={{
                        ...card,
                        width: 248,
                        padding: 10,
                        gap: 8,
                        borderColor: colors().lineStrong,
                        boxShadow: colors().shadowMd,
                      }}
                      trigger={
                        <View
                          role="button"
                          testID="git-branch-trigger"
                          accessibilityLabel={t('git.branchSwitch')}
                          hoverStyle={{ backgroundColor: colors().hover }}
                          style={{
                            ...row,
                            height: 26,
                            paddingHorizontal: 7,
                            gap: 5,
                            borderRadius: 6,
                            backgroundColor: colors().subtle,
                            borderWidth: 1,
                            borderColor: colors().line,
                            flexShrink: 1,
                            minWidth: 0,
                            cursor: 'pointer',
                          }}
                        >
                          <Icon name="gitBranch" size={12.5} color={colors().jade} />
                          <Text
                            style={{
                              fontSize: 11.5,
                              fontWeight: 600,
                              color: colors().ink,
                              numberOfLines: 1,
                              flexShrink: 1,
                            }}
                          >
                            {currentBranch() || p.git()?.branch || t('inspector.detached')}
                          </Text>
                          <If when={(p.git()?.ahead ?? 0) > 0 || (p.git()?.behind ?? 0) > 0}>
                            <Text
                              style={{
                                fontSize: 10,
                                fontWeight: 600,
                                color: colors().jade,
                                fontVariant: ['tabular-nums'],
                              }}
                            >
                              {((p.git()?.ahead ?? 0) > 0 ? '↑' + p.git()!.ahead : '') +
                                ((p.git()?.behind ?? 0) > 0 ? ' ↓' + p.git()!.behind : '')}
                            </Text>
                          </If>
                          <Icon name="chevronDown" size={11} color={colors().muted} />
                        </View>
                      }
                    >
                      <View testID="git-branch-popover" style={{ gap: 8 }}>
                        <View style={{ ...row, gap: 4 }}>
                          <Input
                            testID="git-new-branch"
                            placeholder={t('inspector.newBranchPlaceholder')}
                            value={newBranch()}
                            onChange={(e) => newBranch.set(e.value)}
                            onSubmit={() => checkout(newBranch(), true)}
                            style={compactInputStyle()}
                          />
                          <Action
                            size="xs"
                            variant="subtle"
                            id="+ Branch"
                            text={t('inspector.addBranch')}
                            on={() => checkout(newBranch(), true)}
                          />
                        </View>
                        <Scroll style={{ maxHeight: 170 }} contentStyle={{ gap: 2 }}>
                          <Each of={branches()} key={(b) => b}>
                            {(b) => {
                              const isCur = () => b() === (currentBranch() || p.git()?.branch);
                              return (
                                <View
                                  role="button"
                                  accessibilityLabel={b()}
                                  onPress={() => checkout(b(), false)}
                                  hoverStyle={{ backgroundColor: colors().hover }}
                                  style={{
                                    ...row,
                                    height: 26,
                                    paddingHorizontal: 7,
                                    borderRadius: 6,
                                    gap: 6,
                                    backgroundColor: isCur() ? colors().activeRow : 'transparent',
                                    cursor: 'pointer',
                                  }}
                                >
                                  <Icon
                                    name={isCur() ? 'check' : 'gitBranch'}
                                    size={12}
                                    color={isCur() ? colors().jade : colors().muted}
                                  />
                                  <Text
                                    style={{
                                      flex: 1,
                                      fontSize: 12,
                                      fontWeight: isCur() ? 600 : 400,
                                      color: isCur() ? colors().ink : colors().secondary,
                                      numberOfLines: 1,
                                    }}
                                  >
                                    {b()}
                                  </Text>
                                </View>
                              );
                            }}
                          </Each>
                        </Scroll>
                      </View>
                    </Popover>
                    <View style={{ flex: 1 }} />
                    <Action
                      size="xs"
                      variant="ghost"
                      compact
                      icon="arrowDown"
                      id="git-pull"
                      text={t('git.pull')}
                      disabled={busy()}
                      on={() => syncRepo('pull')}
                    />
                    <Action
                      size="xs"
                      variant="ghost"
                      compact
                      icon="arrowUp"
                      id="git-push"
                      text={t('git.push')}
                      disabled={busy()}
                      on={() => syncRepo('push')}
                    />
                    <Action
                      size="xs"
                      variant="ghost"
                      compact
                      icon="refresh"
                      id="git-fetch"
                      text={t('git.fetch')}
                      disabled={busy()}
                      on={() => syncRepo('fetch')}
                    />
                    <Popover
                      open={stashPopoverOpen()}
                      onOpenChange={(e) => {
                        stashPopoverOpen.set(e.open);
                        if (e.open) loadStashes();
                      }}
                      placement="bottom"
                      popupStyle={{
                        ...card,
                        width: 260,
                        padding: 10,
                        gap: 8,
                        borderColor: colors().lineStrong,
                        boxShadow: colors().shadowMd,
                      }}
                      trigger={
                        <View
                          role="button"
                          testID="git-stash-trigger"
                          accessibilityLabel={t('git.stash')}
                          hoverStyle={{ backgroundColor: colors().hover }}
                          style={{
                            width: 26,
                            height: 24,
                            borderRadius: 6,
                            alignItems: 'center',
                            justifyContent: 'center',
                            cursor: 'pointer',
                          }}
                        >
                          <Icon name="archive" size={13} color={colors().secondary} />
                        </View>
                      }
                    >
                      <View testID="git-stash-popover" style={{ gap: 8 }}>
                        <View style={{ ...row, gap: 4 }}>
                          <Input
                            testID="git-stash-msg"
                            placeholder={t('git.stashPlaceholder')}
                            value={stashMsg()}
                            onChange={(e) => stashMsg.set(e.value)}
                            onSubmit={() => runStash({ kind: 'push', message: stashMsg() || null })}
                            style={compactInputStyle()}
                          />
                          <Action
                            size="xs"
                            primary
                            id="git-stash-push"
                            text={t('git.stashPush')}
                            disabled={busy()}
                            on={() => runStash({ kind: 'push', message: stashMsg() || null })}
                          />
                        </View>
                        <If
                          when={stashes().length > 0}
                          else={
                            <Text style={{ fontSize: 11.5, color: colors().muted }}>
                              {t('git.stashEmpty')}
                            </Text>
                          }
                        >
                          <Scroll style={{ maxHeight: 160 }} contentStyle={{ gap: 4 }}>
                            <Each of={stashes()} key={(entry) => String(entry.index)}>
                              {(entry) => (
                                <View
                                  style={{
                                    ...row,
                                    gap: 4,
                                    paddingVertical: 4,
                                    borderTopWidth: 1,
                                    borderColor: colors().line,
                                  }}
                                >
                                  <View style={{ flex: 1, minWidth: 0 }}>
                                    <Text
                                      style={{
                                        fontSize: 11.5,
                                        color: colors().ink,
                                        numberOfLines: 1,
                                      }}
                                    >
                                      {entry().message}
                                    </Text>
                                    <Text style={{ fontSize: 10, color: colors().muted }}>
                                      {'stash@{' + entry().index + '} · ' + entry().relative_time}
                                    </Text>
                                  </View>
                                  <Action
                                    size="xs"
                                    variant="subtle"
                                    id={'stash-pop-' + entry().index}
                                    text={t('git.stashPop')}
                                    on={() => runStash({ kind: 'pop', index: entry().index })}
                                  />
                                  <Action
                                    size="xs"
                                    danger
                                    id={'stash-drop-' + entry().index}
                                    text={t('git.stashDrop')}
                                    on={() => runStash({ kind: 'drop', index: entry().index })}
                                  />
                                </View>
                              )}
                            </Each>
                          </Scroll>
                        </If>
                      </View>
                    </Popover>
                  </If>
                  <Action
                    size="xs"
                    variant="ghost"
                    compact
                    icon="refresh"
                    id="Refresh Git"
                    text={t('inspector.refreshGit')}
                    on={refreshBranches}
                  />
                </View>

                {/* VS Code Top Commit Box (Local only) */}
                <If
                  when={!isSsh()}
                  else={
                    <Text style={{ fontSize: 11, color: colors().muted }}>
                      {t('ssh.remoteReadOnlyHint')}
                    </Text>
                  }
                >
                  <View style={{ ...row, gap: 5 }}>
                    <Input
                      testID="git-commit-msg"
                      placeholder={t('inspector.commitPlaceholder')}
                      value={commitMsg()}
                      onChange={(e) => commitMsg.set(e.value)}
                      onSubmit={commit}
                      style={compactInputStyle()}
                    />
                    <Action
                      size="xs"
                      primary
                      icon="check"
                      id="Commit"
                      text={t('inspector.commit')}
                      disabled={busy() || !commitMsg().trim()}
                      on={commit}
                    />
                  </View>
                </If>

                {/* Unified Collapsible VS Code Accordion Sections */}
                <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ gap: 2, paddingBottom: 14 }}>
                  {/* 1. Staged Changes */}
                  <If when={stagedChanges().length > 0}>
                    <View style={{ borderTopWidth: 1, borderColor: colors().line, paddingTop: 4 }}>
                      <View style={{ ...row, height: 26, gap: 4 }}>
                        <View
                          role="button"
                          onPress={() => stagedOpen.set(!stagedOpen())}
                          style={{ ...row, flex: 1, gap: 5, cursor: 'pointer' }}
                        >
                          <Icon
                            name={stagedOpen() ? 'chevronDown' : 'chevronRight'}
                            size={11}
                            color={colors().muted}
                          />
                          <Text
                            style={{
                              fontSize: 11,
                              fontWeight: 600,
                              color: colors().secondary,
                              flexShrink: 1,
                            }}
                          >
                            {t('git.stagedChanges')}
                          </Text>
                          <View
                            style={{
                              paddingHorizontal: 5,
                              paddingVertical: 0.5,
                              borderRadius: 8,
                              backgroundColor: colors().subtle,
                            }}
                          >
                            <Text
                              style={{
                                fontSize: 10,
                                fontWeight: 600,
                                color: colors().jade,
                                fontVariant: ['tabular-nums'],
                              }}
                            >
                              {String(stagedChanges().length)}
                            </Text>
                          </View>
                        </View>
                        <If when={!isSsh()}>
                          <Action
                            size="xs"
                            variant="ghost"
                            compact
                            icon="minus"
                            id="Unstage All"
                            text={t('git.unstageAll')}
                            on={() => stageFiles(stagedChanges().map((c) => c.path), false)}
                          />
                        </If>
                      </View>
                      <If when={stagedOpen()}>
                        <View style={{ gap: 1, paddingBottom: 4 }}>
                          <Each of={stagedChanges()} key={(c) => 's:' + c.path}>
                            {(c) => {
                              const parts = () => splitRelPath(c().path);
                              const code = () => c().index_status;
                              return (
                                <View
                                  hoverStyle={{ backgroundColor: colors().hover }}
                                  style={{
                                    ...row,
                                    height: 26,
                                    paddingLeft: 14,
                                    paddingRight: 2,
                                    borderRadius: 6,
                                    gap: 4,
                                  }}
                                >
                                  <View
                                    role="button"
                                    testID={'git-staged-' + c().path}
                                    accessibilityLabel={code() + ' ' + c().path}
                                    onPress={() => inspectDiff(c().path, true)}
                                    style={{ ...row, flex: 1, minWidth: 0, gap: 5, cursor: 'pointer' }}
                                  >
                                    <Text
                                      style={{
                                        fontSize: 12,
                                        color: colors().ink,
                                        numberOfLines: 1,
                                        flexShrink: 1,
                                      }}
                                    >
                                      {parts().name}
                                    </Text>
                                    <If when={parts().dir}>
                                      <Text
                                        style={{
                                          fontSize: 10.5,
                                          color: colors().muted,
                                          numberOfLines: 1,
                                          flex: 1,
                                        }}
                                      >
                                        {parts().dir}
                                      </Text>
                                    </If>
                                  </View>
                                  <Action
                                    size="xs"
                                    variant="ghost"
                                    compact
                                    icon="fileText"
                                    id={'Open ' + c().path}
                                    text={t('git.openFile')}
                                    on={() => openChangedFile(c().path)}
                                  />
                                  <If when={!isSsh()}>
                                    <Action
                                      size="xs"
                                      variant="ghost"
                                      compact
                                      icon="minus"
                                      id="Unstage"
                                      text={t('inspector.unstage')}
                                      on={() => stageFiles([c().path], false)}
                                    />
                                  </If>
                                  <Text
                                    style={{
                                      fontFamily: 'monospace',
                                      fontSize: 11,
                                      fontWeight: 700,
                                      color: statusBadgeColor(code()),
                                      minWidth: 14,
                                      textAlign: 'center',
                                    }}
                                  >
                                    {code()}
                                  </Text>
                                </View>
                              );
                            }}
                          </Each>
                        </View>
                      </If>
                    </View>
                  </If>

                  {/* 2. Unstaged / Untracked Changes */}
                  <View style={{ borderTopWidth: 1, borderColor: colors().line, paddingTop: 4 }}>
                    <View style={{ ...row, height: 26, gap: 4 }}>
                      <View
                        role="button"
                        onPress={() => changesOpen.set(!changesOpen())}
                        style={{ ...row, flex: 1, gap: 5, cursor: 'pointer' }}
                      >
                        <Icon
                          name={changesOpen() ? 'chevronDown' : 'chevronRight'}
                          size={11}
                          color={colors().muted}
                        />
                        <Text
                          style={{
                            fontSize: 11,
                            fontWeight: 600,
                            color: colors().secondary,
                            flexShrink: 1,
                          }}
                        >
                          {t('git.changes')}
                        </Text>
                        <View
                          style={{
                            paddingHorizontal: 5,
                            paddingVertical: 0.5,
                            borderRadius: 8,
                            backgroundColor: colors().subtle,
                          }}
                        >
                          <Text
                            style={{
                              fontSize: 10,
                              fontWeight: 600,
                              color:
                                unstagedChanges().length > 0 ? colors().amber : colors().muted,
                              fontVariant: ['tabular-nums'],
                            }}
                          >
                            {String(unstagedChanges().length)}
                          </Text>
                        </View>
                      </View>
                      <If when={!isSsh() && unstagedChanges().length > 0}>
                        <Action
                          size="xs"
                          variant="ghost"
                          compact
                          icon="plus"
                          id="Stage All"
                          text={t('inspector.stageAll')}
                          on={() => stageFiles(unstagedChanges().map((c) => c.path), true)}
                        />
                      </If>
                    </View>
                    <If when={changesOpen()}>
                      <View style={{ gap: 1, paddingBottom: 4 }}>
                        <If when={unstagedChanges().length === 0 && stagedChanges().length === 0}>
                          <Text
                            style={{
                              fontSize: 11.5,
                              color: colors().muted,
                              paddingLeft: 16,
                              paddingVertical: 6,
                            }}
                          >
                            {t('git.noChanges')}
                          </Text>
                        </If>
                        <Each of={unstagedChanges()} key={(c) => 'u:' + c.path}>
                          {(c) => {
                            const parts = () => splitRelPath(c().path);
                            const badge = () =>
                              c().index_status === '?' ? 'U' : c().worktree_status;
                            const isArmed = () => confirmDiscardPath() === c().path;
                            return (
                              <View
                                hoverStyle={{ backgroundColor: colors().hover }}
                                style={{
                                  ...row,
                                  height: 26,
                                  paddingLeft: 14,
                                  paddingRight: 2,
                                  borderRadius: 6,
                                  gap: 3,
                                }}
                              >
                                <View
                                  role="button"
                                  testID={'git-change-' + c().path}
                                  accessibilityLabel={badge() + ' ' + c().path}
                                  onPress={() => inspectDiff(c().path, false)}
                                  style={{ ...row, flex: 1, minWidth: 0, gap: 5, cursor: 'pointer' }}
                                >
                                  <Text
                                    style={{
                                      fontSize: 12,
                                      color: colors().ink,
                                      numberOfLines: 1,
                                      flexShrink: 1,
                                    }}
                                  >
                                    {parts().name}
                                  </Text>
                                  <If when={parts().dir}>
                                    <Text
                                      style={{
                                        fontSize: 10.5,
                                        color: colors().muted,
                                        numberOfLines: 1,
                                        flex: 1,
                                      }}
                                    >
                                      {parts().dir}
                                    </Text>
                                  </If>
                                </View>
                                <Action
                                  size="xs"
                                  variant="ghost"
                                  compact
                                  icon="fileText"
                                  id={'Open ' + c().path}
                                  text={t('git.openFile')}
                                  on={() => openChangedFile(c().path)}
                                />
                                <If when={!isSsh()}>
                                  <If
                                    when={isArmed()}
                                    else={
                                      <Action
                                        size="xs"
                                        variant="ghost"
                                        compact
                                        icon="rotateCcw"
                                        id={'Discard ' + c().path}
                                        text={t('git.discard')}
                                        on={() => confirmDiscardPath.set(c().path)}
                                      />
                                    }
                                  >
                                    <Action
                                      size="xs"
                                      danger
                                      id={'Confirm discard ' + c().path}
                                      text={t('git.discardConfirm')}
                                      on={() => discardFile(c().path)}
                                    />
                                  </If>
                                  <Action
                                    size="xs"
                                    variant="ghost"
                                    compact
                                    icon="plus"
                                    id="Stage"
                                    text={t('inspector.stage')}
                                    on={() => stageFiles([c().path], true)}
                                  />
                                </If>
                                <Text
                                  style={{
                                    fontFamily: 'monospace',
                                    fontSize: 11,
                                    fontWeight: 700,
                                    color: statusBadgeColor(badge()),
                                    minWidth: 14,
                                    textAlign: 'center',
                                  }}
                                >
                                  {badge()}
                                </Text>
                              </View>
                            );
                          }}
                        </Each>
                      </View>
                    </If>
                  </View>

                  {/* 3. Inline Diff Preview */}
                  <If when={diffPatch()}>
                    <View
                      style={{
                        borderTopWidth: 1,
                        borderColor: colors().line,
                        paddingTop: 6,
                        paddingBottom: 6,
                        gap: 5,
                      }}
                    >
                      <View style={{ ...row, gap: 6 }}>
                        <Text
                          style={{
                            fontSize: 11,
                            fontWeight: 600,
                            color: colors().muted,
                            flex: 1,
                            numberOfLines: 1,
                          }}
                        >
                          {t('inspector.diffHeader', {
                            path: diffPath(),
                            trunc: diffTruncated() ? t('inspector.truncated') : '',
                          })}
                        </Text>
                        <Action
                          size="xs"
                          variant="ghost"
                          compact
                          icon="close"
                          id="close-git-diff"
                          text={t('git.closeDiff')}
                          on={() => {
                            diffPath.set('');
                            diffPatch.set('');
                          }}
                        />
                      </View>
                      <Patch patch={diffPatch()} path={diffPath()} />
                    </View>
                  </If>

                  {/* 4. Commits History (Collapsible Accordion) */}
                  <If when={!isSsh()}>
                    <View
                      testID="git-section-commits"
                      style={{ borderTopWidth: 1, borderColor: colors().line, paddingTop: 4 }}
                    >
                      <View
                        role="button"
                        testID="toggle-git-commits"
                        accessibilityLabel={t('git.commits')}
                        onPress={() => {
                          const next = !commitsOpen();
                          commitsOpen.set(next);
                          if (next) loadCommits();
                        }}
                        style={{ ...row, height: 26, gap: 5, cursor: 'pointer' }}
                      >
                        <Icon
                          name={commitsOpen() ? 'chevronDown' : 'chevronRight'}
                          size={11}
                          color={colors().muted}
                        />
                        <Icon name="gitCommit" size={12} color={colors().secondary} />
                        <Text
                          style={{
                            fontSize: 11,
                            fontWeight: 600,
                            color: colors().secondary,
                            flex: 1,
                          }}
                        >
                          {t('git.commits')}
                        </Text>
                        <If when={commits().length > 0}>
                          <Text
                            style={{
                              fontSize: 10,
                              color: colors().muted,
                              fontVariant: ['tabular-nums'],
                            }}
                          >
                            {String(commits().length)}
                          </Text>
                        </If>
                      </View>
                      <If when={commitsOpen()}>
                        <View style={{ gap: 2, paddingBottom: 4 }}>
                          <If
                            when={commits().length > 0}
                            else={
                              <Text
                                style={{
                                  fontSize: 11.5,
                                  color: colors().muted,
                                  paddingLeft: 16,
                                  paddingVertical: 4,
                                }}
                              >
                                {t('git.noCommits')}
                              </Text>
                            }
                          >
                            <Each of={commits()} key={(item) => item.hash}>
                              {(item) => (
                                <View
                                  role="button"
                                  testID={'git-commit-' + item().short_hash}
                                  accessibilityLabel={item().subject}
                                  onPress={() =>
                                    inspectDiff(null, false, null, undefined, item().hash)
                                  }
                                  hoverStyle={{ backgroundColor: colors().hover }}
                                  style={{
                                    paddingLeft: 14,
                                    paddingRight: 6,
                                    paddingVertical: 4,
                                    borderRadius: 6,
                                    gap: 2,
                                    cursor: 'pointer',
                                  }}
                                >
                                  <View style={{ ...row, gap: 5 }}>
                                    <Text
                                      style={{
                                        fontFamily: 'monospace',
                                        fontSize: 10.5,
                                        color: colors().jade,
                                        fontWeight: 600,
                                      }}
                                    >
                                      {item().short_hash}
                                    </Text>
                                    <Text
                                      style={{
                                        flex: 1,
                                        fontSize: 11.5,
                                        color: colors().ink,
                                        numberOfLines: 1,
                                      }}
                                    >
                                      {item().subject}
                                    </Text>
                                    <Text
                                      style={{
                                        fontSize: 10,
                                        color: colors().muted,
                                        fontVariant: ['tabular-nums'],
                                      }}
                                    >
                                      {item().relative_time}
                                    </Text>
                                  </View>
                                  <If when={(item().refs?.length ?? 0) > 0}>
                                    <View style={{ ...wrap, gap: 3 }}>
                                      <Each of={item().refs ?? []} key={(r) => r}>
                                        {(r) => (
                                          <Text
                                            style={{
                                              fontSize: 9.5,
                                              fontWeight: 600,
                                              color: colors().jade,
                                              backgroundColor: colors().soft,
                                              paddingHorizontal: 5,
                                              paddingVertical: 0.5,
                                              borderRadius: 4,
                                            }}
                                          >
                                            {r()}
                                          </Text>
                                        )}
                                      </Each>
                                    </View>
                                  </If>
                                </View>
                              )}
                            </Each>
                          </If>
                        </View>
                      </If>
                    </View>
                  </If>

                  {/* 5. Parallel Worktrees (Collapsible Accordion) */}
                  <If when={!isSsh()}>
                    <View
                      testID="git-section-worktrees"
                      style={{ borderTopWidth: 1, borderColor: colors().line, paddingTop: 4 }}
                    >
                      <View
                        role="button"
                        testID="toggle-git-worktrees"
                        accessibilityLabel={t('git.worktrees')}
                        onPress={() => worktreesOpen.set(!worktreesOpen())}
                        style={{ ...row, height: 26, gap: 5, cursor: 'pointer' }}
                      >
                        <Icon
                          name={worktreesOpen() ? 'chevronDown' : 'chevronRight'}
                          size={11}
                          color={colors().muted}
                        />
                        <Icon name="folder" size={12} color={colors().secondary} />
                        <Text
                          style={{
                            fontSize: 11,
                            fontWeight: 600,
                            color: colors().secondary,
                            flex: 1,
                          }}
                        >
                          {t('git.worktrees')}
                        </Text>
                        <Text
                          style={{
                            fontSize: 10,
                            color: colors().muted,
                            fontVariant: ['tabular-nums'],
                          }}
                        >
                          {String(worktrees().length)}
                        </Text>
                      </View>
                      <If when={worktreesOpen()}>
                        <View style={{ gap: 6, paddingLeft: 12, paddingTop: 4, paddingBottom: 4 }}>
                          <View style={{ ...row, gap: 4 }}>
                            <Input
                              testID="worktree-name"
                              placeholder={t('inspector.worktreePlaceholder')}
                              value={wtName()}
                              onChange={(e) => wtName.set(e.value)}
                              onSubmit={addWorktree}
                              style={compactInputStyle()}
                            />
                            <Action
                              size="xs"
                              variant="subtle"
                              id="+ Worktree"
                              text={t('inspector.addWorktree')}
                              on={addWorktree}
                            />
                          </View>
                          <Each of={worktrees()} key={(w) => w.path}>
                            {(wt) => (
                              <View
                                style={{
                                  gap: 4,
                                  paddingVertical: 5,
                                  borderTopWidth: 1,
                                  borderColor: colors().line,
                                }}
                              >
                                <Text style={{ fontSize: 12, fontWeight: 600, color: colors().ink }}>
                                  {(wt().branch || t('inspector.detached')) +
                                    (wt().is_main ? t('inspector.mainTag') : '')}
                                </Text>
                                <Text style={{ fontSize: 10.5, color: colors().muted, numberOfLines: 1 }}>
                                  {wt().path}
                                </Text>
                                <If when={!wt().is_main}>
                                  <View style={{ ...wrap, gap: 4 }}>
                                    <Action
                                      size="xs"
                                      variant="subtle"
                                      id="Diff vs Base"
                                      text={t('inspector.diffVsBase')}
                                      on={() =>
                                        inspectDiff(
                                          null,
                                          false,
                                          worktrees().find((w) => w.is_main)?.branch ||
                                            currentBranch() ||
                                            'main',
                                          wt().path,
                                        )
                                      }
                                    />
                                    <Action
                                      size="xs"
                                      active
                                      id="Merge & Remove"
                                      text={t('inspector.mergeRemove')}
                                      disabled={busy()}
                                      on={() => mergeWorktree(wt())}
                                    />
                                    <Action
                                      size="xs"
                                      danger
                                      id="Remove worktree"
                                      text={t('inspector.removeWorktree')}
                                      disabled={busy()}
                                      on={() => removeWorktree(wt())}
                                    />
                                  </View>
                                </If>
                              </View>
                            )}
                          </Each>
                        </View>
                      </If>
                    </View>
                  </If>
                </Scroll>
              </View>
            }
          >
            {/* Empty Non-Git Repository State (VS Code style) */}
            <View
              testID="git-empty-repo"
              style={{
                flex: 1,
                alignItems: 'center',
                justifyContent: 'center',
                paddingHorizontal: 20,
                gap: 10,
              }}
            >
              <View
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: 12,
                  backgroundColor: colors().subtle,
                  borderWidth: 1,
                  borderColor: colors().line,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Icon name="gitBranch" size={20} color={colors().muted} />
              </View>
              <Text
                style={{
                  fontSize: 13.5,
                  fontWeight: 600,
                  color: colors().ink,
                  textAlign: 'center',
                }}
              >
                {t('git.emptyRepoTitle')}
              </Text>
              <Text
                style={{
                  fontSize: 11.5,
                  color: colors().muted,
                  textAlign: 'center',
                  lineHeight: 17,
                }}
              >
                {t('git.emptyRepoHint')}
              </Text>
              <If when={!isSsh()}>
                <Action
                  size="sm"
                  primary
                  id="Initialize Repository"
                  text={t('git.initRepo')}
                  disabled={busy()}
                  on={initRepo}
                />
              </If>
            </View>
          </If>
        </If>

        <If when={tab() === 'Monitor'}>
          <Scroll style={{ flex: 1 }} contentStyle={{ gap: 8, paddingBottom: 12 }}>
            <View testID="monitor-header-card" style={{ ...card, padding: 10, gap: 6 }}>
              <View style={{ ...row, gap: 6 }}>
                <Text
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    color: colors().ink,
                    flex: 1,
                    numberOfLines: 1,
                  }}
                >
                  {isSsh()
                    ? '🖥 ' +
                      t('monitor.remoteSampling', {
                        host: s.sshHostLabel(p.node, p.sshHostId),
                      })
                    : '💻 ' + t('monitor.localSampling')}
                </Text>
                <If when={monitorSnap()?.latency_ms != null}>
                  <View
                    testID="monitor-latency-pill"
                    style={{
                      paddingHorizontal: 6,
                      paddingVertical: 1,
                      borderRadius: 5,
                      backgroundColor: colors().soft,
                      borderWidth: 1,
                      borderColor: colors().focusRing,
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 10.5,
                        fontWeight: 600,
                        color: colors().jade,
                        fontVariant: ['tabular-nums'],
                      }}
                    >
                      {monitorSnap()!.latency_ms + 'ms'}
                    </Text>
                  </View>
                </If>
                <Action
                  size="xs"
                  compact
                  icon="refresh"
                  id="Refresh monitor"
                  text={t('common.refresh')}
                  disabled={monitorLoading()}
                  on={() => queryMonitor(true, pollEpoch, true)}
                />
              </View>
              <Text style={{ fontSize: 11, color: colors().muted }}>
                {t('monitor.zeroSysinfoCaption')}
              </Text>
              <Flag
                id="monitor-alert-toggle"
                text={t('monitor.alertToggle', { pct: s.w.monitorAlertThreshold() })}
                checked={s.w.monitorAlertsEnabled()}
                set={(v) => s.w.monitorAlertsEnabled.set(v)}
              />
            </View>

            <If when={monitorError()}>
              <View
                style={{
                  ...card,
                  padding: 10,
                  borderColor: colors().danger,
                  backgroundColor: colors().dangerSoft,
                }}
              >
                <Text style={{ fontSize: 11.5, color: colors().danger }}>
                  {t('monitor.error', { msg: monitorError() })}
                </Text>
              </View>
            </If>

            <If
              when={monitorSnap()}
              else={
                <View style={{ ...card, padding: 12, alignItems: 'center' }}>
                  <Text style={{ fontSize: 12, color: colors().muted }}>{t('common.loading')}</Text>
                </View>
              }
            >
              {(snap) => (
                <View style={{ gap: 8 }}>
                  <View testID="monitor-metrics-card" style={{ ...card, padding: 10, gap: 10 }}>
                    <MeterBar
                      testID="monitor-cpu-meter"
                      label={t('monitor.cpu')}
                      meta={t('monitor.cores', { n: snap().cores })}
                      pct={snap().cpu_percent}
                    />
                    <MeterBar
                      testID="monitor-mem-meter"
                      label={t('monitor.memory')}
                      meta={
                        formatBytes(snap().mem_used_bytes) +
                        ' / ' +
                        formatBytes(snap().mem_total_bytes)
                      }
                      pct={pctOf(snap().mem_used_bytes, snap().mem_total_bytes)}
                    />
                    <MeterBar
                      testID="monitor-disk-meter"
                      label={
                        t('monitor.disk') +
                        (snap().disk_mount ? ' (' + snap().disk_mount + ')' : '')
                      }
                      meta={
                        snap().disk_total_bytes > 0
                          ? formatBytes(snap().disk_used_bytes) +
                            ' / ' +
                            formatBytes(snap().disk_total_bytes)
                          : t('monitor.unavailable')
                      }
                      pct={pctOf(snap().disk_used_bytes, snap().disk_total_bytes)}
                    />
                    <View
                      testID="monitor-net-row"
                      style={{
                        ...row,
                        paddingTop: 6,
                        borderTopWidth: 1,
                        borderColor: colors().line,
                      }}
                    >
                      <Text style={{ fontSize: 11.5, fontWeight: 600, color: colors().ink, flex: 1 }}>
                        {t('monitor.network')}
                      </Text>
                      <Text
                        style={{
                          fontFamily: 'monospace',
                          fontSize: 11,
                          color: colors().secondary,
                          fontVariant: ['tabular-nums'],
                        }}
                      >
                        {snap().net_down_bps != null || snap().net_up_bps != null
                          ? `↓ ${formatRate(snap().net_down_bps)} / ↑ ${formatRate(snap().net_up_bps)}`
                          : t('monitor.unavailable')}
                      </Text>
                    </View>
                  </View>

                  <View testID="monitor-top-procs" style={{ ...card, padding: 10, gap: 6 }}>
                    <Text style={{ fontSize: 11, fontWeight: 600, color: colors().muted }}>
                      {t('monitor.topProcs')}
                    </Text>
                    <If
                      when={snap().top_processes.length > 0}
                      else={
                        <Text style={{ fontSize: 11.5, color: colors().muted }}>
                          {t('monitor.noProcs')}
                        </Text>
                      }
                    >
                      <Each of={snap().top_processes} key={(proc) => String(proc.pid)}>
                        {(proc) => (
                          <View
                            style={{
                              ...row,
                              gap: 6,
                              paddingVertical: 3,
                              borderTopWidth: 1,
                              borderColor: colors().line,
                            }}
                          >
                            <Text
                              style={{
                                flex: 1,
                                fontFamily: 'monospace',
                                fontSize: 11.5,
                                color: colors().ink,
                                numberOfLines: 1,
                              }}
                            >
                              {proc().name}
                            </Text>
                            <Text
                              style={{
                                fontFamily: 'monospace',
                                fontSize: 11,
                                fontWeight: 600,
                                color: meterColor(proc().cpu_percent),
                                fontVariant: ['tabular-nums'],
                              }}
                            >
                              {proc().cpu_percent.toFixed(1) + '%'}
                            </Text>
                            <Text
                              style={{
                                fontFamily: 'monospace',
                                fontSize: 11,
                                color: colors().secondary,
                                fontVariant: ['tabular-nums'],
                                minWidth: 56,
                                textAlign: 'right',
                              }}
                            >
                              {formatBytes(proc().memory_bytes)}
                            </Text>
                          </View>
                        )}
                      </Each>
                    </If>
                  </View>
                </View>
              )}
            </If>
          </Scroll>
        </If>

        <If when={tab() === 'Recipes'}>
          <Scroll style={{ flex: 1 }} contentStyle={{ gap: 10, paddingBottom: 12 }}>
            <View testID="notification-center" style={{ ...card, padding: 10, gap: 6 }}>
              <View style={row}>
                <Text style={{ fontSize: 11, fontWeight: 600, color: colors().muted, flex: 1 }}>
                  {t('notice.header', { n: s.w.notifications().length })}
                </Text>
                <If when={s.w.notifications().length > 0}>
                  <Action
                    size="xs"
                    variant="subtle"
                    id="clear-notifications"
                    text={t('notice.clear')}
                    on={() => s.w.clearNotifications()}
                  />
                </If>
              </View>
              <If
                when={s.w.notifications().length > 0}
                else={
                  <Text style={{ fontSize: 11.5, color: colors().muted }}>{t('notice.empty')}</Text>
                }
              >
                <Each of={s.w.notifications()} key={(item) => item.id}>
                  {(item) => {
                    const toneColor = () =>
                      item().tone === 'danger'
                        ? colors().danger
                        : item().tone === 'warning'
                          ? colors().amber
                          : colors().jade;
                    return (
                      <View
                        testID={'notice-' + item().id}
                        role="button"
                        accessibilityLabel={item().title}
                        onPress={() => {
                          const pid = item().paneId;
                          if (!pid) return;
                          const target = s.panes().find((pane) => pane.id === pid);
                          if (target) s.focus(target);
                        }}
                        hoverStyle={{ backgroundColor: colors().hover }}
                        style={{
                          paddingHorizontal: 8,
                          paddingVertical: 6,
                          borderRadius: 7,
                          borderCurve: 'continuous',
                          borderLeftWidth: 2,
                          borderLeftColor: toneColor(),
                          backgroundColor: colors().subtle,
                          gap: 2,
                          cursor: item().paneId ? 'pointer' : 'default',
                        }}
                      >
                        <View style={{ ...row, gap: 6 }}>
                          <Text
                            style={{
                              fontSize: 10,
                              fontWeight: 600,
                              color: toneColor(),
                            }}
                          >
                            {t(('notice.kind.' + item().kind) as MessageKey)}
                          </Text>
                          <Text
                            style={{
                              flex: 1,
                              fontSize: 11.5,
                              fontWeight: 600,
                              color: colors().ink,
                              numberOfLines: 1,
                            }}
                          >
                            {item().title}
                          </Text>
                          <Text
                            style={{
                              fontSize: 10.5,
                              color: colors().muted,
                              fontVariant: ['tabular-nums'],
                            }}
                          >
                            {compactAge(item().timestamp, Date.now(), false, appLocale())}
                          </Text>
                        </View>
                        <If when={item().detail}>
                          <Text
                            style={{
                              fontSize: 11,
                              color: colors().secondary,
                              numberOfLines: 2,
                            }}
                          >
                            {item().detail}
                          </Text>
                        </If>
                      </View>
                    );
                  }}
                </Each>
              </If>
            </View>

            <View style={{ gap: 6 }}>
              <Text style={{ fontSize: 11, fontWeight: 600, color: colors().muted }}>
                {t('inspector.recipesHeader')}
              </Text>
              <View style={{ ...wrap, gap: 4 }}>
                <Each of={machine()?.recipes}>
                  {(recipe) => (
                    <Action
                      size="xs"
                      variant="subtle"
                      icon="play"
                      id={'Run ' + recipe()}
                      text={t('inspector.runRecipe', { name: recipe() })}
                      on={() => s.recipe(p, recipe())}
                    />
                  )}
                </Each>
              </View>
              <If when={p.recipe()}>
                <View selectable style={{ ...card, padding: 10 }}>
                  <Text style={{ fontFamily: 'monospace', fontSize: 12, color: colors().ink }}>
                    {p.recipe()}
                  </Text>
                </View>
              </If>
            </View>
          </Scroll>
        </If>
      </View>
    </View>
  );
}
