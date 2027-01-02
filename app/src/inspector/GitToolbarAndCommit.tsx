import { Scroll, Text, View, type Signal } from 'nsh';
import { Input, Popover } from 'nsh/base';
import { colors } from '../theme';
import { t } from '../i18n';
import type { Pane } from '../studio';
import type { GitStashEntry, GitSyncAction } from '../types';
import { Icon } from '../components/icons';
import { Action, card, row } from '../components/kit';
import { compactInputStyle } from './helpers';

export function GitToolbarAndCommit(props: {
  pane: Pane;
  isSsh: boolean;
  currentBranch: Signal<string | null>;
  branches: Signal<string[]>;
  newBranch: Signal<string>;
  branchPopoverOpen: Signal<boolean>;
  stashes: Signal<GitStashEntry[]>;
  stashMsg: Signal<string>;
  stashPopoverOpen: Signal<boolean>;
  commitMsg: Signal<string>;
  aiCommitting: Signal<boolean>;
  busy: Signal<boolean>;
  onCheckout: (branch: string, create: boolean) => void;
  onSync: (action: GitSyncAction) => void;
  onLoadStashes: () => void;
  onStash: (
    action:
      | { kind: 'push'; message?: string | null }
      | { kind: 'pop'; index: number }
      | { kind: 'drop'; index: number },
  ) => void;
  onRefresh: () => void;
  onAiCommit: () => void;
  onCommit: () => void;
}) {
  const { pane: p } = props;
  return (
    <View style={{ gap: 8 }}>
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
          when={!props.isSsh}
          else={
            <View style={{ ...row, flex: 1, minWidth: 0, gap: 5 }}>
              <Icon name="gitBranch" size={13} color={colors().jade} />
              <Text style={{ fontSize: 12, fontWeight: 600, color: colors().ink, numberOfLines: 1, flexShrink: 1 }}>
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
            open={props.branchPopoverOpen()}
            onOpenChange={(e) => props.branchPopoverOpen.set(e.open)}
            placement="bottom"
            popupStyle={{ ...card, width: 248, padding: 10, gap: 8, borderColor: colors().lineStrong, boxShadow: colors().shadowMd }}
            trigger={
              <View
                role="button"
                testID="git-branch-trigger"
                accessibilityLabel={t('git.branchSwitch')}
                hoverStyle={{ backgroundColor: colors().hover }}
                style={{ ...row, height: 26, paddingHorizontal: 7, gap: 5, borderRadius: 6, backgroundColor: colors().subtle, flexShrink: 1, minWidth: 0, cursor: 'pointer' }}
              >
                <Icon name="gitBranch" size={12.5} color={colors().jade} />
                <Text style={{ fontSize: 11.5, fontWeight: 600, color: colors().ink, numberOfLines: 1, flexShrink: 1 }}>
                  {props.currentBranch() || p.git()?.branch || t('inspector.detached')}
                </Text>
                <If when={(p.git()?.ahead ?? 0) > 0 || (p.git()?.behind ?? 0) > 0}>
                  <Text style={{ fontSize: 10, fontWeight: 600, color: colors().jade, fontVariant: ['tabular-nums'] }}>
                    {((p.git()?.ahead ?? 0) > 0 ? '↑' + p.git()!.ahead : '') + ((p.git()?.behind ?? 0) > 0 ? ' ↓' + p.git()!.behind : '')}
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
                  value={props.newBranch()}
                  onChange={(e) => props.newBranch.set(e.value)}
                  onSubmit={() => props.onCheckout(props.newBranch(), true)}
                  style={compactInputStyle()}
                />
                <Action size="xs" variant="subtle" icon="plus" id="+ Branch" text={t('inspector.addBranch')} on={() => props.onCheckout(props.newBranch(), true)} />
              </View>
              <Scroll style={{ maxHeight: 170 }} contentStyle={{ gap: 2 }}>
                <Each of={props.branches()} key={(b) => b}>
                  {(b) => {
                    const isCur = () => b() === (props.currentBranch() || p.git()?.branch);
                    return (
                      <View
                        role="button"
                        accessibilityLabel={b()}
                        onPress={() => props.onCheckout(b(), false)}
                        hoverStyle={{ backgroundColor: colors().hover }}
                        style={{ ...row, height: 26, paddingHorizontal: 7, borderRadius: 6, gap: 6, backgroundColor: isCur() ? colors().activeRow : 'transparent', cursor: 'pointer' }}
                      >
                        <Icon name={isCur() ? 'check' : 'gitBranch'} size={12} color={isCur() ? colors().jade : colors().muted} />
                        <Text style={{ flex: 1, fontSize: 12, fontWeight: isCur() ? 600 : 400, color: isCur() ? colors().ink : colors().secondary, numberOfLines: 1 }}>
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
          <Action size="xs" variant="ghost" compact icon="arrowDown" id="git-pull" text={t('git.pull')} disabled={props.busy()} on={() => props.onSync('pull')} />
          <Action size="xs" variant="ghost" compact icon="arrowUp" id="git-push" text={t('git.push')} disabled={props.busy()} on={() => props.onSync('push')} />
          <Action size="xs" variant="ghost" compact icon="refresh" id="git-fetch" text={t('git.fetch')} disabled={props.busy()} on={() => props.onSync('fetch')} />
          <Popover
            open={props.stashPopoverOpen()}
            onOpenChange={(e) => {
              props.stashPopoverOpen.set(e.open);
              if (e.open) props.onLoadStashes();
            }}
            placement="bottom"
            popupStyle={{ ...card, width: 260, padding: 10, gap: 8, borderColor: colors().lineStrong, boxShadow: colors().shadowMd }}
            trigger={
              <View
                role="button"
                testID="git-stash-trigger"
                accessibilityLabel={t('git.stash')}
                hoverStyle={{ backgroundColor: colors().hover }}
                style={{ width: 26, height: 24, borderRadius: 6, alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}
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
                  value={props.stashMsg()}
                  onChange={(e) => props.stashMsg.set(e.value)}
                  onSubmit={() => props.onStash({ kind: 'push', message: props.stashMsg() || null })}
                  style={compactInputStyle()}
                />
                <Action size="xs" primary id="git-stash-push" text={t('git.stashPush')} disabled={props.busy()} on={() => props.onStash({ kind: 'push', message: props.stashMsg() || null })} />
              </View>
              <If when={props.stashes().length > 0} else={<Text style={{ fontSize: 11.5, color: colors().muted }}>{t('git.stashEmpty')}</Text>}>
                <Scroll style={{ maxHeight: 160 }} contentStyle={{ gap: 4 }}>
                  <Each of={props.stashes()} key={(entry) => String(entry.index)}>
                    {(entry) => (
                      <View style={{ ...row, gap: 4, paddingVertical: 4, borderTopWidth: 1, borderColor: colors().line }}>
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text style={{ fontSize: 11.5, color: colors().ink, numberOfLines: 1 }}>{entry().message}</Text>
                          <Text style={{ fontSize: 10, color: colors().muted }}>{'stash@{' + entry().index + '} · ' + entry().relative_time}</Text>
                        </View>
                        <Action size="xs" variant="subtle" id={'stash-pop-' + entry().index} text={t('git.stashPop')} on={() => props.onStash({ kind: 'pop', index: entry().index })} />
                        <Action size="xs" danger id={'stash-drop-' + entry().index} text={t('git.stashDrop')} on={() => props.onStash({ kind: 'drop', index: entry().index })} />
                      </View>
                    )}
                  </Each>
                </Scroll>
              </If>
            </View>
          </Popover>
        </If>
        <Action size="xs" variant="ghost" compact icon="refresh" id="Refresh Git" text={t('inspector.refreshGit')} on={props.onRefresh} />
      </View>

      <If
        when={!props.isSsh}
        else={<Text style={{ fontSize: 11, color: colors().muted }}>{t('ssh.remoteReadOnlyHint')}</Text>}
      >
        <View style={{ ...row, gap: 5 }}>
          <Input
            testID="git-commit-msg"
            placeholder={t('inspector.commitPlaceholder')}
            value={props.commitMsg()}
            onChange={(e) => props.commitMsg.set(e.value)}
            onSubmit={props.onCommit}
            style={compactInputStyle()}
          />
          <Action
            size="xs"
            variant="subtle"
            id="git-ai-commit-btn"
            text={props.aiCommitting() ? t('git.aiGenerating') : t('git.aiCommit')}
            disabled={props.aiCommitting() || props.busy()}
            on={props.onAiCommit}
          />
          <Action
            size="xs"
            primary
            icon="check"
            id="Commit"
            text={t('inspector.commit')}
            disabled={props.busy() || !props.commitMsg().trim()}
            on={props.onCommit}
          />
        </View>
      </If>
    </View>
  );
}
