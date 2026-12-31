import { cleanup, effect, signal, Scroll, Text, View } from 'nsh';
import { Editor, Input } from 'nsh/base';
import { colors } from '../theme';
import { appLocale, t, type MessageKey } from '../i18n';
import { joinPath, type Pane, type Studio } from '../studio';
import { compactAge, leaf } from '../sessions';
import { useTitleBar } from './Chrome';
import { Action, Flag, Segments, card, row, wrap } from './kit';
import { Patch } from './StreamMessage';
import type { InspectorTab } from '../workspace';
import type { FileEntry, MonitorData, WorktreeInfo } from '../types';

const editors = { cursor: 'Cursor', vscode: 'VS Code', zed: 'Zed', finder: 'Finder' };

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

  // Git & Worktrees tab state
  const currentBranch = signal<string | null>(null),
    branches = signal<string[]>([]),
    worktrees = signal<WorktreeInfo[]>([]),
    newBranch = signal(''),
    commitMsg = signal(''),
    wtName = signal(''),
    diffPath = signal(''),
    diffPatch = signal(''),
    diffTruncated = signal(false),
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

  const refreshBranches = () => {
    s.refreshGit(p);
    if (p.sshHostId) {
      currentBranch.set(null);
      branches.set([]);
      worktrees.set([]);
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
      .catch(() => {});
  };

  const inspectDiff = (
    path: string | null,
    staged: boolean,
    baseRef?: string | null,
    cwdOverride?: string,
  ) => {
    const req = p.sshHostId
      ? { op: 'ssh.git_diff', ssh_host_id: p.sshHostId, cwd: cwdOverride ?? p.cwd, path }
      : {
          op: 'local.git_diff',
          cwd: cwdOverride ?? p.cwd,
          path,
          staged,
          base_ref: baseRef ?? null,
        };
    void s
      .request(p.node, req)
      .then((r) => {
        if (r.op === 'local.git_diff_preview') {
          diffPath.set(path || baseRef || t('inspector.workspaceDiff'));
          diffPatch.set(r.unified_diff || t('inspector.noDiff'));
          diffTruncated.set(r.truncated);
        }
      })
      .catch(s.fail);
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

  const commit = () => {
    const msg = commitMsg().trim();
    if (!msg || busy()) return;
    busy.set(true);
    void s
      .request(p.node, { op: 'local.git_commit', cwd: p.cwd, message: msg })
      .then((r) => {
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
        }
      })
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
    if (current === 'Files') loadDir(p.cwd);
    else if (current === 'Git & Worktrees') refreshBranches();
    else if (current === 'Monitor') {
      const epoch = pollEpoch;
      let tick = 0;
      const poll = () => {
        const includeDisk = tick === 0 || tick % 6 === 0;
        tick++;
        queryMonitor(includeDisk, epoch);
      };
      poll();
      pollTimer = setInterval(poll, p.sshHostId ? 3000 : 1500);
    }
  });

  const parentDir = () =>
    dir().slice(0, Math.max(p.cwd.length, dir().lastIndexOf('/'), dir().lastIndexOf('\\')));
  const machine = () => s.w.nodes.find((n) => n.node_id === p.node);
  const git = () => p.git();
  const untrackedCount = () =>
    git()?.changes.filter((c) => c.index_status === '?' || c.worktree_status === '?').length ?? 0;
  const gitSummary = () =>
    git()
      ? t('inspector.gitSummary', {
          branch: git()!.branch || t('inspector.detached'),
          changed: git()!.changes.length - untrackedCount(),
          untracked: untrackedCount(),
        })
      : p.gitError()
        ? t('inspector.gitUnavailable')
        : t('inspector.gitStatus');
  const stagedChanges = () =>
    (p.git()?.changes ?? []).filter((c) => c.index_status !== ' ' && c.index_status !== '?');
  const unstagedChanges = () =>
    (p.git()?.changes ?? []).filter((c) => c.worktree_status !== ' ' || c.index_status === '?');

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
        <View style={{ gap: 6, paddingBottom: 8, borderBottomWidth: 1, borderColor: colors().line }}>
          <Text style={{ fontSize: 11, color: colors().muted, numberOfLines: 1 }}>
            {(isSsh() ? 'ssh://' + s.sshHostLabel(p.node, p.sshHostId) : s.machine(p.node)) +
              ' · ' +
              p.cwd}
          </Text>
          <View style={{ ...wrap, gap: 4 }}>
            <Action
              size="xs"
              variant="subtle"
              id="git-status"
              icon="gitBranch"
              text={gitSummary()}
              active={tab() === 'Git & Worktrees'}
              on={() => {
                tab.set('Git & Worktrees');
                refreshBranches();
              }}
            />
          </View>
          <If when={!isSsh()}>
            <View style={{ ...wrap, gap: 4 }}>
              <Each of={Object.entries(editors)}>
                {(item) => (
                  <Action
                    size="xs"
                    variant="subtle"
                    icon="externalLink"
                    text={item()[1]}
                    on={() => s.openApp(p, item()[0])}
                  />
                )}
              </Each>
            </View>
          </If>
        </View>

        <Segments
          size="xs"
          items={['Files', 'Git & Worktrees', 'Monitor', 'Recipes']}
          labels={{
            Files: isSsh() ? t('ssh.sftpFiles') : t('inspector.tab.files'),
            'Git & Worktrees': t('inspector.tab.git'),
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
          <Scroll style={{ flex: 1 }} contentStyle={{ gap: 8, paddingBottom: 12 }}>
            <View style={{ ...card, padding: 10, gap: 7 }}>
              <View style={row}>
                <Text style={{ fontSize: 11, fontWeight: 600, color: colors().muted, flex: 1 }}>
                  {t('inspector.branchHeader', {
                    branch: currentBranch() || p.git()?.branch || t('inspector.detached'),
                  })}
                </Text>
                <If when={isSsh()}>
                  <Text
                    testID="remote-git-readonly"
                    style={{
                      fontSize: 10.5,
                      fontWeight: 600,
                      color: colors().amber,
                      backgroundColor: colors().subtle,
                      borderWidth: 1,
                      borderColor: colors().amber,
                      paddingHorizontal: 6,
                      paddingVertical: 1,
                      borderRadius: 5,
                    }}
                  >
                    {t('ssh.remoteReadOnly')}
                  </Text>
                </If>
                <Action
                  size="xs"
                  compact
                  icon="refresh"
                  id="Refresh Git"
                  text={t('inspector.refreshGit')}
                  on={refreshBranches}
                />
              </View>
              <If
                when={!isSsh()}
                else={
                  <Text style={{ fontSize: 11, color: colors().muted }}>
                    {t('ssh.remoteReadOnlyHint')}
                  </Text>
                }
              >
                <View style={{ ...wrap, gap: 4 }}>
                  <Each of={branches()} key={(b) => b}>
                    {(b) => (
                      <Action
                        size="xs"
                        variant="subtle"
                        text={b()}
                        active={b() === (currentBranch() || p.git()?.branch)}
                        on={() => checkout(b(), false)}
                      />
                    )}
                  </Each>
                </View>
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
              </If>
            </View>

            <View style={{ ...card, padding: 10, gap: 6 }}>
              <View style={row}>
                <Text style={{ fontSize: 11, fontWeight: 600, color: colors().muted, flex: 1 }}>
                  {t('inspector.stagedHeader', { n: stagedChanges().length })}
                </Text>
                <If when={!isSsh() && unstagedChanges().length > 0}>
                  <Action
                    size="xs"
                    id="Stage All"
                    text={t('inspector.stageAll')}
                    on={() => stageFiles(unstagedChanges().map((c) => c.path), true)}
                  />
                </If>
              </View>
              <Each of={stagedChanges()} key={(c) => 's:' + c.path}>
                {(c) => (
                  <View style={{ ...row, gap: 2, minHeight: 28 }}>
                    <View style={{ flex: 1 }}>
                      <Action
                        size="xs"
                        text={c().index_status + ' ' + c().path}
                        on={() => inspectDiff(c().path, true)}
                      />
                    </View>
                    <If when={!isSsh()}>
                      <Action
                        size="xs"
                        id="Unstage"
                        text={t('inspector.unstage')}
                        on={() => stageFiles([c().path], false)}
                      />
                    </If>
                  </View>
                )}
              </Each>
              <Text style={{ fontSize: 11, fontWeight: 600, color: colors().muted, paddingTop: 2 }}>
                {t('inspector.unstagedHeader', { n: unstagedChanges().length })}
              </Text>
              <Each of={unstagedChanges()} key={(c) => 'u:' + c.path}>
                {(c) => (
                  <View style={{ ...row, gap: 2, minHeight: 28 }}>
                    <View style={{ flex: 1 }}>
                      <Action
                        size="xs"
                        text={
                          (c().index_status === '?' ? '??' : c().worktree_status) + ' ' + c().path
                        }
                        on={() => inspectDiff(c().path, false)}
                      />
                    </View>
                    <If when={!isSsh()}>
                      <Action
                        size="xs"
                        id="Stage"
                        text={t('inspector.stage')}
                        on={() => stageFiles([c().path], true)}
                      />
                    </If>
                  </View>
                )}
              </Each>
              <If when={!isSsh()}>
                <View style={{ ...row, gap: 4, paddingTop: 2 }}>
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
                    id="Commit"
                    text={t('inspector.commit')}
                    disabled={busy() || !commitMsg().trim()}
                    on={commit}
                  />
                </View>
              </If>
            </View>

            <If when={diffPatch()}>
              <View style={{ ...card, padding: 10, gap: 6 }}>
                <Text style={{ fontSize: 11, fontWeight: 600, color: colors().muted }}>
                  {t('inspector.diffHeader', {
                    path: diffPath(),
                    trunc: diffTruncated() ? t('inspector.truncated') : '',
                  })}
                </Text>
                <Patch patch={diffPatch()} path={diffPath()} />
              </View>
            </If>

            <If when={!isSsh()}>
              <View style={{ ...card, padding: 10, gap: 6 }}>
                <Text style={{ fontSize: 11, fontWeight: 600, color: colors().muted }}>
                  {t('inspector.worktreesHeader', { n: worktrees().length })}
                </Text>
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
                      <Text style={{ fontSize: 11, color: colors().muted, numberOfLines: 1 }}>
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
          </Scroll>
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
