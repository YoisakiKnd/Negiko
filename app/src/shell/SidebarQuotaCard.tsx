import { effect, signal, Text, View } from 'nsh';
import { Popover } from 'nsh/base';
import { colors } from '../theme';
import { t } from '../i18n';
import type { Workspace } from '../workspace';
import { Icon } from '../components/icons';
import { row } from '../components/kit';
import {
  computeQuotaPopoverModel,
  quotaPrefs,
  quotaRefreshing,
  refreshAiQuota,
  updateQuotaPrefs,
  type QuotaWindowRow,
} from '../quota';
import { FluidReveal } from '../design/Primitives';
import { PRESS_SCALE, SPRING_TACTILE } from '../design/motion';

function QuotaWindowBarRow(p: { item: QuotaWindowRow }) {
  const fillColor = () => {
    if (p.item.status === 'depleted') return colors().danger;
    if (p.item.status === 'warn') return colors().amber;
    return '#94A3B8';
  };
  const barW = 56;
  const fillW = () => Math.max(0, Math.min(barW, Math.round((p.item.remainingPercent / 100) * barW)));
  const tickLeft = () =>
    Math.max(1, Math.min(barW - 2, Math.round(p.item.timeRemainingRatio * (barW - 2))));

  return (
    <View
      testID={'quota-row-' + p.item.id}
      style={{
        ...row,
        height: 22,
        gap: 8,
      }}
    >
      {/* Col 1: Window label */}
      <Text
        style={{
          flex: 1,
          minWidth: 0,
          fontSize: 12,
          color: colors().secondary,
          numberOfLines: 1,
          fontSmoothing: 'antialiased',
        }}
      >
        {p.item.label}
      </Text>

      {/* Col 2: Mini progress bar + time-remaining tick | */}
      <View
        style={{
          width: barW,
          height: 10,
          justifyContent: 'center',
          position: 'relative',
          flexShrink: 0,
        }}
      >
        <View
          style={{
            width: barW,
            height: 4,
            borderRadius: 2,
            backgroundColor: colors().activeRow,
            overflow: 'hidden',
          }}
        >
          <View
            style={{
              width: fillW(),
              height: 4,
              borderRadius: 2,
              backgroundColor: fillColor(),
              transitionProperty: 'all',
              transitionTimingFunction: SPRING_TACTILE,
            }}
          />
        </View>
        {/* Time-remaining vertical tick mark */}
        <View
          style={{
            position: 'absolute',
            left: tickLeft(),
            top: 0,
            width: 1.5,
            height: 10,
            borderRadius: 1,
            backgroundColor: colors().muted,
          }}
        />
      </View>

      {/* Col 3: Remaining percentage */}
      <Text
        style={{
          width: 38,
          textAlign: 'right',
          fontSize: 12.5,
          fontWeight: 600,
          fontVariant: ['tabular-nums'],
          color: colors().ink,
          flexShrink: 0,
        }}
      >
        {`${p.item.remainingPercent}%`}
      </Text>

      {/* Col 4: Reset time */}
      <Text
        style={{
          width: 82,
          textAlign: 'right',
          fontSize: 11.5,
          fontVariant: ['tabular-nums'],
          color: colors().muted,
          numberOfLines: 1,
          flexShrink: 0,
        }}
      >
        {p.item.resetText}
      </Text>
    </View>
  );
}

/**
 * Compact 24px footer quota pill (`[ >_ 47% ]`) with a silky multi-source
 * "Remaining Quota" Popover featuring pin-to-footer, hide-percentage toggle,
 * multi-window time-tick bars, and on-demand local CPU status.
 */
export function SidebarQuotaPill(props: { w: Workspace }) {
  const { w } = props;
  const open = signal(false);
  const vm = () => computeQuotaPopoverModel(w);

  // Trigger one lightweight CLI quota probe when local node comes online (never polls monitor)
  let probedOnce = false;
  effect(() => {
    const online = w.local.nodes().some((n) => n.online);
    if (!online || probedOnce || !quotaPrefs().enabled) return;
    probedOnce = true;
    queueMicrotask(() => void refreshAiQuota(w, { includeMonitor: false }));
  });

  const handleOpenChange = (next: boolean) => {
    open.set(next);
    if (next) {
      void refreshAiQuota(w, { includeMonitor: true });
    }
  };

  const pillIconColor = () => {
    const st = vm().pinnedRow?.status;
    if (st === 'depleted') return colors().danger;
    if (st === 'warn') return colors().amber;
    return open() ? colors().ink : colors().secondary;
  };

  return (
    <If when={quotaPrefs().enabled}>
      <Popover
        open={open()}
        onOpenChange={(e) => handleOpenChange(e.open)}
        placement="top"
        trigger={
          <View
            role="button"
            testID="sidebar-ai-quota-card"
            accessibilityLabel={t('quota.popoverTitle')}
            onPress={() => handleOpenChange(!open())}
            hoverStyle={{ backgroundColor: colors().activeRow }}
            activeStyle={PRESS_SCALE}
            style={{
              ...row,
              height: 24,
              paddingHorizontal: 7,
              gap: 5,
              borderRadius: 7,
              borderCurve: 'continuous',
              backgroundColor: open() ? colors().activeRow : colors().subtle,
              cursor: 'pointer',
              flexShrink: 0,
              transitionProperty: 'colors, opacity, transform',
              transitionTimingFunction: SPRING_TACTILE,
            }}
          >
            <Icon name={vm().pinnedIcon} size={13.5} color={pillIconColor()} />
            <If when={!vm().hideFooterPct}>
              <Text
                testID="sidebar-ai-quota-metric"
                style={{
                  fontSize: 11.5,
                  fontWeight: 600,
                  fontVariant: ['tabular-nums'],
                  color: colors().ink,
                  fontSmoothing: 'antialiased',
                }}
              >
                {`${vm().pinnedPercent}%`}
              </Text>
            </If>
          </View>
        }
      >
        <FluidReveal
          testID="sidebar-quota-popover"
          offsetY={6}
          scale={0.97}
          style={{
            width: 316,
            borderRadius: 12,
            borderCurve: 'continuous',
            padding: 12,
            backgroundColor: colors().card,
            borderWidth: 1,
            borderColor: colors().lineStrong,
            boxShadow: colors().shadowLg,
            gap: 10,
          }}
        >
          {/* Popover Header */}
          <View style={{ ...row, gap: 4 }}>
            <Text
              style={{
                flex: 1,
                fontSize: 13,
                fontWeight: 600,
                color: colors().ink,
                fontSmoothing: 'antialiased',
              }}
            >
              {t('quota.popoverTitle')}
            </Text>
            <View
              role="button"
              testID="sidebar-ai-quota-refresh"
              accessibilityLabel={t('common.refresh')}
              onPress={() => void refreshAiQuota(w, { includeMonitor: true })}
              hoverStyle={{ backgroundColor: colors().hover }}
              activeStyle={PRESS_SCALE}
              style={{
                width: 24,
                height: 24,
                borderRadius: 6,
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                opacity: quotaRefreshing() ? 0.5 : 1,
                transitionProperty: 'colors, opacity, transform',
                transitionTimingFunction: SPRING_TACTILE,
              }}
            >
              <Icon name="refresh" size={12.5} color={colors().secondary} />
            </View>
            <View
              role="button"
              testID="sidebar-quota-toggle-pct"
              accessibilityLabel={t('quota.togglePctTooltip')}
              onPress={() => updateQuotaPrefs({ hideFooterPct: !quotaPrefs().hideFooterPct })}
              hoverStyle={{ backgroundColor: colors().hover }}
              activeStyle={PRESS_SCALE}
              style={{
                width: 24,
                height: 24,
                borderRadius: 6,
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                backgroundColor: vm().hideFooterPct ? colors().activeRow : 'transparent',
                transitionProperty: 'colors, opacity, transform',
                transitionTimingFunction: SPRING_TACTILE,
              }}
            >
              <Icon
                name={vm().hideFooterPct ? 'eyeOff' : 'eye'}
                size={12.5}
                color={vm().hideFooterPct ? colors().ink : colors().secondary}
              />
            </View>
            <View
              role="button"
              testID="sidebar-quota-open-settings"
              accessibilityLabel={t('quota.openSettingsTooltip')}
              onPress={() => {
                open.set(false);
                w.openSettings('AI Quota');
              }}
              hoverStyle={{ backgroundColor: colors().hover }}
              activeStyle={PRESS_SCALE}
              style={{
                width: 24,
                height: 24,
                borderRadius: 6,
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                transitionProperty: 'colors, opacity, transform',
                transitionTimingFunction: SPRING_TACTILE,
              }}
            >
              <Icon name="settings" size={12.5} color={colors().secondary} />
            </View>
          </View>

          {/* Multi-source quota groups */}
          <View style={{ gap: 10 }}>
            <Each of={vm().groups} key={(g) => g.id}>
              {(grp, idx) => {
                const isPinned = () => vm().pinnedGroup.id === grp().id;
                return (
                  <View
                    testID={'quota-group-' + grp().id}
                    style={{
                      gap: 6,
                      paddingTop: idx() > 0 ? 10 : 0,
                      borderTopWidth: idx() > 0 ? 1 : 0,
                      borderColor: colors().line,
                    }}
                  >
                    {/* Group Title Row + Pin button */}
                    <View style={{ ...row, gap: 7 }}>
                      <Icon name={grp().icon} size={15} color={colors().ink} />
                      <Text
                        style={{
                          fontSize: 13,
                          fontWeight: 650,
                          color: colors().ink,
                          fontSmoothing: 'antialiased',
                        }}
                      >
                        {grp().title}
                      </Text>
                      <If when={grp().plan}>
                        <View
                          style={{
                            paddingHorizontal: 5.5,
                            paddingVertical: 1,
                            borderRadius: 4,
                            backgroundColor: colors().subtle,
                          }}
                        >
                          <Text style={{ fontSize: 10.5, color: colors().muted }}>{grp().plan}</Text>
                        </View>
                      </If>
                      <View style={{ flex: 1 }} />
                      <View
                        role="button"
                        testID={'quota-pin-' + grp().id}
                        accessibilityLabel={t('quota.pinTooltip')}
                        onPress={() => updateQuotaPrefs({ pinnedSourceId: grp().id })}
                        hoverStyle={{ backgroundColor: colors().hover }}
                        activeStyle={PRESS_SCALE}
                        style={{
                          width: 22,
                          height: 22,
                          borderRadius: 5,
                          alignItems: 'center',
                          justifyContent: 'center',
                          backgroundColor: isPinned() ? colors().activeRow : 'transparent',
                          cursor: 'pointer',
                          transitionProperty: 'colors, transform',
                          transitionTimingFunction: SPRING_TACTILE,
                        }}
                      >
                        <Icon
                          name="pin"
                          size={12}
                          color={isPinned() ? colors().ink : colors().muted}
                        />
                      </View>
                    </View>

                    {/* Sections & Window Rows */}
                    <Each of={grp().sections} key={(_s, i) => `${grp().id}-sec-${i}`}>
                      {(sec) => (
                        <View style={{ gap: 3 }}>
                          <If when={sec().subtitle}>
                            <Text
                              style={{
                                fontSize: 11,
                                fontWeight: 500,
                                color: colors().muted,
                                paddingTop: 2,
                              }}
                            >
                              {sec().subtitle}
                            </Text>
                          </If>
                          <Each of={sec().rows} key={(r) => r.id}>
                            {(r) => <QuotaWindowBarRow item={r()} />}
                          </Each>
                        </View>
                      )}
                    </Each>
                  </View>
                );
              }}
            </Each>
          </View>

          {/* Footer: Local Machine CPU Status */}
          <View
            role="button"
            testID="sidebar-quota-cpu-row"
            onPress={() => {
              open.set(false);
              w.openSettings('Nodes & CLI');
            }}
            hoverStyle={{ backgroundColor: colors().hover }}
            style={{
              ...row,
              height: 32,
              marginHorizontal: -4,
              paddingHorizontal: 6,
              paddingTop: 6,
              borderTopWidth: 1,
              borderColor: colors().line,
              borderRadius: 6,
              gap: 6,
              cursor: 'pointer',
            }}
          >
            <Icon name="cpu" size={13} color={colors().secondary} />
            <Text style={{ fontSize: 12, fontWeight: 500, color: colors().ink }}>
              {t('quota.localStatus')}
            </Text>
            <Text style={{ fontSize: 11.5, color: colors().muted }}>CPU</Text>
            <View style={{ flex: 1 }} />
            <If when={vm().memSummary}>
              <Text style={{ fontSize: 11, color: colors().muted, fontVariant: ['tabular-nums'] }}>
                {vm().memSummary}
              </Text>
            </If>
            <Text
              testID="sidebar-quota-cpu-pct"
              style={{
                fontSize: 12,
                fontWeight: 600,
                fontVariant: ['tabular-nums'],
                color: colors().ink,
              }}
            >
              {vm().cpuPercent != null ? `${vm().cpuPercent}%` : '--%'}
            </Text>
            <Icon name="chevronRight" size={12} color={colors().muted} />
          </View>
        </FluidReveal>
      </Popover>
    </If>
  );
}

/** Alias preserved for imports expecting SidebarQuotaCard. */
export const SidebarQuotaCard = SidebarQuotaPill;
