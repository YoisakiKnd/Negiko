import { signal, Text, View, type JSX } from 'nsh';
import { Popover } from 'nsh/base';
import { currentWindow, titleBar as desktopTitleBar } from 'nsh/desktop';
import { colors } from '../theme';
import { t, tConnectionStatus } from '../i18n';
import type { Workspace } from '../workspace';
import { Action, PillSwitch, card, row } from './kit';
import { Icon, type Glyph } from './icons';
import { StatusDot } from '../design/Primitives';

export function useTitleBar() {
  let win: ReturnType<typeof currentWindow> | null = null;
  try {
    win = currentWindow();
  } catch {
    win = null;
  }
  return () => {
    try {
      return win ? win.titleBar() : desktopTitleBar();
    } catch {
      return { height: 0, left: 0, right: 0 };
    }
  };
}

function ModeTab(props: {
  id: string;
  label: string;
  icon: Glyph;
  active: boolean;
  on: () => void;
  badge?: number;
}) {
  return (
    <View
      role="button"
      testID={props.id}
      accessibilityLabel={props.label}
      onPress={props.on}
      hoverStyle={props.active ? undefined : { backgroundColor: colors().hover }}
      style={{
        ...row,
        gap: 6,
        height: 24,
        paddingHorizontal: 9,
        borderRadius: 6,
        borderCurve: 'continuous',
        backgroundColor: props.active ? colors().activeRow : 'transparent',
        cursor: 'pointer',
      }}
    >
      <Icon name={props.icon} size={13} color={props.active ? colors().ink : colors().muted} />
      <Text
        style={{
          fontSize: 12,
          fontWeight: props.active ? 600 : 500,
          color: props.active ? colors().ink : colors().muted,
          fontSmoothing: 'antialiased',
        }}
      >
        {props.label}
      </Text>
      <If when={(props.badge ?? 0) > 0}>
          <View
            testID="app-mode-ai-badge"
            style={{
              minWidth: 15,
              height: 15,
              paddingHorizontal: 4,
              borderRadius: 8,
              backgroundColor: colors().soft,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Text style={{ fontSize: 10, fontWeight: 600, color: colors().agentGlow, fontVariant: ['tabular-nums'] }}>
              {String(props.badge)}
            </Text>
          </View>
      </If>
    </View>
  );
}

/** Top-left switch between the daily terminal and the AI workbench: two quiet tabs, no boxed pill. */
export function AppModeSwitch(props: { w: Workspace }) {
  const { w } = props;
  const isTerm = () => w.appMode() === 'terminal';
  return (
    <View testID="app-mode-switcher" style={{ ...row, gap: 2, flexShrink: 0 }}>
      <ModeTab
        id="app-mode-terminal"
        label={t('appMode.terminal')}
        icon="terminal"
        active={isTerm()}
        on={() => w.setAppMode('terminal')}
      />
      <ModeTab
        id="app-mode-ai"
        label={t('appMode.ai')}
        icon="sparkles"
        active={!isTerm()}
        badge={w.runningAgentsCount()}
        on={() => w.setAppMode('ai')}
      />
    </View>
  );
}

export function ModeSwitch(props: { w: Workspace }) {
  const { w } = props;
  return (
    <View style={{ ...row, gap: 2 }}>
      <ModeTab
        id="Bot"
        label={t('nav.bot')}
        icon="bot"
        active={w.view() === 'Bot'}
        on={() => w.setAiView('Bot')}
      />
      <ModeTab
        id="Studio"
        label={t('nav.studio')}
        icon="studio"
        active={w.view() === 'Studio'}
        on={() => w.setAiView('Studio')}
      />
    </View>
  );
}

export function SidebarHeader(props: { w: Workspace }) {
  return (
    <View
      style={{
        ...row,
        height: 38,
        paddingHorizontal: 10,
        borderBottomWidth: 1,
        borderColor: colors().line,
        gap: 8,
      }}
    >
      <ModeSwitch w={props.w} />
      <View style={{ flex: 1 }} />
    </View>
  );
}

export function CompactNavPrefix(props: { w: Workspace }) {
  const { w } = props;
  return (
    <View
      style={{
        ...row,
        gap: 6,
      }}
    >
      <ModeSwitch w={w} />
      <Action
        size="xs"
        compact
        icon="settings"
        id="Settings"
        text={t('nav.settings')}
        on={() => w.openSettings(w.host && !w.account() ? 'Providers' : 'Account')}
      />
      <View style={{ ...row, gap: 4 }}>
        <View
          style={{
            width: 6,
            height: 6,
            borderRadius: 3,
            backgroundColor: w.link.status() === 'Online' ? colors().jade : colors().muted,
          }}
        />
        <Text
          testID="connection-status"
          style={{
            fontSize: 11,
            color: w.link.status() === 'Online' ? colors().secondary : colors().muted,
            fontSmoothing: 'antialiased',
          }}
        >
          {tConnectionStatus(w.link.status())}
        </Text>
      </View>
    </View>
  );
}

export function SidebarFooter(props: {
  w: Workspace;
  machineSummary?: string;
  onMachines?: () => void;
  quotaSlot?: JSX.Element;
}) {
  const { w } = props;
  const connMenuOpen = signal(false);
  const quotaLabel = () => {
    const u = w.usage();
    if (!u) return '';
    if (u.remaining_percent != null) return Math.round(u.remaining_percent) + '%';
    return '∞';
  };
  const savedTotal = () => {
    const s = w.tokenSavings();
    return s ? s.saved_tool_tokens + s.lazy_schema_saved_tokens : 0;
  };
  const savedLabel = () => {
    const n = savedTotal();
    const formatted =
      n >= 1_000_000
        ? (n / 1_000_000).toFixed(1) + 'M'
        : n >= 1_000
          ? (n / 1_000).toFixed(1) + 'k'
          : String(n);
    return t('toksave.pill', { count: formatted });
  };

  return (
    <View
      style={{
        height: 36,
        paddingHorizontal: 10,
        borderTopWidth: 1,
        borderColor: colors().line,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 3,
        flexShrink: 0,
      }}
    >
      {/* Left compact monochrome utility icon buttons + compact quota pill */}
      <If when={props.quotaSlot}>{props.quotaSlot}</If>
      <View
        role="button"
        testID="Settings"
        accessibilityLabel={t('nav.settings')}
        onPress={() => w.openSettings(w.host && !w.account() ? 'Providers' : 'Account')}
        hoverStyle={{ backgroundColor: colors().hover }}
        style={{
          width: 26,
          height: 26,
          borderRadius: 6,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: w.settings() ? colors().activeRow : 'transparent',
          cursor: 'pointer',
          flexShrink: 0,
        }}
      >
        <Icon name="settings" size={13.5} color={w.settings() ? colors().ink : colors().secondary} />
      </View>
      <If when={savedTotal() > 0}>
        <View
          role="button"
          testID="sidebar-toksave-pill"
          accessibilityLabel={savedLabel()}
          onPress={() => w.openSettings('Token Saver')}
          hoverStyle={{ backgroundColor: colors().hover }}
          style={{
            paddingHorizontal: 5,
            paddingVertical: 2,
            borderRadius: 5,
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          <Text
            style={{
              fontSize: 10.5,
              fontWeight: 500,
              color: colors().jade,
              fontVariant: ['tabular-nums'],
            }}
          >
            {savedLabel()}
          </Text>
        </View>
      </If>

      <View style={{ flex: 1 }} />

      {/* Right compact quota badge, machines pill & unified connection menu */}
      <If when={w.mode() === 'Cloud' && w.usage()}>
        <View
          testID="account-quota-pill"
          style={{
            ...row,
            gap: 3,
            paddingHorizontal: 4,
            paddingVertical: 2,
            borderRadius: 5,
            flexShrink: 0,
          }}
        >
          <Text
            style={{
              fontSize: 10.5,
              fontWeight: 600,
              fontVariant: ['tabular-nums'],
              color: (w.usage()?.remaining_percent ?? 100) < 15 ? colors().amber : colors().jade,
            }}
          >
            {quotaLabel()}
          </Text>
          <Text style={{ fontSize: 10, color: colors().muted, fontVariant: ['tabular-nums'] }}>
            {(w.usage()?.online_nodes ?? 0) + 'N'}
          </Text>
        </View>
      </If>
      <If when={props.machineSummary && props.onMachines}>
        <View
          role="button"
          testID="Machines"
          accessibilityLabel={t('nav.machines')}
          onPress={() => props.onMachines?.()}
          hoverStyle={{ backgroundColor: colors().hover }}
          style={{
            ...row,
            height: 24,
            paddingHorizontal: 5,
            gap: 3,
            borderRadius: 5,
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          <Icon name="cpu" size={12} color={colors().muted} />
          <Text
            style={{
              fontSize: 10.5,
              color: colors().muted,
              fontVariant: ['tabular-nums'],
              numberOfLines: 1,
            }}
          >
            {String(w.nodes.length)}
          </Text>
        </View>
      </If>
      <Popover
        open={connMenuOpen()}
        onOpenChange={(e) => connMenuOpen.set(e.open)}
        placement="top"
        popupStyle={{
          ...card,
          width: 242,
          padding: 8,
          gap: 8,
          borderColor: colors().lineStrong,
          boxShadow: colors().shadowMd,
        }}
        trigger={
          <View
            role="button"
            testID="footer-connection-menu-btn"
            accessibilityLabel={tConnectionStatus(w.link.status())}
            onPress={() => connMenuOpen.update((v) => !v)}
            hoverStyle={{ backgroundColor: colors().hover }}
            style={{
              ...row,
              height: 24,
              paddingHorizontal: 6,
              gap: 4,
              borderRadius: 6,
              borderCurve: 'continuous',
              backgroundColor: connMenuOpen() ? colors().activeRow : 'transparent',
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <StatusDot
              tone={
                w.isThisMachineConnectedToCloud() || w.link.status() === 'Online'
                  ? 'online'
                  : 'idle'
              }
              size={5}
            />
            <Text
              testID="connection-status"
              style={{
                fontSize: 11,
                fontWeight: 400,
                color: colors().secondary,
                fontSmoothing: 'antialiased',
              }}
            >
              {tConnectionStatus(w.link.status())}
            </Text>
          </View>
        }
      >
        <View testID="footer-connection-menu" style={{ gap: 8 }}>
          {/* Account & cloud sharing status */}
          <View style={{ gap: 4, paddingHorizontal: 4 }}>
            <View style={{ ...row, gap: 6 }}>
              <StatusDot
                tone={w.account() && w.cloud.status() === 'Online' ? 'online' : 'idle'}
                size={5.5}
              />
              <Text
                style={{
                  flex: 1,
                  fontSize: 12,
                  fontWeight: 600,
                  color: colors().ink,
                  numberOfLines: 1,
                }}
              >
                {w.account() ? w.account()!.username : t('footerConn.notSignedIn')}
              </Text>
            </View>
            <If when={w.account()}>
              <Text style={{ fontSize: 11, color: colors().muted, numberOfLines: 1 }}>
                {w.origin()}
              </Text>
            </If>
          </View>

          <If when={w.hasLocalHost() && w.account()}>
            <View
              style={{
                ...row,
                paddingHorizontal: 6,
                paddingVertical: 6,
                borderRadius: 7,
                backgroundColor: colors().subtle,
                gap: 8,
              }}
            >
              <Text style={{ flex: 1, fontSize: 11.5, color: colors().ink }}>
                {t('footerConn.allowRemoteThisMac')}
              </Text>
              <PillSwitch
                id="footer-remote-access-switch"
                label={t('footerConn.allowRemoteThisMac')}
                checked={w.isThisMachineConnectedToCloud()}
                set={(next) => void w.run(() => w.setThisMachineCloudAccess(next))}
              />
            </View>
          </If>

          {/* Roster scope selector (collapsed low-frequency Local vs Cloud switch) */}
          <View style={{ gap: 2, borderTopWidth: 1, borderColor: colors().line, paddingTop: 6 }}>
            <If when={w.host}>
              <View
                role="button"
                testID="Local"
                accessibilityLabel={t('footerConn.localRoster')}
                onPress={() => {
                  connMenuOpen.set(false);
                  if (w.mode() !== 'Local') void w.run(() => w.switchMode('Local'));
                }}
                hoverStyle={{ backgroundColor: colors().hover }}
                style={{
                  ...row,
                  height: 26,
                  paddingHorizontal: 7,
                  borderRadius: 6,
                  gap: 6,
                  backgroundColor: w.mode() === 'Local' ? colors().activeRow : 'transparent',
                  cursor: 'pointer',
                }}
              >
                <Icon name="cpu" size={12} color={w.mode() === 'Local' ? colors().ink : colors().muted} />
                <Text
                  style={{
                    flex: 1,
                    fontSize: 12,
                    fontWeight: w.mode() === 'Local' ? 600 : 400,
                    color: w.mode() === 'Local' ? colors().ink : colors().secondary,
                  }}
                >
                  {t('footerConn.localRoster')}
                </Text>
                <If when={w.mode() === 'Local'}>
                  <Icon name="check" size={11.5} color={colors().ink} />
                </If>
              </View>
            </If>
            <View
              role="button"
              testID="Cloud"
              accessibilityLabel={t('footerConn.cloudRoster')}
              onPress={() => {
                connMenuOpen.set(false);
                if (!w.account()) w.openSettings('Account');
                else if (w.mode() !== 'Cloud') void w.run(() => w.switchMode('Cloud'));
              }}
              hoverStyle={{ backgroundColor: colors().hover }}
              style={{
                ...row,
                height: 26,
                paddingHorizontal: 7,
                borderRadius: 6,
                gap: 6,
                backgroundColor: w.mode() === 'Cloud' ? colors().activeRow : 'transparent',
                cursor: 'pointer',
              }}
            >
              <Icon name="cloud" size={12} color={w.mode() === 'Cloud' ? colors().ink : colors().muted} />
              <Text
                style={{
                  flex: 1,
                  fontSize: 12,
                  fontWeight: w.mode() === 'Cloud' ? 600 : 400,
                  color: w.mode() === 'Cloud' ? colors().ink : colors().secondary,
                }}
              >
                {t('footerConn.cloudRoster')}
              </Text>
              <If when={w.mode() === 'Cloud'}>
                <Icon name="check" size={11.5} color={colors().ink} />
              </If>
            </View>
          </View>

          <View style={{ borderTopWidth: 1, borderColor: colors().line, paddingTop: 6 }}>
            <Action
              size="xs"
              variant="ghost"
              icon="settings"
              id="footer-open-account-settings"
              text={t('footerConn.openAccountSettings')}
              on={() => {
                connMenuOpen.set(false);
                w.openSettings('Account');
              }}
            />
          </View>
        </View>
      </Popover>
    </View>
  );
}
