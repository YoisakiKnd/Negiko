import { effect, signal, Text, View } from 'nsh';
import { colors, TERMINAL_BG } from '../theme';
import { t } from '../i18n';
import { leaf } from '../sessions';
import type { Workspace } from '../workspace';
import { Icon } from './icons';
import { Action, row, typeScale } from './kit';
import { TerminalPane } from './TerminalPane';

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
    return () => { stale = true; };
  });

  const activePane = () => {
    const sid = sessionId() ?? w.terminalDrawerSessionId();
    if (sid) {
      const p = w.terminalPool.paneBySessionId(sid);
      if (p && !p.closed()) return p;
    }
    return w.terminalPool.focusedPane();
  };

  return (
    <View
      testID="workspace-terminal-drawer"
      style={{
        height: 276,
        minHeight: 180,
        borderTopWidth: 1,
        borderColor: colors().lineStrong,
        backgroundColor: TERMINAL_BG,
      }}
    >
      {/* Drawer Header */}
      <View
        style={{
          ...row,
          height: 30,
          paddingHorizontal: 12,
          borderBottomWidth: 1,
          borderColor: '#FFFFFF0F',
          backgroundColor: TERMINAL_BG,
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
