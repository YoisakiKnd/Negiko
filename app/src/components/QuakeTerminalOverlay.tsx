import { cleanup, keymap, Overlay, Scroll, Text, View } from 'nsh';
import { colors } from '../theme';
import { t } from '../i18n';
import { leaf } from '../sessions';
import type { Workspace } from '../workspace';
import { Icon } from './icons';
import { Action, radii, row, typeScale } from './kit';
import { TerminalPane } from './TerminalPane';
import { QuickChatSurface } from './QuickChatModal';

export function QuakeTerminalOverlay(props: { w: Workspace }) {
  const { w } = props;
  const close = () => {
    w.quakeQuickAskOpen.set(false);
    w.quakeTerminalOpen.set(false);
  };

  const liveSessions = () => w.terminalPool.sessions().filter((s) => !s.exited && !s.pane.closed());
  const activePane = () => w.terminalPool.focusedPane() ?? liveSessions()[0]?.pane ?? null;

  const stops = [
    keymap.bind('escape', () => {
      if (w.quakeQuickAskOpen()) w.quakeQuickAskOpen.set(false);
      else close();
    }),
    keymap.bind('mod+k', () => {
      const p = activePane();
      if (p && w.terminalPool.selectedBlock(p.sessionId)) return;
      w.quakeQuickAskOpen.update((v) => !v);
    }),
  ];
  cleanup(() => {
    for (const stop of stops) stop();
  });

  return (
    <Overlay
      onCancel={close}
      style={{
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        backgroundColor: '#00000058',
        backdropFilter: 'blur(4px)',
        justifyContent: 'flex-start',
        alignItems: 'stretch',
      }}
    >
      {/* Backdrop click closes */}
      <View
        onPress={close}
        style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 }}
      />

      {/* Top-Anchored Quake Dropdown Surface */}
      <View
        testID="quake-terminal-surface"
        style={{
          width: '100%',
          height: '52%',
          minHeight: 300,
          maxHeight: 540,
          backgroundColor: colors().canvas,
          borderBottomWidth: 1,
          borderColor: colors().lineStrong,
          boxShadow: colors().shadowLg,
          overflow: 'hidden',
        }}
      >
        {/* Quake Header */}
        <View
          style={{
            ...row,
            height: 38,
            paddingHorizontal: 14,
            borderBottomWidth: 1,
            borderColor: colors().line,
            backgroundColor: colors().sidebar,
            gap: 8,
          }}
        >
          <Icon name="terminal" size={14} color={colors().jade} />
          <Text
            style={{
              fontSize: typeScale.sm,
              fontWeight: 700,
              color: colors().ink,
            }}
          >
            {t('quake.title')}
          </Text>
          <If when={activePane()}>
            {(p) => (
              <Text
                style={{
                  fontFamily: 'monospace',
                  fontSize: typeScale.xs,
                  color: colors().muted,
                  numberOfLines: 1,
                }}
              >
                {`${p().title()} · ${leaf(p().meta().shell_cwd || p().cwd)}`}
              </Text>
            )}
          </If>

          {/* Session switcher pills when multiple PTYs exist */}
          <If when={liveSessions().length > 1}>
            <Scroll
              horizontal
              style={{ flex: 1, minWidth: 0, height: 24 }}
              contentStyle={{ ...row, gap: 4, alignItems: 'center', height: 24 }}
            >
              <Each of={liveSessions()} key={(item) => item.sessionId}>
                {(item) => {
                  const isCurrent = () => activePane()?.sessionId === item().sessionId;
                  return (
                    <View
                      role="button"
                      testID={'quake-session-pill-' + item().sessionId}
                      onPress={() => w.terminalPool.focusPane(item().pane)}
                      hoverStyle={{ backgroundColor: colors().hover }}
                      style={{
                        height: 22,
                        paddingHorizontal: 7,
                        borderRadius: radii.control,
                        alignItems: 'center',
                        justifyContent: 'center',
                        backgroundColor: isCurrent() ? colors().activeRow : 'transparent',
                        borderWidth: 1,
                        borderColor: isCurrent() ? colors().lineStrong : colors().line,
                        cursor: 'pointer',
                      }}
                    >
                      <Text
                        style={{
                          fontFamily: 'monospace',
                          fontSize: 10.5,
                          color: isCurrent() ? colors().ink : colors().secondary,
                          numberOfLines: 1,
                        }}
                      >
                        {item().title}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </Scroll>
          </If>
          <If when={liveSessions().length <= 1}>
            <View style={{ flex: 1 }} />
          </If>

          {/* Integrated ⌘K Quick Ask Toggle */}
          <Action
            size="xs"
            variant={w.quakeQuickAskOpen() ? 'solid' : 'subtle'}
            primary={w.quakeQuickAskOpen()}
            icon="sparkles"
            id="quake-quick-ask-btn"
            text={t('quake.quickAsk')}
            on={() => w.quakeQuickAskOpen.update((v) => !v)}
          />
          <Text style={{ fontFamily: 'monospace', fontSize: 10.5, color: colors().muted }}>
            ⌥Space
          </Text>
          <Action
            size="xs"
            compact
            icon="close"
            id="quake-close-btn"
            text={t('common.close')}
            on={close}
          />
        </View>

        {/* Inline Quick Chat Bar (toggled by ✦ 快捷提问 ⌘K) */}
        <If when={w.quakeQuickAskOpen()}>
          <View
            style={{
              paddingHorizontal: 14,
              paddingVertical: 10,
              borderBottomWidth: 1,
              borderColor: colors().line,
              backgroundColor: colors().canvas,
              alignItems: 'center',
            }}
          >
            <QuickChatSurface w={w} />
          </View>
        </If>

        {/* Live Shared Terminal Pane */}
        <View style={{ flex: 1, minHeight: 0 }}>
          <If
            when={activePane() && activePane()!.grid}
            else={
              <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10 }}>
                <Text style={{ fontSize: typeScale.sm, color: colors().muted }}>
                  {t('quake.empty')}
                </Text>
                <Action
                  size="sm"
                  primary
                  id="quake-open-shell-btn"
                  text={t('termMode.newLocalBtn')}
                  on={() => void w.terminalPool.openNewLocalTab().catch(w.studio.fail)}
                />
              </View>
            }
          >
            <View
              testID={'quake-active-pane-' + activePane()!.sessionId}
              style={{ flex: 1, minHeight: 0 }}
            >
              <TerminalPane
                studio={w.studio}
                pane={activePane()!}
                onFocusPane={() => w.terminalPool.focusPane(activePane()!)}
              />
            </View>
          </If>
        </View>
      </View>
    </Overlay>
  );
}
