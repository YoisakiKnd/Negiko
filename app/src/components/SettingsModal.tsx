import { Checkbox } from 'nsh/base';
import { Definitions } from './Definitions';
import { colors, scheme, appearance, type Scheme } from '../theme';
import {
  appLocale,
  setAppLocale,
  t,
  tPolicy,
  tProtocol,
  tScope,
  type AppLocale,
} from '../i18n';
import { Clipboard, Overlay, Scroll, signal, Text, View } from 'nsh';
import {
  policies,
  protocols,
  scopes,
  uuid,
  type ComputerDoctorReport,
  type Policy,
  type Provider,
  type Scope,
  type TokenSavingsSnapshot,
  type User,
} from '../types';
import { hubOrigin } from '../Transport';
import type { SettingsCategory, Workspace } from '../workspace';
import { Icon, type Glyph } from './icons';
import { Action, Field, Flag, Segments, card, label, row, wrap } from './kit';

const scopePath = (scope: Scope) =>
  scope === 'shared' ? 'admin/providers/shared' : 'providers/personal';

type ProviderPreset = {
  id: string;
  label: () => string;
  name: string;
  url: string;
  protocol: Provider['protocol'];
  bearer: boolean;
};

const providerPresets: ProviderPreset[] = [
  {
    id: 'openai',
    label: () => 'OpenAI',
    name: 'OpenAI',
    url: 'https://api.openai.com/v1',
    protocol: 'openai_responses',
    bearer: false,
  },
  {
    id: 'anthropic',
    label: () => 'Anthropic',
    name: 'Anthropic',
    url: 'https://api.anthropic.com',
    protocol: 'anthropic_messages',
    bearer: false,
  },
  {
    id: 'xai',
    label: () => 'xAI Grok',
    name: 'xAI Grok',
    url: 'https://api.x.ai/v1',
    protocol: 'openai_responses',
    bearer: false,
  },
  {
    id: 'deepseek',
    label: () => 'DeepSeek',
    name: 'DeepSeek',
    url: 'https://api.deepseek.com/v1',
    protocol: 'openai_completions',
    bearer: false,
  },
  {
    id: 'openrouter',
    label: () => 'OpenRouter',
    name: 'OpenRouter',
    url: 'https://openrouter.ai/api/v1',
    protocol: 'openai_completions',
    bearer: false,
  },
  {
    id: 'ollama',
    label: () => t('providers.preset.ollama'),
    name: 'Ollama',
    url: 'http://127.0.0.1:11434/v1',
    protocol: 'openai_completions',
    bearer: false,
  },
];

function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'k';
  return String(Math.max(0, Math.round(n)));
}

function cacheHitPercent(snap: TokenSavingsSnapshot): number {
  const hits = snap.provider_cache_read_tokens;
  const total =
    hits + snap.provider_cache_write_tokens + snap.provider_uncached_input_tokens;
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

function ComputerDoctorCard(props: { w: Workspace }) {
  const { w } = props;
  const report = signal<ComputerDoctorReport | null>(null);
  const error = signal('');
  const loading = signal(false);
  const targetNode = () => {
    const local = w.local.nodes().find((n) => n.online);
    if (local) return local.node_id;
    const trusted = w.cloud.nodes().find((n) => n.online && n.security_mode === 'full_trust');
    return trusted?.node_id ?? null;
  };
  const check = () => {
    const nodeId = targetNode();
    if (!nodeId || loading()) return;
    loading.set(true);
    error.set('');
    void w.studio
      .request(nodeId, { op: 'computer.doctor' })
      .then((r) => {
        if (r.op === 'computer.output' && r.output.doctor) {
          report.set(r.output.doctor);
        } else if (r.op === 'computer.output' && r.output.gate) {
          const g = r.output.gate;
          error.set('guidance' in g ? g.guidance : g.reason);
        }
      })
      .catch((e) => error.set(e instanceof Error ? e.message : String(e)))
      .finally(() => loading.set(false));
  };
  queueMicrotask(() => {
    if (targetNode()) check();
  });

  const Badge = (p: { labelText: string; ready: boolean }) => (
    <View
      style={{
        ...row,
        flex: 1,
        minWidth: 160,
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderRadius: 8,
        backgroundColor: colors().subtle,
        borderWidth: 1,
        borderColor: colors().line,
        gap: 6,
      }}
    >
      <View
        style={{
          width: 7,
          height: 7,
          borderRadius: 4,
          backgroundColor: p.ready ? colors().jade : colors().amber,
        }}
      />
      <Text style={{ flex: 1, fontSize: 12, fontWeight: 500, color: colors().ink }}>
        {p.labelText}
      </Text>
      <Text
        style={{
          fontSize: 11,
          fontWeight: 600,
          color: p.ready ? colors().jade : colors().amber,
        }}
      >
        {p.ready ? t('computer.ready') : t('computer.missing')}
      </Text>
    </View>
  );

  return (
    <View testID="settings-computer-doctor" style={card}>
      <View style={{ ...row, gap: 8 }}>
        <Icon name="cpu" size={14} color={colors().jade} />
        <Text style={{ ...label, flex: 1 }}>{t('computer.doctorTitle')}</Text>
        <Action
          size="xs"
          variant="ghost"
          icon="refresh"
          id="refresh-computer-doctor"
          text={t('computer.recheck')}
          disabled={loading() || !targetNode()}
          on={check}
        />
      </View>
      <If
        when={report()}
        else={
          <Text style={{ fontSize: 12, color: colors().muted }}>
            {error() || (loading() ? t('common.loading') : t('computer.unavailable'))}
          </Text>
        }
      >
        {(doc) => (
          <View style={{ gap: 8 }}>
            <View style={{ ...wrap, gap: 8 }}>
              <Badge labelText={t('computer.axLabel')} ready={doc().ax_trusted} />
              <Badge labelText={t('computer.captureLabel')} ready={doc().window_capture_ready} />
            </View>
            <If when={(!doc().ax_trusted || !doc().window_capture_ready) && doc().guidance}>
              <Text style={{ fontSize: 11.5, color: colors().secondary, lineHeight: 17 }}>
                {doc().guidance}
              </Text>
            </If>
          </View>
        )}
      </If>
    </View>
  );
}

function McpProxyCard() {
  const copied = signal(false);
  const copy = () => {
    void Clipboard.writeText(MCP_PROXY_JSON);
    copied.set(true);
    setTimeout(() => copied.set(false), 1800);
  };
  return (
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
          on={copy}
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
  );
}

function Account(props: { w: Workspace }) {
  const { w } = props;
  const origin = signal(w.origin()),
    username = signal(''),
    password = signal('');
  const auth = (action: 'login' | 'register') =>
    w.run(async () => {
      await w.login(origin(), action, username().trim(), password());
      password.set('');
    });
  return (
    <View style={card}>
      <If
        when={w.account()}
        else={
          <View style={{ gap: 12 }}>
            <Text style={label}>{t('account.section')}</Text>
            <Field title={t('account.hubUrl')} id="hub-url" value={origin} />
            <Field title={t('account.username')} id="username" value={username} />
            <Field
              title={t('account.password')}
              id="password"
              value={password}
              secret
              submit={() => auth('login')}
            />
            <View style={row}>
              <Action primary id="Sign in" text={t('account.signIn')} on={() => auth('login')} />
              <Action id="Register" text={t('account.register')} on={() => auth('register')} />
            </View>
            <Text style={{ fontSize: 13, color: colors().secondary }}>
              {t('account.firstAdminHint')}
            </Text>
          </View>
        }
      >
        {(account) => (
          <View style={{ gap: 10 }}>
            <Text style={{ fontWeight: 700, color: colors().ink }}>
              {account().username + ' · ' + account().role}
            </Text>
            <Text style={label}>{w.origin()}</Text>
            <Text style={label}>
              {t('account.dailyQuota', {
                quota: account().daily_token_quota ?? t('common.unlimited'),
              })}
            </Text>
            <View style={wrap}>
              <Action
                id="Refresh Hub"
                text={t('account.refreshHub')}
                on={() => w.run(() => w.refreshAccount())}
              />
              <Action
                id="Sign out"
                text={t('account.signOut')}
                on={() => w.run(() => w.logout())}
              />
            </View>
          </View>
        )}
      </If>
    </View>
  );
}

function Providers(props: { w: Workspace }) {
  const { w } = props;
  const admin = () => w.account()?.role === 'admin';
  const available = () =>
    (Object.keys(scopes) as Scope[]).filter((s) =>
      s === 'local' ? !!w.host : s === 'personal' ? !!w.account() : admin(),
    );
  const scope = signal<Scope>(w.mode() === 'Local' ? 'local' : 'personal');
  const protocol = signal<Provider['protocol']>('openai_responses');
  const name = signal(''),
    url = signal(''),
    key = signal(''),
    models = signal(''),
    bearer = signal(false);
  const editing = signal(''),
    found = signal<Provider['models']>([]);
  const clear = () => {
    editing.set('');
    key.set('');
    name.set('');
    url.set('');
    models.set('');
    found.set([]);
    bearer.set(false);
  };
  const applyPreset = (preset: ProviderPreset) => {
    name.set(preset.name);
    url.set(preset.url);
    protocol.set(preset.protocol);
    bearer.set(preset.bearer);
    found.set([]);
  };
  const edit = (p: Provider) =>
    w.run(async () => {
      const endpoint: [string, string] =
        p.badge === 'local'
          ? JSON.parse(w.host!.providerEndpoint(p.provider_id))
          : await w.hub.api(scopePath(p.badge) + '/' + encodeURIComponent(p.provider_id));
      clear();
      scope.set(p.badge);
      editing.set(p.provider_id);
      name.set(p.display_name);
      protocol.set(p.protocol);
      url.set(endpoint[0]);
      bearer.set(endpoint[1] === 'bearer');
      models.set(p.models.map((x) => x.id).join(', '));
    });
  const probe = () =>
    w.run(async () => {
      const data = {
        provider_id: editing() || undefined,
        base_url: url().trim() || undefined,
        protocol: protocol(),
        auth_style: bearer() ? 'bearer' : 'x-api-key',
        api_key: key().trim() || undefined,
      };
      const list: Provider['models'] =
        scope() === 'local'
          ? JSON.parse(await w.host!.probeProvider(JSON.stringify(data)))
          : (await w.hub.api<{ models: Provider['models'] }>('providers/probe', 'POST', data)).models;
      found.set(list);
      if (!list.length) throw Error('No models reported by the provider');
    });
  const selected = () =>
    models()
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);

  const save = () =>
    w.run(async () => {
      const ids = [...new Set(selected())];
      if (
        !name().trim() ||
        !ids.length ||
        !url().trim() ||
        (scope() !== 'local' && !editing() && !key().trim())
      )
        throw Error('Enter a name, base URL, model IDs and Hub provider key');
      const endpoint = new URL(url().trim());
      if (
        !['https:', 'http:'].includes(endpoint.protocol) ||
        endpoint.username ||
        endpoint.password ||
        endpoint.search ||
        endpoint.hash
      )
        throw Error('Use an HTTP(S) base URL without credentials or query');
      const profile = {
        provider_id: editing() || uuid(),
        display_name: name().trim(),
        protocol: protocol(),
        base_url: url().trim(),
        api_key: key().trim() || null,
        models: ids.map(
          (id) =>
            found().find((m) => m.id === id) ??
            w.providers.find((p) => p.provider_id === editing())?.models.find((m) => m.id === id) ?? {
              id,
            },
        ),
        auth_style: protocol() === 'anthropic_messages' && bearer() ? 'bearer' : 'x-api-key',
      };
      if (scope() === 'local')
        w.host!.upsertLocalProvider(JSON.stringify({ ...profile, scope: 'local' }));
      else
        await w.hub.api(
          scopePath(scope()) + (editing() ? '/' + encodeURIComponent(editing()) : ''),
          editing() ? 'PUT' : 'POST',
          profile,
        );
      clear();
      await w.refreshProviders();
    });
  const remove = (p: Provider) =>
    w.run(async () => {
      if (p.badge === 'local') w.host!.removeLocalProvider(p.provider_id);
      else await w.hub.api(scopePath(p.badge) + '/' + encodeURIComponent(p.provider_id), 'DELETE');
      await w.refreshProviders();
    });
  return (
    <View style={{ gap: 12 }}>
      <View style={wrap}>
        <Text style={label}>{t('providers.library')}</Text>
        <Action text={t('common.refresh')} on={() => w.run(() => w.refreshProviders())} />
      </View>
      <Each of={w.providers}>
        {(p) => (
          <View style={card}>
            <Text style={label}>{tScope(p().badge) + '  /  ' + tProtocol(p().protocol)}</Text>
            <Text style={{ color: colors().ink, fontWeight: 700 }}>{p().display_name}</Text>
            <Text style={{ color: colors().secondary }}>
              {p()
                .models.map((m) => m.id)
                .join(' · ')}
            </Text>
            <If when={p().badge !== 'shared' || admin()}>
              <View style={row}>
                <Action
                  icon="edit"
                  id={'edit-' + p().provider_id}
                  text={t('providers.editBtn')}
                  on={() => edit(p())}
                />
                <Action danger text={t('providers.removeBtn')} on={() => remove(p())} />
              </View>
            </If>
          </View>
        )}
      </Each>
      <If
        when={available().length > 0}
        else={<Text style={label}>{t('providers.signInHint')}</Text>}
      >
        <View style={card}>
          <Text style={label}>
            {editing() ? t('providers.editHeader') : t('providers.addHeader')}
          </Text>
          <If when={!editing()}>
            <View style={{ gap: 6 }}>
              <Text style={label}>{t('providers.quickPresets')}</Text>
              <View style={{ ...wrap, gap: 5 }}>
                <Each of={providerPresets} key={(preset) => preset.id}>
                  {(preset) => (
                    <Action
                      size="xs"
                      variant="subtle"
                      id={'preset-' + preset().id}
                      text={preset().label()}
                      active={
                        url().trim() === preset().url && protocol() === preset().protocol
                      }
                      on={() => applyPreset(preset())}
                    />
                  )}
                </Each>
              </View>
            </View>
          </If>
          <View style={wrap}>
            <Each of={editing() ? [scope()] : available()}>
              {(s) => (
                <Action
                  id={scopes[s()]}
                  text={tScope(s())}
                  active={scope() === s()}
                  on={() => {
                    clear();
                    scope.set(s());
                  }}
                />
              )}
            </Each>
          </View>
          <View style={wrap}>
            <Each of={Object.keys(protocols) as Provider['protocol'][]}>
              {(p) => (
                <Action
                  id={protocols[p()]}
                  text={tProtocol(p())}
                  active={protocol() === p()}
                  on={() => protocol.set(p())}
                />
              )}
            </Each>
          </View>
          <If when={protocol() === 'anthropic_messages'}>
            <Flag
              id="anthropic-bearer"
              text={t('providers.useBearer')}
              checked={bearer()}
              set={(v) => bearer.set(v)}
            />
          </If>
          <Field title={t('providers.name')} id="provider-name" value={name} />
          <Field
            title={t('providers.baseUrl')}
            id="provider-url"
            value={url}
            placeholder="https://api.example.org/v1"
          />
          <Field
            title={
              editing()
                ? t('providers.apiKeyEdit')
                : scope() === 'local'
                  ? t('providers.apiKeyLocal')
                  : t('providers.apiKey')
            }
            id="provider-key"
            value={key}
            secret
          />
          <Action
            id="Test & Fetch Models"
            text={t('providers.testAndFetch')}
            icon="refresh"
            active
            on={probe}
          />
          <Each of={found()}>
            {(m) => (
              <View style={row}>
                <Checkbox
                  checked={selected().includes(m().id)}
                  accessibilityLabel={m().id}
                  onChange={(e) =>
                    models.set(
                      [...selected().filter((id) => id !== m().id), ...(e.checked ? [m().id] : [])].join(
                        ', ',
                      ),
                    )
                  }
                />
                <View
                  testID={'model-' + m().id}
                  onPress={() =>
                    models.set(
                      selected().includes(m().id)
                        ? selected()
                            .filter((v) => v !== m().id)
                            .join(', ')
                        : [...selected(), m().id].join(', '),
                    )
                  }
                >
                  <Text style={label}>{m().display_name || m().id}</Text>
                </View>
              </View>
            )}
          </Each>
          <Field title={t('providers.models')} id="provider-models" value={models} />
          <Text style={label}>
            {scope() === 'local'
              ? t('providers.scopeHint.local')
              : scope() === 'personal'
                ? t('providers.scopeHint.personal')
                : t('providers.scopeHint.shared')}
          </Text>
          <View style={row}>
            <Action id="Save provider" text={t('providers.save')} primary on={save} />
            <If when={editing()}>
              <Action id="Cancel edit" text={t('providers.cancelEdit')} on={clear} />
            </If>
          </View>
        </View>
      </If>
    </View>
  );
}

function Admin(props: { w: Workspace }) {
  const { w } = props;
  const users = signal<User[]>([]),
    selected = signal<User | null>(null),
    amount = signal('');
  async function list() {
    users.set(await w.hub.api<User[]>('admin/users'));
  }
  void list().catch((e) => w.fail(e));
  const save = () =>
    w.run(async () => {
      const id = selected()!.id;
      const quota = amount().trim() ? Number(amount()) : null;
      if (quota !== null && (!Number.isSafeInteger(quota) || quota < 0))
        throw Error('Quota must be a nonnegative integer');
      const changed = await w.hub.api<User>(
        'admin/users/' + encodeURIComponent(id) + '/quota',
        'PATCH',
        { daily_token_quota: quota },
      );
      if (id === w.account()?.id) w.account.set(changed);
      selected.set(null);
      await list();
    });
  return (
    <View style={card}>
      <Text style={label}>{t('admin.section')}</Text>
      <Each of={users()}>
        {(u) => (
          <View style={row}>
            <Action
              text={u().username}
              active={selected()?.id === u().id}
              on={() => {
                selected.set(u());
                amount.set(u().daily_token_quota?.toString() ?? '');
              }}
            />
            <Text style={label}>{String(u().daily_token_quota ?? t('common.unlimited'))}</Text>
          </View>
        )}
      </Each>
      <If when={selected()}>
        <Field id="quota" value={amount} title={t('admin.quotaField')} />
        <Action id="Save quota" text={t('admin.saveQuota')} on={save} primary />
      </If>
      <Text style={label}>{t('admin.sharedHint')}</Text>
    </View>
  );
}

function Nodes(props: { w: Workspace }) {
  const { w } = props;
  const code = signal(''),
    origin = signal(w.origin()),
    pairing = signal<{ code: string; expires_at_ms: number } | null>(null),
    root = signal('');
  const command = (ticket: string) =>
    'negikod pair ' +
    ticket +
    ' --hub ' +
    (w.origin().includes('[') ? "'" + w.origin() + "'" : w.origin());
  const create = () =>
    w.run(async () => {
      const ticket = await w.hub.api<{ code: string; expires_at_ms: number }>(
        'nodes/pair/create',
        'POST',
      );
      if (typeof ticket.code !== 'string' || !/^\d{6}$/.test(ticket.code))
        throw Error('Invalid pairing code from Hub');
      pairing.set(ticket);
    });
  const remove = (id: string) =>
    w.run(async () => {
      await w.hub.api('nodes/' + encodeURIComponent(id), 'DELETE');
      if (w.info()?.paired_id === id) {
        w.host?.unpair();
        w.refreshLocal();
      }
      await w.cloud.send({ op: 'node.list' });
    });
  const pair = () =>
    w.run(async () => {
      if (!/^\d{6}$/.test(code())) throw Error('Enter a six-digit code');
      await w.host!.pair(hubOrigin(origin()), code());
      w.refreshLocal();
      code.set('');
    });
  const roots = () => w.info()?.node.allowed_roots ?? [];
  return (
    <View style={{ gap: 12 }}>
      <If when={w.account()}>
        <View style={card}>
          <Text style={label}>{t('nodes.pairedSection')}</Text>
          <Each of={w.cloud.nodes()}>
            {(node) => (
              <View style={wrap}>
                <Text style={{ color: colors().ink }}>
                  {node().display_name +
                    ' · ' +
                    (node().online ? t('common.online') : t('common.offline')) +
                    ' · ' +
                    tPolicy(node().security_mode)}
                </Text>
                <Action
                  id="Unpair"
                  text={t('nodes.unpair')}
                  danger
                  on={() => remove(node().node_id)}
                />
              </View>
            )}
          </Each>
          <View style={row}>
            <Action
              id="Generate pairing code"
              text={t('nodes.generateCode')}
              on={create}
            />
          </View>
          <If when={pairing()}>
            {(ticket) => (
              <View style={{ gap: 6 }}>
                <View selectable>
                  <Text style={{ fontSize: 26, fontWeight: 700, color: colors().jade }}>
                    {ticket().code}
                  </Text>
                  <Text style={label}>{command(ticket().code)}</Text>
                </View>
                <Action
                  id="Copy command"
                  text={t('nodes.copyCommand')}
                  on={() =>
                    w.run(async () => {
                      await Clipboard.writeText(command(ticket().code));
                    })
                  }
                />
                <Text style={label}>
                  {t('nodes.expiresHint', {
                    time: new Date(ticket().expires_at_ms).toLocaleTimeString(),
                  })}
                </Text>
              </View>
            )}
          </If>
        </View>
      </If>
      <If
        when={w.info()}
        else={<Text style={label}>{t('nodes.nativeHint')}</Text>}
      >
        {(info) => (
          <View style={card}>
            <Text style={label}>
              {t('nodes.thisMachine', { name: info().node.display_name })}
            </Text>
            <View style={wrap}>
              <Each of={Object.keys(policies) as Policy[]}>
                {(mode) => (
                  <Action
                    id={policies[mode()]}
                    text={tPolicy(mode())}
                    active={mode() === info().node.security_mode}
                    on={() => w.run(() => w.policy(mode()))}
                  />
                )}
              </Each>
            </View>
            <Text style={label}>{t('nodes.policyHint')}</Text>
            <If
              when={info().paired_id}
              else={
                <If
                  when={info().hub_enabled}
                  else={<Text style={label}>{t('nodes.hubDisabled')}</Text>}
                >
                  <Field value={origin} id="pair-origin" title={t('nodes.pairOrigin')} />
                  <Field value={code} id="claim-code" title={t('nodes.claimCode')} />
                  <Action
                    id="Connect this machine"
                    text={t('nodes.connectMachine')}
                    on={pair}
                  />
                </If>
              }
            >
              <Text style={label}>{info().paired_id}</Text>
              <Action
                id="Forget local pairing"
                text={t('nodes.forgetPairing')}
                danger
                on={() =>
                  w.run(() => {
                    w.host!.unpair();
                    w.refreshLocal();
                  })
                }
              />
            </If>
            <Text style={label}>{t('nodes.allowedSection')}</Text>
            <Each of={roots()}>
              {(path) => (
                <View style={wrap}>
                  <Text style={{ color: colors().ink }}>{path()}</Text>
                  <Action
                    danger
                    id="Remove root"
                    text={t('nodes.removeRoot')}
                    on={() => w.run(() => w.roots(roots().filter((r) => r !== path())))}
                  />
                </View>
              )}
            </Each>
            <Action
              id="Browse Folder…"
              text={t('nodes.browseFolder')}
              icon="folderOpen"
              on={() =>
                w.run(async () => {
                  const dir = await w.host!.chooseDirectory();
                  if (dir) root.set(dir);
                })
              }
            />
            <Field title={t('nodes.absDir')} id="workspace-root" value={root} />
            <Action
              id="Allow workspace"
              text={t('nodes.allowWorkspace')}
              on={() =>
                w.run(() => {
                  w.roots([...new Set([...roots(), root().trim()])]);
                  root.set('');
                })
              }
            />
          </View>
        )}
      </If>
      <ComputerDoctorCard w={w} />
    </View>
  );
}

function General(props: { w: Workspace }) {
  const { w } = props;
  const thresholds = ['80', '85', '90', '95'];
  const snap = () => w.tokenSavings();
  const netSaved = () => {
    const s = snap();
    return s ? s.saved_tool_tokens + s.lazy_schema_saved_tokens : 0;
  };
  const StatTile = (p: { title: string; value: string; sub?: string; accent?: boolean }) => (
    <View
      style={{
        flex: 1,
        minWidth: 165,
        padding: 10,
        borderRadius: 9,
        borderCurve: 'continuous',
        backgroundColor: colors().subtle,
        borderWidth: 1,
        borderColor: colors().line,
        gap: 3,
      }}
    >
      <Text style={{ fontSize: 11, color: colors().muted, numberOfLines: 1 }}>{p.title}</Text>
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
      <If when={p.sub}>
        <Text
          style={{
            fontSize: 11,
            color: colors().secondary,
            fontVariant: ['tabular-nums'],
            numberOfLines: 1,
          }}
        >
          {p.sub!}
        </Text>
      </If>
    </View>
  );
  return (
    <View style={{ gap: 12 }}>
      <View testID="settings-toksave-card" style={card}>
        <View style={{ ...row, gap: 6 }}>
          <Icon name="activity" size={14} color={colors().jade} />
          <Text style={{ ...label, flex: 1 }}>{t('toksave.title')}</Text>
          <Action
            size="xs"
            variant="ghost"
            compact
            icon="refresh"
            id="refresh-toksave"
            text={t('common.refresh')}
            on={() => void w.refreshTokenSavings()}
          />
        </View>
        <If
          when={snap()}
          else={<Text style={{ fontSize: 12, color: colors().muted }}>{t('toksave.empty')}</Text>}
        >
          {(s) => (
            <View style={{ ...wrap, gap: 8 }}>
              <StatTile
                title={t('toksave.netSaved')}
                value={formatCompactTokens(netSaved())}
                accent={netSaved() > 0}
              />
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
          )}
        </If>
      </View>

      <View style={card}>
        <Text style={label}>{t('settings.language')}</Text>
        <View style={{ ...row, gap: 8 }}>
          <Segments
            items={['zh-CN', 'en']}
            labels={{ 'zh-CN': '简体中文', en: 'English' }}
            value={appLocale()}
            set={(v) => setAppLocale(v as AppLocale)}
          />
        </View>
      </View>

      <View style={card}>
        <Text style={label}>{t('settings.appearance')}</Text>
        <View style={{ ...row, gap: 8 }}>
          <Segments
            items={['Dark', 'Light', 'System']}
            labels={{
              Dark: t('theme.dark'),
              Light: t('theme.light'),
              System: t('theme.system'),
            }}
            value={scheme()[0].toUpperCase() + scheme().slice(1)}
            set={(v) => appearance(v.toLowerCase() as Scheme)}
          />
        </View>
      </View>

      <View style={card}>
        <Text style={label}>{t('settings.monitorSection')}</Text>
        <Flag
          id="settings-monitor-alert-toggle"
          text={t('monitor.alertToggle', { pct: w.monitorAlertThreshold() })}
          checked={w.monitorAlertsEnabled()}
          set={(v) => w.monitorAlertsEnabled.set(v)}
        />
        <View style={{ ...row, gap: 8, paddingTop: 4 }}>
          <Text style={{ fontSize: 12, color: colors().secondary }}>
            {t('settings.monitorThreshold')}
          </Text>
          <Segments
            size="xs"
            items={thresholds}
            labels={{ '80': '80%', '85': '85%', '90': '90%', '95': '95%' }}
            value={String(w.monitorAlertThreshold())}
            set={(v) => w.monitorAlertThreshold.set(Number(v))}
          />
        </View>
      </View>
    </View>
  );
}

type CategoryMeta = {
  id: SettingsCategory;
  icon: Glyph;
  label: () => string;
  subtitle: () => string;
};

export function SettingsModal(props: { w: Workspace }) {
  const { w } = props;
  const tab = signal<SettingsCategory>(w.settings() ?? 'General');
  const compact = signal(false);
  queueMicrotask(() => void w.refreshTokenSavings());
  const close = () => {
    w.notice.set('');
    w.settings.set(null);
  };
  const categories = (): CategoryMeta[] => [
    {
      id: 'General',
      icon: 'sliders',
      label: () => t('settings.tab.general'),
      subtitle: () => t('settings.sub.general'),
    },
    {
      id: 'Providers',
      icon: 'sparkles',
      label: () => t('settings.tab.providers'),
      subtitle: () => t('settings.sub.providers'),
    },
    {
      id: 'Nodes',
      icon: 'cpu',
      label: () => t('settings.tab.nodes'),
      subtitle: () => t('settings.sub.nodes'),
    },
    {
      id: 'CLI & Recipes',
      icon: 'harness',
      label: () => t('settings.tab.definitions'),
      subtitle: () => t('settings.sub.definitions'),
    },
    {
      id: 'Account',
      icon: 'globe',
      label: () => t('settings.tab.account'),
      subtitle: () => t('settings.sub.account'),
    },
    ...(w.account()?.role === 'admin'
      ? [
          {
            id: 'Admin' as const,
            icon: 'shield' as const,
            label: () => t('settings.tab.admin'),
            subtitle: () => t('settings.sub.admin'),
          },
        ]
      : []),
  ];
  const activeMeta = () => categories().find((c) => c.id === tab()) ?? categories()[0];

  return (
    <Overlay
      onCancel={close}
      style={{
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        backgroundColor: '#00000088',
        backdropFilter: 'blur(8px)',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 18,
      }}
    >
      <View
        testID="settings-modal"
        onLayout={(e) => compact.set(e.bounds.size.width < 640)}
        style={{
          width: '94%',
          maxWidth: 880,
          height: '84%',
          maxHeight: 660,
          borderRadius: 14,
          borderCurve: 'continuous',
          backgroundColor: colors().canvas,
          borderWidth: 1,
          borderColor: colors().lineStrong,
          boxShadow: colors().shadowLg,
          overflow: 'hidden',
          flexDirection: compact() ? 'column' : 'row',
        }}
      >
          {/* Left Category Sidebar (or horizontal strip on narrow < 680px screens) */}
          <If
            when={!compact()}
            else={
              <Scroll
                horizontal
                style={{
                  flexShrink: 0,
                  height: 46,
                  backgroundColor: colors().sidebar,
                  borderBottomWidth: 1,
                  borderColor: colors().line,
                }}
                contentStyle={{ ...row, paddingHorizontal: 10, gap: 4, height: 46 }}
              >
                <Each of={categories()} key={(c) => c.id}>
                  {(cat) => {
                    const active = () => tab() === cat().id;
                    return (
                      <View
                        role="button"
                        testID={cat().id}
                        accessibilityLabel={cat().label()}
                        onPress={() => {
                          tab.set(cat().id);
                          w.notice.set('');
                        }}
                        style={{
                          ...row,
                          height: 30,
                          paddingHorizontal: 10,
                          gap: 6,
                          borderRadius: 7,
                          backgroundColor: active() ? colors().activeRow : 'transparent',
                          cursor: 'pointer',
                        }}
                      >
                        <Icon
                          name={cat().icon}
                          size={13.5}
                          color={active() ? colors().jade : colors().secondary}
                        />
                        <Text
                          style={{
                            fontSize: 12,
                            fontWeight: active() ? 600 : 500,
                            color: active() ? colors().ink : colors().secondary,
                          }}
                        >
                          {cat().label()}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </Scroll>
            }
          >
            <View
              testID="settings-sidebar"
              style={{
                width: 210,
                backgroundColor: colors().sidebar,
                borderRightWidth: 1,
                borderColor: colors().line,
                padding: 12,
                gap: 4,
              }}
            >
              <Text
                style={{
                  fontSize: 14,
                  fontWeight: 700,
                  color: colors().ink,
                  paddingHorizontal: 10,
                  paddingTop: 4,
                  paddingBottom: 10,
                  fontSmoothing: 'antialiased',
                }}
              >
                {t('settings.title')}
              </Text>
              <Each of={categories()} key={(c) => c.id}>
                {(cat) => {
                  const active = () => tab() === cat().id;
                  return (
                    <View
                      role="button"
                      testID={cat().id}
                      accessibilityLabel={cat().label()}
                      onPress={() => {
                        tab.set(cat().id);
                        w.notice.set('');
                      }}
                      hoverStyle={{
                        backgroundColor: active() ? colors().activeRow : colors().hover,
                      }}
                      style={{
                        ...row,
                        height: 34,
                        paddingHorizontal: 10,
                        gap: 9,
                        borderRadius: 8,
                        borderCurve: 'continuous',
                        backgroundColor: active() ? colors().activeRow : 'transparent',
                        cursor: 'pointer',
                        transitionProperty: 'colors',
                        transitionDuration: 120,
                      }}
                    >
                      <Icon
                        name={cat().icon}
                        size={14.5}
                        color={active() ? colors().jade : colors().secondary}
                      />
                      <Text
                        style={{
                          flex: 1,
                          fontSize: 13,
                          fontWeight: active() ? 600 : 500,
                          color: active() ? colors().ink : colors().secondary,
                          numberOfLines: 1,
                          fontSmoothing: 'antialiased',
                        }}
                      >
                        {cat().label()}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>

          {/* Right Content Stage */}
          <View style={{ flex: 1, minWidth: 0, minHeight: 0, backgroundColor: colors().canvas }}>
            <View
              style={{
                ...row,
                minHeight: 48,
                paddingHorizontal: 20,
                paddingVertical: 10,
                borderBottomWidth: 1,
                borderColor: colors().line,
                gap: 10,
              }}
            >
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text
                  style={{
                    fontSize: 15,
                    fontWeight: 700,
                    color: colors().ink,
                    fontSmoothing: 'antialiased',
                  }}
                >
                  {activeMeta().label()}
                </Text>
                <Text style={{ fontSize: 11.5, color: colors().muted, numberOfLines: 1 }}>
                  {activeMeta().subtitle()}
                </Text>
              </View>
              <Action
                size="xs"
                compact
                icon="close"
                id="Close"
                text={t('common.close')}
                on={close}
              />
            </View>

            <If when={w.notice()}>
              <View
                style={{
                  ...row,
                  marginHorizontal: 20,
                  marginTop: 12,
                  paddingHorizontal: 12,
                  paddingVertical: 8,
                  borderRadius: 9,
                  backgroundColor: colors().dangerSoft,
                  borderWidth: 1,
                  borderColor: colors().danger,
                  gap: 8,
                }}
              >
                <Text style={{ flex: 1, fontSize: 12.5, color: colors().danger }}>
                  {w.notice()}
                </Text>
                <Action
                  size="xs"
                  id="Dismiss"
                  text={t('common.dismiss')}
                  on={() => w.notice.set('')}
                />
              </View>
            </If>

            <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ padding: 20, gap: 14 }}>
              <If when={tab() === 'General'}>
                <General w={w} />
              </If>
              <If when={tab() === 'CLI & Recipes'}>
                <View style={{ gap: 12 }}>
                  <McpProxyCard />
                  <Definitions w={w} />
                </View>
              </If>
              <If when={tab() === 'Account'}>
                <Account w={w} />
              </If>
              <If when={tab() === 'Providers'}>
                <Providers w={w} />
              </If>
              <If when={tab() === 'Nodes'}>
                <Nodes w={w} />
              </If>
              <If when={tab() === 'Admin' && w.account()?.role === 'admin'}>
                <Admin w={w} />
              </If>
            </Scroll>
          </View>
        </View>
    </Overlay>
  );
}
