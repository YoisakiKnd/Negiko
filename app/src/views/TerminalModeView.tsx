import { Scroll, signal, Storage, Text, View } from 'nsh';
import { Popover, ResizablePanel, ResizablePanelGroup, Tooltip } from 'nsh/base';
import { InsetCanvas } from '../shell/SpatialShell';
import { StageHeaderBar } from '../shell/TopChromeBar';
import { LaunchColumns, type LaunchTarget } from '../components/LaunchColumns';
import { TerminalPane } from '../components/TerminalPane';
import { TerminalAssistantSidebar } from '../components/TerminalAssistantSidebar';
import { Icon, SessionIcon, type Glyph } from '../components/icons';
import { Action, row } from '../components/kit';
import { EASE_FLUID, MOTION_FAST } from '../design/motion';
import { leaf } from '../sessions';
import { splitLeaves, type SplitNode } from '../studio';
import { colors } from '../theme';
import { t } from '../i18n';
import type { Workspace } from '../workspace';

const ASSISTANT_WIDTH_KEY = 'negiko.terminal.assistant.width';
const ASSISTANT_DEFAULT_WIDTH = 360;
const ASSISTANT_MIN_WIDTH = 280;
const ASSISTANT_MAX_WIDTH = 560;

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
                      backgroundColor: colors().terminalBg,
                      overflow: 'hidden',
                      opacity: props.inSplit() && !isFocused() ? 0.78 : 1,
                    }}
                  >
                    <If when={showPaneHeader()}>
                      <View
                        style={{
                          ...row,
                          height: 24,
                          paddingLeft: 12,
                          paddingRight: 4,
                          gap: 6,
                        }}
                      >
                        <If when={p().sshHostId} else={
                          <SessionIcon
                            kind="pty"
                            name={p().name}
                            size={11}
                            agentNative={p().ptyKind === 'agent_native'}
                          />
                        }>
                          <Icon name="key" size={11} color={colors().muted} />
                        </If>
                        <Text
                          style={{
                            fontSize: 11,
                            color: isFocused() ? colors().secondary : colors().muted,
                            flex: 1,
                            numberOfLines: 1,
                          }}
                        >
                          {p().sshHostId
                            ? `${w.studio.sshHostLabel(p().node, p().sshHostId)} · ${p().cwd}`
                            : p().ptyKind === 'agent_native'
                              ? `${p().title()} · ${t('termMode.nativeAgentBadge')}`
                              : `${p().title()} · ${leaf(p().meta().shell_cwd || p().cwd)}`}
                        </Text>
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

/** One quiet titlebar icon button (26×26, no chrome until hovered). */
function TitleIcon(props: {
  id: string;
  icon: Glyph;
  label: string;
  on: () => void;
  active?: boolean;
}) {
  return (
    <View
      role="button"
      testID={props.id}
      accessibilityLabel={props.label}
      onPress={props.on}
      hoverStyle={{ backgroundColor: colors().activeRow }}
      style={{
        width: 26,
        height: 26,
        borderRadius: 6,
        borderCurve: 'continuous',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: props.active ? colors().activeRow : 'transparent',
        cursor: 'pointer',
        flexShrink: 0,
      }}
    >
      <Icon name={props.icon} size={15} color={props.active ? colors().ink : colors().secondary} />
    </View>
  );
}

function MenuRow(props: {
  id: string;
  icon: Glyph;
  text: string;
  hint?: string;
  on: () => void;
}) {
  return (
    <View
      role="button"
      testID={props.id}
      onPress={props.on}
      hoverStyle={{ backgroundColor: colors().hover }}
      style={{ ...row, height: 28, paddingHorizontal: 8, gap: 8, borderRadius: 6, cursor: 'pointer' }}
    >
      <Icon name={props.icon} size={14} color={colors().secondary} />
      <Text style={{ fontSize: 12.5, color: colors().ink, flex: 1, numberOfLines: 1 }}>{props.text}</Text>
      <If when={props.hint}>
        <Text style={{ fontSize: 11, color: colors().muted }}>{props.hint}</Text>
      </If>
    </View>
  );
}

export function TerminalModeView(props: { w: Workspace }) {
  const { w } = props;
  const menuOpen = signal(false);
  const launcher = signal<LaunchTarget | null>(null);
  const assistantWidth = signal(ASSISTANT_DEFAULT_WIDTH);
  let saveTimer: ReturnType<typeof setTimeout> | null = null;

  void Storage.getItem(ASSISTANT_WIDTH_KEY)
    .then((raw) => {
      const n = raw ? Number(raw) : NaN;
      if (Number.isFinite(n) && n >= ASSISTANT_MIN_WIDTH && n <= ASSISTANT_MAX_WIDTH) {
        assistantWidth.set(Math.round(n));
      }
    })
    .catch(() => {});

  const saveAssistantWidth = (size: number) => {
    const clamped = Math.round(Math.max(ASSISTANT_MIN_WIDTH, Math.min(ASSISTANT_MAX_WIDTH, size)));
    assistantWidth.set(clamped);
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void Storage.setItem(ASSISTANT_WIDTH_KEY, String(clamped)).catch(() => {});
    }, 180);
  };

  queueMicrotask(() => {
    w.terminalPool.ensureVisibleSession();
  });

  w.onCommand((command) => {
    if (w.appMode() !== 'terminal') return;
    if (command === 'open-launcher' || command === 'new-pty') {
      launcher.set({ kind: 'pty', fromTerminalMode: true });
    }
  });

  const cloudNode = () => w.nodes.find((n) => n.is_cloud_workspace);
  const sshEntries = () => w.studio.allSshHosts();
  const activeTab = () => w.terminalPool.activeTab();
  const runningCount = () => w.runningAgentsCount();
  const runningLabel = () => w.runningAgentLabel();
  const closeMenu = (fn: () => void) => () => {
    menuOpen.set(false);
    fn();
  };

  return (
    <View
      testID="terminal-mode-view"
      style={{ flex: 1, minWidth: 0, minHeight: 0, backgroundColor: colors().terminalBg }}
    >
      <StageHeaderBar
        w={w}
        sidebarExpanded={false}
        backgroundColor={colors().terminalBg}
        left={
          <View
            testID="terminal-mode-tabs"
            style={{ ...row, flex: 1, minWidth: 0, height: 32, gap: 2 }}
          >
            <Scroll
              horizontal
              style={{ flexShrink: 1, minWidth: 0, height: 32 }}
              contentStyle={{ ...row, gap: 2, alignItems: 'center', height: 32 }}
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
                    if (!p) return t('appMode.terminal');
                    if (tab().customTitle) return tab().customTitle!;
                    if (p.sshHostId) return w.studio.sshHostLabel(p.node, p.sshHostId);
                    if (p.ptyKind === 'agent_native') return p.title();
                    return leaf(p.meta().shell_cwd || p.cwd) || p.title();
                  };
                  return (
                    <If when={primary()}>
                      {(p) => (
                        <View
                          testID={'terminal-mode-tab-' + p().sessionId}
                          hoverStyle={isActive() ? undefined : { backgroundColor: colors().hover }}
                          style={{
                            ...row,
                            height: 26,
                            minWidth: 96,
                            maxWidth: 200,
                            paddingLeft: 10,
                            paddingRight: isActive() ? 3 : 10,
                            gap: 6,
                            borderRadius: 6,
                            borderCurve: 'continuous',
                            backgroundColor: isActive() ? colors().activeRow : 'transparent',
                          }}
                        >
                          <View
                            role="tab"
                            accessibilityLabel={tabTitle()}
                            onPress={() => w.terminalPool.activateTab(tab().id)}
                            style={{ ...row, flex: 1, minWidth: 0, gap: 6, cursor: 'pointer' }}
                          >
                            <If when={p().sshHostId || p().ptyKind === 'agent_native'}>
                              <If
                                when={p().sshHostId}
                                else={
                                  <SessionIcon kind="pty" name={p().name} size={12} agentNative />
                                }
                              >
                                <Icon name="key" size={12} color={colors().muted} />
                              </If>
                            </If>
                            <Text
                              style={{
                                fontSize: 12,
                                fontWeight: 500,
                                color: isActive() ? colors().ink : colors().muted,
                                numberOfLines: 1,
                                flexShrink: 1,
                                fontSmoothing: 'antialiased',
                              }}
                            >
                              {tabTitle()}
                            </Text>
                            <If when={paneCount() > 1}>
                              <Icon name="columns" size={11} color={colors().muted} />
                            </If>
                          </View>
                          <If when={isActive()}>
                            <View
                              role="button"
                              testID={'term-tab-close-' + p().sessionId}
                              accessibilityLabel={t('termMode.closeTab')}
                              onPress={() => w.terminalPool.closeTab(tab().id)}
                              hoverStyle={{ backgroundColor: colors().hover }}
                              style={{
                                width: 20,
                                height: 20,
                                borderRadius: 5,
                                alignItems: 'center',
                                justifyContent: 'center',
                                cursor: 'pointer',
                              }}
                            >
                              <Icon name="close" size={11} color={colors().muted} />
                            </View>
                          </If>
                        </View>
                      )}
                    </If>
                  );
                }}
              </Each>
            </Scroll>

            <TitleIcon
              id="terminal-new-tab-btn"
              icon="plus"
              label={t('termMode.localShell')}
              on={() => void w.terminalPool.openNewLocalTab().catch(w.studio.fail)}
            />
            <Popover
              open={menuOpen()}
              onOpenChange={(e) => menuOpen.set(e.open)}
              placement="bottom"
              popupStyle={{
                width: 240,
                padding: 4,
                gap: 1,
                borderRadius: 10,
                borderCurve: 'continuous',
                borderWidth: 1,
                borderColor: colors().lineStrong,
                backgroundColor: colors().card,
                boxShadow: colors().shadowMd,
              }}
              trigger={
                <View
                  role="button"
                  testID="terminal-new-tab-menu-btn"
                  accessibilityLabel={t('termMode.newTabMenu')}
                  onPress={() => menuOpen.update((v) => !v)}
                  hoverStyle={{ backgroundColor: colors().activeRow }}
                  style={{
                    width: 18,
                    height: 26,
                    marginLeft: -2,
                    borderRadius: 6,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: menuOpen() ? colors().activeRow : 'transparent',
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                >
                  <Icon name="chevronDown" size={12} color={colors().muted} />
                </View>
              }
            >
              <View testID="terminal-new-tab-menu" style={{ gap: 1 }}>
                <MenuRow
                  id="term-menu-local-shell"
                  icon="terminal"
                  text={t('termMode.localShell')}
                  hint="⌘T"
                  on={closeMenu(() => void w.terminalPool.openNewLocalTab().catch(w.studio.fail))}
                />
                <MenuRow
                  id="term-menu-split-h"
                  icon="columns"
                  text={t('termMode.splitHorizontal')}
                  hint="⌘D"
                  on={closeMenu(() => void w.terminalPool.splitFocused('horizontal').catch(w.studio.fail))}
                />
                <MenuRow
                  id="term-menu-launcher"
                  icon="grid"
                  text={t('termMode.openLauncher')}
                  hint="⌘N"
                  on={closeMenu(() => launcher.set({ kind: 'pty', fromTerminalMode: true }))}
                />
                <If when={cloudNode() || sshEntries().length > 0}>
                  <View style={{ height: 1, backgroundColor: colors().line, marginVertical: 3, marginHorizontal: 6 }} />
                </If>
                <If when={cloudNode()}>
                  {(cn) => (
                    <MenuRow
                      id="term-menu-cloud-server"
                      icon="cloud"
                      text={cn().display_name || t('termMode.cloudServer')}
                      on={closeMenu(() => {
                        const root = cn().allowed_roots[0] || '/work';
                        void w.terminalPool.openTab(cn().node_id, root, null).catch(w.studio.fail);
                      })}
                    />
                  )}
                </If>
                <Each of={sshEntries()} key={(item) => item.node + '-' + item.host.id}>
                  {(item) => (
                    <MenuRow
                      id={'term-menu-ssh-' + item().host.id.replace(/[^a-zA-Z0-9._-]+/g, '-')}
                      icon="server"
                      text={t('termMode.sshPrefix', { name: item().host.label || item().host.host })}
                      on={closeMenu(() =>
                        void w.terminalPool
                          .openTab(item().node, item().host.default_dir || '~', item().host.id)
                          .catch(w.studio.fail),
                      )}
                    />
                  )}
                </Each>
              </View>
            </Popover>
          </View>
        }
        right={
          <View style={{ ...row, gap: 4, flexShrink: 0 }}>
            <If when={runningCount() > 0}>
              <View
                role="button"
                testID="terminal-running-agent-pill"
                accessibilityLabel={t('appMode.agentRunning', { agent: runningLabel() })}
                onPress={() => w.setAppMode('ai')}
                hoverStyle={{ backgroundColor: colors().activeRow }}
                style={{
                  ...row,
                  height: 26,
                  gap: 6,
                  paddingHorizontal: 8,
                  borderRadius: 6,
                  cursor: 'pointer',
                  flexShrink: 0,
                }}
              >
                <View style={{ width: 5, height: 5, borderRadius: 2.5, backgroundColor: colors().agentGlow }} />
                <Text style={{ fontSize: 12, color: colors().secondary }}>
                  {t('appMode.agentRunning', { agent: runningLabel() })}
                </Text>
              </View>
            </If>
            <View
              role="button"
              testID="toggle-terminal-assistant-btn"
              accessibilityLabel={
                w.terminalAssistantOpen() ? t('termAssistant.closeTip') : t('termAssistant.openTip')
              }
              tooltip={
                <Tooltip
                  style={{
                    backgroundColor: colors().card,
                    borderWidth: 1,
                    borderColor: colors().lineStrong,
                    borderRadius: 6,
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    boxShadow: colors().shadowSm,
                  }}
                >
                  <Text style={{ fontSize: 11.5, color: colors().ink }}>
                    {w.terminalAssistantOpen() ? t('termAssistant.closeTip') : t('termAssistant.openTip')}
                  </Text>
                </Tooltip>
              }
              onPress={() => w.toggleTerminalAssistant()}
              hoverStyle={{ backgroundColor: colors().activeRow }}
              style={{
                width: 26,
                height: 26,
                borderRadius: 6,
                borderCurve: 'continuous',
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: w.terminalAssistantOpen() ? colors().activeRow : 'transparent',
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <Icon
                name="panelRight"
                size={14.5}
                color={w.terminalAssistantOpen() ? colors().ink : colors().secondary}
              />
            </View>
          </View>
        }
      />

      <InsetCanvas backgroundColor={colors().terminalBg}>
        <ResizablePanelGroup
          testID="terminal-assistant-split"
          axis="horizontal"
          handleAccessibilityLabel="Resize assistant sidebar"
          handleStyle={{ width: 5, backgroundColor: 'transparent' }}
          renderHandle={(ctx) => {
            const active = ctx.state !== 'idle';
            return (
              <View
                style={{
                  width: '100%',
                  height: '100%',
                  alignItems: 'center',
                  justifyContent: 'center',
                  position: 'relative',
                }}
              >
                <View
                  style={{
                    width: active ? 2 : 1,
                    height: '100%',
                    backgroundColor: active ? colors().agentGlow : colors().line,
                    transitionProperty: 'colors',
                    transitionDuration: MOTION_FAST,
                    transitionTimingFunction: EASE_FLUID,
                  }}
                />
                <If when={active}>
                  <View
                    style={{
                      position: 'absolute',
                      width: 3,
                      height: 28,
                      borderRadius: 2,
                      backgroundColor: colors().agentGlow,
                    }}
                  />
                </If>
              </View>
            );
          }}
          style={{ flex: 1, minWidth: 0, minHeight: 0 }}
        >
          <ResizablePanel minSize={320}>
            <If
              when={activeTab()}
              else={
                <View
                  testID="terminal-mode-empty"
                  style={{
                    flex: 1,
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 10,
                    padding: 24,
                    backgroundColor: colors().terminalBg,
                  }}
                >
                  <Icon name="terminal" size={28} color={colors().muted} strokeWidth={1.25} />
                  <Text style={{ fontSize: 14, fontWeight: 600, color: colors().ink }}>
                    {t('termMode.emptyTitle')}
                  </Text>
                  <Text style={{ fontSize: 12.5, color: colors().muted, textAlign: 'center' }}>
                    {t('termMode.emptyHint')}
                  </Text>
                  <View style={{ ...row, gap: 8, marginTop: 6 }}>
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
                      icon="grid"
                      id="terminal-empty-open-launcher"
                      text={t('termMode.openLauncher')}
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
          </ResizablePanel>

          <ResizablePanel
            fixed
            size={assistantWidth()}
            minSize={ASSISTANT_MIN_WIDTH}
            maxSize={ASSISTANT_MAX_WIDTH}
            visible={w.terminalAssistantOpen()}
            onResize={(e) => saveAssistantWidth(e.size)}
          >
            <TerminalAssistantSidebar w={w} />
          </ResizablePanel>
        </ResizablePanelGroup>
      </InsetCanvas>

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
