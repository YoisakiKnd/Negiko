import { Clipboard, Scroll, signal, Text, View } from 'nsh';
import { colors } from '../theme';
import { t } from '../i18n';
import type { Pane, Studio } from '../studio';
import type { CommandBlock } from '../types';
import { Icon } from './icons';
import { Action, row, typeScale } from './kit';

type BlockFilter = 'all' | 'shell' | 'agent';

function formatDuration(b: CommandBlock): string {
  if (b.finished_at_ms == null || b.finished_at_ms < b.started_at_ms) return '';
  const ms = b.finished_at_ms - b.started_at_ms;
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m${Math.round((ms % 60_000) / 1000)}s`;
}

function statusColor(b: CommandBlock): string {
  if (b.exit_code != null && b.exit_code !== 0) return colors().danger;
  if (b.finished_at_ms == null && b.exit_code == null) return colors().amber;
  if (b.source === 'agent_pty' || b.source === 'agent_mirror') return colors().agentGlow;
  return colors().jade;
}

/** Which panes currently show their command history panel (keyed by session id). */
const openPanels = signal<Record<string, boolean>>({});

export function blocksPanelOpen(sessionId: string): boolean {
  return !!openPanels()[sessionId];
}

export function setBlocksPanelOpen(sessionId: string, open: boolean) {
  openPanels.update((cur) => ({ ...cur, [sessionId]: open }));
}

/**
 * Faint history button in the terminal's top-right corner. It only exists once the
 * shell has reported OSC 133 command blocks, and hides while the panel is open.
 */
export function CommandBlocksToggle(props: { studio: Studio; pane: Pane }) {
  const { studio: s, pane: p } = props;
  const count = () => s.w.terminalPool.blocksForSession(p.sessionId).length;
  return (
    <If when={count() > 0 && !blocksPanelOpen(p.sessionId)}>
      <View
        role="button"
        testID="terminal-blocks-toggle"
        accessibilityLabel={t('blocks.title', { count: count() })}
        onPress={() => setBlocksPanelOpen(p.sessionId, true)}
        hoverStyle={{ backgroundColor: '#FFFFFF14', opacity: 1 }}
        style={{
          position: 'absolute',
          top: 6,
          right: 8,
          zIndex: 15,
          width: 24,
          height: 24,
          borderRadius: 6,
          alignItems: 'center',
          justifyContent: 'center',
          opacity: 0.55,
          cursor: 'pointer',
        }}
      >
        <Icon name="clock" size={14} color={colors().secondary} />
      </View>
    </If>
  );
}

/** Floating command history for one pane: quiet rows, actions on the row itself. */
export function CommandBlocksPanel(props: {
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
    const shown =
      f === 'shell'
        ? list.filter((b) => b.source === 'shell')
        : f === 'agent'
          ? list.filter((b) => b.source === 'agent_pty' || b.source === 'agent_mirror')
          : list;
    return shown.slice().reverse();
  };
  const hasAgentBlocks = () =>
    allBlocks().some((b) => b.source === 'agent_pty' || b.source === 'agent_mirror');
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

  const filterTab = (id: BlockFilter, testId: string, text: string) => (
    <View
      role="button"
      testID={testId}
      accessibilityLabel={text}
      onPress={() => filter.set(id)}
      style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5, cursor: 'pointer',
        backgroundColor: filter() === id ? colors().activeRow : 'transparent' }}
    >
      <Text
        style={{
          fontSize: typeScale.xs,
          fontWeight: filter() === id ? 600 : 500,
          color: filter() === id ? colors().ink : colors().muted,
        }}
      >
        {text}
      </Text>
    </View>
  );

  return (
    <If when={blocksPanelOpen(p.sessionId) && allBlocks().length > 0}>
      <View
        testID="terminal-blocks-panel"
        style={{
          position: 'absolute',
          top: 6,
          right: 8,
          zIndex: 22,
          width: 340,
          maxHeight: '60%',
          borderRadius: 10,
          borderCurve: 'continuous',
          borderWidth: 1,
          borderColor: colors().lineStrong,
          backgroundColor: colors().card,
          boxShadow: colors().shadowMd,
          overflow: 'hidden',
        }}
      >
        <View style={{ ...row, height: 34, paddingLeft: 12, paddingRight: 4, gap: 4 }}>
          <Text style={{ fontSize: 12, fontWeight: 600, color: colors().ink, flex: 1 }}>
            {t('blocks.title', { count: allBlocks().length })}
          </Text>
          <If when={hasAgentBlocks()}>
            <View style={{ ...row, gap: 1 }}>
              {filterTab('all', 'block-filter-all', t('blocks.filterAll'))}
              {filterTab('shell', 'block-filter-shell', t('blocks.filterShell'))}
              {filterTab('agent', 'block-filter-agent', t('blocks.filterAgent'))}
            </View>
          </If>
          <Action
            size="xs"
            compact
            icon="close"
            id="terminal-blocks-close"
            text={t('blocks.closePanel')}
            on={() => setBlocksPanelOpen(p.sessionId, false)}
          />
        </View>
        <View style={{ height: 1, backgroundColor: colors().line }} />
        <Scroll style={{ flexShrink: 1 }} contentStyle={{ padding: 4, gap: 1 }}>
          <If
            when={filteredBlocks().length > 0}
            else={
              <Text style={{ fontSize: typeScale.xs, color: colors().muted, padding: 10 }}>
                {t('blocks.filterEmpty')}
              </Text>
            }
          >
            <Each of={filteredBlocks()} key={(b) => b.block_id}>
              {(item) => {
                const isSelected = () => selectedId() === item().block_id;
                const isMirror = () => item().source === 'agent_mirror';
                const failed = () => item().exit_code != null && item().exit_code !== 0;
                return (
                  <View
                    role="button"
                    testID={'cmd-block-' + item().seq}
                    accessibilityLabel={item().command}
                    onPress={() => s.w.terminalPool.selectBlock(p.sessionId, item().block_id)}
                    hoverStyle={{ backgroundColor: colors().hover }}
                    style={{
                      ...row,
                      minHeight: 30,
                      paddingLeft: 8,
                      paddingRight: 2,
                      gap: 8,
                      borderRadius: 6,
                      backgroundColor: isSelected() ? colors().activeRow : 'transparent',
                      cursor: 'pointer',
                    }}
                  >
                    <View
                      style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: statusColor(item()) }}
                    />
                    <Text
                      style={{
                        fontFamily: 'monospace',
                        fontSize: 12,
                        color: colors().ink,
                        flex: 1,
                        numberOfLines: 1,
                      }}
                    >
                      {item().command || '—'}
                    </Text>
                    <If when={isMirror()}>
                      <Text style={{ fontSize: 10.5, color: colors().agentGlow }}>{t('blocks.mirrorBadge')}</Text>
                    </If>
                    <Text
                      style={{
                        fontSize: 10.5,
                        color: failed() ? colors().danger : colors().muted,
                        fontVariant: ['tabular-nums'],
                      }}
                    >
                      {failed() ? `exit ${item().exit_code}` : formatDuration(item())}
                    </Text>
                    <View style={{ ...row, gap: 0 }}>
                      <Action
                        size="xs"
                        compact
                        icon="copy"
                        id={'block-copy-' + item().seq}
                        text={t('blocks.copy')}
                        on={() => copyBlock(item())}
                      />
                      <Action
                        size="xs"
                        compact
                        icon="rotateCcw"
                        id={'block-rerun-' + item().seq}
                        disabled={isMirror()}
                        text={t('blocks.rerun')}
                        on={() => rerunBlock(item())}
                      />
                      <Action
                        size="xs"
                        compact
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
