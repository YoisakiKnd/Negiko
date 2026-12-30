import { effect, signal, Scroll, Text, View } from 'nsh';
import { Editor, Input } from 'nsh/base';
import { colors } from '../theme';
import { joinPath, type Pane, type Studio } from '../studio';
import { leaf } from '../sessions';
import { Action, Segments, card, label, row, wrap } from './kit';
import { Patch } from './StreamMessage';
import type { FileEntry, WorktreeInfo } from '../types';

const editors = { cursor: 'Cursor', vscode: 'VS Code', zed: 'Zed', finder: 'Finder' };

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
  const tab = signal<'Files' | 'Git & Worktrees' | 'Recipes'>('Files');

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

  const loadDir = (path: string) => {
    dir.set(path);
    void s
      .request(p.node, { op: 'local.fs_tree', path })
      .then((r) => {
        if (r.op === 'local.fs_entries' && dir() === path) entries.set(r.entries);
      })
      .catch(s.fail);
  };

  const openFile = (path: string) => {
    statusMsg.set('');
    renaming.set(false);
    void s
      .request(p.node, { op: 'local.fs_read', path, max_bytes: 262144 })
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
    void s
      .request(p.node, {
        op: 'local.fs_save',
        path,
        content: editorText(),
        expected_sha256: expectedSha(),
      })
      .then((r) => {
        if (r.op === 'local.fs_saved') {
          expectedSha.set(r.sha256);
          dirty.set(false);
          statusMsg.set('Saved');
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
    void s
      .request(p.node, { op: 'local.fs_save', path, content: '', expected_sha256: 'absent' })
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
    void s
      .request(p.node, { op: 'local.mkdir', path })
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
    void s
      .request(p.node, { op: 'local.fs_rename', from_path: from, to_path: to })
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
    void s
      .request(p.node, { op: 'local.fs_delete', path })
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
    void s
      .request(p.node, {
        op: 'local.git_diff',
        cwd: cwdOverride ?? p.cwd,
        path,
        staged,
        base_ref: baseRef ?? null,
      })
      .then((r) => {
        if (r.op === 'local.git_diff_preview') {
          diffPath.set(path || baseRef || 'Workspace diff');
          diffPatch.set(r.unified_diff || '(No diff)');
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
            title: 'Committed ' + r.commit_hash,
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
            title: 'Worktree created',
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
            title: 'Merged worktree',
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

  effect(() => {
    const current = tab();
    if (current === 'Files') loadDir(p.cwd);
    else if (current === 'Git & Worktrees') refreshBranches();
  });

  const parentDir = () =>
    dir().slice(0, Math.max(p.cwd.length, dir().lastIndexOf('/'), dir().lastIndexOf('\\')));
  const machine = () => s.w.nodes.find((n) => n.node_id === p.node);
  const git = () => p.git();
  const untrackedCount = () =>
    git()?.changes.filter((c) => c.index_status === '?' || c.worktree_status === '?').length ?? 0;
  const gitSummary = () =>
    git()
      ? (git()!.branch || 'Detached') +
        ' · ' +
        (git()!.changes.length - untrackedCount()) +
        ' changed · ' +
        untrackedCount() +
        ' untracked'
      : p.gitError()
        ? 'Git unavailable'
        : 'Git status';
  const stagedChanges = () =>
    (p.git()?.changes ?? []).filter((c) => c.index_status !== ' ' && c.index_status !== '?');
  const unstagedChanges = () =>
    (p.git()?.changes ?? []).filter((c) => c.worktree_status !== ' ' || c.index_status === '?');

  return (
    <View
      testID="workspace-inspector"
      style={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        backgroundColor: colors().sidebar,
        padding: 10,
        gap: 8,
      }}
    >
      <View style={{ ...card, padding: 10, gap: 6 }}>
        <View style={row}>
          <Text style={{ color: colors().ink, fontWeight: 700, fontSize: 14, flex: 1 }}>
            {'Workspace · ' + leaf(p.cwd)}
          </Text>
          <Action compact icon="close" text="Close inspector" on={close} />
        </View>
        <Text style={{ ...label, numberOfLines: 1 }}>{s.machine(p.node) + ' · ' + p.cwd}</Text>
        <View style={wrap}>
          <Action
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
      </View>
      <Segments
        items={['Files', 'Git & Worktrees', 'Recipes']}
        value={tab()}
        set={(v) => tab.set(v as 'Files' | 'Git & Worktrees' | 'Recipes')}
      />

      <If when={tab() === 'Files'}>
        <View style={{ flex: 1, minHeight: 0, gap: 6 }}>
          <View style={wrap}>
            <Text style={{ ...label, flex: 1, numberOfLines: 1 }}>{dir()}</Text>
            <If when={dir() !== p.cwd}>
              <Action text="Up" on={() => loadDir(parentDir())} />
            </If>
            <Action compact icon="refresh" text="Refresh files" on={() => loadDir(dir())} />
          </View>
          <View style={row}>
            <Input
              testID="inspector-new-name"
              placeholder="New file or folder…"
              value={newName()}
              onChange={(e) => newName.set(e.value)}
              style={{
                flex: 1,
                fontSize: 12,
                padding: 7,
                borderRadius: 7,
                borderWidth: 1,
                borderColor: colors().line,
                color: colors().ink,
                backgroundColor: colors().canvas,
              }}
            />
            <Action text="+ File" on={createFile} />
            <Action text="+ Folder" on={createFolder} />
          </View>
          <Scroll style={{ maxHeight: selectedPath() ? 150 : undefined, flex: selectedPath() ? 0 : 1 }}>
            <View style={{ gap: 2 }}>
              <Each of={entries()} key={(e) => e.name}>
                {(entry) => (
                  <View style={row}>
                    <View style={{ flex: 1 }}>
                      <Action
                        active={selectedPath() === joinPath(dir(), entry().name)}
                        icon={entry().is_dir ? 'folder' : 'code'}
                        text={entry().name}
                        on={() => {
                          const target = joinPath(dir(), entry().name);
                          if (entry().is_dir) loadDir(target);
                          else openFile(target);
                        }}
                      />
                    </View>
                    <Action
                      compact
                      danger
                      icon="trash"
                      text={'Delete ' + entry().name}
                      on={() => doDelete(joinPath(dir(), entry().name))}
                    />
                  </View>
                )}
              </Each>
            </View>
          </Scroll>
          <If when={selectedPath()}>
            <View style={{ flex: 1, minHeight: 160, gap: 6 }}>
              <View style={wrap}>
                <Text style={{ ...label, flex: 1, numberOfLines: 1 }}>
                  {leaf(selectedPath()) + (dirty() ? ' •' : '') + (statusMsg() ? ' · ' + statusMsg() : '')}
                </Text>
                <Action
                  primary
                  text={saving() ? 'Saving…' : 'Save file'}
                  disabled={saving()}
                  on={saveFile}
                />
                <Action
                  text="Rename file"
                  on={() => {
                    renameTo.set(leaf(selectedPath()));
                    renaming.set(!renaming());
                  }}
                />
              </View>
              <If when={renaming()}>
                <View style={row}>
                  <Input
                    testID="inspector-rename-input"
                    value={renameTo()}
                    onChange={(e) => renameTo.set(e.value)}
                    onSubmit={doRename}
                    style={{
                      flex: 1,
                      fontSize: 12,
                      padding: 6,
                      borderRadius: 6,
                      borderWidth: 1,
                      borderColor: colors().line,
                      color: colors().ink,
                      backgroundColor: colors().canvas,
                    }}
                  />
                  <Action primary text="Apply rename" on={doRename} />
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
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: colors().line,
                  backgroundColor: colors().canvas,
                }}
              />
            </View>
          </If>
        </View>
      </If>

      <If when={tab() === 'Git & Worktrees'}>
        <Scroll style={{ flex: 1 }} contentStyle={{ gap: 10, paddingBottom: 12 }}>
          <View style={{ ...card, padding: 10, gap: 8 }}>
            <View style={row}>
              <Text style={{ ...label, flex: 1 }}>
                {'BRANCH · ' + (currentBranch() || p.git()?.branch || 'Detached')}
              </Text>
              <Action compact icon="refresh" text="Refresh Git" on={refreshBranches} />
            </View>
            <View style={wrap}>
              <Each of={branches()} key={(b) => b}>
                {(b) => (
                  <Action
                    text={b()}
                    active={b() === (currentBranch() || p.git()?.branch)}
                    on={() => checkout(b(), false)}
                  />
                )}
              </Each>
            </View>
            <View style={row}>
              <Input
                testID="git-new-branch"
                placeholder="New branch name…"
                value={newBranch()}
                onChange={(e) => newBranch.set(e.value)}
                onSubmit={() => checkout(newBranch(), true)}
                style={{
                  flex: 1,
                  fontSize: 12,
                  padding: 7,
                  borderRadius: 7,
                  borderWidth: 1,
                  borderColor: colors().line,
                  color: colors().ink,
                  backgroundColor: colors().canvas,
                }}
              />
              <Action text="+ Branch" on={() => checkout(newBranch(), true)} />
            </View>
          </View>

          <View style={{ ...card, padding: 10, gap: 6 }}>
            <View style={row}>
              <Text style={{ ...label, flex: 1 }}>
                {'STAGED (' + stagedChanges().length + ')'}
              </Text>
              <If when={unstagedChanges().length > 0}>
                <Action
                  text="Stage All"
                  on={() => stageFiles(unstagedChanges().map((c) => c.path), true)}
                />
              </If>
            </View>
            <Each of={stagedChanges()} key={(c) => 's:' + c.path}>
              {(c) => (
                <View style={row}>
                  <View style={{ flex: 1 }}>
                    <Action
                      text={c().index_status + ' ' + c().path}
                      on={() => inspectDiff(c().path, true)}
                    />
                  </View>
                  <Action text="Unstage" on={() => stageFiles([c().path], false)} />
                </View>
              )}
            </Each>
            <Text style={label}>{'UNSTAGED / UNTRACKED (' + unstagedChanges().length + ')'}</Text>
            <Each of={unstagedChanges()} key={(c) => 'u:' + c.path}>
              {(c) => (
                <View style={row}>
                  <View style={{ flex: 1 }}>
                    <Action
                      text={(c().index_status === '?' ? '??' : c().worktree_status) + ' ' + c().path}
                      on={() => inspectDiff(c().path, false)}
                    />
                  </View>
                  <Action text="Stage" on={() => stageFiles([c().path], true)} />
                </View>
              )}
            </Each>
            <View style={row}>
              <Input
                testID="git-commit-msg"
                placeholder="Commit message…"
                value={commitMsg()}
                onChange={(e) => commitMsg.set(e.value)}
                onSubmit={commit}
                style={{
                  flex: 1,
                  fontSize: 12,
                  padding: 7,
                  borderRadius: 7,
                  borderWidth: 1,
                  borderColor: colors().line,
                  color: colors().ink,
                  backgroundColor: colors().canvas,
                }}
              />
              <Action
                primary
                text="Commit"
                disabled={busy() || !commitMsg().trim()}
                on={commit}
              />
            </View>
          </View>

          <If when={diffPatch()}>
            <View style={{ ...card, padding: 10, gap: 6 }}>
              <Text style={label}>
                {'DIFF · ' + diffPath() + (diffTruncated() ? ' (truncated)' : '')}
              </Text>
              <Patch patch={diffPatch()} path={diffPath()} />
            </View>
          </If>

          <View style={{ ...card, padding: 10, gap: 6 }}>
            <Text style={label}>{'WORKTREES (' + worktrees().length + ')'}</Text>
            <View style={row}>
              <Input
                testID="worktree-name"
                placeholder="New worktree name…"
                value={wtName()}
                onChange={(e) => wtName.set(e.value)}
                onSubmit={addWorktree}
                style={{
                  flex: 1,
                  fontSize: 12,
                  padding: 7,
                  borderRadius: 7,
                  borderWidth: 1,
                  borderColor: colors().line,
                  color: colors().ink,
                  backgroundColor: colors().canvas,
                }}
              />
              <Action text="+ Worktree" on={addWorktree} />
            </View>
            <Each of={worktrees()} key={(w) => w.path}>
              {(wt) => (
                <View style={{ gap: 4, paddingVertical: 4 }}>
                  <Text style={{ fontSize: 12, fontWeight: 600, color: colors().ink }}>
                    {(wt().branch || 'detached') + (wt().is_main ? ' (main)' : '')}
                  </Text>
                  <Text style={{ ...label, fontSize: 11, numberOfLines: 1 }}>{wt().path}</Text>
                  <If when={!wt().is_main}>
                    <View style={wrap}>
                      <Action
                        text="Diff vs Base"
                        on={() =>
                          inspectDiff(
                            null,
                            false,
                            worktrees().find((w) => w.is_main)?.branch || currentBranch() || 'main',
                            wt().path,
                          )
                        }
                      />
                      <Action
                        active
                        text="Merge & Remove"
                        disabled={busy()}
                        on={() => mergeWorktree(wt())}
                      />
                      <Action
                        danger
                        text="Remove worktree"
                        disabled={busy()}
                        on={() => removeWorktree(wt())}
                      />
                    </View>
                  </If>
                </View>
              )}
            </Each>
          </View>
        </Scroll>
      </If>

      <If when={tab() === 'Recipes'}>
        <Scroll style={{ flex: 1 }} contentStyle={{ gap: 8 }}>
          <Text style={label}>WORKSPACE RECIPES</Text>
          <View style={wrap}>
            <Each of={machine()?.recipes}>
              {(recipe) => <Action text={'Run ' + recipe()} on={() => s.recipe(p, recipe())} />}
            </Each>
          </View>
          <If when={p.recipe()}>
            <View selectable style={{ ...card, padding: 10 }}>
              <Text style={{ fontFamily: 'monospace', fontSize: 12, color: colors().ink }}>
                {p.recipe()}
              </Text>
            </View>
          </If>
        </Scroll>
      </If>

      <View
        style={{
          ...wrap,
          gap: 4,
          paddingTop: 8,
          borderTopWidth: 1,
          borderColor: colors().line,
        }}
      >
        <Each of={Object.entries(editors)}>
          {(item) => <Action text={item()[1]} on={() => s.openApp(p, item()[0])} />}
        </Each>
      </View>
    </View>
  );
}
