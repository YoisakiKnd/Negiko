import { Clipboard, Image, platform, signal, Text, View } from 'nsh';
import { Input, Popover } from 'nsh/base';
import appIcon from '../../assets/icon-256.png';
import { Action, Field, Flag, PillSwitch, SearchField, SectionBlock, card, label, row, wrap } from '../components/kit';
import { Icon } from '../components/icons';
import { FluidReveal, StatusDot } from '../design/Primitives';
import { QrCodeView } from '../mobile/QrCodeView';
import { appLocale, setAppLocale, t } from '../i18n';
import {
  applyThemePreset, appearance, colors, customTheme, DEFAULT_UI_PREFS,
  resetCustomTheme, updateCustomTheme, updateUiPrefs,
} from '../theme';
import type { CronJob, MobilePairTicket, PromptTemplate, SecretEntry, User } from '../types';
import { DEFAULT_V7_SETTINGS, type SettingsCategory, type Workspace } from '../workspace';
import { parseBackup, snapshotSettings } from './backup';

const hairline = {
  ...row,
  borderTopWidth: 1,
  get borderColor() { return colors().line; },
  paddingVertical: 10,
} as const;

function CopyAction(p: { w: Workspace; id: string; title: string; content: () => string; disabled?: boolean }) {
  const copied = signal(false);
  let timer: number | undefined;
  return (
    <Action size="xs" variant="subtle" icon={copied() ? 'check' : 'copy'} id={p.id}
      text={copied() ? t('common.copied') : p.title} disabled={p.disabled}
      on={() => void p.w.run(async () => {
        await Clipboard.writeText(p.content());
        copied.set(true);
        clearTimeout(timer);
        timer = setTimeout(() => copied.set(false), 1800);
      })} />
  );
}

export function SecretsTab(props: { w: Workspace }) {
  const { w } = props;
  const entries = signal<SecretEntry[]>([]);
  const name = signal('');
  const value = signal('');
  const query = signal('');
  const visible = () => entries().filter((s) => s.name.includes(query().trim().toUpperCase()));
  const prefill = (key: string) => {
    name.set(key);
    value.set('');
  };
  const request = async (op: object) => {
    const r = await w.requestLocal(op);
    if (r.op === 'secrets.entries') entries.set(r.secrets);
  };
  queueMicrotask(() => void request({ op: 'secrets.list' }).catch((e) => w.fail(e)));
  const save = () => void w.run(async () => {
    const key = name().trim().toUpperCase();
    if (!/^[A-Z0-9_]{1,64}$/.test(key)) throw Error(t('secrets.invalid'));
    if (!value()) return;
    await request({ op: 'secrets.set', name: key, value: value() });
    prefill('');
    query.set('');
  });

  return (
    <View testID="settings-page-secrets" style={{ gap: 14 }}>
      <View style={{ ...wrap, gap: 5 }}>
        <SearchField id="secret-search-input" value={query} placeholder={t('secrets.search')} />
        <Each of={['GITHUB_TOKEN', 'BRAVE_API_KEY', 'TAVILY_API_KEY', 'OPENAI_API_KEY']}>
          {(key) => (
            <Action size="xs" variant="subtle" icon="plus" id={'secret-template-' + key()}
              text={key()} on={() => prefill(key())} />
          )}
        </Each>
      </View>
      <View style={{ ...wrap, alignItems: 'flex-end' }}>
        <View style={{ flex: 1, minWidth: 170 }}>
          <Field id="secret-name-input" title={t('secrets.name')} value={name} placeholder="GITHUB_TOKEN" />
        </View>
        <View style={{ flex: 1, minWidth: 150 }}>
          <Field id="secret-value-input" title={t('secrets.value')} value={value} secret placeholder="••••••••" submit={save} />
        </View>
        <Action primary id="save-secret-btn" text={t('secrets.save')} disabled={!name().trim() || !value()} on={save} />
      </View>
      <Text style={label}>{t('secrets.vaultHint')}</Text>
      <View testID="settings-secrets-vault">
        <If when={!visible().length}>
          <Text style={{ ...label, textAlign: 'center', paddingVertical: 28 }}>{t('secrets.empty')}</Text>
        </If>
        <Each of={visible()} key={(s) => s.name}>
          {(s) => {
            const ref = () => '${SECRET:' + s().name + '}';
            return (
              <View style={{ ...hairline, flexWrap: 'wrap' }}>
                <View style={{ flex: 1, minWidth: 170, gap: 4 }}>
                  <Text style={{ fontFamily: 'monospace', fontSize: 12, fontWeight: 600, color: colors().ink }}>{ref()}</Text>
                  <Text style={label}>
                    {'••••••••  ' + (s().updated_at_ms ? t('secrets.updated', { date: new Date(s().updated_at_ms!).toISOString().slice(0, 10) }) : '')}
                  </Text>
                </View>
                <CopyAction w={w} id={'copy-secret-' + s().name} title={t('secrets.copy')} content={ref} />
                <Action size="xs" id={'update-secret-' + s().name} text={t('secrets.update')} on={() => prefill(s().name)} />
                <Action size="xs" danger id={'delete-secret-' + s().name} text={t('common.delete')}
                  on={() => void w.run(() => request({ op: 'secrets.delete', name: s().name }))} />
              </View>
            );
          }}
        </Each>
      </View>
    </View>
  );
}

export function NetworkTab(props: { w: Workspace }) {
  const { w } = props;
  const proxy = () => w.v7Settings().proxy;
  const http = signal(proxy().http_proxy);
  const socks = signal(proxy().socks5_proxy);
  const bypass = signal(proxy().no_proxy ?? DEFAULT_V7_SETTINGS.proxy.no_proxy!);
  const saved = signal(false);
  const probing = signal(false);
  const result = signal('');
  const save = (clear: boolean) => void w.run(async () => {
    if (clear) {
      http.set('');
      socks.set('');
      bypass.set(DEFAULT_V7_SETTINGS.proxy.no_proxy!);
    }
    await w.patchV7Settings({ proxy: {
      http_proxy: http().trim(), socks5_proxy: socks().trim(), no_proxy: bypass().trim(),
    } });
    saved.set(true);
    setTimeout(() => saved.set(false), 1800);
  });
  const ping = async () => {
    const start = Date.now();
    probing.set(true);
    result.set('');
    try {
      const r = await w.requestNode({ op: 'node.ping', timestamp_ms: start });
      if (r.op !== 'node.pong' || r.timestamp_ms !== start) throw Error('Invalid pong');
      result.set(String(Date.now() - start) + ' ms');
    } catch (e) {
      result.set(String(e));
    } finally {
      probing.set(false);
    }
  };

  return (
    <View testID="settings-page-network" style={{ gap: 14 }}>
      <SectionBlock first title={t('network.endpoints')}>
        <View style={wrap}>
          <View style={{ flex: 1, minWidth: 185 }}>
            <Field id="proxy-http" title={t('secrets.httpProxy')} value={http} placeholder="http://127.0.0.1:7890" />
          </View>
          <View style={{ flex: 1, minWidth: 185 }}>
            <Field id="proxy-socks5" title={t('secrets.socks5Proxy')} value={socks} placeholder="socks5://127.0.0.1:7891" />
          </View>
        </View>
        <Field id="proxy-bypass" title={t('network.bypass')} value={bypass} submit={() => save(false)} />
        <View style={wrap}>
          <Action primary id="save-proxy-btn" text={t('network.save')} on={() => save(false)} />
          <Action danger id="clear-proxy-btn" text={t('network.clear')} on={() => save(true)} />
          <If when={saved()}><Text style={{ ...label, color: colors().agentGlow }}>{t('network.saved')}</Text></If>
        </View>
      </SectionBlock>
      <SectionBlock title={t('network.scope')} gap={0}>
        <Flag id="proxy-scope-llm" text={t('network.llm')} checked={proxy().scope_llm}
          set={(scope_llm) => void w.patchV7Settings({ proxy: { scope_llm } })} />
        <Flag divider id="proxy-scope-search" text={t('network.search')} checked={proxy().scope_search}
          set={(scope_search) => void w.patchV7Settings({ proxy: { scope_search } })} />
        <Flag divider id="proxy-scope-mcp" text={t('network.mcp')} checked={proxy().scope_mcp}
          set={(scope_mcp) => void w.patchV7Settings({ proxy: { scope_mcp } })} />
      </SectionBlock>
      <SectionBlock title={t('network.diagnostics')}>
        <View style={wrap}>
          <Text style={label}>{w.nodes.find((n) => n.node_id === w.activeNodeId())?.display_name ?? t('network.noNode')}</Text>
          <Action size="xs" variant="subtle" icon="activity" id="network-ping-btn" disabled={probing() || !w.activeNodeId()}
            text={probing() ? t('p1.testing') : t('network.ping')} on={() => void ping()} />
          <Text testID="network-ping-result" style={{ ...label, color: colors().ink }}>{result()}</Text>
        </View>
      </SectionBlock>
    </View>
  );
}

function relativeTime(ms: number): string {
  const sec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (sec < 60) return t('mobile.justNow');
  const min = Math.floor(sec / 60);
  if (min < 60) return t('mobile.minsAgo', { n: min });
  const hr = Math.floor(min / 60);
  if (hr < 24) return t('mobile.hoursAgo', { n: hr });
  return t('mobile.daysAgo', { n: Math.floor(hr / 24) });
}

function MobilePairingSection(props: { w: Workspace }) {
  const { w } = props;
  const ticket = signal<MobilePairTicket | null>(null);
  const busy = signal(false);
  const state = () => w.mobileState();

  const loadStatus = async () => {
    await w.refreshMobileState();
  };
  queueMicrotask(() => void loadStatus());

  const toggleLan = (lan_enabled: boolean) =>
    void w.run(async () => {
      busy.set(true);
      try {
        const r = await w.requestMobileNode({
          op: 'mobile.config_set',
          lan_enabled,
          bind_port: state()?.config.bind_port ?? 18420,
        });
        if (r.op === 'mobile.state') {
          w.mobileState.set(r);
        }
      } finally {
        busy.set(false);
      }
    });

  const generateQr = () =>
    void w.run(async () => {
      busy.set(true);
      try {
        // Ensure LAN gateway is running before creating the ticket so lan_urls is populated
        if (!lanEnabled()) {
          const cfg = await w.requestMobileNode({
            op: 'mobile.config_set',
            lan_enabled: true,
            bind_port: state()?.config.bind_port ?? 18420,
          });
          if (cfg.op === 'mobile.state') {
            w.mobileState.set(cfg);
          }
        }
        const r = await w.requestMobileNode({ op: 'mobile.pair_create' });
        if (r.op === 'mobile.pair_ticket') {
          ticket.set(r);
        }
      } finally {
        busy.set(false);
      }
    });

  const toggleTrust = (device_id: string, can_approve_high_risk: boolean) =>
    void w.run(async () => {
      const r = await w.requestMobileNode({
        op: 'mobile.device_update',
        device_id,
        can_approve_high_risk,
      });
      if (r.op === 'mobile.state') {
        w.mobileState.set(r);
      }
    });

  const revokeDevice = (device_id: string) =>
    void w.run(async () => {
      const r = await w.requestMobileNode({
        op: 'mobile.device_revoke',
        device_id,
      });
      if (r.op === 'mobile.state') {
        w.mobileState.set(r);
      }
    });

  const lanEnabled = () => state()?.config.lan_enabled ?? false;
  const lanUrls = () => state()?.lan_urls ?? [];
  const devices = () => state()?.devices ?? [];
  const expiryMinutes = () => {
    const tk = ticket();
    if (!tk) return 5;
    return Math.max(1, Math.ceil((tk.expires_at_ms - Date.now()) / 60000));
  };

  return (
    <SectionBlock id="settings-mobile-pairing" title={t('mobile.desktopSection')}>
      <Flag
        id="mobile-lan-gateway"
        text={t('mobile.lanGateway')}
        desc={t('mobile.lanGatewayDesc')}
        checked={lanEnabled()}
        set={toggleLan}
      />
      <If when={lanEnabled() && lanUrls().length > 0}>
        <View testID="mobile-lan-urls" style={{ ...wrap, gap: 6, paddingBottom: 4 }}>
          <Text style={label}>{t('mobile.activeLanUrl')}</Text>
          <Each of={lanUrls()}>
            {(url) => (
              <Text
                style={{
                  fontFamily: 'monospace',
                  fontSize: 12,
                  color: colors().secondary,
                  backgroundColor: colors().subtle,
                  paddingHorizontal: 7,
                  paddingVertical: 2,
                  borderRadius: 5,
                }}
              >
                {url()}
              </Text>
            )}
          </Each>
        </View>
      </If>
      <View style={wrap}>
        <Action
          primary
          icon="qrCode"
          id="mobile-generate-qr-btn"
          disabled={busy()}
          text={t('mobile.generateQr')}
          on={generateQr}
        />
        <Action
          size="xs"
          variant="subtle"
          icon="refresh"
          id="mobile-refresh-status-btn"
          text={t('common.refresh')}
          on={() => void loadStatus()}
        />
      </View>
      <If when={ticket()}>
        {(tk) => (
          <View
            testID="mobile-pair-ticket-view"
            style={{
              ...row,
              flexWrap: 'wrap',
              gap: 16,
              paddingTop: 10,
              borderTopWidth: 1,
              borderColor: colors().line,
              alignItems: 'flex-start',
            }}
          >
            <QrCodeView svg={tk().qr_svg} size={156} testID="mobile-qr-code" />
            <View style={{ flex: 1, minWidth: 200, gap: 8 }}>
              <Text style={label}>{t('mobile.pinLabel')}</Text>
              <Text
                testID="mobile-pair-pin"
                style={{
                  fontFamily: 'monospace',
                  fontSize: 24,
                  fontWeight: 700,
                  letterSpacing: 4,
                  color: colors().ink,
                }}
              >
                {tk().pin}
              </Text>
              <Text style={{ ...label, fontFamily: 'monospace' }}>{tk().ticket_id}</Text>
              <If when={tk().lan_urls.length > 0}>
                <Text style={{ fontFamily: 'monospace', fontSize: 11.5, color: colors().secondary }}>
                  {tk().lan_urls[0]}
                </Text>
              </If>
              <Text style={label}>{t('mobile.ticketExpiry', { mins: expiryMinutes() })}</Text>
              <View style={wrap}>
                <CopyAction
                  w={w}
                  id="mobile-copy-uri-btn"
                  title={t('mobile.copyPairUri')}
                  content={() => tk().pairing_uri}
                />
              </View>
            </View>
          </View>
        )}
      </If>
      <View style={{ paddingTop: 6, gap: 4 }}>
        <Text style={{ ...label, fontWeight: 600 }}>{t('mobile.pairedDevices')}</Text>
        <If when={!devices().length}>
          <Text style={{ ...label, paddingVertical: 10 }}>{t('mobile.noDevices')}</Text>
        </If>
        <Each of={devices()} key={(d) => d.device_id}>
          {(d) => {
            const safeId = () => d().device_id.replace(/:/g, '-');
            const badge = () =>
              d().platform.toLowerCase().includes('ios')
                ? 'iOS'
                : d().platform.toLowerCase().includes('android')
                  ? 'Android'
                  : d().platform || 'Mobile';
            return (
              <View testID={'mobile-device-' + safeId()} style={{ ...hairline, flexWrap: 'wrap', gap: 10 }}>
                <View style={{ flex: 1, minWidth: 160, gap: 3 }}>
                  <View style={{ ...row, gap: 6 }}>
                    <Text
                      style={{
                        fontSize: 10.5,
                        fontWeight: 600,
                        color: colors().secondary,
                        backgroundColor: colors().subtle,
                        paddingHorizontal: 6,
                        paddingVertical: 2,
                        borderRadius: 5,
                      }}
                    >
                      {badge()}
                    </Text>
                    <Text style={{ fontSize: 13, fontWeight: 600, color: colors().ink }}>
                      {d().device_name}
                    </Text>
                  </View>
                  <Text style={label}>
                    {t('mobile.lastSeen', { time: relativeTime(d().last_seen_ms) })}
                  </Text>
                </View>
                <View style={{ ...row, gap: 8 }}>
                  <Text style={label}>{t('mobile.allowHighRisk')}</Text>
                  <PillSwitch
                    id={'mobile-trust-' + safeId()}
                    label={t('mobile.allowHighRisk')}
                    checked={d().can_approve_high_risk}
                    set={(val) => toggleTrust(d().device_id, val)}
                  />
                  <Action
                    size="xs"
                    danger
                    id={'mobile-revoke-' + safeId()}
                    text={t('mobile.revokeDevice')}
                    on={() => revokeDevice(d().device_id)}
                  />
                </View>
              </View>
            );
          }}
        </Each>
      </View>
    </SectionBlock>
  );
}

export function AccountTab(props: { w: Workspace; onNavigate?: (page: SettingsCategory) => void }) {
  const { w } = props;
  const origin = signal(w.origin());
  const username = signal('');
  const password = signal('');
  const autoConnectLocal = signal(true);
  const manualMenuOpen = signal(false);
  const cliPairOpen = signal(false);
  const lanPairOpen = signal(false);
  const cliTicket = signal<{ code: string; expires_at_ms: number } | null>(null);
  const users = signal<User[]>([]);
  const selectedUser = signal<User | null>(null);
  const quotaAmount = signal('');
  const quota = () => w.usage()?.daily_token_quota ?? w.account()?.daily_token_quota;
  const progress = () => {
    const limit = quota();
    if (!limit || !w.usage()) return 0;
    return Math.min(100, Math.max(0, w.usage()!.daily_used_tokens / limit * 100));
  };
  const cloudNodes = () => {
    const pairedId = w.hasLocalHost() ? w.info()?.paired_id : null;
    return pairedId
      ? w.cloud.nodes().filter((n) => n.node_id !== pairedId)
      : w.cloud.nodes();
  };
  const enrolledDevices = () =>
    (w.mobileState()?.devices ?? []).filter((d) => d.platform !== 'web');
  const localRoots = () => w.info()?.node.allowed_roots ?? [];
  const loadAdminUsers = async () => {
    if (w.account()?.role !== 'admin') return;
    const hub = w.hub;
    const list = await hub.api<User[]>('admin/users');
    if (w.account()?.role === 'admin' && w.hub === hub) users.set(list);
  };
  queueMicrotask(() => {
    void loadAdminUsers().catch((e) => w.fail(e));
    if (w.hasLocalHost()) void w.refreshMobileState();
  });

  const auth = (action: 'login' | 'register') => void w.run(async () => {
    await w.authenticate(action, origin(), username().trim(), password(), {
      autoConnectLocal: autoConnectLocal(),
    });
    password.set('');
    await loadAdminUsers();
  });
  const saveQuota = () => void w.run(async () => {
    const id = selectedUser()!.id;
    const amount = quotaAmount().trim() ? Number(quotaAmount()) : null;
    if (amount !== null && (!Number.isSafeInteger(amount) || amount < 0))
      throw Error('Quota must be a nonnegative integer');
    const changed = await w.hub.api<User>(
      'admin/users/' + encodeURIComponent(id) + '/quota', 'PATCH', { daily_token_quota: amount },
    );
    if (id === w.account()?.id) {
      w.account.set(changed);
      await w.refreshUsage();
    }
    selectedUser.set(null);
    await loadAdminUsers();
  });
  const pairCommand = (code: string) =>
    'negikod pair ' +
    code +
    ' --hub ' +
    (w.origin().includes('[') ? "'" + w.origin() + "'" : w.origin());
  const createCliTicket = () =>
    void w.run(async () => {
      const ticket = await w.hub.api<{ code: string; expires_at_ms: number }>(
        'nodes/pair/create',
        'POST',
      );
      if (typeof ticket.code !== 'string' || !/^\d{6}$/.test(ticket.code))
        throw Error('Invalid pairing code from Hub');
      cliTicket.set(ticket);
    });
  const removeCloudNode = (nodeId: string) =>
    void w.run(async () => {
      await w.hub.api('nodes/' + encodeURIComponent(nodeId), 'DELETE');
      if (w.info()?.paired_id === nodeId) {
        w.host?.unpair();
        w.refreshLocal();
      }
      await w.cloud.send({ op: 'node.list' }).catch(() => {});
      void w.refreshUsage();
    });
  const chooseLocalRoot = () =>
    void w.run(async () => {
      if (!w.host) return;
      const picked = await w.host.chooseDirectory();
      if (picked) {
        w.roots([...new Set([...localRoots(), picked])]);
      }
    });
  const toggleMobileTrust = (device_id: string, can_approve_high_risk: boolean) =>
    void w.run(async () => {
      const r = await w.requestMobileNode({
        op: 'mobile.device_update',
        device_id,
        can_approve_high_risk,
      });
      if (r.op === 'mobile.state') w.mobileState.set(r);
    });
  const revokeMobileDevice = (device_id: string) =>
    void w.run(async () => {
      const r = await w.requestMobileNode({
        op: 'mobile.device_revoke',
        device_id,
      });
      if (r.op === 'mobile.state') w.mobileState.set(r);
    });

  const quotaPresets: { label: string; value: string }[] = [
    { label: t('admin.presetUnlimited'), value: '' },
    { label: '100K', value: '100000' },
    { label: '500K', value: '500000' },
    { label: '2M', value: '2000000' },
  ];

  const renderManualMenu = () => (
    <Popover
      open={manualMenuOpen()}
      onOpenChange={(e) => manualMenuOpen.set(e.open)}
      placement="bottom"
      popupStyle={{
        ...card,
        width: 288,
        padding: 5,
        gap: 2,
        borderColor: colors().lineStrong,
        boxShadow: colors().shadowMd,
      }}
      trigger={
        <View
          role="button"
          testID="account-manual-menu-btn"
          accessibilityLabel={t('account.manualMenuBtn')}
          onPress={() => manualMenuOpen.update((v) => !v)}
          hoverStyle={{ backgroundColor: colors().hover }}
          style={{
            ...row,
            height: 26,
            paddingHorizontal: 8,
            gap: 5,
            borderRadius: 7,
            borderCurve: 'continuous',
            backgroundColor: manualMenuOpen() ? colors().activeRow : colors().subtle,
            borderWidth: 1,
            borderColor: colors().line,
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          <Text style={{ fontSize: 11.5, fontWeight: 500, color: colors().secondary }}>
            {t('account.manualMenuBtn')}
          </Text>
          <Icon name="chevronDown" size={11} color={colors().muted} />
        </View>
      }
    >
      <View testID="account-manual-menu" style={{ gap: 2 }}>
        <If when={w.account()}>
          <Action
            size="xs"
            variant="ghost"
            icon="terminal"
            id="account-menu-cli-pair"
            text={t('account.menuCliPair')}
            on={() => {
              manualMenuOpen.set(false);
              cliPairOpen.update((v) => !v);
            }}
          />
        </If>
        <If when={w.hasLocalHost()}>
          <Action
            size="xs"
            variant="ghost"
            icon="qrCode"
            id="account-menu-lan-pair"
            text={t('account.menuLanPair')}
            on={() => {
              manualMenuOpen.set(false);
              lanPairOpen.update((v) => !v);
            }}
          />
        </If>
      </View>
    </Popover>
  );

  return (
    <View testID="settings-page-account" style={{ gap: 14 }}>
      <SectionBlock first id="settings-account-card" title={t('account.section')}>
        <If when={w.account()} else={
          <View style={{ gap: 12, maxWidth: 500 }}>
            <Field title={t('account.hubUrl')} id="hub-url" value={origin} />
            <Field title={t('account.username')} id="username" value={username} />
            <Field title={t('account.password')} id="password" value={password} secret submit={() => auth('login')} />
            <If when={w.hasLocalHost()}>
              <Flag
                id="account-auto-connect-switch"
                text={t('account.autoConnectLocal')}
                checked={autoConnectLocal()}
                set={(v) => autoConnectLocal.set(v)}
              />
            </If>
            <View style={{ ...row, justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <View style={row}>
                <Action primary id="Sign in" text={t('account.signIn')} on={() => auth('login')} />
                <Action id="Register" text={t('account.register')} on={() => auth('register')} />
              </View>
              <If when={w.hasLocalHost()}>{renderManualMenu()}</If>
            </View>
            <Text style={label}>{t('account.firstAdminHint')}</Text>
          </View>
        }>
          {(account) => (
            <View style={{ gap: 12 }}>
              <View
                style={{
                  backgroundColor: colors().card,
                  borderWidth: 1,
                  borderColor: colors().line,
                  borderRadius: 12,
                  borderCurve: 'continuous',
                  padding: 14,
                  gap: 12,
                }}
              >
                {/* Identity header + Server origin capsule + Manual & LAN menu */}
                <View style={{ ...row, gap: 10, flexWrap: 'wrap' }}>
                  <View
                    style={{
                      width: 32,
                      height: 32,
                      borderRadius: 9,
                      borderCurve: 'continuous',
                      backgroundColor: colors().subtle,
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <Icon name="users" size={15} color={colors().ink} />
                  </View>
                  <View style={{ flex: 1, minWidth: 140, gap: 2 }}>
                    <Text style={{ fontSize: 14.5, fontWeight: 700, color: colors().ink }}>
                      {account().username + ' · ' + t(account().role === 'admin' ? 'account.admin' : 'account.member')}
                    </Text>
                    <View style={{ ...row, gap: 5 }}>
                      <StatusDot tone={w.cloud.status() === 'Online' ? 'online' : 'idle'} size={5} />
                      <Text style={{ fontFamily: 'monospace', fontSize: 11, color: colors().muted }}>
                        {w.origin()}
                      </Text>
                    </View>
                  </View>
                  {renderManualMenu()}
                </View>

                {/* Daily shared quota bar */}
                <View style={{ gap: 6 }}>
                  <View style={{ ...row, justifyContent: 'space-between' }}>
                    <Text style={label}>{t('account.usage')}</Text>
                    <Text
                      style={{
                        ...label,
                        color: colors().ink,
                        fontWeight: 600,
                        fontVariant: ['tabular-nums'],
                      }}
                    >
                      {(w.usage()?.daily_used_tokens ?? '—') + ' / ' + (quota() ?? t('common.unlimited'))}
                    </Text>
                  </View>
                  <View
                    testID="account-quota-track"
                    style={{
                      height: 5,
                      borderRadius: 3,
                      backgroundColor: colors().subtle,
                      overflow: 'hidden',
                    }}
                  >
                    <View
                      testID="account-quota-progress"
                      style={{
                        height: 5,
                        borderRadius: 3,
                        width: `${progress()}%`,
                        backgroundColor: progress() >= 85 ? colors().amber : colors().agentGlow,
                      }}
                    />
                  </View>
                </View>

                {/* Desktop-only: This Computer 1-click cloud access + remote-accessible folders */}
                <If when={w.hasLocalHost() ? w.info() : null}>
                  {(info) => (
                    <View
                      testID="account-this-mac-card"
                      style={{
                        borderRadius: 10,
                        borderCurve: 'continuous',
                        backgroundColor: colors().subtle,
                        borderWidth: 1,
                        borderColor: colors().line,
                        padding: 12,
                        gap: 10,
                      }}
                    >
                      <View style={{ ...row, gap: 10 }}>
                        <View
                          style={{
                            width: 30,
                            height: 30,
                            borderRadius: 8,
                            backgroundColor: colors().card,
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                          }}
                        >
                          <Icon name="cpu" size={14.5} color={colors().ink} />
                        </View>
                        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                          <Text style={{ fontSize: 13, fontWeight: 600, color: colors().ink }}>
                            {info().node.display_name}
                          </Text>
                          <Text style={{ fontSize: 11.5, color: colors().muted, numberOfLines: 2 }}>
                            {w.isThisMachineConnectedToCloud()
                              ? t('account.thisMacConnected')
                              : t('account.thisMacLocalOnly')}
                          </Text>
                        </View>
                        <PillSwitch
                          id="account-connect-mac-switch"
                          label={info().node.display_name}
                          checked={w.isThisMachineConnectedToCloud()}
                          set={(next) => void w.run(() => w.setThisMachineCloudAccess(next))}
                        />
                      </View>

                      <If when={w.isThisMachineConnectedToCloud()}>
                        <View
                          style={{
                            borderTopWidth: 1,
                            borderColor: colors().line,
                            paddingTop: 9,
                            gap: 6,
                          }}
                        >
                          <View style={{ ...row, justifyContent: 'space-between', gap: 8 }}>
                            <Text style={{ fontSize: 11.5, fontWeight: 600, color: colors().secondary }}>
                              {t('account.allowedRootsTitle')}
                            </Text>
                            <Action
                              size="xs"
                              variant="subtle"
                              icon="folderOpen"
                              id="account-choose-root-btn"
                              text={t('account.addFolderBtn')}
                              on={chooseLocalRoot}
                            />
                          </View>
                          <Each of={localRoots()}>
                            {(path) => (
                              <View
                                style={{
                                  ...row,
                                  paddingHorizontal: 9,
                                  paddingVertical: 5,
                                  borderRadius: 7,
                                  backgroundColor: colors().card,
                                  gap: 8,
                                }}
                              >
                                <Icon name="folder" size={12} color={colors().muted} />
                                <Text
                                  style={{
                                    flex: 1,
                                    fontFamily: 'monospace',
                                    fontSize: 11.5,
                                    color: colors().ink,
                                    numberOfLines: 1,
                                  }}
                                >
                                  {path()}
                                </Text>
                                <Action
                                  size="xs"
                                  variant="ghost"
                                  compact
                                  icon="close"
                                  text={t('nodes.removeRoot')}
                                  on={() =>
                                    void w.run(() =>
                                      w.roots(localRoots().filter((r) => r !== path())),
                                    )
                                  }
                                />
                              </View>
                            )}
                          </Each>
                        </View>
                      </If>
                    </View>
                  )}
                </If>

                {/* Connected cloud nodes overview */}
                <View
                  style={{
                    borderTopWidth: 1,
                    borderColor: colors().line,
                    paddingTop: 10,
                    gap: 8,
                  }}
                >
                  <View style={{ ...row, justifyContent: 'space-between', gap: 8 }}>
                    <Text style={{ fontSize: 12, fontWeight: 600, color: colors().secondary }}>
                      {t('account.online', {
                        count: w.usage()?.online_nodes ?? cloudNodes().filter((n) => n.online).length,
                      })}
                    </Text>
                  </View>
                  <If
                    when={cloudNodes().length > 0}
                    else={<Text style={label}>{t('account.noCloudNodes')}</Text>}
                  >
                    <View style={{ gap: 5 }}>
                      <Each of={cloudNodes()} key={(n) => n.node_id}>
                        {(n) => (
                          <View
                            style={{
                              ...row,
                              paddingHorizontal: 10,
                              paddingVertical: 7,
                              borderRadius: 8,
                              borderCurve: 'continuous',
                              backgroundColor: colors().subtle,
                              gap: 8,
                            }}
                          >
                            <StatusDot tone={n().online ? 'online' : 'idle'} size={5.5} />
                            <Text
                              style={{
                                flex: 1,
                                fontSize: 12.5,
                                fontWeight: 500,
                                color: colors().ink,
                                numberOfLines: 1,
                              }}
                            >
                              {n().display_name || n().node_id}
                            </Text>
                            <View
                              style={{
                                paddingHorizontal: 7,
                                paddingVertical: 2,
                                borderRadius: 5,
                                backgroundColor: colors().card,
                                borderWidth: 1,
                                borderColor: colors().line,
                              }}
                            >
                              <Text style={{ fontSize: 10.5, color: colors().muted }}>
                                {n().is_cloud_workspace
                                  ? t('account.cloudWorkspaceTag')
                                  : t('account.daemonNodeTag')}
                              </Text>
                            </View>
                            <If when={!n().is_cloud_workspace}>
                              <Action
                                size="xs"
                                variant="ghost"
                                danger
                                text={t('account.removeNode')}
                                on={() => removeCloudNode(n().node_id)}
                              />
                            </If>
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>
                </View>

                {/* Enrolled mobile approval devices (shown inline when any device exists & LAN drawer closed) */}
                <If when={enrolledDevices().length > 0 && !lanPairOpen()}>
                  <View
                    style={{
                      borderTopWidth: 1,
                      borderColor: colors().line,
                      paddingTop: 10,
                      gap: 6,
                    }}
                  >
                    <Text style={{ fontSize: 12, fontWeight: 600, color: colors().secondary }}>
                      {t('account.mobileDevicesTitle')}
                    </Text>
                    <Each of={enrolledDevices()} key={(d) => d.device_id}>
                      {(d) => {
                        const safeId = () => d().device_id.replace(/:/g, '-');
                        return (
                          <View
                            testID={'mobile-device-' + safeId()}
                            style={{
                              ...row,
                              flexWrap: 'wrap',
                              paddingHorizontal: 10,
                              paddingVertical: 7,
                              borderRadius: 8,
                              backgroundColor: colors().subtle,
                              gap: 8,
                            }}
                          >
                            <Text style={{ flex: 1, minWidth: 120, fontSize: 12.5, fontWeight: 500, color: colors().ink }}>
                              {d().device_name}
                            </Text>
                            <View style={{ ...row, gap: 8 }}>
                              <Text style={label}>{t('mobile.allowHighRisk')}</Text>
                              <PillSwitch
                                id={'mobile-trust-' + safeId()}
                                label={t('mobile.allowHighRisk')}
                                checked={d().can_approve_high_risk}
                                set={(val) => toggleMobileTrust(d().device_id, val)}
                              />
                              <Action
                                size="xs"
                                danger
                                id={'mobile-revoke-' + safeId()}
                                text={t('mobile.revokeDevice')}
                                on={() => revokeMobileDevice(d().device_id)}
                              />
                            </View>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                </If>

                {/* Footer actions */}
                <View style={{ ...wrap, paddingTop: 2 }}>
                  <Action
                    id="Refresh Hub"
                    icon="refresh"
                    variant="subtle"
                    text={t('account.refreshHub')}
                    on={() => void w.run(async () => { await w.refreshAccount(); await loadAdminUsers(); })}
                  />
                  <Action
                    id="Sign out"
                    danger
                    text={t('account.signOut')}
                    on={() => void w.run(async () => {
                      users.set([]);
                      selectedUser.set(null);
                      await w.logout();
                    })}
                  />
                </View>
              </View>
            </View>
          )}
        </If>
      </SectionBlock>

      {/* On-demand headless Linux CLI pairing panel (opened from Manual & LAN Pairing menu) */}
      <If when={cliPairOpen() && w.account()}>
        <FluidReveal offsetY={-4}>
          <SectionBlock id="settings-cli-pairing" title={t('account.menuCliPair')}>
            <View
              style={{
                backgroundColor: colors().card,
                borderWidth: 1,
                borderColor: colors().line,
                borderRadius: 12,
                padding: 14,
                gap: 10,
              }}
            >
              <View style={wrap}>
                <Action
                  size="xs"
                  primary
                  id="account-cli-generate-btn"
                  text={t('nodes.generateCode')}
                  on={createCliTicket}
                />
                <Action
                  size="xs"
                  variant="ghost"
                  text={t('common.close')}
                  on={() => cliPairOpen.set(false)}
                />
              </View>
              <If when={cliTicket()}>
                {(tk) => (
                  <View style={{ gap: 6 }}>
                    <Text
                      style={{
                        fontFamily: 'monospace',
                        fontSize: 22,
                        fontWeight: 700,
                        letterSpacing: 3,
                        color: colors().ink,
                      }}
                    >
                      {tk().code}
                    </Text>
                    <Text style={{ ...label, fontFamily: 'monospace' }}>
                      {pairCommand(tk().code)}
                    </Text>
                    <View style={row}>
                      <CopyAction
                        w={w}
                        id="account-cli-copy-btn"
                        title={t('nodes.copyCommand')}
                        content={() => pairCommand(tk().code)}
                      />
                    </View>
                  </View>
                )}
              </If>
            </View>
          </SectionBlock>
        </FluidReveal>
      </If>

      {/* On-demand serverless LAN QR pairing panel (opened from Manual & LAN Pairing menu) */}
      <If when={lanPairOpen()}>
        <FluidReveal offsetY={-4}>
          <MobilePairingSection w={w} />
        </FluidReveal>
      </If>

      <If when={w.account()?.role === 'admin'}>
        <SectionBlock id="settings-admin-card" title={t('admin.section')}>
          <View
            style={{
              backgroundColor: colors().card,
              borderWidth: 1,
              borderColor: colors().line,
              borderRadius: 12,
              borderCurve: 'continuous',
              paddingHorizontal: 12,
              paddingVertical: 6,
            }}
          >
            <Each of={users()} key={(u) => u.id}>
              {(u, idx) => {
                const active = () => selectedUser()?.id === u().id;
                const initial = () => (u().username || '?').slice(0, 1).toUpperCase();
                return (
                  <View
                    style={{
                      ...row,
                      paddingVertical: 8,
                      gap: 10,
                      borderTopWidth: idx() === 0 ? 0 : 1,
                      borderColor: colors().line,
                    }}
                  >
                    <View
                      role="button"
                      accessibilityLabel={u().username}
                      onPress={() => {
                        selectedUser.set(u());
                        quotaAmount.set(u().daily_token_quota?.toString() ?? '');
                      }}
                      hoverStyle={{ backgroundColor: colors().hover }}
                      style={{
                        ...row,
                        flex: 1,
                        minWidth: 0,
                        gap: 9,
                        paddingHorizontal: 6,
                        paddingVertical: 4,
                        borderRadius: 7,
                        borderCurve: 'continuous',
                        backgroundColor: active() ? colors().activeRow : 'transparent',
                        cursor: 'pointer',
                      }}
                    >
                      <View
                        style={{
                          width: 24,
                          height: 24,
                          borderRadius: 7,
                          borderCurve: 'continuous',
                          backgroundColor: colors().subtle,
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0,
                        }}
                      >
                        <Text style={{ fontSize: 11, fontWeight: 600, color: colors().ink }}>
                          {initial()}
                        </Text>
                      </View>
                      <Text
                        style={{
                          fontSize: 13,
                          fontWeight: active() ? 600 : 500,
                          color: colors().ink,
                          numberOfLines: 1,
                        }}
                      >
                        {u().username}
                      </Text>
                      <View
                        style={{
                          paddingHorizontal: 6,
                          paddingVertical: 1.5,
                          borderRadius: 5,
                          backgroundColor: colors().subtle,
                        }}
                      >
                        <Text style={{ fontSize: 10.5, color: colors().muted }}>
                          {t(u().role === 'admin' ? 'account.admin' : 'account.member')}
                        </Text>
                      </View>
                    </View>
                    <Text
                      style={{
                        ...label,
                        color: colors().secondary,
                        fontVariant: ['tabular-nums'],
                        paddingRight: 4,
                      }}
                    >
                      {String(u().daily_token_quota ?? t('common.unlimited'))}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
          <If when={selectedUser()}>
            {(selected) => (
              <FluidReveal
                offsetY={-4}
                style={{
                  backgroundColor: colors().card,
                  borderWidth: 1,
                  borderColor: colors().lineStrong,
                  borderRadius: 12,
                  borderCurve: 'continuous',
                  padding: 12,
                  gap: 10,
                }}
              >
                <View style={{ ...row, alignItems: 'flex-end', gap: 8 }}>
                  <View style={{ flex: 1 }}>
                    <Field
                      id="quota"
                      value={quotaAmount}
                      title={selected().username + ' · ' + t('admin.quotaField')}
                      submit={saveQuota}
                    />
                  </View>
                  <Action id="Save quota" text={t('admin.saveQuota')} on={saveQuota} primary />
                </View>
                <View style={{ ...wrap, gap: 6 }}>
                  <Each of={quotaPresets} key={(p) => p.label}>
                    {(preset) => (
                      <Action
                        size="xs"
                        variant="subtle"
                        active={quotaAmount().trim() === preset().value}
                        text={preset().label}
                        on={() => quotaAmount.set(preset().value)}
                      />
                    )}
                  </Each>
                </View>
              </FluidReveal>
            )}
          </If>
          <Text style={label}>{t('admin.sharedHint')}</Text>
        </SectionBlock>
      </If>
    </View>
  );
}

export function DataTab(props: { w: Workspace }) {
  const { w } = props;
  const prompts = signal<PromptTemplate[]>([]);
  const jobs = signal<CronJob[]>([]);
  const loading = signal(true);
  const offline = signal(false);
  const raw = signal('');
  const status = signal('');
  const invalid = signal(false);
  const confirmReset = signal(false);
  const localStatus = signal('');
  const loadSnapshot = async () => {
    loading.set(true);
    try {
      const [templates, cron] = await Promise.all([
        w.requestLocal({ op: 'prompts.list' }), w.requestLocal({ op: 'cron.list' }),
      ]);
      if (templates.op !== 'prompts.entries' || cron.op !== 'cron.entries') throw Error('Unexpected snapshot');
      prompts.set(templates.templates);
      jobs.set(cron.jobs);
      offline.set(false);
    } catch {
      prompts.set([]);
      jobs.set([]);
      offline.set(true);
    } finally {
      loading.set(false);
    }
  };
  queueMicrotask(() => void loadSnapshot());

  const backup = () => JSON.stringify({
    version: 1,
    v7Settings: snapshotSettings(w.v7Settings()),
    customTheme: customTheme(),
    bots: w.bots().map((b) => b.spec()),
    botRooms: w.botRooms().map(({ messages, ...room }) => room),
    promptTemplates: offline() ? undefined : prompts(),
    cronJobs: offline() ? undefined : jobs().map(({ last_output, ...job }) => job),
  }, null, 2);

  const restore = () => void w.run(async () => {
    let parsed: ReturnType<typeof parseBackup>;
    try {
      parsed = parseBackup(raw());
    } catch {
      invalid.set(true);
      status.set(t('data.invalid'));
      return;
    }
    await w.patchV7Settings(parsed.settings);
    if (parsed.theme) {
      resetCustomTheme();
      updateCustomTheme(parsed.theme);
    }
    raw.set('');
    invalid.set(false);
    status.set(t('data.imported'));
  });
  const reset = () => void w.run(async () => {
    await w.patchV7Settings(DEFAULT_V7_SETTINGS);
    w.resetKeybinding();
    w.monitorAlertsEnabled.set(true);
    w.monitorAlertThreshold.set(90);
    resetCustomTheme();
    updateUiPrefs(DEFAULT_UI_PREFS);
    applyThemePreset('negiko-titanium');
    appearance('dark');
    setAppLocale('zh-CN');
    confirmReset.set(false);
    status.set('');
    localStatus.set(t('data.resetDone'));
  });

  return (
    <View testID="settings-page-data" style={{ gap: 14 }}>
      <SectionBlock first title={t('data.export')}>
        <Text style={{ ...label, color: colors().ink }}>
          {loading() ? t('common.loading') : t('data.summary', {
            bots: w.bots().length, rooms: w.botRooms().length,
            prompts: offline() ? '—' : prompts().length, jobs: offline() ? '—' : jobs().length,
            theme: Object.values(customTheme()).filter(Boolean).length,
          })}
        </Text>
        <If when={offline()}><Text style={{ ...label, color: colors().amber }}>{t('data.offline')}</Text></If>
        <Text style={label}>{t('data.privacy')}</Text>
        <View style={row}>
          <CopyAction w={w} id="export-config-json" title={t('data.copy')} content={backup} disabled={loading()} />
        </View>
      </SectionBlock>
      <SectionBlock title={t('data.restore')}>
        <Text style={label}>{t('data.paste')}</Text>
        <Input testID="import-config-input" multiline value={raw()} autoCorrect={false} autoCapitalize="none"
          placeholder='{ "v7Settings": … }' onChange={(e) => { raw.set(e.value); status.set(''); }}
          style={{ height: 110, fontFamily: 'monospace', fontSize: 12, color: colors().ink,
            borderWidth: 1, borderColor: colors().lineStrong, borderRadius: 7, padding: 9 }} />
        <View style={wrap}>
          <Action primary id="import-config-json" disabled={!raw().trim()} text={t('data.import')} on={restore} />
          <Text testID="import-status" style={{ ...label, color: invalid() ? colors().danger : colors().agentGlow }}>{status()}</Text>
        </View>
      </SectionBlock>
      <SectionBlock title={t('data.local')}>
        <View style={wrap}>
          <Action variant="subtle" id="refresh-local-cache" icon="refresh" text={t('data.refresh')}
            on={() => void w.run(async () => {
              w.refreshLocal();
              await Promise.all([w.refreshTokenSavings(), loadSnapshot()]);
              localStatus.set(t('data.refreshed'));
            })} />
          <Action danger id="reset-all-settings" text={t('data.reset')}
            on={() => { confirmReset.set(true); localStatus.set(''); }} />
          <Text style={{ ...label, color: colors().agentGlow }}>{localStatus()}</Text>
        </View>
        <If when={confirmReset()}>
          <View style={wrap}>
            <Text style={label}>{t('data.confirm')}</Text>
            <Action size="xs" danger primary id="confirm-reset-settings" text={t('data.confirmBtn')} on={reset} />
            <Action size="xs" id="cancel-reset-settings" text={t('common.cancel')} on={() => confirmReset.set(false)} />
          </View>
        </If>
      </SectionBlock>
    </View>
  );
}

const version = 'v0.1.0-alpha.4';
const runtime = 'Longbridge NSH 0.10.1';

export function AboutTab(props: { w: Workspace }) {
  const { w } = props;
  const components = () => [
    ['negiko-term', 'Negiko GPU terminal (TrueType)'],
    ['negiko-toksave', 'Zero-LLM Token Saver'],
    ['negiko-browser', 'Direct CDP + MV3 Relay'],
    ['negiko-computer', 'Zero-Focus-Steal macOS AX'],
    ['negiko-node', t('about.node')],
    ['negikod', t('about.daemon')],
    ['negiko-hub', t('about.hub')],
    ['negiko-llm', t('about.llm')],
    ['negiko-protocol', t('about.protocol')],
    ['negiko-monitor', t('about.monitor')],
    [runtime, t('about.nsh')],
  ];
  const diagnostics = () => JSON.stringify({
    app: 'Negiko', version, runtime, platform: platform.os, locale: appLocale(),
    policy: w.nodes.find((n) => n.node_id === w.activeNodeId())?.security_mode ?? null,
  }, null, 2);
  return (
    <View testID="settings-page-about" style={{ gap: 16 }}>
      <View style={{ ...row, gap: 14 }}>
        <Image testID="about-icon" src={appIcon} style={{ width: 64, height: 64, borderRadius: 16 }} />
        <View style={{ flex: 1, gap: 4 }}>
          <View style={wrap}>
            <Text style={{ fontSize: 22, fontWeight: 700, color: colors().ink }}>Negiko</Text>
            <Text style={{ fontSize: 11, color: colors().secondary, backgroundColor: colors().subtle, borderRadius: 5, paddingHorizontal: 6, paddingVertical: 3 }}>GPL-3.0-only</Text>
          </View>
          <Text style={label}>{version}</Text>
        </View>
      </View>
      <SectionBlock first title={t('about.components')} gap={6}>
        <View>
          <Each of={components()} key={(item) => item[0]}>
            {(item) => (
              <View style={{ ...hairline, paddingVertical: 8 }}>
                <Text style={{ flex: 0.9, fontFamily: 'monospace', fontSize: 12, color: colors().ink }}>{item()[0]}</Text>
                <Text style={{ ...label, flex: 1.4 }}>{item()[1]}</Text>
              </View>
            )}
          </Each>
        </View>
      </SectionBlock>
      <View style={row}>
        <CopyAction w={w} id="copy-diagnostics-btn" title={t('about.copy')} content={diagnostics} />
      </View>
    </View>
  );
}
