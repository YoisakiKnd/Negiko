import { Clipboard, computed, effect, Scroll, signal, View, Text } from 'nsh';
import { ContextMenu, Input, Popover, ResizablePanelGroup, ResizablePanel } from 'nsh/base';
import { AcpAgentPane } from '../components/AcpAgentPane';
import { TerminalPane } from '../components/TerminalPane';
import { MissionBoard } from '../components/MissionBoard';
import { WorkspaceInspector } from '../components/WorkspaceInspector';
import { LaunchColumns, type LaunchKind, type LaunchTarget } from '../components/LaunchColumns';
import { SessionSidebar } from '../components/SessionSidebar';
import { StageHeaderBar } from '../shell/TopChromeBar';
import { InsetCanvas } from '../shell/SpatialShell';
import { StatusDot } from '../design/Primitives';
import { Icon, SessionIcon } from '../components/icons';
import { Action, Field, Sheet, card, label, row, wrap } from '../components/kit';
import { colors } from '../theme';
import { t, tPaneStatus } from '../i18n';
import type { Workspace } from '../workspace';
import {
  splitLeaves,
  type Pane,
  type SplitAxis,
  type SplitNode,
  type Studio,
  type StudioTab,
} from '../studio';
import type { SshHostProfile } from '../types';

type Target = LaunchTarget;

type Panels = {
  s: Studio;
  child: (p: Pane) => void;
  splitLaunch: (p: Pane, axis: SplitAxis) => void;
};

function Tile(props: Panels & { pane: Pane; inSplit: boolean; zoomed?: boolean }) {
  const { s, pane: p, child, splitLaunch } = props;
  const online = () => s.online().includes(p.node);
  const single = () => !props.inSplit || !!props.zoomed;
  const activeTab = () => s.activeTab();
  const canZoom = () => activeTab()?.tree.kind === 'split';
  const editing = signal(false),
    title = signal('');
  const save = () => {
    s.rename(p, title());
    editing.set(false);
  };
  s.w.onCommand((command) => {
    if (command === 'rename-pane' && s.w.view() === 'Studio' && s.focused() === p) {
      title.set(p.title());
      editing.set(true);
    }
  });
  const hideTileHeader = () =>
    !props.inSplit && !p.closed() && !p.historical() && !editing();
  const showArchivedPlaceholder = () =>
    p.historical() &&
    (p.kind === 'pty' || (!p.turns().length && !p.externalSessionId() && !p.loadingTranscript()));

  return (
    <View
      onTouchStartCapture={() => s.focus(p)}
      onFocusIn={() => s.focus(p)}
      testID={'tile-' + p.id}
      style={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        borderWidth: single() ? 0 : 1,
        borderRadius: single() ? 0 : 10,
        borderCurve: 'continuous',
        borderColor: !single() && s.focused() === p ? colors().focusRing : colors().line,
        gap: 0,
        padding: 0,
        backgroundColor: single() ? colors().canvas : colors().card,
        overflow: 'hidden',
      }}
    >
      <If when={!hideTileHeader()}>
        <If
          when={editing()}
          else={
            <View
              style={{
                ...wrap,
                gap: props.inSplit ? 4 : 6,
                paddingHorizontal: props.inSplit ? 8 : 14,
                paddingVertical: props.inSplit ? 3 : 5,
                minHeight: props.inSplit ? 28 : 34,
                alignItems: 'center',
                borderBottomWidth: 1,
                borderColor: colors().line,
                backgroundColor: single() ? colors().canvas : colors().subtle,
              }}
            >
            <View
              role="button"
              testID="Rename session"
              accessibilityLabel={t('studio.renameSession')}
              onPress={() => {
                s.focus(p);
                title.set(p.title());
                editing.set(true);
              }}
              style={{ ...row, flex: 1, minWidth: 120, gap: 7, cursor: 'pointer' }}
            >
              <SessionIcon
                name={p.name}
                kind={p.kind}
                size={14}
                agentNative={p.ptyKind === 'agent_native'}
              />
              <Text
                style={{
                  fontSize: 12.5,
                  fontWeight: 600,
                  color: colors().ink,
                  numberOfLines: 1,
                  flexShrink: 1,
                  fontSmoothing: 'antialiased',
                }}
              >
                {p.name + ' · ' + s.machine(p.node)}
              </Text>
              <View
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 3,
                  backgroundColor: p.pending.length
                    ? colors().amber
                    : p.closed() || !online()
                      ? colors().muted
                      : colors().jade,
                }}
              />
              <Text
                style={{
                  fontSize: 11.5,
                  lineHeight: 15,
                  numberOfLines: 1,
                  color: p.pending.length
                    ? colors().amber
                    : p.running()
                      ? colors().jade
                      : colors().secondary,
                  fontSmoothing: 'antialiased',
                }}
              >
                {tPaneStatus(p.closed() || (!online() ? 'Offline' : p.status))}
              </Text>
            </View>
            <If when={props.zoomed}>
              <Action
                size="xs"
                variant="subtle"
                active
                id="zoomed-pane-badge"
                icon="minimize"
                text={t('studio.zoomedBadge')}
                on={() => s.toggleZoomPane(p)}
              />
            </If>
            <View style={{ ...row, gap: 2 }}>
              <If when={!p.closed() && online()}>
                <Action
                  size="xs"
                  compact
                  icon="columns"
                  id={'split-right-' + p.id}
                  text={t('studio.splitRight')}
                  disabled={s.launching()}
                  on={() => s.splitWithTerminal('horizontal', p)}
                />
                <Action
                  size="xs"
                  compact
                  icon="rows"
                  id={'split-down-' + p.id}
                  text={t('studio.splitDown')}
                  disabled={s.launching()}
                  on={() => s.splitWithTerminal('vertical', p)}
                />
                <Action
                  size="xs"
                  compact
                  icon="harness"
                  id={'split-harness-' + p.id}
                  text={t('studio.splitHarness')}
                  disabled={s.launching()}
                  on={() => splitLaunch(p, 'vertical')}
                />
              </If>
              <If when={canZoom() && !props.zoomed}>
                <Action
                  size="xs"
                  compact
                  icon="maximize"
                  id={'zoom-pane-' + p.id}
                  text={t('studio.zoomPane')}
                  on={() => s.toggleZoomPane(p)}
                />
              </If>
              <Action
                size="xs"
                id="+ Sub-session"
                text={t('studio.subsession')}
                disabled={!online()}
                on={() => child(p)}
              />
              <If when={p.closed()}>
                <Action
                  size="xs"
                  id={p.kind === 'acp' && p.externalSessionId() ? 'Resume' : 'Reopen'}
                  text={p.kind === 'acp' && p.externalSessionId() ? t('studio.resume') : t('studio.reopen')}
                  disabled={!online()}
                  on={() => s.reopen(p)}
                />
              </If>
              <Action
                size="xs"
                id={p.closed() ? 'Remove' : p.kind === 'pty' ? 'Close PTY' : 'Close ACP'}
                text={
                  p.closed()
                    ? t('common.remove')
                    : p.kind === 'pty'
                      ? t('studio.closePty')
                      : t('studio.closeAcp')
                }
                disabled={p.closing()}
                on={() => s.end(p)}
              />
            </View>
          </View>
        }
      >
        <View
          style={{
            ...row,
            paddingHorizontal: 10,
            paddingVertical: 5,
            minHeight: 34,
            borderBottomWidth: 1,
            borderColor: colors().line,
          }}
        >
          <Input
            testID="session-name"
            autoFocus
            value={title()}
            onChange={(e) => title.set(e.value)}
            onSubmit={save}
            style={{
              flex: 1,
              height: 26,
              fontSize: 13,
              paddingHorizontal: 8,
              color: colors().ink,
              backgroundColor: colors().subtle,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: colors().lineStrong,
            }}
          />
          <Action size="xs" compact id="Save title" text={t('studio.saveTitle')} icon="check" on={save} />
          <Action
            size="xs"
            compact
            id="Cancel rename"
            text={t('studio.cancelRename')}
            icon="close"
            on={() => editing.set(false)}
          />
        </View>
        </If>
      </If>
      <If when={hideTileHeader() && props.zoomed}>
        <View
          style={{
            position: 'absolute',
            top: 8,
            right: 12,
            zIndex: 18,
            backgroundColor: colors().card,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: colors().focusRing,
            boxShadow: colors().shadowSm,
          }}
        >
          <Action
            size="xs"
            variant="subtle"
            active
            id="zoomed-pane-badge"
            icon="minimize"
            text={t('studio.zoomedBadge')}
            on={() => s.toggleZoomPane(p)}
          />
        </View>
      </If>
      <If
        when={showArchivedPlaceholder()}
        else={
          <If
            when={p.kind === 'acp'}
            else={
              <If when={p.grid}>
                <TerminalPane studio={s} pane={p} />
              </If>
            }
          >
            <AcpAgentPane studio={s} pane={p} />
          </If>
        }
      >
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8, padding: 24 }}>
          <SessionIcon name={p.name} kind={p.kind} size={24} />
          <Text style={{ color: colors().ink, fontSize: 16, fontWeight: 600 }}>{p.title()}</Text>
          <Text style={label}>{p.cwd}</Text>
          <Text style={{ fontSize: 12, color: colors().muted }}>{t('studio.archivedHint')}</Text>
        </View>
      </If>
    </View>
  );
}

function SplitTreeView(props: Panels & { node: () => SplitNode; inSplit: () => boolean }) {
  return (
    <Each
      of={[props.node()]}
      key={(n) => (n.kind === 'leaf' ? 'leaf:' + n.paneId : 'split:' + n.id + ':' + n.axis)}
    >
      {(item) => {
        const snap = item();
        if (snap.kind === 'leaf') {
          const pane = () => props.s.paneById(snap.paneId);
          return (
            <If when={pane()}>
              {(p) => (
                <Tile
                  s={props.s}
                  child={props.child}
                  splitLaunch={props.splitLaunch}
                  pane={p()}
                  inSplit={props.inSplit()}
                />
              )}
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
            style={{ flex: 1, minHeight: 0, minWidth: 0 }}
          >
            <ResizablePanel minSize={150} style={{ padding: 3 }}>
              <SplitTreeView
                s={props.s}
                child={props.child}
                splitLaunch={props.splitLaunch}
                node={() => {
                  const cur = props.node();
                  return cur.kind === 'split' ? cur.first : snap.first;
                }}
                inSplit={() => true}
              />
            </ResizablePanel>
            <ResizablePanel minSize={150} style={{ padding: 3 }}>
              <SplitTreeView
                s={props.s}
                child={props.child}
                splitLaunch={props.splitLaunch}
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

function StudioTabBar(props: {
  s: Studio;
  onNewTab: () => void;
  onSubsession: (p: Pane) => void;
  onSplitHarness: (p: Pane) => void;
}) {
  const { s, onNewTab, onSubsession, onSplitHarness } = props;
  const renamingId = signal<string | null>(null);
  const renameDraft = signal('');
  const startRename = (tab: StudioTab, fallback: string) => {
    renamingId.set(tab.id);
    renameDraft.set(tab.customTitle ?? fallback);
  };
  const commitRename = (tabId: string) => {
    s.renameTab(tabId, renameDraft());
    renamingId.set(null);
  };

  return (
    <View
      testID="studio-tab-bar"
      style={{ ...row, flex: 1, minWidth: 0, height: 30, gap: 4 }}
    >
      <Scroll
        horizontal
        style={{ flex: 1, minWidth: 0, height: 30 }}
        contentStyle={{ ...row, gap: 4, alignItems: 'center', height: 30 }}
      >
        <Each of={s.tabs()} key={(tab) => tab.id}>
          {(tab, idx) => {
            const panes = () => s.tabPanes(tab());
            const primary = () => s.paneById(tab().focusedPaneId) ?? panes()[0];
            const isActive = () => s.activeTabId() === tab().id;
            const leafCount = () => splitLeaves(tab().tree).length;
            const hasUnread = () =>
              panes().some((p) => p.unreadOutput() || p.pending.length > 0);
            const tabMenuOpen = signal(false);
            const labelText = () => {
              const p = primary();
              if (!p) return String(idx() + 1);
              return tab().customTitle ? tab().customTitle! : `${idx() + 1} · ${p.title()}`;
            };
            return (
              <If when={primary()}>
                {(p) => (
                  <ContextMenu
                    open={tabMenuOpen()}
                    onOpenChange={(e) => tabMenuOpen.set(e.open)}
                    popupStyle={{
                      ...card,
                      padding: 5,
                      gap: 2,
                      width: 184,
                      borderColor: colors().lineStrong,
                      boxShadow: colors().shadowMd,
                    }}
                    trigger={
                      <View
                        testID={'studio-tab-pill-' + idx()}
                        onAuxClick={(e) => {
                          if (e.button === 'middle') s.closeTab(tab().id);
                        }}
                        hoverStyle={isActive() ? undefined : { backgroundColor: colors().hover }}
                        style={{
                          ...row,
                          flexShrink: 0,
                          height: 26,
                          minWidth: 104,
                          maxWidth: 210,
                          paddingLeft: 9,
                          paddingRight: 4,
                          gap: 5,
                          borderRadius: 6,
                          borderCurve: 'continuous',
                          backgroundColor: isActive() ? colors().activeRow : 'transparent',
                          borderWidth: 0,
                        }}
                      >
                        <If
                          when={renamingId() === tab().id}
                          else={
                            <View
                              testID={'studio-tab-' + tab().id}
                              role="tab"
                              accessibilityLabel={labelText()}
                              onPress={(e) => {
                                if (e.clickCount >= 2) startRename(tab(), p().title());
                                else s.activateTab(tab().id);
                              }}
                              style={{
                                ...row,
                                gap: 5,
                                cursor: 'pointer',
                                flex: 1,
                                minWidth: 0,
                              }}
                            >
                              <SessionIcon
                                name={p().name}
                                kind={p().kind}
                                size={13}
                                agentNative={p().ptyKind === 'agent_native'}
                              />
                              <If when={tab().pinned}>
                                <View
                                  testID={'tab-pinned-' + tab().id}
                                  accessibilityLabel={t('studio.pinnedMark')}
                                >
                                  <Icon name="pin" size={11} color={colors().muted} />
                                </View>
                              </If>
                              <Text
                                style={{
                                  fontSize: 11.5,
                                  fontWeight: isActive() ? 600 : 500,
                                  color: isActive() ? colors().ink : colors().secondary,
                                  numberOfLines: 1,
                                  flexShrink: 1,
                                  fontSmoothing: 'antialiased',
                                }}
                              >
                                {labelText()}
                              </Text>
                              <If when={leafCount() > 1}>
                                <Text
                                  style={{
                                    fontSize: 10,
                                    fontWeight: 600,
                                    color: colors().muted,
                                    fontVariant: ['tabular-nums'],
                                  }}
                                >
                                  {'×' + leafCount()}
                                </Text>
                              </If>
                              <If when={!isActive() && hasUnread()}>
                                <Text
                                  testID={'tab-unread-' + tab().id}
                                  style={{ fontSize: 12, fontWeight: 700, color: colors().amber }}
                                >
                                  •
                                </Text>
                              </If>
                              <If when={p().kind === 'pty' && p().meta().last_exit_code != null}>
                                <View
                                  testID={'tab-exit-' + tab().id}
                                  accessibilityLabel={
                                    p().meta().last_exit_code === 0
                                      ? t('term.exitOk')
                                      : t('term.exitFail', { code: p().meta().last_exit_code ?? '' })
                                  }
                                  style={{
                                    width: 6,
                                    height: 6,
                                    borderRadius: 3,
                                    backgroundColor:
                                      p().meta().last_exit_code === 0
                                        ? colors().jade
                                        : colors().danger,
                                  }}
                                />
                              </If>
                            </View>
                          }
                        >
                          <Input
                            testID="studio-tab-rename-input"
                            autoFocus
                            value={renameDraft()}
                            onChange={(e) => renameDraft.set(e.value)}
                            onSubmit={() => commitRename(tab().id)}
                            onBlur={() => commitRename(tab().id)}
                            style={{
                              width: 110,
                              height: 22,
                              fontSize: 11.5,
                              paddingHorizontal: 5,
                              color: colors().ink,
                              backgroundColor: colors().canvas,
                              borderRadius: 5,
                              borderWidth: 1,
                              borderColor: colors().accent,
                            }}
                          />
                        </If>
                        <If when={tab().pinned || isActive()}>
                          <Action
                            size="xs"
                            compact
                            icon="pin"
                            id={'pin-tab-' + tab().id}
                            text={tab().pinned ? t('studio.unpinTab') : t('studio.pinTab')}
                            active={tab().pinned}
                            on={() => s.togglePinTab(tab().id)}
                          />
                        </If>
                        <If when={!tab().pinned}>
                          <Action
                            size="xs"
                            compact
                            icon="close"
                            id={'close-tab-' + tab().id}
                            text={t('studio.closeTab')}
                            on={() => s.closeTab(tab().id)}
                          />
                        </If>
                      </View>
                    }
                  >
                    <Action
                      size="xs"
                      icon="columns"
                      text={t('studio.splitRight')}
                      on={() => {
                        tabMenuOpen.set(false);
                        s.splitWithTerminal('horizontal', p());
                      }}
                    />
                    <Action
                      size="xs"
                      icon="rows"
                      text={t('studio.splitDown')}
                      on={() => {
                        tabMenuOpen.set(false);
                        s.splitWithTerminal('vertical', p());
                      }}
                    />
                    <Action
                      size="xs"
                      icon="harness"
                      text={t('studio.splitHarness')}
                      on={() => {
                        tabMenuOpen.set(false);
                        onSplitHarness(p());
                      }}
                    />
                    <Action
                      size="xs"
                      icon="plus"
                      text={t('studio.subsession')}
                      on={() => {
                        tabMenuOpen.set(false);
                        onSubsession(p());
                      }}
                    />
                    <View style={{ height: 1, backgroundColor: colors().line, marginVertical: 2 }} />
                    <Action
                      size="xs"
                      text={t('studio.renameTab')}
                      on={() => {
                        tabMenuOpen.set(false);
                        startRename(tab(), p().title());
                      }}
                    />
                    <Action
                      size="xs"
                      icon="pin"
                      text={tab().pinned ? t('studio.unpinTab') : t('studio.pinTab')}
                      on={() => {
                        tabMenuOpen.set(false);
                        s.togglePinTab(tab().id);
                      }}
                    />
                    <If when={p().kind === 'pty'}>
                      <Action
                        size="xs"
                        icon="terminal"
                        text={t('studio.duplicateTab')}
                        on={() => {
                          tabMenuOpen.set(false);
                          s.duplicate(p());
                        }}
                      />
                    </If>
                    <Action
                      size="xs"
                      danger
                      icon="close"
                      text={t('studio.closeTab')}
                      on={() => {
                        tabMenuOpen.set(false);
                        s.closeTab(tab().id);
                      }}
                    />
                  </ContextMenu>
                )}
              </If>
            );
          }}
        </Each>
      </Scroll>
      <Action
        size="xs"
        compact
        icon="plus"
        id="new-studio-tab"
        text={t('studio.newTab')}
        disabled={s.launching()}
        on={onNewTab}
      />
    </View>
  );
}

export function StudioView(props: {
  w: Workspace;
  embedded?: boolean;
  compact?: boolean;
  sidebarExpanded?: boolean;
  onToggleSidebar?: () => void;
  onOpenDrawer?: () => void;
  onOpenLauncher?: (target: Target) => void;
  onAddSsh?: () => void;
}) {
  const s = props.w.studio,
    launcher = signal<Target | null>(null),
    sshModal = signal<{ node: string; existing?: SshHostProfile } | null>(null),
    pinSshModal = signal<{ node: string; host: SshHostProfile } | null>(null),
    templateModal = signal(false),
    localCompact = signal(false),
    drawer = signal(false);
  const compact = () => (props.embedded ? !!props.compact : localCompact());
  const openTarget = (target: Target) => {
    if (props.onOpenLauncher) props.onOpenLauncher(target);
    else launcher.set(target);
  };
  const open = (kind: LaunchKind) => openTarget({ kind });
  const child = (parent: Pane) => openTarget({ kind: parent.kind, parent });
  const splitLaunch = (pane: Pane, axis: SplitAxis) =>
    openTarget({ kind: 'acp', splitFrom: { pane, axis } });
  const newStudioTab = () => {
    const f = s.focused();
    if (f) {
      const cwd = s.inheritedCwd(f);
      void s
        .launch('pty', f.node, cwd, '', undefined, undefined, undefined, f.sshHostId ?? null)
        .catch(s.fail);
    } else {
      open('pty');
    }
  };
  const defaultSshNode = () =>
    s.selectedNode() || props.w.nodes[0]?.node_id || 'local';
  const showRight = () => props.w.studioInspector() && !!s.focused();
  const portsOpen = signal(false);
  const showPorts = computed(() =>
    props.w.uiActive() && props.w.local.nodes().some((n) => n.online) &&
    s.panes().some((p) => p.kind === 'pty' && !p.closed()),
  );
  effect(() => {
    if (!showPorts()) return;
    let stale = false;
    queueMicrotask(() => {
      if (!stale) void props.w.refreshActivePorts();
    });
    const timer = setInterval(() => {
      if (!stale) void props.w.refreshActivePorts();
    }, 12000);
    return () => {
      stale = true;
      clearInterval(timer);
    };
  });

  props.w.onCommand((command) => {
    if (props.w.view() !== 'Studio') return;
    if (command === 'new-acp') open('acp');
    else if (command === 'new-pty') open('pty');
    else if (command === 'new-pin') open('pin');
    else if (command === 'new-ssh') {
      if (props.onAddSsh) props.onAddSsh();
      else sshModal.set({ node: defaultSshNode() });
    } else if (command === 'split-harness') {
      const f = s.focused();
      if (f) splitLaunch(f, 'vertical');
    } else if (command === 'subsession') {
      const f = s.focused();
      if (f) child(f);
    } else if (command === 'save-template') templateModal.set(true);
  });

  const sidebarOpen = () =>
    props.embedded ? !!props.sidebarExpanded : !compact() && props.w.sidebarVisible();
  const toggleSidebar = () =>
    props.onToggleSidebar
      ? props.onToggleSidebar()
      : compact()
        ? drawer.set(!drawer())
        : props.w.sidebarVisible.set(!props.w.sidebarVisible());
  const openDrawer = () => (props.onOpenDrawer ? props.onOpenDrawer() : drawer.set(true));

  const renderCanvas = () => (
    <InsetCanvas>
      <StageHeaderBar
        w={props.w}
        sidebarExpanded={sidebarOpen()}
        onToggleSidebar={toggleSidebar}
        left={
          compact() ? (
            <Action
              size="xs"
              variant="ghost"
              id="Sessions"
              text={t('studio.sessions')}
              on={openDrawer}
            />
          ) : s.tabs().length > 0 ? (
            <StudioTabBar
              s={s}
              onNewTab={newStudioTab}
              onSubsession={child}
              onSplitHarness={(pane) => splitLaunch(pane, 'vertical')}
            />
          ) : undefined
        }
        right={
                <View style={{ ...row, gap: 3 }}>
                  <Action
                    size="xs"
                    variant="ghost"
                    compact
                    icon="harness"
                    id="+ ACP Agent"
                    text={t('sidebar.addAcp')}
                    on={() => open('acp')}
                  />
                  <Action
                    size="xs"
                    variant="ghost"
                    compact
                    icon="terminal"
                    id="+ Terminal"
                    text={t('sidebar.addPty')}
                    on={() => open('pty')}
                  />
                  <If when={s.focused()}>
                    <Action
                      size="xs"
                      variant="ghost"
                      compact
                      icon="columns"
                      id="studio-header-split"
                      text={t('studio.splitRight')}
                      disabled={s.launching()}
                      on={() => s.splitWithTerminal('horizontal')}
                    />
                  </If>
                  <Action
                    size="xs"
                    icon="kanban"
                    compact
                    id="studio-missions-toggle"
                    active={props.w.studioMissionMode()}
                    text={t('mission.toggleBtn')}
                    on={() => props.w.studioMissionMode.set(!props.w.studioMissionMode())}
                  />
                  <If when={props.w.activePorts().length > 0}>
                    <If
                      when={props.w.activePorts().length === 1}
                      else={
                        <Popover
                          open={portsOpen()}
                          onOpenChange={(e) => portsOpen.set(e.open)}
                          placement="bottom"
                          popupStyle={{
                            ...card,
                            width: 280,
                            padding: 10,
                            gap: 6,
                            borderColor: colors().lineStrong,
                            boxShadow: colors().shadowMd,
                          }}
                          trigger={
                            <View
                              role="button"
                              testID="active-port-pill"
                              hoverStyle={{ backgroundColor: colors().hover }}
                              style={{
                                ...row,
                                height: 26,
                                paddingHorizontal: 7,
                                gap: 4,
                                borderRadius: 6,
                                cursor: 'pointer',
                              }}
                            >
                              <StatusDot tone="online" size={5} />
                              <Text
                                style={{
                                  fontSize: 11.5,
                                  fontVariant: ['tabular-nums'],
                                  color: colors().secondary,
                                }}
                              >
                                {':' + (props.w.activePorts()[0]?.port ?? '')}
                              </Text>
                            </View>
                          }
                        >
                          <View style={{ gap: 6 }}>
                            <Text style={label}>{t('ports.activeTitle')}</Text>
                            <Each of={props.w.activePorts()} key={(pt) => String(pt.port)}>
                              {(pt) => (
                                <View style={{ ...row, gap: 6 }}>
                                  <Text
                                    style={{
                                      flex: 1,
                                      fontFamily: 'monospace',
                                      fontSize: 11.5,
                                      color: colors().ink,
                                      numberOfLines: 1,
                                    }}
                                  >
                                    {`${pt().url} (${pt().process_name ?? pt().process ?? 'dev'})`}
                                  </Text>
                                  <Action
                                    size="xs"
                                    primary
                                    id={'port-live-preview-' + pt().port}
                                    text={t('preview.openLive')}
                                    on={() => {
                                      props.w.openLivePreview(pt().url);
                                      portsOpen.set(false);
                                    }}
                                  />
                                  <Action
                                    size="xs"
                                    variant="subtle"
                                    text={t('ports.copyUrl')}
                                    on={() => {
                                      void Clipboard.writeText(pt().url);
                                      portsOpen.set(false);
                                    }}
                                  />
                                </View>
                              )}
                            </Each>
                          </View>
                        </Popover>
                      }
                    >
                      <View
                        role="button"
                        testID="active-port-pill"
                        onPress={() => {
                          const pt = props.w.activePorts()[0];
                          if (pt) props.w.openLivePreview(pt.url);
                        }}
                        hoverStyle={{ backgroundColor: colors().hover }}
                        style={{
                          ...row,
                          height: 26,
                          paddingHorizontal: 7,
                          gap: 4,
                          borderRadius: 6,
                          cursor: 'pointer',
                        }}
                      >
                        <StatusDot tone="online" size={5} />
                        <Text
                          style={{
                            fontSize: 11.5,
                            fontVariant: ['tabular-nums'],
                            color: colors().secondary,
                          }}
                        >
                          {':' + (props.w.activePorts()[0]?.port ?? '')}
                        </Text>
                      </View>
                    </If>
                  </If>
                  <View style={{ flexShrink: 0 }}>
                    <Action
                      size="xs"
                      compact
                      text={t('studio.inspector')}
                      id="toggle-inspector"
                      icon="panelRight"
                      active={props.w.studioInspector()}
                      disabled={!s.focused()}
                      on={() => props.w.toggleInspector()}
                    />
                  </View>
                </View>
              }
            />
            {/* Inner stage + frameless slide-out inspector */}
            <ResizablePanelGroup
              style={{ flex: 1, minHeight: 0 }}
              handleAccessibilityLabel="Resize inspector"
              handleStyle={{ backgroundColor: colors().line, width: 1 }}
            >
              <ResizablePanel minSize={280}>
                <If
                  when={compact() && drawer()}
                  else={
                    <View
                      style={{
                        flex: 1,
                        minHeight: 0,
                        minWidth: 0,
                        backgroundColor: colors().canvas,
                        overflow: 'hidden',
                      }}
                    >
                      <If
                        when={!props.w.studioMissionMode()}
                        else={<MissionBoard w={props.w} />}
                      >
                        <If
                          when={s.visible().length}
                          else={
                            <View
                              style={{
                                flex: 1,
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: 12,
                                padding: 24,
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
                                <Icon name="studio" size={20} color={colors().secondary} />
                              </View>
                              <Text
                                style={{
                                  fontSize: 18,
                                  fontWeight: 600,
                                  color: colors().ink,
                                  fontSmoothing: 'antialiased',
                                }}
                              >
                                {s.launching() ? t('studio.startingSession') : t('studio.openWorkspace')}
                              </Text>
                              <Text style={{ fontSize: 13, color: colors().secondary }}>
                                {t('studio.emptyHint')}
                              </Text>
                            </View>
                          }
                        >
                          <View
                            style={{
                              flex: 1,
                              minHeight: 0,
                              padding:
                                s.activeTab()?.tree.kind === 'split' && !s.activeTab()?.zoomedPaneId
                                  ? 3
                                  : 0,
                            }}
                          >
                            <If when={s.activeTab()}>
                              {(active) => (
                                <If
                                  when={active().zoomedPaneId ? s.paneById(active().zoomedPaneId!) : null}
                                  else={
                                    <SplitTreeView
                                      s={s}
                                      child={child}
                                      splitLaunch={splitLaunch}
                                      node={() => active().tree}
                                      inSplit={() => active().tree.kind === 'split'}
                                    />
                                  }
                                >
                                  {(zoomed) => (
                                    <Tile
                                      s={s}
                                      child={child}
                                      splitLaunch={splitLaunch}
                                      pane={zoomed()}
                                      inSplit={false}
                                      zoomed
                                    />
                                  )}
                                </If>
                              )}
                            </If>
                          </View>
                        </If>
                      </If>
                    </View>
                  }
                >
                  <SessionSidebar
                    s={s}
                    open={open}
                    child={child}
                    compact
                    hide={() => drawer.set(false)}
                    onAddSsh={() => sshModal.set({ node: defaultSshNode() })}
                    onEditSsh={(node, host) => sshModal.set({ node, existing: host })}
                    onPinSsh={(node, host) => pinSshModal.set({ node, host })}
                  />
                </If>
              </ResizablePanel>
              <ResizablePanel
                fixed
                size={compact() ? 270 : 340}
                minSize={240}
                maxSize={540}
                visible={showRight()}
              >
                <Each of={showRight() ? [s.focused()!] : []} key={(p) => p.id}>
                  {(p) => (
                    <WorkspaceInspector
                      studio={s}
                      pane={p()}
                      close={() => {
                        props.w.studioInspectorTouched.set(true);
                        props.w.studioInspector.set(false);
                      }}
                    />
                  )}
                </Each>
              </ResizablePanel>
            </ResizablePanelGroup>
          </InsetCanvas>
  );

  return (
    <View
      style={{ flex: 1, minHeight: 0, backgroundColor: colors().canvas }}
      onLayout={
        props.embedded
          ? undefined
          : (e) => {
              localCompact.set(e.bounds.size.width < 760);
            }
      }
    >
      <If
        when={props.embedded}
        else={
          <ResizablePanelGroup
            style={{ flex: 1, minHeight: 0 }}
            handleAccessibilityLabel="Resize workspaces"
            handleStyle={{ backgroundColor: 'transparent', width: 1 }}
          >
            <ResizablePanel
              fixed
              size={244}
              minSize={204}
              maxSize={380}
              visible={sidebarOpen()}
            >
              <If when={sidebarOpen()}>
                <SessionSidebar
                  s={s}
                  open={open}
                  child={child}
                  compact={false}
                  hide={() => drawer.set(false)}
                  onToggleSidebar={toggleSidebar}
                  onAddSsh={() => sshModal.set({ node: defaultSshNode() })}
                  onEditSsh={(node, host) => sshModal.set({ node, existing: host })}
                  onPinSsh={(node, host) => pinSshModal.set({ node, host })}
                />
              </If>
            </ResizablePanel>
            <ResizablePanel minSize={310}>{renderCanvas()}</ResizablePanel>
          </ResizablePanelGroup>
        }
      >
        {renderCanvas()}
      </If>
      <If when={launcher()}>
        {(v) => (
          <LaunchColumns
            s={s}
            target={v()}
            close={() => {
              launcher.set(null);
              drawer.set(false);
            }}
          />
        )}
      </If>
      <If when={sshModal()}>
        {(m) => (
          <SshHostSheet
            s={s}
            node={m().node}
            existing={m().existing}
            close={() => sshModal.set(null)}
          />
        )}
      </If>
      <If when={pinSshModal()}>
        {(m) => (
          <PinSshDirSheet
            s={s}
            node={m().node}
            host={m().host}
            close={() => pinSshModal.set(null)}
          />
        )}
      </If>
      <If when={templateModal()}>
        <SaveWorkspaceTemplateSheet s={s} close={() => templateModal.set(false)} />
      </If>
    </View>
  );
}

export function SshHostSheet(props: {
  s: Studio;
  node: string;
  existing?: SshHostProfile;
  close: () => void;
}) {
  const { s, node, existing, close } = props;
  const hostLabel = signal(existing?.label ?? ''),
    hostAddr = signal(existing?.host ?? ''),
    user = signal(existing?.user ?? ''),
    port = signal(existing?.port ? String(existing.port) : ''),
    identity = signal(existing?.identity_file ?? ''),
    jump = signal(existing?.jump_host ?? ''),
    localFwd = signal((existing?.local_forwards ?? []).join(', ')),
    remoteFwd = signal((existing?.remote_forwards ?? []).join(', ')),
    defaultDir = signal(existing?.default_dir ?? '~/work'),
    err = signal('');
  const parseList = (raw: string) =>
    raw
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
  const save = async () => {
    try {
      err.set('');
      const h = hostAddr().trim();
      const l = hostLabel().trim() || h;
      if (!h) throw Error('Host is required');
      const id =
        existing?.id && !existing.id.startsWith('sshcfg:')
          ? existing.id
          : h.toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
      const portNum = port().trim() ? Number(port().trim()) : null;
      await s.upsertSshHost(node, {
        id,
        label: l,
        host: h,
        user: user().trim() || null,
        port: portNum && Number.isInteger(portNum) && portNum > 0 ? portNum : null,
        identity_file: identity().trim() || null,
        jump_host: jump().trim() || null,
        local_forwards: parseList(localFwd()),
        remote_forwards: parseList(remoteFwd()),
        default_dir: defaultDir().trim() || null,
      });
      close();
    } catch (e) {
      err.set(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <Sheet
      title={existing ? t('ssh.editHost') : t('ssh.addHost')}
      close={close}
      notice={err()}
    >
      <Field id="ssh-host-label" title={t('ssh.label')} value={hostLabel} placeholder="GPU Box" />
      <Field
        id="ssh-host-addr"
        title={t('ssh.host')}
        value={hostAddr}
        placeholder="gpu.example.com"
      />
      <View style={row}>
        <View style={{ flex: 1 }}>
          <Field id="ssh-host-user" title={t('ssh.user')} value={user} placeholder="ubuntu" />
        </View>
        <View style={{ width: 96 }}>
          <Field id="ssh-host-port" title={t('ssh.port')} value={port} placeholder="22" />
        </View>
      </View>
      <Field
        id="ssh-host-identity"
        title={t('ssh.identityFile')}
        value={identity}
        placeholder="~/.ssh/id_ed25519"
      />
      <Field
        id="ssh-host-jump"
        title={t('ssh.jumpHost')}
        value={jump}
        placeholder="bastion.example.com"
      />
      <Field
        id="ssh-host-local-fwd"
        title={t('ssh.localForwards')}
        value={localFwd}
        placeholder="8080:127.0.0.1:80"
      />
      <Field
        id="ssh-host-remote-fwd"
        title={t('ssh.remoteForwards')}
        value={remoteFwd}
        placeholder="9000:127.0.0.1:3000"
      />
      <Field id="ssh-host-dir" title={t('ssh.defaultDir')} value={defaultDir} placeholder="~/work" />
      <View style={row}>
        <If when={existing && !existing.id.startsWith('sshcfg:')}>
          <Action
            danger
            id="remove-ssh-host"
            text={t('ssh.removeHost')}
            on={() =>
              void s
                .removeSshHost(node, existing!.id)
                .then(close)
                .catch((e) => err.set(String(e)))
            }
          />
        </If>
        <View style={{ flex: 1 }} />
        <Action primary id="save-ssh-host" text={t('ssh.saveHost')} on={() => void save()} />
      </View>
    </Sheet>
  );
}

export function PinSshDirSheet(props: {
  s: Studio;
  node: string;
  host: SshHostProfile;
  close: () => void;
}) {
  const { s, node, host, close } = props;
  const path = signal(host.default_dir || '~/work'),
    err = signal('');
  const pin = async () => {
    try {
      err.set('');
      const target = path().trim() || '.';
      const reply = await s.request(node, {
        op: 'sftp.list_dir',
        ssh_host_id: host.id,
        path: target,
      });
      const resolved = reply.op === 'sftp.entries' && reply.path ? reply.path : target;
      s.pin({ node, path: resolved, sshHostId: host.id });
      close();
    } catch (e) {
      err.set(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <Sheet title={t('ssh.pinDirTitle', { name: host.label })} close={close} notice={err()}>
      <Field id="pin-ssh-path" title={t('ssh.remotePath')} value={path} submit={() => void pin()} />
      <Action primary id="confirm-pin-ssh-dir" text={t('ssh.pinConfirm')} on={() => void pin()} />
    </Sheet>
  );
}

function SaveWorkspaceTemplateSheet(props: { s: Studio; close: () => void }) {
  const { s, close } = props;
  const name = signal('');
  const err = signal('');
  const paneCount = () =>
    s.tabs().reduce((sum, tab) => sum + splitLeaves(tab.tree).length, 0);
  const save = async () => {
    try {
      err.set('');
      await s.saveWorkspaceTemplate(name());
      close();
    } catch (e) {
      err.set(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <Sheet title={t('template.saveTitle')} close={close} notice={err()}>
      <View testID="save-workspace-template-sheet" style={{ gap: 10 }}>
        <Text style={{ fontSize: 12, color: colors().secondary }}>
          {t('template.summary', { tabs: s.tabs().length, panes: paneCount() })}
        </Text>
        <Field
          id="workspace-template-name"
          title={t('template.nameLabel')}
          placeholder={t('template.namePlaceholder')}
          value={name}
          submit={() => void save()}
        />
        <View style={{ ...row, justifyContent: 'flex-end', gap: 8 }}>
          <Action size="sm" text={t('common.cancel')} on={close} />
          <Action
            size="sm"
            primary
            id="confirm-save-workspace-template"
            text={t('template.confirmSave')}
            disabled={!name().trim()}
            on={() => void save()}
          />
        </View>
      </View>
    </Sheet>
  );
}
