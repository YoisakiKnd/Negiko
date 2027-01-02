import { Scroll, Text, View } from 'nsh';
import { colors } from '../theme';
import { appLocale, t, type MessageKey } from '../i18n';
import type { Pane, Studio } from '../studio';
import { compactAge } from '../sessions';
import { Action, card, row, wrap } from '../components/kit';
import { monoFont } from './helpers';

export function RecipesPane(props: { studio: Studio; pane: Pane }) {
  const { studio: s, pane: p } = props;
  const machine = () => s.w.nodes.find((n) => n.node_id === p.node);

  return (
    <Scroll style={{ flex: 1 }} contentStyle={{ gap: 10, paddingBottom: 12 }}>
      <View testID="notification-center" style={{ ...card, padding: 10, gap: 6 }}>
        <View style={row}>
          <Text style={{ fontSize: 11, fontWeight: 600, color: colors().muted, flex: 1 }}>
            {t('notice.header', { n: s.w.notifications().length })}
          </Text>
          <If when={s.w.notifications().length > 0}>
            <Action
              size="xs"
              variant="subtle"
              id="clear-notifications"
              text={t('notice.clear')}
              on={() => s.w.clearNotifications()}
            />
          </If>
        </View>
        <If
          when={s.w.notifications().length > 0}
          else={<Text style={{ fontSize: 11.5, color: colors().muted }}>{t('notice.empty')}</Text>}
        >
          <Each of={s.w.notifications()} key={(item) => item.id}>
            {(item) => {
              const toneColor = () =>
                item().tone === 'danger'
                  ? colors().danger
                  : item().tone === 'warning'
                    ? colors().amber
                    : colors().jade;
              return (
                <View
                  testID={'notice-' + item().id}
                  role="button"
                  accessibilityLabel={item().title}
                  onPress={() => {
                    const pid = item().paneId;
                    if (!pid) return;
                    const target = s.panes().find((pane) => pane.id === pid);
                    if (target) s.focus(target);
                  }}
                  hoverStyle={{ backgroundColor: colors().hover }}
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 6,
                    borderRadius: 7,
                    borderCurve: 'continuous',
                    borderLeftWidth: 2,
                    borderLeftColor: toneColor(),
                    backgroundColor: colors().subtle,
                    gap: 2,
                    cursor: item().paneId ? 'pointer' : 'default',
                  }}
                >
                  <View style={{ ...row, gap: 6 }}>
                    <Text style={{ fontSize: 10, fontWeight: 600, color: toneColor() }}>
                      {t(('notice.kind.' + item().kind) as MessageKey)}
                    </Text>
                    <Text style={{ flex: 1, fontSize: 11.5, fontWeight: 600, color: colors().ink, numberOfLines: 1 }}>
                      {item().title}
                    </Text>
                    <Text style={{ fontSize: 10.5, color: colors().muted, fontVariant: ['tabular-nums'] }}>
                      {compactAge(item().timestamp, Date.now(), false, appLocale())}
                    </Text>
                  </View>
                  <If when={item().detail}>
                    <Text style={{ fontSize: 11, color: colors().secondary, numberOfLines: 2 }}>
                      {item().detail}
                    </Text>
                  </If>
                </View>
              );
            }}
          </Each>
        </If>
      </View>

      <View style={{ gap: 6 }}>
        <Text style={{ fontSize: 11, fontWeight: 600, color: colors().muted }}>
          {t('inspector.recipesHeader')}
        </Text>
        <View style={{ ...wrap, gap: 4 }}>
          <Each of={machine()?.recipes}>
            {(recipe) => (
              <Action
                size="xs"
                variant="subtle"
                icon="play"
                id={'Run ' + recipe()}
                text={t('inspector.runRecipe', { name: recipe() })}
                on={() => s.recipe(p, recipe())}
              />
            )}
          </Each>
        </View>
        <If when={p.recipe()}>
          <View selectable style={{ ...card, padding: 10 }}>
            <Text style={{ fontFamily: monoFont(), fontSize: 12, color: colors().ink }}>
              {p.recipe()}
            </Text>
          </View>
        </If>
      </View>
    </Scroll>
  );
}
