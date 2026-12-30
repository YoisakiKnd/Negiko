import { Studio } from './studio';
import { signal, Storage, UrlScheme, batch, host } from 'nsh';
import * as Native from 'negiko-native';
import { Hub, Transport, hubOrigin, type Dial } from './Transport';
import {
  blank,
  uuid,
  type Frame,
  type Choice,
  type LocalInfo,
  type Message,
  type Mode,
  type Policy,
  type Provider,
  type Session,
  type StreamEvent,
  type Summary,
  type Thread,
  type User,
} from './types';

const historyKey = 'negiko.local.threads';
export type Tool = { name: string; status: string; preview?: string };
export type Detail = { tools: Record<string, Tool>; elapsed?: number };
export type Draft = Detail & { reason: string; text: string; since?: number; model: string };
type Active = {
  link: Transport;
  id: string;
  thread: Thread;
  user: Message;
  fold: Native.TurnAggregator;
  cancel?: string;
};
export class Workspace {
  readonly view = signal<'Bot' | 'Studio'>('Bot');
  readonly settings = signal<'Providers' | 'Account' | 'Nodes' | null>(null);
  openSettings() {
    this.settings.set(this.mode() === 'Local' || this.account() ? 'Providers' : 'Account');
  }
  readonly notice = signal('');

  readonly mode = signal<Mode>('Cloud');
  readonly studio: Studio;
  readonly local: Transport;
  readonly cloud: Transport;
  readonly info = signal<LocalInfo | null>(null);
  readonly account = signal<User | null>(null);
  readonly origin = signal('http://127.0.0.1:8787');
  readonly localProviders = signal<Provider[]>([]);
  readonly remoteProviders = signal<Provider[]>([]);
  readonly choice = signal<Choice | null>(null);
  readonly threads = signal<Summary[]>([]);
  readonly thread = signal<Thread>(blank());
  readonly prompt = signal('');
  readonly parseThink = signal(true);
  readonly draft = signal<Draft | null>(null);
  readonly details = signal<Record<string, Detail>>({});
  readonly busy = signal(false);
  readonly host?: Native.EmbeddedNode;
  private history: Thread[] = [];
  private active?: Active;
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
          if (this.active?.link.mode === mode) this.abort('Connection lost. Retry your message.');
        },
        dial,
      );
    this.local = make('Local');
    this.cloud = make('Cloud');
    this.studio = new Studio(this);
    if (native) {
      try {
        this.host = new Native.EmbeddedNode(host.params.temporaryNode === true ? ':temporary:' : undefined);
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
      this.refreshLocal();
      this.mode.set('Local');
      this.local.open(this.host.url);
      this.selectDefault();
    }
    const saved = await Storage.getItem('negiko.hub');
    if (saved) this.origin.set(hubOrigin(saved));
    if (this.host) {
      this.history = JSON.parse((await Storage.getItem(historyKey)) ?? '[]');
      if (this.mode() === 'Local') this.threads.set(this.history);
    }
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
    this.cloud.open(hub.socket());
    await this.switchMode('Cloud');
  }
  route(nodeId: string) {
    return nodeId === 'local'
      ? { link: this.local, target: null }
      : { link: this.cloud, target: nodeId };
  }
  close() {
    this.closed = true;
    this.studio.close();
    this.abort();
    this.local.close();
    this.cloud.close();
    this.host?.dispose();
  }
  fail(e: unknown) {
    this.notice.set(e instanceof Error ? e.message : String(e));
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
  private selectDefault(preferred?: Summary) {
    const options = this.choices;
    this.choice.set(
      options.find(
        (c) =>
          c.provider.provider_id === preferred?.active_provider_id &&
          c.model === preferred?.active_model,
      ) ??
        options[0] ??
        null,
    );
  }
  refreshLocal() {
    if (!this.host) return;
    this.info.set(JSON.parse(this.host.info()));
    this.localProviders.set(JSON.parse(this.host.publicProviders()));
  }
  async refreshProviders() {
    this.refreshLocal();
    if (this.api) this.remoteProviders.set(await this.api.api<Provider[]>('providers'));
    this.selectDefault(this.thread());
  }
  roots(roots: string[]) {
    if (!this.host || this.active) throw Error('Finish the active turn before changing workspaces');
    this.host.setAllowedRoots(roots);
    this.studio.reset('Local');
    this.local.open(this.host.url);
    this.refreshLocal();
  }
  async refreshAccount() {
    this.account.set(await this.hub.api<User>('auth/me'));
    await this.refreshProviders();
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
    this.abort();
    this.studio.reset('Cloud');
    this.cloud.close();
    this.api = undefined;
    this.account.set(null);
    this.remoteProviders.set([]);
    this.details.set({});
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
    if (this.active) throw Error('Stop the active turn first');
  }
  async switchMode(mode: Mode) {
    this.ensureIdle();
    if (mode === 'Local' && !this.host) throw Error('Local mode requires the native app');
    batch(() => {
      this.mode.set(mode);
      this.thread.set(blank());
      this.prompt.set('');
      this.threads.set(mode === 'Local' ? this.history : []);
      this.selectDefault();
    });
    if (mode === 'Cloud') {
      if (!this.api) {
        this.openSettings();
        return;
      }
      const [providers, threads] = await Promise.all([
        this.api.api<Provider[]>('providers'),
        this.api.api<Summary[]>('threads'),
      ]);
      this.remoteProviders.set(providers);
      this.threads.set(threads);
      this.selectDefault();
    }
  }
  async open(summary: Summary) {
    this.ensureIdle();
    const thread =
      this.mode() === 'Local'
        ? this.history.find((t) => t.id === summary.id)
        : await this.hub.api<Thread>('threads/' + summary.id);
    if (!thread) throw Error('Thread not found');
    this.prompt.set('');
    this.thread.set(thread);
    this.selectDefault(summary);
  }
  newThread() {
    this.ensureIdle();
    this.prompt.set('');
    this.thread.set(blank());
  }
  async rename(title: string) {
    this.ensureIdle();
    const thread = this.thread();
    title = title.trim();
    if (!title) throw Error('Give this thread a title');
    if (this.mode() === 'Cloud') await this.hub.api('threads/' + thread.id, 'PATCH', { title });
    await this.save({ ...thread, title });
  }
  async remove() {
    this.ensureIdle();
    const id = this.thread().id;
    if (this.mode() === 'Cloud') await this.hub.api('threads/' + id, 'DELETE');
    this.threads.update((list) => list.filter((t) => t.id !== id));
    this.newThread();
    if (this.mode() === 'Local') {
      this.history = this.history.filter((t) => t.id !== id);
      await Storage.setItem(historyKey, JSON.stringify(this.history));
    }
  }
  private async save(thread: Thread) {
    this.thread.set(thread);
    this.threads.update((list) => [thread, ...list.filter((t) => t.id !== thread.id)]);
    if (this.mode() === 'Local') {
      this.history = [thread, ...this.history.filter((t) => t.id !== thread.id)];
      await Storage.setItem(historyKey, JSON.stringify(this.history));
    }
  }
  send() {
    if (this.active || this.busy()) return;
    const selection = this.choice(),
      text = this.prompt().trim();
    if (!text) return;
    if (!selection) {
      this.openSettings();
      this.notice.set('Choose a provider in Settings first');
      return;
    }
    const { provider, model } = selection;
    const user: Message = {
      id: uuid(),
      role: 'user',
      blocks: [{ type: 'text', text }],
      created_at_ms: Date.now(),
      model_tag: null,
    };
    const thread = this.thread();
    const active: Active = {
      thread,
      user,
      id: uuid(),
      link: this.link,
      fold: new Native.TurnAggregator(Date.now(), model),
    };
    this.active = active;
    const messages = [...thread.messages, user];
    batch(() => {
      this.notice.set('');
      this.prompt.set('');
      this.thread.set({
        ...thread,
        title: thread.messages.length ? thread.title : text.split('\n')[0].slice(0, 48),
        active_model: model,
        active_provider_id: provider.provider_id,
        messages,
      });
      this.draft.set({ text: '', reason: '', model, tools: {} });
    });
    void active.link
      .send(
        {
          op: 'bot.turn_start',
          provider_id: provider.provider_id,
          model,
          thread_id: thread.id,
          messages,
          parse_think_tags: this.parseThink(),
        },
        active.id,
      )
      .catch((e) => {
        if (this.active === active) this.abort(String(e));
      });
  }
  cancel() {
    const a = this.active;
    if (!a || a.cancel) return;
    a.cancel = uuid();
    void a.link.send({ op: 'bot.turn_cancel', thread_id: a.thread.id }, a.cancel).catch((e) => {
      if (a === this.active) this.abort(String(e));
    });
  }
  private abort(reason = '') {
    const a = this.active;
    if (!a) return;
    this.active = undefined;
    a.fold.dispose();
    this.thread.set(a.thread);
    this.draft.set(null);
    if (!this.prompt()) this.prompt.set((a.user.blocks[0] as { text: string }).text);
    this.notice.set(reason);
  }
  private receive(mode: Mode, { id, payload: p }: Frame) {
    if (p.op === 'node.policy' && mode === 'Local') {
      this.refreshLocal();
      this.local.nodes.update((nodes) => nodes.map((n) => ({ ...n, security_mode: p.security_mode })));
    }
    const a = this.active;
    if (!a || a.link.mode !== mode) return;
    if (a.cancel === id) {
      if (p.op === 'ack') this.abort('Stopped');
      else if (p.op === 'error') this.abort(p.message);
      return;
    }
    if (id !== a.id) return;
    if (p.op === 'error') {
      this.abort(p.message);
      return;
    }
    if (p.op !== 'bot.event' || p.thread_id !== a.thread.id) return;
    try {
      this.event(a, p.event);
    } catch (e) {
      this.abort(String(e));
    }
  }
  private event(a: Active, e: StreamEvent) {
    const d = this.draft()!;
    if (e.kind === 'turn_completed' && e.stop_reason === 'cancelled') {
      this.abort('Stopped');
      return;
    }
    a.fold.push(JSON.stringify(e));
    switch (e.kind) {
      case 'thinking_delta':
        this.draft.set({ ...d, reason: d.reason + e.text, since: d.since ?? Date.now() });
        break;
      case 'text_delta':
        this.draft.set({ ...d, text: d.text + e.text, elapsed: d.elapsed ?? duration(d) });
        break;
      case 'tool_call_started':
        this.draft.set({
          ...d,
          tools: { ...d.tools, [e.call_id]: { name: e.title || e.name, status: 'pending' } },
        });
        break;
      case 'tool_call_status':
        this.draft.set({
          ...d,
          tools: {
            ...d.tools,
            [e.call_id]: {
              name: d.tools[e.call_id]?.name || e.call_id,
              status: e.status,
              preview: e.output_preview,
            },
          },
        });
        break;
      case 'turn_completed': {
        const message: Message = JSON.parse(a.fold.finish());
        a.fold.dispose();
        this.active = undefined;
        this.details.update((prev) => ({
          ...prev,
          [message.id]: { tools: d.tools, elapsed: d.elapsed ?? duration(d) },
        }));
        this.draft.set(null);
        void this.save({ ...this.thread(), messages: [...this.thread().messages, message] }).catch((e) =>
          this.fail(e),
        );
        break;
      }
    }
  }
  handoff(nodeId: string, agent: string, cwd: string, note: string, through: number) {
    const node = this.nodes.find((n) => n.node_id === nodeId);
    if (!node || !node.agents.includes(agent) || !node.allowed_roots.includes(cwd))
      throw Error('Choose an online node, allowed workspace and agent');
    const thread = this.thread();
    const brief = Native.Protocol.buildDispatchBrief(
      JSON.stringify({ ...thread, messages: thread.messages.slice(0, through + 1) }),
      note,
    );

    this.view.set('Studio');
    void this.studio.launch('acp', nodeId, cwd, agent, brief).catch(this.studio.fail);
  }
}
function duration(d: Draft) {
  return d.since === undefined ? undefined : Date.now() - d.since;
}
