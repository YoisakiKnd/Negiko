import { cleanup, Text, View } from 'nsh';
import {
  BackHandler,
  Icon as MobileTabIcon,
  TabBar,
  isAvailable as mobileAvailable,
  type TabBarItem,
} from 'nsh/mobile';
import { colors } from '../theme';
import { t } from '../i18n';
import type { Workspace } from '../workspace';
import { Icon, type Glyph } from '../components/icons';
import { MobileInboxTab, collectPendingApprovals } from './MobileInboxTab';
import { MobileBotsTab } from './MobileBotsTab';
import { MobileStudioTab } from './MobileStudioTab';
import { MobileNodesTab } from './MobileNodesTab';
import { hapticSelection } from './haptics';

type MobileTabId = 'inbox' | 'bots' | 'studio' | 'nodes';

const TAB_ORDER: readonly MobileTabId[] = ['inbox', 'bots', 'studio', 'nodes'];

export function MobileShell(props: { w: Workspace }) {
  const { w } = props;

  // Register Android back button listener to pop active mobile subviews before exiting.
  let unsubBack: (() => void) | undefined;
  try {
    unsubBack = BackHandler.on('press', () => {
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
    if (host) {
      const icon = host.is_cloud_workspace || host.node_id === 'cloud-server' ? '☁️' : '💻';
      return `${icon} ${host.display_name}`;
    }
    const paired = w.pairedMobileCred();
    if (paired) return `💻 ${paired.node_display_name}`;
    return `💻 ${t('mobile.noHostSelected')}`;
  };

  return (
    <View
      testID="mobile-shell"
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        backgroundColor: colors().canvas,
        paddingTop: 'env(safe-area-inset-top)',
        paddingBottom: 'env(safe-area-inset-bottom)',
      }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          height: 36,
          paddingHorizontal: 14,
          borderBottomWidth: 1,
          borderColor: colors().line,
          backgroundColor: colors().sidebar,
        }}
      >
        <View
          role="button"
          testID="mobile-host-pill"
          accessibilityLabel={activeHostLabel()}
          onPress={() => selectTab('nodes')}
          activeStyle={{ opacity: 0.72 }}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            paddingHorizontal: 9,
            paddingVertical: 4,
            borderRadius: 999,
            backgroundColor: colors().soft,
            cursor: 'pointer',
          }}
        >
          <View
            style={{
              width: 6,
              height: 6,
              borderRadius: 3,
              backgroundColor: w.nodes.length > 0 ? colors().jade : colors().muted,
            }}
          />
          <Text
            style={{
              fontSize: 11.5,
              fontWeight: 600,
              color: colors().ink,
              numberOfLines: 1,
            }}
          >
            {activeHostLabel()}
          </Text>
          <Icon name="chevronDown" size={11} color={colors().secondary} />
        </View>
        <Text style={{ fontSize: 11, color: colors().muted }}>
          {t('mobile.hostsCount', { count: w.nodes.length })}
        </Text>
      </View>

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

      <View
        testID="mobile-tab-bar"
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          height: 56,
          backgroundColor: colors().sidebar,
          borderTopWidth: 1,
          borderColor: colors().line,
          paddingHorizontal: 6,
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
                activeStyle={{ opacity: 0.72 }}
                style={{
                  flex: 1,
                  height: 48,
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 3,
                  borderRadius: 10,
                  cursor: 'pointer',
                }}
              >
                <View style={{ position: 'relative', alignItems: 'center', justifyContent: 'center' }}>
                  <Icon
                    name={tab().icon}
                    size={19}
                    color={active() ? colors().accent : colors().secondary}
                  />
                  <If when={showBadge()}>
                    <View
                      testID="mobile-inbox-badge"
                      style={{
                        position: 'absolute',
                        top: -5,
                        right: -12,
                        minWidth: 16,
                        height: 16,
                        paddingHorizontal: 4,
                        borderRadius: 8,
                        backgroundColor: colors().danger,
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Text style={{ fontSize: 10, fontWeight: 700, color: '#FFFFFF' }}>
                        {String(pendingCount())}
                      </Text>
                    </View>
                  </If>
                </View>
                <Text
                  style={{
                    fontSize: 10.5,
                    fontWeight: active() ? 700 : 500,
                    color: active() ? colors().accent : colors().secondary,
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
  );
}
