import { cleanup, keymap, linkedSignal, Overlay, platform, signal, View, Text, windowSize } from 'nsh';
import { Input, ToastStack } from 'nsh/base';
import { isAvailable as mobileAvailable } from 'nsh/mobile';
import { StudioView } from './views/StudioView';
import { BotView } from './views/BotView';
import { TerminalModeView } from './views/TerminalModeView';
import { MobileShell } from './mobile/MobileShell';
import { SettingsModal } from './components/SettingsModal';
import { CommandPalette } from './components/CommandPalette';
import { GlobalSearchModal } from './components/GlobalSearchModal';
import { QuickChatOverlay } from './components/QuickChatModal';
import { QuakeTerminalOverlay } from './components/QuakeTerminalOverlay';
import { initDesktopShell } from './desktopShell';
import { Icon } from './components/icons';
import { Action, Field, radii, row, typeScale } from './components/kit';
import { colors, initTheme } from './theme';
import { appLocale, initLocale, setAppLocale, t } from './i18n';
import type { Workspace } from './workspace';

function SshAuthDialog(props: { w: Workspace }) {
  const { w } = props;
  const secret = signal('');
  const prompt = () => w.sshAuthPrompt();
  const submit = () => {
    const val = secret();
    secret.set('');
    w.replySshAuth(val);
  };
  const cancel = () => {
    secret.set('');
    w.replySshAuth(null);
  };
  return (
    <Overlay
      onCancel={cancel}
      style={{
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        backgroundColor: '#00000072',
        backdropFilter: 'blur(6px)',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      <View
        onPress={cancel}
        style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 }}
      />
      <If when={prompt()}>
        {(p) => (
          <View
            testID="ssh-auth-dialog"
            style={{
              width: 420,
              maxWidth: '100%',
              backgroundColor: colors().card,
              borderWidth: 1,
              borderColor: colors().lineStrong,
              borderRadius: 12,
              borderCurve: 'continuous',
              boxShadow: colors().shadowLg,
              padding: 16,
              gap: 12,
            }}
          >
            <View style={{ ...row, gap: 8 }}>
              <Icon name="shield" size={16} color={colors().jade} />
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text
                  style={{
                    fontSize: 14,
                    fontWeight: 700,
                    color: colors().ink,
                    fontSmoothing: 'antialiased',
                  }}
                >
                  {t('sshAuth.title')}
                </Text>
                <Text style={{ fontSize: 11.5, color: colors().muted, numberOfLines: 1 }}>
                  {t('sshAuth.host', { host: p().host_id })}
                </Text>
              </View>
            </View>
            <Text style={{ fontSize: 12.5, color: colors().secondary, lineHeight: 18 }}>
              {p().prompt}
            </Text>
            <Input
              testID="ssh-auth-input"
              autoFocus
              masked={!p().echo}
              placeholder={t('sshAuth.placeholder')}
              value={secret()}
              onChange={(e) => secret.set(e.value)}
              onSubmit={submit}
              style={{
                height: 36,
                paddingHorizontal: 10,
                borderRadius: 8,
                borderCurve: 'continuous',
                borderWidth: 1,
                borderColor: colors().lineStrong,
                backgroundColor: colors().canvas,
                color: colors().ink,
                placeholderColor: colors().muted,
                fontSize: 13,
              }}
            />
            <View style={{ ...row, justifyContent: 'flex-end', gap: 8 }}>
              <Action
                size="sm"
                variant="ghost"
                id="ssh-auth-cancel"
                text={t('common.cancel')}
                on={cancel}
              />
              <Action
                size="sm"
                primary
                id="ssh-auth-submit"
                text={t('sshAuth.confirm')}
                on={submit}
              />
            </View>
          </View>
        )}
      </If>
    </Overlay>
  );
}

function WebHubWelcome(props: { w: Workspace }) {
  const { w } = props;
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
      {/* Top-right locale pill */}
      <View style={{ position: 'absolute', top: 18, right: 20 }}>
        <Action
          size="xs"
          variant="outline"
          pill
          id="web-hub-language"
          text={t('webHub.language')}
          on={() => setAppLocale(appLocale() === 'en' ? 'zh-CN' : 'en')}
        />
      </View>

      <View
        testID="web-hub-welcome"
        style={{
          width: 440,
          maxWidth: '100%',
          backgroundColor: colors().card,
          borderColor: colors().lineStrong,
          borderWidth: 1,
          borderRadius: radii.modal,
          borderCurve: 'continuous',
          boxShadow: colors().shadowLg,
          overflow: 'hidden',
        }}
      >
        {/* Subtle ambient header band */}
        <View
          style={{
            paddingHorizontal: 24,
            paddingTop: 22,
            paddingBottom: 18,
            backgroundColor: colors().sidebar,
            borderBottomWidth: 1,
            borderColor: colors().line,
            gap: 10,
          }}
        >
          <View style={{ ...row, gap: 10 }}>
            <View
              style={{
                width: 36,
                height: 36,
                borderRadius: radii.panel,
                borderCurve: 'continuous',
                backgroundColor: colors().soft,
                borderWidth: 1,
                borderColor: colors().focusRing,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Icon name="negiko" size={20} color={colors().jade} />
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <View style={{ ...row, gap: 8 }}>
                <Text
                  style={{
                    fontWeight: 700,
                    color: colors().ink,
                    fontSize: typeScale.xl,
                    fontSmoothing: 'antialiased',
                  }}
                >
                  {t('webHub.title')}
                </Text>
                <View
                  style={{
                    paddingHorizontal: 7,
                    paddingVertical: 2,
                    borderRadius: 999,
                    backgroundColor: colors().subtle,
                    borderWidth: 1,
                    borderColor: colors().line,
                  }}
                >
                  <Text style={{ fontFamily: 'monospace', fontSize: 10.5, color: colors().jade }}>
                    v0.1.0-alpha.2
                  </Text>
                </View>
              </View>
              <Text style={{ fontSize: typeScale.sm, color: colors().muted, numberOfLines: 1 }}>
                {t('webHub.subtitle')}
              </Text>
            </View>
          </View>
        </View>

        {/* Form Body */}
        <View style={{ padding: 24, gap: 14 }}>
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
                paddingVertical: 7,
                borderRadius: radii.control,
                backgroundColor: colors().dangerSoft,
                borderWidth: 1,
                borderColor: colors().danger,
              }}
            >
              <Text style={{ color: colors().danger, fontSize: typeScale.sm }}>{w.notice()}</Text>
            </View>
          </If>

          {/* Compact right-aligned dual actions */}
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

          <View style={{ ...row, gap: 6, paddingTop: 8, borderTopWidth: 1, borderColor: colors().line }}>
            <Icon name="shield" size={12} color={colors().muted} />
            <Text style={{ flex: 1, fontSize: typeScale.xs, color: colors().muted, numberOfLines: 2 }}>
              {t('account.firstAdminHint')}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}

export function Shell(props: { w: Workspace; nativeQuickChatWindow?: boolean }) {
  const { w } = props;
  const stopDesktopShell = initDesktopShell(w);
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
        if (w.appMode() === 'ai' && w.view() === 'Studio') w.toggleInspector();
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
        backgroundColor: colors().canvas,
        paddingTop: isMobile() ? 0 : 'env(safe-area-inset-top)',
        paddingBottom: isMobile() ? 0 : 'env(safe-area-inset-bottom)',
      }}
    >
      <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
        <If
          when={isMobile()}
          else={
            <If when={welcome()} else={
              <If
                when={w.appMode() === 'terminal'}
                else={
                  <If when={w.view() === 'Bot'} else={<StudioView w={w} />}>
                    <BotView w={w} />
                  </If>
                }
              >
                <TerminalModeView w={w} />
              </If>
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
              {(toast) => (
                <View
                  testID={'toast-' + toast().id}
                  style={{
                    padding: 11,
                    gap: 5,
                    borderRadius: 11,
                    borderCurve: 'continuous',
                    borderWidth: 1,
                    borderColor:
                      toast().tone === 'warning'
                        ? colors().amber
                        : toast().tone === 'success'
                          ? colors().focusRing
                          : colors().lineStrong,
                    backgroundColor: colors().card,
                    boxShadow: colors().shadowMd,
                  }}
                >
                  <View style={row}>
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
              )}
            </Each>
          </ToastStack>
        </View>
      </If>
      <If when={w.settings()}>
        <SettingsModal w={w} />
      </If>
      <If when={w.commandPalette()}>
        <CommandPalette w={w} close={() => w.commandPalette.set(false)} />
      </If>
      <If when={w.globalSearchOpen()}>
        <GlobalSearchModal w={w} close={() => w.globalSearchOpen.set(false)} />
      </If>
      <If when={!props.nativeQuickChatWindow && w.quickChatOpen()}>
        <QuickChatOverlay w={w} />
      </If>
      <If when={w.quakeTerminalOpen()}>
        <QuakeTerminalOverlay w={w} />
      </If>
      <If when={w.sshAuthPrompt()}>
        <SshAuthDialog w={w} />
      </If>
      <If when={w.studio.closeGuard()}>
        {(guard) => (
          <Overlay
            onCancel={() => w.studio.closeGuard.set(null)}
            style={{
              top: 0,
              bottom: 0,
              left: 0,
              right: 0,
              backgroundColor: '#00000075',
              backdropFilter: 'blur(6px)',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 20,
            }}
          >
            <View
              onPress={() => w.studio.closeGuard.set(null)}
              style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 }}
            />
            <View
              testID="close-guard-dialog"
              style={{
                width: '100%',
                maxWidth: 420,
                backgroundColor: colors().card,
                borderWidth: 1.5,
                borderColor: colors().amber,
                borderRadius: 13,
                borderCurve: 'continuous',
                boxShadow: colors().shadowLg,
                padding: 18,
                gap: 12,
              }}
            >
              <Text style={{ fontSize: 15, fontWeight: 700, color: colors().amber }}>
                {t('closeGuard.title')}
              </Text>
              <Text style={{ fontSize: 13, color: colors().ink, lineHeight: 19 }}>
                {t('closeGuard.body', { program: guard().program })}
              </Text>
              <View style={{ ...row, justifyContent: 'flex-end', gap: 8 }}>
                <Action
                  size="sm"
                  variant="subtle"
                  id="cancel-close-pane"
                  text={t('closeGuard.cancel')}
                  on={() => w.studio.closeGuard.set(null)}
                />
                <Action
                  size="sm"
                  danger
                  id="confirm-force-close"
                  text={t('closeGuard.force')}
                  on={() => w.studio.forceCloseGuarded()}
                />
              </View>
            </View>
          </Overlay>
        )}
      </If>
    </View>
  );
}
