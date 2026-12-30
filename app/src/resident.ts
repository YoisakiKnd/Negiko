import { signal } from 'nsh';
import { TurnAggregator } from 'negiko-native';
import type { Workspace, Draft, Detail, Tool } from './workspace';
import {
  blank,
  uuid,
  type Block,
  type Choice,
  type Thread,
  type Message,
  type Frame,
  type Mode,
  type Permission,
  type AgentEvent,
} from './types';

export type BotSpec = {
  id: string;
  name: string;
  badge: string;
  color: string;
  backend: 'api' | 'acp';
  node_id: string;
  workspace_dir: string;
  agent: string;
  model: string;
  provider_id: string;
  system_prompt: string;
  tools: boolean;
  effort: string;
  budget: string;
  temperature: number;
  max: string;
  parse: boolean;
};
export const newBot = (name: string, node: string): BotSpec => ({
  id: uuid(),
  name,
  badge: '',
  color: '#2563EB',
  backend: 'api',
  node_id: node,
  workspace_dir: '',
  agent: '',
  model: '',
  provider_id: '',
  system_prompt: '',
  tools: false,
  effort: '',
  budget: '',
  temperature: 0.7,
  max: '',
  parse: true,
});
export type RecordBot = BotSpec & {
  history?: Thread;
  thread_id?: string;
  snippet?: string;
  updated?: number;
  details?: Record<string, Detail>;
};
export type FileChip = { name: string; block: Block };
export type Pending = {
  title: string;
  detail: string;
  patch?: string;
  options: { label: string; id: string }[];
  answer: (choice: string) => void;
};
type Call = Extract<Block, { type: 'tool_use' }>;
type Flight = {
  id: string;
  started: number;
  fold?: TurnAggregator;
  previous: Thread;
  round: number;
  job?: string;
  user: Message;
  committed?: boolean;
  permissions: Map<string, Pending>;
  attachments: FileChip[];
  text: string;
};
const schema = (name: string, description: string, keys: string[]) => ({
  name,
  description,
  parameters: {
    type: 'object',
    properties: Object.fromEntries(keys.map((k) => [k, { type: 'string' }])),
    required: keys,
    additionalProperties: false,
  },
});
const tools = [
  schema('list_dir', 'List a workspace directory. Use . for the root.', ['path']),
  schema('read_file', 'Read a UTF-8 file relative to the workspace.', ['path']),
  schema('write_file', 'Propose a replacement with the complete UTF-8 contents.', ['path', 'content']),
  schema('run_command', 'Run a shell command in the isolated workspace.', ['command']),
  schema('git_status', 'Get the workspace Git status.', []),
];
export const textOf = (m: Message) =>
  m.blocks
    .map((b) => (b.type === 'text' ? b.text : ''))
    .filter(Boolean)
    .join('\n');
const message = (role: Message['role'], blocks: Block[]): Message => ({
  id: uuid(),
  role,
  blocks,
  created_at_ms: Date.now(),
  model_tag: null,
});
const fresh = (model: string): Draft => ({ model, reason: '', text: '', tools: {} });
const labels = { allow_once: 'Allow once', allow_session: 'Allow for session', deny: 'Deny' };
export class Resident {
  readonly spec;
  readonly thread;
  readonly snippet;
  readonly updated;
  readonly details;
  readonly prompt = signal('');
  readonly attachments = signal<FileChip[]>([]);
  readonly draft = signal<Draft | null>(null);
  readonly approval = signal<Pending | null>(null);
  readonly loading = signal(false);
  readonly running = signal(false);
  private active?: Flight;
  private session = '';
  private grants = new Set<string>();
  // A branch created by Edit or Stop doesn't exist on the Hub until its next completed turn.
  private branch = false;
  private remote = '';
  private disposed = false;
  constructor(
    readonly w: Workspace,
    data: RecordBot,
  ) {
    const { history, details, snippet, updated, thread_id, ...spec } = data;
    this.spec = signal<BotSpec>({ ...newBot(data.name, data.node_id), ...spec });
    this.thread = signal<Thread>(history ?? blank());
    this.details = signal<Record<string, Detail>>(details ?? {});
    this.snippet = signal(snippet ?? '');
    this.updated = signal(updated ?? 0);
    this.remote = history ? '' : (thread_id ?? '');
    this.branch = !!history && !thread_id;
  }
  record(local: boolean): RecordBot {
    // A simultaneous save of another local Bot must not snapshot this Bot mid-tool.
    const t = this.active?.previous ?? this.thread();
    const api = this.spec().backend === 'api';
    return {
      ...this.spec(),
      snippet: this.snippet(),
      updated: this.updated(),
      thread_id: this.remote || (api && !this.branch && t.messages.length ? t.id : undefined),
      history: local || !api || this.branch ? t : undefined,
      details: this.historyDetails(t),
    };
  }
  private historyDetails(t: Thread) {
    const details = this.details();
    return Object.fromEntries(t.messages.filter((m) => details[m.id]).map((m) => [m.id, details[m.id]]));
  }
  async restore() {
    if (!this.remote || this.loading()) return;
    this.loading.set(true);
    try {
      const t = await this.w.hub.api<Thread>('threads/' + encodeURIComponent(this.remote));
      this.thread.set(t);
      this.remote = '';
    } finally {
      this.loading.set(false);
    }
  }
  async choose(c: Choice) {
    if (this.running()) throw Error('Stop the Bot first');
    this.grants.clear();
    this.spec.set({ ...this.spec(), model: c.model, provider_id: c.provider.provider_id });
    await this.w.persist(this);
  }
  reset() {
    this.stop();
    this.resetSession();
    this.remote = '';
    this.branch = false;
    this.thread.set(blank());
    this.details.set({});
    this.snippet.set('');
    this.prompt.set('');
    this.attachments.set([]);
  }
  dispose() {
    this.disposed = true;
    this.stop();
    this.resetSession();
  }
  lost(mode: Mode) {
    if (mode === this.w.mode() || this.w.route(this.spec().node_id).link.mode === mode) {
      this.session = '';
      this.grants.clear();
      if (this.active) this.abort('Connection lost');
    }
  }
  private append(m: Message) {
    this.thread.update((t) => ({ ...t, messages: [...t.messages, m] }));
  }
  edit(index: number) {
    if (this.running()) return;
    const t = this.thread(),
      m = t.messages[index];
    this.resetSession();
    this.branch = true;
    this.thread.set({ ...t, id: uuid(), messages: t.messages.slice(0, index) });
    this.details.set(this.historyDetails(this.thread()));
    this.prompt.set(
      m.blocks
        .filter((b) => b.type === 'text' && !b.text.startsWith('@file:'))
        .map((b) => (b.type === 'text' ? b.text : ''))
        .join('\n'),
    );
    this.attachments.set(
      m.blocks.flatMap<FileChip>((block) =>
        block.type === 'image'
          ? [{ name: 'Image', block }]
          : block.type === 'text' && block.text.startsWith('@file:')
            ? [{ name: block.text.slice(6).split('\n')[0], block }]
            : [],
      ),
    );
  }
  regenerate(index: number) {
    const messages = this.thread().messages;
    while (index >= 0 && messages[index].role !== 'user') index--;
    if (index >= 0) {
      this.edit(index);
      this.send();
    }
  }
  private closeSession(session_id: string) {
    if (!session_id) return;
    const { link, target } = this.w.route(this.spec().node_id);
    void link.send({ op: 'acp.close', session_id }, uuid(), target).catch(() => {});
  }
  resetSession() {
    this.closeSession(this.session);
    this.grants.clear();
    this.session = '';
  }
  send() {
    if (this.active || this.loading() || this.disposed || this.remote) return;
    const b = this.spec(),
      text = this.prompt().trim();
    const blocks: Block[] = [
      ...(text ? [{ type: 'text' as const, text }] : []),
      ...this.attachments().map((f) => f.block),
    ];
    if (!blocks.length) return;
    if (
      b.backend === 'api' &&
      !this.w.choices.some((c) => c.provider.provider_id === b.provider_id && c.model === b.model)
    ) {
      this.w.openSettings();
      this.w.notice.set('Choose a configured model first');
      return;
    }
    if (
      b.backend === 'api' &&
      [b.max, b.budget].some(
        (n) => n && (!Number.isInteger(Number(n)) || Number(n) < 1 || Number(n) > 4294967295),
      )
    ) {
      this.w.notice.set('Use a positive token limit or leave it blank');
      return;
    }
    if (!this.node()) {
      this.w.fail('Bot machine is offline');
      return;
    }
    const user = message('user', blocks);
    const a: Flight = {
      id: uuid(),
      started: Date.now(),
      round: 0,
      permissions: new Map(),
      user,
      text,
      attachments: this.attachments(),
      previous: this.thread(),
    };
    this.active = a;
    this.running.set(true);
    this.w.notice.set('');
    this.prompt.set('');
    this.attachments.set([]);
    if (!a.previous.messages.length)
      this.thread.set({ ...a.previous, title: text.slice(0, 48) || b.name });
    this.append(user);
    void (b.backend === 'api' ? this.stream(a) : this.acp(a)).catch((e) => this.failed(a, e));
  }
  node() {
    const id = this.spec().node_id;
    return (this.w.mode() === 'Local' ? this.w.local : this.w.cloud)
      .nodes()
      .find((n) => n.online && n.node_id === id);
  }
  request(payload: object, id?: string) {
    if (!this.node()) throw Error('Bot machine is offline');
    return this.w.studio.request(this.spec().node_id, payload, id);
  }
  private async stream(a: Flight) {
    const b = this.spec();
    a.id = uuid();
    a.fold = new TurnAggregator(Date.now(), b.model);
    this.draft.set(fresh(b.model));
    await this.w.link.send(
      {
        op: 'bot.turn_start',
        thread_id: this.thread().id,
        provider_id: b.provider_id,
        model: b.model,
        messages: this.thread().messages,
        tools: b.tools && a.round < 8 ? tools : [],
        system_prompt: b.system_prompt || undefined,
        temperature: b.temperature,
        reasoning_effort: b.effort || undefined,
        thinking_budget_tokens: b.budget ? Number(b.budget) : undefined,
        max_output_tokens: b.max ? Number(b.max) : undefined,
        parse_think_tags: b.parse,
      },
      a.id,
    );
  }
  private async acp(a: Flight) {
    const b = this.spec();
    this.draft.set(fresh(b.agent));
    const blocks = [...a.user.blocks];
    if (!this.session) {
      const r = await this.request({ op: 'acp.spawn', agent: b.agent, cwd: b.workspace_dir });
      if (r.op !== 'acp.spawned') throw Error('ACP launch failed');
      if (this.active !== a) return this.closeSession(r.session_id);
      this.session = r.session_id;
      if (b.system_prompt) blocks.unshift({ type: 'text', text: b.system_prompt });
    }
    await this.request({ op: 'acp.prompt', session_id: this.session, blocks });
  }
  receive(mode: Mode, f: Frame) {
    const p = f.payload,
      b = this.spec();
    const same =
      mode === this.w.route(b.node_id).link.mode && (mode === 'Local' || f.target_node_id === b.node_id);
    if (p.op === 'acp.closed' && same && p.session_id === this.session) {
      this.session = '';
      if (this.active) this.abort(p.reason);
      return;
    }
    const a = this.active;
    if (!a) return;
    try {
      if (b.backend === 'acp') {
        if (same && p.op === 'acp.event' && p.session_id === this.session) this.event(a, p.event);
        return;
      }
      if (mode !== this.w.mode() || a.id !== f.id || f.target_node_id) return;
      if (p.op === 'error') throw Error(p.message);
      if (p.op === 'bot.event' && p.thread_id === this.thread().id && a.fold) this.event(a, p.event);
    } catch (e) {
      this.failed(a, e);
    }
  }
  private event(a: Flight, e: AgentEvent) {
    const d = this.draft();
    if (!d) return;
    if (e.kind === 'session_state' || e.kind === 'plan_updated') return;
    if (e.kind === 'permission_required') {
      this.acpApproval(a, e);
      return;
    }
    if (e.kind === 'permission_resolved') {
      this.resolvePermission(a, e.request_id);
      return;
    }
    if (e.kind === 'diff_generated') {
      this.setTool(e.call_id, { diff: e.unified_diff, path: e.path });
      return;
    }
    if (e.kind === 'error') throw Error(e.message);
    if (e.kind === 'turn_completed' && e.stop_reason === 'cancelled') {
      this.abort('Stopped');
      return;
    }
    a.fold?.push(JSON.stringify(e));
    const elapsed = d.elapsed ?? (d.since ? Date.now() - d.since : undefined);
    switch (e.kind) {
      case 'thinking_delta':
        this.draft.set({ ...d, reason: d.reason + e.text, since: d.since ?? Date.now() });
        break;
      case 'text_delta':
        this.draft.set({ ...d, text: d.text + e.text, elapsed });
        break;
      case 'tool_call_started':
        this.setTool(e.call_id, { name: e.title || e.name, status: 'Calling' });
        break;
      case 'tool_call_status':
        this.setTool(e.call_id, { status: e.status, preview: e.output_preview });
        break;
      case 'tool_call_args_delta':
        this.setTool(e.call_id, {
          preview: ((d.tools[e.call_id]?.preview ?? '') + e.args_chunk).slice(0, 4096),
        });
        break;
      case 'turn_completed': {
        const reply: Message = a.fold
          ? JSON.parse(a.fold.finish())
          : {
              ...message('assistant', [
                ...(d.reason ? [{ type: 'thinking' as const, text: d.reason }] : []),
                { type: 'text', text: d.text },
              ]),
              model_tag: d.model,
            };
        a.fold?.dispose();
        a.fold = undefined;
        this.draft.set(null);
        this.append(reply);
        a.committed = true;
        this.details.update((prev) => ({
          ...prev,
          [reply.id]: { tools: d.tools, elapsed, duration: Date.now() - a.started, usage: e.usage },
        }));
        const calls = reply.blocks.filter((b): b is Call => b.type === 'tool_use');
        if (calls.length && this.spec().tools && this.spec().backend === 'api') {
          void this.continue(a, reply.id, calls).catch((e) => this.failed(a, e));
          return;
        }
        this.active = undefined;
        this.branch = false;
        this.running.set(false);
        this.approval.set(null);
        this.snippet.set((textOf(reply) || textOf(a.user)).slice(0, 100));
        this.updated.set(Date.now());
        void this.w.persist(this).catch((e) => this.w.fail(e));
        break;
      }
    }
  }
  private setTool(id: string, patch: Partial<Tool>, messageId?: string) {
    const updated = (d: Detail) => ({
      ...d.tools,
      [id]: { ...(d.tools[id] ?? { name: id, status: 'Running' }), ...patch },
    });
    if (messageId)
      this.details.update((prev) => ({
        ...prev,
        [messageId]: { ...prev[messageId], tools: updated(prev[messageId]) },
      }));
    else this.draft.update((d) => (d ? { ...d, tools: updated(d) } : null));
  }
  private resolvePermission(a: Flight, id: string) {
    if (a.permissions.delete(id)) this.approval.set(a.permissions.values().next().value ?? null);
  }
  private acpApproval(a: Flight, p: Permission) {
    if (p.session_id !== this.session) return;
    a.permissions.set(p.request_id, {
      title: p.title,
      detail: p.detail,
      options: p.options.map((o) => ({ label: labels[o.kind], id: o.id })),
      answer: (id) => {
        if (this.active !== a || !a.permissions.has(p.request_id)) return;
        this.resolvePermission(a, p.request_id);
        void this.request({
          op: 'acp.decide',
          session_id: this.session,
          request_id: p.request_id,
          chosen_option_id: id,
        }).catch((e) => this.failed(a, e));
      },
    });
    if (!this.approval()) this.approval.set(a.permissions.get(p.request_id)!);
  }
  private allow(name: string, detail: string, patch?: string) {
    if (this.grants.has(name)) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      this.approval.set({
        title: name,
        detail,
        patch,
        options: Object.entries(labels).map(([id, label]) => ({ id, label })),
        answer: (id) => {
          this.approval.set(null);
          if (id === 'allow_session') this.grants.add(name);
          resolve(id === 'allow_once' || id === 'allow_session');
        },
      });
    });
  }
  private async continue(a: Flight, mid: string, calls: Call[]) {
    if (++a.round > 8) throw Error('Eight tool rounds reached');
    const results: Block[] = [];
    for (const call of calls) {
      if (this.active !== a) return;
      const update = (patch: Partial<Tool>) => this.setTool(call.call_id, patch, mid);
      update({ status: 'Running' });
      let content: string,
        is_error = false;
      try {
        content = await this.execute(a, call, update);
      } catch (e) {
        content = String(e);
        is_error = true;
      }
      if (this.active !== a) return;
      update({ status: is_error ? 'Failed' : 'Completed', preview: content.slice(0, 8192) });
      results.push({ type: 'tool_result', call_id: call.call_id, content, is_error });
    }
    this.append(message('tool', results));
    await this.stream(a);
  }
  private async execute(a: Flight, c: Call, update: (patch: Partial<Tool>) => void) {
    const workspace = this.spec().workspace_dir;
    const args = JSON.parse(c.input_json || '{}');
    const path = args.path ?? '.';
    if (typeof path !== 'string') throw Error('Invalid path');
    const run = (op: string, extra: object = {}) => this.request({ op, workspace, ...extra });
    // The Node can be awaiting its own high-risk approval even after UI consent.
    const job = async (payload: object) => {
      if (this.active !== a) throw Error('Stopped');
      a.job = uuid();
      try {
        return await this.request(payload, a.job);
      } finally {
        a.job = undefined;
      }
    };
    switch (c.name) {
      case 'list_dir': {
        const r = await run('local.workspace_tree', { path });
        if (r.op === 'local.fs_entries') return JSON.stringify(r.entries);
        break;
      }
      case 'read_file': {
        const r = await run('local.workspace_read', { path });
        if (r.op === 'local.fs_content') return r.content + (r.truncated ? '\n[truncated]' : '');
        break;
      }
      case 'write_file': {
        const content = args.content;
        if (typeof content !== 'string') throw Error('Missing content');
        const r = await run('local.fs_diff', { path, content });
        if (this.active !== a || r.op !== 'local.fs_diff_preview') throw Error('Preview failed');
        update({ path, diff: r.unified_diff, status: 'Review' });
        if (!(await this.allow(c.name, path, r.unified_diff)) || this.active !== a)
          throw Error('Write denied');
        const saved = await job({
          op: 'local.fs_write',
          workspace,
          path,
          content,
          revision: r.revision,
        });
        if (saved.op === 'ack') return 'Saved ' + path;
        break;
      }
      case 'run_command':
      case 'git_status': {
        const git = c.name === 'git_status';
        const command = args.command;
        if (!git) {
          if (typeof command !== 'string' || !command.trim()) throw Error('Missing command');
          if (this.node()?.security_mode !== 'full_trust' && !(await this.allow(c.name, command)))
            throw Error('Command denied');
        }
        const r = await job(
          git ? { op: 'local.workspace_git', workspace } : { op: 'local.exec', workspace, command },
        );
        if (r.op === 'local.exec_output') {
          const output =
            (r.timed_out ? 'Timed out' : 'Exit ' + r.exit_code) + '\n' + r.stdout + r.stderr;
          if (r.timed_out || r.exit_code !== 0) throw Error(output);
          return output;
        }
        break;
      }
      default:
        throw Error('Unknown tool: ' + c.name);
    }
    throw Error('Unexpected tool response');
  }
  stop() {
    const a = this.active;
    if (!a) return;
    const b = this.spec();
    if (a.fold)
      void this.w.link.send({ op: 'bot.turn_cancel', thread_id: this.thread().id }).catch(() => {});
    if (a.job || (b.backend === 'acp' && this.session)) {
      const { link, target } = this.w.route(b.node_id);
      void link
        .send(
          a.job
            ? { op: 'local.exec_cancel', request_id: a.job }
            : { op: 'acp.cancel', session_id: this.session },
          uuid(),
          target,
        )
        .catch(() => {});
    }
    if (b.backend === 'acp') this.resetSession();
    this.abort('Stopped');
  }
  private failed(a: Flight, e: unknown) {
    if (this.active === a) this.abort(String(e));
  }
  private abort(reason: string) {
    const a = this.active;
    if (!a) return;
    this.active = undefined;
    a.fold?.dispose();
    this.running.set(false);
    this.draft.set(null);
    if (this.spec().backend === 'api') this.approval()?.answer('deny');
    this.approval.set(null);
    if (a.committed) this.branch = true;
    this.thread.set(a.committed ? { ...a.previous, id: uuid() } : a.previous);
    this.details.set(this.historyDetails(this.thread()));
    if (!this.prompt()) this.prompt.set(a.text);
    this.attachments.update((files) => [...a.attachments, ...files]);
    if (!this.disposed) {
      if (a.committed) void this.w.persist(this).catch((e) => this.w.fail(e));
      this.w.notice.set(reason);
    }
  }
}
