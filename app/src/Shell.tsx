import { cleanup, keymap, linkedSignal, Overlay, platform, signal, View, Text, windowSize } from 'nsh';
import { Input, ToastStack } from 'nsh/base';
import { isAvailable as mobileAvailable } from 'nsh/mobile';
import { StudioView } from './views/StudioView';
import { BotView } from './views/BotView';
import { MobileShell } from './mobile/MobileShell';
import { SettingsModal } from './components/SettingsModal';
import { CommandPalette } from './components/CommandPalette';
import { GlobalSearchModal } from './components/GlobalSearchModal';
import { QuickChatOverlay } from './components/QuickChatModal';
import { initDesktopShell } from './desktopShell';
import { Icon } from './components/icons';
import { Action, Field, row } from './components/kit';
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
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <View
        testID="web-hub-welcome"
        style={{
          width: 420, maxWidth: '100%', gap: 15, padding: 26,
          backgroundColor: colors().card, borderColor: colors().line, borderWidth: 1, borderRadius: 12,
        }}
      >
        <View style={{ ...row, gap: 8 }}>
          <Icon name="negiko" size={32} color={colors().jade} />
          <Text style={{ flex: 1, fontWeight: 700, color: colors().ink, fontSize: 21 }}>
            {t('webHub.title')}
          </Text>
          <Action id="web-hub-language" text={t('webHub.language')}
            on={() => setAppLocale(appLocale() === 'en' ? 'zh-CN' : 'en')} />
        </View>
        <Text style={{ fontSize: 13, lineHeight: 19, color: colors().secondary }}>
          {t('account.firstAdminHint')}
        </Text>
        <Field id="web-hub-origin-input" title={t('account.hubUrl')} value={origin} />
        <Field id="web-hub-username-input" title={t('account.username')} value={username} />
        <Field id="web-hub-password-input" title={t('account.password')} value={password}
          secret submit={() => auth('login')} />
        <If when={w.notice()}>
          <Text style={{ color: colors().danger, fontSize: 13 }}>{w.notice()}</Text>
        </If>
        <View style={{ ...row, gap: 10 }}>
          <Action id="web-hub-login-btn" primary size="md" disabled={w.busy()}
            text={t('account.signIn')} on={() => auth('login')} />
          <Action id="web-hub-register-btn" variant="outline" size="md" disabled={w.busy()}
            text={t('webHub.register')} on={() => auth('register')} />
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
    keymap.bind('alt+space', () => w.toggleQuickChat()),
    keymap.bind('mod+shift+m', () => {
      if (!w.settings()) w.toggleMissionBoard();
    }),
    keymap.bind('mod+shift+p', togglePalette),
    keymap.bind('mod+p', () => {
      if (!w.settings()) togglePalette();
    }),
    keymap.bind('f1', togglePalette),
    keymap.bind('mod+b', () => w.sidebarVisible.set(!w.sidebarVisible())),
    keymap.bind('mod+shift+f', () => {
      if (!w.settings()) w.globalSearchOpen.set(!w.globalSearchOpen());
    }),
    keymap.bind('mod+j', () => {
      if (w.view() === 'Studio') w.toggleInspector();
    }),
    keymap.bind('mod+i', () => {
      if (w.view() === 'Studio') w.toggleInspector();
    }),
    keymap.bind('mod+,', () => {
      if (w.settings()) w.settings.set(null);
      else w.openSettings();
    }),
    keymap.bind('mod+t', () => {
      if (w.view() === 'Studio' && !w.settings() && !w.commandPalette()) {
        w.dispatchCommand('new-pty');
      }
    }),
    keymap.bind('mod+n', () => {
      if (w.settings() || w.commandPalette()) return;
      w.dispatchCommand(w.view() === 'Studio' ? 'new-acp' : 'new-bot');
    }),
    keymap.bind('mod+w', () => {
      if (w.view() === 'Studio' && !w.settings() && !w.commandPalette()) {
        w.studio.closeFocusedPane();
      }
    }),
    keymap.bind('mod+d', () => {
      if (w.view() === 'Studio' && !w.settings() && !w.commandPalette()) {
        w.studio.splitWithTerminal('horizontal');
      }
    }),
    keymap.bind('mod+enter', () => {
      if (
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
              <If when={w.view() === 'Bot'} else={<StudioView w={w} />}>
                <BotView w={w} />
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
      <If when={w.sshAuthPrompt()}>
        <SshAuthDialog w={w} />
      </If>
    </View>
  );
}
