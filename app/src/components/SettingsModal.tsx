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
import { Action, Field, Sheet, card, ink, jade, label, muted, row, wrap } from './kit';

const scopePath = (scope: Scope) =>
  scope === 'shared' ? 'admin/providers/shared' : 'providers/personal';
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
            <Text style={label}>CLOUD HUB</Text>
            <Field title="Hub URL" id="hub-url" value={origin} />
            <Field title="Username" id="username" value={username} />
            <Field title="Password" id="password" value={password} secret submit={() => auth('login')} />
            <View style={row}>
              <Action primary text="Sign in" on={() => auth('login')} />
              <Action text="Register" on={() => auth('register')} />
            </View>
            <Text style={{ fontSize: 13, color: muted }}>
              The first account on a new Hub becomes its administrator.
            </Text>
          </View>
        }
      >
        {(account) => (
          <View style={{ gap: 10 }}>
            <Text style={{ fontWeight: 700, color: ink }}>
              {account().username + ' · ' + account().role}
            </Text>
            <Text style={label}>{w.origin()}</Text>
            <Text style={label}>
              {'Daily token quota: ' + (account().daily_token_quota ?? 'unlimited')}
            </Text>
            <View style={wrap}>
              <Action text="Refresh Hub" on={() => w.run(() => w.refreshAccount())} />
              <Action text="Sign out" on={() => w.run(() => w.logout())} />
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
  const save = () =>
    w.run(async () => {
      const ids = [
        ...new Set(
          models()
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        ),
      ];
      if (!name().trim() || !ids.length || !url().trim() || (scope() !== 'local' && !key().trim()))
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
        provider_id: uuid(),
        display_name: name().trim(),
        protocol: protocol(),
        base_url: url().trim(),
        api_key: key().trim() || null,
        models: ids.map((id) => ({ id })),
        auth_style: protocol() === 'anthropic_messages' && bearer() ? 'bearer' : 'x-api-key',
      };
      if (scope() === 'local')
        w.host!.upsertLocalProvider(JSON.stringify({ ...profile, scope: 'local' }));
      else await w.hub.api(scopePath(scope()), 'POST', profile);
      key.set('');
      name.set('');
      url.set('');
      models.set('');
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
        <Text style={label}>MODEL LIBRARY</Text>
        <Action text="Refresh" on={() => w.run(() => w.refreshProviders())} />
      </View>
      <Each of={w.providers}>
        {(p) => (
          <View style={card}>
            <Text style={label}>{scopes[p().badge] + '  /  ' + protocols[p().protocol]}</Text>
            <Text style={{ color: ink, fontWeight: 700 }}>{p().display_name}</Text>
            <Text style={{ color: muted }}>
              {p()
                .models.map((m) => m.id)
                .join(' · ')}
            </Text>
            <If when={p().badge !== 'shared' || admin()}>
              <View style={row}>
                <Action danger text="Remove provider" on={() => remove(p())} />
              </View>
            </If>
          </View>
        )}
      </Each>
      <If
        when={available().length > 0}
        else={<Text style={label}>Sign in to add a personal provider.</Text>}
      >
        <View style={card}>
          <Text style={label}>ADD PROVIDER</Text>
          <View style={wrap}>
            <Each of={available()}>
              {(s) => (
                <Action
                  text={scopes[s()]}
                  active={scope() === s()}
                  on={() => {
                    key.set('');
                    scope.set(s());
                  }}
                />
              )}
            </Each>
          </View>
          <View style={wrap}>
            <Each of={Object.keys(protocols) as Provider['protocol'][]}>
              {(p) => (
                <Action text={protocols[p()]} active={protocol() === p()} on={() => protocol.set(p())} />
              )}
            </Each>
          </View>
          <If when={protocol() === 'anthropic_messages'}>
            <View style={row}>
              <Action text="x-api-key" active={!bearer()} on={() => bearer.set(false)} />
              <Action text="Bearer" active={bearer()} on={() => bearer.set(true)} />
            </View>
          </If>
          <Field title="Display name" id="provider-name" value={name} />
          <Field
            title="Base URL"
            id="provider-url"
            value={url}
            placeholder="https://api.example.org/v1"
          />
          <Field
            title={scope() === 'local' ? 'API key · optional for local servers' : 'API key'}
            id="provider-key"
            value={key}
            secret
          />
          <Field title="Model IDs · comma separated" id="provider-models" value={models} />
          <Text style={label}>
            {scope() === 'local'
              ? 'Saved only in local providers.toml'
              : scope() === 'personal'
                ? 'Private to your Hub account'
                : 'Shared with everyone on this Hub'}
          </Text>
          <View style={row}>
            <Action text="Save provider" primary on={save} />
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
      <Text style={label}>DAILY TOKEN QUOTAS</Text>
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
            <Text style={label}>{String(u().daily_token_quota ?? 'Unlimited')}</Text>
          </View>
        )}
      </Each>
      <If when={selected()}>
        <Field id="quota" value={amount} title="Tokens per day · blank for unlimited" />
        <Action text="Save quota" on={save} primary />
      </If>
      <Text style={label}>Manage the shared pool under Providers → Shared.</Text>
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
          <Text style={label}>PAIRED WITH THIS ACCOUNT</Text>
          <Each of={w.cloud.nodes()}>
            {(node) => (
              <View style={wrap}>
                <Text style={{ color: ink }}>
                  {node().display_name +
                    ' · ' +
                    (node().online ? 'Online' : 'Offline') +
                    ' · ' +
                    policies[node().security_mode]}
                </Text>
                <Action text="Unpair" danger on={() => remove(node().node_id)} />
              </View>
            )}
          </Each>
          <View style={row}>
            <Action text="Generate pairing code" on={create} />
          </View>
          <If when={pairing()}>
            {(ticket) => (
              <View style={{ gap: 6 }}>
                <View selectable>
                  <Text style={{ fontSize: 26, fontWeight: 700, color: jade }}>{ticket().code}</Text>
                  <Text style={label}>{command(ticket().code)}</Text>
                </View>
                <Action
                  text="Copy command"
                  on={() =>
                    w.run(async () => {
                      await Clipboard.writeText(command(ticket().code));
                    })
                  }
                />
                <Text style={label}>
                  {'Expires ' +
                    new Date(ticket().expires_at_ms).toLocaleTimeString() +
                    '. Enter on your own computer only.'}
                </Text>
              </View>
            )}
          </If>
        </View>
      </If>
      <If
        when={w.info()}
        else={
          <Text style={label}>
            Use the native app or negikod to claim a code and configure workspaces.
          </Text>
        }
      >
        {(info) => (
          <View style={card}>
            <Text style={label}>{'THIS MACHINE  /  ' + info().node.display_name}</Text>
            <View style={wrap}>
              <Each of={Object.keys(policies) as Policy[]}>
                {(mode) => (
                  <Action
                    text={policies[mode()]}
                    active={mode() === info().node.security_mode}
                    on={() => w.run(() => w.policy(mode()))}
                  />
                )}
              </Each>
            </View>
            <Text style={label}>
              Local only disconnects remote access immediately. Full trust allows remote commands without
              local approval.
            </Text>
            <If
              when={info().paired_id}
              else={
                <If
                  when={info().hub_enabled}
                  else={<Text style={label}>Hub disabled in node.toml</Text>}
                >
                  <Field value={origin} id="pair-origin" title="Pair with Hub" />
                  <Field value={code} id="claim-code" title="Six-digit pairing code" />
                  <Action text="Connect this machine" on={pair} />
                </If>
              }
            >
              <Text style={label}>{info().paired_id}</Text>
              <Action
                text="Forget local pairing"
                danger
                on={() =>
                  w.run(() => {
                    w.host!.unpair();
                    w.refreshLocal();
                  })
                }
              />
            </If>
            <Text style={label}>ALLOWED WORKSPACES</Text>
            <Each of={roots()}>
              {(path) => (
                <View style={wrap}>
                  <Text style={{ color: ink }}>{path()}</Text>
                  <Action
                    danger
                    text="Remove root"
                    on={() => w.run(() => w.roots(roots().filter((r) => r !== path())))}
                  />
                </View>
              )}
            </Each>
            <Field title="Absolute directory" id="workspace-root" value={root} />
            <Action
              text="Allow workspace"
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
  return (
    <Sheet title="Settings" close={() => w.settings.set(null)} notice={w.notice()}>
      <View style={wrap}>
        <Each
          of={
            w.account()?.role === 'admin'
              ? ['Account', 'Providers', 'Nodes', 'Admin']
              : ['Account', 'Providers', 'Nodes']
          }
        >
          {(t) => (
            <Action
              text={t()}
              active={tab() === t()}
              on={() => {
                tab.set(t());
                w.notice.set('');
              }}
            />
          )}
        </Each>
      </View>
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
