import { cleanup, View, Text } from 'nsh';
import { ToastStack } from 'nsh/base';
import { StudioView } from './views/StudioView';
import { BotView } from './views/BotView';
import { SettingsModal } from './components/SettingsModal';
import { Action, row } from './components/kit';
import { colors, initTheme } from './theme';
import type { Workspace } from './workspace';

export function Shell(props: { w: Workspace }) {
  const { w } = props;
  cleanup(() => w.close());
  queueMicrotask(() => {
    void initTheme().catch((e) => w.fail(e));
    void w.run(() => w.init());
  });
  return (
    <View
      testID="app-shell"
      style={{
        flex: 1,
        backgroundColor: colors().canvas,
        paddingTop: 'env(safe-area-inset-top)',
        paddingBottom: 'env(safe-area-inset-bottom)',
      }}
    >
      <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
        <If when={w.view() === 'Bot'} else={<StudioView w={w} />}>
          <BotView w={w} />
        </If>
      </View>
      <If when={w.notice() && !w.settings()}>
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
            <Action size="xs" text="Dismiss" on={() => w.notice.set('')} />
          </View>
        </View>
      </If>
      <If when={w.toasts().length > 0}>
        <View
          style={{
            position: 'absolute',
            top: 48,
            right: 14,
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
                    padding: 11,
                    gap: 5,
                    borderRadius: 11,
                    borderCurve: 'continuous',
                    borderWidth: 1,
                    borderColor:
                      t().tone === 'warning'
                        ? colors().amber
                        : t().tone === 'success'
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
                      {t().title}
                    </Text>
                    <Action
                      size="xs"
                      compact
                      icon="close"
                      text="Dismiss toast"
                      on={() => w.dismissToast(t().id)}
                    />
                  </View>
                  <If when={t().detail}>
                    <Text style={{ fontSize: 11.5, color: colors().secondary, numberOfLines: 2 }}>
                      {t().detail}
                    </Text>
                  </If>
                  <If when={t().actionLabel && t().onAction}>
                    <Action
                      size="xs"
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
