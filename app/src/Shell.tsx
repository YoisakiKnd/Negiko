import { cleanup, effect, keymap, linkedSignal, platform, signal, View, Text, windowSize } from 'nsh';
import { ToastStack } from 'nsh/base';
import { isAvailable as mobileAvailable } from 'nsh/mobile';
import { TerminalModeView } from './views/TerminalModeView';
import { SpatialShell } from './shell/SpatialShell';
import { AiWorkbenchShell } from './shell/AiWorkbenchShell';
import { MobileShell } from './mobile/MobileShell';
import { SettingsModal } from './components/SettingsModal';
import { CommandHud } from './overlays/CommandHud';
import { CloseGuardDialog, SshAuthDialog } from './overlays/SystemDialogs';
import { QuakeTerminalOverlay } from './components/QuakeTerminalOverlay';
import { initDesktopShell } from './desktopShell';
import { Icon } from './components/icons';
import { Action, Field, radii, row, typeScale } from './components/kit';
import { useTitleBar } from './components/Chrome';
import { FluidReveal, StatusDot } from './design/Primitives';
import { EASE_OUT_QUINT, MOTION_FAST, MOTION_NORMAL, PRESS_SCALE, SPRING_SILKY, useEntered } from './design/motion';
import { appearance, colors, initTheme, isLightMode, terminalPaletteJson } from './theme';
import { initQuotaPrefs } from './quota';
import type { Pane } from './studio';
import { appLocale, initLocale, setAppLocale, t } from './i18n';
import type { Workspace } from './workspace';

function WebHubWelcome(props: { w: Workspace }) {
  const { w } = props;
  const tb = useTitleBar();
  // init() resolves the browser/saved origin asynchronously. Editing a draft
  // must not change the origin used for restoring an existing session.
  const origin = linkedSignal(() => w.origin());
  const username = signal('');
  const password = signal('');
  const auth = (action: 'login' | 'register') => void w.run(async () => {
    await w.authenticate(action, origin(), username().trim(), password());
    password.set('');
  });
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: colors().canvas,
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      {/* Frameless top drag strip */}
      <View
        desktop={{ windowDrag: true }}
        style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 44 }}
      />

      {/* Top-right quiet theme toggle + locale pill */}
      <View
        style={{
          ...row,
          position: 'absolute',
          top: 16,
          right: Math.max(18, (tb().right || 0) + 14),
          gap: 6,
        }}
      >
        <View
          role="button"
          testID="web-hub-theme-toggle"
          accessibilityLabel={t('webHub.toggleTheme')}
          onPress={() => appearance(isLightMode() ? 'dark' : 'light')}
          hoverStyle={{ backgroundColor: colors().hover }}
          activeStyle={PRESS_SCALE}
          style={{
            width: 28,
            height: 28,
            borderRadius: 8,
            borderCurve: 'continuous',
            backgroundColor: colors().subtle,
            borderWidth: 1,
            borderColor: colors().line,
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            transitionProperty: 'colors, transform',
            transitionDuration: MOTION_FAST,
            transitionTimingFunction: SPRING_SILKY,
          }}
        >
          <Icon name={isLightMode() ? 'moon' : 'sun'} size={13.5} color={colors().secondary} />
        </View>
        <Action
          size="xs"
          variant="outline"
          pill
          id="web-hub-language"
          text={t('webHub.language')}
          on={() => setAppLocale(appLocale() === 'en' ? 'zh-CN' : 'en')}
        />
      </View>

      <FluidReveal offsetY={10} style={{ width: 400, maxWidth: '100%' }}>
        <View
          testID="web-hub-welcome"
          style={{
            width: '100%',
            backgroundColor: colors().card,
            borderColor: colors().lineStrong,
            borderWidth: 1,
            borderRadius: 16,
            borderCurve: 'continuous',
            boxShadow: colors().shadowLg,
            padding: 24,
            gap: 18,
          }}
        >
          {/* Borderless minimal monochrome brand header */}
          <View style={{ ...row, gap: 12 }}>
            <View
              style={{
                width: 38,
                height: 38,
                borderRadius: 10,
                borderCurve: 'continuous',
                backgroundColor: colors().subtle,
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <Icon name="negiko" size={20} color={colors().ink} />
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <View style={{ ...row, gap: 7 }}>
                <Text
                  style={{
                    fontWeight: 700,
                    color: colors().ink,
                    fontSize: 18,
                    letterSpacing: -0.2,
                    fontSmoothing: 'antialiased',
                  }}
                >
                  {t('webHub.title')}
                </Text>
                <Text
                  style={{
                    fontFamily: 'monospace',
                    fontSize: 11,
                    color: colors().muted,
                  }}
                >
                  v0.1.0-alpha.3
                </Text>
              </View>
              <Text style={{ fontSize: typeScale.sm, color: colors().muted, numberOfLines: 1 }}>
                {t('webHub.subtitle')}
              </Text>
            </View>
          </View>

          {/* Form Body */}
          <View style={{ gap: 13 }}>
            <Field id="web-hub-origin-input" title={t('account.hubUrl')} value={origin} />
            <Field id="web-hub-username-input" title={t('account.username')} value={username} />
            <Field
              id="web-hub-password-input"
              title={t('account.password')}
              value={password}
              secret
              submit={() => auth('login')}
            />
            <If when={w.notice()}>
              <View
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  borderRadius: radii.control,
                  backgroundColor: colors().dangerSoft,
                  borderWidth: 1,
                  borderColor: colors().danger,
                }}
              >
                <Text style={{ color: colors().danger, fontSize: typeScale.sm }}>{w.notice()}</Text>
              </View>
            </If>

            {/* High-contrast monochrome primary Login + quiet secondary Register */}
            <View style={{ ...row, justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
              <Action
                id="web-hub-register-btn"
                variant="outline"
                size="sm"
                disabled={w.busy()}
                text={t('webHub.register')}
                on={() => auth('register')}
              />
              <Action
                id="web-hub-login-btn"
                primary
                size="sm"
                disabled={w.busy()}
                text={t('account.signIn')}
                on={() => auth('login')}
              />
            </View>

            <View
              style={{
                ...row,
                gap: 6,
                paddingTop: 10,
                borderTopWidth: 1,
                borderColor: colors().line,
              }}
            >
              <Icon name="shield" size={12} color={colors().muted} />
              <Text style={{ flex: 1, fontSize: typeScale.xs, color: colors().muted, numberOfLines: 2 }}>
                {t('account.firstAdminHint')}
              </Text>
            </View>
          </View>
        </View>
      </FluidReveal>
    </View>
  );
}

export function Shell(props: { w: Workspace }) {
  const { w } = props;
  const stopDesktopShell = initDesktopShell(w);
  let shellAlive = true;
  cleanup(() => {
    shellAlive = false;
  });
  effect(() => {
    const pal = terminalPaletteJson();
    const prefs = w.terminalPrefs();
    const seen = new Set<Pane>();
    const toPaint: Pane[] = [];
    for (const pane of w.studio.panes()) {
      if (!pane.grid || seen.has(pane)) continue;
      seen.add(pane);
      if (pane.syncTerminalConfig(pal, prefs.cursorStyle, prefs.scrollbackLines)) {
        toPaint.push(pane);
      }
    }
    for (const sess of w.terminalPool.sessions()) {
      const pane = sess.pane;
      if (!pane.grid || seen.has(pane)) continue;
      seen.add(pane);
      if (pane.syncTerminalConfig(pal, prefs.cursorStyle, prefs.scrollbackLines)) {
        toPaint.push(pane);
      }
    }
    if (toPaint.length > 0) {
      queueMicrotask(() => {
        if (!shellAlive) return;
        for (const pane of toPaint) {
          pane.paint();
        }
      });
    }
  });
  const togglePalette = () => w.commandPalette.set(!w.commandPalette());
  const stops = [
    keymap.bind(
      'mod+shift+e',
      () => {
        if (!w.settings()) w.toggleAppMode();
      },
      { when: 'always' },
    ),
    keymap.bind('alt+space', () => w.toggleQuakeTerminal(), { when: 'always' }),
    keymap.bind(
      'ctrl+`',
      () => {
        if (!w.settings() && w.appMode() === 'ai') w.toggleTerminalDrawer();
      },
      { when: 'always' },
    ),
    keymap.bind(
      'mod+shift+m',
      () => {
        if (!w.settings()) w.toggleMissionBoard();
      },
      { when: 'always' },
    ),
    keymap.bind('mod+shift+p', togglePalette, { when: 'always' }),
    keymap.bind(
      'mod+p',
      () => {
        if (!w.settings()) togglePalette();
      },
      { when: 'always' },
    ),
    keymap.bind('f1', togglePalette, { when: 'always' }),
    keymap.bind(
      'mod+b',
      () => {
        if (w.appMode() === 'ai') w.sidebarVisible.set(!w.sidebarVisible());
      },
      { when: 'always' },
    ),
    keymap.bind(
      'mod+shift+f',
      () => {
        if (!w.settings()) w.globalSearchOpen.set(!w.globalSearchOpen());
      },
      { when: 'always' },
    ),
    keymap.bind(
      'mod+j',
      () => {
        if (w.settings()) return;
        if (w.appMode() === 'terminal') w.toggleTerminalAssistant();
        else if (w.appMode() === 'ai' && w.view() === 'Studio') w.toggleInspector();
      },
      { when: 'always' },
    ),
    keymap.bind(
      'mod+i',
      () => {
        if (w.appMode() === 'ai' && w.view() === 'Studio') w.toggleInspector();
      },
      { when: 'always' },
    ),
    keymap.bind(
      'mod+,',
      () => {
        if (w.settings()) w.settings.set(null);
        else w.openSettings(w.appMode() === 'terminal' ? 'Terminal' : undefined);
      },
      { when: 'always' },
    ),
    keymap.bind(
      'mod+t',
      () => {
        if (w.settings() || w.commandPalette()) return;
        if (w.appMode() === 'terminal') {
          void w.terminalPool.openNewLocalTab().catch(w.studio.fail);
        } else if (w.view() === 'Studio') {
          w.dispatchCommand('new-pty');
        }
      },
      { when: 'always' },
    ),
    keymap.bind(
      'mod+n',
      () => {
        if (w.settings() || w.commandPalette()) return;
        if (w.appMode() === 'terminal') {
          w.dispatchCommand('open-launcher');
        } else {
          w.dispatchCommand(w.view() === 'Studio' ? 'new-acp' : 'new-bot');
        }
      },
      { when: 'always' },
    ),
    keymap.bind(
      'mod+w',
      () => {
        if (w.settings() || w.commandPalette()) return;
        if (w.appMode() === 'terminal') {
          w.terminalPool.closeFocusedPane();
        } else if (w.view() === 'Studio') {
          w.studio.closeFocusedPane();
        }
      },
      { when: 'always' },
    ),
    keymap.bind(
      'mod+d',
      () => {
        if (w.settings() || w.commandPalette()) return;
        if (w.appMode() === 'terminal') {
          void w.terminalPool.splitFocused('horizontal').catch(w.studio.fail);
        } else if (w.view() === 'Studio') {
          w.studio.splitWithTerminal('horizontal');
        }
      },
      { when: 'always' },
    ),
    keymap.bind(
      'mod+shift+d',
      () => {
        if (w.settings() || w.commandPalette()) return;
        if (w.appMode() === 'terminal') {
          void w.terminalPool.splitFocused('vertical').catch(w.studio.fail);
        } else if (w.view() === 'Studio') {
          w.studio.splitWithTerminal('vertical');
        }
      },
      { when: 'always' },
    ),
    keymap.bind('mod+enter', () => {
      if (
        w.appMode() === 'ai' &&
        w.view() === 'Studio' &&
        !w.settings() &&
        !w.commandPalette() &&
        w.studio.focused()?.kind === 'pty'
      ) {
        w.studio.splitWithTerminal('vertical');
      }
    }),
    keymap.bind('mod+alt+z', () => {
      if (w.view() === 'Studio' && !w.settings() && !w.commandPalette()) {
        w.studio.toggleZoomPane();
      }
    }),
    keymap.bind('mod+alt+arrowleft', () => {
      if (w.view() === 'Studio' && !w.settings() && !w.commandPalette()) {
        w.studio.focusAdjacentSplit('left');
      }
    }),
    keymap.bind('mod+alt+arrowright', () => {
      if (w.view() === 'Studio' && !w.settings() && !w.commandPalette()) {
        w.studio.focusAdjacentSplit('right');
      }
    }),
    keymap.bind('mod+alt+arrowup', () => {
      if (w.view() === 'Studio' && !w.settings() && !w.commandPalette()) {
        w.studio.focusAdjacentSplit('up');
      }
    }),
    keymap.bind('mod+alt+arrowdown', () => {
      if (w.view() === 'Studio' && !w.settings() && !w.commandPalette()) {
        w.studio.focusAdjacentSplit('down');
      }
    }),
    keymap.bind('mod+alt+m', () => {
      if (w.view() === 'Studio' && !w.settings() && !w.commandPalette()) {
        w.studio.toggleRecentTab();
      }
    }),
    keymap.bind('mod+shift+[', () => {
      if (w.view() === 'Studio' && !w.settings() && !w.commandPalette()) {
        w.studio.stepTab(-1);
      }
    }),
    keymap.bind('mod+shift+]', () => {
      if (w.view() === 'Studio' && !w.settings() && !w.commandPalette()) {
        w.studio.stepTab(1);
      }
    }),
    keymap.bind('mod+shift+s', () => {
      if (w.view() === 'Studio' && !w.settings() && !w.commandPalette()) {
        w.dispatchCommand('save-template');
      }
    }),
    ...([0, 1, 2, 3, 4, 5, 6, 7] as const).map((idx) =>
      keymap.bind(`mod+alt+${idx + 1}`, () => {
        if (w.view() === 'Studio' && !w.settings() && !w.commandPalette()) {
          w.studio.switchTabByIndex(idx);
        }
      }),
    ),
    keymap.bind('mod+1', () => {
      if (w.view() === 'Studio') w.studio.arrange(1);
    }),
    keymap.bind('mod+2', () => {
      if (w.view() === 'Studio') w.studio.arrange(2);
    }),
    keymap.bind('mod+4', () => {
      if (w.view() === 'Studio') w.studio.arrange(4);
    }),
  ];
  cleanup(() => {
    stopDesktopShell();
    for (const stop of stops) stop();
    w.close();
  });
  queueMicrotask(() => {
    void initLocale().catch((e) => w.fail(e));
    void initTheme().catch((e) => w.fail(e));
    void initQuotaPrefs().catch((e) => w.fail(e));
    void w.run(() => w.init());
  });
  const isMobile = () => {
    if (w.mobilePreview()) return true;
    const width = windowSize().width;
    if (width > 0 && width < 640) return true;
    if (mobileAvailable && (width === 0 ? platform.idiom === 'phone' : width < 720)) return true;
    return false;
  };
  const welcome = () => !isMobile() && !w.hasLocalHost() && !w.account();
  return (
    <View
      testID="app-shell"
      style={{
        flex: 1,
        backgroundColor: colors().windowBg,
        paddingTop: isMobile() ? 0 : 'env(safe-area-inset-top)',
        paddingBottom: isMobile() ? 0 : 'env(safe-area-inset-bottom)',
      }}
    >
      <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
        <If
          when={isMobile()}
          else={
            <If when={welcome()} else={
              <SpatialShell w={w}>
                <If when={w.appMode() === 'terminal'} else={<AiWorkbenchShell w={w} />}>
                  <TerminalModeView w={w} />
                </If>
              </SpatialShell>
            }>
              <WebHubWelcome w={w} />
            </If>
          }
        >
          <MobileShell w={w} />
        </If>
      </View>
      <If when={w.notice() && !w.settings() && !welcome()}>
        <View
          style={{
            position: 'absolute',
            top: 50,
            left: 16,
            right: 16,
            alignItems: 'center',
            pointerEvents: 'box-none',
            zIndex: 30,
          }}
        >
          <View
            style={{
              ...row,
              pointerEvents: 'auto',
              maxWidth: 560,
              width: '100%',
              backgroundColor: colors().card,
              borderWidth: 1,
              borderColor: colors().danger,
              borderRadius: 10,
              borderCurve: 'continuous',
              boxShadow: colors().shadowMd,
              paddingHorizontal: 12,
              paddingVertical: 8,
            }}
          >
            <Text style={{ flex: 1, fontSize: 12.5, color: colors().danger }}>{w.notice()}</Text>
            <Action size="xs" id="Dismiss" text={t('common.dismiss')} on={() => w.notice.set('')} />
          </View>
        </View>
      </If>
      <If when={w.toasts().length > 0}>
        <View
          style={{
            position: 'absolute',
            bottom: isMobile() ? 88 : 16,
            right: 14,
            width: 310,
          }}
        >
          <ToastStack
            placement="bottomRight"
            onCancel={() => {
              const newest = w.toasts().at(-1);
              if (newest) w.dismissToast(newest.id);
            }}
          >
            <Each of={w.toasts()} key={(item) => item.id}>
              {(toast) => {
                const entered = useEntered();
                const dotTone = () =>
                  toast().tone === 'warning'
                    ? 'pending'
                    : toast().tone === 'success'
                      ? 'online'
                      : 'agent';
                return (
                  <View
                    testID={'toast-' + toast().id}
                    style={{
                      padding: 11,
                      gap: 5,
                      borderRadius: 11,
                      borderCurve: 'continuous',
                      borderWidth: 1,
                      borderColor: colors().lineStrong,
                      backgroundColor: colors().card,
                      boxShadow: colors().shadowMd,
                      opacity: entered() ? 1 : 0,
                      transform: [{ translateY: entered() ? 0 : 8 }],
                      transitionProperty: 'opacity, transform',
                      transitionDuration: MOTION_NORMAL,
                      transitionTimingFunction: EASE_OUT_QUINT,
                    }}
                  >
                    <View style={row}>
                      <StatusDot tone={dotTone()} size={5} />
                      <Text
                        style={{
                          flex: 1,
                          fontSize: 12.5,
                          fontWeight: 600,
                          color: colors().ink,
                          fontSmoothing: 'antialiased',
                        }}
                      >
                        {toast().title}
                      </Text>
                      <Action
                        size="xs"
                        compact
                        icon="close"
                        id="Dismiss toast"
                        text={t('common.dismissToast')}
                        on={() => w.dismissToast(toast().id)}
                      />
                    </View>
                    <If when={toast().detail}>
                      <Text style={{ fontSize: 11.5, color: colors().secondary, numberOfLines: 2 }}>
                        {toast().detail}
                      </Text>
                    </If>
                    <If when={toast().actionLabel && toast().onAction}>
                      <Action
                        size="xs"
                        text={toast().actionLabel!}
                        active
                        on={() => {
                          toast().onAction?.();
                          w.dismissToast(toast().id);
                        }}
                      />
                    </If>
                  </View>
                );
              }}
            </Each>
          </ToastStack>
        </View>
      </If>
      <If when={w.settings()}>
        <SettingsModal w={w} />
      </If>
      <If when={w.commandPalette()}>
        <CommandHud w={w} mode="commands" close={() => w.commandPalette.set(false)} />
      </If>
      <If when={w.globalSearchOpen()}>
        <CommandHud w={w} mode="search" close={() => w.globalSearchOpen.set(false)} />
      </If>
      <If when={w.quakeTerminalOpen()}>
        <QuakeTerminalOverlay w={w} />
      </If>
      <If when={w.sshAuthPrompt()}>
        <SshAuthDialog w={w} />
      </If>
      <If when={w.studio.closeGuard()}>
        {(guard) => <CloseGuardDialog w={w} program={guard().program} />}
      </If>
    </View>
  );
}
