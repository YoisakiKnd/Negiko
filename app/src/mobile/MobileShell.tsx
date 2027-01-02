import { cleanup, Scroll, signal, Text, View } from 'nsh';
import {
  BackHandler,
  Icon as MobileTabIcon,
  TabBar,
  isAvailable as mobileAvailable,
  type TabBarItem,
} from 'nsh/mobile';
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
import { Icon, type Glyph } from '../components/icons';
import { Action, Segments, row, wrap } from '../components/kit';
import { useTitleBar } from '../components/Chrome';
import { StatusDot } from '../design/Primitives';
import { EASE_OUT_QUINT, MOTION_FAST, PRESS_SCALE } from '../design/motion';
import { MobileSheetSurface } from './MobileSheetSurface';
import { MobileInboxTab, collectPendingApprovals } from './MobileInboxTab';
import { MobileBotsTab } from './MobileBotsTab';
import { MobileStudioTab } from './MobileStudioTab';
import { MobileNodesTab } from './MobileNodesTab';
import { hapticSelection } from './haptics';

type MobileTabId = 'inbox' | 'bots' | 'studio' | 'nodes';

const TAB_ORDER: readonly MobileTabId[] = ['inbox', 'bots', 'studio', 'nodes'];

function MobileQuickPrefsSheet(props: { w: Workspace; close: () => void; onOpenNodes: () => void }) {
  const { w, close, onOpenNodes } = props;
  const acct = () => w.account();
  return (
    <MobileSheetSurface
      testID="mobile-quick-prefs-sheet"
      title={t('settings.title')}
      icon="settings"
      closeId="mobile-quick-prefs-close"
      maxHeight="74%"
      close={close}
    >
      <Scroll style={{ flexShrink: 1 }} contentStyle={{ gap: 14, paddingBottom: 6 }}>
        <View style={{ gap: 8 }}>
          <Text style={{ fontSize: 11.5, fontWeight: 600, color: colors().muted }}>
            {t('appearance.modeSection')}
          </Text>
          <Segments
            size="xs"
            items={['dark', 'light', 'system']}
            labels={{ dark: t('theme.dark'), light: t('theme.light'), system: t('theme.system') }}
            value={scheme() === 'soft-dark' ? 'dark' : scheme()}
            set={(v) => {
              hapticSelection();
              appearance(v as Scheme);
            }}
          />
        </View>
        <View style={{ gap: 8 }}>
          <Text style={{ fontSize: 11.5, fontWeight: 600, color: colors().muted }}>
            {t('settings.appearance')}
          </Text>
          <View style={{ ...wrap, gap: 6 }}>
            <Each of={THEMES.slice(0, 6)} key={(th) => th.id}>
              {(theme) => (
                <Action
                  size="xs"
                  variant="subtle"
                  active={themePresetId() === theme().id}
                  text={theme().name}
                  on={() => {
                    hapticSelection();
                    applyThemePreset(theme().id);
                  }}
                />
              )}
            </Each>
          </View>
        </View>
        <View style={{ gap: 8 }}>
          <Text style={{ fontSize: 11.5, fontWeight: 600, color: colors().muted }}>
            {t('settings.language')}
          </Text>
          <View style={{ ...row, gap: 6 }}>
            <Action
              size="xs"
              variant="subtle"
              active={appLocale() === 'zh-CN'}
              text="简体中文"
              on={() => {
                hapticSelection();
                setAppLocale('zh-CN');
              }}
            />
            <Action
              size="xs"
              variant="subtle"
              active={appLocale() === 'en'}
              text="English"
              on={() => {
                hapticSelection();
                setAppLocale('en');
              }}
            />
          </View>
        </View>
        <View
          style={{
            ...row,
            paddingTop: 10,
            borderTopWidth: 1,
            borderColor: colors().line,
            gap: 8,
          }}
        >
          <StatusDot tone={acct() ? 'online' : 'idle'} size={5.5} />
          <Text style={{ flex: 1, fontSize: 12.5, color: colors().secondary, numberOfLines: 1 }}>
            {acct()
              ? `${acct()!.username} · ${w.origin()}`
              : t('mobile.hostsCount', { count: w.nodes.length })}
          </Text>
          <Action
            size="xs"
            variant="subtle"
            text={t('mobile.tabNodes')}
            on={() => {
              close();
              onOpenNodes();
            }}
          />
        </View>
      </Scroll>
    </MobileSheetSurface>
  );
}

export function MobileShell(props: { w: Workspace }) {
  const { w } = props;
  const tb = useTitleBar();
  const prefsOpen = signal(false);

  let unsubBack: (() => void) | undefined;
  try {
    unsubBack = BackHandler.on('press', () => {
      if (prefsOpen()) {
        prefsOpen.set(false);
        return true;
      }
      if (w.activeRoom()) {
        w.activeRoom.set(null);
        return true;
      }
      if (w.mobileTab() === 'bots' && w.mobileBotOpen()) {
        w.mobileBotOpen.set(false);
        return true;
      }
      if (w.mobileTab() === 'studio' && w.mobileStudioPaneId()) {
        w.mobileStudioPaneId.set(null);
        return true;
      }
      if (w.mobileTab() !== 'inbox') {
        w.mobileTab.set('inbox');
        return true;
      }
      return false;
    });
  } catch {
    /* BackHandler unavailable on non-Android hosts */
  }
  cleanup(() => {
    unsubBack?.();
  });

  const pendingCount = () => collectPendingApprovals(w).length;

  const selectTab = (tab: MobileTabId) => {
    if (w.mobileTab() !== tab) {
      hapticSelection();
      w.toasts.update((list) => list.filter((item) => item.tone !== 'success' || item.onAction));
      w.mobileTab.set(tab);
      if (tab === 'inbox') void w.refreshPendingApprovals();
    }
  };

  const tabIndex = () => {
    const idx = TAB_ORDER.indexOf(w.mobileTab());
    return idx >= 0 ? idx : 0;
  };

  const nativeItems = (): TabBarItem[] => [
    {
      title: t('mobile.tabInbox'),
      icon: <MobileTabIcon symbol="tray" />,
      selectedIcon: <MobileTabIcon symbol="tray.fill" />,
      badge: pendingCount() > 0 ? String(pendingCount()) : null,
    },
    {
      title: t('mobile.tabBots'),
      icon: <MobileTabIcon symbol="bubble.left.and.bubble.right" />,
      selectedIcon: <MobileTabIcon symbol="bubble.left.and.bubble.right.fill" />,
    },
    {
      title: t('mobile.tabStudio'),
      icon: <MobileTabIcon symbol="terminal" />,
      selectedIcon: <MobileTabIcon symbol="terminal.fill" />,
    },
    {
      title: t('mobile.tabNodes'),
      icon: <MobileTabIcon symbol="desktopcomputer" />,
      selectedIcon: <MobileTabIcon symbol="desktopcomputer" />,
    },
  ];

  const tabs: { id: MobileTabId; testID: string; icon: Glyph; labelKey: import('../i18n').MessageKey }[] = [
    { id: 'inbox', testID: 'mobile-tab-inbox', icon: 'inbox', labelKey: 'mobile.tabInbox' },
    { id: 'bots', testID: 'mobile-tab-bots', icon: 'bot', labelKey: 'mobile.tabBots' },
    { id: 'studio', testID: 'mobile-tab-studio', icon: 'terminal', labelKey: 'mobile.tabStudio' },
    { id: 'nodes', testID: 'mobile-tab-nodes', icon: 'server', labelKey: 'mobile.tabNodes' },
  ];

  const activeHostLabel = () => {
    const host = w.activeMobileHost();
    if (host) return host.display_name;
    const paired = w.pairedMobileCred();
    if (paired) return paired.node_display_name;
    return t('mobile.noHostSelected');
  };

  const activeStudioPane = () => {
    const id = w.mobileStudioPaneId();
    if (!id) return null;
    return w.studio.panes().find((p) => p.id === id) ?? null;
  };

  const isBotDetail = () =>
    w.mobileTab() === 'bots' &&
    (Boolean(w.activeRoom()) || (w.mobileBotOpen() && Boolean(w.selected())));

  const isStudioDetail = () => w.mobileTab() === 'studio' && Boolean(activeStudioPane());

  const isDetailView = () => isBotDetail() || isStudioDetail();

  const isImmersivePty = () => isStudioDetail() && activeStudioPane()?.kind === 'pty';

  const shellBg = () => (isImmersivePty() ? colors().terminalBg : colors().canvas);

  const pageTitle = () => {
    const tab = w.mobileTab();
    if (tab === 'inbox') return t('mobile.inboxTitle');
    if (tab === 'bots') return t('mobile.tabBots');
    if (tab === 'studio') return t('mobile.tabStudio');
    return t('mobile.hostsTitle');
  };

  return (
    <View
      testID="mobile-shell"
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        backgroundColor: shellBg(),
        paddingTop: 'env(safe-area-inset-top)',
        paddingBottom: 'env(safe-area-inset-bottom)',
      }}
    >
      {/* Borderless M-A1 Header: Primary Large Title vs Compact Detail Micro-Bar */}
      <If
        when={!isDetailView()}
        else={
          <View
            desktop={{ windowDrag: true }}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              height: 28,
              paddingLeft: Math.max(14, (tb().left || 0) + 10),
              paddingRight: Math.max(10, (tb().right || 0) + 8),
              backgroundColor: shellBg(),
            }}
          >
            <View
              role="button"
              testID="mobile-host-pill"
              accessibilityLabel={activeHostLabel()}
              onPress={() => selectTab('nodes')}
              activeStyle={PRESS_SCALE}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 5,
                paddingVertical: 2,
                cursor: 'pointer',
              }}
            >
              <StatusDot tone={w.nodes.length > 0 ? 'online' : 'idle'} size={5} />
              <Text
                style={{
                  fontSize: 11.5,
                  color: colors().muted,
                  numberOfLines: 1,
                  fontSmoothing: 'antialiased',
                }}
              >
                {activeHostLabel()}
              </Text>
              <Icon name="chevronDown" size={10} color={colors().muted} />
            </View>
            <View
              role="button"
              testID="mobile-quick-prefs-btn"
              accessibilityLabel={t('nav.settings')}
              onPress={() => {
                hapticSelection();
                prefsOpen.set(true);
              }}
              activeStyle={PRESS_SCALE}
              style={{
                width: 26,
                height: 26,
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <Icon name="settings" size={14} color={colors().muted} />
            </View>
          </View>
        }
      >
        <View
          desktop={{ windowDrag: true }}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingTop: 8,
            paddingBottom: 6,
            paddingLeft: Math.max(18, (tb().left || 0) + 12),
            paddingRight: Math.max(14, (tb().right || 0) + 10),
            backgroundColor: colors().canvas,
            gap: 10,
          }}
        >
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text
              style={{
                fontSize: 20,
                fontWeight: 700,
                letterSpacing: -0.3,
                color: colors().ink,
                numberOfLines: 1,
                fontSmoothing: 'antialiased',
              }}
            >
              {pageTitle()}
            </Text>
            <View
              role="button"
              testID="mobile-host-pill"
              accessibilityLabel={activeHostLabel()}
              onPress={() => selectTab('nodes')}
              activeStyle={PRESS_SCALE}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                alignSelf: 'flex-start',
                gap: 6,
                paddingVertical: 1,
                cursor: 'pointer',
              }}
            >
              <StatusDot tone={w.nodes.length > 0 ? 'online' : 'idle'} size={5.5} />
              <Text
                style={{
                  fontSize: 12,
                  color: colors().secondary,
                  numberOfLines: 1,
                  fontVariant: ['tabular-nums'],
                  fontSmoothing: 'antialiased',
                }}
              >
                {`${activeHostLabel()} · ${t('mobile.hostsCount', { count: w.nodes.length })}`}
              </Text>
              <Icon name="chevronDown" size={11} color={colors().muted} />
            </View>
          </View>
          <View
            role="button"
            testID="mobile-quick-prefs-btn"
            accessibilityLabel={t('nav.settings')}
            onPress={() => {
              hapticSelection();
              prefsOpen.set(true);
            }}
            activeStyle={PRESS_SCALE}
            style={{
              width: 32,
              height: 32,
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
            }}
          >
            <Icon name="settings" size={16} color={colors().secondary} />
          </View>
        </View>
      </If>

      <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
        <If when={w.mobileTab() === 'inbox'}>
          <MobileInboxTab w={w} />
        </If>
        <If when={w.mobileTab() === 'bots'}>
          <MobileBotsTab w={w} />
        </If>
        <If when={w.mobileTab() === 'studio'}>
          <MobileStudioTab w={w} />
        </If>
        <If when={w.mobileTab() === 'nodes'}>
          <MobileNodesTab w={w} />
        </If>
      </View>

      <If when={mobileAvailable}>
        <TabBar
          testID="mobile-native-tabbar"
          hidden
          items={nativeItems()}
          selectedIndex={tabIndex()}
          onChange={(e) => {
            const next = TAB_ORDER[e.index];
            if (next) selectTab(next);
          }}
        />
      </If>

      {/* A1 Floating Smoked-Glass Capsule Bottom Dock */}
      <View
        style={{
          paddingHorizontal: 22,
          paddingTop: 4,
          paddingBottom: 6,
          backgroundColor: shellBg(),
          alignItems: 'center',
        }}
      >
        <View
          testID="mobile-tab-bar"
          style={{
            width: '100%',
            maxWidth: 312,
            height: 50,
            borderRadius: 25,
            borderCurve: 'continuous',
            padding: 4,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 2,
            backgroundColor: isLightMode() ? '#FFFFFFDE' : '#181A20D9',
            backdropFilter: 'blur(24px)',
            borderWidth: 1,
            borderColor: colors().lineStrong,
            boxShadow: colors().shadowMd,
          }}
        >
          <Each of={tabs} key={(item) => item.id}>
            {(tab) => {
              const active = () => w.mobileTab() === tab().id;
              const showBadge = () => tab().id === 'inbox' && pendingCount() > 0;
              return (
                <View
                  role="button"
                  testID={tab().testID}
                  accessibilityLabel={t(tab().labelKey)}
                  onPress={() => selectTab(tab().id)}
                  activeStyle={PRESS_SCALE}
                  style={{
                    flex: 1,
                    height: 42,
                    borderRadius: 21,
                    borderCurve: 'continuous',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 2,
                    backgroundColor: active() ? colors().activeRow : 'transparent',
                    cursor: 'pointer',
                    transitionProperty: 'colors, opacity, transform',
                    transitionDuration: MOTION_FAST,
                    transitionTimingFunction: EASE_OUT_QUINT,
                  }}
                >
                  <View style={{ position: 'relative', alignItems: 'center', justifyContent: 'center' }}>
                    <Icon
                      name={tab().icon}
                      size={15}
                      strokeWidth={active() ? 1.85 : 1.5}
                      color={active() ? colors().ink : colors().muted}
                    />
                    <If when={showBadge()}>
                      <View
                        testID="mobile-inbox-badge"
                        style={{
                          position: 'absolute',
                          top: -1,
                          right: -4,
                          width: 5.5,
                          height: 5.5,
                          borderRadius: 3,
                          backgroundColor: colors().amber,
                        }}
                      />
                    </If>
                  </View>
                  <Text
                    style={{
                      fontSize: 10,
                      fontWeight: active() ? 600 : 500,
                      color: active() ? colors().ink : colors().muted,
                      fontSmoothing: 'antialiased',
                    }}
                  >
                    {t(tab().labelKey)}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>
      </View>

      <If when={prefsOpen()}>
        <MobileQuickPrefsSheet
          w={w}
          close={() => prefsOpen.set(false)}
          onOpenNodes={() => selectTab('nodes')}
        />
      </If>
    </View>
  );
}
