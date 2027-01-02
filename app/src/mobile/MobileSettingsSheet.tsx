import { Scroll, signal, Text, View, type JSX } from 'nsh';
import {
  THEMES,
  appearance,
  applyThemePreset,
  colors,
  isLightMode,
  scheme,
  themePresetId,
  type Scheme,
} from '../theme';
import { appLocale, setAppLocale, t } from '../i18n';
import type { Workspace } from '../workspace';
import { Action, Flag, Segments, row, wrap } from '../components/kit';
import { Icon } from '../components/icons';
import { StatusDot } from '../design/Primitives';
import { PRESS_SCALE } from '../design/motion';
import { monoFont } from '../design/tokens';
import { MobileSheetSurface } from './MobileSheetSurface';
import { MobilePairingSheet } from './MobilePairingSheet';
import { hapticSelection } from './haptics';

function tr(zh: string, en: string): string {
  return appLocale() === 'zh-CN' ? zh : en;
}

function SettingsCardGroup(props: { title: string; children?: JSX.Element }) {
  const cardBg = () => (isLightMode() ? colors().sidebar : colors().canvas);
  return (
    <View style={{ gap: 8 }}>
      <Text
        style={{
          fontSize: 12,
          fontWeight: 600,
          color: colors().muted,
          paddingHorizontal: 4,
        }}
      >
        {props.title}
      </Text>
      <View
        style={{
          borderRadius: 16,
          borderCurve: 'continuous',
          backgroundColor: cardBg(),
          borderWidth: 1,
          borderColor: colors().line,
          padding: 16,
          gap: 14,
        }}
      >
        {props.children}
      </View>
    </View>
  );
}

export function MobileSettingsSheet(props: {
  w: Workspace;
  close: () => void;
  onOpenNodes: () => void;
}) {
  const { w, close, onOpenNodes } = props;
  const themesExpanded = signal(false);
  const pairOpen = signal(false);

  const acct = () => w.account();
  const quota = () => w.usage()?.daily_token_quota ?? acct()?.daily_token_quota;
  const quotaPct = () => {
    const limit = quota();
    if (!limit || !w.usage()) return 0;
    return Math.min(100, Math.max(0, (w.usage()!.daily_used_tokens / limit) * 100));
  };
  const currentTheme = () => THEMES.find((th) => th.id === themePresetId()) ?? THEMES[0];

  return (
    <>
      <MobileSheetSurface
        testID="mobile-quick-prefs-sheet"
        title={t('settings.title')}
        icon="settings"
        closeId="mobile-quick-prefs-close"
        maxHeight="88%"
        close={close}
      >
        <Scroll
          style={{ flexShrink: 1 }}
          contentStyle={{ gap: 20, paddingTop: 4, paddingBottom: 14 }}
        >
          {/* 1. Cloud Account & Quota */}
          <SettingsCardGroup title={tr('云端账号与配额', 'Cloud Account & Quota')}>
            <If
              when={acct()}
              else={
                <View style={{ gap: 12 }}>
                  <View style={{ ...row, gap: 10 }}>
                    <StatusDot tone="idle" size={6} />
                    <Text
                      style={{
                        flex: 1,
                        fontSize: 13,
                        color: colors().secondary,
                        lineHeight: 19,
                      }}
                    >
                      {tr(
                        '登录同一云端账号，随时跨网访问你的电脑与云端工作区。',
                        'Sign in with your cloud account to access your computers and cloud workspaces anywhere.',
                      )}
                    </Text>
                  </View>
                  <Action
                    primary
                    size="sm"
                    icon="users"
                    id="mobile-settings-go-login-btn"
                    text={tr('去登录云端账号', 'Sign In to Cloud Account')}
                    on={() => {
                      hapticSelection();
                      close();
                      onOpenNodes();
                    }}
                  />
                </View>
              }
            >
              {(account) => (
                <View style={{ gap: 14 }}>
                  <View style={{ ...row, gap: 10 }}>
                    <StatusDot tone="online" size={6.5} />
                    <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                      <View style={{ ...row, gap: 8 }}>
                        <Text
                          style={{
                            fontSize: 15,
                            fontWeight: 700,
                            color: colors().ink,
                            numberOfLines: 1,
                          }}
                        >
                          {account().username}
                        </Text>
                        <Text
                          style={{
                            fontSize: 11,
                            fontWeight: 600,
                            color: colors().secondary,
                            backgroundColor: colors().activeRow,
                            paddingHorizontal: 7,
                            paddingVertical: 2,
                            borderRadius: 6,
                          }}
                        >
                          {t(account().role === 'admin' ? 'account.admin' : 'account.member')}
                        </Text>
                      </View>
                      <Text
                        style={{
                          fontFamily: monoFont(),
                          fontSize: 11.5,
                          color: colors().muted,
                          numberOfLines: 1,
                        }}
                      >
                        {w.origin()}
                      </Text>
                    </View>
                  </View>

                  <View style={{ gap: 7 }}>
                    <View style={{ ...row, justifyContent: 'space-between' }}>
                      <Text style={{ fontSize: 12, fontWeight: 500, color: colors().secondary }}>
                        {t('account.usage')}
                      </Text>
                      <Text
                        style={{
                          fontFamily: monoFont(),
                          fontSize: 11.5,
                          color: colors().ink,
                          fontVariant: ['tabular-nums'],
                        }}
                      >
                        {(w.usage()?.daily_used_tokens ?? '—') +
                          ' / ' +
                          (quota() ?? t('common.unlimited'))}
                      </Text>
                    </View>
                    <View
                      style={{
                        height: 6,
                        borderRadius: 3,
                        backgroundColor: colors().lineStrong,
                        overflow: 'hidden',
                      }}
                    >
                      <View
                        style={{
                          height: 6,
                          borderRadius: 3,
                          width: `${quotaPct()}%`,
                          backgroundColor: quotaPct() >= 85 ? colors().amber : colors().agentGlow,
                        }}
                      />
                    </View>
                  </View>

                  <View style={{ ...wrap, gap: 8 }}>
                    <Action
                      size="xs"
                      variant="subtle"
                      icon="refresh"
                      id="mobile-settings-refresh-account"
                      text={t('account.refreshHub')}
                      on={() => {
                        hapticSelection();
                        void w.run(() => w.refreshAccount());
                      }}
                    />
                    <Action
                      size="xs"
                      danger
                      id="mobile-settings-signout"
                      text={t('account.signOut')}
                      on={() => {
                        hapticSelection();
                        close();
                        void w.run(() => w.logout());
                      }}
                    />
                  </View>
                </View>
              )}
            </If>
          </SettingsCardGroup>

          {/* 2. Appearance & Theme */}
          <SettingsCardGroup title={tr('外观与配色', 'Appearance & Theme')}>
            <View style={{ gap: 8 }}>
              <Text style={{ fontSize: 12, fontWeight: 500, color: colors().secondary }}>
                {t('appearance.modeSection')}
              </Text>
              <Segments
                size="sm"
                items={['dark', 'light', 'system']}
                labels={{
                  dark: t('theme.dark'),
                  light: t('theme.light'),
                  system: t('theme.system'),
                }}
                value={scheme() === 'soft-dark' ? 'dark' : scheme()}
                set={(v) => {
                  hapticSelection();
                  appearance(v as Scheme);
                }}
              />
            </View>

            <View style={{ height: 1, backgroundColor: colors().line }} />

            <View style={{ gap: 12 }}>
              <View
                role="button"
                testID="mobile-theme-picker-toggle"
                accessibilityLabel={tr('更换主题', 'Change Theme')}
                onPress={() => {
                  hapticSelection();
                  themesExpanded.update((v) => !v);
                }}
                activeStyle={PRESS_SCALE}
                style={{
                  ...row,
                  justifyContent: 'space-between',
                  paddingVertical: 2,
                  cursor: 'pointer',
                }}
              >
                <View style={{ ...row, flex: 1, minWidth: 0, gap: 10 }}>
                  <View style={{ ...row, gap: 4 }}>
                    <View
                      style={{
                        width: 10,
                        height: 10,
                        borderRadius: 5,
                        backgroundColor: currentTheme().swatches[1],
                        borderWidth: 1,
                        borderColor: colors().lineStrong,
                      }}
                    />
                    <View
                      style={{
                        width: 10,
                        height: 10,
                        borderRadius: 5,
                        backgroundColor: currentTheme().swatches[2],
                        borderWidth: 1,
                        borderColor: colors().lineStrong,
                      }}
                    />
                  </View>
                  <Text
                    style={{
                      fontSize: 13.5,
                      fontWeight: 600,
                      color: colors().ink,
                      numberOfLines: 1,
                    }}
                  >
                    {currentTheme().name}
                  </Text>
                </View>
                <View style={{ ...row, gap: 4 }}>
                  <Text style={{ fontSize: 12.5, fontWeight: 500, color: colors().secondary }}>
                    {tr('更换主题', 'Change Theme')}
                  </Text>
                  <Icon
                    name={themesExpanded() ? 'chevronUp' : 'chevronDown'}
                    size={13}
                    color={colors().muted}
                  />
                </View>
              </View>

              <If when={themesExpanded()}>
                <View style={{ ...wrap, gap: 8, paddingTop: 2 }}>
                  <Each of={THEMES} key={(th) => th.id}>
                    {(theme) => (
                      <Action
                        size="xs"
                        variant="subtle"
                        active={themePresetId() === theme().id}
                        id={'mobile-theme-' + theme().id}
                        text={theme().name}
                        on={() => {
                          hapticSelection();
                          applyThemePreset(theme().id);
                        }}
                      />
                    )}
                  </Each>
                </View>
              </If>
            </View>
          </SettingsCardGroup>

          {/* 3. Language */}
          <SettingsCardGroup title={t('settings.language')}>
            <View style={{ ...row, gap: 10 }}>
              <Action
                size="sm"
                variant="subtle"
                active={appLocale() === 'zh-CN'}
                id="mobile-lang-zh"
                text="简体中文"
                on={() => {
                  hapticSelection();
                  setAppLocale('zh-CN');
                }}
              />
              <Action
                size="sm"
                variant="subtle"
                active={appLocale() === 'en'}
                id="mobile-lang-en"
                text="English"
                on={() => {
                  hapticSelection();
                  setAppLocale('en');
                }}
              />
            </View>
          </SettingsCardGroup>

          {/* 4. Remote Computer Power */}
          <SettingsCardGroup title={tr('远程电脑电源', 'Remote Computer Power')}>
            <Flag
              id="mobile-keep-awake"
              text={t('general.keepAwake')}
              desc={t('general.keepAwakeHint')}
              checked={w.v7Settings().general.keep_awake}
              set={(keep_awake) => {
                hapticSelection();
                void w.patchV7Settings({ general: { keep_awake } });
              }}
            />
          </SettingsCardGroup>

          {/* 5. Manual & LAN Direct Connection */}
          <SettingsCardGroup title={tr('手动与局域网直连', 'Manual & LAN Direct')}>
            <View style={{ ...row, gap: 12 }}>
              <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                <Text style={{ fontSize: 13.5, fontWeight: 600, color: colors().ink }}>
                  {tr('无服务器局域网扫码 / 配对码', 'Serverless LAN QR / PIN Pairing')}
                </Text>
                <Text style={{ fontSize: 12, color: colors().muted, lineHeight: 17 }}>
                  {tr(
                    '在同一局域网或 Tailscale 下直接绑定桌面电脑，无需中转服务器。',
                    'Pair directly with a desktop over LAN or Tailscale without a cloud relay.',
                  )}
                </Text>
              </View>
              <Action
                size="xs"
                variant="subtle"
                icon="qrCode"
                id="mobile-settings-pair-btn"
                text={tr('配对', 'Pair')}
                on={() => {
                  hapticSelection();
                  pairOpen.set(true);
                }}
              />
            </View>
          </SettingsCardGroup>
        </Scroll>
      </MobileSheetSurface>

      <If when={pairOpen()}>
        <MobilePairingSheet w={w} close={() => pairOpen.set(false)} />
      </If>
    </>
  );
}
