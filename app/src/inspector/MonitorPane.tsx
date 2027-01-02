import { cleanup, effect, Scroll, signal, Text, View } from 'nsh';
import { colors } from '../theme';
import { t } from '../i18n';
import type { Pane, Studio } from '../studio';
import type { MonitorData } from '../types';
import { Action, Flag, card, row } from '../components/kit';
import { formatBytes, formatRate, meterColor, monoFont, pctOf } from './helpers';

function MeterBar(props: { label: string; meta: string; pct: number; testID?: string }) {
  const clamped = () => Math.min(100, Math.max(0, props.pct));
  const color = () => meterColor(clamped());
  return (
    <View testID={props.testID} style={{ gap: 4 }}>
      <View style={{ ...row, gap: 6 }}>
        <Text style={{ fontSize: 11.5, fontWeight: 600, color: colors().ink, flex: 1 }}>
          {props.label}
        </Text>
        <Text style={{ fontSize: 11, color: colors().secondary, fontVariant: ['tabular-nums'] }}>
          {props.meta}
        </Text>
        <Text
          style={{
            fontSize: 11.5,
            fontWeight: 700,
            color: color(),
            fontVariant: ['tabular-nums'],
            minWidth: 40,
            textAlign: 'right',
          }}
        >
          {clamped().toFixed(0) + '%'}
        </Text>
      </View>
      <View style={{ height: 5, borderRadius: 3, backgroundColor: colors().subtle, overflow: 'hidden' }}>
        <View
          style={{
            height: 5,
            width: `${Number(clamped().toFixed(1))}%`,
            borderRadius: 3,
            backgroundColor: color(),
          }}
        />
      </View>
    </View>
  );
}

/**
 * Zero-idle-overhead node resource monitor.
 * Only mounted while the Monitor tab is active; polling starts on mount and stops immediately on unmount.
 */
export function MonitorPane(props: { studio: Studio; pane: Pane }) {
  const { studio: s, pane: p } = props;
  const isSsh = () => !!p.sshHostId;
  const snap = signal<MonitorData | null>(null);
  const error = signal('');
  const loading = signal(false);

  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let pollEpoch = 0;
  let queryingEpoch: number | undefined;
  let disposed = false;

  const checkThresholdAlerts = (data: MonitorData) => {
    if (!s.w.monitorAlertsEnabled()) return;
    const threshold = s.w.monitorAlertThreshold();
    const targetName = p.sshHostId ? s.sshHostLabel(p.node, p.sshHostId) : s.machine(p.node);
    const targetKey = `${p.node}:${p.sshHostId ?? 'local'}`;
    const checks: { key: string; metric: string; value: number }[] = [
      { key: 'cpu', metric: t('monitor.cpu'), value: data.cpu_percent },
      { key: 'mem', metric: t('monitor.memory'), value: pctOf(data.mem_used_bytes, data.mem_total_bytes) },
    ];
    if (data.disk_total_bytes > 0) {
      checks.push({
        key: 'disk',
        metric: t('monitor.disk'),
        value: pctOf(data.disk_used_bytes, data.disk_total_bytes),
      });
    }
    for (const c of checks) {
      if (c.value >= threshold && s.shouldAlertMonitor(`${targetKey}:${c.key}`)) {
        const title = t('monitor.alertTitle', { metric: c.metric, pct: threshold });
        const detail = t('monitor.alertDetail', { target: targetName, value: Math.round(c.value) });
        s.w.pushNotification({ kind: 'monitor', title, detail, tone: 'danger', paneId: p.id });
        s.w.pushToast({ title, detail, tone: 'warning' });
      }
    }
  };

  const queryMonitor = (includeDisk: boolean, epoch: number, showBusy = false) => {
    if (disposed || epoch !== pollEpoch || queryingEpoch === epoch) return;
    queryingEpoch = epoch;
    if (showBusy) loading.set(true);
    void s
      .request(p.node, {
        op: 'monitor.query',
        ...(p.sshHostId ? { ssh_host_id: p.sshHostId } : {}),
        include_disk: includeDisk,
      })
      .then((r) => {
        if (disposed || epoch !== pollEpoch) return;
        if (r.op === 'monitor.snapshot') {
          snap.set(r);
          error.set('');
          checkThresholdAlerts(r);
        }
      })
      .catch((err) => {
        if (disposed || epoch !== pollEpoch) return;
        error.set(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (queryingEpoch === epoch) queryingEpoch = undefined;
        if (!disposed && epoch === pollEpoch) loading.set(false);
      });
  };

  const stopPolling = () => {
    pollEpoch++;
    if (pollTimer !== undefined) {
      clearInterval(pollTimer);
      pollTimer = undefined;
    }
  };

  cleanup(() => {
    disposed = true;
    stopPolling();
  });

  effect(() => {
    stopPolling();
    if (!s.w.uiActive() || !s.online().includes(p.node)) return;
    const epoch = pollEpoch;
    let tick = 0;
    const poll = () => {
      const includeDisk = tick === 0 || tick % 6 === 0;
      tick++;
      queryMonitor(includeDisk, epoch);
    };
    queueMicrotask(() => {
      if (!disposed && epoch === pollEpoch) poll();
    });
    pollTimer = setInterval(poll, p.sshHostId ? 3000 : 1500);
  });

  return (
    <Scroll style={{ flex: 1 }} contentStyle={{ gap: 8, paddingBottom: 12 }}>
      <View testID="monitor-header-card" style={{ ...card, padding: 10, gap: 6 }}>
        <View style={{ ...row, gap: 6 }}>
          <Text style={{ fontSize: 12, fontWeight: 600, color: colors().ink, flex: 1, numberOfLines: 1 }}>
            {isSsh()
              ? t('monitor.remoteSampling', { host: s.sshHostLabel(p.node, p.sshHostId) })
              : t('monitor.localSampling')}
          </Text>
          <If when={snap()?.latency_ms != null}>
            <View testID="monitor-latency-pill" style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 5, backgroundColor: colors().subtle }}>
              <Text style={{ fontSize: 10.5, fontWeight: 600, color: colors().jade, fontVariant: ['tabular-nums'] }}>
                {snap()!.latency_ms + 'ms'}
              </Text>
            </View>
          </If>
          <Action size="xs" compact icon="refresh" id="Refresh monitor" text={t('common.refresh')} disabled={loading()} on={() => queryMonitor(true, pollEpoch, true)} />
        </View>
        <Text style={{ fontSize: 11, color: colors().muted }}>{t('monitor.zeroSysinfoCaption')}</Text>
        <Flag
          id="monitor-alert-toggle"
          text={t('monitor.alertToggle', { pct: s.w.monitorAlertThreshold() })}
          checked={s.w.monitorAlertsEnabled()}
          set={(v) => s.w.monitorAlertsEnabled.set(v)}
        />
      </View>

      <If when={error()}>
        <View style={{ ...card, padding: 10, borderColor: colors().danger, backgroundColor: colors().dangerSoft }}>
          <Text style={{ fontSize: 11.5, color: colors().danger }}>{t('monitor.error', { msg: error() })}</Text>
        </View>
      </If>

      <If when={snap()} else={<View style={{ ...card, padding: 12, alignItems: 'center' }}><Text style={{ fontSize: 12, color: colors().muted }}>{t('common.loading')}</Text></View>}>
        {(data) => (
          <View style={{ gap: 8 }}>
            <View testID="monitor-metrics-card" style={{ ...card, padding: 10, gap: 10 }}>
              <MeterBar testID="monitor-cpu-meter" label={t('monitor.cpu')} meta={t('monitor.cores', { n: data().cores })} pct={data().cpu_percent} />
              <MeterBar testID="monitor-mem-meter" label={t('monitor.memory')} meta={formatBytes(data().mem_used_bytes) + ' / ' + formatBytes(data().mem_total_bytes)} pct={pctOf(data().mem_used_bytes, data().mem_total_bytes)} />
              <MeterBar
                testID="monitor-disk-meter"
                label={t('monitor.disk') + (data().disk_mount ? ' (' + data().disk_mount + ')' : '')}
                meta={data().disk_total_bytes > 0 ? formatBytes(data().disk_used_bytes) + ' / ' + formatBytes(data().disk_total_bytes) : t('monitor.unavailable')}
                pct={pctOf(data().disk_used_bytes, data().disk_total_bytes)}
              />
              <View testID="monitor-net-row" style={{ ...row, paddingTop: 6, borderTopWidth: 1, borderColor: colors().line }}>
                <Text style={{ fontSize: 11.5, fontWeight: 600, color: colors().ink, flex: 1 }}>{t('monitor.network')}</Text>
                <Text style={{ fontFamily: monoFont(), fontSize: 11, color: colors().secondary, fontVariant: ['tabular-nums'] }}>
                  {data().net_down_bps != null || data().net_up_bps != null
                    ? `↓ ${formatRate(data().net_down_bps)} / ↑ ${formatRate(data().net_up_bps)}`
                    : t('monitor.unavailable')}
                </Text>
              </View>
            </View>

            <View testID="monitor-top-procs" style={{ ...card, padding: 10, gap: 6 }}>
              <Text style={{ fontSize: 11, fontWeight: 600, color: colors().muted }}>{t('monitor.topProcs')}</Text>
              <If when={data().top_processes.length > 0} else={<Text style={{ fontSize: 11.5, color: colors().muted }}>{t('monitor.noProcs')}</Text>}>
                <Each of={data().top_processes} key={(proc) => String(proc.pid)}>
                  {(proc) => (
                    <View style={{ ...row, gap: 6, paddingVertical: 3, borderTopWidth: 1, borderColor: colors().line }}>
                      <Text style={{ flex: 1, fontFamily: monoFont(), fontSize: 11.5, color: colors().ink, numberOfLines: 1 }}>{proc().name}</Text>
                      <Text style={{ fontFamily: monoFont(), fontSize: 11, fontWeight: 600, color: meterColor(proc().cpu_percent), fontVariant: ['tabular-nums'] }}>
                        {proc().cpu_percent.toFixed(1) + '%'}
                      </Text>
                      <Text style={{ fontFamily: monoFont(), fontSize: 11, color: colors().secondary, fontVariant: ['tabular-nums'], minWidth: 56, textAlign: 'right' }}>
                        {formatBytes(proc().memory_bytes)}
                      </Text>
                    </View>
                  )}
                </Each>
              </If>
            </View>
          </View>
        )}
      </If>
    </Scroll>
  );
}
