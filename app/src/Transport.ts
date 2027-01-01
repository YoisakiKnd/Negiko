import { platform, signal, UrlScheme } from 'nsh';
import { connect, type WebSocketConnection } from 'websocket';
import { Protocol } from 'negiko-native';
import { uuid, type Frame, type Mode, type NodeInfo } from './types';

type Socket = Pick<WebSocketConnection, 'write' | 'read' | 'close'>;
export type Dial = (url: string) => Promise<Socket>;
type ControlCodec = { seal(text: string): string; open(text: string): string };
export type BinaryPacket = { kind: number; session_id: string; payload: Uint8Array };

export function hubOrigin(input: string) {
  const url = new URL(input.trim());
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  // NSH has exact and suffix grants, but no CIDR patterns. Validate the
  // canonical URL before any HTTP request, token restore or socket dial.
  const [a, b] = host.split('.').map(Number);
  const local =
    ['localhost', '[::1]', '::1'].includes(host) ||
    host.endsWith('.local') ||
    host.endsWith('.lan') ||
    host.endsWith('.ts.net') ||
    (/^\d+\.\d+\.\d+\.\d+$/.test(host) &&
      (a === 127 ||
        a === 10 ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 100 && b >= 64 && b <= 127)));
  // Native mobile hosts also lack an embedded node, but their launch links
  // are not a browser origin and cannot grant a cleartext exception.
  const page = platform.os === 'web' && !Protocol.isNativeHost() ? UrlScheme.url() : null;
  const sameOriginHttp = url.protocol === 'http:' && !!page && new URL(page).origin === url.origin;
  if (
    (url.protocol !== 'https:' && !(local && url.protocol === 'http:') && !sameOriginHttp) ||
    !/^[a-z0-9.:[\]_-]+$/i.test(host) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  )
    throw Error('Public Hub endpoints require HTTPS; use an origin without a path or credentials');
  return url.origin;
}
export class Hub {
  constructor(
    readonly origin: string,
    private token = '',
    private unauthorized?: () => Promise<void>,
  ) {}
  socket() {
    return this.origin.replace(/^http/, 'ws') + '/api/v1/ws?token=' + encodeURIComponent(this.token);
  }
  async api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    const headers: Record<string, string> = {};
    if (this.token) headers.Authorization = 'Bearer ' + this.token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(this.origin + '/api/v1/' + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
    });
    if (!res.ok) {
      if (res.status === 401) await this.unauthorized?.();
      const problem = (await res.json().catch(() => null)) as { error?: string } | null;
      throw Error(problem?.error || 'Hub HTTP ' + res.status);
    }
    return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
  }
}

// A link owns exactly one reader. Epochs make stale dials, reads and retries
// harmless on logout, root changes and switching accounts.
export class Transport {
  readonly status = signal<'Offline' | 'Connecting' | 'Online'>('Offline');
  readonly nodes = signal<NodeInfo[]>([]);
  private socket?: Socket;
  private codec?: ControlCodec;
  private writes = { tail: Promise.resolve(), pending: 0 };
  private epoch = 0;
  private retry?: number;
  private listeners = new Set<(frame: BinaryPacket) => void>();
  private deltas = new Map<string, Frame>();
  private flushTimer?: number;
  constructor(
    readonly mode: Mode,
    private receive: (frame: Frame) => void,
    private lost: () => void,
    private dial: Dial = connect,
  ) {}
  onBinary(fn: (packet: BinaryPacket) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  // Merge only like deltas on the same authenticated route. A tool, completion,
  // or error must see all preceding text, even between two display frames.
  private deliver(frame: Frame) {
    const p = frame.payload;
    if (p.op === 'bot.event' || p.op === 'acp.event') {
      const route = p.op === 'bot.event' ? [p.thread_id, frame.id] : [p.session_id];
      const key = JSON.stringify([frame.target_node_id, p.op, ...route]);
      const pending = this.deltas.get(key);
      const prev = pending?.payload;
      const e = p.event;
      // Signed thinking fragments delimit blocks in the native turn fold.
      if (e.kind === 'text_delta' ||
          (e.kind === 'thinking_delta' && !('signature_delta' in e && e.signature_delta != null))) {
        if ((prev?.op === 'bot.event' || prev?.op === 'acp.event') && prev.event.kind === e.kind) {
          prev.event.text += e.text;
          return;
        }
        if (pending) this.receive(pending);
        this.deltas.set(key, frame);
        // The socket must keep draining even when background windows suspend RAF.
        this.flushTimer ??= setTimeout(() => this.flushDeltas(), 16);
        return;
      }
      if (pending) {
        this.deltas.delete(key);
        this.receive(pending);
      }
    } else if (p.op === 'error' || p.op === 'acp.closed') {
      this.flushDeltas();
    }
    this.receive(frame);
  }
  private flushDeltas() {
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    for (const frame of this.deltas.values()) this.receive(frame);
    this.deltas.clear();
  }
  close() {
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    this.deltas.clear();
    this.codec = undefined;
    this.epoch++;
    clearTimeout(this.retry);
    this.status.set('Offline');
    this.nodes.set([]);
    const socket = this.socket;
    this.socket = undefined;
    if (socket) void socket.close().catch(() => {});
  }
  open(url: string, codec?: ControlCodec) {
    this.close();
    this.codec = codec;
    void this.pump(url, this.epoch, 500);
  }
  private async pump(url: string, epoch: number, delay: number) {
    if (this.epoch !== epoch) return;
    this.status.set('Connecting');
    let socket: Socket | undefined;
    try {
      socket = await this.dial(url);
      if (epoch !== this.epoch) return;
      this.socket = socket;
      this.writes = { tail: Promise.resolve(), pending: 0 };
      this.status.set('Online');
      await this.send({ op: 'node.list' });
      while (epoch === this.epoch) {
        const data = await socket.read();
        if (epoch !== this.epoch || data === null) return;
        delay = 500;
        if (typeof data === 'string') {
          const frame: Frame = JSON.parse(Protocol.decodeControl(this.codec ? this.codec.open(data) : data));
          if (frame.payload.op === 'node.presence') this.nodes.set(frame.payload.nodes);
          this.deliver(frame);
        } else if (this.listeners.size) {
          const header = JSON.parse(Protocol.decodeBinary(data));
          for (const fn of this.listeners)
            fn({ ...header, payload: data.subarray(header.payload_offset) });
        }
      }
    } catch {
      /* Do not log the token-bearing handshake URL. */
    } finally {
      if (socket) void socket.close().catch(() => {});
      if (epoch === this.epoch) {
        this.flushDeltas();
        this.socket = undefined;
        this.nodes.set([]);
        this.status.set('Offline');
        this.lost();
        this.retry = setTimeout(() => void this.pump(url, epoch, Math.min(15000, delay * 2)), delay);
      }
    }
  }
  // Presence triggers several RPCs at once. Keep a slot free for the reader
  // in NSH's bounded command queue, and never replay writes on a new socket.
  private async write(data: string | Uint8Array) {
    const socket = this.socket;
    const queue = this.writes;
    if (!socket) throw Error('Offline');
    if (queue.pending >= 64) throw Error('Too many queued writes');
    queue.pending++;
    const next = queue.tail.then(() => {
      if (this.socket !== socket) throw Error('Disconnected');
      return socket.write(data);
    });
    queue.tail = next.catch(() => {});
    try {
      await next;
    } finally {
      queue.pending--;
    }
  }
  async send(payload: object, id: string = uuid(), target: string | null = null) {
    if (!this.socket) throw Error(this.mode + ' is offline');
    const frame = Protocol.encodeControl(id, target, JSON.stringify(payload));
    await this.write(this.codec ? this.codec.seal(frame) : frame);
  }
  async stdin(session: string, bytes: Uint8Array) {
    await this.write(Protocol.encodeBinary(1, session, bytes));
  }
}
