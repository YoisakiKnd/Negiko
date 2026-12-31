import { Resident, newBot, type BotSpec, type RecordBot } from './resident';
import { inside } from './sessions';
import { Studio } from './studio';
import { signal, Storage, UrlScheme, host } from 'nsh';
import * as Native from 'negiko-native';
import { Hub, Transport, hubOrigin, type Dial } from './Transport';
import {
  type AccountUsage,
  type Frame,
  type Choice,
  type LocalInfo,
  type Mode,
  type Policy,
  type Provider,
  type Session,
  type SshAuthPrompt,
  type TokenSavingsSnapshot,
  type User,
  type WorkspaceNotice,
} from './types';

export type InspectorTab = 'Files' | 'Git & Worktrees' | 'Monitor' | 'Recipes';
export type SettingsCategory =
  | 'General'
  | 'Providers'
  | 'Nodes'
  | 'CLI & Recipes'
  | 'Account'
  | 'Admin';

export type ToastItem = {
  id: string;
  title: string;
  detail?: string;
  tone?: 'info' | 'success' | 'warning';
  actionLabel?: string;
  onAction?: () => void;
};

// Keep dedicated roots disjoint, including parent/child and slash aliases.
function overlaps(a: string, b: string) {
  const normalize = (p: string) =>
    p
      .replace(/\\/g, '/')
      .split('/')
      .filter((part) => part && part !== '.')
      .join('/')
      .toLowerCase() + '/';
  const first = normalize(a),
    second = normalize(b);
  return first === '/' || second === '/' || first.startsWith(second) || second.startsWith(first);
}
const rosterKey = 'negiko.local.bots';
export type Tool = {
  name: string;
  kind?: string;
  status: string;
  args?: string;
  preview?: string;
  diff?: string;
  path?: string;
};
export type Detail = {
  tools: Record<string, Tool>;
  elapsed?: number;
  duration?: number;
  usage?: import('./types').Usage | null;
};
export type Draft = Detail & { reason: string; text: string; since?: number; model: string };
export class Workspace {
  readonly view = signal<'Bot' | 'Studio'>('Bot');
  readonly settings = signal<SettingsCategory | null>(null);
  readonly commandPalette = signal(false);
  readonly sidebarVisible = signal(true);
  readonly studioInspector = signal(false);
  readonly studioInspectorTouched = signal(false);
  readonly inspectorTab = signal<InspectorTab>('Files');
  readonly monitorAlertsEnabled = signal(true);
  readonly monitorAlertThreshold = signal(90);
  readonly notifications = signal<WorkspaceNotice[]>([]);
  readonly commandAction = signal<{
    kind:
      | 'new-acp'
      | 'new-pty'
      | 'new-pin'
      | 'new-ssh'
      | 'new-bot'
      | 'switch-model'
      | 'split-harness'
      | 'save-template'
      | 'rename-pane'
      | 'subsession'
      | 'term-clear'
      | 'term-transcript'
      | 'term-search'
      | 'term-copy'
      | 'term-zoom-in'
      | 'term-zoom-out'
      | 'term-zoom-reset';
    nonce: number;
  } | null>(null);
  private commandSeq = 0;
  dispatchCommand(
    kind:
      | 'new-acp'
      | 'new-pty'
      | 'new-pin'
      | 'new-ssh'
      | 'new-bot'
      | 'switch-model'
      | 'split-harness'
      | 'save-template'
      | 'rename-pane'
      | 'subsession'
      | 'term-clear'
      | 'term-transcript'
      | 'term-search'
      | 'term-copy'
      | 'term-zoom-in'
      | 'term-zoom-out'
      | 'term-zoom-reset',
  ) {
    this.commandAction.set({ kind, nonce: ++this.commandSeq });
  }
  toggleInspector() {
    this.studioInspectorTouched.set(true);
    this.studioInspector.set(!this.studioInspector());
  }
  openInspectorTab(tab: InspectorTab) {
    this.view.set('Studio');
    this.inspectorTab.set(tab);
    this.studioInspectorTouched.set(true);
    this.studioInspector.set(true);
  }
  pushNotification(notice: Omit<WorkspaceNotice, 'id' | 'timestamp'>) {
    const entry: WorkspaceNotice = {
      ...notice,
      id: crypto.randomUUID(),
      timestamp: Date.now(),
    };
    this.notifications.update((list) => [entry, ...list].slice(0, 50));
  }
  clearNotifications() {
    this.notifications.set([]);
  }
  openSettings() {
    this.settings.set(this.mode() === 'Local' || this.account() ? 'Providers' : 'Account');
    void this.refreshTokenSavings();
  }
  readonly notice = signal('');

  readonly mode = signal<Mode>('Cloud');
  readonly studio: Studio;
  readonly local: Transport;
  readonly cloud: Transport;
  readonly info = signal<LocalInfo | null>(null);
  readonly account = signal<User | null>(null);
  readonly usage = signal<AccountUsage | null>(null);
  readonly tokenSavings = signal<TokenSavingsSnapshot | null>(null);
  readonly sshAuthPrompt = signal<SshAuthPrompt | null>(null);
  readonly toasts = signal<ToastItem[]>([]);
  readonly origin = signal('http://127.0.0.1:8787');
  readonly localProviders = signal<Provider[]>([]);
  readonly remoteProviders = signal<Provider[]>([]);
  readonly bots = signal<Resident[]>([]);
  readonly selected = signal<Resident | null>(null);
  private writes = Promise.resolve();
  readonly busy = signal(false);
  readonly host?: Native.EmbeddedNode;
  private api?: Hub;
  private closed = false;
  constructor(dial?: Dial, native = Native.Protocol.isNativeHost()) {
    const make = (mode: Mode) =>
      new Transport(
        mode,
        (f) => {
          this.studio.receive(mode, f);
          this.receive(mode, f);
        },
        () => {
          this.studio.lost(mode);
          for (const bot of this.bots()) bot.lost(mode);
        },
        dial,
      );
    this.local = make('Local');
    this.cloud = make('Cloud');
    this.studio = new Studio(this);
    if (native) {
      try {
        this.host = new Native.EmbeddedNode(
          host.params.temporaryNode === true ? ':temporary:' : undefined,
        );
      } catch (e) {
        this.startupError = e;
      }
    }
  }
  private startupError?: unknown;
  async init() {
    if (this.closed) return;
    if (this.startupError) this.fail(this.startupError);
    if (!Native.Protocol.isNativeHost()) {
      const page = UrlScheme.url();
      if (page) this.origin.set(new URL(page).origin);
    }
    if (this.host) {
      this.mode.set('Local');
      await this.studio.restore('Local');
      await this.loadLocal();
      await this.refreshProviders();
      this.local.open(this.host.url);
    }
    const saved = await Storage.getItem('negiko.hub');
    if (saved) this.origin.set(hubOrigin(saved));
    const token = await Storage.getItem('negiko.session');
    if (saved && token && !this.closed) {
      const hub = this.sessionHub(this.origin(), token);
      const user = await hub.api<User>('auth/me');
      if (!this.closed && !this.api) await this.activate(hub, user);
    }
  }
  private sessionHub(origin: string, token: string) {
    const hub: Hub = new Hub(origin, token, async () => {
      if (this.api === hub) await this.forgetSession();
      else if (!this.api) await Storage.removeItem('negiko.session');
    });
    return hub;
  }
  private async activate(hub: Hub, user: User) {
    this.api = hub;
    this.origin.set(hub.origin);
    this.account.set(user);
    await this.studio.restore('Cloud');
    if (this.closed || this.api !== hub) return;
    this.cloud.open(hub.socket());
    await this.switchMode('Cloud');
    void this.refreshUsage();
  }
  route(nodeId: string) {
    return nodeId === 'local'
      ? { link: this.local, target: null }
      : { link: this.cloud, target: nodeId };
  }
  close() {
    this.closed = true;
    this.studio.close();
    this.resetRoster();
    this.local.close();
    this.cloud.close();
    this.host?.dispose();
  }
  fail(e: unknown) {
    this.notice.set(e instanceof Error ? e.message : String(e));
  }
  pushToast(item: Omit<ToastItem, 'id'>) {
    const id = crypto.randomUUID();
    this.toasts.update((list) => [...list.slice(-3), { ...item, id }]);
    setTimeout(() => this.dismissToast(id), 7000);
  }
  dismissToast(id: string) {
    this.toasts.update((list) => list.filter((t) => t.id !== id));
  }
  async refreshUsage() {
    if (!this.api || this.closed) {
      this.usage.set(null);
      return;
    }
    try {
      const data = await this.api.api<AccountUsage>('account/usage');
      if (!this.closed && this.api) this.usage.set(data);
    } catch {
      /* Endpoint optional in mock fixtures */
    }
  }
  async refreshTokenSavings() {
    if (this.closed) return;
    const localOnline = this.local.nodes().find((n) => n.online);
    const targetNode =
      this.mode() === 'Local'
        ? localOnline?.node_id
        : (this.cloud.nodes().find((n) => n.online)?.node_id ?? localOnline?.node_id);
    if (!targetNode) return;
    try {
      const r = await this.studio.request(targetNode, { op: 'token.savings_query' });
      if (!this.closed && r.op === 'token.savings_state') {
        this.tokenSavings.set(r.snapshot);
      }
    } catch {
      /* Optional in older nodes or mocks */
    }
  }
  replySshAuth(secret: string | null) {
    const prompt = this.sshAuthPrompt();
    if (!prompt) return;
    this.sshAuthPrompt.set(null);
    const link = prompt.mode === 'Local' ? this.local : this.cloud;
    const target = prompt.mode === 'Local' ? null : (prompt.target_node_id ?? null);
    void link
      .send({ op: 'ssh.auth_reply', prompt_id: prompt.prompt_id, secret }, crypto.randomUUID(), target)
      .catch((e) => this.fail(e));
  }
  async run(work: () => void | Promise<void>) {
    if (this.busy() || this.closed) return;
    this.busy.set(true);
    this.notice.set('');
    try {
      await work();
    } catch (e) {
      this.fail(e);
    } finally {
      this.busy.set(false);
    }
  }
  get hub() {
    if (!this.api) throw Error('Sign in to a Hub first');
    return this.api;
  }
  get link() {
    return this.mode() === 'Local' ? this.local : this.cloud;
  }
  get providers() {
    return [...this.remoteProviders(), ...this.localProviders()];
  }
  // Keep local-only conversations off the Hub. Switching modes selects a
  // separate history, never silently uploads a local prompt or its context.
  get choices(): Choice[] {
    const list = this.mode() === 'Local' ? this.localProviders() : this.remoteProviders();
    return list.flatMap((provider) => provider.models.map((m) => ({ provider, model: m.id })));
  }
  get nodes() {
    return [...this.local.nodes(), ...this.cloud.nodes()].filter((n) => n.online);
  }
  refreshLocal() {
    if (!this.host) return;
    this.info.set(JSON.parse(this.host.info()));
    this.localProviders.set(JSON.parse(this.host.publicProviders()));
  }
  async refreshProviders() {
    this.refreshLocal();
    if (this.api) this.remoteProviders.set(await this.api.api<Provider[]>('providers'));
    for (const bot of this.bots())
      if (!bot.spec().model && bot.spec().backend === 'api' && this.choices[0])
        await bot.choose(this.choices[0]);
  }
  roots(roots: string[]) {
    if (!this.host || this.bots().some((b) => b.running()))
      throw Error('Finish the active turn before changing workspaces');
    this.host.setAllowedRoots(roots);
    for (const bot of this.bots()) bot.lost('Local');
    this.studio.restartLocal();
    this.local.open(this.host.url);
    this.refreshLocal();
  }
  async refreshAccount() {
    this.account.set(await this.hub.api<User>('auth/me'));
    await this.refreshProviders();
    await this.refreshUsage();
  }
  async policy(mode: Policy) {
    try {
      await this.host?.setSecurityMode(mode);
    } finally {
      this.refreshLocal();
    }
  }
  async login(origin: string, action: 'register' | 'login', username: string, password: string) {
    this.ensureIdle();
    const base = hubOrigin(origin);
    const session = await new Hub(base).api<Session>('auth/' + action, 'POST', { username, password });
    if (this.closed) return;
    await Storage.removeItem('negiko.session');
    await Storage.setItem('negiko.hub', base);
    await Storage.setItem('negiko.session', session.token);
    if (!this.closed) await this.activate(this.sessionHub(base, session.token), session.user);
  }
  private async forgetSession() {
    this.resetRoster();
    this.studio.reset('Cloud');
    this.cloud.close();
    this.api = undefined;
    this.account.set(null);
    this.usage.set(null);
    this.remoteProviders.set([]);

    await Storage.removeItem('negiko.session');
    if (!this.closed) await this.switchMode(this.host ? 'Local' : 'Cloud');
  }
  async logout() {
    this.ensureIdle();
    try {
      await this.hub.api('auth/logout', 'POST');
    } finally {
      if (this.api) await this.forgetSession();
    }
  }
  private ensureIdle() {
    if (this.bots().some((b) => b.running())) throw Error('Stop running Bots first');
  }
  private resetRoster() {
    for (const b of this.bots()) b.dispose();
    this.bots.set([]);
    this.selected.set(null);
  }
  private async loadLocal() {
    const raw = await Storage.getItem(rosterKey);
    if (this.closed) return;
    if (raw === null) {
      const spec = newBot('Negiko', 'local');
      spec.workspace_dir = this.host!.ensureBotWorkspace('negiko');
      this.bots.set([new Resident(this, spec)]);
      await this.persist(this.bots()[0]);
    } else this.bots.set((JSON.parse(raw) as RecordBot[]).map((b) => new Resident(this, b)));
    this.selected.set(this.bots()[0] ?? null);
  }
  async switchMode(mode: Mode) {
    this.ensureIdle();
    await this.writes;
    this.resetRoster();
    this.mode.set(mode);
    if (mode === 'Local') {
      await this.loadLocal();
      this.refreshLocal();
      return;
    }
    if (!this.api) return;
    const api = this.api;
    const [providers, records] = await Promise.all([
      api.api<Provider[]>('providers'),
      api.api<RecordBot[]>('bots'),
    ]);
    if (api !== this.api || this.closed) return;
    this.remoteProviders.set(providers);
    this.bots.set(records.map((b) => new Resident(this, b)));
    if (this.bots()[0]) await this.select(this.bots()[0]);
  }
  async select(b: Resident) {
    this.selected.set(b);
    await b.restore();
  }
  persist(bot: Resident) {
    if (!this.bots().includes(bot)) return Promise.resolve();
    const api = this.mode() === 'Cloud' ? this.hub : null;
    const data = api ? bot.record(false) : this.bots().map((b) => b.record(true));
    const next = this.writes.then(async () => {
      if (api) await api.api('bots', 'POST', data);
      else await Storage.setItem(rosterKey, JSON.stringify(data));
    });
    this.writes = next.catch((e) => this.fail(e));
    return next;
  }
  async saveBot(spec: BotSpec, existing?: Resident, auto = false) {
    const node = this.link.nodes().find((n) => n.online && n.node_id === spec.node_id);
    const sshHostId = spec.ssh_host_id?.trim() || null;
    spec = { ...spec, ssh_host_id: sshHostId };
    if (
      !auto &&
      spec.workspace_dir &&
      this.bots().some(
        (b) =>
          b !== existing &&
          b.spec().node_id === spec.node_id &&
          (b.spec().ssh_host_id ?? null) === sshHostId &&
          overlaps(b.spec().workspace_dir, spec.workspace_dir),
      )
    )
      throw Error('Choose a separate directory outside other Bot workspaces');
    if (!node || !spec.name.trim()) throw Error('Enter a name and choose an online machine');
    if (spec.backend === 'acp' && !node.agents.includes(spec.agent))
      throw Error('Choose a configured agent');
    if (
      spec.backend === 'api' &&
      (this.choices.length > 0 || spec.model || spec.provider_id) &&
      !this.choices.some((c) => c.model === spec.model && c.provider.provider_id === spec.provider_id)
    )
      throw Error('Choose a model from Providers');
    if (sshHostId) {
      if (!spec.workspace_dir) throw Error('Choose a remote workspace directory');
      const r = await this.studio.request(spec.node_id, {
        op: 'sftp.list_dir',
        ssh_host_id: sshHostId,
        path: spec.workspace_dir,
      });
      if (r.op === 'sftp.entries' && r.path) {
        spec = { ...spec, workspace_dir: r.path };
      }
    } else if (auto) {
      if (spec.node_id !== 'local' || !this.host) throw Error('Select a remote workspace');
      const old = this.host.url;
      spec = { ...spec, workspace_dir: this.host.ensureBotWorkspace(spec.id) };
      if (old !== this.host.url) {
        for (const bot of this.bots()) bot.lost('Local');
        this.studio.restartLocal();
        this.local.open(this.host.url);
        this.refreshLocal();
      }
    } else {
      if (!spec.workspace_dir) throw Error('Choose a workspace directory');
      if (
        spec.node_id === 'local' &&
        this.host &&
        !node.allowed_roots.some(
          (r) =>
            spec.workspace_dir === r ||
            spec.workspace_dir.startsWith(r + '/') ||
            spec.workspace_dir.startsWith(r + '\\'),
        )
      ) {
        this.roots([...node.allowed_roots, spec.workspace_dir]);
      } else
        await this.studio.request(spec.node_id, {
          op: 'local.workspace_tree',
          workspace: spec.workspace_dir,
          path: '.',
        });
    }
    if (
      auto &&
      this.bots().some(
        (b) =>
          b !== existing &&
          b.spec().node_id === spec.node_id &&
          overlaps(b.spec().workspace_dir, spec.workspace_dir),
      )
    )
      throw Error('That directory already belongs to another Bot');
    const bot = existing ?? new Resident(this, spec);
    const prior = bot.spec();
    if (existing) {
      if (bot.running()) throw Error('Stop the Bot before editing');
      if (
        prior.backend !== spec.backend ||
        prior.node_id !== spec.node_id ||
        (prior.ssh_host_id ?? null) !== (spec.ssh_host_id ?? null) ||
        prior.workspace_dir !== spec.workspace_dir ||
        prior.agent !== spec.agent
      )
        bot.reset();
      if (
        prior.system_prompt !== spec.system_prompt ||
        prior.provider_id !== spec.provider_id ||
        prior.model !== spec.model ||
        prior.tools !== spec.tools ||
        prior.browser_tools !== spec.browser_tools ||
        prior.computer_tools !== spec.computer_tools
      )
        bot.resetSession();
      bot.spec.set(spec);
    } else this.bots.set([bot, ...this.bots()]);
    try {
      await this.persist(bot);
    } catch (e) {
      if (existing) bot.spec.set(prior);
      else this.bots.update((l) => l.filter((b) => b !== bot));
      throw e;
    }
    await this.select(bot);
  }
  async deleteBot(b: Resident) {
    if (b.running()) throw Error('Stop this Bot first');
    await this.writes;
    if (this.mode() === 'Cloud') await this.hub.api('bots/' + encodeURIComponent(b.spec().id), 'DELETE');
    b.dispose();
    this.bots.update((l) => l.filter((x) => x !== b));
    if (this.mode() === 'Local')
      await Storage.setItem(rosterKey, JSON.stringify(this.bots().map((x) => x.record(true))));
    this.selected.set(null);
    if (this.bots()[0]) await this.select(this.bots()[0]);
  }
  private receive(mode: Mode, frame: Frame) {
    const p = frame.payload;
    if (p.op === 'node.policy' && mode === 'Local') {
      this.refreshLocal();
      this.local.nodes.update((nodes) => nodes.map((n) => ({ ...n, security_mode: p.security_mode })));
    }
    if (p.op === 'node.presence') {
      if (mode === 'Local') this.refreshLocal();
      if (mode === this.mode()) for (const bot of this.bots()) if (!bot.node()) bot.lost(mode);
      if (p.nodes.some((n) => n.online)) void this.refreshTokenSavings();
    }
    if (p.op === 'ssh.auth_prompt') {
      this.sshAuthPrompt.set({
        prompt_id: p.prompt_id,
        host_id: p.host_id,
        prompt: p.prompt,
        echo: p.echo,
        mode,
        target_node_id: frame.target_node_id ?? null,
      });
    }
    for (const b of this.bots()) b.receive(mode, frame);
  }
  handoff(
    nodeId: string,
    agent: string,
    cwd: string,
    note: string,
    through: number,
    sshHostId?: string | null,
  ) {
    const node = this.nodes.find((n) => n.node_id === nodeId);
    if (
      !node ||
      !node.agents.includes(agent) ||
      (!sshHostId && !node.allowed_roots.some((r) => inside(r, cwd))) ||
      (sshHostId && !cwd.trim())
    )
      throw Error('Choose an online node, allowed workspace and agent');
    const thread = this.selected()!.thread();
    const brief = Native.Protocol.buildDispatchBrief(
      JSON.stringify({ ...thread, messages: thread.messages.slice(0, through + 1) }),
      note,
    );

    this.view.set('Studio');
    void this.studio
      .launch('acp', nodeId, cwd, agent, brief, undefined, undefined, sshHostId ?? null)
      .catch(this.studio.fail);
  }
}
