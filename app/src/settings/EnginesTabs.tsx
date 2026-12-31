import { Clipboard, signal, Text, View } from 'nsh';
import { Input, Slider } from 'nsh/base';
import { colors } from '../theme';
import { t } from '../i18n';
import type {
  ApprovedAppEntry,
  BrowserConfig,
  BrowserRelayStatus,
  ComputerActionLogEntry,
  ComputerConfig,
  ComputerDoctorReport,
  DesktopAppInfo,
  TokenPreviewResult,
  TokenSavingsSnapshot,
} from '../types';
import type { Workspace } from '../workspace';
import { Action, Field, Flag, Segments, card, label, row, wrap } from '../components/kit';
import { Icon } from '../components/icons';

function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'k';
  return String(Math.max(0, Math.round(n)));
}

function cacheHitPercent(snap: TokenSavingsSnapshot): number {
  const hits = snap.provider_cache_read_tokens;
  const total = hits + snap.provider_cache_write_tokens + snap.provider_uncached_input_tokens;
  if (total <= 0) return 0;
  return Math.round((hits / total) * 100);
}

const MCP_PROXY_JSON = JSON.stringify(
  {
    mcpServers: {
      negiko: {
        command: 'negikod',
        args: ['mcp-proxy'],
      },
    },
  },
  null,
  2,
);

// ═════════════════════════════════════════════════════════════════════════════
// PAGE 7: TOKEN SAVER
// ═════════════════════════════════════════════════════════════════════════════

export function TokenSaverTab(props: { w: Workspace }) {
  const { w } = props;
  const ts = () => w.v7Settings().toksave;
  const snap = () => w.tokenSavings();
  const netSaved = () => {
    const s = snap();
    return s ? s.saved_tool_tokens + s.lazy_schema_saved_tokens : 0;
  };
  const avgPct = () => {
    const s = snap();
    if (!s || s.raw_tool_tokens <= 0) return 0;
    return Math.round((s.saved_tool_tokens / s.raw_tool_tokens) * 100);
  };
  const copied = signal(false);
  const labInput = signal('test result: ok. 42 passed; 0 failed\n' + '   Compiling dep v0.1.0\n'.repeat(12));
  const labResult = signal<TokenPreviewResult | null>(null);
  const labRunning = signal(false);
  const skeletonInput = signal(String(ts().skeleton_lines));
  const budgetInput = signal(String(ts().tool_token_budget));

  const runPreview = () => {
    const content = labInput();
    if (!content.trim() || labRunning()) return;
    labRunning.set(true);
    void w
      .requestNode({
        op: 'token.preview_compress',
        kind: 'auto',
        target: 'sample',
        content,
        text: content,
      })
      .then((r) => {
        if (r.op === 'token.preview_result' || r.op === 'token.preview_compressed') {
          const savedPct =
            r.saved_percent ??
            (r.raw_tokens > 0
              ? Math.round(((r.raw_tokens - r.compressed_tokens) / r.raw_tokens) * 100)
              : 0);
          labResult.set({
            ...r,
            saved_percent: savedPct,
            elapsed_us: r.duration_us ?? r.elapsed_us ?? 0,
            compressed_text: r.compressed ?? r.compressed_text ?? '',
          });
        }
      })
      .catch((e) => w.fail(e))
      .finally(() => labRunning.set(false));
  };

  const resetLedger = () =>
    void w.run(async () => {
      const r = await w.requestNode({ op: 'token.savings_reset' });
      if (r.op === 'token.savings_state') w.tokenSavings.set(r.snapshot);
      else await w.refreshTokenSavings();
    });

  const StatTile = (p: { title: string; value: string; accent?: boolean }) => (
    <View
      style={{
        flex: 1,
        minWidth: 120,
        padding: 10,
        borderRadius: 9,
        backgroundColor: colors().subtle,
        borderWidth: 1,
        borderColor: colors().line,
        gap: 3,
      }}
    >
      <Text style={{ fontSize: 10.5, color: colors().muted, numberOfLines: 1 }}>{p.title}</Text>
      <Text
        style={{
          fontSize: 15,
          fontWeight: 700,
          color: p.accent ? colors().jade : colors().ink,
          fontVariant: ['tabular-nums'],
        }}
      >
        {p.value}
      </Text>
    </View>
  );

  return (
    <View testID="settings-page-toksave" style={{ gap: 14 }}>
      {/* 5-Metric Dashboard + By-Source Bar Chart + Recent Table */}
      <View testID="settings-toksave-card" style={card}>
        <View style={{ ...row, gap: 6 }}>
          <Icon name="activity" size={14} color={colors().jade} />
          <Text style={{ ...label, flex: 1 }}>{t('toksave.title')}</Text>
          <Action
            size="xs"
            variant="ghost"
            icon="refresh"
            id="refresh-toksave"
            text={t('common.refresh')}
            on={() => void w.refreshTokenSavings()}
          />
          <Action
            size="xs"
            danger
            id="reset-toksave-ledger"
            text={t('toksave.resetLedger')}
            on={resetLedger}
          />
        </View>
        <If
          when={snap()}
          else={<Text style={{ fontSize: 12, color: colors().muted }}>{t('toksave.empty')}</Text>}
        >
          {(s) => (
            <View style={{ gap: 10 }}>
              <View style={{ ...wrap, gap: 8 }}>
                <StatTile title={t('toksave.netSaved')} value={formatCompactTokens(netSaved())} accent={netSaved() > 0} />
                <StatTile title={t('toksave.avgCompression')} value={`${avgPct()}%`} accent />
                <StatTile
                  title={t('toksave.toolCompress')}
                  value={`${formatCompactTokens(s().raw_tool_tokens)} → ${formatCompactTokens(s().compressed_tool_tokens)}`}
                />
                <StatTile
                  title={t('toksave.dedupAndLazy')}
                  value={t('toksave.dedupHits', {
                    hits: s().dedup_hits,
                    lazy: formatCompactTokens(s().lazy_schema_saved_tokens),
                  })}
                />
                <StatTile
                  title={t('toksave.cacheHits')}
                  value={`${formatCompactTokens(s().provider_cache_read_tokens)} · ${cacheHitPercent(s())}%`}
                />
              </View>

              <If when={(s().by_source?.length ?? 0) > 0}>
                <View style={{ gap: 6, paddingTop: 4 }}>
                  <Text style={label}>{t('toksave.bySourceTitle')}</Text>
                  <Each of={s().by_source!} key={(src) => src.source}>
                    {(src) => {
                      const pct = () =>
                        src().raw_tokens > 0
                          ? Math.min(100, Math.round((src().saved_tokens / src().raw_tokens) * 100))
                          : 0;
                      return (
                        <View style={{ gap: 3 }}>
                          <View style={row}>
                            <Text style={{ flex: 1, fontFamily: 'monospace', fontSize: 11.5, color: colors().ink }}>
                              {src().source}
                            </Text>
                            <Text style={{ fontSize: 11, color: colors().jade, fontVariant: ['tabular-nums'] }}>
                              {`-${formatCompactTokens(src().saved_tokens)} (${pct()}%)`}
                            </Text>
                          </View>
                          <View style={{ height: 5, borderRadius: 3, backgroundColor: colors().subtle, overflow: 'hidden' }}>
                            <View style={{ height: 5, width: `${pct()}%`, backgroundColor: colors().jade }} />
                          </View>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </If>

              <If when={(s().recent?.length ?? 0) > 0}>
                <View style={{ gap: 4, paddingTop: 4 }}>
                  <Text style={label}>{t('toksave.recentTitle')}</Text>
                  <Each of={s().recent!.slice(0, 6)} key={(entry) => entry.id}>
                    {(entry) => {
                      const savedPct = () => {
                        const e = entry();
                        if (e.saved_percent != null) return Math.round(e.saved_percent);
                        const saved = e.saved_tokens ?? Math.max(0, e.raw_tokens - e.compressed_tokens);
                        return e.raw_tokens > 0 ? Math.round((saved / e.raw_tokens) * 100) : 0;
                      };
                      const us = () => entry().duration_us ?? entry().elapsed_us ?? 0;
                      return (
                        <View style={{ ...row, paddingVertical: 3, borderTopWidth: 1, borderColor: colors().line }}>
                          <Text style={{ flex: 1, fontFamily: 'monospace', fontSize: 11, color: colors().ink }}>
                            {entry().source}
                          </Text>
                          <Text style={{ fontSize: 11, color: colors().secondary, fontVariant: ['tabular-nums'] }}>
                            {`${entry().raw_tokens} → ${entry().compressed_tokens} (-${savedPct()}%) · ${us()}µs`}
                          </Text>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </If>
            </View>
          )}
        </If>
      </View>

      {/* Granular Strategy Toggles */}
      <View style={card}>
        <Text style={label}>{t('toksave.strategyCard')}</Text>
        <Flag id="toksave-enabled" text={t('toksave.enabled')} checked={ts().enabled} set={(enabled) => void w.patchV7Settings({ toksave: { enabled } })} />
        <Flag id="toksave-cli-fold" text={t('toksave.cliFolding')} checked={ts().cli_folding} set={(cli_folding) => void w.patchV7Settings({ toksave: { cli_folding } })} />
        <Flag id="toksave-ansi" text={t('toksave.ansiScrub')} checked={ts().ansi_scrub} set={(ansi_scrub) => void w.patchV7Settings({ toksave: { ansi_scrub } })} />
        <Flag id="toksave-dedup" text={t('toksave.readDedup')} checked={ts().read_dedup} set={(read_dedup) => void w.patchV7Settings({ toksave: { read_dedup } })} />
        <Flag id="toksave-lockfile" text={t('toksave.stripLockfile')} checked={ts().strip_lockfile_diffs} set={(strip_lockfile_diffs) => void w.patchV7Settings({ toksave: { strip_lockfile_diffs } })} />
        <Flag id="toksave-lazy" text={t('toksave.lazySchema')} checked={ts().lazy_tool_schema} set={(lazy_tool_schema) => void w.patchV7Settings({ toksave: { lazy_tool_schema } })} />
        <Flag id="toksave-cache-pin" text={t('toksave.cachePin')} checked={ts().prompt_cache_pin} set={(prompt_cache_pin) => void w.patchV7Settings({ toksave: { prompt_cache_pin } })} />
        <View style={{ ...row, gap: 8 }}>
          <View style={{ flex: 1 }}>
            <Field
              id="toksave-skeleton-lines"
              title={t('toksave.skeletonLines')}
              value={skeletonInput}
              submit={() =>
                void w.patchV7Settings({
                  toksave: { skeleton_lines: Number(skeletonInput()) || 250 },
                })
              }
            />
          </View>
          <View style={{ flex: 1 }}>
            <Field
              id="toksave-budget"
              title={t('toksave.tokenBudget')}
              value={budgetInput}
              submit={() =>
                void w.patchV7Settings({
                  toksave: { tool_token_budget: Number(budgetInput()) || 4000 },
                })
              }
            />
          </View>
        </View>
      </View>

      {/* Compression Preview Lab */}
      <View testID="toksave-preview-lab" style={card}>
        <View style={{ ...row, gap: 6 }}>
          <Icon name="zap" size={14} color={colors().jade} />
          <Text style={{ ...label, flex: 1 }}>{t('toksave.labTitle')}</Text>
          <Action
            size="xs"
            primary
            icon="play"
            id="run-toksave-preview"
            text={labRunning() ? t('p1.testing') : t('toksave.labRun')}
            disabled={labRunning()}
            on={runPreview}
          />
        </View>
        <Input
          testID="toksave-lab-input"
          multiline
          placeholder={t('toksave.labPlaceholder')}
          value={labInput()}
          onChange={(e) => labInput.set(e.value)}
          style={{
            height: 74,
            padding: 9,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: colors().lineStrong,
            backgroundColor: colors().subtle,
            color: colors().ink,
            fontFamily: 'monospace',
            fontSize: 11.5,
          }}
        />
        <If when={labResult()}>
          {(res) => {
            const pct = () => {
              const r = res();
              if (r.saved_percent != null) return Math.round(r.saved_percent);
              return r.raw_tokens > 0
                ? Math.round(((r.raw_tokens - r.compressed_tokens) / r.raw_tokens) * 100)
                : 0;
            };
            const us = () => res().duration_us ?? res().elapsed_us ?? 0;
            const outText = () => res().compressed ?? res().compressed_text ?? '';
            return (
              <View testID="toksave-lab-result" style={{ gap: 6 }}>
                <Text style={{ fontSize: 12, fontWeight: 600, color: colors().jade }}>
                  {t('toksave.labStats', {
                    raw: res().raw_tokens,
                    comp: res().compressed_tokens,
                    pct: pct(),
                    us: us(),
                  })}
                </Text>
                <View
                  selectable
                  style={{
                    padding: 9,
                    borderRadius: 8,
                    backgroundColor: colors().canvas,
                    borderWidth: 1,
                    borderColor: colors().line,
                  }}
                >
                  <Text style={{ fontFamily: 'monospace', fontSize: 11.5, color: colors().ink }}>
                    {outText()}
                  </Text>
                </View>
              </View>
            );
          }}
        </If>
      </View>

      {/* External CLI MCP Proxy Card */}
      <View testID="settings-mcp-proxy-card" style={card}>
        <View style={{ ...row, gap: 8 }}>
          <Icon name="terminal" size={14} color={colors().jade} />
          <Text style={{ ...label, flex: 1 }}>{t('mcpProxy.title')}</Text>
          <Action
            size="xs"
            variant="subtle"
            icon={copied() ? 'check' : 'copy'}
            id="copy-mcp-proxy-config"
            text={copied() ? t('mcpProxy.copied') : t('mcpProxy.copyConfig')}
            on={() => {
              void Clipboard.writeText(MCP_PROXY_JSON);
              copied.set(true);
              setTimeout(() => copied.set(false), 1800);
            }}
          />
        </View>
        <Text style={{ fontSize: 12, color: colors().secondary, lineHeight: 17 }}>
          {t('mcpProxy.desc')}
        </Text>
        <View
          selectable
          style={{
            padding: 10,
            borderRadius: 8,
            backgroundColor: colors().canvas,
            borderWidth: 1,
            borderColor: colors().line,
          }}
        >
          <Text style={{ fontFamily: 'monospace', fontSize: 11.5, color: colors().ink, lineHeight: 17 }}>
            {MCP_PROXY_JSON}
          </Text>
        </View>
        <Text style={{ fontFamily: 'monospace', fontSize: 11, color: colors().muted }}>
          {t('mcpProxy.execTip')}
        </Text>
      </View>
    </View>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// PAGE 8: BROWSERUSE
// ═════════════════════════════════════════════════════════════════════════════

export function BrowserUseTab(props: { w: Workspace }) {
  const { w } = props;
  const config = signal<BrowserConfig>({
    driver: 'extension_relay',
    cdp_browser_path: '',
    cdp_headless: false,
    cdp_viewport_width: 1280,
    cdp_viewport_height: 800,
    allowed_local_ports: [3000, 5173, 8080],
    strict_high_risk: true,
    webp_quality: 72,
    relay_port: 19450,
  });
  const relay = signal<BrowserRelayStatus>({
    connected: false,
    browser_name: null,
    extension_dir: '~/Negiko/browser-extension',
    port: 19450,
    token: '',
  });
  const portsText = signal('3000, 5173, 8080');
  const cdpPath = signal('');
  const advOpen = signal(false);
  const statusMsg = signal('');
  const testUrl = signal('https://example.com');
  const testOutput = signal('');
  const testLoading = signal(false);

  const normalizeBrowserConfig = (raw: BrowserConfig): BrowserConfig => ({
    ...raw,
    cdp_browser_path: raw.chrome_path ?? raw.cdp_browser_path ?? '',
    chrome_path: raw.chrome_path ?? raw.cdp_browser_path ?? '',
    cdp_headless: raw.headless ?? raw.cdp_headless ?? false,
    headless: raw.headless ?? raw.cdp_headless ?? false,
    cdp_viewport_width: raw.viewport_w ?? raw.cdp_viewport_width ?? 1280,
    viewport_w: raw.viewport_w ?? raw.cdp_viewport_width ?? 1280,
    cdp_viewport_height: raw.viewport_h ?? raw.cdp_viewport_height ?? 800,
    viewport_h: raw.viewport_h ?? raw.cdp_viewport_height ?? 800,
    strict_high_risk: raw.require_high_risk_approval ?? raw.strict_high_risk ?? true,
    require_high_risk_approval: raw.require_high_risk_approval ?? raw.strict_high_risk ?? true,
    relay_port: raw.relay_port ?? 19450,
  });

  const applyRelayState = (r?: BrowserRelayStatus) => {
    if (!r) return;
    relay.set({
      ...r,
      port: r.relay_port ?? r.port ?? 19450,
      relay_port: r.relay_port ?? r.port ?? 19450,
      token: r.token ?? r.auth_token_preview ?? relay().token,
    });
  };

  const load = () => {
    void w
      .requestNode({ op: 'browser.config_get' })
      .then((r) => {
        if (r.op === 'browser.config_state') {
          const norm = normalizeBrowserConfig(r.config);
          config.set(norm);
          portsText.set(norm.allowed_local_ports.join(', '));
          cdpPath.set(norm.cdp_browser_path || '');
          applyRelayState(r.relay);
        }
      })
      .catch(() => {});
  };
  queueMicrotask(load);

  const saveConfig = (patch: Partial<BrowserConfig>) => {
    const next = normalizeBrowserConfig({ ...config(), ...patch });
    config.set(next);
    void w
      .requestNode({ op: 'browser.config_set', config: next })
      .then((r) => {
        if (r.op === 'browser.config_state') {
          config.set(normalizeBrowserConfig(r.config));
          applyRelayState(r.relay);
        }
      })
      .catch(() => {});
  };

  const exportExt = () =>
    void w.run(async () => {
      const r = await w.requestNode({ op: 'browser.relay_export' });
      if (r.op === 'browser.relay_exported') {
        relay.update((cur) => ({ ...cur, extension_dir: r.extension_dir }));
        statusMsg.set(`✓ ${r.extension_dir}`);
      } else if (r.op === 'browser.config_state') {
        config.set(normalizeBrowserConfig(r.config));
        applyRelayState(r.relay);
        statusMsg.set(`✓ ${r.relay?.extension_dir || relay().extension_dir}`);
      }
    });

  const launchBrowser = () =>
    void w.run(async () => {
      const r = await w.requestNode({ op: 'browser.relay_launch' });
      if (r.op === 'browser.relay_launched') {
        statusMsg.set(`✓ ${r.browser_name || 'Chrome'}`);
      } else if (r.op === 'browser.config_state') {
        config.set(normalizeBrowserConfig(r.config));
        applyRelayState(r.relay);
        statusMsg.set(`✓ ${r.relay?.browser_name || 'Chrome'}`);
      }
    });

  const fetchToken = (rotate: boolean) =>
    void w.run(async () => {
      const r = await w.requestNode({
        op: rotate ? 'browser.relay_rotate_token' : 'browser.relay_token',
      });
      if (r.op === 'browser.relay_token_state' || r.op === 'browser.relay_token_value') {
        relay.update((cur) => ({
          ...cur,
          token: r.token,
          port: r.port ?? cur.relay_port ?? cur.port ?? 19450,
        }));
      }
    });

  const runSnapshotTest = () => {
    if (!testUrl().trim() || testLoading()) return;
    testLoading.set(true);
    void w
      .requestNode({
        op: 'bot.browser_tool_call',
        thread_id: 'settings-test',
        name: 'browser_open',
        arguments: { url: testUrl().trim() },
      })
      .then((r) => {
        if (r.op === 'browser.session_output') {
          const out = r.output;
          testOutput.set(
            `[${out.raw_tokens} → ${out.emitted_tokens} tokens]\n${out.text}`,
          );
        }
      })
      .catch((e) => testOutput.set(String(e)))
      .finally(() => testLoading.set(false));
  };

  return (
    <View testID="settings-page-browser" style={{ gap: 14 }}>
      {/* Dual Driver Switch */}
      <View style={card}>
        <Text style={label}>{t('browser.driverCard')}</Text>
        <Segments
          items={['extension_relay', 'isolated_cdp']}
          labels={{
            extension_relay: t('browser.driver.relay'),
            isolated_cdp: t('browser.driver.cdp'),
          }}
          value={config().driver}
          set={(v) => saveConfig({ driver: v as BrowserConfig['driver'] })}
        />

        <If
          when={config().driver === 'extension_relay'}
          else={
            <View testID="browser-cdp-panel" style={{ gap: 8, paddingTop: 4 }}>
              <Field
                id="browser-cdp-path"
                title={t('browser.cdpPath')}
                value={cdpPath}
                placeholder="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
                submit={() =>
                  saveConfig({
                    cdp_browser_path: cdpPath().trim(),
                    chrome_path: cdpPath().trim(),
                  })
                }
              />
              <Flag
                id="browser-cdp-headless"
                text={t('browser.cdpHeadless')}
                checked={!!(config().headless ?? config().cdp_headless)}
                set={(headless) => saveConfig({ cdp_headless: headless, headless })}
              />
            </View>
          }
        >
          <View testID="browser-relay-panel" style={{ gap: 10, paddingTop: 4 }}>
            <View style={{ ...row, gap: 8 }}>
              <View
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 4,
                  backgroundColor: relay().connected ? colors().jade : colors().amber,
                }}
              />
              <Text style={{ fontSize: 13, fontWeight: 600, color: colors().ink, flex: 1 }}>
                {relay().connected
                  ? t('browser.relayConnected', { browser: relay().browser_name || 'Chrome' })
                  : t('browser.relayDisconnected')}
              </Text>
              <Text style={{ fontFamily: 'monospace', fontSize: 11, color: colors().muted }}>
                {relay().extension_dir}
              </Text>
            </View>
            <View style={{ gap: 4, paddingLeft: 4 }}>
              <Text style={{ fontSize: 12, color: colors().secondary }}>{t('browser.relayStep1')}</Text>
              <Text style={{ fontSize: 12, color: colors().secondary }}>{t('browser.relayStep2')}</Text>
              <Text style={{ fontSize: 12, color: colors().secondary }}>{t('browser.relayStep3')}</Text>
            </View>
            <View style={{ ...wrap, gap: 6 }}>
              <Action
                size="xs"
                primary
                icon="folderOpen"
                id="browser-relay-export"
                text={t('browser.exportExt')}
                on={exportExt}
              />
              <Action
                size="xs"
                variant="subtle"
                icon="copy"
                id="browser-copy-ext-url"
                text={t('browser.copyExtensionsUrl')}
                on={() => {
                  void Clipboard.writeText('chrome://extensions');
                  statusMsg.set('✓ chrome://extensions');
                }}
              />
              <Action
                size="xs"
                variant="subtle"
                icon="globe"
                id="browser-relay-launch"
                text={t('browser.launchWithExt')}
                on={launchBrowser}
              />
              <Action
                size="xs"
                variant="ghost"
                icon={advOpen() ? 'chevronDown' : 'chevronRight'}
                id="browser-relay-advanced"
                text={t('browser.advancedRelay')}
                on={() => {
                  const next = !advOpen();
                  advOpen.set(next);
                  if (next && !relay().token) fetchToken(false);
                }}
              />
            </View>
            <If when={statusMsg()}>
              <Text style={{ fontSize: 11.5, color: colors().jade }}>{statusMsg()}</Text>
            </If>
            <If when={advOpen()}>
              <View
                style={{
                  padding: 10,
                  borderRadius: 9,
                  backgroundColor: colors().subtle,
                  borderWidth: 1,
                  borderColor: colors().line,
                  gap: 6,
                }}
              >
                <Text style={{ fontFamily: 'monospace', fontSize: 11.5, color: colors().ink }}>
                  {(() => {
                    const r = relay();
                    const port = r.relay_port ?? r.port ?? 19450;
                    const tok = r.token ?? r.auth_token_preview ?? '';
                    const preview = tok ? tok.slice(0, 8) + '••••' : '••••••••';
                    return `ws://127.0.0.1:${port}  ·  Token: ${preview}`;
                  })()}
                </Text>
                <View style={row}>
                  <Action
                    size="xs"
                    variant="subtle"
                    icon="copy"
                    text={t('common.copy')}
                    on={() => {
                      const r = relay();
                      void Clipboard.writeText(r.token ?? r.auth_token_preview ?? '');
                    }}
                  />
                  <Action
                    size="xs"
                    variant="subtle"
                    icon="refresh"
                    id="browser-rotate-token"
                    text={t('browser.rotateToken')}
                    on={() => fetchToken(true)}
                  />
                </View>
              </View>
            </If>
          </View>
        </If>
      </View>

      {/* Security & Local Dev Ports */}
      <View style={card}>
        <Text style={label}>{t('browser.securityCard')}</Text>
        <View style={{ ...row, gap: 6 }}>
          <View style={{ flex: 1 }}>
            <Field
              id="browser-local-ports"
              title={t('browser.localPorts')}
              value={portsText}
              placeholder="3000, 5173, 8080"
              submit={() =>
                saveConfig({
                  allowed_local_ports: portsText()
                    .split(',')
                    .map((x) => Number(x.trim()))
                    .filter((n) => Number.isInteger(n) && n > 0 && n <= 65535),
                })
              }
            />
          </View>
          <Action
            size="xs"
            primary
            id="save-browser-ports"
            text={t('common.save')}
            on={() =>
              saveConfig({
                allowed_local_ports: portsText()
                  .split(',')
                  .map((x) => Number(x.trim()))
                  .filter((n) => Number.isInteger(n) && n > 0 && n <= 65535),
              })
            }
          />
        </View>
        <Flag
          id="browser-strict-risk"
          text={t('browser.strictRisk')}
          checked={!!(config().require_high_risk_approval ?? config().strict_high_risk)}
          set={(strict) =>
            saveConfig({ strict_high_risk: strict, require_high_risk_approval: strict })
          }
        />
        <Text style={{ fontSize: 12, color: colors().secondary }}>
          {t('browser.webpQuality', { q: config().webp_quality })}
        </Text>
        <Slider
          accessibilityLabel="WebP Quality"
          min={30}
          max={95}
          step={5}
          value={config().webp_quality}
          onChange={(e) => saveConfig({ webp_quality: Number(e.value) })}
        />
      </View>

      {/* Live Snapshot Test Card */}
      <View testID="browser-snapshot-test" style={card}>
        <Text style={label}>{t('browser.testCard')}</Text>
        <View style={{ ...row, gap: 6 }}>
          <View style={{ flex: 1 }}>
            <Field
              id="browser-test-url"
              title="URL"
              value={testUrl}
              placeholder={t('browser.testUrlPlaceholder')}
              submit={runSnapshotTest}
            />
          </View>
          <Action
            size="xs"
            primary
            icon="play"
            id="browser-run-snapshot"
            text={testLoading() ? t('p1.testing') : t('browser.testRun')}
            disabled={testLoading()}
            on={runSnapshotTest}
          />
        </View>
        <If when={testOutput()}>
          <View
            selectable
            style={{
              padding: 9,
              borderRadius: 8,
              backgroundColor: colors().canvas,
              borderWidth: 1,
              borderColor: colors().line,
            }}
          >
            <Text style={{ fontFamily: 'monospace', fontSize: 11.5, color: colors().ink }}>
              {testOutput()}
            </Text>
          </View>
        </If>
      </View>
    </View>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// PAGE 9: COMPUTERUSE
// ═════════════════════════════════════════════════════════════════════════════

export function ComputerUseTab(props: { w: Workspace }) {
  const { w } = props;
  const report = signal<ComputerDoctorReport | null>(null);
  const doctorError = signal('');
  const doctorLoading = signal(false);
  const selfCheckSummary = signal('');
  const config = signal<ComputerConfig>({
    ask_before_new_app: true,
    strict_high_risk: true,
    action_logging: true,
  });
  const approvedApps = signal<ApprovedAppEntry[]>([]);
  const newAppBundle = signal('');
  const newAppName = signal('');
  const auditLogs = signal<ComputerActionLogEntry[]>([]);
  const desktopApps = signal<DesktopAppInfo[]>([]);
  const axSnapshot = signal('');

  const targetNode = () => {
    const local = w.local.nodes().find((n) => n.online);
    if (local) return local.node_id;
    return w.cloud.nodes().find((n) => n.online && n.security_mode === 'full_trust')?.node_id ?? null;
  };

  const checkDoctor = () => {
    const nid = targetNode();
    if (!nid || doctorLoading()) return;
    doctorLoading.set(true);
    doctorError.set('');
    void w.studio
      .request(nid, { op: 'computer.doctor' })
      .then((r) => {
        if (r.op === 'computer.output' && r.output.doctor) {
          report.set(r.output.doctor);
        } else if (r.op === 'computer.output' && r.output.gate) {
          const g = r.output.gate;
          doctorError.set('guidance' in g ? g.guidance : g.reason);
        }
      })
      .catch((e) => doctorError.set(e instanceof Error ? e.message : String(e)))
      .finally(() => doctorLoading.set(false));
  };

  const loadComputerState = () => {
    const nid = targetNode();
    if (!nid) return;
    void w.studio
      .request(nid, { op: 'computer.config_get' })
      .then((r) => {
        if (r.op === 'computer.config_state') {
          config.set(r.config);
          approvedApps.set(r.approvals ?? r.approved_apps ?? []);
        }
      })
      .catch(() => {});
    void w.studio
      .request(nid, { op: 'computer.action_log_query', limit: 15 })
      .then((r) => {
        if (r.op === 'computer.action_log_state' || r.op === 'computer.action_log') {
          auditLogs.set(r.entries);
        }
      })
      .catch(() => {});
  };

  queueMicrotask(() => {
    if (targetNode()) {
      checkDoctor();
      loadComputerState();
    }
  });

  const patchConfig = (patch: Partial<ComputerConfig>) => {
    const next = { ...config(), ...patch };
    config.set(next);
    const nid = targetNode();
    if (!nid) return;
    void w.studio
      .request(nid, { op: 'computer.config_set', config: next })
      .then((r) => {
        if (r.op === 'computer.config_state') {
          config.set(r.config);
          approvedApps.set(r.approvals ?? r.approved_apps ?? []);
        }
      })
      .catch(() => {});
  };

  const openPrivacy = (pane: 'accessibility' | 'screen_recording') => {
    const nid = targetNode();
    if (!nid) return;
    void w.studio
      .request(nid, { op: 'computer.open_privacy', pane })
      .then(() => {
        w.pushToast({ title: `Opened ${pane} privacy settings`, tone: 'info' });
      })
      .catch((e) => w.fail(e));
  };

  const runSelfTest = () => {
    const nid = targetNode();
    if (!nid) return;
    void w.run(async () => {
      const r = await w.studio.request(nid, { op: 'computer.doctor' });
      if (r.op === 'computer.output' && r.output.doctor) {
        report.set(r.output.doctor);
        const d = r.output.doctor;
        selfCheckSummary.set(
          `Engine: ✓ (${d.platform}) · AX: ${d.ax_trusted ? '✓' : '✗'} · Capture: ${d.window_capture_ready ? '✓' : '✗'}`,
        );
      }
    });
  };

  const grantApp = () => {
    const nid = targetNode();
    const bid = newAppBundle().trim();
    const nm = newAppName().trim() || bid;
    if (!nid || !bid) return;
    void w.studio
      .request(nid, { op: 'computer.approval_grant', bundle_id: bid, app_name: nm, name: nm })
      .then((r) => {
        if (r.op === 'computer.config_state') {
          approvedApps.set(r.approvals ?? r.approved_apps ?? []);
          newAppBundle.set('');
          newAppName.set('');
        }
      })
      .catch((e) => w.fail(e));
  };

  const revokeApp = (bundleId: string) => {
    const nid = targetNode();
    if (!nid) return;
    void w.studio
      .request(nid, { op: 'computer.approval_revoke', bundle_id: bundleId })
      .then((r) => {
        if (r.op === 'computer.config_state') {
          approvedApps.set(r.approvals ?? r.approved_apps ?? []);
        }
      })
      .catch((e) => w.fail(e));
  };

  const listWindows = () => {
    const nid = targetNode();
    if (!nid) return;
    void w.studio
      .request(nid, { op: 'computer.list_apps' })
      .then((r) => {
        if (r.op === 'computer.output' && r.output.apps) {
          desktopApps.set(r.output.apps);
        }
      })
      .catch((e) => w.fail(e));
  };

  const Badge = (p: { labelText: string; ready: boolean; onOpenPrivacy: () => void; btnId: string; btnText: string }) => (
    <View
      style={{
        flex: 1,
        minWidth: 210,
        padding: 10,
        borderRadius: 9,
        backgroundColor: colors().subtle,
        borderWidth: 1,
        borderColor: colors().line,
        gap: 6,
      }}
    >
      <View style={{ ...row, gap: 6 }}>
        <View
          style={{
            width: 8,
            height: 8,
            borderRadius: 4,
            backgroundColor: p.ready ? colors().jade : colors().amber,
          }}
        />
        <Text style={{ flex: 1, fontSize: 12, fontWeight: 600, color: colors().ink }}>
          {p.labelText}
        </Text>
        <Text style={{ fontSize: 11, fontWeight: 600, color: p.ready ? colors().jade : colors().amber }}>
          {p.ready ? t('computer.ready') : t('computer.missing')}
        </Text>
      </View>
      <Action size="xs" variant="subtle" id={p.btnId} text={p.btnText} on={p.onOpenPrivacy} />
    </View>
  );

  return (
    <View testID="settings-page-computer" style={{ gap: 14 }}>
      {/* Permissions & Self-Check */}
      <View testID="settings-computer-doctor" style={card}>
        <View style={{ ...row, gap: 8 }}>
          <Icon name="cpu" size={14} color={colors().jade} />
          <Text style={{ ...label, flex: 1 }}>{t('computer.doctorTitle')}</Text>
          <Action
            size="xs"
            variant="subtle"
            icon="shield"
            id="computer-self-test"
            text={t('computer.runSelfTest')}
            disabled={!targetNode()}
            on={runSelfTest}
          />
          <Action
            size="xs"
            variant="ghost"
            icon="refresh"
            id="refresh-computer-doctor"
            text={t('computer.recheck')}
            disabled={doctorLoading() || !targetNode()}
            on={checkDoctor}
          />
        </View>
        <If
          when={report()}
          else={
            <Text style={{ fontSize: 12, color: colors().muted }}>
              {doctorError() || (doctorLoading() ? t('common.loading') : t('computer.unavailable'))}
            </Text>
          }
        >
          {(doc) => (
            <View style={{ gap: 8 }}>
              <View style={{ ...wrap, gap: 8 }}>
                <Badge
                  labelText={t('computer.axLabel')}
                  ready={doc().ax_trusted}
                  btnId="open-ax-privacy"
                  btnText={t('computer.openAxPrivacy')}
                  onOpenPrivacy={() => openPrivacy('accessibility')}
                />
                <Badge
                  labelText={t('computer.captureLabel')}
                  ready={doc().window_capture_ready}
                  btnId="open-screen-privacy"
                  btnText={t('computer.openScreenPrivacy')}
                  onOpenPrivacy={() => openPrivacy('screen_recording')}
                />
              </View>
              <If when={(!doc().ax_trusted || !doc().window_capture_ready) && doc().guidance}>
                <Text style={{ fontSize: 11.5, color: colors().secondary, lineHeight: 17 }}>
                  {doc().guidance}
                </Text>
              </If>
              <If when={selfCheckSummary()}>
                <Text style={{ fontFamily: 'monospace', fontSize: 11.5, color: colors().jade }}>
                  {selfCheckSummary()}
                </Text>
              </If>
            </View>
          )}
        </If>
      </View>

      {/* Policy Switches */}
      <View style={card}>
        <Text style={label}>{t('computer.policyCard')}</Text>
        <Flag
          id="computer-ask-new-app"
          text={t('computer.askNewApp')}
          checked={config().ask_before_new_app}
          set={(ask_before_new_app) => patchConfig({ ask_before_new_app })}
        />
        <Flag
          id="computer-strict-risk"
          text={t('computer.strictRisk')}
          checked={config().strict_high_risk}
          set={(strict_high_risk) => patchConfig({ strict_high_risk })}
        />
        <Flag
          id="computer-action-logging"
          text={t('computer.actionLogging')}
          checked={config().action_logging}
          set={(action_logging) => patchConfig({ action_logging })}
        />
      </View>

      {/* Approved Apps Allowlist */}
      <View testID="computer-approved-apps" style={card}>
        <Text style={label}>{t('computer.approvedAppsCard')}</Text>
        <Each of={approvedApps()} key={(app) => app.bundle_id}>
          {(app) => (
            <View style={{ ...row, paddingVertical: 5, borderBottomWidth: 1, borderColor: colors().line }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ fontSize: 12.5, fontWeight: 600, color: colors().ink }}>
                  {app().app_name ?? app().name ?? app().bundle_id}
                </Text>
                <Text style={{ fontFamily: 'monospace', fontSize: 11, color: colors().muted }}>
                  {app().bundle_id}
                </Text>
              </View>
              <Action
                size="xs"
                danger
                id={'revoke-app-' + app().bundle_id}
                text={t('computer.revokeApp')}
                on={() => revokeApp(app().bundle_id)}
              />
            </View>
          )}
        </Each>
        <View style={{ ...row, gap: 6 }}>
          <View style={{ flex: 1 }}>
            <Field id="grant-app-name" title="App Name" value={newAppName} placeholder="Notes" />
          </View>
          <View style={{ flex: 1 }}>
            <Field id="grant-app-bundle" title="Bundle ID" value={newAppBundle} placeholder="com.apple.Notes" />
          </View>
          <Action size="xs" primary id="grant-app-btn" text={t('computer.addApprovedApp')} on={grantApp} />
        </View>
        <Text style={{ fontSize: 11.5, color: colors().amber, lineHeight: 17 }}>
          {t('computer.denylistNote')}
        </Text>
      </View>

      {/* Recent Action Audit Log */}
      <View style={card}>
        <Text style={label}>{t('computer.auditLogCard')}</Text>
        <If
          when={auditLogs().length > 0}
          else={<Text style={{ fontSize: 12, color: colors().muted }}>{t('computer.auditEmpty')}</Text>}
        >
          <Each of={auditLogs()} key={(entry) => entry.id}>
            {(entry) => (
              <View style={{ ...row, paddingVertical: 4, borderTopWidth: 1, borderColor: colors().line }}>
                <Text style={{ flex: 1, fontSize: 12, color: colors().ink }}>
                  {`${entry().app_name} · ${entry().action_summary ?? entry().action ?? ''} ${entry().window_title ?? entry().target ?? ''}`}
                </Text>
                <Text style={{ fontSize: 11, color: colors().jade }}>{entry().outcome}</Text>
              </View>
            )}
          </Each>
        </If>
      </View>

      {/* Live Window AX Snapshot Tester */}
      <View style={card}>
        <View style={{ ...row, gap: 6 }}>
          <Text style={{ ...label, flex: 1 }}>{t('computer.snapshotTestCard')}</Text>
          <Action size="xs" variant="subtle" icon="refresh" id="computer-list-windows" text={t('computer.listWindows')} on={listWindows} />
        </View>
        <View style={{ ...wrap, gap: 6 }}>
          <Each of={desktopApps()} key={(a) => String(a.pid)}>
            {(a) => (
              <Action
                size="xs"
                variant="subtle"
                text={`${a().name} (${a().windows.length})`}
                on={() =>
                  axSnapshot.set(
                    `@c1 [window] ${a().name}\n` +
                      a()
                        .windows.map((win, idx) => `  @c${idx + 2} [pane] ${win.title}`)
                        .join('\n'),
                  )
                }
              />
            )}
          </Each>
        </View>
        <If when={axSnapshot()}>
          <View selectable style={{ padding: 9, borderRadius: 8, backgroundColor: colors().canvas, borderWidth: 1, borderColor: colors().line }}>
            <Text style={{ fontFamily: 'monospace', fontSize: 11.5, color: colors().ink }}>
              {axSnapshot()}
            </Text>
          </View>
        </If>
      </View>
    </View>
  );
}
