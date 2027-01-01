import { Text, View } from 'nsh';
import { currentWindow } from 'nsh/desktop';
import { colors } from '../theme';
import { t, tConnectionStatus } from '../i18n';
import type { Workspace } from '../workspace';
import { Action, row } from './kit';
import { Icon, type Glyph } from './icons';

export function useTitleBar() {
  let win: ReturnType<typeof currentWindow> | null = null;
  try {
    win = currentWindow();
  } catch {
    win = null;
  }
  return () => {
    try {
      return win?.titleBar() ?? { height: 0, left: 0, right: 0 };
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
            backgroundColor: '#A78BFA33',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Text style={{ fontSize: 10, fontWeight: 600, color: '#C4B5FD', fontVariant: ['tabular-nums'] }}>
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
      <Action
        size="xs"
        compact
        icon="sparkles"
        id="open-quick-chat-btn"
        text={t('palette.cmd.quickChat')}
        active={props.w.quickChatOpen()}
        on={() => props.w.toggleQuickChat()}
      />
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
}) {
  const { w } = props;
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
        minHeight: 44,
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderTopWidth: 1,
        borderColor: colors().line,
        gap: 5,
      }}
    >
      <View style={{ ...row, gap: 5 }}>
        <Action
          size="xs"
          compact
          icon="settings"
          id="Settings"
          text={t('nav.settings')}
          on={() => w.openSettings(w.host && !w.account() ? 'Providers' : 'Account')}
        />
        <View
          style={{
            ...row,
            gap: 1,
            padding: 2,
            borderRadius: 7,
            borderCurve: 'continuous',
            backgroundColor: colors().subtle,
            borderWidth: 1,
            borderColor: colors().line,
          }}
        >
          <If when={w.host}>
            <View
              role="button"
              testID="Local"
              accessibilityLabel={t('nav.local')}
              onPress={() => {
                if (w.mode() !== 'Local') void w.run(() => w.switchMode('Local'));
              }}
              style={{
                paddingHorizontal: 6,
                paddingVertical: 3,
                borderRadius: 5,
                backgroundColor: w.mode() === 'Local' ? colors().activeRow : 'transparent',
                cursor: 'pointer',
              }}
            >
              <Text
                style={{
                  fontSize: 10.5,
                  fontWeight: w.mode() === 'Local' ? 600 : 500,
                  color: w.mode() === 'Local' ? colors().ink : colors().secondary,
                }}
              >
                {t('nav.local')}
              </Text>
            </View>
          </If>
          <View
            role="button"
            testID="Cloud"
            accessibilityLabel={t('nav.cloud')}
            onPress={() => {
              if (!w.account()) w.openSettings('Account');
              else if (w.mode() !== 'Cloud') void w.run(() => w.switchMode('Cloud'));
            }}
            style={{
              paddingHorizontal: 6,
              paddingVertical: 3,
              borderRadius: 5,
              backgroundColor: w.mode() === 'Cloud' ? colors().activeRow : 'transparent',
              cursor: 'pointer',
            }}
          >
            <Text
              style={{
                fontSize: 10.5,
                fontWeight: w.mode() === 'Cloud' ? 600 : 500,
                color: w.mode() === 'Cloud' ? colors().ink : colors().secondary,
              }}
            >
              {t('nav.cloud')}
            </Text>
          </View>
        </View>
        <If when={w.info()?.paired_id && w.info()?.node.security_mode !== 'local_only'}>
          <Action
            size="xs"
            danger
            compact
            icon="shield"
            id="Disconnect remote"
            text={t('nav.disconnectRemote')}
            on={() => void w.policy('local_only').catch((e) => w.fail(e))}
          />
        </If>
        <If when={w.mode() === 'Cloud' && w.usage()}>
          <View
            testID="account-quota-pill"
            style={{
              ...row,
              gap: 3,
              paddingHorizontal: 6,
              paddingVertical: 2,
              borderRadius: 6,
              backgroundColor: colors().subtle,
              borderWidth: 1,
              borderColor: colors().line,
            }}
          >
            <Text
              style={{
                fontSize: 10.5,
                fontWeight: 600,
                fontVariant: ['tabular-nums'],
                color:
                  (w.usage()?.remaining_percent ?? 100) < 15 ? colors().amber : colors().jade,
              }}
            >
              {quotaLabel()}
            </Text>
            <Text style={{ fontSize: 10, color: colors().muted, fontVariant: ['tabular-nums'] }}>
              {(w.usage()?.online_nodes ?? 0) + 'N'}
            </Text>
          </View>
        </If>
        <If when={savedTotal() > 0}>
          <View
            role="button"
            testID="sidebar-toksave-pill"
            accessibilityLabel={savedLabel()}
            onPress={() => w.openSettings('Token Saver')}
            hoverStyle={{ backgroundColor: colors().hover }}
            style={{
              ...row,
              paddingHorizontal: 6,
              paddingVertical: 2,
              borderRadius: 6,
              backgroundColor: colors().subtle,
              borderWidth: 1,
              borderColor: colors().line,
              cursor: 'pointer',
            }}
          >
            <Text
              style={{
                fontSize: 10,
                fontWeight: 600,
                color: colors().jade,
                fontVariant: ['tabular-nums'],
              }}
            >
              {savedLabel()}
            </Text>
          </View>
        </If>
        <View style={{ flex: 1 }} />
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
              fontWeight: 500,
              color: w.link.status() === 'Online' ? colors().secondary : colors().muted,
              fontSmoothing: 'antialiased',
            }}
          >
            {tConnectionStatus(w.link.status())}
          </Text>
        </View>
      </View>
      <If when={props.machineSummary && props.onMachines}>
        <View
          role="button"
          testID="Machines"
          accessibilityLabel={t('nav.machines')}
          onPress={() => props.onMachines?.()}
          hoverStyle={{ backgroundColor: colors().hover }}
          style={{
            ...row,
            gap: 5,
            paddingHorizontal: 6,
            paddingVertical: 3,
            borderRadius: 6,
            cursor: 'pointer',
          }}
        >
          <Icon name="cpu" size={12} color={colors().muted} />
          <Text
            style={{
              flex: 1,
              fontSize: 10.5,
              color: colors().muted,
              fontVariant: ['tabular-nums'],
              numberOfLines: 1,
            }}
          >
            {props.machineSummary}
          </Text>
        </View>
      </If>
    </View>
  );
}
