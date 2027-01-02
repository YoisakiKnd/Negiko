import { effect, signal, Storage, Text, View } from 'nsh';
import { colors } from '../theme';
import { t } from '../i18n';
import { leaf } from '../sessions';
import type { Workspace } from '../workspace';
import { Icon } from './icons';
import { Action, row, typeScale } from './kit';
import { TerminalPane } from './TerminalPane';
import { EASE_FLUID, MOTION_FAST } from '../design/motion';

const TERMINAL_DRAWER_HEIGHT_KEY = 'negiko.drawer.terminal.height';
const MIN_DRAWER_HEIGHT = 150;
const MAX_DRAWER_HEIGHT = 560;
const DEFAULT_DRAWER_HEIGHT = 276;

function clampDrawerHeight(h: number): number {
  return Math.max(MIN_DRAWER_HEIGHT, Math.min(MAX_DRAWER_HEIGHT, Math.round(h)));
}

export function TerminalDrawer(props: {
  w: Workspace;
  nodeId: string;
  cwd: string;
  sshHostId?: string | null;
  onClose: () => void;
}) {
  const { w, onClose } = props;
  const sessionId = signal<string | null>(w.terminalDrawerSessionId());
  const loading = signal(false);
  const drawerHeight = signal(DEFAULT_DRAWER_HEIGHT);
  const dragging = signal(false);
  const handleHovered = signal(false);

  let dragStartY = 0;
  let dragStartHeight = DEFAULT_DRAWER_HEIGHT;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;

  queueMicrotask(() => {
    void Storage.getItem(TERMINAL_DRAWER_HEIGHT_KEY)
      .then((raw) => {
        const n = raw ? Number(raw) : NaN;
        if (Number.isFinite(n)) drawerHeight.set(clampDrawerHeight(n));
      })
      .catch(() => {});
  });

  const persistHeight = (h: number) => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      void Storage.setItem(TERMINAL_DRAWER_HEIGHT_KEY, String(clampDrawerHeight(h)));
    }, 150);
  };

  effect(() => {
    const node = props.nodeId;
    const cwd = props.cwd;
    const ssh = props.sshHostId ?? null;
    if (!node || !cwd) return;
    let stale = false;
    // Session creation reads/writes the pool. Only the route above is a dependency.
    queueMicrotask(async () => {
      if (stale) return;
      loading.set(true);
      try {
        const pane = await w.terminalPool.ensureSessionForWorkspace(node, cwd, ssh);
        if (!stale && pane) {
          sessionId.set(pane.sessionId);
          w.terminalDrawerSessionId.set(pane.sessionId);
        }
      } catch (err) {
        if (!stale) w.studio.fail(err);
      } finally {
        if (!stale) loading.set(false);
      }
    });
    return () => {
      stale = true;
    };
  });

  const activePane = () => {
    const sid = sessionId() ?? w.terminalDrawerSessionId();
    if (sid) {
      const p = w.terminalPool.paneBySessionId(sid);
      if (p && !p.closed()) return p;
    }
    return w.terminalPool.focusedPane();
  };

  const handleActive = () => dragging() || handleHovered();

  return (
    <View
      testID="workspace-terminal-drawer"
      style={{
        height: drawerHeight(),
        minHeight: MIN_DRAWER_HEIGHT,
        maxHeight: MAX_DRAWER_HEIGHT,
        backgroundColor: colors().terminalBg,
        position: 'relative',
      }}
    >
      {/* Top-edge vertical drag handle */}
      <View
        testID="terminal-drawer-resize-handle"
        onMouseEnter={() => handleHovered.set(true)}
        onMouseLeave={() => handleHovered.set(false)}
        onStartShouldSetResponder={() => true}
        onResponderGrant={(e) => {
          dragStartY = e.pageY;
          dragStartHeight = drawerHeight();
          dragging.set(true);
        }}
        onResponderMove={(e) => {
          if (!dragging()) return;
          const next = clampDrawerHeight(dragStartHeight + (dragStartY - e.pageY));
          drawerHeight.set(next);
        }}
        onResponderRelease={() => {
          if (!dragging()) return;
          dragging.set(false);
          persistHeight(drawerHeight());
        }}
        onResponderTerminate={() => {
          if (!dragging()) return;
          dragging.set(false);
          persistHeight(drawerHeight());
        }}
        style={{
          height: 6,
          width: '100%',
          cursor: 'row-resize',
          alignItems: 'center',
          justifyContent: 'center',
          position: 'relative',
          flexShrink: 0,
        }}
      >
        <View
          style={{
            width: '100%',
            height: handleActive() ? 2 : 1,
            backgroundColor: handleActive() ? colors().agentGlow : colors().lineStrong,
            transitionProperty: 'colors',
            transitionDuration: MOTION_FAST,
            transitionTimingFunction: EASE_FLUID,
          }}
        />
        <If when={handleActive()}>
          <View
            style={{
              position: 'absolute',
              width: 28,
              height: 3,
              borderRadius: 2,
              backgroundColor: colors().agentGlow,
            }}
          />
        </If>
      </View>

      {/* Drawer Header */}
      <View
        style={{
          ...row,
          height: 30,
          paddingHorizontal: 12,
          borderBottomWidth: 1,
          borderColor: colors().line,
          backgroundColor: colors().terminalBg,
          gap: 8,
        }}
      >
        <Icon name="drawerBottom" size={13} color={colors().secondary} />
        <Text
          style={{
            fontSize: typeScale.sm,
            fontWeight: 600,
            color: colors().ink,
          }}
        >
          {t('drawer.title')}
        </Text>
        <Text
          style={{
            fontFamily: 'monospace',
            fontSize: typeScale.xs,
            color: colors().muted,
            flex: 1,
            numberOfLines: 1,
          }}
        >
          {props.sshHostId
            ? `ssh · ${w.studio.sshHostLabel(props.nodeId, props.sshHostId)} · ${props.cwd}`
            : `${leaf(props.cwd)} · ${props.cwd}`}
        </Text>
        <If when={activePane()}>
          {(p) => (
            <Action
              size="xs"
              variant="ghost"
              icon="externalLink"
              id="drawer-open-terminal-mode"
              text={t('drawer.openFullTerminal')}
              on={() => {
                w.terminalPool.focusPane(p());
                w.setAppMode('terminal');
              }}
            />
          )}
        </If>
        <Action
          size="xs"
          compact
          icon="close"
          id="close-terminal-drawer"
          text={t('common.close')}
          on={onClose}
        />
      </View>

      {/* Shared Terminal Session */}
      <View style={{ flex: 1, minHeight: 0 }}>
        <If
          when={activePane() && activePane()!.grid}
          else={
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 6 }}>
              <Text style={{ fontSize: typeScale.sm, color: colors().muted }}>
                {loading() ? t('common.loading') : t('drawer.empty')}
              </Text>
            </View>
          }
        >
          <TerminalPane
            studio={w.studio}
            pane={activePane()!}
            onFocusPane={() => w.terminalPool.focusPane(activePane()!)}
          />
        </If>
      </View>
    </View>
  );
}
