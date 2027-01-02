import { signal, Storage } from 'nsh';
import { t } from './i18n';
import { summarizeApprovalOneLine } from './chat/CleanApprovalCard';
import { inside, projectKey, type Project, type SavedStudio, type SessionInfo } from './sessions';
import type { FileChip } from './resident';
import { TerminalBuffer } from 'negiko-native';
import { terminalPaletteJson } from './theme';
import type { Workspace, Draft, TerminalCursorStyle } from './workspace';
import type { BinaryPacket } from './Transport';
import {
  uuid,
  type AgentDriver,
  type Block,
  type CliSessionState,
  type Frame,
  type Mode,
  type Permission,
  type PlanItem,
  type PromptDelivery,
  type PtySessionInfo,
  type Diff,
  type AgentEvent,
  type GitState,
  type FileLocation,
  type FileEntry,
  type SavedPermission,
  type SavedStudioTurn,
  type SshHostProfile,
  type StudioSessionRecord,
  type SubagentReport,
} from './types';

type Reply = Frame['payload'];
type Pending = {
  mode: Mode;
  node: string | null;
  timer: number;
  resolve: (reply: Reply) => void;
  reject: (err: Error) => void;
};
export type Point = [number, number];
export type Approval = Permission & { sending?: boolean; resolved?: string; chosenId?: string; decidedBy?: string };
export type Status = 'Needs Input' | 'Running' | 'Idle';

export type SplitAxis = 'horizontal' | 'vertical';
export type SplitNode =
  | { kind: 'leaf'; paneId: string }
  | {
      kind: 'split';
      id: string;
      axis: SplitAxis;
      ratio: number;
      first: SplitNode;
      second: SplitNode;
    };

export type StudioTab = {
  id: string;
  customTitle: string | null;
  pinned: boolean;
  tree: SplitNode;
  focusedPaneId: string;
  zoomedPaneId: string | null;
  lastActiveAt: number;
};

export type TemplateLeaf = {
  kind: 'leaf';
  paneKind: 'acp' | 'pty';
  node: string;
  sshHostId?: string | null;
  cwd: string;
  name: string;
  title?: string | null;
};

export type SavedTemplateSplit =
  | TemplateLeaf
  | {
      kind: 'split';
      axis: SplitAxis;
      ratio: number;
      first: SavedTemplateSplit;
      second: SavedTemplateSplit;
    };

export type WorkspaceTemplateTab = {
  customTitle: string | null;
  pinned: boolean;
  tree: SavedTemplateSplit;
};

export type WorkspaceTemplate = {
  id: string;
  name: string;
  mode: Mode;
  createdAt: number;
  tabs: WorkspaceTemplateTab[];
};

export function splitLeaves(node: SplitNode): string[] {
  if (node.kind === 'leaf') return [node.paneId];
  return [...splitLeaves(node.first), ...splitLeaves(node.second)];
}

export function treeContains(node: SplitNode, paneId: string): boolean {
  if (node.kind === 'leaf') return node.paneId === paneId;
  return treeContains(node.first, paneId) || treeContains(node.second, paneId);
}

export function splitLeaf(
  node: SplitNode,
  targetPaneId: string,
  newPaneId: string,
  axis: SplitAxis,
  ratio = 0.5,
): SplitNode {
  if (node.kind === 'leaf') {
    if (node.paneId !== targetPaneId) return node;
    return {
      kind: 'split',
      id: uuid(),
      axis,
      ratio: Math.min(0.85, Math.max(0.15, ratio)),
      first: node,
      second: { kind: 'leaf', paneId: newPaneId },
    };
  }
  const first = splitLeaf(node.first, targetPaneId, newPaneId, axis, ratio);
  if (first !== node.first) return { ...node, first };
  const second = splitLeaf(node.second, targetPaneId, newPaneId, axis, ratio);
  if (second !== node.second) return { ...node, second };
  return node;
}

export function replaceLeaf(node: SplitNode, oldPaneId: string, newPaneId: string): SplitNode {
  if (node.kind === 'leaf') {
    return node.paneId === oldPaneId ? { kind: 'leaf', paneId: newPaneId } : node;
  }
  const first = replaceLeaf(node.first, oldPaneId, newPaneId);
  const second = replaceLeaf(node.second, oldPaneId, newPaneId);
  if (first === node.first && second === node.second) return node;
  return { ...node, first, second };
}

export function pruneLeaf(node: SplitNode, targetPaneId: string): SplitNode | null {
  if (node.kind === 'leaf') {
    return node.paneId === targetPaneId ? null : node;
  }
  const first = pruneLeaf(node.first, targetPaneId);
  const second = pruneLeaf(node.second, targetPaneId);
  if (!first && !second) return null;
  if (!first) return second;
  if (!second) return first;
  if (first === node.first && second === node.second) return node;
  return { ...node, first, second };
}

export function updateRatioInTree(node: SplitNode, splitId: string, ratio: number): SplitNode {
  if (node.kind === 'leaf') return node;
  const clamped = Math.min(0.85, Math.max(0.15, ratio));
  if (node.id === splitId) return { ...node, ratio: clamped };
  const first = updateRatioInTree(node.first, splitId, clamped);
  const second = updateRatioInTree(node.second, splitId, clamped);
  if (first === node.first && second === node.second) return node;
  return { ...node, first, second };
}

export function buildLayoutTree(paneIds: string[], layout: 1 | 2 | 4): SplitNode {
  const unique = [...new Set(paneIds)].slice(0, layout);
  if (unique.length <= 1) return { kind: 'leaf', paneId: unique[0] };
  if (unique.length === 2) {
    return {
      kind: 'split',
      id: uuid(),
      axis: 'horizontal',
      ratio: 0.5,
      first: { kind: 'leaf', paneId: unique[0] },
      second: { kind: 'leaf', paneId: unique[1] },
    };
  }
  const top: SplitNode = {
    kind: 'split',
    id: uuid(),
    axis: 'horizontal',
    ratio: 0.5,
    first: { kind: 'leaf', paneId: unique[0] },
    second: { kind: 'leaf', paneId: unique[1] },
  };
  const bottom: SplitNode =
    unique.length === 3
      ? { kind: 'leaf', paneId: unique[2] }
      : {
          kind: 'split',
          id: uuid(),
          axis: 'horizontal',
          ratio: 0.5,
          first: { kind: 'leaf', paneId: unique[2] },
          second: { kind: 'leaf', paneId: unique[3] },
        };
  return {
    kind: 'split',
    id: uuid(),
    axis: 'vertical',
    ratio: 0.5,
    first: top,
    second: bottom,
  };
}

export function findAdjacentLeaf(
  root: SplitNode,
  currentPaneId: string,
  dir: 'left' | 'right' | 'up' | 'down',
): string | null {
  type Box = { paneId: string; x0: number; y0: number; x1: number; y1: number };
  const boxes: Box[] = [];
  function walk(node: SplitNode, x0: number, y0: number, x1: number, y1: number) {
    if (node.kind === 'leaf') {
      boxes.push({ paneId: node.paneId, x0, y0, x1, y1 });
      return;
    }
    const r = Math.min(0.85, Math.max(0.15, node.ratio));
    if (node.axis === 'horizontal') {
      const mx = x0 + (x1 - x0) * r;
      walk(node.first, x0, y0, mx, y1);
      walk(node.second, mx, y0, x1, y1);
    } else {
      const my = y0 + (y1 - y0) * r;
      walk(node.first, x0, y0, x1, my);
      walk(node.second, x0, my, x1, y1);
    }
  }
  walk(root, 0, 0, 1, 1);
  const cur = boxes.find((b) => b.paneId === currentPaneId);
  if (!cur) return null;
  const cx = (cur.x0 + cur.x1) / 2;
  const cy = (cur.y0 + cur.y1) / 2;
  const eps = 1e-4;
  const candidates = boxes.filter((b) => {
    if (b.paneId === currentPaneId) return false;
    if (dir === 'right') return b.x0 >= cur.x1 - eps && Math.min(b.y1, cur.y1) > Math.max(b.y0, cur.y0) + eps;
    if (dir === 'left') return b.x1 <= cur.x0 + eps && Math.min(b.y1, cur.y1) > Math.max(b.y0, cur.y0) + eps;
    if (dir === 'down') return b.y0 >= cur.y1 - eps && Math.min(b.x1, cur.x1) > Math.max(b.x0, cur.x0) + eps;
    return b.y1 <= cur.y0 + eps && Math.min(b.x1, cur.x1) > Math.max(b.x0, cur.x0) + eps;
  });
  if (!candidates.length) return null;
  candidates.sort((a, b) => {
    const primary = (box: Box) => {
      if (dir === 'right') return box.x0 - cur.x1;
      if (dir === 'left') return cur.x0 - box.x1;
      if (dir === 'down') return box.y0 - cur.y1;
      return cur.y0 - box.y1;
    };
    const secondary = (box: Box) =>
      dir === 'left' || dir === 'right'
        ? Math.abs((box.y0 + box.y1) / 2 - cy)
        : Math.abs((box.x0 + box.x1) / 2 - cx);
    return primary(a) - primary(b) || secondary(a) - secondary(b);
  });
  return candidates[0].paneId;
}

export class Turn {
  readonly data;
  readonly locations = signal<Record<string, FileLocation[]>>({});
  readonly diffs = signal<Diff[]>([]);
  readonly done = signal(false);
  readonly stopState = signal<string | null>(null);
  readonly errorText = signal<string | null>(null);
  readonly savedPermissions = signal<SavedPermission[]>([]);
  stopReason?: string | null;
  startedAt = Date.now();
  constructor(
    readonly prompt: string,
    readonly agent: string,
    readonly attachments: FileChip[] = [],
  ) {
    this.data = signal<Draft>({ model: agent, tools: {}, text: '', reason: '' });
  }
  static fromSaved(t: SavedStudioTurn, agent: string): Turn {
    const chips: FileChip[] = (t.attachments ?? []).map((a) => ({
      name: a.name,
      block: { type: 'text', text: '@file:' + a.name },
    }));
    const turn = new Turn(t.prompt, t.model || agent, chips);
    const tools: Draft['tools'] = {};
    const locs: Record<string, FileLocation[]> = {};
    for (const item of t.tools ?? []) {
      tools[item.call_id] = {
        kind: item.name,
        name: item.title || item.name,
        status: item.status,
        preview: item.output_preview ?? undefined,
      };
      if (item.locations?.length) locs[item.call_id] = item.locations;
    }
    let stopReason = t.stop_reason ?? null;
    let cleanText = t.text || '';
    if (/(\r?\n)?Cancelled$/.test(cleanText)) {
      cleanText = cleanText.replace(/(\r?\n)?Cancelled$/, '');
      stopReason = 'cancelled';
    }
    turn.data.set({
      model: t.model || agent,
      reason: t.thinking || '',
      text: cleanText,
      tools,
      usage: t.usage ?? undefined,
      duration: t.duration_ms ?? undefined,
    });
    turn.locations.set(locs);
    turn.diffs.set(
      (t.diffs ?? []).map((d) => ({
        kind: 'diff_generated',
        call_id: d.call_id,
        path: d.path,
        unified_diff: d.unified_diff,
      })),
    );
    turn.savedPermissions.set(t.permissions ?? []);
    turn.stopReason = stopReason;
    turn.stopState.set(stopReason);
    turn.done.set(true);
    return turn;
  }
  toSaved(state: CliSessionState | null, panePermissions: Approval[]): SavedStudioTurn {
    const d = this.data();
    const locs = this.locations();
    const tools = Object.entries(d.tools).map(([call_id, t]) => ({
      call_id,
      name: t.name,
      title: t.name,
      status: ['pending', 'running', 'completed', 'failed', 'rejected'].includes(t.status)
        ? t.status
        : 'completed',
      output_preview: t.preview?.slice(0, 4096) ?? null,
      locations: locs[call_id] ?? [],
    }));
    const diffs = this.diffs().map((diff) => ({
      call_id: diff.call_id,
      path: diff.path,
      unified_diff: diff.unified_diff,
    }));
    const permissions: SavedPermission[] = this.savedPermissions().length
      ? this.savedPermissions()
      : panePermissions
          .filter((q) => q.resolved)
          .map((q) => ({
            request_id: q.request_id,
            title: q.title,
            detail: q.detail || null,
            chosen_option_id: q.chosenId ?? q.resolved ?? '',
            decided_by: q.decidedBy ?? 'operator',
          }));
    return {
      prompt: this.prompt,
      attachments: this.attachments.map((f) => ({
        name: f.name,
        mime_type: f.block.type === 'image' ? f.block.mime_type : 'text/plain',
        size_bytes: null,
      })),
      thinking: d.reason,
      text: d.text,
      tools,
      diffs,
      permissions,
      usage: d.usage ?? null,
      stop_reason: this.stopReason ?? (this.done() ? 'end_turn' : null),
      model: state?.current_model ?? d.model ?? null,
      cost_usd: state?.cost_usd ?? null,
      context_tokens: state?.context_tokens ?? null,
      context_window: state?.context_window ?? null,
      duration_ms: d.duration ?? null,
    };
  }
}

export class Pane {
  readonly mode: Mode;
  /** Live backend session UUID (equals `id` initially; updated in place when resumed). */
  sessionId: string;
  readonly historical;
  readonly closed;
  readonly running = signal(false);
  readonly turns = signal<Turn[]>([]);
  readonly permissions = signal<Approval[]>([]);
  readonly input = signal('');
  readonly attachments = signal<FileChip[]>([]);
  readonly createdAt: number;
  readonly updatedAt;
  readonly title;
  renamed: boolean;
  readonly parentId?: string;
  readonly recipeId?: string;
  readonly sshHostId?: string | null;
  ptyKind?: 'shell' | 'agent_native' | 'agent_exec';
  ownerAgentSessionId?: string | null;
  shellIntegration?: 'none' | 'osc133';
  ptyPinned?: boolean;
  standalonePty = false;
  readonly closing = signal(false);
  readonly unreadOutput = signal(false);
  readonly driver;
  readonly externalSessionId;
  readonly worktreePath;
  readonly sessionState = signal<CliSessionState | null>(null);
  readonly plan = signal<PlanItem[]>([]);
  readonly subagentReports = signal<SubagentReport[]>([]);
  readonly loadingTranscript = signal(false);
  transcriptLoaded = false;
  changed?: () => void;
  readonly recipe = signal('');
  readonly git = signal<GitState | null>(null);
  readonly gitError = signal('');
  readonly files = signal<FileEntry[]>([]);
  readonly directory = signal('');
  readonly preview = signal<{ path: string; text: string } | null>(null);
  readonly grid?: TerminalBuffer;
  private gridDisposed = false;
  private lastPaletteJson = '';
  private lastCursorStyle: TerminalCursorStyle | null = null;
  private lastScrollbackLimit: number | null = null;
  readonly revision = signal(0);
  readonly selection = signal<[Point, Point] | null>(null);
  // Tabs, sidebar and block history need only these stable fields. Cursor,
  // scrollback and search changes belong to the mounted terminal alone.
  readonly meta = signal({
    shell_cwd: null as string | null,
    last_exit_code: null as number | null,
    zoom: 1,
  });
  readonly screen = signal({
    cursor: [0, 0],
    cursor_shape: 'block' as 'block' | 'underline' | 'bar',
    size: [24, 80],
    cell: [8, 18],
    title: '',
    visible: true,
    scrollback: 0,
    history: 0,
    zoom: 1,
    bracketed_paste: false,
    focus_events: false,
    keyboard_flags: 0,
    shell_cwd: null as string | null,
    last_exit_code: null as number | null,
    last_command_id: null as number | null,
    search: {
      active: false,
      query: '',
      total: 0,
      current_index: null as number | null,
      line: null as number | null,
      col: null as number | null,
    },
  });
  desired = [24, 80];
  constructor(
    readonly id: string,
    readonly node: string,
    readonly cwd: string,
    readonly name: string,
    readonly kind: 'acp' | 'pty',
    info: Partial<SessionInfo> = {},
    historical = false,
  ) {
    this.sessionId = id;
    this.mode = node === 'local' ? 'Local' : 'Cloud';
    this.createdAt = info.createdAt ?? Date.now();
    this.updatedAt = signal(info.updatedAt ?? this.createdAt);
    this.title = signal(info.title || name);
    this.renamed = !!info.renamed;
    this.parentId = info.parentId;
    this.recipeId = info.recipeId;
    this.sshHostId = info.sshHostId ?? null;
    this.driver = signal<AgentDriver | null>(info.driver ?? null);
    this.externalSessionId = signal<string | null>(info.externalSessionId ?? null);
    this.worktreePath = signal<string | null>(info.worktreePath ?? null);
    this.historical = signal(historical);
    this.closed = signal(historical ? info.closedReason || 'History' : '');
    this.transcriptLoaded = !historical;
    if (!historical && kind === 'pty') {
      this.grid = new TerminalBuffer(24, 80);
      const pal = terminalPaletteJson();
      this.grid.setPalette(pal);
      this.lastPaletteJson = pal;
      if (this.node === 'local' && !this.sshHostId) {
        this.grid.setAllowLocalFiles(true);
      }
    }
  }
  disposeGrid() {
    if (this.gridDisposed) return;
    this.gridDisposed = true;
    this.grid?.dispose();
  }
  syncTerminalConfig(
    paletteJson: string,
    cursorStyle: TerminalCursorStyle,
    scrollbackLines: number,
  ): boolean {
    if (!this.grid || this.gridDisposed) return false;
    try {
      let changed = false;
      if (this.lastPaletteJson !== paletteJson) {
        this.grid.setPalette(paletteJson);
        this.lastPaletteJson = paletteJson;
        changed = true;
      }
      if (this.lastCursorStyle !== cursorStyle) {
        this.grid.setDefaultCursorShape(cursorStyle);
        this.lastCursorStyle = cursorStyle;
        changed = true;
      }
      if (this.lastScrollbackLimit !== scrollbackLines) {
        this.grid.setScrollbackLimit(scrollbackLines);
        this.lastScrollbackLimit = scrollbackLines;
        changed = true;
      }
      return changed;
    } catch {
      this.gridDisposed = true;
      return false;
    }
  }
  record(): SessionInfo {
    return {
      id: this.id,
      node: this.node,
      sshHostId: this.sshHostId ?? null,
      cwd: this.cwd,
      worktreePath: this.worktreePath(),
      name: this.name,
      kind: this.kind,
      driver: this.driver(),
      externalSessionId: this.externalSessionId(),
      parentId: this.parentId,
      recipeId: this.recipeId,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt(),
      title: this.title(),
      renamed: this.renamed,
      closedReason: this.closed() || null,
    };
  }
  toStudioRecord(): StudioSessionRecord {
    const state = this.sessionState();
    const perms = this.permissions();
    return {
      id: this.id,
      node_id: this.node,
      ssh_host_id: this.sshHostId ?? null,
      cwd: this.cwd,
      worktree_path: this.worktreePath(),
      agent_or_program: this.name,
      kind: this.kind,
      driver: this.driver(),
      external_session_id: this.externalSessionId(),
      parent_id: this.parentId ?? null,
      recipe_id: this.recipeId ?? null,
      title: this.title(),
      renamed: this.renamed,
      created_at_ms: this.createdAt,
      updated_at_ms: this.updatedAt(),
      closed_reason: this.closed() || null,
      turns: this.kind === 'acp' ? this.turns().map((t) => t.toSaved(state, perms)) : [],
    };
  }
  hydrateFromRecord(rec: StudioSessionRecord) {
    if (rec.driver) this.driver.set(rec.driver);
    if (rec.external_session_id) this.externalSessionId.set(rec.external_session_id);
    if (rec.worktree_path) this.worktreePath.set(rec.worktree_path);
    if (rec.turns?.length && !this.turns().length) {
      this.turns.set(rec.turns.map((t) => Turn.fromSaved(t, this.name)));
    }
    this.transcriptLoaded = true;
  }
  touch() {
    this.updatedAt.set(Date.now());
    this.changed?.();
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
  // Keep recent activity useful to the sidebar without regrouping the entire
  // history or scheduling persistence on every frame of a long-running job.
  touchOutput() {
    if (Date.now() - this.updatedAt() >= 30000) this.touch();
  }
  private metaTitle = '';
  private outputFrame?: number;
  private onOutput?: (pane: Pane, completed: boolean) => void;
  scheduleOutput(onOutput: (pane: Pane, completed: boolean) => void, fail: (error: unknown) => void) {
    if (this.outputFrame !== undefined) return;
    this.onOutput = onOutput;
    this.outputFrame = requestAnimationFrame(() => {
      this.outputFrame = undefined;
      try {
        this.paint();
      } catch (error) {
        this.onOutput = undefined;
        fail(error);
      }
    });
  }
  cancelOutput() {
    if (this.outputFrame !== undefined) cancelAnimationFrame(this.outputFrame);
    this.outputFrame = undefined;
    this.onOutput = undefined;
  }
  paint() {
    if (!this.grid || this.gridDisposed) return;
    // Synchronous user actions (scroll/search/resize) also publish any pending
    // output. Consume that frame here so it cannot paint a second time.
    const onOutput = this.onOutput;
    this.cancelOutput();
    const prev = this.screen();
    let meta: any;
    try {
      meta = JSON.parse(this.grid.metadata());
    } catch {
      this.gridDisposed = true;
      return;
    }
    this.screen.set({ ...meta, scrollback: meta.scrollback_offset, history: meta.scrollback_max });
    const { shell_cwd, last_exit_code, zoom } = meta;
    if (shell_cwd !== prev.shell_cwd || last_exit_code !== prev.last_exit_code || zoom !== prev.zoom) {
      this.meta.set({ shell_cwd, last_exit_code, zoom });
      if (shell_cwd !== prev.shell_cwd && this.standalonePty) {
        this.changed?.();
      }
    }
    if (!this.renamed && meta.title && meta.title !== this.metaTitle) {
      this.metaTitle = meta.title;
      this.title.set(String(meta.title).slice(0, 96));
      this.changed?.();
    }
    this.revision.update((n) => n + 1);
    if (onOutput) {
      const completed = meta.last_command_id != null
        ? meta.last_command_id !== prev.last_command_id
        : last_exit_code != null && last_exit_code !== prev.last_exit_code;
      onOutput(this, completed);
    }
  }
  finish(reason: string) {
    if (this.outputFrame !== undefined) this.paint();
    this.closed.set(reason);
    this.closing.set(false);
    this.touch();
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
  readonly filter = signal<Project | null>(null);
  readonly pins = signal<Project[]>([]);
  private scopes = new Map<Mode, string>();
  private saves = Promise.resolve();
  private timers = new Map<Mode, number>();
  private recordTimers = new Map<string, number>();
  private subagentWaiters = new Map<string, (report: SubagentReport) => void>();
  private tab = 0;
  get projects() {
    const list = new Map<string, Project>();
    const add = (p: Project) => list.set(projectKey(p), p);
    this.pins().forEach(add);
    for (const n of this.w.nodes) for (const path of n.allowed_roots) add({ node: n.node_id, path });
    for (const p of this.panes())
      add({ node: p.node, path: p.cwd, sshHostId: p.sshHostId ?? null });
    return [...list.values()];
  }
  select(project: Project | null) {
    this.filter.set(project);
    if (project) this.selectedNode.set(project.node);
  }
  unpin(project: Project) {
    this.pins.update((list) => list.filter((x) => projectKey(x) !== projectKey(project)));
    this.select(null);
    this.save(project.node === 'local' ? 'Local' : 'Cloud');
  }
  pin(project: Project) {
    this.pins.update((items) => [
      project,
      ...items.filter((x) => projectKey(x) !== projectKey(project)),
    ]);
    this.select(project);
    this.save(project.node === 'local' ? 'Local' : 'Cloud');
  }
  async restore(mode: Mode) {
    const key =
      mode === 'Local'
        ? 'negiko.studio.local'
        : 'negiko.studio.cloud.' + encodeURIComponent(this.w.origin()) + '.' + this.w.account()!.id;
    if (this.scopes.get(mode) === key) return;
    if (this.scopes.has(mode)) this.reset(mode);
    this.scopes.set(mode, key);
    await this.saves;
    const raw = await Storage.getItem(key);
    if (this.scopes.get(mode) !== key) return;
    const belongs = (node: string) =>
      typeof node === 'string' && !!node && (node === 'local') === (mode === 'Local');
    if (raw) {
      try {
        const data: SavedStudio = JSON.parse(raw);
        const restored: Pane[] = [];
        const seen = new Set(this.panes().map((p) => p.id));
        for (const r of data.sessions) {
          if (
            !belongs(r.node) ||
            seen.has(r.id) ||
            !r.id ||
            typeof r.cwd !== 'string' ||
            typeof r.name !== 'string' ||
            !Number.isFinite(r.updatedAt) ||
            !['pty', 'acp'].includes(r.kind)
          )
            continue;
          seen.add(r.id);
          if (r.kind === 'pty' && typeof r.title === 'string' && /^Tab [0-9]{1,6}$/.test(r.title))
            this.tab = Math.max(this.tab, Number(r.title.slice(4)));
          restored.push(new Pane(r.id, r.node, r.cwd, r.name, r.kind, r, true));
        }
        const pins = data.pins.filter((p) => belongs(p.node) && typeof p.path === 'string');
        this.pins.update((list) => [...list, ...pins]);
        this.panes.update((list) => [...list, ...restored]);
      } catch {
        this.fail('Unreadable Studio history');
      }
    }
    if (mode === 'Cloud') void this.syncBackendSessions('Cloud');
    else if (this.online().includes('local')) void this.syncBackendSessions('Local');
    await this.restoreTemplates(mode);
  }
  private templateKey(mode: Mode): string | null {
    if (mode === 'Local') return 'negiko.studio.templates.local';
    const acc = this.w.account();
    if (!acc) return null;
    return 'negiko.studio.templates.cloud.' + encodeURIComponent(this.w.origin()) + '.' + acc.id;
  }
  private async restoreTemplates(mode: Mode) {
    const key = this.templateKey(mode);
    if (!key) return;
    try {
      const raw = await Storage.getItem(key);
      if (!raw) return;
      const parsed: WorkspaceTemplate[] = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      const valid = parsed.filter((item) => item && item.id && item.name && Array.isArray(item.tabs));
      this.templates.update((prev) => [
        ...prev.filter((item) => item.mode !== mode),
        ...valid.map((item) => ({ ...item, mode })),
      ]);
    } catch {
      /* Ignore unreadable template records */
    }
  }
  private async saveTemplates(mode: Mode) {
    const key = this.templateKey(mode);
    if (!key) return;
    const list = this.templates().filter((item) => item.mode === mode);
    await Storage.setItem(key, JSON.stringify(list));
  }
  private async syncBackendSessions(mode: Mode) {
    if (!this.scopes.has(mode)) return;
    try {
      let records: StudioSessionRecord[] = [];
      if (mode === 'Local') {
        if (!this.online().includes('local')) return;
        const r = await this.request('local', { op: 'local.studio_sessions_list' });
        if (r.op === 'local.studio_sessions') records = r.sessions;
      } else {
        records = await this.w.hub.api<StudioSessionRecord[]>('studio/sessions');
      }
      if (!this.scopes.has(mode) || !Array.isArray(records)) return;
      const existing = new Map(this.panes().map((p) => [p.id, p]));
      const added: Pane[] = [];
      for (const rec of records) {
        if (!rec.id || (rec.node_id === 'local') !== (mode === 'Local')) continue;
        const cur = existing.get(rec.id);
        if (cur) {
          if (rec.driver && !cur.driver()) cur.driver.set(rec.driver);
          if (rec.external_session_id && !cur.externalSessionId())
            cur.externalSessionId.set(rec.external_session_id);
          if (rec.worktree_path && !cur.worktreePath()) cur.worktreePath.set(rec.worktree_path);
          if (rec.turns?.length) cur.hydrateFromRecord(rec);
          continue;
        }
        const pane = new Pane(
          rec.id,
          rec.node_id,
          rec.cwd,
          rec.agent_or_program,
          rec.kind,
          {
            sshHostId: rec.ssh_host_id ?? null,
            title: rec.title,
            renamed: rec.renamed,
            createdAt: rec.created_at_ms,
            updatedAt: rec.updated_at_ms,
            parentId: rec.parent_id ?? undefined,
            recipeId: rec.recipe_id ?? undefined,
            driver: rec.driver ?? null,
            externalSessionId: rec.external_session_id ?? null,
            worktreePath: rec.worktree_path ?? null,
            closedReason: rec.closed_reason ?? 'History',
          },
          true,
        );
        if (rec.turns?.length) pane.hydrateFromRecord(rec);
        added.push(pane);
        if (mode === 'Cloud' && rec.cwd && !rec.ssh_host_id) {
          this.pin({ node: rec.node_id, path: rec.cwd });
        }
      }
      if (added.length) this.panes.update((list) => [...list, ...added]);
    } catch {
      /* Studio transcript backend is optional in older servers or mock fixtures. */
    }
  }
  async syncLocalSessionsToHub() {
    const pairedId = this.w.info()?.paired_id;
    if (!this.w.hasLocalHost() || !this.w.account() || !pairedId || !this.online().includes('local')) {
      return;
    }
    try {
      const r = await this.request('local', { op: 'local.studio_sessions_list' });
      if (r.op !== 'local.studio_sessions' || !Array.isArray(r.sessions)) return;
      for (const rec of r.sessions) {
        if (!rec.id) continue;
        let full = rec;
        if (!full.turns?.length && full.kind === 'acp') {
          try {
            const detail = await this.request('local', { op: 'local.studio_session_get', id: rec.id });
            if (detail.op === 'local.studio_session' && detail.session) full = detail.session;
          } catch {
            /* Fall back to metadata-only record */
          }
        }
        const mapped: StudioSessionRecord = {
          ...full,
          node_id: full.node_id === 'local' ? pairedId : full.node_id,
        };
        await this.w.hub.api('studio/sessions', 'POST', mapped).catch(() => {});
      }
    } catch {
      /* Optional in mock fixtures or older nodes */
    }
  }
  async loadTranscript(p: Pane) {
    if (p.transcriptLoaded || p.loadingTranscript() || p.kind !== 'acp') return;
    p.loadingTranscript.set(true);
    try {
      let rec: StudioSessionRecord | null = null;
      if (p.mode === 'Local') {
        if (!this.online().includes('local')) return;
        const r = await this.request('local', { op: 'local.studio_session_get', id: p.id });
        if (r.op === 'local.studio_session') rec = r.session;
      } else {
        rec = await this.w.hub.api<StudioSessionRecord>(
          'studio/sessions/' + encodeURIComponent(p.id),
        );
      }
      if (rec) p.hydrateFromRecord(rec);
      else p.transcriptLoaded = true;
    } catch {
      p.transcriptLoaded = true;
    } finally {
      p.loadingTranscript.set(false);
    }
  }
  private persistRecord(p: Pane) {
    if (!this.scopes.has(p.mode)) return;
    clearTimeout(this.recordTimers.get(p.id));
    this.recordTimers.delete(p.id);
    const session = p.toStudioRecord();
    if (p.mode === 'Local') {
      if (!this.online().includes('local')) return;
      void this.request('local', { op: 'local.studio_session_upsert', session }).catch(() => {});
      const pairedId = this.w.info()?.paired_id;
      if (this.w.account() && pairedId) {
        const mapped: StudioSessionRecord = {
          ...session,
          node_id: session.node_id === 'local' ? pairedId : session.node_id,
        };
        void this.w.hub.api('studio/sessions', 'POST', mapped).catch(() => {});
      }
    } else if (this.w.account()) {
      void this.w.hub.api('studio/sessions', 'POST', session).catch(() => {});
    }
  }
  private scheduleRecord(p: Pane) {
    if (!this.recordTimers.has(p.id)) {
      this.recordTimers.set(
        p.id,
        setTimeout(() => this.persistRecord(p), 600),
      );
    }
  }
  private deleteRecord(p: Pane) {
    clearTimeout(this.recordTimers.get(p.id));
    this.recordTimers.delete(p.id);
    if (p.mode === 'Local') {
      if (this.online().includes('local'))
        void this.request('local', { op: 'local.studio_session_delete', id: p.id }).catch(() => {});
      const pairedId = this.w.info()?.paired_id;
      if (this.w.account() && pairedId) {
        void this.w.hub
          .api('studio/sessions/' + encodeURIComponent(p.id), 'DELETE')
          .catch(() => {});
      }
    } else if (this.w.account()) {
      void this.w.hub
        .api('studio/sessions/' + encodeURIComponent(p.id), 'DELETE')
        .catch(() => {});
    }
  }
  // Storage keeps only lightweight metadata & pins (never attachment payloads).
  private save(mode: Mode) {
    const key = this.scopes.get(mode);
    if (!key) return;
    clearTimeout(this.timers.get(mode));
    this.timers.delete(mode);
    const data: SavedStudio = {
      pins: this.pins().filter((p) => (p.node === 'local') === (mode === 'Local')),
      sessions: this.panes()
        .filter((p) => p.mode === mode)
        .map((p) => p.record())
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 300),
    };
    this.saves = this.saves.then(() => Storage.setItem(key, JSON.stringify(data))).catch(this.fail);
  }
  private schedule(mode: Mode) {
    if (!this.timers.has(mode))
      this.timers.set(
        mode,
        setTimeout(() => this.save(mode), 500),
      );
  }
  readonly panes = signal<Pane[]>([]);
  readonly focused = signal<Pane | null>(null);
  readonly layout = signal<1 | 2 | 4>(1);
  readonly visible = signal<Pane[]>([]);
  readonly tabs = signal<StudioTab[]>([]);
  readonly activeTabId = signal<string | null>(null);
  readonly templates = signal<WorkspaceTemplate[]>([]);
  readonly online = signal<string[]>([]);
  readonly launching = signal(false);
  readonly selectedNode = signal('');
  readonly latency = signal<Record<string, number>>({});
  readonly sshHosts = signal<
    Record<string, { configured: SshHostProfile[]; discovered: SshHostProfile[] }>
  >({});
  readonly closeGuard = signal<{
    pane: Pane;
    program: string;
    closeTabId?: string;
    closeTerminalTabId?: string;
  } | null>(null);
  private snapshotIds = new Map<string, Pane>();
  private tabActivationSeq = 0;
  private nextActiveStamp() {
    this.tabActivationSeq = Math.max(Date.now(), this.tabActivationSeq + 1);
    return this.tabActivationSeq;
  }
  paneById(id: string): Pane | undefined {
    return this.panes().find((p) => p.id === id);
  }
  activeTab(): StudioTab | null {
    const id = this.activeTabId();
    const list = this.tabs();
    if (id) {
      const found = list.find((item) => item.id === id);
      if (found) return found;
    }
    return list[0] ?? null;
  }
  tabPanes(tab: StudioTab): Pane[] {
    return splitLeaves(tab.tree)
      .map((id) => this.paneById(id))
      .filter((p): p is Pane => !!p);
  }
  private syncVisible() {
    const tab = this.activeTab();
    if (!tab) {
      this.visible.set([]);
      return;
    }
    const ids = tab.zoomedPaneId ? [tab.zoomedPaneId] : splitLeaves(tab.tree);
    const list = ids.map((id) => this.paneById(id)).filter((p): p is Pane => !!p);
    this.visible.set(list);
    const cur = this.focused();
    if (!cur || !list.includes(cur)) {
      const target = this.paneById(tab.focusedPaneId) ?? list[0] ?? null;
      if (target) {
        this.focused.set(target);
        this.selectedNode.set(target.node);
      }
    }
  }
  activateTab(tabId: string) {
    const tab = this.tabs().find((item) => item.id === tabId);
    if (!tab) return;
    const stamp = this.nextActiveStamp();
    this.tabs.update((list) =>
      list.map((item) => (item.id === tabId ? { ...item, lastActiveAt: stamp } : item)),
    );
    this.activeTabId.set(tabId);
    const target =
      this.paneById(tab.zoomedPaneId ?? tab.focusedPaneId) ??
      this.tabPanes(tab)[0] ??
      null;
    if (target) {
      target.unreadOutput.set(false);
      this.focused.set(target);
      this.selectedNode.set(target.node);
      if (target.historical() && target.kind === 'acp' && !target.transcriptLoaded)
        void this.loadTranscript(target);
    }
    this.syncVisible();
  }
  toggleRecentTab() {
    const cur = this.activeTabId();
    const others = this.tabs().filter((item) => item.id !== cur);
    if (!others.length) return;
    others.sort((a, b) => b.lastActiveAt - a.lastActiveAt);
    this.activateTab(others[0].id);
  }
  switchTabByIndex(index: number) {
    const target = this.tabs()[index];
    if (target) this.activateTab(target.id);
  }
  stepTab(delta: -1 | 1) {
    const list = this.tabs();
    if (list.length <= 1) return;
    const idx = Math.max(0, list.findIndex((item) => item.id === this.activeTabId()));
    this.activateTab(list[(idx + delta + list.length) % list.length].id);
  }
  renameTab(tabId: string, title: string) {
    const clean = title.trim().slice(0, 64);
    this.tabs.update((list) =>
      list.map((item) => (item.id === tabId ? { ...item, customTitle: clean || null } : item)),
    );
  }
  togglePinTab(tabId: string) {
    this.tabs.update((list) =>
      list.map((item) => (item.id === tabId ? { ...item, pinned: !item.pinned } : item)),
    );
  }
  updateSplitRatio(splitId: string, ratio: number) {
    const active = this.activeTab();
    if (!active) return;
    this.tabs.update((list) =>
      list.map((item) =>
        item.id === active.id
          ? { ...item, tree: updateRatioInTree(item.tree, splitId, ratio) }
          : item,
      ),
    );
  }
  toggleZoomPane(pane: Pane | null = this.focused()) {
    const active = this.activeTab();
    if (!active || !pane || active.tree.kind !== 'split' || !treeContains(active.tree, pane.id))
      return;
    const nextZoom = active.zoomedPaneId === pane.id ? null : pane.id;
    this.tabs.update((list) =>
      list.map((item) =>
        item.id === active.id
          ? { ...item, zoomedPaneId: nextZoom, focusedPaneId: pane.id }
          : item,
      ),
    );
    this.focused.set(pane);
    this.syncVisible();
  }
  focusAdjacentSplit(dir: 'left' | 'right' | 'up' | 'down') {
    const active = this.activeTab();
    const cur = this.focused();
    if (!active || !cur || active.tree.kind !== 'split' || active.zoomedPaneId) return;
    const targetId = findAdjacentLeaf(active.tree, cur.id, dir);
    if (!targetId) return;
    const target = this.paneById(targetId);
    if (target) this.focus(target);
  }
  inheritedCwd(source: Pane): string {
    const shellCwd = source.meta().shell_cwd?.trim();
    if (!shellCwd) return source.cwd;
    if (source.sshHostId) return shellCwd;
    const node = this.w.nodes.find((n) => n.node_id === source.node);
    if (node?.allowed_roots.some((root) => inside(root, shellCwd))) return shellCwd;
    return source.cwd;
  }
  splitWithTerminal(axis: SplitAxis, source: Pane | null = this.focused()) {
    if (!source) return;
    const cwd = this.inheritedCwd(source);
    void this.launch(
      'pty',
      source.node,
      cwd,
      '',
      undefined,
      source.parentId,
      undefined,
      source.sshHostId ?? null,
      { paneId: source.id, axis },
    ).catch(this.fail);
  }
  private warnPinnedTab() {
    this.w.pushToast({
      title: t('studio.pinnedTabProtected'),
      tone: 'warning',
    });
  }
  closeFocusedPane() {
    const f = this.focused();
    if (!f) return;
    const active = this.activeTab();
    if (active?.pinned && treeContains(active.tree, f.id) && splitLeaves(active.tree).length <= 1) {
      this.warnPinnedTab();
      return;
    }
    this.end(f);
  }
  closeTab(tabId: string, force = false) {
    const tab = this.tabs().find((item) => item.id === tabId);
    if (!tab) return;
    if (tab.pinned && !force) {
      this.warnPinnedTab();
      return;
    }
    const tabPaneList = this.tabPanes(tab);
    const removeTab = () => {
      for (const pane of tabPaneList) {
        if (!pane.closed()) {
          this.end(pane, true);
        }
      }
      this.tabs.update((list) => list.filter((item) => item.id !== tabId));
      if (this.activeTabId() === tabId) {
        const remaining = [...this.tabs()].sort((a, b) => b.lastActiveAt - a.lastActiveAt);
        const next = remaining[0] ?? null;
        this.activeTabId.set(next?.id ?? null);
        if (next) {
          const target = this.paneById(next.focusedPaneId) ?? this.tabPanes(next)[0] ?? null;
          this.focused.set(target);
          if (target) this.selectedNode.set(target.node);
        } else {
          this.focused.set(null);
        }
      }
      this.syncVisible();
    };
    if (!force) {
      const livePtys = tabPaneList.filter(
        (p) => p.kind === 'pty' && !p.closed() && this.online().includes(p.node),
      );
      if (livePtys.length > 0) {
        void (async () => {
          for (const p of livePtys) {
            try {
              const reply = await this.request(p.node, {
                op: 'pty.foreground_query',
                session_id: p.sessionId,
              });
              if (reply.op === 'pty.foreground_state' && reply.foreground_program) {
                this.closeGuard.set({
                  pane: p,
                  program: reply.foreground_program,
                  closeTabId: tabId,
                });
                return;
              }
            } catch {
              /* Ignore foreground query error */
            }
          }
          removeTab();
        })();
        return;
      }
    }
    removeTab();
  }
  async saveWorkspaceTemplate(name: string): Promise<WorkspaceTemplate> {
    const trimmed = name.trim().slice(0, 64);
    if (!trimmed) throw Error('Enter a workspace template name');
    const mode = this.w.mode();
    const serializeNode = (node: SplitNode): SavedTemplateSplit | null => {
      if (node.kind === 'leaf') {
        const pane = this.paneById(node.paneId);
        if (!pane) return null;
        return {
          kind: 'leaf',
          paneKind: pane.kind,
          node: pane.node,
          sshHostId: pane.sshHostId ?? null,
          cwd: this.inheritedCwd(pane),
          name: pane.kind === 'pty' ? '' : pane.name,
          title: pane.renamed ? pane.title() : null,
        };
      }
      const first = serializeNode(node.first);
      const second = serializeNode(node.second);
      if (!first && !second) return null;
      if (!first) return second;
      if (!second) return first;
      return {
        kind: 'split',
        axis: node.axis,
        ratio: node.ratio,
        first,
        second,
      };
    };
    const serializedTabs: WorkspaceTemplateTab[] = [];
    for (const tab of this.tabs()) {
      const tree = serializeNode(tab.tree);
      if (tree) {
        serializedTabs.push({
          customTitle: tab.customTitle,
          pinned: tab.pinned,
          tree,
        });
      }
    }
    if (!serializedTabs.length) throw Error('Open at least one workspace tab first');
    const existing = this.templates().find((tpl) => tpl.mode === mode && tpl.name === trimmed);
    const tpl: WorkspaceTemplate = {
      id: existing?.id ?? uuid(),
      name: trimmed,
      mode,
      createdAt: Date.now(),
      tabs: serializedTabs,
    };
    this.templates.update((list) => [tpl, ...list.filter((item) => item.id !== tpl.id)]);
    await this.saveTemplates(mode);
    this.w.pushToast({
      title: t('template.saved', { name: tpl.name }),
      tone: 'success',
    });
    return tpl;
  }
  async restoreWorkspaceTemplate(templateId: string): Promise<void> {
    const tpl = this.templates().find((item) => item.id === templateId);
    if (!tpl) throw Error('Workspace template not found');
    const restoreNode = async (node: SavedTemplateSplit): Promise<SplitNode> => {
      if (node.kind === 'leaf') {
        const pane = await this.launchDetached(
          node.paneKind,
          node.node,
          node.cwd,
          node.name,
          node.sshHostId ?? null,
          node.title ?? null,
        );
        return { kind: 'leaf', paneId: pane.id };
      }
      const first = await restoreNode(node.first);
      const second = await restoreNode(node.second);
      return {
        kind: 'split',
        id: uuid(),
        axis: node.axis,
        ratio: Math.min(0.85, Math.max(0.15, node.ratio)),
        first,
        second,
      };
    };
    const createdTabs: StudioTab[] = [];
    for (const tplTab of tpl.tabs) {
      const tree = await restoreNode(tplTab.tree);
      const leaves = splitLeaves(tree);
      if (!leaves.length) continue;
      createdTabs.push({
        id: uuid(),
        customTitle: tplTab.customTitle,
        pinned: tplTab.pinned,
        tree,
        focusedPaneId: leaves[0],
        zoomedPaneId: null,
        lastActiveAt: this.nextActiveStamp(),
      });
    }
    if (!createdTabs.length) return;
    this.tabs.update((list) => [...list, ...createdTabs]);
    this.activateTab(createdTabs[0].id);
    this.w.pushToast({
      title: t('template.restored', { name: tpl.name }),
      tone: 'success',
    });
  }
  async deleteWorkspaceTemplate(templateId: string): Promise<void> {
    const tpl = this.templates().find((item) => item.id === templateId);
    if (!tpl) return;
    this.templates.update((list) => list.filter((item) => item.id !== templateId));
    await this.saveTemplates(tpl.mode);
  }
  allSshHosts(nodeId?: string): { node: string; host: SshHostProfile; discovered: boolean }[] {
    const map = this.sshHosts();
    const out: { node: string; host: SshHostProfile; discovered: boolean }[] = [];
    const targetNodes = nodeId ? [nodeId] : this.online();
    for (const node of targetNodes) {
      const entry = map[node];
      if (!entry) continue;
      for (const host of entry.configured) out.push({ node, host, discovered: false });
      for (const host of entry.discovered) out.push({ node, host, discovered: true });
    }
    return out;
  }
  sshHostLabel(nodeId: string, sshHostId?: string | null): string {
    if (!sshHostId) return '';
    const found = this.allSshHosts(nodeId).find((item) => item.host.id === sshHostId);
    return found?.host.label ?? sshHostId.replace(/^sshcfg:/, '');
  }
  async refreshSshHosts(nodeId: string) {
    if (!this.online().includes(nodeId)) return;
    try {
      const reply = await this.request(nodeId, { op: 'ssh.host_list' });
      if (reply.op === 'ssh.host_entries') {
        this.sshHosts.update((prev) => ({
          ...prev,
          [nodeId]: { configured: reply.configured, discovered: reply.discovered },
        }));
      }
    } catch {
      /* Older nodes or mocks may not expose SSH host listing */
    }
  }
  async upsertSshHost(nodeId: string, host: SshHostProfile) {
    const reply = await this.request(nodeId, { op: 'ssh.host_upsert', host });
    if (reply.op === 'ssh.host_entries') {
      this.sshHosts.update((prev) => ({
        ...prev,
        [nodeId]: { configured: reply.configured, discovered: reply.discovered },
      }));
    }
  }
  async removeSshHost(nodeId: string, hostId: string) {
    const reply = await this.request(nodeId, { op: 'ssh.host_remove', host_id: hostId });
    if (reply.op === 'ssh.host_entries') {
      this.sshHosts.update((prev) => ({
        ...prev,
        [nodeId]: { configured: reply.configured, discovered: reply.discovered },
      }));
    }
  }
  forceCloseGuarded() {
    const guard = this.closeGuard();
    this.closeGuard.set(null);
    if (!guard) return;
    if (guard.closeTerminalTabId) this.w.terminalPool.closeTab(guard.closeTerminalTabId, true);
    else if (guard.closeTabId) this.closeTab(guard.closeTabId, true);
    else this.end(guard.pane, true);
  }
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
  private monitorAlertCooldown = new Map<string, number>();
  private stops: (() => void)[] = [];
  shouldAlertMonitor(key: string, cooldownMs = 60_000): boolean {
    const now = Date.now();
    const last = this.monitorAlertCooldown.get(key) ?? 0;
    if (now - last < cooldownMs) return false;
    this.monitorAlertCooldown.set(key, now);
    return true;
  }
  constructor(readonly w: Workspace) {
    for (const link of [w.local, w.cloud])
      this.stops.push(link.onBinary((packet) => this.binary(link.mode, packet)));
  }
  fail = (e: unknown) => this.w.fail(e);
  focus(p: Pane) {
    p.unreadOutput.set(false);
    const existingTab = this.tabs().find((item) => treeContains(item.tree, p.id));
    if (existingTab) {
      const stamp = this.nextActiveStamp();
      this.tabs.update((list) =>
        list.map((item) =>
          item.id === existingTab.id
            ? {
                ...item,
                focusedPaneId: p.id,
                zoomedPaneId:
                  item.zoomedPaneId && item.zoomedPaneId !== p.id ? null : item.zoomedPaneId,
                lastActiveAt: stamp,
              }
            : item,
        ),
      );
      this.activeTabId.set(existingTab.id);
    } else if (this.layout() > 1 && this.activeTab()) {
      const active = this.activeTab()!;
      const leaves = splitLeaves(active.tree);
      const nextTree =
        leaves.length < this.layout()
          ? buildLayoutTree([...leaves, p.id], this.layout())
          : replaceLeaf(active.tree, active.focusedPaneId, p.id);
      const stamp = this.nextActiveStamp();
      this.tabs.update((list) =>
        list.map((item) =>
          item.id === active.id
            ? { ...item, tree: nextTree, focusedPaneId: p.id, zoomedPaneId: null, lastActiveAt: stamp }
            : item,
        ),
      );
      this.activeTabId.set(active.id);
    } else {
      const newTab: StudioTab = {
        id: uuid(),
        customTitle: null,
        pinned: false,
        tree: { kind: 'leaf', paneId: p.id },
        focusedPaneId: p.id,
        zoomedPaneId: null,
        lastActiveAt: this.nextActiveStamp(),
      };
      this.tabs.update((list) => [...list, newTab]);
      this.activeTabId.set(newTab.id);
    }
    this.focused.set(p);
    this.selectedNode.set(p.node);
    this.syncVisible();
    if (p.historical() && p.kind === 'acp' && !p.transcriptLoaded) void this.loadTranscript(p);
  }
  arrange(n: 1 | 2 | 4) {
    this.layout.set(n);
    const f = this.focused();
    if (n === 1) {
      if (f) {
        const active = this.activeTab();
        const stamp = this.nextActiveStamp();
        if (active) {
          this.tabs.update((list) =>
            list.map((item) =>
              item.id === active.id
                ? {
                    ...item,
                    tree: { kind: 'leaf', paneId: f.id },
                    focusedPaneId: f.id,
                    zoomedPaneId: null,
                    lastActiveAt: stamp,
                  }
                : item,
            ),
          );
        } else {
          const tab: StudioTab = {
            id: uuid(),
            customTitle: null,
            pinned: false,
            tree: { kind: 'leaf', paneId: f.id },
            focusedPaneId: f.id,
            zoomedPaneId: null,
            lastActiveAt: stamp,
          };
          this.tabs.set([tab]);
          this.activeTabId.set(tab.id);
        }
      }
      this.syncVisible();
      return;
    }
    const all = [...new Set([...this.visible(), ...this.panes().filter((p) => !p.closed())])];
    const next = all.slice(0, n);
    if (f && !next.includes(f)) next[0] = f;
    if (!next.length) {
      this.syncVisible();
      return;
    }
    const nextIds = next.map((p) => p.id);
    const tree = buildLayoutTree(nextIds, n);
    const active = this.activeTab();
    const focusedId = (f && nextIds.includes(f.id) ? f.id : nextIds[0]);
    const stamp = this.nextActiveStamp();
    if (active) {
      this.tabs.update((list) =>
        list
          .filter(
            (item) =>
              item.id === active.id ||
              !(item.tree.kind === 'leaf' && nextIds.includes(item.tree.paneId)),
          )
          .map((item) =>
            item.id === active.id
              ? { ...item, tree, focusedPaneId: focusedId, zoomedPaneId: null, lastActiveAt: stamp }
              : item,
          ),
      );
      this.activeTabId.set(active.id);
    } else {
      const tab: StudioTab = {
        id: uuid(),
        customTitle: null,
        pinned: false,
        tree,
        focusedPaneId: focusedId,
        zoomedPaneId: null,
        lastActiveAt: stamp,
      };
      this.tabs.set([tab]);
      this.activeTabId.set(tab.id);
    }
    this.syncVisible();
  }
  private registerPane(p: Pane) {
    const hydrated = this.panes().includes(p);
    p.changed = () => {
      if (p.closed()) {
        this.save(p.mode);
        this.persistRecord(p);
      } else {
        this.schedule(p.mode);
        if (p.kind === 'acp') this.scheduleRecord(p);
      }
    };
    if (!hydrated) this.panes.update((list) => [...list, p]);
    const project = this.filter();
    if (
      project &&
      (p.node !== project.node ||
        (p.sshHostId ?? null) !== (project.sshHostId ?? null) ||
        !inside(project.path, p.cwd))
    )
      this.select(null);
    this.save(p.mode);
    this.persistRecord(p);
    if (!hydrated) this.refreshGit(p);
    if (p.kind === 'pty' && !p.closed() && p.grid) {
      this.w.terminalPool.registerPane(p);
    }
    return p;
  }
  attachHydratedPty(pane: Pane, info: PtySessionInfo) {
    pane.changed = () => {
      if (pane.closed()) {
        this.save(pane.mode);
        this.persistRecord(pane);
      } else {
        this.schedule(pane.mode);
      }
    };
    this.panes.update((list) => [...list, pane]);
    this.w.terminalPool.registerPane(pane, info);
    this.refreshGit(pane);
    this.snapshot(pane);
  }
  detachPaneFromStudio(p: Pane) {
    const nextTabs: StudioTab[] = [];
    for (const tab of this.tabs()) {
      const pruned = pruneLeaf(tab.tree, p.id);
      if (!pruned) continue;
      const leaves = splitLeaves(pruned);
      nextTabs.push({
        ...tab,
        tree: pruned,
        focusedPaneId: leaves.includes(tab.focusedPaneId) ? tab.focusedPaneId : leaves[0],
        zoomedPaneId:
          pruned.kind === 'leaf' || tab.zoomedPaneId === p.id ? null : tab.zoomedPaneId,
      });
    }
    this.tabs.set(nextTabs);
    if (!nextTabs.some((t) => t.id === this.activeTabId())) {
      const mru = [...nextTabs].sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0] ?? null;
      this.activeTabId.set(mru?.id ?? null);
    }
    const active = this.activeTab();
    if (this.focused() === p) {
      const fallback = active
        ? this.paneById(active.focusedPaneId) ?? this.tabPanes(active)[0] ?? null
        : null;
      this.focused.set(fallback);
    }
    this.syncVisible();
  }
  private add(p: Pane, splitTarget?: { paneId: string; axis: SplitAxis }) {
    this.registerPane(p);
    if (splitTarget) {
      const hostTab =
        this.tabs().find((item) => treeContains(item.tree, splitTarget.paneId)) ??
        this.activeTab();
      if (hostTab) {
        const nextTree = splitLeaf(hostTab.tree, splitTarget.paneId, p.id, splitTarget.axis);
        const stamp = this.nextActiveStamp();
        this.tabs.update((list) =>
          list.map((item) =>
            item.id === hostTab.id
              ? {
                  ...item,
                  tree: nextTree,
                  focusedPaneId: p.id,
                  zoomedPaneId: null,
                  lastActiveAt: stamp,
                }
              : item,
          ),
        );
        this.activeTabId.set(hostTab.id);
        this.focused.set(p);
        this.selectedNode.set(p.node);
        this.syncVisible();
        return p;
      }
    }
    this.focus(p);
    return p;
  }
  rename(p: Pane, title: string) {
    if (!title.trim()) return;
    p.renamed = true;
    p.title.set(title.trim().slice(0, 96));
    p.updatedAt.set(Date.now());
    this.save(p.mode);
    this.persistRecord(p);
  }
  private discard(p: Pane) {
    this.panes.update((list) => list.filter((item) => item !== p));
    const nextTabs: StudioTab[] = [];
    for (const tab of this.tabs()) {
      const pruned = pruneLeaf(tab.tree, p.id);
      if (!pruned) continue;
      const leaves = splitLeaves(pruned);
      nextTabs.push({
        ...tab,
        tree: pruned,
        focusedPaneId: leaves.includes(tab.focusedPaneId) ? tab.focusedPaneId : leaves[0],
        zoomedPaneId:
          pruned.kind === 'leaf' || tab.zoomedPaneId === p.id ? null : tab.zoomedPaneId,
      });
    }
    this.tabs.set(nextTabs);
    if (!nextTabs.some((t) => t.id === this.activeTabId())) {
      const mru = [...nextTabs].sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0] ?? null;
      this.activeTabId.set(mru?.id ?? null);
    }
    const active = this.activeTab();
    if (this.focused() === p) {
      const fallback = active
        ? this.paneById(active.focusedPaneId) ?? this.tabPanes(active)[0] ?? null
        : this.panes().find((item) => !item.closed()) ?? null;
      this.focused.set(fallback);
    }
    if (
      this.filter() &&
      !this.projects.some((project) => projectKey(project) === projectKey(this.filter()!))
    )
      this.select(null);
    this.syncVisible();
    this.clearSnapshot(p);
    p.cancelOutput();
    p.disposeGrid();
  }
  close() {
    for (const stop of this.stops) stop();
    this.reset('Cloud');
    this.reset('Local');
  }
  private findPtyPane(mode: Mode, sessionId: string, node?: string | null): Pane | undefined {
    const studioHit = this.panes().find(
      (p) => p.mode === mode && p.sessionId === sessionId && (!node || p.node === node),
    );
    if (studioHit) return studioHit;
    const poolPane = this.w.terminalPool.get(sessionId)?.pane;
    if (poolPane && poolPane.mode === mode && (!node || poolPane.node === node)) {
      return poolPane;
    }
    return undefined;
  }
  restartLocal() {
    this.lost('Local');
    const seen = new Set<Pane>();
    for (const p of [...this.panes(), ...this.w.terminalPool.sessions().map((s) => s.pane)]) {
      if (seen.has(p)) continue;
      seen.add(p);
      if (p.mode === 'Local' && !p.closed()) {
        p.finish('Node restarted');
        if (p.standalonePty) {
          this.w.terminalPool.markClosed(p.sessionId, null);
          this.clearSnapshot(p);
          p.cancelOutput();
          p.disposeGrid();
        }
      }
    }
  }
  reset(mode: Mode) {
    if (this.timers.has(mode)) this.save(mode);
    this.scopes.delete(mode);
    this.pins.update((list) => list.filter((p) => (p.node === 'local') !== (mode === 'Local')));
    this.templates.update((list) => list.filter((tpl) => tpl.mode !== mode));
    if (this.filter() && (this.filter()!.node === 'local') === (mode === 'Local')) this.select(null);
    this.lost(mode);
    for (const [id, pane] of this.snapshotIds) {
      if (pane.mode === mode) this.snapshotIds.delete(id);
    }
    this.w.terminalPool.reset(mode);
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
    this.w.agentStates.update((list) => list.filter((a) => this.online().includes(a.nodeId)));
    for (const id of ids)
      if (!old.includes(id)) {
        this.probe(id);
        void this.refreshSshHosts(id);
        void this.w.terminalPool.syncFromNode(id);
        if (!this.w.nodes.find((n) => n.node_id === id)?.is_cloud_workspace) {
          void this.w.refreshAgentStates(id);
          void this.w.refreshNativeCatalog(id);
        }
      }
    if (mode === 'Local' && ids.includes('local') && !old.includes('local')) {
      void this.syncBackendSessions('Local');
    }
    for (const [id, pane] of this.snapshotIds)
      if (pane.mode === mode && !ids.includes(pane.node)) this.snapshotIds.delete(id);
    const seen = new Set<Pane>();
    for (const p of [...this.panes(), ...this.w.terminalPool.sessions().map((s) => s.pane)]) {
      if (seen.has(p)) continue;
      seen.add(p);
      if (p.mode === mode && !p.closed() && ids.includes(p.node) && !old.includes(p.node)) {
        if (p.grid) this.snapshot(p);
        if (!p.standalonePty) this.refreshGit(p);
      }
    }
  }
  request(node: string | null, payload: object, id: string = uuid()): Promise<Reply> {
    // A null target is a Hub model request, never a request to a paired node.
    const { link, target } = node === null ? { link: this.w.cloud, target: null } : this.w.route(node);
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
  waitForSubagent(childSessionId: string): Promise<SubagentReport> {
    return new Promise((resolve) => {
      this.subagentWaiters.set(childSessionId, resolve);
    });
  }
  receive(mode: Mode, frame: Frame) {
    const p = frame.payload;
    if (p.op === 'node.presence') {
      this.presence(
        mode,
        p.nodes.filter((n) => n.online).map((n) => n.node_id),
      );
      if (mode === 'Cloud') void this.w.refreshUsage();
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
    if (p.op === 'missions.event') {
      if (mode === 'Local') this.w.upsertMission(p.mission);
      return;
    }
    if (p.op === 'agent.state') {
      if (node) this.w.upsertAgentState(node, p.info);
      return;
    }
    if (p.op === 'pty.session_updated') {
      if (node) this.w.terminalPool.handleSessionUpdated(node, p.session);
      return;
    }
    if (p.op === 'pty.blocks') {
      this.w.terminalPool.upsertBlocks(p.session_id, p.blocks);
      return;
    }
    if (
      reply &&
      reply.mode === mode &&
      ((node ?? null) === reply.node || (!node && p.op === 'error')) &&
      ![
        'acp.event',
        'acp.closed',
        'pty.closed',
        'pty.session_updated',
        'pty.blocks',
        'agent.state',
        'local.recipe_finished',
        'subagent.completed',
        'bot.event',
        'ssh.auth_prompt',
      ].includes(p.op)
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
    if (p.op === 'subagent.completed') {
      const report = p.report;
      const waiter = this.subagentWaiters.get(report.child_session_id);
      if (waiter) {
        this.subagentWaiters.delete(report.child_session_id);
        waiter(report);
      }
      const parent = report.parent_session_id
        ? this.panes().find(
            (item) => item.id === report.parent_session_id || item.sessionId === report.parent_session_id,
          )
        : undefined;
      if (parent) {
        parent.subagentReports.update((list) => [...list, report]);
        this.refreshGit(parent);
      }
      const child = this.panes().find((item) => item.sessionId === report.child_session_id);
      if (child) {
        child.subagentReports.update((list) => [...list, report]);
        this.refreshGit(child);
      }
      const detailText =
        report.summary_text.slice(0, 80) ||
        (report.changed_files.length
          ? t('toast.changedFiles', { count: report.changed_files.length })
          : report.cwd);
      const jumpTarget = parent ?? child;
      if (jumpTarget && (this.focused() !== jumpTarget || this.w.view() !== 'Studio')) {
        jumpTarget.unreadOutput.set(true);
      }
      this.w.pushNotification({
        kind: 'agent',
        title: t('toast.subagentDone', { agent: report.agent, status: report.status }),
        detail: detailText,
        tone: report.status === 'error' ? 'warning' : 'success',
        paneId: jumpTarget?.id,
      });
      this.w.pushToast({
        title: t('toast.subagentDone', { agent: report.agent, status: report.status }),
        detail: detailText,
        tone: report.status === 'error' ? 'warning' : 'success',
        actionLabel: parent ? t('toast.inspect') : child ? t('toast.open') : undefined,
        onAction: () => {
          this.w.view.set('Studio');
          if (parent) this.focus(parent);
          else if (child) this.focus(child);
        },
      });
      return;
    }
    if (p.op !== 'acp.event' && p.op !== 'acp.closed' && p.op !== 'pty.closed') return;
    const pane =
      p.op === 'pty.closed'
        ? this.findPtyPane(mode, p.session_id, node)
        : this.panes().find(
            (item) => item.mode === mode && item.node === node && item.sessionId === p.session_id,
          );
    if (!pane || pane.closed()) return;
    if (p.op === 'acp.event') this.agentEvent(pane, p.event);
    else {
      pane.finish(p.op === 'acp.closed' ? p.reason || 'Closed' : 'Exit ' + (p.exit_code ?? 'unknown'));
      if (p.op === 'pty.closed') {
        this.w.terminalPool.markClosed(p.session_id, p.exit_code ?? null);
        if (pane.standalonePty) {
          this.clearSnapshot(pane);
          pane.cancelOutput();
          pane.disposeGrid();
        }
      }
    }
  }
  async openSharedPty(
    node: string,
    cwd: string,
    program = '',
    sshHostId: string | null = null,
    opts?: {
      focusInStudio?: boolean;
      focusInTerminal?: boolean;
      skipTerminalTab?: boolean;
      customTitle?: string | null;
      args?: string[];
      env?: Record<string, string>;
    },
  ): Promise<Pane> {
    const sshId = sshHostId?.trim() || null;
    const launchCwd = cwd.trim() || (sshId ? '~' : cwd);
    const reply = await this.request(node, {
      op: 'pty.open',
      cwd: launchCwd,
      program: sshId ? null : program.trim() || null,
      args: sshId ? [] : (opts?.args ?? []),
      rows: 24,
      cols: 80,
      shell_integration: null,
      ...(sshId ? { ssh_host_id: sshId } : {}),
      ...(opts?.env && Object.keys(opts.env).length ? { env: opts.env } : {}),
    });
    if (reply.op !== 'pty.opened') throw Error('Unexpected launch response');
    const hostLabel = sshId ? this.sshHostLabel(node, sshId) : '';
    const title =
      opts?.customTitle ||
      (sshId ? `${hostLabel} · Tab ${++this.tab}` : 'Tab ' + ++this.tab);
    const hydrated = this.w.terminalPool.get(reply.session_id)?.pane;
    if (hydrated && hydrated.standalonePty && !hydrated.closed()) {
      if (opts?.customTitle) {
        hydrated.renamed = true;
        hydrated.title.set(opts.customTitle);
      }
      this.w.terminalPool.registerPane(hydrated, undefined, {
        skipTab: opts?.skipTerminalTab,
        focusInTerminal: opts?.focusInTerminal,
      });
      return hydrated;
    }
    const pane = new Pane(
      reply.session_id,
      node,
      launchCwd,
      program.trim() || (sshId ? `SSH ${hostLabel}` : 'Terminal'),
      'pty',
      {
        sshHostId: sshId,
        title,
        renamed: !!opts?.customTitle,
      },
    );
    pane.standalonePty = true;
    pane.changed = () => {
      this.w.terminalPool.scheduleSave(pane.mode);
    };
    this.w.terminalPool.registerPane(pane, undefined, {
      skipTab: opts?.skipTerminalTab,
      focusInTerminal: opts?.focusInTerminal,
    });
    this.snapshot(pane);
    return pane;
  }
  async launchNativeAgent(
    node: string,
    cwd: string,
    agent: string,
    opts?: {
      sshHostId?: string | null;
      initialPrompt?: string;
      isolateWorktree?: boolean;
      worktreeName?: string;
      parentId?: string;
      splitTarget?: { paneId: string; axis: SplitAxis };
      stayInTerminalMode?: boolean;
      label?: string;
    },
  ): Promise<Pane> {
    if (this.launching()) throw Error('A session is already starting');
    const target = this.w.nodes.find((n) => n.node_id === node);
    const sshId = opts?.sshHostId?.trim() || null;
    if (!target || target.is_cloud_workspace || (!sshId && !target.allowed_roots.some((root) => inside(root, cwd)))) {
      throw Error('Select an online machine and allowed workspace');
    }
    this.launching.set(true);
    try {
      const launchCwd = cwd.trim() || (sshId ? '~' : cwd);
      const payload: Record<string, unknown> = {
        op: 'agent.native_spawn',
        agent,
        cwd: launchCwd,
        rows: 24,
        cols: 80,
      };
      if (sshId) payload.ssh_host_id = sshId;
      if (opts?.initialPrompt?.trim()) payload.initial_prompt = opts.initialPrompt.trim();
      if (opts?.isolateWorktree && !sshId) {
        payload.isolate_worktree = true;
        if (opts.worktreeName?.trim()) payload.worktree_name = opts.worktreeName.trim();
      }
      const reply = await this.request(node, payload);
      if (reply.op !== 'agent.native_spawned') throw Error('Unexpected native agent response');
      const displayLabel = opts?.label || agent;
      // Node can publish pty.session_updated before the spawn reply. Keep its live grid.
      const hydrated = this.panes().find((p) => p.node === node && p.sessionId === reply.pty_session_id);
      const pane = hydrated ?? new Pane(reply.pty_session_id, node, reply.cwd || launchCwd, agent, 'pty', {
        sshHostId: sshId,
        title: displayLabel,
        parentId: opts?.parentId,
      });
      pane.ptyKind = 'agent_native';
      pane.ownerAgentSessionId = reply.agent_session_id;
      pane.shellIntegration = 'none';
      if (!pane.renamed) pane.title.set(displayLabel);
      if (opts?.stayInTerminalMode) {
        this.registerPane(pane);
        this.w.terminalPool.focusPane(pane);
      } else {
        this.add(pane, opts?.splitTarget);
      }
      if (!hydrated) this.snapshot(pane);
      return pane;
    } finally {
      this.launching.set(false);
    }
  }
  private async launchDetached(
    kind: 'pty' | 'acp',
    node: string,
    cwd: string,
    name: string,
    sshHostId: string | null,
    customTitle: string | null,
  ): Promise<Pane> {
    const sshId = sshHostId?.trim() || null;
    const launchCwd = cwd.trim() || (sshId ? '~' : cwd);
    const reply = await this.request(
      node,
      kind === 'acp'
        ? {
            op: 'acp.spawn',
            cwd: launchCwd,
            agent: name,
            ...(sshId ? { ssh_host_id: sshId } : {}),
          }
        : {
            op: 'pty.open',
            cwd: launchCwd,
            program: sshId ? null : name.trim() || null,
            args: [],
            rows: 24,
            cols: 80,
            shell_integration: null,
            ...(sshId ? { ssh_host_id: sshId } : {}),
          },
    );
    if (reply.op !== (kind === 'acp' ? 'acp.spawned' : 'pty.opened'))
      throw Error('Unexpected launch response');
    const hostLabel = sshId ? this.sshHostLabel(node, sshId) : '';
    const title =
      customTitle ||
      (kind === 'pty'
        ? sshId
          ? `${hostLabel} · Tab ${++this.tab}`
          : 'Tab ' + ++this.tab
        : name);
    const pane = this.registerPane(
      new Pane(
        reply.session_id,
        node,
        launchCwd,
        name.trim() || (sshId ? `SSH ${hostLabel}` : 'Terminal'),
        kind,
        {
          sshHostId: sshId,
          title,
          renamed: !!customTitle,
          driver: reply.op === 'acp.spawned' ? (reply.driver ?? 'acp') : null,
          externalSessionId: reply.op === 'acp.spawned' ? (reply.external_session_id ?? null) : null,
        },
      ),
    );
    if (kind === 'pty') this.snapshot(pane);
    return pane;
  }
  async launch(
    kind: 'pty' | 'acp',
    node: string,
    cwd: string,
    name: string,
    brief?: string,
    parentId?: string,
    opts?: { isolateWorktree?: boolean; worktreeName?: string },
    sshHostId?: string | null,
    splitTarget?: { paneId: string; axis: SplitAxis },
  ) {
    if (this.launching()) throw Error('A session is already starting');
    const target = this.w.nodes.find((n) => n.node_id === node);
    const sshId = sshHostId?.trim() || null;
    if (
      !target ||
      (!sshId && !target.allowed_roots.some((root) => inside(root, cwd))) ||
      (kind === 'acp' && !target.agents.includes(name))
    )
      throw Error('Select an online machine and allowed workspace');
    this.launching.set(true);
    try {
      let launchCwd = cwd.trim() || (sshId ? '~' : cwd);
      let worktreePath: string | null = null;
      if (opts?.isolateWorktree && !sshId) {
        const wtName =
          opts.worktreeName?.trim() ||
          `${name || kind}-${Math.random().toString(36).slice(2, 6)}`;
        const wtReply = await this.request(node, {
          op: 'local.worktree_create',
          cwd: launchCwd,
          name: wtName,
          base_ref: null,
        });
        if (wtReply.op !== 'local.worktree_created') throw Error('Failed to create worktree');
        launchCwd = wtReply.worktree.path;
        worktreePath = wtReply.worktree.path;
      }
      const reply = await this.request(
        node,
        kind === 'acp'
          ? {
              op: 'acp.spawn',
              cwd: launchCwd,
              agent: name,
              ...(sshId ? { ssh_host_id: sshId } : {}),
            }
          : {
              op: 'pty.open',
              cwd: launchCwd,
              program: sshId ? null : name.trim() || null,
              args: [],
              rows: 24,
              cols: 80,
              shell_integration: null,
              ...(sshId ? { ssh_host_id: sshId } : {}),
            },
      );
      if (reply.op !== (kind === 'acp' ? 'acp.spawned' : 'pty.opened'))
        throw Error('Unexpected launch response');
      const hostLabel = sshId ? this.sshHostLabel(node, sshId) : '';
      const title =
        kind === 'pty'
          ? sshId
            ? `${hostLabel} · Tab ${++this.tab}`
            : 'Tab ' + ++this.tab
          : name;
      const pane = this.add(
        new Pane(reply.session_id, node, launchCwd, name.trim() || (sshId ? `SSH ${hostLabel}` : 'Terminal'), kind, {
          sshHostId: sshId,
          title,
          parentId,
          worktreePath,
          driver: reply.op === 'acp.spawned' ? (reply.driver ?? 'acp') : null,
          externalSessionId: reply.op === 'acp.spawned' ? (reply.external_session_id ?? null) : null,
        }),
        splitTarget,
      );
      if (kind === 'pty') this.snapshot(pane);
      else if (brief) await this.prompt(pane, brief);
    } finally {
      this.launching.set(false);
    }
  }
  async spawnSubagent(
    parent: Pane | undefined,
    node: string,
    cwd: string,
    agent: string,
    prompt: string,
    isolateWorktree: boolean,
    worktreeName?: string,
  ) {
    if (this.launching()) throw Error('A session is already starting');
    this.launching.set(true);
    try {
      const reply = await this.request(node, {
        op: 'subagent.spawn',
        parent_session_id: parent?.id ?? null,
        agent,
        cwd,
        prompt,
        isolate_worktree: isolateWorktree,
        worktree_name: worktreeName?.trim() || null,
      });
      if (reply.op !== 'subagent.spawned') throw Error('Unexpected subagent response');
      const title = prompt.trim().split('\n')[0].slice(0, 64) || agent;
      const pane = this.add(
        new Pane(reply.child_session_id, node, reply.cwd, agent, 'acp', {
          title,
          parentId: parent?.id,
          worktreePath: reply.worktree_path ?? null,
          driver: reply.driver ?? 'acp',
          externalSessionId: reply.external_session_id ?? null,
        }),
      );
      const turn = new Turn(prompt, agent);
      pane.turns.set([turn]);
      pane.running.set(true);
      this.persistRecord(pane);
      return pane;
    } finally {
      this.launching.set(false);
    }
  }
  async resume(p: Pane, initialPrompt?: string | Block[]) {
    if (p.kind !== 'acp' || !p.closed()) return;
    if (this.launching()) throw Error('A session is already starting');
    this.launching.set(true);
    try {
      await this.loadTranscript(p);
      const resumeSession = p.externalSessionId() ?? undefined;
      const reply = await this.request(p.node, {
        op: 'acp.spawn',
        cwd: p.cwd,
        agent: p.name,
        ...(resumeSession ? { resume_session: resumeSession } : {}),
        ...(p.sshHostId ? { ssh_host_id: p.sshHostId } : {}),
      });
      if (reply.op !== 'acp.spawned') throw Error('Resume failed');
      p.sessionId = reply.session_id;
      p.driver.set(reply.driver ?? p.driver() ?? 'acp');
      if (reply.external_session_id) p.externalSessionId.set(reply.external_session_id);
      p.historical.set(false);
      p.closed.set('');
      p.touch();
      this.save(p.mode);
      this.persistRecord(p);
      this.refreshGit(p);
    } finally {
      this.launching.set(false);
    }
    if (initialPrompt) await this.prompt(p, initialPrompt);
  }
  async prompt(p: Pane, input: string | Block[], delivery: PromptDelivery = 'immediate') {
    const blocks: Block[] = typeof input === 'string' ? [{ type: 'text', text: input }] : input;
    if (!blocks.length) return;
    if (p.closed()) {
      if (p.kind === 'acp' && p.externalSessionId()) {
        await this.resume(p, blocks);
      }
      return;
    }
    if (p.running() && delivery === 'immediate') return;
    const text = blocks
      .map((b) => (b.type === 'text' && !b.text.startsWith('@file:') ? b.text : ''))
      .filter(Boolean)
      .join('\n');
    const attachments = p.attachments();
    if (!text.trim() && !attachments.length && !blocks.some((b) => b.type === 'image')) return;

    if (p.running() && delivery !== 'immediate') {
      p.attachments.set([]);
      p.input.set('');
      try {
        await this.request(p.node, {
          op: 'acp.prompt',
          session_id: p.sessionId,
          blocks,
          delivery,
        });
      } catch (e) {
        p.input.set(text);
        p.attachments.set(attachments);
        throw e;
      }
      return;
    }

    if (!p.renamed && !p.turns().length)
      p.title.set(
        (
          text
            .trim()
            .replace(/^# Workspace task:\s*/, '')
            .split('\n')[0] ||
          attachments[0]?.name ||
          p.name
        ).slice(0, 96),
      );
    const turn = new Turn(text, p.name, attachments);
    p.attachments.set([]);
    p.touch();
    this.save(p.mode);
    p.turns.update((list) => [...list, turn]);
    p.running.set(true);
    p.input.set('');
    try {
      await this.request(p.node, {
        op: 'acp.prompt',
        session_id: p.sessionId,
        blocks,
      });
    } catch (e) {
      if (!turn.done()) {
        p.running.set(false);
        turn.done.set(true);
        p.input.set(text);
        p.attachments.set(attachments);
      }
      throw e;
    }
  }
  setMode(p: Pane, mode_id: string) {
    void this.request(p.node, { op: 'acp.set_mode', session_id: p.sessionId, mode_id }).catch(
      this.fail,
    );
  }
  setModel(p: Pane, model_id: string, provider?: string | null) {
    void this.request(p.node, {
      op: 'acp.set_model',
      session_id: p.sessionId,
      model_id,
      provider: provider ?? null,
    }).catch(this.fail);
  }
  setThinking(p: Pane, level: string) {
    void this.request(p.node, { op: 'acp.set_thinking', session_id: p.sessionId, level }).catch(
      this.fail,
    );
  }
  setConfig(p: Pane, option_id: string, value_id: string) {
    void this.request(p.node, {
      op: 'acp.set_config',
      session_id: p.sessionId,
      option_id,
      value_id,
    }).catch(this.fail);
  }
  compact(p: Pane, instructions?: string) {
    void this.request(p.node, {
      op: 'acp.compact',
      session_id: p.sessionId,
      instructions: instructions?.trim() || null,
    }).catch(this.fail);
  }
  cancel(p: Pane) {
    void this.request(p.node, { op: 'acp.cancel', session_id: p.sessionId }).catch(this.fail);
  }
  duplicate(p: Pane) {
    const shellCwd = p.meta().shell_cwd;
    const node = this.w.nodes.find((n) => n.node_id === p.node);
    const cwd =
      !p.sshHostId && shellCwd && node?.allowed_roots.some((root) => inside(root, shellCwd))
        ? shellCwd
        : p.cwd;
    void this.launch(
      'pty',
      p.node,
      cwd,
      p.sshHostId || p.recipeId || p.name === 'Terminal' ? '' : p.name,
      undefined,
      p.parentId,
      undefined,
      p.sshHostId ?? null,
    ).catch(this.fail);
  }
  reopen(p: Pane) {
    if (p.recipeId) this.recipe(p, p.recipeId, p.parentId);
    else if (p.kind === 'pty') this.duplicate(p);
    else if (p.externalSessionId()) void this.resume(p).catch(this.fail);
    else
      void this.launch(
        'acp',
        p.node,
        p.cwd,
        p.name,
        undefined,
        p.parentId,
        undefined,
        p.sshHostId ?? null,
      ).catch(this.fail);
  }
  end(p: Pane, force = false) {
    if (p.closed()) {
      if (p.standalonePty && !this.panes().includes(p)) {
        this.w.terminalPool.detachPane(p.sessionId);
        this.clearSnapshot(p);
        p.cancelOutput();
        p.disposeGrid();
        return;
      }
      this.discard(p);
      this.save(p.mode);
      this.deleteRecord(p);
      return;
    }
    if (p.closing()) return;
    p.closing.set(true);
    const closeNow = () => {
      void this.request(p.node, {
        op: p.kind === 'pty' ? 'pty.close' : 'acp.close',
        session_id: p.sessionId,
      })
        .then(() => {
          setTimeout(() => {
            const stillTracked =
              this.panes().includes(p) || !!this.w.terminalPool.get(p.sessionId);
            if (!p.closed() && stillTracked) {
              p.finish('Closed');
              if (p.kind === 'pty') {
                this.w.terminalPool.markClosed(p.sessionId, null);
                if (p.standalonePty) {
                  this.clearSnapshot(p);
                  p.cancelOutput();
                  p.disposeGrid();
                }
              }
            }
          }, 1500);
        })
        .catch((e) => {
          p.closing.set(false);
          if (!p.closed()) this.fail(e);
        });
    };
    if (!force && p.kind === 'pty' && this.online().includes(p.node)) {
      void this.request(p.node, { op: 'pty.foreground_query', session_id: p.sessionId })
        .then((reply) => {
          if (reply.op === 'pty.foreground_state' && reply.foreground_program) {
            p.closing.set(false);
            this.closeGuard.set({ pane: p, program: reply.foreground_program });
          } else {
            closeNow();
          }
        })
        .catch(() => closeNow());
      return;
    }
    closeNow();
  }
  decide(p: Pane, request: Approval, option: string) {
    if (request.sending || request.resolved) return;
    const update = (sending: boolean) =>
      p.permissions.update((list) =>
        list.map((r) => (r.request_id === request.request_id ? { ...r, sending } : r)),
      );
    update(true);
    const decision = this.w.needsMobileSignature()
      ? this.w.mobileDecision('acp', p.sessionId, request.request_id, option, p.node)
      : this.request(p.node, {
          op: 'acp.decide',
          session_id: p.sessionId,
          request_id: request.request_id,
          chosen_option_id: option,
        });
    void decision.catch((e) => {
      update(false);
      this.fail(e);
    });
  }
  private agentEvent(p: Pane, e: AgentEvent) {
    if (e.kind === 'text_delta' || e.kind === 'thinking_delta' || e.kind === 'tool_call_args_delta') {
      p.touchOutput();
    } else {
      p.touch();
    }
    const unfocused = this.focused() !== p || this.w.view() !== 'Studio';
    if (
      unfocused &&
      (e.kind === 'text_delta' ||
        e.kind === 'tool_call_started' ||
        e.kind === 'permission_required' ||
        e.kind === 'turn_completed' ||
        e.kind === 'error')
    ) {
      p.unreadOutput.set(true);
    }
    if (e.kind === 'session_state') {
      p.sessionState.set(e.state);
      p.driver.set(e.state.driver);
      if (e.state.external_session_id) p.externalSessionId.set(e.state.external_session_id);
      this.schedule(p.mode);
      this.scheduleRecord(p);
      return;
    }
    if (e.kind === 'plan_updated') {
      p.plan.set(e.entries);
      return;
    }
    if (e.kind === 'permission_required') {
      if (e.session_id === p.sessionId && !p.permissions().some((r) => r.request_id === e.request_id)) {
        p.permissions.update((list) => [...list, e]);
        const summary = summarizeApprovalOneLine(e.title, e.detail);
        this.w.pushNotification({
          kind: 'agent',
          title: t('toast.needsApproval', { name: p.title() }),
          detail: summary,
          tone: 'warning',
          paneId: p.id,
        });
        if (unfocused) {
          this.w.pushToast({
            title: t('toast.needsApproval', { name: p.title() }),
            detail: summary,
            tone: 'warning',
            actionLabel: t('toast.review'),
            onAction: () => {
              this.w.view.set('Studio');
              this.focus(p);
            },
          });
        }
      }
      return;
    }
    if (e.kind === 'permission_resolved') {
      p.permissions.update((list) =>
        list.map((r) =>
          r.request_id === e.request_id
            ? {
                ...r,
                sending: false,
                chosenId: e.chosen_option_id,
                decidedBy: e.decided_by,
                resolved:
                  (r.options.find((o) => o.id === e.chosen_option_id)?.label ?? e.chosen_option_id) +
                  ' · ' +
                  e.decided_by,
              }
            : r,
        ),
      );
      this.scheduleRecord(p);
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
      case 'tool_call_started': {
        const nextTool = {
          callId: e.call_id,
          kind: e.name,
          name: e.title || e.name,
          status: 'pending',
        };
        turn.data.set({
          ...d,
          tools: {
            ...d.tools,
            [e.call_id]: nextTool,
          },
        });
        if (this.looksLikeCommandTool(nextTool.kind, nextTool.name)) {
          this.w.terminalPool.recordMirrorCommand(p.node, p.cwd, {
            callId: e.call_id,
            command: nextTool.name,
            status: 'pending',
            agentSessionId: p.sessionId,
          });
        }
        break;
      }
      case 'tool_call_args_delta': {
        const item = d.tools[e.call_id];
        if (item) {
          const nextArgs = ((item.args ?? '') + e.args_chunk).slice(0, 4096);
          turn.data.set({
            ...d,
            tools: {
              ...d.tools,
              [e.call_id]: { ...item, callId: e.call_id, args: nextArgs },
            },
          });
          if (this.looksLikeCommandTool(item.kind, item.name)) {
            const cmd = this.extractMirrorCommand(item.name, nextArgs);
            this.w.terminalPool.recordMirrorCommand(p.node, p.cwd, {
              callId: e.call_id,
              command: cmd,
              status: item.status,
              agentSessionId: p.sessionId,
            });
          }
        }
        break;
      }
      case 'tool_call_status': {
        const prev = d.tools[e.call_id];
        const nextTool = {
          ...prev,
          callId: e.call_id,
          name: prev?.name || e.call_id,
          status: e.status,
          preview: e.output_preview ?? prev?.preview,
        };
        turn.data.set({
          ...d,
          tools: {
            ...d.tools,
            [e.call_id]: nextTool,
          },
        });
        if (this.looksLikeCommandTool(nextTool.kind, nextTool.name)) {
          const cmd = this.extractMirrorCommand(nextTool.name, nextTool.args);
          this.w.terminalPool.recordMirrorCommand(p.node, p.cwd, {
            callId: e.call_id,
            command: cmd,
            output: nextTool.preview,
            status: e.status,
            agentSessionId: p.sessionId,
          });
        }
        if (e.locations?.length) turn.locations.set({ ...turn.locations(), [e.call_id]: e.locations });
        break;
      }
      case 'diff_generated':
        turn.diffs.update((list) => [...list, e]);
        break;
      case 'error':
      case 'turn_completed': {
        const end =
          e.kind === 'error' ? e.message : e.stop_reason === 'cancelled' ? 'Cancelled' : 'Completed';
        if (e.kind === 'error') {
          turn.stopReason = 'error';
          turn.stopState.set('error');
          turn.errorText.set(e.message);
        } else {
          turn.stopReason = e.stop_reason;
          turn.stopState.set(e.stop_reason);
        }
        turn.data.set({
          ...d,
          text: d.text,
          usage: e.kind === 'turn_completed' ? (e.usage ?? d.usage) : d.usage,
          duration: Date.now() - turn.startedAt,
        });
        turn.done.set(true);
        p.running.set(false);
        p.dismissPending(end);
        this.refreshGit(p);
        this.persistRecord(p);
        void this.w.refreshTokenSavings();
        break;
      }
    }
  }
  private looksLikeCommandTool(kind?: string, name?: string): boolean {
    const set = new Set([
      'execute',
      'bash',
      'sh',
      'zsh',
      'terminal',
      'run_command',
      'shell',
      'cmd',
      'exec',
      'local.exec',
    ]);
    const k = (kind || '').trim().toLowerCase();
    const n = (name || '').trim().toLowerCase();
    if (k.startsWith('browser_') || k.startsWith('computer_') || k === 'activate_tool_group') {
      return false;
    }
    return set.has(k) || set.has(n) || n.startsWith('run ') || n.startsWith('execute ');
  }
  private extractMirrorCommand(name: string, args?: string): string {
    if (args) {
      try {
        const parsed = JSON.parse(args) as Record<string, unknown>;
        const cmd = parsed.command ?? parsed.cmd ?? parsed.script;
        if (typeof cmd === 'string' && cmd.trim()) return cmd.trim();
      } catch {
        /* partial json args */
      }
    }
    return name.replace(/^`|`$/g, '').trim() || 'command';
  }
  private binary(mode: Mode, b: BinaryPacket) {
    const p = this.findPtyPane(mode, b.session_id);
    if (!p?.grid || p.closed()) return;
    try {
      if (b.kind === 3) {
        this.clearSnapshot(p);
        p.cancelOutput();
        p.grid.restore(b.payload);
        const { size } = JSON.parse(p.grid.metadata());
        if (size[0] !== p.desired[0] || size[1] !== p.desired[1]) {
          this.resize(p, p.desired[0], p.desired[1], true);
        } else {
          p.paint();
        }
        return;
      }
      if (b.kind !== 2 || !b.payload.length) return;
      // Feed every byte immediately and in order (paste mode, OSC and selection
      // depend on this), but read metadata and repaint only once per frame.
      p.grid.process(b.payload);
      p.scheduleOutput(this.publishOutput, this.fail);
    } catch (e) {
      this.fail(e);
    }
  }
  private publishOutput = (p: Pane, completed: boolean) => {
    p.touchOutput();
    const focused = this.w.appMode() === 'terminal'
      ? this.w.terminalPool.focusedSessionId() === p.sessionId
      : this.focused() === p && this.w.view() === 'Studio';
    if (focused) return;
    if (!p.unreadOutput()) p.unreadOutput.set(true);
    if (!completed) return;
    const exit = p.meta().last_exit_code;
    this.w.pushNotification({
      kind: 'command',
      title: exit === 0
        ? t('notice.cmdOk', { pane: p.title() })
        : t('notice.cmdFail', { pane: p.title(), code: exit ?? '?' }),
      detail: p.cwd,
      tone: exit === 0 ? 'success' : 'danger',
      paneId: p.id,
    });
  };
  private clearSnapshot(p: Pane) {
    for (const [id, pane] of this.snapshotIds) if (p === pane) this.snapshotIds.delete(id);
  }
  snapshot(p: Pane) {
    const { link, target } = this.w.route(p.node);
    const id = uuid();
    this.clearSnapshot(p);
    this.snapshotIds.set(id, p);
    void link.send({ op: 'pty.snapshot_request', session_id: p.sessionId }, id, target).catch((e) => {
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
      void this.request(p.node, { op: 'pty.resize', session_id: p.sessionId, rows, cols }).catch(
        this.fail,
      );
  }
  type(p: Pane, text: string) {
    if (!p.closed() && text) {
      this.typeBytes(p, new TextEncoder().encode(text));
    }
  }
  typeBytes(p: Pane, bytes: Uint8Array) {
    if (!p.closed() && bytes.length) {
      if (p.screen().scrollback) {
        p.grid?.setScrollback(0);
        p.paint();
      }
      void this.w.route(p.node).link.stdin(p.sessionId, bytes).catch(this.fail);
    }
  }
  refreshGit(p: Pane) {
    const op = p.sshHostId
      ? { op: 'ssh.git_status', ssh_host_id: p.sshHostId, cwd: p.cwd }
      : { op: 'local.git_status', cwd: p.cwd };
    void this.request(p.node, op)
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
  recipe(p: Pane, id: string, parentId: string | undefined = p.id) {
    void this.request(p.node, { op: 'local.run_recipe', recipe_id: id, cwd: p.cwd })
      .then((r) => {
        if (r.op !== 'local.recipe_started') return;
        this.runs.set(r.run_id, p);
        p.recipe.set('Running ' + id);
        if (r.pty_session_id) {
          const term = new Pane(r.pty_session_id, p.node, p.cwd, id, 'pty', { parentId, recipeId: id });
          term.running.set(true);
          this.add(term);
          this.snapshot(term);
        }
      })
      .catch(this.fail);
  }
}
