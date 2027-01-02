import { signal, Storage, type Signal } from 'nsh';
import {
  Pane,
  pruneLeaf,
  splitLeaf,
  splitLeaves,
  treeContains,
  updateRatioInTree,
  type SplitAxis,
  type SplitNode,
  type StudioTab,
} from './studio';
import { uuid, type CommandBlock, type Mode, type PtySessionInfo } from './types';
import type { Workspace } from './workspace';

type SavedTerminalLeaf = {
  kind: 'leaf';
  node: string;
  cwd: string;
  sshHostId?: string | null;
  title?: string | null;
  renamed?: boolean;
};

type SavedTerminalNode =
  | SavedTerminalLeaf
  | {
      kind: 'split';
      id: string;
      axis: SplitAxis;
      ratio: number;
      first: SavedTerminalNode;
      second: SavedTerminalNode;
    };

type SavedTerminalTab = {
  customTitle: string | null;
  pinned: boolean;
  active: boolean;
  tree: SavedTerminalNode;
};

type SavedTerminalState = {
  version: 1;
  tabs: SavedTerminalTab[];
};

export type TerminalSessionEntry = {
  sessionId: string;
  node: string;
  cwd: string;
  sshHostId: string | null;
  title: string;
  kind: 'shell' | 'agent_native' | 'agent_exec';
  ownerAgentSessionId: string | null;
  shellIntegration: 'none' | 'osc133';
  pinned: boolean;
  createdAt: number;
  exited: boolean;
  exitCode: number | null;
  pane: Pane;
};

/**
 * Shared TS-side PTY session registry used by both AI Workbench (`studio.ts`)
 * and Daily Terminal mode (`TerminalModeView.tsx`).
 *
 * Sessions are keyed canonically by `session_id` and share the exact same
 * `Pane` and `TerminalBuffer` instance. Detaching a pane from a view never
 * closes the PTY — only an explicit close sends `pty.close`.
 */
export class TerminalPool {
  // The index changes only on add/remove. Updating one title or CWD must not
  // invalidate other panes, tabs or their command strips.
  private readonly entries = signal(new Map<string, Signal<TerminalSessionEntry>>());
  sessions() {
    return Array.from(this.entries().values(), (read) => read());
  }
  readonly tabs = signal<StudioTab[]>([]);
  readonly activeTabId = signal<string | null>(null);
  readonly focusedSessionId = signal<string | null>(null);
  private readonly blocks = new Map<string, Signal<CommandBlock[]>>();
  private readonly pendingBlocks = new Map<string, Map<string, CommandBlock>>();
  private readonly pendingSessions = new Map<string, { nodeId: string; info: PtySessionInfo }>();
  private updateTimer?: number;
  readonly mirrorBlocksByWorkspace = signal<Record<string, CommandBlock[]>>({});
  readonly selectedBlockBySession = signal<Record<string, string | null>>({});
  readonly ghostCommandBySession = signal<Record<string, string>>({});
  readonly inlineAiBlock = signal<{ sessionId: string; block: CommandBlock } | null>(null);
  private readonly mirrorOutputs = new Map<string, string>();
  private activationSeq = 0;
  private readonly loadedModes = new Set<Mode>();
  private readonly restoringModes = new Set<Mode>();
  private readonly restoredNodes = new Set<string>();
  private readonly restoringNodes = new Set<string>();
  private readonly savedCache = new Map<Mode, SavedTerminalTab[]>();
  private readonly saveTimers = new Map<Mode, number>();
  private resetting = false;

  constructor(readonly w: Workspace) {}

  private storageKey(mode: Mode): string | null {
    if (mode === 'Local') return 'negiko.terminal.tabs.local';
    const acct = this.w.account();
    if (!acct) return null;
    return 'negiko.terminal.tabs.cloud.' + encodeURIComponent(this.w.origin()) + '.' + acct.id;
  }

  private serializeTree(mode: Mode, node: SplitNode): SavedTerminalNode | null {
    if (node.kind === 'leaf') {
      const entry = this.get(node.paneId);
      const pane = entry?.pane ?? this.paneBySessionId(node.paneId);
      if (!pane || pane.mode !== mode || !pane.standalonePty || pane.closed()) return null;
      const ptyKind = entry?.kind ?? pane.ptyKind ?? 'shell';
      if (ptyKind !== 'shell') return null;
      return {
        kind: 'leaf',
        node: pane.node,
        cwd: pane.meta().shell_cwd || entry?.cwd || pane.cwd,
        sshHostId: pane.sshHostId ?? null,
        title: pane.renamed ? pane.title() : null,
        renamed: pane.renamed || undefined,
      };
    }
    const first = this.serializeTree(mode, node.first);
    const second = this.serializeTree(mode, node.second);
    if (!first && !second) return null;
    if (!first) return second;
    if (!second) return first;
    return {
      kind: 'split',
      id: node.id,
      axis: node.axis,
      ratio: node.ratio,
      first,
      second,
    };
  }

  private serializeMode(mode: Mode): SavedTerminalTab[] {
    const activeId = this.activeTabId();
    const out: SavedTerminalTab[] = [];
    for (const tab of this.tabs()) {
      const tree = this.serializeTree(mode, tab.tree);
      if (!tree) continue;
      out.push({
        customTitle: tab.customTitle,
        pinned: tab.pinned,
        active: tab.id === activeId,
        tree,
      });
    }
    return out;
  }

  private saveNow(mode: Mode) {
    if (this.resetting || this.restoringModes.has(mode)) return;
    const key = this.storageKey(mode);
    if (!key) return;
    const pending = this.saveTimers.get(mode);
    if (pending !== undefined) {
      clearTimeout(pending);
      this.saveTimers.delete(mode);
    }
    const tabs = this.serializeMode(mode);
    if (tabs.length === 0 && !this.loadedModes.has(mode)) return;
    this.savedCache.set(mode, tabs);
    const payload: SavedTerminalState = { version: 1, tabs };
    void Storage.setItem(key, JSON.stringify(payload));
  }

  scheduleSave(mode: Mode, immediate = false) {
    if (this.resetting || this.restoringModes.has(mode)) return;
    if (immediate) {
      this.saveNow(mode);
      return;
    }
    const existing = this.saveTimers.get(mode);
    if (existing !== undefined) clearTimeout(existing);
    this.saveTimers.set(
      mode,
      setTimeout(() => {
        this.saveTimers.delete(mode);
        this.saveNow(mode);
      }, 200),
    );
  }

  private saveAllLoadedModes(immediate = false) {
    for (const mode of ['Local', 'Cloud'] as const) {
      if (this.loadedModes.has(mode)) this.scheduleSave(mode, immediate);
    }
  }

  private savedNodeLeaves(node: SavedTerminalNode): SavedTerminalLeaf[] {
    if (node.kind === 'leaf') return [node];
    return [...this.savedNodeLeaves(node.first), ...this.savedNodeLeaves(node.second)];
  }

  private hasLiveStandaloneShellOnNode(nodeId: string): boolean {
    for (const tab of this.tabs()) {
      for (const sid of splitLeaves(tab.tree)) {
        const entry = this.get(sid);
        const pane = entry?.pane;
        if (
          pane &&
          pane.standalonePty &&
          pane.node === nodeId &&
          !pane.closed() &&
          (entry.kind === 'shell' || pane.ptyKind === 'shell')
        ) {
          return true;
        }
      }
    }
    return false;
  }

  private async respawnSavedNode(
    node: SavedTerminalNode,
    targetNodeId: string,
  ): Promise<SplitNode | null> {
    if (node.kind === 'leaf') {
      if (node.node !== targetNodeId && !this.w.studio.online().includes(node.node)) return null;
      if (node.node !== targetNodeId) return null;
      try {
        const pane = await this.w.studio.openSharedPty(
          node.node,
          node.cwd,
          '',
          node.sshHostId ?? null,
          {
            focusInStudio: false,
            focusInTerminal: false,
            skipTerminalTab: true,
            customTitle: node.renamed && node.title ? node.title : null,
          },
        );
        return { kind: 'leaf', paneId: pane.sessionId };
      } catch {
        return null;
      }
    }
    const first = await this.respawnSavedNode(node.first, targetNodeId);
    const second = await this.respawnSavedNode(node.second, targetNodeId);
    if (!first && !second) return null;
    if (!first) return second;
    if (!second) return first;
    return {
      kind: 'split',
      id: node.id || uuid(),
      axis: node.axis,
      ratio: typeof node.ratio === 'number' && node.ratio > 0.1 && node.ratio < 0.9 ? node.ratio : 0.5,
      first,
      second,
    };
  }

  private async restoreSavedTabsForNode(nodeId: string) {
    if (this.restoredNodes.has(nodeId) || this.restoringNodes.has(nodeId)) return;
    const mode: Mode = nodeId === 'local' ? 'Local' : 'Cloud';
    const key = this.storageKey(mode);
    if (!key) return;
    this.restoringNodes.add(nodeId);
    this.restoringModes.add(mode);
    let restoredAny = false;
    try {
      let savedTabs = this.savedCache.get(mode);
      if (savedTabs === undefined) {
        savedTabs = [];
        try {
          const raw = await Storage.getItem(key);
          if (raw) {
            const parsed = JSON.parse(raw) as Partial<SavedTerminalState>;
            if (Array.isArray(parsed?.tabs)) {
              savedTabs = parsed.tabs;
            }
          }
        } catch {
          savedTabs = [];
        }
        this.savedCache.set(mode, savedTabs);
      }
      this.loadedModes.add(mode);

      if (!savedTabs.length || this.hasLiveStandaloneShellOnNode(nodeId)) {
        this.restoredNodes.add(nodeId);
        return;
      }

      const matching = savedTabs.filter((tab) =>
        this.savedNodeLeaves(tab.tree).some((leaf) => leaf.node === nodeId),
      );
      if (!matching.length) {
        this.restoredNodes.add(nodeId);
        return;
      }

      let preferredActiveTabId: string | null = null;
      let preferredFocusedSid: string | null = null;
      for (const savedTab of matching) {
        if (!this.w.studio.online().includes(nodeId)) break;
        const tree = await this.respawnSavedNode(savedTab.tree, nodeId);
        if (!tree) continue;
        const leaves = splitLeaves(tree);
        if (!leaves.length) continue;
        const firstSid = leaves[0];
        if (savedTab.pinned) {
          for (const sid of leaves) {
            const p = this.paneBySessionId(sid);
            if (p) p.ptyPinned = true;
            this.entries().get(sid)?.update((item) => ({ ...item, pinned: true }));
          }
        }
        const tab: StudioTab = {
          id: uuid(),
          customTitle: savedTab.customTitle ?? null,
          pinned: !!savedTab.pinned,
          tree,
          focusedPaneId: firstSid,
          zoomedPaneId: null,
          lastActiveAt: this.nextStamp(),
        };
        this.tabs.update((list) => [...list, tab]);
        restoredAny = true;
        if (savedTab.active || !preferredActiveTabId) {
          preferredActiveTabId = tab.id;
          preferredFocusedSid = firstSid;
        }
      }

      if (preferredActiveTabId && (!this.activeTabId() || this.w.appMode() === 'terminal')) {
        this.activeTabId.set(preferredActiveTabId);
        if (preferredFocusedSid) this.focusedSessionId.set(preferredFocusedSid);
      }
      this.restoredNodes.add(nodeId);
    } finally {
      this.restoringNodes.delete(nodeId);
      this.restoringModes.delete(mode);
      if (restoredAny) this.saveNow(mode);
    }
  }

  private workspaceKey(nodeId: string, cwd: string): string {
    return `${nodeId}|${cwd.replace(/[\\/]+$/, '') || '/'}`;
  }

  private sessionBlocks(id: string) {
    let blocks = this.blocks.get(id);
    if (!blocks) this.blocks.set(id, (blocks = signal<CommandBlock[]>([])));
    return blocks;
  }

  private scheduleUpdates() {
    this.updateTimer ??= setTimeout(() => {
      this.updateTimer = undefined;
      for (const { nodeId, info } of this.pendingSessions.values()) this.upsertFromWire(nodeId, info);
      this.pendingSessions.clear();
      for (const [id, changes] of this.pendingBlocks) {
        const blocks = this.sessionBlocks(id);
        const merged = new Map(blocks().map((b) => [b.block_id, b]));
        for (const [key, block] of changes) merged.set(key, block);
        blocks.set([...merged.values()].sort((a, b) => a.seq - b.seq || a.started_at_ms - b.started_at_ms));
      }
      this.pendingBlocks.clear();
    }, 16);
  }

  upsertBlocks(sessionId: string, incoming: CommandBlock[]) {
    if (!incoming.length) return;
    let changes = this.pendingBlocks.get(sessionId);
    if (!changes) this.pendingBlocks.set(sessionId, (changes = new Map()));
    for (const block of incoming) changes.set(block.block_id, block);
    this.scheduleUpdates();
  }

  recordMirrorCommand(
    nodeId: string,
    cwd: string,
    opts: {
      callId: string;
      command: string;
      output?: string;
      status: string;
      exitCode?: number | null;
      agentSessionId?: string | null;
    },
  ): CommandBlock {
    const key = this.workspaceKey(nodeId, cwd);
    const blockId = 'mirror-' + opts.callId;
    const now = Date.now();
    const normStatus = opts.status.trim().toLowerCase();
    const running =
      normStatus === 'running' ||
      normStatus === 'pending' ||
      normStatus === 'calling' ||
      normStatus === 'in_progress';
    const failed = normStatus === 'failed' || normStatus === 'error' || normStatus === 'denied';
    const resolvedExit =
      opts.exitCode !== undefined
        ? opts.exitCode
        : running
          ? null
          : failed
            ? 1
            : 0;
    const outputStr = opts.output ?? this.mirrorOutputs.get(blockId) ?? '';
    if (opts.output !== undefined) {
      this.mirrorOutputs.set(blockId, opts.output);
    }

    const prevList = this.mirrorBlocksByWorkspace()[key] ?? [];
    const existing = prevList.find((b) => b.block_id === blockId);

    // Choose next seq cleanly after any existing real or mirror blocks in matching sessions
    let nextSeq = existing?.seq ?? -1;
    if (nextSeq < 0) {
      let maxSeq = -1;
      for (const b of prevList) maxSeq = Math.max(maxSeq, b.seq);
      for (const s of this.sessions()) {
        if (s.node === nodeId && this.workspaceKey(s.node, s.cwd) === key) {
          for (const b of this.sessionBlocks(s.sessionId)()) {
            maxSeq = Math.max(maxSeq, b.seq);
          }
        }
      }
      nextSeq = maxSeq + 1;
    }

    const block: CommandBlock = {
      block_id: blockId,
      session_id: existing?.session_id ?? 'mirror',
      seq: nextSeq,
      command: opts.command || existing?.command || 'command',
      cwd,
      started_at_ms: existing?.started_at_ms ?? now,
      finished_at_ms: running ? null : (existing?.finished_at_ms ?? now),
      exit_code: resolvedExit,
      source: 'agent_mirror',
      agent_session_id: opts.agentSessionId ?? existing?.agent_session_id ?? null,
      output_bytes: new TextEncoder().encode(outputStr).length,
    };

    this.mirrorBlocksByWorkspace.update((prev) => {
      const list = prev[key] ?? [];
      const idx = list.findIndex((b) => b.block_id === blockId);
      const next = idx >= 0 ? list.map((b) => (b.block_id === blockId ? block : b)) : [...list, block];
      next.sort((a, b) => (a.seq !== b.seq ? a.seq - b.seq : a.started_at_ms - b.started_at_ms));
      return { ...prev, [key]: next };
    });

    return block;
  }

  blocksForSession(sessionId: string): CommandBlock[] {
    const real = this.sessionBlocks(sessionId)();
    const entry = this.get(sessionId);
    const pane = entry?.pane ?? this.paneBySessionId(sessionId);
    const node = entry?.node ?? pane?.node;
    const cwd = pane?.meta().shell_cwd || entry?.cwd || pane?.cwd;
    if (!node || !cwd || entry?.kind === 'agent_native') return real;
    const mirrors = this.mirrorBlocksByWorkspace()[this.workspaceKey(node, cwd)] ?? [];
    if (!mirrors.length) return real;
    const map = new Map<string, CommandBlock>();
    for (const b of real) map.set(b.block_id, b);
    let maxRealSeq = real.reduce((m, b) => Math.max(m, b.seq), -1);
    for (const m of mirrors) {
      if (!map.has(m.block_id)) {
        // Ensure mirror seq never collides with a real block seq on the same strip
        const seq = real.some((r) => r.seq === m.seq) ? ++maxRealSeq : m.seq;
        map.set(m.block_id, { ...m, session_id: sessionId, seq });
      }
    }
    return [...map.values()].sort((a, b) =>
      a.seq !== b.seq ? a.seq - b.seq : a.started_at_ms - b.started_at_ms,
    );
  }

  mirrorBlockForTool(
    nodeId: string,
    cwd: string,
    callId?: string,
    command?: string,
  ): CommandBlock | null {
    const key = this.workspaceKey(nodeId, cwd);
    const mirrors = this.mirrorBlocksByWorkspace()[key] ?? [];
    if (callId) {
      const byId = mirrors.find((b) => b.block_id === 'mirror-' + callId);
      if (byId) return byId;
    }
    if (command) {
      const byCmd = [...mirrors].reverse().find((b) => b.command.trim() === command.trim());
      if (byCmd) return byCmd;
    }
    // Also check real blocks in any live session for that workspace
    for (const s of this.sessions()) {
      if (s.node === nodeId && this.workspaceKey(s.node, s.cwd) === key) {
        const list = this.sessionBlocks(s.sessionId)();
        if (command) {
          const hit = [...list].reverse().find((b) => b.command.trim() === command.trim());
          if (hit) return hit;
        }
        if (list.length) return list[list.length - 1];
      }
    }
    return mirrors.at(-1) ?? null;
  }

  selectBlock(sessionId: string, blockId: string | null) {
    this.selectedBlockBySession.update((prev) => ({ ...prev, [sessionId]: blockId }));
    if (!blockId) return;
    const pane = this.paneBySessionId(sessionId);
    const grid = pane?.grid as unknown as {
      blocks?: () => { seq: number; prompt_row: number; output_start_row: number }[];
      scrollToRow?: (row: number) => void;
    } | null;
    if (!pane || !grid || typeof grid.scrollToRow !== 'function') return;
    const target = this.blocksForSession(sessionId).find((b) => b.block_id === blockId);
    if (!target) return;
    try {
      if (typeof grid.blocks === 'function') {
        const nativeBlocks = grid.blocks();
        const match = Array.isArray(nativeBlocks)
          ? nativeBlocks.find((nb) => nb.seq === target.seq)
          : null;
        if (match && typeof match.prompt_row === 'number') {
          grid.scrollToRow(match.prompt_row);
          pane.paint();
        }
      }
    } catch {
      /* Defensive: mocks or older native builds may not implement grid.blocks/scrollToRow */
    }
  }

  selectedBlock(sessionId: string): CommandBlock | null {
    const id = this.selectedBlockBySession()[sessionId];
    if (!id) return null;
    return this.blocksForSession(sessionId).find((b) => b.block_id === id) ?? null;
  }

  setGhostCommand(sessionId: string, command: string) {
    const clean = command.replace(/[\r\n]+/g, ' ').trim();
    this.ghostCommandBySession.update((prev) => ({ ...prev, [sessionId]: clean }));
  }

  ghostCommand(sessionId: string): string {
    return this.ghostCommandBySession()[sessionId] ?? '';
  }

  clearGhostCommand(sessionId: string) {
    this.ghostCommandBySession.update((prev) => {
      if (!(sessionId in prev)) return prev;
      const next = { ...prev };
      delete next[sessionId];
      return next;
    });
  }

  async queryBlockOutput(
    sessionId: string,
    block: CommandBlock,
    maxBytes = 16384,
  ): Promise<{ output: string; truncated: boolean }> {
    if (block.source === 'agent_mirror') {
      return { output: this.mirrorOutputs.get(block.block_id) ?? '', truncated: false };
    }
    const entry = this.get(sessionId);
    const pane = entry?.pane ?? this.paneBySessionId(sessionId);
    const node = entry?.node ?? pane?.node;
    if (!node) return { output: '', truncated: false };
    try {
      const reply = await this.w.studio.request(node, {
        op: 'pty.block_query',
        session_id: sessionId,
        block_id: block.block_id,
        max_bytes: maxBytes,
      });
      if (reply.op === 'pty.block_output') {
        return { output: reply.output, truncated: reply.truncated };
      }
    } catch {
      /* Fall back gracefully if older node does not implement pty.block_query */
    }
    return { output: '', truncated: false };
  }

  async pasteText(sessionId: string, text: string): Promise<void> {
    const clean = text.replace(/[\r\n]+$/g, '');
    if (!clean) return;
    const entry = this.get(sessionId);
    const pane = entry?.pane ?? this.paneBySessionId(sessionId);
    const node = entry?.node ?? pane?.node;
    if (!node) return;
    await this.w.studio.request(node, {
      op: 'pty.paste',
      session_id: sessionId,
      text: clean,
    });
  }

  async ensureSessionForWorkspace(
    nodeId: string,
    cwd: string,
    sshHostId?: string | null,
  ): Promise<Pane | null> {
    const targetKey = this.workspaceKey(nodeId, cwd);
    const normSsh = sshHostId ?? null;
    for (const s of this.sessions()) {
      if (s.exited || s.pane.closed()) continue;
      if (s.node !== nodeId || (s.sshHostId ?? null) !== normSsh) continue;
      const paneCwd = s.pane.meta().shell_cwd || s.cwd;
      if (this.workspaceKey(s.node, paneCwd) === targetKey || this.workspaceKey(s.node, s.cwd) === targetKey) {
        return s.pane;
      }
    }
    if (!this.w.studio.online().includes(nodeId)) return null;
    return this.w.studio.openSharedPty(nodeId, cwd, '', normSsh, {
      focusInStudio: false,
      focusInTerminal: false,
      skipTerminalTab: true,
    });
  }

  private nextStamp(): number {
    this.activationSeq = Math.max(Date.now(), this.activationSeq + 1);
    return this.activationSeq;
  }

  get(sessionId: string): TerminalSessionEntry | undefined {
    return this.entries().get(sessionId)?.();
  }

  paneBySessionId(sessionId: string): Pane | undefined {
    return this.get(sessionId)?.pane ?? this.w.studio.panes().find((p) => p.kind === 'pty' && p.sessionId === sessionId);
  }

  activeTab(): StudioTab | null {
    const id = this.activeTabId();
    const list = this.tabs();
    if (id) {
      const found = list.find((t) => t.id === id);
      if (found) return found;
    }
    return list[0] ?? null;
  }

  tabPanes(tab: StudioTab): Pane[] {
    return splitLeaves(tab.tree)
      .map((sid) => this.paneBySessionId(sid))
      .filter((p): p is Pane => !!p);
  }

  focusedPane(): Pane | null {
    const sid = this.focusedSessionId();
    if (sid) {
      const found = this.paneBySessionId(sid);
      if (found && !found.closed()) return found;
    }
    const tab = this.activeTab();
    if (tab) {
      const target = this.paneBySessionId(tab.focusedPaneId) ?? this.tabPanes(tab)[0] ?? null;
      if (target) return target;
    }
    return this.sessions().find((s) => !s.exited && !s.pane.closed())?.pane ?? null;
  }

  activePaneCount(): number {
    const tab = this.activeTab();
    if (!tab) return 0;
    return splitLeaves(tab.tree).length;
  }

  registerPane(
    pane: Pane,
    info?: Partial<PtySessionInfo>,
    opts?: { skipTab?: boolean; focusInTerminal?: boolean },
  ): TerminalSessionEntry {
    const sid = pane.sessionId;
    const existing = this.get(sid);
    const entry: TerminalSessionEntry = {
      sessionId: sid,
      node: pane.node,
      cwd: info?.cwd ?? pane.cwd,
      sshHostId: info?.ssh_host_id !== undefined ? info.ssh_host_id ?? null : (pane.sshHostId ?? null),
      title: info?.title ?? pane.title(),
      kind: info?.kind ?? pane.ptyKind ?? 'shell',
      ownerAgentSessionId:
        info?.owner_agent_session_id !== undefined
          ? info.owner_agent_session_id ?? null
          : (pane.ownerAgentSessionId ?? null),
      shellIntegration: info?.shell_integration ?? pane.shellIntegration ?? 'osc133',
      pinned: info?.pinned ?? pane.ptyPinned ?? false,
      createdAt: info?.created_at_ms ?? pane.createdAt,
      exited: info?.exited ?? !!pane.closed(),
      exitCode: info?.exit_code !== undefined ? info.exit_code ?? null : (existing?.exitCode ?? null),
      pane,
    };

    pane.ptyKind = entry.kind;
    pane.ownerAgentSessionId = entry.ownerAgentSessionId;
    pane.shellIntegration = entry.shellIntegration;
    pane.ptyPinned = entry.pinned;

    if (existing) {
      if (existing.pane !== pane && existing.pane.standalonePty) {
        existing.pane.cancelOutput();
        existing.pane.disposeGrid();
      }
      const keys = Object.keys(entry) as (keyof TerminalSessionEntry)[];
      if (keys.some((key) => existing[key] !== entry[key])) this.entries().get(sid)!.set(entry);
    } else {
      this.entries.update((prev) => new Map(prev).set(sid, signal(entry)));
    }

    if (!entry.exited && !opts?.skipTab) {
      const hasTab = this.tabs().some((tab) => treeContains(tab.tree, sid));
      if (!hasTab) {
        const tab: StudioTab = {
          id: uuid(),
          customTitle: null,
          pinned: entry.pinned,
          tree: { kind: 'leaf', paneId: sid },
          focusedPaneId: sid,
          zoomedPaneId: null,
          lastActiveAt: this.nextStamp(),
        };
        this.tabs.update((list) => [...list, tab]);
        if (opts?.focusInTerminal || !this.activeTabId() || this.w.appMode() === 'terminal') {
          this.activeTabId.set(tab.id);
          this.focusedSessionId.set(sid);
        }
        if (pane.standalonePty) {
          this.loadedModes.add(pane.mode);
          this.scheduleSave(pane.mode, true);
        }
      } else if (opts?.focusInTerminal) {
        this.focusPane(pane);
      }
    }

    return entry;
  }

  ensureVisibleSession() {
    for (const p of this.w.studio.panes()) {
      if (p.kind === 'pty' && !p.closed() && p.grid && !this.entries().has(p.sessionId)) {
        this.registerPane(p);
      }
    }
    const studioFocused = this.w.studio.focused();
    if (studioFocused && studioFocused.kind === 'pty' && !studioFocused.closed()) {
      const tab = this.tabs().find((t) => treeContains(t.tree, studioFocused.sessionId));
      if (tab) {
        this.activeTabId.set(tab.id);
        this.focusedSessionId.set(studioFocused.sessionId);
        this.tabs.update((list) =>
          list.map((t) =>
            t.id === tab.id
              ? { ...t, focusedPaneId: studioFocused.sessionId, lastActiveAt: this.nextStamp() }
              : t,
          ),
        );
        return;
      }
    }
    if (!this.activeTab() && this.tabs().length > 0) {
      this.activateTab(this.tabs()[0].id);
    }
  }

  focusPane(pane: Pane) {
    pane.unreadOutput.set(false);
    const sid = pane.sessionId;
    this.focusedSessionId.set(sid);
    const existingTab = this.tabs().find((t) => treeContains(t.tree, sid));
    if (existingTab) {
      const stamp = this.nextStamp();
      this.tabs.update((list) =>
        list.map((t) =>
          t.id === existingTab.id ? { ...t, focusedPaneId: sid, lastActiveAt: stamp } : t,
        ),
      );
      this.activeTabId.set(existingTab.id);
    }
    if (this.w.studio.panes().includes(pane)) {
      this.w.studio.focused.set(pane);
    }
    this.w.studio.selectedNode.set(pane.node);
    if (pane.standalonePty) this.scheduleSave(pane.mode);
  }

  activateTab(tabId: string) {
    const tab = this.tabs().find((t) => t.id === tabId);
    if (!tab) return;
    const stamp = this.nextStamp();
    this.tabs.update((list) =>
      list.map((t) => (t.id === tabId ? { ...t, lastActiveAt: stamp } : t)),
    );
    this.activeTabId.set(tabId);
    const target = this.paneBySessionId(tab.focusedPaneId) ?? this.tabPanes(tab)[0] ?? null;
    if (target) {
      target.unreadOutput.set(false);
      this.focusedSessionId.set(target.sessionId);
      if (this.w.studio.panes().includes(target)) {
        this.w.studio.focused.set(target);
      }
      this.w.studio.selectedNode.set(target.node);
      if (target.standalonePty) this.scheduleSave(target.mode, true);
    }
  }

  updateSplitRatio(splitId: string, ratio: number) {
    const active = this.activeTab();
    if (!active) return;
    this.tabs.update((list) =>
      list.map((t) =>
        t.id === active.id ? { ...t, tree: updateRatioInTree(t.tree, splitId, ratio) } : t,
      ),
    );
    this.saveAllLoadedModes(false);
  }

  /**
   * Detach a pane from Daily Terminal tabs WITHOUT closing its PTY session.
   */
  detachPane(sessionId: string) {
    const detachedPane = this.paneBySessionId(sessionId);
    const nextTabs: StudioTab[] = [];
    for (const tab of this.tabs()) {
      const pruned = pruneLeaf(tab.tree, sessionId);
      if (!pruned) continue;
      const leaves = splitLeaves(pruned);
      nextTabs.push({
        ...tab,
        tree: pruned,
        focusedPaneId: leaves.includes(tab.focusedPaneId) ? tab.focusedPaneId : leaves[0],
        zoomedPaneId:
          pruned.kind === 'leaf' || tab.zoomedPaneId === sessionId ? null : tab.zoomedPaneId,
      });
    }
    this.tabs.set(nextTabs);
    if (!nextTabs.some((t) => t.id === this.activeTabId())) {
      const mru = [...nextTabs].sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0] ?? null;
      this.activeTabId.set(mru?.id ?? null);
    }
    if (this.focusedSessionId() === sessionId) {
      const active = this.activeTab();
      const nextSid = active ? active.focusedPaneId : null;
      this.focusedSessionId.set(nextSid);
    }
    if (detachedPane?.standalonePty) {
      this.scheduleSave(detachedPane.mode, true);
    }
  }

  markClosed(sessionId: string, exitCode: number | null = null) {
    this.pendingSessions.delete(sessionId);
    this.entries().get(sessionId)?.update((item) => ({ ...item, exited: true, exitCode }));
    this.detachPane(sessionId);
  }

  closePane(sessionId: string, force = false) {
    const pane = this.paneBySessionId(sessionId);
    if (!pane) {
      this.detachPane(sessionId);
      return;
    }
    if (pane.closed()) {
      this.detachPane(sessionId);
      return;
    }
    this.w.studio.end(pane, force);
  }

  closeFocusedPane() {
    const pane = this.focusedPane();
    if (pane) this.closePane(pane.sessionId);
  }

  closeTab(tabId: string, force = false) {
    const tab = this.tabs().find((t) => t.id === tabId);
    if (!tab) return;
    const panes = this.tabPanes(tab);
    const performClose = () => {
      for (const pane of panes) {
        if (!pane.closed()) {
          this.w.studio.end(pane, true);
        }
      }
      this.tabs.update((list) => list.filter((t) => t.id !== tabId));
      if (this.activeTabId() === tabId) {
        const remaining = [...this.tabs()].sort((a, b) => b.lastActiveAt - a.lastActiveAt);
        const next = remaining[0] ?? null;
        this.activeTabId.set(next?.id ?? null);
        this.focusedSessionId.set(next?.focusedPaneId ?? null);
      }
      this.saveAllLoadedModes(true);
    };
    if (!force) {
      const livePtys = panes.filter(
        (p) => p.kind === 'pty' && !p.closed() && this.w.studio.online().includes(p.node),
      );
      if (livePtys.length > 0) {
        void (async () => {
          for (const p of livePtys) {
            try {
              const reply = await this.w.studio.request(p.node, {
                op: 'pty.foreground_query',
                session_id: p.sessionId,
              });
              if (reply.op === 'pty.foreground_state' && reply.foreground_program) {
                this.w.studio.closeGuard.set({
                  pane: p,
                  program: reply.foreground_program,
                  closeTerminalTabId: tabId,
                });
                return;
              }
            } catch {
              /* ignore foreground query failure */
            }
          }
          performClose();
        })();
        return;
      }
    }
    performClose();
  }

  async openNewLocalTab(): Promise<Pane | null> {
    const focused = this.focusedPane();
    const localNode = this.w.nodes.find((n) => n.node_id === 'local');
    let targetNode = localNode;
    let cwd = localNode?.allowed_roots[0] ?? '';

    if (focused && !focused.sshHostId && this.w.studio.online().includes(focused.node)) {
      const fn = this.w.nodes.find((n) => n.node_id === focused.node);
      if (fn && (fn.node_id === 'local' || !localNode)) {
        targetNode = fn;
        cwd = this.w.studio.inheritedCwd(focused);
      }
    }
    if (!targetNode) {
      targetNode =
        this.w.nodes.find((n) => !n.is_cloud_workspace) ??
        this.w.nodes[0];
      cwd = targetNode?.allowed_roots[0] ?? '';
    }
    if (!targetNode || !cwd) return null;
    return this.openTab(targetNode.node_id, cwd, null);
  }

  async openTab(nodeId: string, cwd: string, sshHostId?: string | null): Promise<Pane> {
    const pane = await this.w.studio.openSharedPty(nodeId, cwd, '', sshHostId ?? null, {
      focusInStudio: false,
      focusInTerminal: true,
    });
    return pane;
  }

  async splitFocused(axis: SplitAxis = 'horizontal'): Promise<Pane | null> {
    const source = this.focusedPane();
    if (!source) return this.openNewLocalTab();
    const cwd = this.w.studio.inheritedCwd(source);
    const pane = await this.w.studio.openSharedPty(
      source.node,
      cwd,
      '',
      source.sshHostId ?? null,
      { focusInStudio: false, skipTerminalTab: true },
    );
    const hostTab =
      this.tabs().find((t) => treeContains(t.tree, source.sessionId)) ?? this.activeTab();
    if (hostTab) {
      const nextTree = splitLeaf(hostTab.tree, source.sessionId, pane.sessionId, axis);
      const stamp = this.nextStamp();
      this.tabs.update((list) =>
        list.map((t) =>
          t.id === hostTab.id
            ? {
                ...t,
                tree: nextTree,
                focusedPaneId: pane.sessionId,
                zoomedPaneId: null,
                lastActiveAt: stamp,
              }
            : t,
        ),
      );
      this.activeTabId.set(hostTab.id);
      this.focusedSessionId.set(pane.sessionId);
      if (this.w.studio.panes().includes(pane)) {
        this.w.studio.focused.set(pane);
      }
      if (pane.standalonePty) {
        this.loadedModes.add(pane.mode);
        this.scheduleSave(pane.mode, true);
      }
    } else {
      this.registerPane(pane, undefined, { focusInTerminal: true });
    }
    return pane;
  }

  async setMeta(sessionId: string, patch: { title?: string; pinned?: boolean }) {
    const entry = this.get(sessionId);
    if (!entry) return;
    if (patch.title !== undefined) {
      entry.pane.renamed = true;
      entry.pane.title.set(patch.title);
    }
    if (patch.pinned !== undefined) {
      entry.pane.ptyPinned = patch.pinned;
      this.tabs.update((list) =>
        list.map((t) => (treeContains(t.tree, sessionId) ? { ...t, pinned: patch.pinned! } : t)),
      );
    }
    this.entries().get(sessionId)?.update((item) => ({ ...item, ...patch }));
    if (entry.pane.standalonePty) {
      this.scheduleSave(entry.pane.mode, true);
    }
    const payload: Record<string, unknown> = { op: 'pty.set_meta', session_id: sessionId };
    if (patch.title !== undefined) payload.title = patch.title;
    if (patch.pinned !== undefined) payload.pinned = patch.pinned;
    try {
      await this.w.studio.request(entry.node, payload);
    } catch {
      /* Older nodes may not support pty.set_meta */
    }
  }

  private upsertFromWire(nodeId: string, info: PtySessionInfo) {
    const existingPane =
      this.paneBySessionId(info.session_id) ??
      this.w.studio.panes().find((p) => p.node === nodeId && p.sessionId === info.session_id);
    if (existingPane) {
      if (info.title && !existingPane.renamed) existingPane.title.set(info.title);
      this.registerPane(existingPane, info);
      if (info.exited && !existingPane.closed()) {
        existingPane.finish('Exit ' + (info.exit_code ?? 'unknown'));
        this.markClosed(info.session_id, info.exit_code ?? null);
        if (existingPane.standalonePty) {
          existingPane.cancelOutput();
          existingPane.disposeGrid();
        }
      }
      return;
    }
    if (info.exited) return;
    const hostLabel = info.ssh_host_id ? this.w.studio.sshHostLabel(nodeId, info.ssh_host_id) : '';
    const displayName =
      info.kind === 'agent_native'
        ? info.title || 'Agent'
        : info.ssh_host_id
          ? `SSH ${hostLabel}`
          : 'Terminal';
    const pane = new Pane(info.session_id, nodeId, info.cwd, displayName, 'pty', {
      sshHostId: info.ssh_host_id ?? null,
      title: info.title || displayName,
      createdAt: info.created_at_ms,
    });
    pane.ptyKind = info.kind;
    pane.ownerAgentSessionId = info.owner_agent_session_id ?? null;
    pane.shellIntegration = info.shell_integration;
    pane.ptyPinned = info.pinned;
    if (info.kind === 'shell') {
      pane.standalonePty = true;
      pane.changed = () => this.scheduleSave(pane.mode);
      this.registerPane(pane, info);
      this.w.studio.snapshot(pane);
    } else {
      this.w.studio.attachHydratedPty(pane, info);
    }
  }

  async syncFromNode(nodeId: string) {
    if (!this.w.studio.online().includes(nodeId)) return;
    try {
      const reply = await this.w.studio.request(nodeId, { op: 'pty.list' });
      if (reply.op === 'pty.entries' && Array.isArray(reply.sessions)) {
        for (const info of reply.sessions) {
          this.upsertFromWire(nodeId, info);
        }
      }
    } catch {
      /* Older nodes return unknown-op error; fall back gracefully. */
    }
    await this.restoreSavedTabsForNode(nodeId);
  }

  handleSessionUpdated(nodeId: string, info: PtySessionInfo) {
    if (info.exited) {
      this.pendingSessions.delete(info.session_id);
      this.upsertFromWire(nodeId, info);
      return;
    }
    this.pendingSessions.set(info.session_id, { nodeId, info });
    this.scheduleUpdates();
  }

  reset(mode: Mode) {
    this.resetting = true;
    try {
      const pendingTimer = this.saveTimers.get(mode);
      if (pendingTimer !== undefined) {
        clearTimeout(pendingTimer);
        this.saveTimers.delete(mode);
      }
      this.loadedModes.delete(mode);
      this.restoringModes.delete(mode);
      this.savedCache.delete(mode);
      for (const nodeId of [...this.restoredNodes]) {
        if ((nodeId === 'local') === (mode === 'Local')) this.restoredNodes.delete(nodeId);
      }
      for (const nodeId of [...this.restoringNodes]) {
        if ((nodeId === 'local') === (mode === 'Local')) this.restoringNodes.delete(nodeId);
      }
      for (const [id, { nodeId }] of this.pendingSessions) {
        if ((nodeId === 'local') === (mode === 'Local')) this.pendingSessions.delete(id);
      }
      const removedSessions = this.sessions().filter((s) => (s.node === 'local') === (mode === 'Local'));
      if (!removedSessions.length) return;
      const next = new Map(this.entries());
      for (const sess of removedSessions) {
        const sid = sess.sessionId;
        next.delete(sid);
        this.blocks.delete(sid);
        this.pendingBlocks.delete(sid);
        this.detachPane(sid);
        if (sess.pane.standalonePty) {
          sess.pane.cancelOutput();
          sess.pane.disposeGrid();
        }
      }
      this.entries.set(next);
    } finally {
      this.resetting = false;
    }
  }
}
