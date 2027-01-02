import { Scroll, signal, Text, View } from 'nsh';
import { Input } from 'nsh/base';
import { colors } from '../theme';
import { t } from '../i18n';
import { joinPath, type Pane, type Studio } from '../studio';
import { leaf } from '../sessions';
import type { GitCommitEntry, GitStashEntry, GitSyncAction, WorktreeInfo } from '../types';
import { Icon } from '../components/icons';
import { Action, row, wrap } from '../components/kit';
import { Patch } from '../components/StreamMessage';
import { compactInputStyle, monoFont, splitRelPath } from './helpers';
import { GitToolbarAndCommit } from './GitToolbarAndCommit';

export function GitControlPane(props: {
  studio: Studio;
  pane: Pane;
  onOpenFile: (fullPath: string) => void;
}) {
  const { studio: s, pane: p } = props;
  const isSsh = () => !!p.sshHostId;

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
    aiCommitting = signal(false),
    busy = signal(false);

  const git = () => p.git();
  const isNotGitRepo = () =>
    git()?.is_repo === false || (!git() && p.gitError().toLowerCase().includes('not a git'));
  const stagedChanges = () =>
    (p.git()?.changes ?? []).filter((c) => c.index_status !== ' ' && c.index_status !== '?');
  const unstagedChanges = () =>
    (p.git()?.changes ?? []).filter((c) => c.worktree_status !== ' ' || c.index_status === '?');
  const statusBadgeColor = (code: string) =>
    code === 'D' ? colors().danger : code === 'A' || code === 'U' || code === '?' ? colors().jade : colors().amber;

  const loadCommits = () => {
    if (p.sshHostId || p.git()?.is_repo === false) { commits.set([]); return; }
    void s.request(p.node, { op: 'local.git_log', cwd: p.cwd, limit: 20 })
      .then((r) => { if (r.op === 'local.git_commits') commits.set(r.commits); })
      .catch(() => {});
  };

  const loadStashes = () => {
    if (p.sshHostId || p.git()?.is_repo === false) { stashes.set([]); return; }
    void s.request(p.node, { op: 'local.git_stash', cwd: p.cwd, action: { kind: 'list' } })
      .then((r) => { if (r.op === 'local.git_stashes') stashes.set(r.entries); })
      .catch(() => {});
  };

  const refreshBranches = () => {
    s.refreshGit(p);
    confirmDiscardPath.set(null);
    if (p.sshHostId) {
      currentBranch.set(null); branches.set([]); worktrees.set([]); commits.set([]); stashes.set([]);
      return;
    }
    void s.request(p.node, { op: 'local.git_branches', cwd: p.cwd })
      .then((r) => {
        if (r.op === 'local.git_branch_list') {
          currentBranch.set(r.current);
          branches.set(r.branches);
          worktrees.set(r.worktrees);
        }
      })
      .catch(() => { currentBranch.set(null); branches.set([]); worktrees.set([]); });
    if (commitsOpen()) loadCommits();
  };

  queueMicrotask(() => refreshBranches());

  const inspectDiff = (path: string | null, staged: boolean, baseRef?: string | null, cwdOverride?: string, commitHash?: string | null) => {
    const req = p.sshHostId
      ? { op: 'ssh.git_diff', ssh_host_id: p.sshHostId, cwd: cwdOverride ?? p.cwd, path }
      : { op: 'local.git_diff', cwd: cwdOverride ?? p.cwd, path, staged, base_ref: baseRef ?? null, ...(commitHash ? { commit: commitHash } : {}) };
    void s.request(p.node, req).then((r) => {
      if (r.op === 'local.git_diff_preview') {
        diffPath.set(path || commitHash?.slice(0, 7) || baseRef || t('inspector.workspaceDiff'));
        diffPatch.set(r.unified_diff || t('inspector.noDiff'));
        diffTruncated.set(r.truncated);
      }
    }).catch(s.fail);
  };

  const initRepo = () => {
    if (busy() || p.sshHostId) return;
    busy.set(true);
    void s.request(p.node, { op: 'local.git_init', cwd: p.cwd }).then((r) => {
      if (r.op === 'local.git_state') {
        p.git.set(r); p.gitError.set('');
        s.w.pushToast({ title: t('git.initialized'), tone: 'success' });
        refreshBranches();
      }
    }).catch(s.fail).finally(() => busy.set(false));
  };

  const stageFiles = (paths: string[], stage: boolean) => {
    if (!paths.length || busy()) return;
    busy.set(true);
    void s.request(p.node, { op: 'local.git_stage', cwd: p.cwd, paths, stage })
      .then((r) => { if (r.op === 'local.git_state') p.git.set(r); })
      .catch(s.fail).finally(() => busy.set(false));
  };

  const discardFile = (path: string) => {
    if (busy() || p.sshHostId) return;
    busy.set(true); confirmDiscardPath.set(null);
    void s.request(p.node, { op: 'local.git_discard', cwd: p.cwd, paths: [path] }).then((r) => {
      if (r.op === 'local.git_state') {
        p.git.set(r);
        if (diffPath() === path) { diffPath.set(''); diffPatch.set(''); }
        s.w.pushToast({ title: t('git.discarded', { path: leaf(path) }), tone: 'info' });
      }
    }).catch(s.fail).finally(() => busy.set(false));
  };

  const syncRepo = (action: GitSyncAction) => {
    if (busy() || p.sshHostId) return;
    busy.set(true);
    void s.request(p.node, { op: 'local.git_sync', cwd: p.cwd, action }).then((r) => {
      if (r.op === 'local.git_state') {
        p.git.set(r);
        s.w.pushToast({ title: t('git.synced', { action: action.toUpperCase() }), tone: 'success' });
        refreshBranches();
      }
    }).catch(s.fail).finally(() => busy.set(false));
  };

  const runStash = (action: { kind: 'push'; message?: string | null } | { kind: 'pop'; index: number } | { kind: 'drop'; index: number }) => {
    if (busy() || p.sshHostId) return;
    busy.set(true);
    void s.request(p.node, { op: 'local.git_stash', cwd: p.cwd, action }).then((r) => {
      if (r.op === 'local.git_stashes') {
        stashes.set(r.entries);
        if (action.kind === 'push') stashMsg.set('');
        s.w.pushToast({ title: t('git.stashed'), tone: 'success' });
        refreshBranches();
      }
    }).catch(s.fail).finally(() => busy.set(false));
  };

  const generateAiCommitMessage = () => {
    if (aiCommitting() || isSsh()) return;
    aiCommitting.set(true);
    void (async () => {
      try {
        const r = await s.request(p.node, { op: 'ai.assist', kind: 'git_commit_message', cwd: p.cwd, provider_id: 'heuristic', model: '' });
        if (r.op === 'ai.assist_result' && r.text.trim()) { commitMsg.set(r.text.trim()); return; }
      } catch { /* fallback */ } finally { aiCommitting.set(false); }
      const names = (p.git()?.changes ?? []).map((c) => leaf(c.path)).slice(0, 3);
      commitMsg.set(names.length ? `chore: update ${names.join(', ')}` : 'chore: update workspace changes');
    })();
  };

  const commit = () => {
    const msg = commitMsg().trim();
    if (!msg || busy()) return;
    busy.set(true);
    void (async () => {
      if (stagedChanges().length === 0 && unstagedChanges().length > 0) {
        const stageReply = await s.request(p.node, { op: 'local.git_stage', cwd: p.cwd, paths: unstagedChanges().map((c) => c.path), stage: true });
        if (stageReply.op === 'local.git_state') p.git.set(stageReply);
      }
      const r = await s.request(p.node, { op: 'local.git_commit', cwd: p.cwd, message: msg });
      if (r.op === 'local.git_committed') {
        commitMsg.set(''); diffPatch.set(''); diffPath.set('');
        s.w.pushToast({ title: t('inspector.committed', { hash: r.commit_hash }), detail: r.summary, tone: 'success' });
        refreshBranches();
        if (commitsOpen()) loadCommits();
      }
    })().catch(s.fail).finally(() => busy.set(false));
  };

  const checkout = (branch: string, create: boolean) => {
    if (!branch.trim() || busy()) return;
    busy.set(true);
    void s.request(p.node, { op: 'local.git_checkout', cwd: p.cwd, branch: branch.trim(), create }).then((r) => {
      if (r.op === 'local.git_state') {
        p.git.set(r); newBranch.set(''); branchPopoverOpen.set(false); refreshBranches();
      }
    }).catch(s.fail).finally(() => busy.set(false));
  };

  const addWorktree = () => {
    const name = wtName().trim();
    if (!name || busy()) return;
    busy.set(true);
    void s.request(p.node, { op: 'local.worktree_create', cwd: p.cwd, name, base_ref: null }).then((r) => {
      if (r.op === 'local.worktree_created') {
        wtName.set(''); refreshBranches();
        s.w.pushToast({ title: t('inspector.worktreeCreated'), detail: r.worktree.branch ?? leaf(r.worktree.path), tone: 'success' });
      }
    }).catch(s.fail).finally(() => busy.set(false));
  };

  const mergeWorktree = (wt: WorktreeInfo) => {
    if (busy()) return;
    busy.set(true);
    void s.request(p.node, { op: 'local.worktree_merge', cwd: p.cwd, worktree_path: wt.path, remove_after: true }).then((r) => {
      if (r.op === 'local.worktree_merged') {
        s.w.pushToast({ title: t('inspector.worktreeMerged'), detail: `${wt.branch ?? leaf(wt.path)} → ${r.commit_hash}`, tone: 'success' });
        refreshBranches();
      }
    }).catch(s.fail).finally(() => busy.set(false));
  };

  const removeWorktree = (wt: WorktreeInfo) => {
    if (busy()) return;
    busy.set(true);
    void s.request(p.node, { op: 'local.worktree_remove', cwd: p.cwd, worktree_path: wt.path, force: false })
      .then(() => refreshBranches()).catch(s.fail).finally(() => busy.set(false));
  };

  return (
    <If
      when={isNotGitRepo()}
      else={
        <View style={{ flex: 1, minHeight: 0, gap: 8 }}>
          <GitToolbarAndCommit
            pane={p}
            isSsh={isSsh()}
            currentBranch={currentBranch}
            branches={branches}
            newBranch={newBranch}
            branchPopoverOpen={branchPopoverOpen}
            stashes={stashes}
            stashMsg={stashMsg}
            stashPopoverOpen={stashPopoverOpen}
            commitMsg={commitMsg}
            aiCommitting={aiCommitting}
            busy={busy}
            onCheckout={checkout}
            onSync={syncRepo}
            onLoadStashes={loadStashes}
            onStash={runStash}
            onRefresh={refreshBranches}
            onAiCommit={generateAiCommitMessage}
            onCommit={commit}
          />

          <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ gap: 2, paddingBottom: 14 }}>
            <If when={stagedChanges().length > 0}>
              <View style={{ borderTopWidth: 1, borderColor: colors().line, paddingTop: 4 }}>
                <View style={{ ...row, height: 26, gap: 4 }}>
                  <View role="button" onPress={() => stagedOpen.set(!stagedOpen())} style={{ ...row, flex: 1, gap: 5, cursor: 'pointer' }}>
                    <Icon name={stagedOpen() ? 'chevronDown' : 'chevronRight'} size={11} color={colors().muted} />
                    <Text style={{ fontSize: 11, fontWeight: 600, color: colors().secondary, flexShrink: 1 }}>{t('git.stagedChanges')}</Text>
                    <Text style={{ fontSize: 10, fontWeight: 600, color: colors().jade, fontVariant: ['tabular-nums'] }}>{String(stagedChanges().length)}</Text>
                  </View>
                  <If when={!isSsh()}>
                    <Action size="xs" variant="ghost" compact icon="minus" id="Unstage All" text={t('git.unstageAll')} on={() => stageFiles(stagedChanges().map((c) => c.path), false)} />
                  </If>
                </View>
                <If when={stagedOpen()}>
                  <View style={{ gap: 1, paddingBottom: 4 }}>
                    <Each of={stagedChanges()} key={(c) => 's:' + c.path}>
                      {(c) => {
                        const parts = () => splitRelPath(c().path);
                        const code = () => c().index_status;
                        return (
                          <View hoverStyle={{ backgroundColor: colors().hover }} style={{ ...row, height: 26, paddingLeft: 14, paddingRight: 2, borderRadius: 6, gap: 4 }}>
                            <View role="button" testID={'git-staged-' + c().path} accessibilityLabel={code() + ' ' + c().path} onPress={() => inspectDiff(c().path, true)} style={{ ...row, flex: 1, minWidth: 0, gap: 5, cursor: 'pointer' }}>
                              <Text style={{ fontSize: 12, color: colors().ink, numberOfLines: 1, flexShrink: 1 }}>{parts().name}</Text>
                              <If when={parts().dir}><Text style={{ fontSize: 10.5, color: colors().muted, numberOfLines: 1, flex: 1 }}>{parts().dir}</Text></If>
                            </View>
                            <Action size="xs" variant="ghost" compact icon="fileText" id={'Open ' + c().path} text={t('git.openFile')} on={() => props.onOpenFile(joinPath(p.cwd, c().path))} />
                            <If when={!isSsh()}>
                              <Action size="xs" variant="ghost" compact icon="minus" id="Unstage" text={t('inspector.unstage')} on={() => stageFiles([c().path], false)} />
                            </If>
                            <Text style={{ fontFamily: monoFont(), fontSize: 11, fontWeight: 700, color: statusBadgeColor(code()), minWidth: 14, textAlign: 'center' }}>{code()}</Text>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                </If>
              </View>
            </If>

            <View style={{ borderTopWidth: 1, borderColor: colors().line, paddingTop: 4 }}>
              <View style={{ ...row, height: 26, gap: 4 }}>
                <View role="button" onPress={() => changesOpen.set(!changesOpen())} style={{ ...row, flex: 1, gap: 5, cursor: 'pointer' }}>
                  <Icon name={changesOpen() ? 'chevronDown' : 'chevronRight'} size={11} color={colors().muted} />
                  <Text style={{ fontSize: 11, fontWeight: 600, color: colors().secondary, flexShrink: 1 }}>{t('git.changes')}</Text>
                  <Text style={{ fontSize: 10, fontWeight: 600, color: unstagedChanges().length > 0 ? colors().amber : colors().muted, fontVariant: ['tabular-nums'] }}>{String(unstagedChanges().length)}</Text>
                </View>
                <If when={!isSsh() && unstagedChanges().length > 0}>
                  <Action size="xs" variant="ghost" compact icon="plus" id="Stage All" text={t('inspector.stageAll')} on={() => stageFiles(unstagedChanges().map((c) => c.path), true)} />
                </If>
              </View>
              <If when={changesOpen()}>
                <View style={{ gap: 1, paddingBottom: 4 }}>
                  <If when={unstagedChanges().length === 0 && stagedChanges().length === 0}>
                    <Text style={{ fontSize: 11.5, color: colors().muted, paddingLeft: 16, paddingVertical: 6 }}>{t('git.noChanges')}</Text>
                  </If>
                  <Each of={unstagedChanges()} key={(c) => 'u:' + c.path}>
                    {(c) => {
                      const parts = () => splitRelPath(c().path);
                      const badge = () => (c().index_status === '?' ? 'U' : c().worktree_status);
                      const isArmed = () => confirmDiscardPath() === c().path;
                      return (
                        <View hoverStyle={{ backgroundColor: colors().hover }} style={{ ...row, height: 26, paddingLeft: 14, paddingRight: 2, borderRadius: 6, gap: 3 }}>
                          <View role="button" testID={'git-change-' + c().path} accessibilityLabel={badge() + ' ' + c().path} onPress={() => inspectDiff(c().path, false)} style={{ ...row, flex: 1, minWidth: 0, gap: 5, cursor: 'pointer' }}>
                            <Text style={{ fontSize: 12, color: colors().ink, numberOfLines: 1, flexShrink: 1 }}>{parts().name}</Text>
                            <If when={parts().dir}><Text style={{ fontSize: 10.5, color: colors().muted, numberOfLines: 1, flex: 1 }}>{parts().dir}</Text></If>
                          </View>
                          <Action size="xs" variant="ghost" compact icon="fileText" id={'Open ' + c().path} text={t('git.openFile')} on={() => props.onOpenFile(joinPath(p.cwd, c().path))} />
                          <If when={!isSsh()}>
                            <If when={isArmed()} else={<Action size="xs" variant="ghost" compact icon="rotateCcw" id={'Discard ' + c().path} text={t('git.discard')} on={() => confirmDiscardPath.set(c().path)} />}>
                              <Action size="xs" danger id={'Confirm discard ' + c().path} text={t('git.discardConfirm')} on={() => discardFile(c().path)} />
                            </If>
                            <Action size="xs" variant="ghost" compact icon="plus" id="Stage" text={t('inspector.stage')} on={() => stageFiles([c().path], true)} />
                          </If>
                          <Text style={{ fontFamily: monoFont(), fontSize: 11, fontWeight: 700, color: statusBadgeColor(badge()), minWidth: 14, textAlign: 'center' }}>{badge()}</Text>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </If>
            </View>

            <If when={diffPatch()}>
              <View style={{ borderTopWidth: 1, borderColor: colors().line, paddingTop: 6, paddingBottom: 6, gap: 5 }}>
                <View style={{ ...row, gap: 6 }}>
                  <Text style={{ fontSize: 11, fontWeight: 600, color: colors().muted, flex: 1, numberOfLines: 1 }}>
                    {t('inspector.diffHeader', { path: diffPath(), trunc: diffTruncated() ? t('inspector.truncated') : '' })}
                  </Text>
                  <Action size="xs" variant="ghost" compact icon="close" id="close-git-diff" text={t('git.closeDiff')} on={() => { diffPath.set(''); diffPatch.set(''); }} />
                </View>
                <Patch patch={diffPatch()} path={diffPath()} />
              </View>
            </If>

            <If when={!isSsh()}>
              <View testID="git-section-commits" style={{ borderTopWidth: 1, borderColor: colors().line, paddingTop: 4 }}>
                <View role="button" testID="toggle-git-commits" accessibilityLabel={t('git.commits')} onPress={() => { const next = !commitsOpen(); commitsOpen.set(next); if (next) loadCommits(); }} style={{ ...row, height: 26, gap: 5, cursor: 'pointer' }}>
                  <Icon name={commitsOpen() ? 'chevronDown' : 'chevronRight'} size={11} color={colors().muted} />
                  <Icon name="gitCommit" size={12} color={colors().secondary} />
                  <Text style={{ fontSize: 11, fontWeight: 600, color: colors().secondary, flex: 1 }}>{t('git.commits')}</Text>
                  <If when={commits().length > 0}><Text style={{ fontSize: 10, color: colors().muted, fontVariant: ['tabular-nums'] }}>{String(commits().length)}</Text></If>
                </View>
                <If when={commitsOpen()}>
                  <View style={{ gap: 2, paddingBottom: 4 }}>
                    <If when={commits().length > 0} else={<Text style={{ fontSize: 11.5, color: colors().muted, paddingLeft: 16, paddingVertical: 4 }}>{t('git.noCommits')}</Text>}>
                      <Each of={commits()} key={(item) => item.hash}>
                        {(item) => (
                          <View role="button" testID={'git-commit-' + item().short_hash} accessibilityLabel={item().subject} onPress={() => inspectDiff(null, false, null, undefined, item().hash)} hoverStyle={{ backgroundColor: colors().hover }} style={{ paddingLeft: 14, paddingRight: 6, paddingVertical: 4, borderRadius: 6, gap: 2, cursor: 'pointer' }}>
                            <View style={{ ...row, gap: 5 }}>
                              <Text style={{ fontFamily: monoFont(), fontSize: 10.5, color: colors().jade, fontWeight: 600 }}>{item().short_hash}</Text>
                              <Text style={{ flex: 1, fontSize: 11.5, color: colors().ink, numberOfLines: 1 }}>{item().subject}</Text>
                              <Text style={{ fontSize: 10, color: colors().muted, fontVariant: ['tabular-nums'] }}>{item().relative_time}</Text>
                            </View>
                            <If when={(item().refs?.length ?? 0) > 0}>
                              <View style={{ ...wrap, gap: 3 }}>
                                <Each of={item().refs ?? []} key={(r) => r}>
                                  {(r) => <Text style={{ fontSize: 9.5, fontWeight: 600, color: colors().jade, backgroundColor: colors().soft, paddingHorizontal: 5, paddingVertical: 0.5, borderRadius: 4 }}>{r()}</Text>}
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

              <View testID="git-section-worktrees" style={{ borderTopWidth: 1, borderColor: colors().line, paddingTop: 4 }}>
                <View role="button" testID="toggle-git-worktrees" accessibilityLabel={t('git.worktrees')} onPress={() => worktreesOpen.set(!worktreesOpen())} style={{ ...row, height: 26, gap: 5, cursor: 'pointer' }}>
                  <Icon name={worktreesOpen() ? 'chevronDown' : 'chevronRight'} size={11} color={colors().muted} />
                  <Icon name="folder" size={12} color={colors().secondary} />
                  <Text style={{ fontSize: 11, fontWeight: 600, color: colors().secondary, flex: 1 }}>{t('git.worktrees')}</Text>
                  <Text style={{ fontSize: 10, color: colors().muted, fontVariant: ['tabular-nums'] }}>{String(worktrees().length)}</Text>
                </View>
                <If when={worktreesOpen()}>
                  <View style={{ gap: 6, paddingLeft: 12, paddingTop: 4, paddingBottom: 4 }}>
                    <View style={{ ...row, gap: 4 }}>
                      <Input testID="worktree-name" placeholder={t('inspector.worktreePlaceholder')} value={wtName()} onChange={(e) => wtName.set(e.value)} onSubmit={addWorktree} style={compactInputStyle()} />
                      <Action size="xs" variant="subtle" icon="plus" id="+ Worktree" text={t('inspector.addWorktree')} on={addWorktree} />
                    </View>
                    <Each of={worktrees()} key={(w) => w.path}>
                      {(wt) => (
                        <View style={{ gap: 4, paddingVertical: 5, borderTopWidth: 1, borderColor: colors().line }}>
                          <Text style={{ fontSize: 12, fontWeight: 600, color: colors().ink }}>{(wt().branch || t('inspector.detached')) + (wt().is_main ? t('inspector.mainTag') : '')}</Text>
                          <Text style={{ fontSize: 10.5, color: colors().muted, numberOfLines: 1 }}>{wt().path}</Text>
                          <If when={!wt().is_main}>
                            <View style={{ ...wrap, gap: 4 }}>
                              <Action size="xs" variant="subtle" id="Diff vs Base" text={t('inspector.diffVsBase')} on={() => inspectDiff(null, false, worktrees().find((w) => w.is_main)?.branch || currentBranch() || 'main', wt().path)} />
                              <Action size="xs" active id="Merge & Remove" text={t('inspector.mergeRemove')} disabled={busy()} on={() => mergeWorktree(wt())} />
                              <Action size="xs" danger id="Remove worktree" text={t('inspector.removeWorktree')} disabled={busy()} on={() => removeWorktree(wt())} />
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
      <View testID="git-empty-repo" style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20, gap: 10 }}>
        <View style={{ width: 44, height: 44, borderRadius: 12, backgroundColor: colors().subtle, borderWidth: 1, borderColor: colors().line, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="gitBranch" size={20} color={colors().muted} />
        </View>
        <Text style={{ fontSize: 13.5, fontWeight: 600, color: colors().ink, textAlign: 'center' }}>{t('git.emptyRepoTitle')}</Text>
        <Text style={{ fontSize: 11.5, color: colors().muted, textAlign: 'center', lineHeight: 17 }}>{t('git.emptyRepoHint')}</Text>
        <If when={!isSsh()}>
          <Action size="sm" primary id="Initialize Repository" text={t('git.initRepo')} disabled={busy()} on={initRepo} />
        </If>
      </View>
    </If>
  );
}
