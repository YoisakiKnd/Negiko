import { Tabs, Tab, Checkbox } from 'nsh/base';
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
import { Clipboard, signal, Text, View } from 'nsh';
import {
  policies,
  protocols,
  scopes,
  uuid,
  type Policy,
  type Provider,
  type Scope,
  type User,
} from '../types';
import { hubOrigin } from '../Transport';
import type { Workspace } from '../workspace';
import { Action, Field, Flag, Sheet, Segments, card, label, row, wrap } from './kit';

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
    </View>
  );
}

export function SettingsModal(props: { w: Workspace }) {
  const { w } = props;
  const tab = signal<string>(w.settings() ?? 'Account');
  const tabLabel = (id: string) => {
    switch (id) {
      case 'Account':
        return t('settings.tab.account');
      case 'Providers':
        return t('settings.tab.providers');
      case 'Nodes':
        return t('settings.tab.nodes');
      case 'CLI & Recipes':
        return t('settings.tab.definitions');
      case 'Admin':
        return t('settings.tab.admin');
      default:
        return id;
    }
  };
  return (
    <Sheet title={t('settings.title')} close={() => w.settings.set(null)} notice={w.notice()}>
      <View style={{ ...wrap, gap: 12 }}>
        <View style={{ ...row, gap: 6 }}>
          <Text style={label}>{t('settings.language')}</Text>
          <Segments
            items={['zh-CN', 'en']}
            labels={{ 'zh-CN': '简体中文', en: 'English' }}
            value={appLocale()}
            set={(v) => setAppLocale(v as AppLocale)}
          />
        </View>
        <View style={{ ...row, gap: 6 }}>
          <Text style={label}>{t('settings.appearance')}</Text>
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
      <Tabs style={{ borderBottomWidth: 1, borderColor: colors().line }}>
        <Each
          of={[
            'Account',
            'Providers',
            'Nodes',
            'CLI & Recipes',
            ...(w.account()?.role === 'admin' ? ['Admin'] : []),
          ]}
        >
          {(tabId) => (
            <Tab
              testID={tabId()}
              accessibilityLabel={tabLabel(tabId())}
              selected={tab() === tabId()}
              onPress={() => {
                tab.set(tabId());
                w.notice.set('');
              }}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 8,
                borderBottomWidth: 2,
                borderColor: tab() === tabId() ? colors().accent : 'transparent',
                cursor: 'pointer',
              }}
            >
              <Text
                style={{
                  fontSize: 12.5,
                  fontWeight: tab() === tabId() ? 600 : 500,
                  color: tab() === tabId() ? colors().ink : colors().secondary,
                  fontSmoothing: 'antialiased',
                }}
              >
                {tabLabel(tabId())}
              </Text>
            </Tab>
          )}
        </Each>
      </Tabs>
      <If when={tab() === 'CLI & Recipes'}>
        <Definitions w={w} />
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
    </Sheet>
  );
}
