import { Clipboard, effect, Scroll, signal, Text, View } from 'nsh';
import {
  THEMES,
  applyThemePreset,
  colors,
  themePresetId,
} from '../theme';
import { appLocale, setAppLocale, t } from '../i18n';
import type { ActivePortInfo, MonitorData } from '../types';
import type { Workspace } from '../workspace';
import { Action, Flag, SectionBlock, label, row, wrap } from '../components/kit';
import { Icon } from '../components/icons';
import { MobilePairingSheet } from './MobilePairingSheet';
import { hapticSelection } from './haptics';

function gb(bytes: number): string {
  return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
}

function MeterBar(p: { labelText: string; valueText: string; percent: number }) {
  const pct = () => Math.min(100, Math.max(0, Math.round(p.percent)));
  return (
    <View style={{ gap: 4 }}>
      <View style={{ ...row, justifyContent: 'space-between' }}>
        <Text style={label}>{p.labelText}</Text>
        <Text style={{ fontFamily: 'monospace', fontSize: 12, color: colors().ink }}>{p.valueText}</Text>
      </View>
      <View style={{ height: 6, borderRadius: 3, backgroundColor: colors().line, overflow: 'hidden' }}>
        <View
          style={{
            height: 6,
            width: `${pct()}%`,
            backgroundColor: pct() >= 85 ? colors().amber : colors().jade,
          }}
        />
      </View>
    </View>
  );
}

export function MobileNodesTab(props: { w: Workspace }) {
  const { w } = props;
  const pairOpen = signal(false);
  const monitor = signal<MonitorData | null>(null);
  const ports = signal<ActivePortInfo[]>(w.activePorts());
  const loading = signal(false);

  const loadTelemetry = () => {
    loading.set(true);
    void Promise.all([
      w
        .requestMobileNode({ op: 'monitor.query' })
        .then((r) => {
          if (r.op === 'monitor.snapshot') monitor.set(r);
        })
        .catch(() => {}),
      w
        .requestMobileNode({ op: 'probe.active_ports' })
        .then((r) => {
          if (r.op === 'probe.ports') {
            ports.set(r.ports);
            w.activePorts.set(r.ports);
          }
        })
        .catch(() => {}),
    ]).finally(() => loading.set(false));
  };
  queueMicrotask(() => loadTelemetry());
  effect(() => {
    if (w.nodes.length > 0 && !monitor()) {
      loadTelemetry();
    }
  });

  const paired = () => w.pairedMobileCred();

  return (
    <View testID="mobile-page-nodes" style={{ flex: 1, minHeight: 0, backgroundColor: colors().canvas }}>
      <View
        style={{
          ...row,
          height: 48,
          paddingHorizontal: 16,
          borderBottomWidth: 1,
          borderColor: colors().line,
          gap: 6,
        }}
      >
        <Icon name="server" size={16} color={colors().jade} />
        <Text style={{ flex: 1, fontSize: 16, fontWeight: 700, color: colors().ink }}>
          {t('mobile.tabNodes')}
        </Text>
        <Action
          size="xs"
          variant="subtle"
          icon="refresh"
          id="mobile-nodes-refresh"
          text={loading() ? t('common.loading') : t('common.refresh')}
          on={loadTelemetry}
        />
      </View>

      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 16, gap: 16, paddingBottom: 24 }}>
        <SectionBlock first title={t('mobile.pairedMacSection')}>
          <If
            when={paired()}
            else={
              <Text style={label}>{t('mobile.notPairedYet')}</Text>
            }
          >
            {(cred) => (
              <View testID="mobile-paired-mac-info" style={{ gap: 4 }}>
                <View style={{ ...row, gap: 6 }}>
                  <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors().jade }} />
                  <Text style={{ fontSize: 14.5, fontWeight: 700, color: colors().ink }}>
                    {cred().node_display_name}
                  </Text>
                </View>
                <Text style={{ fontFamily: 'monospace', fontSize: 11.5, color: colors().secondary }}>
                  {`Device: ${cred().device_id}`}
                </Text>
                <If when={cred().lan_url}>
                  <Text style={{ fontFamily: 'monospace', fontSize: 11.5, color: colors().jade }}>
                    {cred().lan_url}
                  </Text>
                </If>
              </View>
            )}
          </If>
          <View style={wrap}>
            <Action
              primary
              icon="qrCode"
              id="mobile-open-pair-btn"
              text={t('mobile.openPairBtn')}
              on={() => {
                hapticSelection();
                pairOpen.set(true);
              }}
            />
            <If when={w.mobilePreview()}>
              <Action
                size="xs"
                variant="subtle"
                id="mobile-exit-preview-btn"
                text={t('mobile.exitPreview')}
                on={() => w.mobilePreview.set(false)}
              />
            </If>
          </View>
        </SectionBlock>

        <SectionBlock title={t('mobile.telemetrySection')} gap={10}>
          <If
            when={monitor()}
            else={<Text style={label}>{loading() ? t('common.loading') : t('mobile.telemetryUnavailable')}</Text>}
          >
            {(m) => (
              <View testID="mobile-mac-telemetry" style={{ gap: 10 }}>
                <MeterBar
                  labelText="CPU"
                  valueText={`${m().cpu_percent.toFixed(1)}% (${m().cores}c)`}
                  percent={m().cpu_percent}
                />
                <MeterBar
                  labelText="RAM"
                  valueText={`${gb(m().mem_used_bytes)} / ${gb(m().mem_total_bytes)}`}
                  percent={m().mem_total_bytes ? (m().mem_used_bytes / m().mem_total_bytes) * 100 : 0}
                />
                <MeterBar
                  labelText="Disk"
                  valueText={`${gb(m().disk_used_bytes)} / ${gb(m().disk_total_bytes)}`}
                  percent={m().disk_total_bytes ? (m().disk_used_bytes / m().disk_total_bytes) * 100 : 0}
                />
              </View>
            )}
          </If>
        </SectionBlock>

        <SectionBlock title={t('ports.activeTitle')}>
          <If when={!ports().length}>
            <Text style={label}>{t('mobile.noActivePorts')}</Text>
          </If>
          <View style={wrap}>
            <Each of={ports()} key={(p) => String(p.port)}>
              {(port) => (
                <Action
                  size="xs"
                  variant="subtle"
                  icon="copy"
                  id={'mobile-port-' + String(port().port)}
                  text={`:${port().port} · ${port().process_name ?? port().process ?? 'dev'}`}
                  on={() => {
                    hapticSelection();
                    void Clipboard.writeText(port().url);
                    w.pushToast({ title: t('common.copied'), detail: port().url, tone: 'success' });
                  }}
                />
              )}
            </Each>
          </View>
        </SectionBlock>

        <SectionBlock title={t('mobile.powerSection')} gap={0}>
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
        </SectionBlock>

        <SectionBlock title={t('settings.appearance')}>
          <View style={wrap}>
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
        </SectionBlock>

        <SectionBlock title={t('settings.language')}>
          <View style={wrap}>
            <Action
              size="xs"
              variant="subtle"
              active={appLocale() === 'zh-CN'}
              id="mobile-lang-zh"
              text="中文"
              on={() => {
                hapticSelection();
                setAppLocale('zh-CN');
              }}
            />
            <Action
              size="xs"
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
        </SectionBlock>
      </Scroll>

      <If when={pairOpen()}>
        <MobilePairingSheet w={w} close={() => pairOpen.set(false)} />
      </If>
    </View>
  );
}
