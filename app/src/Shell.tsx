import { cleanup, View, Text } from 'nsh';
import { ToastStack } from 'nsh/base';
import { StudioView } from './views/StudioView';
import { BotView } from './views/BotView';
import { SettingsModal } from './components/SettingsModal';
import { Action, label, row } from './components/kit';
import { colors, initTheme } from './theme';
import type { Workspace } from './workspace';

export function Shell(props: { w: Workspace }) {
  const { w } = props;
  cleanup(() => w.close());
  queueMicrotask(() => {
    void initTheme().catch((e) => w.fail(e));
    void w.run(() => w.init());
  });
  const quotaLabel = () => {
    const u = w.usage();
    if (!u) return '';
    if (u.remaining_percent != null) return Math.round(u.remaining_percent) + '%';
    return '∞';
  };
  return (
    <View
      testID="app-shell"
      style={{
        flex: 1,
        flexDirection: 'row',
        backgroundColor: colors().canvas,
        paddingTop: 'env(safe-area-inset-top)',
        paddingBottom: 'env(safe-area-inset-bottom)',
      }}
    >
      <View
        style={{
          width: 60,
          paddingVertical: 16,
          gap: 12,
          alignItems: 'center',
          backgroundColor: colors().rail,
          borderRightWidth: 1,
          borderColor: colors().line,
        }}
      >
        <View
          style={{
            width: 33,
            height: 33,
            borderRadius: 10,
            backgroundColor: colors().accent,
            alignItems: 'center',
            justifyContent: 'center',
            marginBottom: 11,
          }}
        >
          <Text style={{ color: '#ffffff', fontSize: 20, fontWeight: 800 }}>N</Text>
        </View>
        <Action compact icon="bot" text="Bot" active={w.view() === 'Bot'} on={() => w.view.set('Bot')} />
        <Action
          compact
          icon="studio"
          text="Studio"
          active={w.view() === 'Studio'}
          on={() => w.view.set('Studio')}
        />
        <View style={{ flex: 1 }} />
        <If when={w.host}>
          <Action
            compact
            text="Local"
            icon="cpu"
            active={w.mode() === 'Local'}
            on={() => {
              if (w.mode() !== 'Local') void w.run(() => w.switchMode('Local'));
            }}
          />
        </If>
        <Action
          compact
          text="Cloud"
          icon="globe"
          active={w.mode() === 'Cloud'}
          on={() => {
            if (!w.account()) w.settings.set('Account');
            else if (w.mode() !== 'Cloud') void w.run(() => w.switchMode('Cloud'));
          }}
        />
        <If when={w.info()?.paired_id && w.info()?.node.security_mode !== 'local_only'}>
          <Action
            danger
            compact
            icon="shield"
            text="Disconnect remote"
            on={() => void w.policy('local_only').catch((e) => w.fail(e))}
          />
        </If>
        <Action
          compact
          icon="settings"
          text="Settings"
          on={() => w.settings.set(w.host && !w.account() ? 'Providers' : 'Account')}
        />
        <If when={w.mode() === 'Cloud' && w.usage()}>
          <View testID="account-quota-pill" style={{ alignItems: 'center', gap: 1 }}>
            <Text
              style={{
                fontSize: 10,
                fontWeight: 700,
                color:
                  (w.usage()?.remaining_percent ?? 100) < 15 ? colors().amber : colors().jade,
              }}
            >
              {quotaLabel()}
            </Text>
            <Text style={{ fontSize: 9, color: colors().secondary }}>
              {(w.usage()?.online_nodes ?? 0) + 'N'}
            </Text>
          </View>
        </If>
        <Text
          style={{
            ...label,
            fontSize: 10,
            color: w.link.status() === 'Online' ? colors().jade : colors().secondary,
          }}
        >
          {w.link.status()}
        </Text>
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <If when={w.notice() && !w.settings()}>
          <View style={{ ...row, padding: 8 }}>
            <Text style={{ flex: 1, color: colors().danger }}>{w.notice()}</Text>
            <Action text="Dismiss" on={() => w.notice.set('')} />
          </View>
        </If>
        <If when={w.view() === 'Bot'} else={<StudioView w={w} />}>
          <BotView w={w} />
        </If>
      </View>
      <If when={w.toasts().length > 0}>
        <View
          style={{
            position: 'absolute',
            top: 12,
            right: 12,
            width: 310,
          }}
        >
          <ToastStack
            placement="topRight"
            onCancel={() => {
              const newest = w.toasts().at(-1);
              if (newest) w.dismissToast(newest.id);
            }}
          >
            <Each of={w.toasts()} key={(t) => t.id}>
              {(t) => (
                <View
                  testID={'toast-' + t().id}
                  style={{
                    padding: 10,
                    gap: 4,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor:
                      t().tone === 'warning'
                        ? colors().amber
                        : t().tone === 'success'
                          ? colors().jade
                          : colors().line,
                    backgroundColor: colors().card,
                  }}
                >
                  <View style={row}>
                    <Text style={{ flex: 1, fontSize: 12, fontWeight: 700, color: colors().ink }}>
                      {t().title}
                    </Text>
                    <Action
                      compact
                      icon="close"
                      text="Dismiss toast"
                      on={() => w.dismissToast(t().id)}
                    />
                  </View>
                  <If when={t().detail}>
                    <Text style={{ fontSize: 11, color: colors().secondary, numberOfLines: 2 }}>
                      {t().detail}
                    </Text>
                  </If>
                  <If when={t().actionLabel && t().onAction}>
                    <Action
                      text={t().actionLabel!}
                      active
                      on={() => {
                        t().onAction?.();
                        w.dismissToast(t().id);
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
    </View>
  );
}
