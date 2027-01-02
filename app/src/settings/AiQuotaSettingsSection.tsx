import { signal, Text, View } from 'nsh';
import { colors } from '../theme';
import { t } from '../i18n';
import type { Workspace } from '../workspace';
import { Action, Field, Flag, Segments, label, row, wrap } from '../components/kit';
import { BRAND_GLYPH_OPTIONS, brandGlyphFor, Icon, type Glyph } from '../components/icons';
import {
  computeQuotaPopoverModel,
  computeQuotaView,
  detectBalanceEndpoint,
  quotaPrefs,
  quotaRefreshing,
  refreshAiQuota,
  updateQuotaPrefs,
  type CustomQuotaGroup,
  type QuotaCycle,
  type QuotaSource,
} from '../quota';
import { PRESS_SCALE, SPRING_TACTILE } from '../design/motion';

const cardShell = () => ({
  padding: 16,
  borderRadius: 13,
  borderCurve: 'continuous' as const,
  backgroundColor: colors().card,
  borderWidth: 1,
  borderColor: colors().line,
  gap: 12,
});

export function AiQuotaSettingsSection(props: { w: Workspace }) {
  const { w } = props;
  const cfg = () => quotaPrefs();
  const vm = () => computeQuotaView(w);
  const popVm = () => computeQuotaPopoverModel(w);

  const labelDraft = signal(cfg().label);
  const budgetUsdDraft = signal(String(cfg().budgetUsd));
  const budgetTokDraft = signal(String(cfg().budgetTokens));
  const offsetUsdDraft = signal(String(cfg().manualUsedUsdOffset));
  const warnPctDraft = signal(String(cfg().warnPercent));
  const customUrlDraft = signal(cfg().customBalanceUrl);

  const newGroupName = signal('');
  const newGroupIcon = signal<Glyph | null>(null);
  const newGroupPlan = signal('pro');
  const newGroupWin = signal('7d');
  const newGroupPct = signal('80');

  const resolvedDraftIcon = (): Glyph =>
    newGroupIcon() ?? brandGlyphFor(newGroupName(), 'sparkles');

  const commitNumbers = () => {
    updateQuotaPrefs({
      label: labelDraft().trim(),
      budgetUsd: Number(budgetUsdDraft()),
      budgetTokens: Number(budgetTokDraft()),
      manualUsedUsdOffset: Number(offsetUsdDraft()),
      warnPercent: Number(warnPctDraft()),
      customBalanceUrl: customUrlDraft().trim(),
    });
  };

  const addCustomGroup = () => {
    const title = newGroupName().trim();
    if (!title) return;
    const pct = Math.max(0, Math.min(100, Number(newGroupPct()) || 0));
    const winLabel = newGroupWin().trim() || '7d';
    const next: CustomQuotaGroup = {
      id: `grp-${Date.now()}`,
      title,
      icon: newGroupIcon() ?? brandGlyphFor(title, 'sparkles'),
      plan: newGroupPlan().trim() || undefined,
      windows: [
        {
          id: 'main',
          label: winLabel,
          windowMinutes: winLabel.includes('5') ? 300 : 10080,
          remainingPercent: pct,
          resetsAtMs: Date.now() + (winLabel.includes('5') ? 3 * 3600_000 : 4 * 86_400_000),
        },
      ],
    };
    updateQuotaPrefs({ customGroups: [...cfg().customGroups, next] });
    newGroupName.set('');
    newGroupIcon.set(null);
  };

  const balanceProviders = () =>
    w.providers.filter((p) => detectBalanceEndpoint(p) !== null);

  return (
    <View testID="settings-ai-quota-section" style={{ gap: 16 }}>
      {/* Card 1: Display & Footer Pill Preview */}
      <View style={cardShell()}>
        <View style={{ ...row, justifyContent: 'space-between', gap: 10 }}>
          <Text style={{ fontSize: 13.5, fontWeight: 650, color: colors().ink }}>
            {t('quota.displaySection')}
          </Text>
          {/* Live Footer Pill Preview */}
          <View
            testID="quota-settings-pill-preview"
            style={{
              ...row,
              height: 26,
              paddingHorizontal: 9,
              gap: 6,
              borderRadius: 7,
              borderCurve: 'continuous',
              backgroundColor: colors().subtle,
              borderWidth: 1,
              borderColor: colors().lineStrong,
            }}
          >
            <Icon name={popVm().pinnedIcon} size={13} color={colors().ink} />
            <If when={!popVm().hideFooterPct}>
              <Text
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  fontVariant: ['tabular-nums'],
                  color: colors().ink,
                }}
              >
                {`${popVm().pinnedPercent}%`}
              </Text>
            </If>
          </View>
        </View>

        <View style={{ gap: 2 }}>
          <Flag
            id="quota-enabled-switch"
            text={t('quota.enableLabel')}
            desc={t('quota.enableDesc')}
            checked={cfg().enabled}
            set={(enabled) => updateQuotaPrefs({ enabled })}
          />
          <Flag
            divider
            id="quota-hide-pct-switch"
            text={t('quota.hideFooterPct')}
            checked={cfg().hideFooterPct}
            set={(hideFooterPct) => updateQuotaPrefs({ hideFooterPct })}
          />
        </View>
      </View>

      {/* Card 2: Multi-Source Custom Quota Groups & Brand Icons */}
      <View style={cardShell()}>
        <View style={{ ...row, justifyContent: 'space-between', gap: 8 }}>
          <Text style={{ fontSize: 13.5, fontWeight: 650, color: colors().ink }}>
            {t('quota.customGroupsTitle')}
          </Text>
          <Action
            size="xs"
            variant="subtle"
            icon="refresh"
            id="quota-refresh-now-btn"
            disabled={quotaRefreshing()}
            text={t('quota.refreshNow')}
            on={() => void refreshAiQuota(w, { includeMonitor: true })}
          />
        </View>

        <If when={cfg().customGroups.length > 0}>
          <View style={{ gap: 6 }}>
            <Each of={cfg().customGroups} key={(g) => g.id}>
              {(grp) => {
                const glyph = () => grp().icon ?? brandGlyphFor(grp().title, 'sparkles');
                const pinned = () => popVm().pinnedGroup.id === `custom:${grp().id}`;
                return (
                  <View
                    testID={'quota-custom-row-' + grp().id}
                    style={{
                      ...row,
                      paddingHorizontal: 11,
                      paddingVertical: 8,
                      borderRadius: 9,
                      borderCurve: 'continuous',
                      backgroundColor: colors().subtle,
                      borderWidth: 1,
                      borderColor: pinned() ? colors().focusRing : colors().line,
                      gap: 9,
                    }}
                  >
                    <View
                      style={{
                        width: 26,
                        height: 26,
                        borderRadius: 7,
                        backgroundColor: colors().canvas,
                        borderWidth: 1,
                        borderColor: colors().line,
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Icon name={glyph()} size={14} color={colors().ink} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                      <Text style={{ fontSize: 13, fontWeight: 600, color: colors().ink }}>
                        {grp().title + (grp().plan ? ` · ${grp().plan}` : '')}
                      </Text>
                      <Text
                        style={{
                          fontSize: 11.5,
                          color: colors().muted,
                          fontVariant: ['tabular-nums'],
                        }}
                      >
                        {grp()
                          .windows.map((win) => `${win.label} ${Math.round(win.remainingPercent)}%`)
                          .join(' / ')}
                      </Text>
                    </View>
                    <Action
                      size="xs"
                      compact
                      variant={pinned() ? 'solid' : 'ghost'}
                      icon="pin"
                      text={t('quota.pinTooltip')}
                      on={() => updateQuotaPrefs({ pinnedSourceId: `custom:${grp().id}` })}
                    />
                    <Action
                      size="xs"
                      danger
                      compact
                      icon="trash"
                      text={t('common.delete')}
                      on={() =>
                        updateQuotaPrefs({
                          customGroups: cfg().customGroups.filter((x) => x.id !== grp().id),
                        })
                      }
                    />
                  </View>
                );
              }}
            </Each>
          </View>
        </If>

        {/* Add Custom Group with Brand Icon Picker */}
        <View
          style={{
            padding: 12,
            borderRadius: 10,
            borderCurve: 'continuous',
            backgroundColor: colors().subtle,
            borderWidth: 1,
            borderColor: colors().line,
            gap: 10,
          }}
        >
          <View style={{ ...row, gap: 8, alignItems: 'flex-end' }}>
            <View
              style={{
                width: 34,
                height: 34,
                borderRadius: 8,
                backgroundColor: colors().canvas,
                borderWidth: 1,
                borderColor: colors().lineStrong,
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <Icon name={resolvedDraftIcon()} size={16} color={colors().ink} />
            </View>
            <View style={{ flex: 1.4 }}>
              <Field
                id="quota-custom-name"
                title={t('quota.groupName')}
                value={newGroupName}
                placeholder="Antigravity / Claude / Gemini"
              />
            </View>
            <View style={{ width: 76 }}>
              <Field id="quota-custom-plan" title={t('quota.groupPlan')} value={newGroupPlan} placeholder="pro" />
            </View>
            <View style={{ width: 66 }}>
              <Field id="quota-custom-win" title={t('quota.windowLabel')} value={newGroupWin} placeholder="7d" />
            </View>
            <View style={{ width: 66 }}>
              <Field
                id="quota-custom-pct"
                title={t('quota.remainingPctInput')}
                value={newGroupPct}
                placeholder="80"
                submit={addCustomGroup}
              />
            </View>
            <Action
              size="xs"
              primary
              icon="plus"
              id="quota-add-group-btn"
              text={t('quota.addGroupBtn')}
              on={addCustomGroup}
            />
          </View>

          <View style={{ gap: 6 }}>
            <Text style={{ fontSize: 11, color: colors().muted }}>{t('quota.iconPicker')}</Text>
            <View style={{ ...wrap, gap: 5 }}>
              <Each of={BRAND_GLYPH_OPTIONS} key={(o) => o.id}>
                {(opt) => {
                  const selected = () => resolvedDraftIcon() === opt().id;
                  return (
                    <View
                      role="button"
                      testID={'quota-icon-' + opt().id}
                      accessibilityLabel={opt().label}
                      onPress={() => newGroupIcon.set(opt().id)}
                      hoverStyle={{ backgroundColor: colors().hover }}
                      activeStyle={PRESS_SCALE}
                      style={{
                        ...row,
                        height: 26,
                        paddingHorizontal: 7,
                        gap: 5,
                        borderRadius: 6,
                        borderCurve: 'continuous',
                        backgroundColor: selected() ? colors().activeRow : colors().canvas,
                        borderWidth: 1,
                        borderColor: selected() ? colors().focusRing : colors().line,
                        cursor: 'pointer',
                        transitionProperty: 'colors, transform',
                        transitionTimingFunction: SPRING_TACTILE,
                      }}
                    >
                      <Icon
                        name={opt().id}
                        size={12.5}
                        color={selected() ? colors().ink : colors().secondary}
                      />
                      <Text
                        style={{
                          fontSize: 11,
                          fontWeight: selected() ? 600 : 400,
                          color: selected() ? colors().ink : colors().secondary,
                        }}
                      >
                        {opt().label}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>
        </View>
      </View>

      {/* Card 3: Local Cycle Budget & Provider Balance API */}
      <View style={cardShell()}>
        <Text style={{ fontSize: 13.5, fontWeight: 650, color: colors().ink }}>
          {t('quota.budgetSection')}
        </Text>

        <View style={{ ...wrap, gap: 14 }}>
          <View style={{ gap: 6 }}>
            <Text style={label}>{t('quota.source')}</Text>
            <Segments
              size="xs"
              items={['auto', 'local_budget', 'provider_api', 'hub']}
              labels={{
                auto: t('quota.sourceAuto'),
                local_budget: t('quota.sourceLocal'),
                provider_api: t('quota.sourceProvider'),
                hub: t('quota.sourceHub'),
              }}
              testIDs={{
                auto: 'quota-source-auto',
                local_budget: 'quota-source-local',
                provider_api: 'quota-source-provider',
                hub: 'quota-source-hub',
              }}
              value={cfg().source}
              set={(v) => updateQuotaPrefs({ source: v as QuotaSource })}
            />
          </View>

          <View style={{ gap: 6 }}>
            <Text style={label}>{t('quota.cycle')}</Text>
            <Segments
              size="xs"
              items={['5h', 'daily', 'weekly', 'monthly']}
              labels={{
                '5h': t('quota.cycle5h'),
                daily: t('quota.cycleDaily'),
                weekly: t('quota.cycleWeekly'),
                monthly: t('quota.cycleMonthly'),
              }}
              testIDs={{
                '5h': 'quota-cycle-5h',
                daily: 'quota-cycle-daily',
                weekly: 'quota-cycle-weekly',
                monthly: 'quota-cycle-monthly',
              }}
              value={cfg().cycle}
              set={(v) => updateQuotaPrefs({ cycle: v as QuotaCycle })}
            />
          </View>
        </View>

        <View style={{ ...row, gap: 10 }}>
          <View style={{ flex: 1 }}>
            <Field
              id="quota-label-input"
              title={t('quota.customLabel')}
              value={labelDraft}
              placeholder={t('quota.customLabelPlaceholder')}
              submit={commitNumbers}
            />
          </View>
          <View style={{ width: 130 }}>
            <Field
              id="quota-warn-pct-input"
              title={t('quota.warnPercent')}
              value={warnPctDraft}
              placeholder="20"
              submit={commitNumbers}
            />
          </View>
        </View>

        <View style={{ ...row, gap: 10 }}>
          <View style={{ flex: 1 }}>
            <Field
              id="quota-budget-usd-input"
              title={t('quota.budgetUsd')}
              value={budgetUsdDraft}
              placeholder="20"
              submit={commitNumbers}
            />
          </View>
          <View style={{ flex: 1 }}>
            <Field
              id="quota-budget-tokens-input"
              title={t('quota.budgetTokens')}
              value={budgetTokDraft}
              placeholder="2000000"
              submit={commitNumbers}
            />
          </View>
          <View style={{ flex: 1 }}>
            <Field
              id="quota-offset-usd-input"
              title={t('quota.offsetUsd')}
              value={offsetUsdDraft}
              placeholder="0"
              submit={commitNumbers}
            />
          </View>
        </View>

        <If when={balanceProviders().length > 0}>
          <View style={{ gap: 6 }}>
            <Text style={label}>{t('quota.balanceProvider')}</Text>
            <View style={wrap}>
              <Action
                size="xs"
                variant="subtle"
                active={!cfg().balanceProviderId}
                text={t('common.auto')}
                on={() => updateQuotaPrefs({ balanceProviderId: '' })}
              />
              <Each of={balanceProviders()} key={(p) => p.provider_id}>
                {(p) => (
                  <Action
                    size="xs"
                    variant="subtle"
                    active={cfg().balanceProviderId === p().provider_id}
                    text={p().display_name}
                    on={() => updateQuotaPrefs({ balanceProviderId: p().provider_id })}
                  />
                )}
              </Each>
            </View>
          </View>
        </If>

        <Field
          id="quota-custom-url-input"
          title={t('quota.customBalanceUrl')}
          value={customUrlDraft}
          placeholder="https://openrouter.ai/api/v1/credits"
          submit={commitNumbers}
        />

        <View style={{ ...row, justifyContent: 'space-between', paddingTop: 4, gap: 8 }}>
          <Text style={{ fontSize: 11.5, color: colors().muted, fontVariant: ['tabular-nums'] }}>
            {`${vm().title}: ${vm().primaryMetric} · ${vm().subLeft}`}
          </Text>
          <Action
            size="sm"
            primary
            id="quota-save-btn"
            text={t('common.save')}
            on={commitNumbers}
          />
        </View>
      </View>
    </View>
  );
}
