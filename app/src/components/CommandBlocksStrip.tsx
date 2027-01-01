import { Clipboard, Scroll, signal, Text, View } from 'nsh';
import { colors } from '../theme';
import { t } from '../i18n';
import type { Pane, Studio } from '../studio';
import type { CommandBlock } from '../types';
import { Icon } from './icons';
import { Action, radii, row, typeScale } from './kit';

type BlockFilter = 'all' | 'shell' | 'agent';

function formatDuration(b: CommandBlock): string {
  if (b.finished_at_ms == null || b.finished_at_ms < b.started_at_ms) return '';
  const ms = b.finished_at_ms - b.started_at_ms;
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function statusStripeColor(b: CommandBlock): string {
  if (b.exit_code != null && b.exit_code !== 0) return colors().danger;
  if (b.finished_at_ms == null && b.exit_code == null) return colors().amber;
  if (b.source === 'agent_pty' || b.source === 'agent_mirror') return '#A78BFA';
  return colors().accent;
}

export function CommandBlocksStrip(props: {
  studio: Studio;
  pane: Pane;
  onAskAi: (block: CommandBlock) => void;
}) {
  const { studio: s, pane: p, onAskAi } = props;
  const filter = signal<BlockFilter>('all');

  const allBlocks = () => s.w.terminalPool.blocksForSession(p.sessionId);
  const filteredBlocks = () => {
    const f = filter();
    const list = allBlocks();
    if (f === 'shell') return list.filter((b) => b.source === 'shell');
    if (f === 'agent') return list.filter((b) => b.source === 'agent_pty' || b.source === 'agent_mirror');
    return list;
  };
  const selectedId = () => s.w.terminalPool.selectedBlockBySession()[p.sessionId] ?? null;

  const copyBlock = (b: CommandBlock) => {
    void (async () => {
      const res = await s.w.terminalPool.queryBlockOutput(p.sessionId, b);
      const payload = res.output ? `$ ${b.command}\n${res.output}` : b.command;
      await Clipboard.writeText(payload);
      s.w.pushToast({ title: t('blocks.copied'), detail: b.command, tone: 'success' });
    })().catch(s.fail);
  };

  const rerunBlock = (b: CommandBlock) => {
    if (b.source === 'agent_mirror') return;
    void s.w.terminalPool.pasteText(p.sessionId, b.command).catch(s.fail);
  };

  return (
    <If when={allBlocks().length > 0}>
      <View
        testID="terminal-blocks-strip"
        style={{
          borderBottomWidth: 1,
          borderColor: colors().line,
          backgroundColor: colors().sidebar,
          paddingHorizontal: 10,
          paddingVertical: 6,
          gap: 6,
        }}
      >
        {/* Header & Filter Chips */}
        <View style={{ ...row, gap: 6 }}>
          <Icon name="terminal" size={12} color={colors().jade} />
          <Text
            style={{
              fontSize: typeScale.xs,
              fontWeight: 600,
              color: colors().secondary,
              fontVariant: ['tabular-nums'],
            }}
          >
            {t('blocks.title', { count: allBlocks().length })}
          </Text>
          <View style={{ ...row, gap: 3 }}>
            {(
              [
                { id: 'all', testId: 'block-filter-all', label: t('blocks.filterAll') },
                { id: 'shell', testId: 'block-filter-shell', label: t('blocks.filterShell') },
                { id: 'agent', testId: 'block-filter-agent', label: t('blocks.filterAgent') },
              ] as const
            ).map((chip) => {
              const active = () => filter() === chip.id;
              return (
                <View
                  role="button"
                  testID={chip.testId}
                  accessibilityLabel={chip.label}
                  onPress={() => filter.set(chip.id)}
                  hoverStyle={{ backgroundColor: colors().hover }}
                  style={{
                    height: 22,
                    paddingHorizontal: 8,
                    borderRadius: radii.control,
                    borderCurve: 'continuous',
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: active() ? colors().activeRow : 'transparent',
                    borderWidth: 1,
                    borderColor: active() ? colors().lineStrong : colors().line,
                    cursor: 'pointer',
                  }}
                >
                  <Text
                    style={{
                      fontSize: typeScale.xs,
                      fontWeight: active() ? 600 : 500,
                      color: active() ? colors().ink : colors().secondary,
                    }}
                  >
                    {chip.label}
                  </Text>
                </View>
              );
            })}
          </View>
          <View style={{ flex: 1 }} />
          <If when={selectedId()}>
            <Text style={{ fontFamily: 'monospace', fontSize: 10.5, color: colors().muted }}>
              ⌘K AI
            </Text>
          </If>
        </View>

        {/* Command Block Cards */}
        <Scroll
          horizontal
          style={{ maxHeight: 74 }}
          contentStyle={{ ...row, gap: 6, alignItems: 'stretch' }}
        >
          <If
            when={filteredBlocks().length > 0}
            else={
              <Text style={{ fontSize: typeScale.xs, color: colors().muted, paddingVertical: 6 }}>
                {t('blocks.filterEmpty')}
              </Text>
            }
          >
            <Each of={filteredBlocks()} key={(b) => b.block_id}>
              {(item) => {
                const isSelected = () => selectedId() === item().block_id;
                const isMirror = () => item().source === 'agent_mirror';
                const isAgentPty = () => item().source === 'agent_pty';
                const stripe = () => statusStripeColor(item());
                const dur = () => formatDuration(item());
                const isRunning = () =>
                  item().finished_at_ms == null && item().exit_code == null;
                return (
                  <View
                    role="button"
                    testID={'cmd-block-' + item().seq}
                    accessibilityLabel={`#${item().seq + 1} ${item().command}`}
                    onPress={() => s.w.terminalPool.selectBlock(p.sessionId, item().block_id)}
                    hoverStyle={{ backgroundColor: colors().hover }}
                    style={{
                      minWidth: 224,
                      maxWidth: 320,
                      paddingHorizontal: 9,
                      paddingVertical: 6,
                      gap: 5,
                      borderRadius: radii.control,
                      borderCurve: 'continuous',
                      backgroundColor: isSelected() ? colors().activeRow : colors().card,
                      borderWidth: 1,
                      borderColor: isSelected() ? colors().focusRing : colors().line,
                      borderLeftWidth: 3,
                      borderLeftColor: stripe(),
                      cursor: 'pointer',
                    }}
                  >
                    {/* Top Line: #seq command + source badge + exit/duration */}
                    <View style={{ ...row, gap: 5 }}>
                      <Text
                        style={{
                          fontFamily: 'monospace',
                          fontSize: typeScale.xs,
                          fontWeight: 600,
                          color: colors().ink,
                          flex: 1,
                          numberOfLines: 1,
                        }}
                      >
                        {`#${item().seq + 1} ${item().command}`}
                      </Text>
                      <If when={isMirror() || isAgentPty()}>
                        <View
                          style={{
                            paddingHorizontal: 5,
                            paddingVertical: 1,
                            borderRadius: 4,
                            backgroundColor: '#A78BFA22',
                          }}
                        >
                          <Text style={{ fontSize: 10, fontWeight: 600, color: '#A78BFA' }}>
                            {isMirror() ? t('blocks.mirrorBadge') : t('blocks.agentBadge')}
                          </Text>
                        </View>
                      </If>
                      <If when={dur()}>
                        <Text
                          style={{
                            fontFamily: 'monospace',
                            fontSize: 10,
                            color: colors().muted,
                            fontVariant: ['tabular-nums'],
                          }}
                        >
                          {dur()}
                        </Text>
                      </If>
                      <Text
                        style={{
                          fontFamily: 'monospace',
                          fontSize: 10.5,
                          fontWeight: 700,
                          color: isRunning()
                            ? colors().amber
                            : item().exit_code === 0
                              ? colors().jade
                              : colors().danger,
                        }}
                      >
                        {isRunning()
                          ? '●'
                          : item().exit_code === 0
                            ? '✓'
                            : `✕ ${item().exit_code}`}
                      </Text>
                    </View>

                    {/* Quick Actions */}
                    <View style={{ ...row, gap: 4 }}>
                      <Action
                        size="xs"
                        variant="ghost"
                        id={'block-copy-' + item().seq}
                        text={t('blocks.copy')}
                        on={() => copyBlock(item())}
                      />
                      <Action
                        size="xs"
                        variant="ghost"
                        id={'block-rerun-' + item().seq}
                        disabled={isMirror()}
                        text={t('blocks.rerun')}
                        on={() => rerunBlock(item())}
                      />
                      <View style={{ flex: 1 }} />
                      <Action
                        size="xs"
                        variant="subtle"
                        icon="wand"
                        id={'block-ask-ai-' + item().seq}
                        text={t('blocks.askAi')}
                        on={() => {
                          s.w.terminalPool.selectBlock(p.sessionId, item().block_id);
                          onAskAi(item());
                        }}
                      />
                    </View>
                  </View>
                );
              }}
            </Each>
          </If>
        </Scroll>
      </View>
    </If>
  );
}
