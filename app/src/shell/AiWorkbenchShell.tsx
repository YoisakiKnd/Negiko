import { signal, Storage, View } from 'nsh';
import { ResizablePanel, ResizablePanelGroup } from 'nsh/base';
import { colors } from '../theme';
import type { Resident } from '../resident';
import type { Pane } from '../studio';
import type { SshHostProfile } from '../types';
import type { Workspace } from '../workspace';
import { UnifiedOrcaSidebar } from './UnifiedOrcaSidebar';
import { BotView } from '../views/BotView';
import { StudioView, SshHostSheet, PinSshDirSheet } from '../views/StudioView';
import { BotEditor } from '../components/BotEditor';
import { CreateRoomSheet } from '../components/BotRoomView';
import { LaunchColumns, type LaunchKind, type LaunchTarget } from '../components/LaunchColumns';
import { EASE_FLUID, MOTION_FAST } from '../design/motion';

const SIDEBAR_WIDTH_KEY = 'negiko.orca.sidebar.width';

/**
 * Persistent desktop AI workbench container:
 * keeps the Orca dual-zone left sidebar mounted across Bot <-> Studio transitions
 * so scroll position, expanded bot topics, and project trees never flicker or reset.
 */
export function AiWorkbenchShell(props: { w: Workspace }) {
  const { w } = props;
  const s = w.studio;

  const compact = signal(false);
  const drawer = signal(false);
  const sidebarWidth = signal(256);
  let widthSaveTimer: ReturnType<typeof setTimeout> | undefined;

  queueMicrotask(() => {
    void Storage.getItem(SIDEBAR_WIDTH_KEY)
      .then((raw) => {
        const n = raw ? Number(raw) : NaN;
        if (Number.isFinite(n) && n >= 210 && n <= 420) sidebarWidth.set(Math.round(n));
      })
      .catch(() => {});
  });

  const saveSidebarWidth = (nextSize: number) => {
    const clamped = Math.max(210, Math.min(420, Math.round(nextSize)));
    sidebarWidth.set(clamped);
    if (widthSaveTimer) clearTimeout(widthSaveTimer);
    widthSaveTimer = setTimeout(() => {
      void Storage.setItem(SIDEBAR_WIDTH_KEY, String(clamped));
    }, 180);
  };
  const botEditorTarget = signal<'new' | Resident | null>(null);
  const creatingRoom = signal(false);
  const launcher = signal<LaunchTarget | null>(null);
  const sshModal = signal<{ node: string; existing?: SshHostProfile } | null>(null);
  const pinSshModal = signal<{ node: string; host: SshHostProfile } | null>(null);

  const defaultSshNode = () => s.selectedNode() || w.nodes[0]?.node_id || 'local';

  const openCreateBot = () => {
    if (w.mode() === 'Cloud' && !w.account()) {
      w.openSettings();
      return;
    }
    drawer.set(false);
    botEditorTarget.set('new');
  };

  const openEditBot = (bot: Resident) => {
    if (bot.running()) return;
    drawer.set(false);
    botEditorTarget.set(bot);
  };

  const openCreateRoom = () => {
    drawer.set(false);
    creatingRoom.set(true);
  };

  const openStudioLauncher = (kind: LaunchKind) => {
    drawer.set(false);
    w.setAppMode('ai');
    w.setAiView('Studio');
    launcher.set({ kind });
  };

  const openChildSession = (parent: Pane) => {
    drawer.set(false);
    w.setAppMode('ai');
    w.setAiView('Studio');
    launcher.set({ kind: parent.kind, parent });
  };

  const sidebarExpanded = () => !compact() && w.sidebarVisible();
  const toggleSidebar = () =>
    compact() ? drawer.set(!drawer()) : w.sidebarVisible.set(!w.sidebarVisible());

  return (
    <View
      style={{ flex: 1, minHeight: 0, minWidth: 0, backgroundColor: colors().canvas, position: 'relative' }}
      onLayout={(e) => compact.set(e.bounds.size.width < 760)}
    >
      <ResizablePanelGroup
        style={{ flex: 1, minHeight: 0 }}
        handleAccessibilityLabel="Resize workspaces"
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
                  backgroundColor: active ? colors().agentGlow : 'transparent',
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
      >
        <ResizablePanel
          fixed
          size={sidebarWidth()}
          minSize={210}
          maxSize={420}
          visible={sidebarExpanded()}
          onResize={(e) => saveSidebarWidth(e.size)}
        >
          <If when={sidebarExpanded()}>
            <UnifiedOrcaSidebar
              w={w}
              onToggleSidebar={toggleSidebar}
              onHideDrawer={() => drawer.set(false)}
              onCreateBot={openCreateBot}
              onEditBot={openEditBot}
              onCreateRoom={openCreateRoom}
              onOpenStudioLauncher={openStudioLauncher}
              onChildSession={openChildSession}
              onAddSsh={() => {
                drawer.set(false);
                sshModal.set({ node: defaultSshNode() });
              }}
              onEditSsh={(node, host) => {
                drawer.set(false);
                sshModal.set({ node, existing: host });
              }}
              onPinSsh={(node, host) => {
                drawer.set(false);
                pinSshModal.set({ node, host });
              }}
            />
          </If>
        </ResizablePanel>

        <ResizablePanel minSize={300}>
          <If
            when={w.view() === 'Bot'}
            else={
              <StudioView
                w={w}
                embedded
                compact={compact()}
                sidebarExpanded={sidebarExpanded()}
                onToggleSidebar={toggleSidebar}
                onOpenDrawer={() => drawer.set(true)}
                onOpenLauncher={(target) => {
                  drawer.set(false);
                  launcher.set(target);
                }}
                onAddSsh={() => {
                  drawer.set(false);
                  sshModal.set({ node: defaultSshNode() });
                }}
              />
            }
          >
            <BotView
              w={w}
              embedded
              compact={compact()}
              drawerOpen={drawer()}
              sidebarExpanded={sidebarExpanded()}
              onToggleSidebar={toggleSidebar}
              onShowRoster={() => drawer.set(true)}
              onCreateBot={openCreateBot}
            />
          </If>
        </ResizablePanel>
      </ResizablePanelGroup>

      {/* Compact (<760px) slide-over drawer below the 38px stage header */}
      <If when={compact() && drawer()}>
        <View
          style={{
            position: 'absolute',
            top: 38,
            left: 0,
            right: 0,
            bottom: 0,
            zIndex: 18,
            backgroundColor: colors().sidebar,
          }}
        >
          <UnifiedOrcaSidebar
            w={w}
            compact
            onToggleSidebar={toggleSidebar}
            onHideDrawer={() => drawer.set(false)}
            onCreateBot={openCreateBot}
            onEditBot={openEditBot}
            onCreateRoom={openCreateRoom}
            onOpenStudioLauncher={openStudioLauncher}
            onChildSession={openChildSession}
            onAddSsh={() => {
              drawer.set(false);
              sshModal.set({ node: defaultSshNode() });
            }}
            onEditSsh={(node, host) => {
              drawer.set(false);
              sshModal.set({ node, existing: host });
            }}
            onPinSsh={(node, host) => {
              drawer.set(false);
              pinSshModal.set({ node, host });
            }}
          />
        </View>
      </If>

      {/* Shared sidebar-triggered modals */}
      <If when={botEditorTarget()}>
        {(target) => {
          const t0 = target();
          return (
            <BotEditor
              w={w}
              bot={typeof t0 === 'string' ? undefined : t0}
              close={() => botEditorTarget.set(null)}
            />
          );
        }}
      </If>
      <If when={creatingRoom()}>
        <CreateRoomSheet w={w} close={() => creatingRoom.set(false)} />
      </If>
      <If when={launcher()}>
        {(t0) => <LaunchColumns s={s} target={t0()} close={() => launcher.set(null)} />}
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
    </View>
  );
}
