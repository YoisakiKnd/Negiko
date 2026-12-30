import { signal } from 'nsh';
import { TerminalBuffer } from 'negiko-native';
import type { Workspace, Draft } from './workspace';
import type { BinaryPacket } from './Transport';
import {
  uuid,
  type Frame,
  type Mode,
  type Permission,
  type Diff,
  type AgentEvent,
  type GitState,
  type FileLocation,
  type FileEntry,
} from './types';

type Reply = Frame['payload'];
type Pending = {
  mode: Mode;
  node: string;
  timer: number;
  resolve: (reply: Reply) => void;
  reject: (err: Error) => void;
};
export type Point = [number, number];
export type Approval = Permission & { sending?: boolean; resolved?: string };
export type Status = 'Needs Input' | 'Running' | 'Idle';
export class Turn {
  readonly data;
  readonly locations = signal<Record<string, FileLocation[]>>({});
  readonly diffs = signal<Diff[]>([]);
  readonly done = signal(false);
  constructor(
    readonly prompt: string,
    readonly agent: string,
  ) {
    this.data = signal<Draft>({ model: agent, tools: {}, text: '', reason: '' });
  }
}
export class Pane {
  readonly mode: Mode;
  readonly closed = signal('');
  readonly running = signal(false);
  readonly turns = signal<Turn[]>([]);
  readonly permissions = signal<Approval[]>([]);
  readonly input = signal('');
  readonly recipe = signal('');
  readonly git = signal<GitState | null>(null);
  readonly gitError = signal('');
  readonly files = signal<FileEntry[]>([]);
  readonly directory = signal('');
  readonly preview = signal<{ path: string; text: string } | null>(null);
  readonly grid?: TerminalBuffer;
  readonly revision = signal(0);
  readonly selection = signal<[Point, Point] | null>(null);
  readonly meta = signal({ cursor: [0, 0], size: [24, 80], cell: [8, 18], title: '', visible: true });
  desired = [24, 80];
  constructor(
    readonly id: string,
    readonly node: string,
    readonly cwd: string,
    readonly name: string,
    readonly kind: 'acp' | 'pty',
  ) {
    this.mode = node === 'local' ? 'Local' : 'Cloud';
    if (kind === 'pty') this.grid = new TerminalBuffer(24, 80);
  }
  get pending() {
    return this.permissions().filter((p) => !p.resolved);
  }
  get status(): Status {
    return this.closed()
      ? 'Idle'
      : this.pending.length
        ? 'Needs Input'
        : this.running()
          ? 'Running'
          : 'Idle';
  }
  paint() {
    this.meta.set(JSON.parse(this.grid!.metadata()));
    this.revision.update((n) => n + 1);
  }
  finish(reason: string) {
    this.closed.set(reason);
    this.running.set(false);
    this.turns().at(-1)?.done.set(true);
    this.dismissPending('Session ended');
  }
  dismissPending(reason: string) {
    this.permissions.update((list) => list.map((p) => (p.resolved ? p : { ...p, resolved: reason })));
  }
}

export function joinPath(root: string, name: string) {
  return root.replace(/[\\/]+$/, '') + (root.includes('\\') ? '\\' : '/') + name;
}

// Session state outlives the mounted tiles. Route replies by request ID and
// authenticated node, asynchronous events by session, and PTY bytes by UUID.
export class Studio {
  readonly panes = signal<Pane[]>([]);
  readonly focused = signal<Pane | null>(null);
  readonly layout = signal<1 | 2 | 4>(1);
  readonly visible = signal<Pane[]>([]);
  readonly online = signal<string[]>([]);
  readonly launching = signal(false);
  readonly selectedNode = signal('');
  readonly latency = signal<Record<string, number>>({});
  private snapshotIds = new Map<string, Pane>();
  probe(node: string) {
    const started = Date.now();
    void this.request(node, { op: 'node.ping', timestamp_ms: started })
      .then((reply) => {
        if (reply.op === 'node.pong' && reply.timestamp_ms === started && this.online().includes(node))
          this.latency.update((values) => ({ ...values, [node]: Math.max(0, Date.now() - started) }));
      })
      .catch(() => {
        /* A failed probe must not interrupt user actions. */
      });
  }
  machine(node: string) {
    return this.w.nodes.find((n) => n.node_id === node)?.display_name ?? node;
  }
  private pending = new Map<string, Pending>();
  private runs = new Map<string, Pane>();
  private stops: (() => void)[] = [];
  constructor(readonly w: Workspace) {
    for (const link of [w.local, w.cloud])
      this.stops.push(link.onBinary((packet) => this.binary(link.mode, packet)));
  }
  fail = (e: unknown) => this.w.fail(e);
  focus(p: Pane) {
    const list = this.visible().slice();
    if (!list.includes(p)) {
      if (list.length < this.layout()) list.push(p);
      else {
        const index = list.findIndex((item) => item === this.focused());
        list[Math.max(0, index)] = p;
      }
      this.visible.set(list);
    }
    this.focused.set(p);
    this.selectedNode.set(p.node);
  }
  arrange(n: 1 | 2 | 4) {
    this.layout.set(n);
    const f = this.focused();
    const all = [...new Set([...this.visible(), ...this.panes()])];
    const next = all.slice(0, n);
    if (f && !next.includes(f)) next[0] = f;
    this.visible.set(next);
  }
  private add(p: Pane) {
    this.panes.update((list) => [...list, p]);
    this.focus(p);
    this.refreshGit(p);
    return p;
  }
  private discard(p: Pane) {
    this.panes.update((list) => list.filter((item) => item !== p));
    this.visible.update((list) => list.filter((item) => item !== p));
    if (this.focused() === p) this.focused.set(this.visible()[0] ?? this.panes()[0] ?? null);
    this.arrange(this.layout());
    this.clearSnapshot(p);
    p.grid?.dispose();
  }
  close() {
    for (const stop of this.stops) stop();
    this.reset('Cloud');
    this.reset('Local');
  }
  reset(mode: Mode) {
    this.lost(mode);
    for (const p of this.panes()) if (p.mode === mode) this.discard(p);
    for (const [id, p] of this.runs) if (p.mode === mode) this.runs.delete(id);
  }
  lost(mode: Mode) {
    for (const [id, r] of this.pending)
      if (r.mode === mode) {
        this.pending.delete(id);
        clearTimeout(r.timer);
        r.reject(Error('Disconnected'));
      }
    this.presence(mode, []);
  }
  private presence(mode: Mode, ids: string[]) {
    const old = this.online();
    this.online.set([...old.filter((id) => (id === 'local') !== (mode === 'Local')), ...ids]);
    for (const id of ids) if (!old.includes(id)) this.probe(id);
    for (const [id, pane] of this.snapshotIds)
      if (pane.mode === mode && !ids.includes(pane.node)) this.snapshotIds.delete(id);
    for (const p of this.panes())
      if (p.mode === mode && !p.closed() && ids.includes(p.node) && !old.includes(p.node)) {
        if (p.grid) this.snapshot(p);
        this.refreshGit(p);
      }
  }
  request(node: string, payload: object, id: string = uuid()): Promise<Reply> {
    const { link, target } = this.w.route(node);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(Error('Node request timed out'));
      }, 130000);
      this.pending.set(id, { node, mode: link.mode, timer, resolve, reject });
      void link.send(payload, id, target).catch((e) => {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e);
      });
    });
  }
  receive(mode: Mode, frame: Frame) {
    const p = frame.payload;
    if (p.op === 'node.presence') {
      this.presence(
        mode,
        p.nodes.filter((n) => n.online).map((n) => n.node_id),
      );
      return;
    }
    const reply = this.pending.get(frame.id);
    const node = mode === 'Local' ? 'local' : frame.target_node_id;
    if (p.op === 'error') {
      const entry = this.snapshotIds.get(frame.id);
      if (entry && entry.mode === mode && (!node || entry.node === node)) {
        this.snapshotIds.delete(frame.id);
        entry.finish('Snapshot failed: ' + p.message);
        return;
      }
    }
    if (
      reply &&
      reply.mode === mode &&
      (node === reply.node || (!node && p.op === 'error')) &&
      !['acp.event', 'acp.closed', 'pty.closed', 'local.recipe_finished'].includes(p.op)
    ) {
      clearTimeout(reply.timer);
      this.pending.delete(frame.id);
      if (p.op === 'error') reply.reject(Error(p.message));
      else reply.resolve(p);
      return;
    }
    if (p.op === 'local.recipe_finished') {
      const owner = this.runs.get(p.run_id);
      if (!owner || owner.node !== node) return;
      this.runs.delete(p.run_id);
      owner.recipe.set('Exit ' + (p.exit_code ?? 'unknown') + ' · ' + p.output);
      this.refreshGit(owner);
      return;
    }
    if (p.op !== 'acp.event' && p.op !== 'acp.closed' && p.op !== 'pty.closed') return;
    const pane = this.panes().find(
      (item) => item.mode === mode && item.node === node && item.id === p.session_id,
    );
    if (!pane) return;
    if (p.op === 'acp.event') this.agentEvent(pane, p.event);
    else
      pane.finish(p.op === 'acp.closed' ? p.reason || 'Closed' : 'Exit ' + (p.exit_code ?? 'unknown'));
  }
  async launch(kind: 'pty' | 'acp', node: string, cwd: string, name: string, brief?: string) {
    if (this.launching()) throw Error('A session is already starting');
    const target = this.w.nodes.find((n) => n.node_id === node);
    if (
      !target?.allowed_roots.some((root) => cwd === root || cwd.startsWith(joinPath(root, ''))) ||
      (kind === 'acp' && !target.agents.includes(name))
    )
      throw Error('Select an online machine and allowed workspace');
    this.launching.set(true);
    try {
      const reply = await this.request(
        node,
        kind === 'acp'
          ? { op: 'acp.spawn', cwd, agent: name }
          : { op: 'pty.open', cwd, program: name.trim() || null, args: [], rows: 24, cols: 80 },
      );
      if (reply.op !== (kind === 'acp' ? 'acp.spawned' : 'pty.opened'))
        throw Error('Unexpected launch response');
      const pane = this.add(new Pane(reply.session_id, node, cwd, name.trim() || 'Terminal', kind));
      if (kind === 'pty') this.snapshot(pane);
      else if (brief) await this.prompt(pane, brief);
    } finally {
      this.launching.set(false);
    }
  }
  async prompt(p: Pane, text: string) {
    if (!text.trim() || p.running() || p.closed()) return;
    const turn = new Turn(text, p.name);
    p.turns.update((list) => [...list, turn]);
    p.running.set(true);
    p.input.set('');
    try {
      await this.request(p.node, {
        op: 'acp.prompt',
        session_id: p.id,
        blocks: [{ type: 'text', text }],
      });
    } catch (e) {
      if (!turn.done()) {
        p.running.set(false);
        turn.done.set(true);
        p.input.set(text);
      }
      throw e;
    }
  }
  cancel(p: Pane) {
    void this.request(p.node, { op: 'acp.cancel', session_id: p.id }).catch(this.fail);
  }
  end(p: Pane) {
    if (p.closed()) {
      this.discard(p);
      return;
    }
    if (p.grid) void this.request(p.node, { op: 'pty.close', session_id: p.id }).catch(this.fail);
    else this.cancel(p);
  }
  decide(p: Pane, request: Approval, option: string) {
    if (request.sending || request.resolved) return;
    const update = (sending: boolean) =>
      p.permissions.update((list) =>
        list.map((r) => (r.request_id === request.request_id ? { ...r, sending } : r)),
      );
    update(true);
    void this.request(p.node, {
      op: 'acp.decide',
      session_id: p.id,
      request_id: request.request_id,
      chosen_option_id: option,
    }).catch((e) => {
      update(false);
      this.fail(e);
    });
  }
  private agentEvent(p: Pane, e: AgentEvent) {
    if (e.kind === 'permission_required') {
      if (e.session_id === p.id && !p.permissions().some((r) => r.request_id === e.request_id))
        p.permissions.update((list) => [...list, e]);
      return;
    }
    if (e.kind === 'permission_resolved') {
      p.permissions.update((list) =>
        list.map((r) =>
          r.request_id === e.request_id
            ? {
                ...r,
                sending: false,
                resolved:
                  (r.options.find((o) => o.id === e.chosen_option_id)?.label ?? e.chosen_option_id) +
                  ' · ' +
                  e.decided_by,
              }
            : r,
        ),
      );
      return;
    }
    let turn = p.turns().at(-1);
    if (!turn || turn.done()) {
      turn = new Turn('', p.name);
      p.turns.set([...p.turns(), turn]);
    }
    const d = turn.data();
    switch (e.kind) {
      case 'turn_started':
        p.running.set(true);
        break;
      case 'thinking_delta':
        turn.data.set({ ...d, reason: d.reason + e.text, since: d.since ?? Date.now() });
        break;
      case 'text_delta':
        turn.data.set({
          ...d,
          text: d.text + e.text,
          elapsed: d.elapsed ?? (d.since ? Date.now() - d.since : undefined),
        });
        break;
      case 'tool_call_started':
        turn.data.set({
          ...d,
          tools: { ...d.tools, [e.call_id]: { name: e.title || e.name, status: 'pending' } },
        });
        break;
      case 'tool_call_args_delta': {
        const item = d.tools[e.call_id];
        if (item)
          turn.data.set({
            ...d,
            tools: {
              ...d.tools,
              [e.call_id]: { ...item, preview: ((item.preview ?? '') + e.args_chunk).slice(0, 4096) },
            },
          });
        break;
      }
      case 'tool_call_status':
        turn.data.set({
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
        if (e.locations?.length) turn.locations.set({ ...turn.locations(), [e.call_id]: e.locations });
        break;
      case 'diff_generated':
        turn.diffs.update((list) => [...list, e]);
        break;
      case 'error':
      case 'turn_completed': {
        const end =
          e.kind === 'error' ? e.message : e.stop_reason === 'cancelled' ? 'Cancelled' : 'Completed';
        if (e.kind === 'error' || e.stop_reason === 'cancelled')
          turn.data.set({ ...d, text: d.text + '\n' + end });
        turn.done.set(true);
        p.running.set(false);
        p.dismissPending(end);
        this.refreshGit(p);
        break;
      }
    }
  }
  private binary(mode: Mode, b: BinaryPacket) {
    const p = this.panes().find((p) => p.mode === mode && p.id === b.session_id);
    if (!p?.grid) return;
    try {
      if (b.kind === 3) {
        this.clearSnapshot(p);
        p.grid.restore(b.payload);
        const { size } = JSON.parse(p.grid.metadata());
        if (size[0] !== p.desired[0] || size[1] !== p.desired[1])
          this.resize(p, p.desired[0], p.desired[1], true);
      } else if (b.kind === 2) p.grid.process(b.payload);
      else return;
      p.paint();
    } catch (e) {
      this.fail(e);
    }
  }
  private clearSnapshot(p: Pane) {
    for (const [id, pane] of this.snapshotIds) if (p === pane) this.snapshotIds.delete(id);
  }
  snapshot(p: Pane) {
    const { link, target } = this.w.route(p.node);
    const id = uuid();
    this.clearSnapshot(p);
    this.snapshotIds.set(id, p);
    void link.send({ op: 'pty.snapshot_request', session_id: p.id }, id, target).catch((e) => {
      this.snapshotIds.delete(id);
      this.fail(e);
    });
  }
  resize(p: Pane, rows: number, cols: number, force = false) {
    if (!p.grid || p.closed() || (!force && p.desired[0] === rows && p.desired[1] === cols)) return;
    p.desired = [rows, cols];
    p.grid.resize(rows, cols);
    p.paint();
    if (this.online().includes(p.node))
      void this.request(p.node, { op: 'pty.resize', session_id: p.id, rows, cols }).catch(this.fail);
  }
  type(p: Pane, text: string) {
    if (!p.closed() && text)
      void this.w.route(p.node).link.stdin(p.id, new TextEncoder().encode(text)).catch(this.fail);
  }
  refreshGit(p: Pane) {
    void this.request(p.node, { op: 'local.git_status', cwd: p.cwd })
      .then((r) => {
        if (r.op === 'local.git_state') {
          p.git.set(r);
          p.gitError.set('');
        }
      })
      .catch((e) => {
        p.git.set(null);
        p.gitError.set(String(e));
      });
  }
  browse(p: Pane, path: string) {
    p.directory.set(path);
    p.files.set([]);
    p.preview.set(null);
    void this.request(p.node, { op: 'local.fs_tree', path })
      .then((r) => {
        if (r.op === 'local.fs_entries' && p.directory() === path) p.files.set(r.entries);
      })
      .catch(this.fail);
  }
  read(p: Pane, path: string) {
    void this.request(p.node, { op: 'local.fs_read', path, max_bytes: 65536 })
      .then((r) => {
        if (r.op === 'local.fs_content')
          p.preview.set({ path, text: r.content + (r.truncated ? '\n… truncated' : '') });
      })
      .catch(this.fail);
  }
  openApp(p: Pane, app: string, location?: FileLocation) {
    const path = location?.path;
    const target = !path ? p.cwd : /^(?:[A-Za-z]:|[\\/])/.test(path) ? path : joinPath(p.cwd, path);
    void this.request(p.node, {
      op: 'local.open_app',
      app,
      target,
      line: location?.line ?? null,
      column: location?.column ?? null,
    }).catch(this.fail);
  }
  recipe(p: Pane, id: string) {
    void this.request(p.node, { op: 'local.run_recipe', recipe_id: id, cwd: p.cwd })
      .then((r) => {
        if (r.op !== 'local.recipe_started') return;
        this.runs.set(r.run_id, p);
        p.recipe.set('Running ' + id);
        if (r.pty_session_id) {
          const term = new Pane(r.pty_session_id, p.node, p.cwd, id, 'pty');
          term.running.set(true);
          this.add(term);
          this.snapshot(term);
        }
      })
      .catch(this.fail);
  }
}
