import { effect, Scroll, signal, Text, View } from 'nsh';
import { Popover, ResizablePanel, ResizablePanelGroup } from 'nsh/base';
import { AppModeSwitch, useTitleBar } from '../components/Chrome';
import { LaunchColumns, type LaunchTarget } from '../components/LaunchColumns';
import { TerminalPane } from '../components/TerminalPane';
import { Icon, SessionIcon } from '../components/icons';
import { Action, card, row } from '../components/kit';
import { leaf } from '../sessions';
import { splitLeaves, type Pane, type SplitNode } from '../studio';
import { colors } from '../theme';
import { t } from '../i18n';
import type { Workspace } from '../workspace';

const TERMINAL_BG = '#171B22';

function TerminalSplitView(props: { w: Workspace; node: () => SplitNode; inSplit: () => boolean }) {
  const { w } = props;
  return (
    <Each
      of={[props.node()]}
      key={(n) => (n.kind === 'leaf' ? 'term-leaf-' + n.paneId : 'term-split-' + n.id + '-' + n.axis)}
    >
      {(item) => {
        const snap = item();
        if (snap.kind === 'leaf') {
          const pane = () => w.terminalPool.paneBySessionId(snap.paneId);
          return (
            <If when={pane()}>
              {(p) => {
                const isFocused = () => w.terminalPool.focusedSessionId() === p().sessionId;
                const showPaneHeader = () =>
                  props.inSplit() || !!p().sshHostId || p().ptyKind === 'agent_native';
                return (
                  <View
                    testID={'terminal-mode-pane-' + p().sessionId}
                    onTouchStartCapture={() => w.terminalPool.focusPane(p())}
                    onFocusIn={() => w.terminalPool.focusPane(p())}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      minHeight: 0,
                      backgroundColor: TERMINAL_BG,
                      borderWidth: props.inSplit() ? 1 : 0,
                      borderColor: props.inSplit() && isFocused() ? colors().focusRing : colors().line,
                      overflow: 'hidden',
                    }}
                  >
                    <If when={showPaneHeader()}>
                      <View
                        style={{
                          ...row,
                          height: 28,
                          paddingHorizontal: 10,
                          borderBottomWidth: 1,
                          borderColor: colors().line,
                          backgroundColor: '#11151B',
                          gap: 6,
                        }}
                      >
                        <If when={p().sshHostId} else={
                          <SessionIcon
                            kind="pty"
                            name={p().name}
                            size={12}
                            agentNative={p().ptyKind === 'agent_native'}
                          />
                        }>
                          <Icon name="key" size={12} color={colors().jade} />
                        </If>
                        <Text
                          style={{
                            fontFamily: 'monospace',
                            fontSize: 11,
                            color: colors().secondary,
                            flex: 1,
                            numberOfLines: 1,
                          }}
                        >
                          {p().sshHostId
                            ? `ssh ${w.studio.sshHostLabel(p().node, p().sshHostId)} · ${p().cwd}`
                            : `${p().title()} · ${p().meta().shell_cwd || p().cwd}`}
                        </Text>
                        <If when={p().ptyKind === 'agent_native'}>
                          <View
                            style={{
                              paddingHorizontal: 5,
                              paddingVertical: 1,
                              borderRadius: 4,
                              backgroundColor: '#A78BFA20',
                            }}
                          >
                            <Text style={{ fontSize: 10, fontWeight: 600, color: '#A78BFA' }}>
                              {t('termMode.nativeAgentBadge')}
                            </Text>
                          </View>
                        </If>
                        <Action
                          size="xs"
                          compact
                          icon="columns"
                          id={'term-split-pane-' + p().sessionId}
                          text={t('termMode.splitHorizontal')}
                          on={() => {
                            w.terminalPool.focusPane(p());
                            void w.terminalPool.splitFocused('horizontal').catch(w.studio.fail);
                          }}
                        />
                        <Action
                          size="xs"
                          compact
                          icon="close"
                          id={'term-close-pane-' + p().sessionId}
                          text={t('studio.closePty')}
                          on={() => w.terminalPool.closePane(p().sessionId)}
                        />
                      </View>
                    </If>
                    <If when={p().grid}>
                      <TerminalPane
                        studio={w.studio}
                        pane={p()}
                        onFocusPane={() => w.terminalPool.focusPane(p())}
                      />
                    </If>
                  </View>
                );
              }}
            </If>
          );
        }
        return (
          <ResizablePanelGroup
            axis={snap.axis}
            handleAccessibilityLabel={snap.axis === 'horizontal' ? 'Resize columns' : 'Resize rows'}
            handleStyle={
              snap.axis === 'horizontal'
                ? { width: 1, backgroundColor: colors().line }
                : { height: 1, backgroundColor: colors().line }
            }
            style={{ flex: 1, minWidth: 0, minHeight: 0 }}
          >
            <ResizablePanel minSize={140}>
              <TerminalSplitView
                w={w}
                node={() => {
                  const cur = props.node();
                  return cur.kind === 'split' ? cur.first : snap.first;
                }}
                inSplit={() => true}
              />
            </ResizablePanel>
            <ResizablePanel minSize={140}>
              <TerminalSplitView
                w={w}
                node={() => {
                  const cur = props.node();
                  return cur.kind === 'split' ? cur.second : snap.second;
                }}
                inSplit={() => true}
              />
            </ResizablePanel>
          </ResizablePanelGroup>
        );
      }}
    </Each>
  );
}

export function TerminalModeView(props: { w: Workspace }) {
  const { w } = props;
  const tb = useTitleBar();
  const menuOpen = signal(false);
  const launcher = signal<LaunchTarget | null>(null);

  queueMicrotask(() => {
    w.terminalPool.ensureVisibleSession();
  });

  let lastHandledNonce = w.commandAction()?.nonce ?? 0;
  effect(() => {
    const cmd = w.commandAction();
    if (!cmd || cmd.nonce === lastHandledNonce || w.appMode() !== 'terminal') return;
    if (cmd.kind === 'open-launcher' || cmd.kind === 'new-pty') {
      lastHandledNonce = cmd.nonce;
      launcher.set({ kind: 'pty', fromTerminalMode: true });
    }
  });

  const cloudNode = () => w.nodes.find((n) => n.is_cloud_workspace);
  const sshEntries = () => w.studio.allSshHosts();
  const focusedPane = (): Pane | null => w.terminalPool.focusedPane();
  const activeTab = () => w.terminalPool.activeTab();
  const runningCount = () => w.runningAgentsCount();
  const runningLabel = () => w.runningAgentLabel();

  const statusShell = () => {
    const p = focusedPane();
    if (!p) return leaf(w.v7Settings().chat.default_shell || '/bin/zsh');
    if (p.sshHostId) return 'ssh · ' + w.studio.sshHostLabel(p.node, p.sshHostId);
    if (p.ptyKind === 'agent_native') return p.name;
    return leaf(w.v7Settings().chat.default_shell || '/bin/zsh');
  };

  const statusCwd = () => {
    const p = focusedPane();
    if (!p) return '~';
    return p.meta().shell_cwd || p.cwd || '~';
  };

  return (
    <View
      testID="terminal-mode-view"
      style={{ flex: 1, minWidth: 0, minHeight: 0, backgroundColor: TERMINAL_BG }}
    >
      {/* 42px Custom Titlebar */}
      <View
        desktop={{ windowDrag: true }}
        style={{
          ...row,
          height: 42,
          paddingLeft: Math.max(12, (tb().left ?? 0) + 8),
          paddingRight: Math.max(12, (tb().right ?? 0) + 10),
          backgroundColor: colors().canvas,
          borderBottomWidth: 1,
          borderColor: colors().line,
          gap: 8,
        }}
      >
        <AppModeSwitch w={w} />

        {/* Terminal Tabs */}
        <View
          testID="terminal-mode-tabs"
          style={{ ...row, flex: 1, minWidth: 0, height: 34, gap: 4 }}
        >
          <Scroll
            horizontal
            style={{ flexShrink: 1, minWidth: 0, height: 34 }}
            contentStyle={{ ...row, gap: 3, alignItems: 'center', height: 34 }}
          >
            <Each of={w.terminalPool.tabs()} key={(tab) => tab.id}>
              {(tab) => {
                const isActive = () => w.terminalPool.activeTabId() === tab().id;
                const primary = () =>
                  w.terminalPool.paneBySessionId(tab().focusedPaneId) ??
                  w.terminalPool.tabPanes(tab())[0];
                const paneCount = () => splitLeaves(tab().tree).length;
                const tabTitle = () => {
                  const p = primary();
                  if (!p) return 'Terminal';
                  if (tab().customTitle) return tab().customTitle!;
                  if (p.sshHostId) return w.studio.sshHostLabel(p.node, p.sshHostId);
                  if (p.ptyKind === 'agent_native') return p.title();
                  return `${p.title()} · ${leaf(p.meta().shell_cwd || p.cwd)}`;
                };
                return (
                  <If when={primary()}>
                    {(p) => (
                      <View
                        testID={'terminal-mode-tab-' + p().sessionId}
                        style={{
                          ...row,
                          height: 28,
                          maxWidth: 220,
                          paddingLeft: 9,
                          paddingRight: 4,
                          gap: 6,
                          borderRadius: 7,
                          borderCurve: 'continuous',
                          backgroundColor: isActive() ? TERMINAL_BG : 'transparent',
                          borderWidth: 1,
                          borderColor: isActive() ? colors().lineStrong : 'transparent',
                        }}
                      >
                        <View
                          role="tab"
                          accessibilityLabel={tabTitle()}
                          onPress={() => w.terminalPool.activateTab(tab().id)}
                          style={{ ...row, flex: 1, minWidth: 0, gap: 6, cursor: 'pointer' }}
                        >
                          <If
                            when={p().sshHostId}
                            else={
                              <SessionIcon
                                kind="pty"
                                name={p().name}
                                size={12}
                                agentNative={p().ptyKind === 'agent_native'}
                              />
                            }
                          >
                            <Icon name="key" size={12} color={colors().jade} />
                          </If>
                          <Text
                            style={{
                              fontFamily: 'monospace',
                              fontSize: 11.5,
                              fontWeight: isActive() ? 600 : 500,
                              color: isActive() ? colors().ink : colors().secondary,
                              numberOfLines: 1,
                              flexShrink: 1,
                            }}
                          >
                            {tabTitle()}
                          </Text>
                          <If when={paneCount() > 1}>
                            <Text
                              style={{
                                fontSize: 10,
                                color: colors().muted,
                                fontVariant: ['tabular-nums'],
                              }}
                            >
                              {'×' + paneCount()}
                            </Text>
                          </If>
                        </View>
                        <Action
                          size="xs"
                          compact
                          icon="close"
                          id={'term-tab-close-' + p().sessionId}
                          text={t('termMode.closeTab')}
                          on={() => w.terminalPool.closeTab(tab().id)}
                        />
                      </View>
                    )}
                  </If>
                );
              }}
            </Each>
          </Scroll>

          {/* ＋ ▾ New-tab Menu */}
          <Popover
            open={menuOpen()}
            onOpenChange={(e) => menuOpen.set(e.open)}
            placement="bottom"
            popupStyle={{
              ...card,
              width: 248,
              padding: 5,
              gap: 2,
              borderColor: colors().lineStrong,
              boxShadow: colors().shadowMd,
            }}
            trigger={
              <View
                role="button"
                testID="terminal-new-tab-menu-btn"
                accessibilityLabel={t('termMode.newTabMenu')}
                onPress={() => menuOpen.update((v) => !v)}
                hoverStyle={{ backgroundColor: colors().hover }}
                style={{
                  ...row,
                  height: 28,
                  paddingHorizontal: 9,
                  gap: 4,
                  borderRadius: 7,
                  borderCurve: 'continuous',
                  backgroundColor: menuOpen() ? colors().activeRow : colors().subtle,
                  borderWidth: 1,
                  borderColor: colors().line,
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                <Text style={{ fontSize: 12.5, fontWeight: 600, color: colors().ink }}>＋ ▾</Text>
              </View>
            }
          >
            <View testID="terminal-new-tab-menu" style={{ gap: 2 }}>
              <View
                role="button"
                testID="term-menu-launcher"
                onPress={() => {
                  menuOpen.set(false);
                  launcher.set({ kind: 'pty', fromTerminalMode: true });
                }}
                hoverStyle={{ backgroundColor: colors().hover }}
                style={{ ...row, height: 30, paddingHorizontal: 8, gap: 7, borderRadius: 6, cursor: 'pointer' }}
              >
                <Icon name="grid" size={13} color={colors().jade} />
                <Text style={{ fontSize: 12, color: colors().ink, flex: 1 }}>
                  {t('termMode.openLauncher')}
                </Text>
                <Text style={{ fontFamily: 'monospace', fontSize: 10.5, color: colors().muted }}>
                  ⌘N
                </Text>
              </View>
              <View style={{ height: 1, backgroundColor: colors().line, marginVertical: 2 }} />
              <View
                role="button"
                testID="term-menu-local-shell"
                onPress={() => {
                  menuOpen.set(false);
                  void w.terminalPool.openNewLocalTab().catch(w.studio.fail);
                }}
                hoverStyle={{ backgroundColor: colors().hover }}
                style={{ ...row, height: 30, paddingHorizontal: 8, gap: 7, borderRadius: 6, cursor: 'pointer' }}
              >
                <Icon name="terminal" size={13} color={colors().secondary} />
                <Text style={{ fontSize: 12, color: colors().ink, flex: 1 }}>
                  {t('termMode.localShell')}
                </Text>
                <Text style={{ fontFamily: 'monospace', fontSize: 10.5, color: colors().muted }}>
                  ⌘T
                </Text>
              </View>
              <If when={cloudNode()}>
                {(cn) => (
                  <View
                    role="button"
                    testID="term-menu-cloud-server"
                    onPress={() => {
                      menuOpen.set(false);
                      const root = cn().allowed_roots[0] || '/work';
                      void w.terminalPool.openTab(cn().node_id, root, null).catch(w.studio.fail);
                    }}
                    hoverStyle={{ backgroundColor: colors().hover }}
                    style={{
                      ...row,
                      height: 30,
                      paddingHorizontal: 8,
                      gap: 7,
                      borderRadius: 6,
                      cursor: 'pointer',
                    }}
                  >
                    <Icon name="cloud" size={13} color={colors().jade} />
                    <Text style={{ fontSize: 12, color: colors().ink, flex: 1 }}>
                      {cn().display_name || t('termMode.cloudServer')}
                    </Text>
                  </View>
                )}
              </If>
              <If when={sshEntries().length > 0}>
                <View style={{ height: 1, backgroundColor: colors().line, marginVertical: 2 }} />
                <Each of={sshEntries()} key={(item) => item.node + '-' + item.host.id}>
                  {(item) => (
                    <View
                      role="button"
                      testID={'term-menu-ssh-' + item().host.id.replace(/[^a-zA-Z0-9._-]+/g, '-')}
                      onPress={() => {
                        menuOpen.set(false);
                        void w.terminalPool
                          .openTab(item().node, item().host.default_dir || '~', item().host.id)
                          .catch(w.studio.fail);
                      }}
                      hoverStyle={{ backgroundColor: colors().hover }}
                      style={{
                        ...row,
                        height: 30,
                        paddingHorizontal: 8,
                        gap: 7,
                        borderRadius: 6,
                        cursor: 'pointer',
                      }}
                    >
                      <Icon name="key" size={13} color={colors().secondary} />
                      <Text style={{ fontSize: 12, color: colors().ink, flex: 1, numberOfLines: 1 }}>
                        {t('termMode.sshPrefix', { name: item().host.label || item().host.host })}
                      </Text>
                    </View>
                  )}
                </Each>
              </If>
              <View style={{ height: 1, backgroundColor: colors().line, marginVertical: 2 }} />
              <View
                role="button"
                testID="term-menu-split-h"
                onPress={() => {
                  menuOpen.set(false);
                  void w.terminalPool.splitFocused('horizontal').catch(w.studio.fail);
                }}
                hoverStyle={{ backgroundColor: colors().hover }}
                style={{ ...row, height: 30, paddingHorizontal: 8, gap: 7, borderRadius: 6, cursor: 'pointer' }}
              >
                <Icon name="columns" size={13} color={colors().secondary} />
                <Text style={{ fontSize: 12, color: colors().ink, flex: 1 }}>
                  {t('termMode.splitHorizontal')}
                </Text>
                <Text style={{ fontFamily: 'monospace', fontSize: 10.5, color: colors().muted }}>
                  ⌘D
                </Text>
              </View>
            </View>
          </Popover>
        </View>

        {/* Running Agent Pill (only shown when agents are running) */}
        <If when={runningCount() > 0}>
          <View
            role="button"
            testID="terminal-running-agent-pill"
            accessibilityLabel={t('appMode.agentRunning', { agent: runningLabel() })}
            onPress={() => w.setAppMode('ai')}
            hoverStyle={{ backgroundColor: '#A78BFA2E' }}
            style={{
              ...row,
              height: 24,
              paddingHorizontal: 9,
              borderRadius: 7,
              borderCurve: 'continuous',
              backgroundColor: '#A78BFA1A',
              borderWidth: 1,
              borderColor: '#A78BFA59',
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <Text style={{ fontSize: 11.5, fontWeight: 600, color: '#A78BFA' }}>
              {t('appMode.agentRunning', { agent: runningLabel() })}
            </Text>
          </View>
        </If>
      </View>

      {/* Main Terminal Split Tree */}
      <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
        <If
          when={activeTab()}
          else={
            <View
              testID="terminal-mode-empty"
              style={{
                flex: 1,
                alignItems: 'center',
                justifyContent: 'center',
                gap: 12,
                padding: 24,
                backgroundColor: TERMINAL_BG,
              }}
            >
              <View
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: 12,
                  borderCurve: 'continuous',
                  backgroundColor: colors().subtle,
                  borderWidth: 1,
                  borderColor: colors().line,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Icon name="terminal" size={20} color={colors().jade} />
              </View>
              <Text style={{ fontSize: 16, fontWeight: 600, color: colors().ink }}>
                {t('termMode.emptyTitle')}
              </Text>
              <Text style={{ fontSize: 12.5, color: colors().muted, textAlign: 'center' }}>
                {t('termMode.emptyHint')}
              </Text>
              <View style={{ ...row, gap: 8 }}>
                <Action
                  size="sm"
                  primary
                  id="terminal-empty-new-shell"
                  text={t('termMode.newLocalBtn')}
                  on={() => void w.terminalPool.openNewLocalTab().catch(w.studio.fail)}
                />
                <Action
                  size="sm"
                  variant="outline"
                  id="terminal-empty-open-launcher"
                  text={'⊞ ' + t('termMode.openLauncher')}
                  on={() => launcher.set({ kind: 'pty', fromTerminalMode: true })}
                />
              </View>
            </View>
          }
        >
          {(tab) => (
            <TerminalSplitView
              w={w}
              node={() => tab().tree}
              inSplit={() => tab().tree.kind === 'split'}
            />
          )}
        </If>
      </View>

      {/* Thin Bottom Status Bar */}
      <View
        testID="terminal-status-bar"
        style={{
          ...row,
          height: 24,
          paddingHorizontal: 12,
          borderTopWidth: 1,
          borderColor: colors().line,
          backgroundColor: '#0D1011',
          gap: 12,
        }}
      >
        <Text style={{ fontFamily: 'monospace', fontSize: 11, fontWeight: 600, color: colors().jade }}>
          ● Congminal
        </Text>
        <Text style={{ fontFamily: 'monospace', fontSize: 11, color: colors().muted }}>
          {statusShell()}
        </Text>
        <Text
          style={{
            fontFamily: 'monospace',
            fontSize: 11,
            color: colors().secondary,
            flex: 1,
            numberOfLines: 1,
          }}
        >
          {statusCwd()}
        </Text>
        <Text
          style={{
            fontFamily: 'monospace',
            fontSize: 11,
            color: colors().muted,
            fontVariant: ['tabular-nums'],
          }}
        >
          {t('termMode.statusPanes', { count: w.terminalPool.activePaneCount() })}
        </Text>
      </View>

      <If when={launcher()}>
        {(target) => (
          <LaunchColumns
            s={w.studio}
            target={target()}
            close={() => launcher.set(null)}
          />
        )}
      </If>
    </View>
  );
}
