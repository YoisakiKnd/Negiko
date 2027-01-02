import {
  Resident,
  mergeBotRecords,
  newBot,
  recordBotMessageCount,
  type BotSpec,
  type RecordBot,
} from './resident';
import { inside } from './sessions';
import { Studio } from './studio';
import { TerminalPool } from './terminalPool';
import { cleanup, signal, Storage, UrlScheme, host, platform } from 'nsh';
import { windowState } from 'nsh/desktop';
import * as Native from 'negiko-native';
import { Hub, Transport, hubOrigin, type Dial } from './Transport';
import {
  type AccountUsage,
  type ActivePortInfo,
  type AgentStateInfo,
  type Block,
  type BotRoom,
  type Frame,
  type Choice,
  type LocalInfo,
  type MissionBoard,
  type MobileState,
  type Mode,
  type NativeAgentCatalogEntry,
  type NegikoSettings,
  type PendingApprovalSummary,
  type Policy,
  type Provider,
  type Session,
  type SshAuthPrompt,
  type TokenSavingsSnapshot,
  type User,
  type VoiceConfig,
  type WorkspaceNotice,
} from './types';
import {
  decryptEnvelope,
  encryptEnvelope,
  loadHubMobileCreds,
  loadOrCreateIdentity,
  loadPairedCredential,
  saveHubMobileCreds,
  savePairedCredential,
  signApproval,
  type PairedMacCredential,
} from './mobile/mobileCrypto';

export type InspectorTab = 'Files' | 'Git & Worktrees' | 'Artifacts' | 'Monitor' | 'Recipes';
export type AppMode = 'ai' | 'terminal';
export type TerminalStartupMode = 'last' | 'ai' | 'terminal';
export type TerminalCursorStyle = 'block' | 'bar' | 'underline';
export type TerminalPrefs = {
  fontFamily: string;
  fontSize: number;
  ligatures: boolean;
  cursorStyle: TerminalCursorStyle;
  cursorBlink: boolean;
  scrollbackLines: number;
  startupMode: TerminalStartupMode;
};
export const DEFAULT_TERMINAL_PREFS: TerminalPrefs = {
  fontFamily: 'Maple Mono NF CN',
  fontSize: 13,
  ligatures: true,
  cursorStyle: 'block',
  cursorBlink: true,
  scrollbackLines: 10000,
  startupMode: 'last',
};
export type SettingsCategory =
  | 'General'
  | 'Terminal'
  | 'Chat & Studio'
  | 'Appearance'
  | 'Keybindings'
  | 'Bots'
  | 'Providers'
  | 'Skills & MCP'
  | 'AI Quota'
  | 'Nodes & CLI'
  | 'Token Saver'
  | 'BrowserUse'
  | 'ComputerUse'
  | 'Prompts & Skills'
  | 'Memory'
  | 'Search & Cron'
  | 'Channels'
  | 'Voice'
  | 'Secrets'
  | 'Network'
  | 'Account'
  | 'Data & Backup'
  | 'About'
  // Legacy aliases preserved for backward compatibility
  | 'Nodes'
  | 'CLI & Recipes'
  | 'Secrets & Data'
  | 'Admin';

export const DEFAULT_V7_SETTINGS: NegikoSettings = {
  general: {
    tool_model: null,
    vision_enabled: false,
    vision_model: null,
    default_harness: 'codex',
    startup_view: 'last',
    keep_awake: false,
  },
  chat: {
    send_key: 'enter',
    fold_thinking: true,
    tool_expand: 'commands_only',
    copy_on_select: false,
    auto_compact_pct: 80,
    inflight_behavior: 'follow_up',
    default_shell: '',
    cursor_blink: true,
    confirm_close_terminal: true,
  },
  toksave: {
    enabled: true,
    cli_folding: true,
    ansi_scrub: true,
    read_dedup: true,
    skeleton_lines: 250,
    strip_lockfile_diffs: true,
    lazy_tool_schema: true,
    prompt_cache_pin: true,
    tool_token_budget: 4000,
  },
  memory: {
    enabled: true,
    auto_inject: true,
  },
  web_search: {
    engine: 'duckduckgo',
    secret_name: null,
    endpoint: null,
  },
  proxy: {
    http_proxy: '',
    socks5_proxy: '',
    no_proxy: '127.0.0.1, localhost, ::1, *.local',
    scope_llm: true,
    scope_search: true,
    scope_mcp: true,
  },
  terminal: {
    shell_integration: true,
  },
};

export type KeybindingEntry = {
  id: string;
  labelKey: import('./i18n').MessageKey;
  defaultCombo: string;
};

export const DEFAULT_KEYBINDINGS: KeybindingEntry[] = [
  { id: 'switch_app_mode', labelKey: 'keys.switchAppMode', defaultCombo: '⌘⇧E' },
  { id: 'command_palette', labelKey: 'keys.cmdPalette', defaultCombo: '⌘P' },
  { id: 'open_settings', labelKey: 'keys.openSettings', defaultCombo: '⌘,' },
  { id: 'global_search', labelKey: 'keys.globalSearch', defaultCombo: '⌘⇧F' },
  { id: 'new_terminal', labelKey: 'keys.newTerminal', defaultCombo: '⌘T' },
  { id: 'split_right', labelKey: 'keys.splitRight', defaultCombo: '⌘D' },
  { id: 'split_down', labelKey: 'keys.splitDown', defaultCombo: '⌘⇧D' },
  { id: 'zoom_pane', labelKey: 'keys.zoomPane', defaultCombo: '⌘⌥Z' },
  { id: 'toggle_sidebar', labelKey: 'keys.toggleSidebar', defaultCombo: '⌘B' },
  { id: 'toggle_inspector', labelKey: 'keys.toggleInspector', defaultCombo: '⌘J' },
  { id: 'mission_board', labelKey: 'keys.missionBoard', defaultCombo: '⌘⇧M' },
];

export function normalizeSettingsCategory(cat: SettingsCategory): SettingsCategory {
  if (cat === 'Prompts & Skills') return 'Skills & MCP';
  if (cat === 'Nodes' || cat === 'CLI & Recipes') return 'Nodes & CLI';
  if (cat === 'Secrets & Data' || cat === 'Admin') return 'Account';
  return cat;
}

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
  callId?: string;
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
  ttftMs?: number;
  tokensPerSec?: number;
  savedTokens?: number;
  usage?: import('./types').Usage | null;
  recalledMemories?: import('./types').MemoryItem[];
  memoryUpdated?: boolean;
};
export type Draft = Detail & { reason: string; text: string; since?: number; model: string; firstTokenAt?: number };
type Command =
  | 'new-acp'
  | 'new-pty'
  | 'new-pin'
  | 'new-ssh'
  | 'new-bot'
  | 'open-launcher'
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

export class Workspace {
  uiActive() {
    const win = windowState();
    return !this.settings() && (!win || (win.focused && win.visible && !win.minimized));
  }
  readonly appMode = signal<AppMode>('ai');
  readonly view = signal<'Bot' | 'Studio'>('Bot');
  readonly terminalPrefs = signal<TerminalPrefs>({ ...DEFAULT_TERMINAL_PREFS });
  readonly agentStates = signal<(AgentStateInfo & { nodeId: string })[]>([]);
  readonly nativeCatalog = signal<Record<string, NativeAgentCatalogEntry[]>>({});
  readonly nativeCatalogSupported = signal<Record<string, boolean>>({});
  readonly settings = signal<SettingsCategory | null>(null);
  readonly commandPalette = signal(false);
  readonly globalSearchOpen = signal(false);
  readonly sidebarVisible = signal(true);
  readonly studioInspector = signal(false);
  readonly studioInspectorTouched = signal(false);
  readonly botSoulDrawerOpen = signal(false);
  readonly inspectorTab = signal<InspectorTab>('Files');
  readonly monitorAlertsEnabled = signal(true);
  readonly monitorAlertThreshold = signal(90);
  readonly notifications = signal<WorkspaceNotice[]>([]);
  readonly v7Settings = signal<NegikoSettings>(
    JSON.parse(JSON.stringify(DEFAULT_V7_SETTINGS)) as NegikoSettings,
  );
  readonly keybindings = signal<Record<string, string>>({});
  readonly pinnedBotIds = signal<string[]>([]);
  readonly botRooms = signal<BotRoom[]>([]);
  readonly activeRoom = signal<BotRoom | null>(null);
  readonly activePorts = signal<ActivePortInfo[]>([]);
  readonly activeArtifactId = signal<string | null>(null);
  readonly botArtifactsOpen = signal(false);
  readonly terminalAssistantOpen = signal(false);
  readonly quakeTerminalOpen = signal(false);
  readonly terminalDrawerOpen = signal(false);
  readonly terminalDrawerSessionId = signal<string | null>(null);
  readonly studioMissionMode = signal(false);
  readonly missions = signal<MissionBoard[]>([]);
  readonly activeMissionId = signal<string | null>(null);
  readonly livePreviewMode = signal<'artifacts' | 'live'>('artifacts');
  readonly livePreviewUrl = signal('');
  readonly voiceConfig = signal<VoiceConfig | null>(null);
  readonly mobilePreview = signal(false);
  readonly mobileTab = signal<'inbox' | 'bots' | 'studio' | 'nodes'>('inbox');
  readonly mobileBotOpen = signal(false);
  readonly mobileStudioPaneId = signal<string | null>(null);
  readonly mobileTargetNodeId = signal<string | null>(null);
  readonly mobileState = signal<MobileState | null>(null);
  readonly mobileApprovals = signal<PendingApprovalSummary[]>([]);
  readonly pairedMobileCred = signal<PairedMacCredential | null>(null);
  private readonly commandListeners = new Set<(command: Command) => void>();
  onCommand(listener: (command: Command) => void) {
    this.commandListeners.add(listener);
    cleanup(() => this.commandListeners.delete(listener));
  }
  dispatchCommand(command: Command) {
    // Palette/menu commands can switch views first. Deliver once, after mount,
    // never replay the previous command on a later tab or focus change.
    queueMicrotask(() => {
      for (const listener of this.commandListeners) listener(command);
    });
  }
  setAppMode(mode: AppMode) {
    this.appMode.set(mode);
    void Storage.setItem('negiko.app.mode', mode);
    if (mode === 'terminal') {
      this.terminalPool.ensureVisibleSession();
    }
  }
  toggleAppMode() {
    this.setAppMode(this.appMode() === 'terminal' ? 'ai' : 'terminal');
  }
  setAiView(next: 'Bot' | 'Studio') {
    this.view.set(next);
    void Storage.setItem('negiko.ai.view', next);
  }
  updateTerminalPrefs(patch: Partial<TerminalPrefs>) {
    const next: TerminalPrefs = { ...this.terminalPrefs(), ...patch };
    this.terminalPrefs.set(next);
    void Storage.setItem('negiko.terminal.prefs', JSON.stringify(next));
  }
  upsertAgentState(nodeId: string, info: AgentStateInfo) {
    const entry = { ...info, nodeId };
    this.agentStates.update((list) => {
      const matches = (a: typeof entry) => a.nodeId === nodeId && a.agent_session_id === info.agent_session_id;
      if (!list.some(matches)) return [...list, entry];
      return list.map((a) => matches(a) && a.updated_at_ms <= info.updated_at_ms ? entry : a);
    });
  }
  async refreshAgentStates(nodeId: string) {
    if (this.closed || !this.studio.online().includes(nodeId)) return;
    try {
      const r = await this.studio.request(nodeId, { op: 'agent.state_list' });
      if (!this.closed && r.op === 'agent.states' && Array.isArray(r.agents)) {
        for (const info of r.agents) this.upsertAgentState(nodeId, info);
      }
    } catch {
      /* Older nodes may not support agent.state_list */
    }
  }
  async refreshNativeCatalog(nodeId: string) {
    if (this.closed || !this.studio.online().includes(nodeId)) return;
    if (this.nodes.find((n) => n.node_id === nodeId)?.is_cloud_workspace) return;
    try {
      const r = await this.studio.request(nodeId, { op: 'agent.native_catalog' });
      if (!this.closed && r.op === 'agent.native_catalog_state' && Array.isArray(r.agents)) {
        this.nativeCatalog.update((prev) => ({ ...prev, [nodeId]: r.agents }));
        this.nativeCatalogSupported.update((prev) => ({ ...prev, [nodeId]: true }));
      }
    } catch {
      if (!this.closed) {
        this.nativeCatalogSupported.update((prev) => ({ ...prev, [nodeId]: false }));
      }
    }
  }
  toggleInspector() {
    this.studioInspectorTouched.set(true);
    this.studioInspector.set(!this.studioInspector());
  }
  openInspectorTab(tab: InspectorTab) {
    this.setAppMode('ai');
    this.setAiView('Studio');
    this.inspectorTab.set(tab);
    this.studioInspectorTouched.set(true);
    this.studioInspector.set(true);
  }
  toggleTerminalAssistant() {
    this.terminalAssistantOpen.set(!this.terminalAssistantOpen());
  }
  toggleQuakeTerminal() {
    const next = !this.quakeTerminalOpen();
    this.quakeTerminalOpen.set(next);
    if (!next) return;
    this.terminalPool.ensureVisibleSession();
    if (!this.terminalPool.focusedPane()) {
      void this.terminalPool.openNewLocalTab().catch(this.studio.fail);
    }
  }
  openTerminalDrawer(
    nodeId: string,
    cwd: string,
    sshHostId?: string | null,
    selectBlockId?: string | null,
  ) {
    this.terminalDrawerOpen.set(true);
    void this.terminalPool
      .ensureSessionForWorkspace(nodeId, cwd, sshHostId ?? null)
      .then((pane) => {
        if (!pane) return;
        this.terminalDrawerSessionId.set(pane.sessionId);
        if (selectBlockId) {
          this.terminalPool.selectBlock(pane.sessionId, selectBlockId);
        }
      })
      .catch(this.studio.fail);
  }
  toggleTerminalDrawer(nodeId?: string, cwd?: string, sshHostId?: string | null) {
    if (this.terminalDrawerOpen()) {
      this.terminalDrawerOpen.set(false);
      return;
    }
    let targetNode = nodeId;
    let targetCwd = cwd;
    let targetSsh = sshHostId ?? null;
    if (!targetNode || !targetCwd) {
      if (this.view() === 'Studio' && this.studio.focused()) {
        const fp = this.studio.focused()!;
        targetNode = fp.node;
        targetCwd = this.studio.inheritedCwd(fp);
        targetSsh = fp.sshHostId ?? null;
      } else if (this.selected()) {
        const b = this.selected()!.spec();
        targetNode = b.node_id;
        targetCwd = b.workspace_dir;
        targetSsh = b.ssh_host_id ?? null;
      } else {
        const firstNode = this.nodes.find((n) => n.online) ?? this.nodes[0];
        targetNode = firstNode?.node_id;
        targetCwd = firstNode?.allowed_roots[0];
      }
    }
    if (targetNode && targetCwd) {
      this.openTerminalDrawer(targetNode, targetCwd, targetSsh);
    } else {
      this.terminalDrawerOpen.set(true);
    }
  }
  async decideNativeAgent(agentSessionId: string, allow: boolean) {
    // Never route an approval to whichever machine happens to be selected.
    const matches = this.agentStates().filter((a) => a.agent_session_id === agentSessionId);
    if (matches.length !== 1 || matches[0].state !== 'waiting_approval') throw Error('No unique pending approval');
    const { nodeId } = matches[0];
    if (nodeId !== 'local' || !this.hasLocalHost() || this.needsMobileSignature()) {
      return this.mobileDecision('native_agent', agentSessionId, agentSessionId, allow ? 'allow_once' : 'deny', nodeId);
    }
    const reply = await this.studio.request(nodeId, {
      op: 'agent.native_decide',
      agent_session_id: agentSessionId,
      allow,
    });
    if (reply.op !== 'ack') throw Error('Unexpected native decision response');
  }
  toggleMissionBoard() {
    this.setAppMode('ai');
    this.setAiView('Studio');
    this.studioMissionMode.set(!this.studioMissionMode());
  }
  upsertMission(mission: MissionBoard) {
    this.missions.update((list) => {
      const idx = list.findIndex((m) => m.id === mission.id);
      if (idx >= 0) return list.map((m) => (m.id === mission.id ? mission : m));
      return [mission, ...list];
    });
    if (!this.activeMissionId()) this.activeMissionId.set(mission.id);
  }
  openLivePreview(url: string) {
    this.livePreviewUrl.set(url);
    this.livePreviewMode.set('live');
    this.studioMissionMode.set(false);
    this.openInspectorTab('Artifacts');
  }
  insertPromptSnippet(snippet: string): boolean {
    const clean = snippet.trim();
    if (!clean) return false;
    const focused = this.studio.focused();
    if (this.view() === 'Studio' && focused && focused.kind === 'acp') {
      const prev = focused.input();
      focused.input.set(prev ? `${prev}\n${clean}` : clean);
      return true;
    }
    const anyAcp = this.studio.panes().find((p) => p.kind === 'acp' && !p.closed());
    if (this.view() === 'Studio' && anyAcp) {
      const prev = anyAcp.input();
      anyAcp.input.set(prev ? `${prev}\n${clean}` : clean);
      this.studio.focus(anyAcp);
      return true;
    }
    const bot = this.selected() ?? this.bots()[0] ?? null;
    if (bot) {
      const prev = bot.prompt();
      bot.prompt.set(prev ? `${prev}\n${clean}` : clean);
      return true;
    }
    return false;
  }
  pendingApprovalsCount(): number {
    let count = this.mobileApprovals().length;
    if (this.sshAuthPrompt()) count += 1;
    for (const p of this.studio.panes()) count += p.pending.length;
    for (const b of this.bots()) if (b.approval()) count += 1;
    const pending = new Set(this.mobileApprovals().map((item) => item.request_id));
    for (const a of this.agentStates()) {
      if (a.state === 'waiting_approval' && !pending.has(a.agent_session_id)) count += 1;
    }
    return count;
  }
  private collectRunningAgents(): { id: string; label: string }[] {
    const activeStates = new Set(['starting', 'working', 'waiting_approval']);
    const seen = new Set<string>();
    const out: { id: string; label: string }[] = [];
    const formatAgent = (name: string) => {
      const lower = name.toLowerCase();
      if (lower === 'claude' || lower === 'claude-code') return 'Claude Code';
      if (lower === 'codex') return 'Codex';
      if (lower === 'pi') return 'Pi';
      if (lower === 'agy') return 'Antigravity';
      return name;
    };
    for (const info of this.agentStates()) {
      if (activeStates.has(info.state) && !seen.has(info.agent_session_id)) {
        seen.add(info.agent_session_id);
        out.push({ id: info.agent_session_id, label: formatAgent(info.agent) });
      }
    }
    for (const b of this.bots()) {
      if (b.running()) {
        const key = 'bot-' + b.spec().id;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({ id: key, label: b.spec().name });
        }
      }
    }
    for (const p of this.studio.panes()) {
      if (p.kind === 'acp' && p.running()) {
        if (!seen.has(p.id) && !seen.has(p.sessionId)) {
          seen.add(p.sessionId);
          out.push({ id: p.sessionId, label: formatAgent(p.name) });
        }
      }
    }
    for (const m of this.missions()) {
      for (const task of m.tasks) {
        if (task.status === 'running' || task.status === 'verifying') {
          const key = task.session_id ?? 'mission-' + task.id;
          if (!seen.has(key)) {
            seen.add(key);
            out.push({ id: key, label: formatAgent(task.agent) });
          }
        }
      }
    }
    return out;
  }
  runningAgentsCount(): number {
    return this.collectRunningAgents().length;
  }
  runningAgentLabel(): string {
    const list = this.collectRunningAgents();
    if (!list.length) return '';
    return list.length === 1 ? list[0].label : `${list[0].label} +${list.length - 1}`;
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
  openSettings(category?: SettingsCategory) {
    this.settings.set(
      category ?? (this.mode() === 'Local' || this.account() ? 'Providers' : 'Account'),
    );
    void this.refreshTokenSavings();
    void this.loadV7Settings();
  }
  activeNodeId(): string | null {
    const localOnline = this.local.nodes().find((n) => n.online);
    if (this.mode() === 'Local') return localOnline?.node_id ?? null;
    return this.cloud.nodes().find((n) => n.online)?.node_id ?? localOnline?.node_id ?? null;
  }
  async requestNode(payload: object) {
    const nodeId = this.activeNodeId();
    if (!nodeId) throw Error('No online node available');
    return this.studio.request(nodeId, payload);
  }
  async requestLocal(payload: object) {
    if (!this.local.nodes().some((n) => n.online)) throw Error('Local node required');
    return this.studio.request('local', payload);
  }
  activeMobileHost() {
    const preferred = this.mobileTargetNodeId();
    if (preferred) {
      const found = this.nodes.find((n) => n.node_id === preferred);
      if (found) return found;
    }
    const activeId = this.activeNodeId();
    return this.nodes.find((n) => n.node_id === activeId) ?? this.nodes[0] ?? null;
  }
  async requestHost(nodeId: string, payload: object) {
    return this.studio.request(nodeId, payload);
  }
  async requestMobileNode(payload: object) {
    const preferred = this.mobileTargetNodeId();
    if (preferred && this.nodes.some((n) => n.node_id === preferred)) {
      return this.studio.request(preferred, payload);
    }
    if (this.local.nodes().some((n) => n.online)) {
      return this.studio.request('local', payload);
    }
    return this.requestNode(payload);
  }
  needsMobileSignature() {
    return !Native.Protocol.isNativeHost() &&
      (platform.os === 'android' || platform.os === 'ios' || !!this.pairedMobileCred());
  }
  private readonly hubMobileCreds = new Map<string, PairedMacCredential>();
  private readonly hubEnrolling = new Map<string, Promise<PairedMacCredential | null>>();

  async ensureHubMobileEnrolled(nodeId?: string): Promise<PairedMacCredential | null> {
    if (this.host || !this.account() || this.closed) {
      return this.pairedMobileCred();
    }
    const targetId =
      nodeId ||
      this.mobileTargetNodeId() ||
      this.cloud.nodes().find((n) => n.online && !n.is_cloud_workspace)?.node_id ||
      null;
    if (!targetId || targetId === 'local' || targetId === 'cloud-server') {
      return this.pairedMobileCred();
    }
    const targetNode = this.cloud.nodes().find((n) => n.node_id === targetId && n.online);
    if (!targetNode || targetNode.is_cloud_workspace) {
      return this.hubMobileCreds.get(targetId) ?? this.pairedMobileCred();
    }
    const cached = this.hubMobileCreds.get(targetId);
    if (cached) {
      if (!this.pairedMobileCred()?.lan_url && this.pairedMobileCred()?.device_id !== cached.device_id) {
        this.pairedMobileCred.set(cached);
      }
      return cached;
    }
    const inflight = this.hubEnrolling.get(targetId);
    if (inflight) return inflight;
    const task = (async () => {
      try {
        const ident = await loadOrCreateIdentity();
        const plat =
          platform.os === 'ios' ? 'ios' : platform.os === 'android' ? 'android' : 'web';
        const device_name =
          plat === 'ios' ? 'iPhone' : plat === 'android' ? 'Android' : 'Negiko Web';
        const reply = await this.studio.request(targetId, {
          op: 'mobile.hub_enroll',
          device_name,
          platform: plat,
          ed25519_pubkey_b64: ident.ed25519_pubkey_b64,
          x25519_pubkey_b64: ident.x25519_pubkey_b64,
        });
        if (reply.op !== 'mobile.pair_claimed') return this.pairedMobileCred();
        const cred: PairedMacCredential = {
          device_id: reply.device_id,
          session_token: reply.session_token,
          node_display_name: reply.node_display_name || targetNode.display_name || targetId,
          node_ed25519_pubkey_b64: reply.node_ed25519_pubkey_b64,
          node_x25519_pubkey_b64: reply.node_x25519_pubkey_b64,
          node_id: targetId,
          paired_at_ms: Date.now(),
        };
        this.hubMobileCreds.set(targetId, cred);
        const obj: Record<string, PairedMacCredential> = {};
        for (const [k, v] of this.hubMobileCreds.entries()) obj[k] = v;
        void saveHubMobileCreds(obj).catch(() => {});
        if (!this.pairedMobileCred()?.lan_url) {
          this.pairedMobileCred.set(cred);
        }
        return cred;
      } catch {
        return this.pairedMobileCred();
      } finally {
        this.hubEnrolling.delete(targetId);
      }
    })();
    this.hubEnrolling.set(targetId, task);
    return task;
  }

  async mobileDecision(kind: string, session_id: string, request_id: string, choice: string, node?: string) {
    const targetNode =
      node ||
      (this.mobileTargetNodeId() && this.nodes.some((n) => n.node_id === this.mobileTargetNodeId())
        ? this.mobileTargetNodeId()!
        : this.activeNodeId() ?? undefined);
    let cred =
      targetNode && targetNode !== 'local'
        ? (this.hubMobileCreds.get(targetNode) ?? this.pairedMobileCred())
        : this.pairedMobileCred();
    const needsEnroll =
      !this.host &&
      Boolean(this.account()) &&
      targetNode &&
      targetNode !== 'local' &&
      targetNode !== 'cloud-server' &&
      (!cred?.device_id || (cred.node_id && cred.node_id !== targetNode));
    if (needsEnroll) {
      cred = await this.ensureHubMobileEnrolled(targetNode);
    }
    const device_id = cred?.device_id;
    if (!device_id) throw Error('Pair this device before approving requests');
    const { ed25519_secret_b64 } = await loadOrCreateIdentity();
    const decision = { device_id, kind, session_id, request_id, choice, timestamp_ms: Date.now() };
    const payload = {
      op: 'mobile.decide', ...decision,
      signature_b64: signApproval(ed25519_secret_b64, decision),
    };
    const reply = await (targetNode ? this.studio.request(targetNode, payload) : this.requestMobileNode(payload));
    if (reply.op !== 'ack') throw Error('Unexpected decision response');
    this.mobileApprovals.update((list) => list.filter((x) => x.request_id !== request_id));
    if (this.sshAuthPrompt()?.prompt_id === request_id) this.sshAuthPrompt.set(null);
  }
  async refreshMobileState() {
    if (this.closed) return;
    try {
      const r = await this.requestMobileNode({ op: 'mobile.status' });
      if (!this.closed && r.op === 'mobile.state') {
        this.mobileState.set(r);
      }
    } catch {
      /* Optional in older nodes */
    }
  }
  async refreshPendingApprovals() {
    if (this.closed) return;
    try {
      const r = await this.requestMobileNode({ op: 'mobile.pending_approvals' });
      if (!this.closed && r.op === 'mobile.approvals_state') {
        this.mobileApprovals.set(r.items);
      }
    } catch {
      /* Optional in older nodes */
    }
  }
  private async attachPairedMobile(cred: PairedMacCredential | null) {
    this.pairedMobileCred.set(cred);
    // On mobile/web the Local link is otherwise unused. Keep the Hub link
    // independent, and never displace a real embedded desktop Node.
    if (this.host || Native.Protocol.isNativeHost()) return;
    this.local.close();
    if (!cred?.lan_url) return;
    const origin = hubOrigin(cred.lan_url);
    const { x25519_secret_b64: secret } = await loadOrCreateIdentity();
    if (this.closed || this.pairedMobileCred() !== cred) return;
    const peer = cred.node_x25519_pubkey_b64;
    const url = origin.replace(/^http/, 'ws') + '/ws/mobile?token=' + encodeURIComponent(cred.session_token);
    this.local.open(url, {
      seal: (text) => encryptEnvelope(peer, secret, text, cred.device_id),
      open: (text) => decryptEnvelope(peer, secret, text, cred.device_id),
    });
  }
  async savePairedMobileCred(cred: PairedMacCredential | null) {
    await savePairedCredential(cred);
    await this.attachPairedMobile(cred);
    if (cred?.lan_url && !this.host) this.mobileTargetNodeId.set('local');
  }
  openMobileComposerWithAttachment(name: string, block: Block, promptPrefix?: string) {
    const bot = this.selected() ?? this.bots()[0] ?? null;
    if (bot) {
      this.selected.set(bot);
      bot.attachments.update((list) => [...list, { name, block }]);
      if (promptPrefix && !bot.prompt().trim()) {
        bot.prompt.set(promptPrefix);
      }
    }
    this.activeRoom.set(null);
    this.mobileTab.set('bots');
    this.mobileBotOpen.set(true);
  }
  async assist(kind: 'room_turn' | 'goal_verdict' | 'provider_probe', input: string,
    target?: { provider_id: string; model: string }, condition?: string) {
    const stored = this.v7Settings().general.tool_model;
    const current = this.selected()?.spec();
    const choice = target ? this.providers.find((p) => p.provider_id === target.provider_id &&
      (kind === 'provider_probe' || (p.badge === 'local') === (this.mode() === 'Local'))) : undefined;
    const selected = this.choices.find((c) => c.provider.provider_id + ':' + c.model === stored)
      ?? this.choices.find((c) => c.provider.provider_id === current?.provider_id && c.model === current.model)
      ?? this.choices[0];
    const provider = target ? choice : selected?.provider;
    const model = target ? target.model : selected?.model;
    if (!provider || !model) throw Error('Choose a configured provider and model');
    return this.studio.request(provider.badge === 'local' ? 'local' : null, {
      op: 'ai.assist', kind, input, condition, provider_id: provider.provider_id, model,
    });
  }
  async loadV7Settings() {
    if (this.closed) return;
    try {
      const saved = await Storage.getItem('negiko.v7.settings');
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<NegikoSettings>;
        this.mergeV7Settings(parsed);
      }
    } catch {
      /* ignore local settings parse error */
    }
    try {
      const r = await this.requestLocal({ op: 'settings.get' });
      if (!this.closed && r.op === 'settings.state') {
        this.mergeV7Settings(r.settings);
      }
    } catch {
      /* Optional in older nodes */
    }
  }
  private mergeV7Settings(patch: Partial<NegikoSettings>) {
    const cur = this.v7Settings();
    const next: NegikoSettings = {
      general: { ...cur.general, ...(patch.general ?? {}) },
      chat: { ...cur.chat, ...(patch.chat ?? {}) },
      toksave: { ...cur.toksave, ...(patch.toksave ?? {}) },
      memory: { ...cur.memory, ...(patch.memory ?? {}) },
      web_search: { ...cur.web_search, ...(patch.web_search ?? {}) },
      proxy: { ...cur.proxy, ...(patch.proxy ?? {}) },
      terminal: { ...cur.terminal, ...(patch.terminal ?? {}) },
    };
    this.v7Settings.set(next);
    void Storage.setItem('negiko.v7.settings', JSON.stringify(next));
  }
  async patchV7Settings(patch: {
    general?: Partial<NegikoSettings['general']>;
    chat?: Partial<NegikoSettings['chat']>;
    toksave?: Partial<NegikoSettings['toksave']>;
    memory?: Partial<NegikoSettings['memory']>;
    web_search?: Partial<NegikoSettings['web_search']>;
    proxy?: Partial<NegikoSettings['proxy']>;
    terminal?: Partial<NegikoSettings['terminal']>;
  }) {
    this.mergeV7Settings(patch as Partial<NegikoSettings>);
    try {
      const r = await this.requestLocal({ op: 'settings.patch', patch });
      if (!this.closed && r.op === 'settings.state') {
        this.mergeV7Settings(r.settings);
      }
    } catch {
      /* Gracefully keep local state if backend does not support settings.patch yet */
    }
  }
  setKeybinding(id: string, combo: string) {
    const next = { ...this.keybindings(), [id]: combo };
    this.keybindings.set(next);
    void Storage.setItem('negiko.keybindings', JSON.stringify(next));
  }
  resetKeybinding(id?: string) {
    if (!id) {
      this.keybindings.set({});
      void Storage.removeItem('negiko.keybindings');
      return;
    }
    const next = { ...this.keybindings() };
    delete next[id];
    this.keybindings.set(next);
    void Storage.setItem('negiko.keybindings', JSON.stringify(next));
  }
  comboFor(id: string): string {
    const custom = this.keybindings()[id];
    if (custom) return custom;
    return DEFAULT_KEYBINDINGS.find((k) => k.id === id)?.defaultCombo ?? '';
  }
  togglePinBot(botId: string) {
    const cur = this.pinnedBotIds();
    const next = cur.includes(botId) ? cur.filter((x) => x !== botId) : [botId, ...cur];
    this.pinnedBotIds.set(next);
    void Storage.setItem('negiko.pinned.bots', JSON.stringify(next));
  }
  // Never reuse a local room's history as cloud model input (or vice versa).
  private roomNode() {
    return this.link.nodes().find((node) => node.online)?.node_id;
  }
  private roomKey() {
    const owner = this.mode() === 'Cloud' ? [this.origin(), this.account()?.id] : ['local'];
    return 'negiko.bot.rooms.' + JSON.stringify([...owner, this.roomNode()]);
  }
  private roomScope = '';
  async refreshBotRooms() {
    if (this.closed) return;
    const nodeId = this.roomNode();
    const key = this.roomKey();
    if (key !== this.roomScope) {
      this.roomScope = key;
      this.activeRoom.set(null);
      this.botRooms.set([]);
    }
    if (!nodeId) return;
    try {
      const r = await this.studio.request(nodeId, { op: 'rooms.list' });
      if (!this.closed && this.roomScope === key && r.op === 'rooms.entries') {
        this.botRooms.set(r.rooms);
        void Storage.setItem(key, JSON.stringify(r.rooms));
      }
    } catch {
      try {
        const saved = await Storage.getItem(key);
        if (!this.closed && this.roomScope === key && saved && !this.botRooms().length)
          this.botRooms.set(JSON.parse(saved) as BotRoom[]);
      } catch { /* Missing or invalid cache. */ }
    }
  }
  async upsertBotRoom(room: BotRoom) {
    const normalized: BotRoom = {
      ...room,
      name: room.name || room.title || 'Room',
      title: room.title || room.name || 'Room',
    };
    const list = this.botRooms();
    const idx = list.findIndex((r) => r.id === normalized.id);
    const next = idx >= 0 ? list.map((r) => (r.id === normalized.id ? normalized : r)) : [normalized, ...list];
    this.botRooms.set(next);
    if (this.activeRoom()?.id === normalized.id) this.activeRoom.set(normalized);
    const key = this.roomKey();
    void Storage.setItem(key, JSON.stringify(next));
    const nodeId = this.roomNode();
    if (!nodeId) return;
    try {
      const r = await this.studio.request(nodeId, { op: 'rooms.upsert', room: normalized });
      if (!this.closed && this.roomScope === key && r.op === 'rooms.entries') {
        this.botRooms.set(r.rooms);
        const updated = r.rooms.find((x) => x.id === normalized.id);
        if (updated && this.activeRoom()?.id === normalized.id) this.activeRoom.set(updated);
      }
    } catch {
      /* keep local room state */
    }
  }
  async deleteBotRoom(roomId: string) {
    const next = this.botRooms().filter((r) => r.id !== roomId);
    this.botRooms.set(next);
    if (this.activeRoom()?.id === roomId) this.activeRoom.set(null);
    const key = this.roomKey();
    void Storage.setItem(key, JSON.stringify(next));
    const nodeId = this.roomNode();
    if (!nodeId) return;
    try {
      await this.studio.request(nodeId, { op: 'rooms.delete', id: roomId });
    } catch {
      /* ignore */
    }
  }
  private queryingPorts = false;
  async refreshActivePorts() {
    if (this.closed || this.queryingPorts) return;
    this.queryingPorts = true;
    try {
      const r = await this.requestLocal({ op: 'probe.active_ports' });
      if (!this.closed && r.op === 'probe.ports' &&
          JSON.stringify(r.ports) !== JSON.stringify(this.activePorts())) {
        this.activePorts.set(r.ports);
      }
    } catch {
      /* optional */
    } finally {
      this.queryingPorts = false;
    }
  }
  readonly notice = signal('');

  readonly mode = signal<Mode>('Cloud');
  readonly studio: Studio;
  readonly terminalPool: TerminalPool;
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
  private syncingBots = false;
  private botSyncPending = false;
  private botSyncPromise: Promise<void> | null = null;
  private lastBotSyncAt = 0;
  private botSyncTimer?: ReturnType<typeof setInterval>;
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
    this.terminalPool = new TerminalPool(this);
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
  hasLocalHost(): boolean {
    return Boolean(this.host);
  }
  async init() {
    if (this.closed) return;
    if (this.startupError) this.fail(this.startupError);
    try {
      const [kbRaw, pinsRaw, settingsRaw, pairedCred, hubCreds, termPrefsRaw, savedAppMode, savedAiView] =
        await Promise.all([
          Storage.getItem('negiko.keybindings'),
          Storage.getItem('negiko.pinned.bots'),
          Storage.getItem('negiko.v7.settings'),
          loadPairedCredential(),
          loadHubMobileCreds(),
          Storage.getItem('negiko.terminal.prefs'),
          Storage.getItem('negiko.app.mode'),
          Storage.getItem('negiko.ai.view'),
        ]);
      for (const [nid, c] of Object.entries(hubCreds)) {
        if (c && c.device_id && c.session_token) this.hubMobileCreds.set(nid, c);
      }
      if (kbRaw) this.keybindings.set(JSON.parse(kbRaw));
      if (pinsRaw) this.pinnedBotIds.set(JSON.parse(pinsRaw));
      if (settingsRaw) this.mergeV7Settings(JSON.parse(settingsRaw));
      if (termPrefsRaw) {
        const parsed = JSON.parse(termPrefsRaw) as Partial<TerminalPrefs>;
        this.terminalPrefs.set({ ...DEFAULT_TERMINAL_PREFS, ...parsed });
      }
      const startupMode = this.terminalPrefs().startupMode;
      if (startupMode === 'terminal') {
        this.appMode.set('terminal');
      } else if (startupMode === 'ai') {
        this.appMode.set('ai');
      } else if (savedAppMode === 'terminal' || savedAppMode === 'ai') {
        this.appMode.set(savedAppMode);
      } else {
        this.appMode.set('ai');
      }
      const startupView = this.v7Settings().general.startup_view;
      if (startupView === 'Bot' || startupView === 'Studio') {
        this.view.set(startupView);
      } else if (savedAiView === 'Bot' || savedAiView === 'Studio') {
        this.view.set(savedAiView);
      }
      if (pairedCred) await this.attachPairedMobile(pairedCred);
    } catch {
      /* ignore storage restore errors */
    }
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
    const keepLocal = Boolean(
      this.host ||
        (this.hasLocalHost() &&
          this.mode() === 'Local' &&
          (this.bots().length > 0 || this.local.nodes().length > 0)),
    );
    if (keepLocal) {
      // Desktop native client stays local-first so signing in never wipes local Bots,
      // local providers, CLI agents, or project trees.
      void this.refreshProviders().catch(() => {});
      void this.refreshUsage();
      if (this.hasOriginMismatch() && this.isThisMachineConnectedToCloud()) {
        void this.connectThisMachineToCloud().catch(() => {});
      } else {
        void this.syncBotsWithHub().catch(() => {});
        void this.studio.syncLocalSessionsToHub().catch(() => {});
      }
      this.startBotSyncTimer();
      return;
    }
    await this.switchMode('Cloud');
    void this.refreshUsage();
  }
  private startBotSyncTimer() {
    this.stopBotSyncTimer();
    this.botSyncTimer = setInterval(() => {
      if (this.closed || !this.api || this.mode() !== 'Local' || !this.hasLocalHost()) return;
      if (!this.uiActive() || this.bots().some((b) => b.running())) return;
      if (Date.now() - this.lastBotSyncAt < 24_000) return;
      void this.syncBotsWithHub().catch(() => {});
    }, 25_000);
  }
  private stopBotSyncTimer() {
    if (this.botSyncTimer) {
      clearInterval(this.botSyncTimer);
      this.botSyncTimer = undefined;
    }
  }
  route(nodeId: string) {
    const isLocalMachine =
      nodeId === 'local' ||
      (Boolean(this.host) && Boolean(this.info()?.paired_id) && nodeId === this.info()!.paired_id);
    return isLocalMachine
      ? { link: this.local, target: null }
      : { link: this.cloud, target: nodeId };
  }
  close() {
    this.closed = true;
    this.stopBotSyncTimer();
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
    if (this.needsMobileSignature()) {
      const node = prompt.mode === 'Local' ? 'local' : prompt.target_node_id ?? undefined;
      void this.mobileDecision('ssh_auth', prompt.prompt_id, prompt.prompt_id, secret ?? '__cancel__', node)
        .catch((e) => this.fail(e));
      return;
    }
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
  // Desktop local-first mode merges remote Hub models alongside local providers
  // without duplicates; pure Cloud mode exposes remote providers only.
  get choices(): Choice[] {
    let list: Provider[];
    if (this.mode() === 'Local') {
      if (this.api) {
        const local = this.localProviders();
        const seen = new Set(local.map((p) => p.provider_id));
        const extra = this.remoteProviders().filter((p) => !seen.has(p.provider_id));
        list = [...local, ...extra];
      } else {
        list = this.localProviders();
      }
    } else {
      list = this.remoteProviders();
    }
    return list
      .filter((provider) => !provider.disabled)
      .flatMap((provider) => provider.models.map((m) => ({ provider, model: m.id })));
  }
  streamLinkForProvider(providerId: string): Transport {
    if (
      this.mode() === 'Local' &&
      this.api &&
      !this.localProviders().some((p) => p.provider_id === providerId) &&
      this.remoteProviders().some((p) => p.provider_id === providerId)
    ) {
      return this.cloud;
    }
    return this.link;
  }
  get nodes() {
    const pairedId = this.hasLocalHost() ? this.info()?.paired_id : null;
    const remote = pairedId
      ? this.cloud.nodes().filter((n) => n.node_id !== pairedId)
      : this.cloud.nodes();
    return [...this.local.nodes(), ...remote].filter((n) => n.online);
  }
  hasOriginMismatch(): boolean {
    const pairedOrigin = this.info()?.paired_origin;
    if (!this.host || !this.info()?.paired_id || !pairedOrigin) return false;
    try {
      return hubOrigin(pairedOrigin) !== hubOrigin(this.origin());
    } catch {
      return pairedOrigin !== this.origin();
    }
  }
  isThisMachineConnectedToCloud(): boolean {
    return Boolean(
      this.host &&
        this.account() &&
        this.info()?.paired_id &&
        this.info()?.node.security_mode !== 'local_only',
    );
  }
  async connectThisMachineToCloud() {
    if (!this.host || !this.api || this.closed) return;
    if (this.hasOriginMismatch()) {
      const oldId = this.info()?.paired_id;
      if (oldId) {
        await this.api.api('nodes/' + encodeURIComponent(oldId), 'DELETE').catch(() => {});
      }
      this.host.unpair();
      this.refreshLocal();
    }
    if (!this.info()?.paired_id) {
      const ticket = await this.hub.api<{ code: string }>('nodes/pair/create', 'POST');
      if (this.closed) return;
      await this.host.pair(this.origin(), ticket.code);
      this.refreshLocal();
    }
    if (this.info()?.node.security_mode === 'local_only') {
      await this.policy('prompt_high_risk');
    }
    await this.cloud.send({ op: 'node.list' }).catch(() => {});
    void this.refreshUsage();
    await this.syncBotsWithHub().catch(() => {});
    void this.studio.syncLocalSessionsToHub().catch(() => {});
  }
  syncBotsWithHub(): Promise<void> {
    if (!this.hasLocalHost() || !this.api || this.mode() !== 'Local' || this.closed) {
      return Promise.resolve();
    }
    if (this.syncingBots) {
      this.botSyncPending = true;
      return this.botSyncPromise ?? Promise.resolve();
    }
    const run = async () => {
      this.syncingBots = true;
      try {
        do {
          this.botSyncPending = false;
          await this.runSingleBotSync();
        } while (this.botSyncPending && !this.closed && this.api && this.mode() === 'Local');
      } finally {
        this.syncingBots = false;
        this.botSyncPromise = null;
      }
    };
    this.botSyncPromise = run();
    return this.botSyncPromise;
  }
  private async runSingleBotSync() {
    if (!this.hasLocalHost() || !this.api || this.mode() !== 'Local' || this.closed) return;
    const api = this.api;
    const pairedId = this.info()?.paired_id ?? null;
    const remoteRecords = await api.api<RecordBot[]>('bots');
    if (api !== this.api || this.closed || !Array.isArray(remoteRecords)) return;
    this.lastBotSyncAt = Date.now();

    const normalizeForLocal = (rec: RecordBot, existingLocal?: Resident): RecordBot => {
      if (existingLocal?.spec().node_id === 'local') {
        return { ...rec, node_id: 'local' };
      }
      if (pairedId && rec.node_id === pairedId) {
        return { ...rec, node_id: 'local' };
      }
      return rec;
    };

    const localBots = this.bots();
    const isFreshDefaultEmpty =
      localBots.length === 1 &&
      localBots[0].spec().name === 'Negiko' &&
      localBots[0].totalMessageCount() === 0 &&
      !localBots[0].running();
    const remoteHasHistory = remoteRecords.some((r) => recordBotMessageCount(r) > 0);

    if (isFreshDefaultEmpty && remoteHasHistory) {
      const placeholder = localBots[0];
      placeholder.dispose();
      const hydrated = remoteRecords.map((r) => new Resident(this, normalizeForLocal(r)));
      this.bots.set(hydrated);
      if (hydrated[0]) await this.select(hydrated[0]);
      await Storage.setItem(rosterKey, JSON.stringify(hydrated.map((b) => b.record(true))));
      return;
    }

    const byLocalId = new Map(localBots.map((b) => [b.spec().id, b]));
    const byRemoteId = new Map(remoteRecords.map((r) => [r.id, r]));
    let localChanged = false;
    const uploads: RecordBot[] = [];

    for (const bot of localBots) {
      const remote = byRemoteId.get(bot.spec().id);
      if (!remote) {
        uploads.push(bot.recordForHub(pairedId));
        continue;
      }
      const normRemote = normalizeForLocal(remote, bot);
      const localRec = bot.record(true);
      const { merged, localChanged: changedLocally, needsUpload } = mergeBotRecords(
        localRec,
        normRemote,
      );
      const needsPairedNodeMigration = Boolean(
        pairedId && bot.spec().node_id === 'local' && remote.node_id !== pairedId,
      );

      if (!bot.running() && changedLocally) {
        bot.applySyncedRecord(merged);
        localChanged = true;
      }
      if (needsUpload || needsPairedNodeMigration) {
        uploads.push(bot.recordForHub(pairedId));
      }
    }

    const appended: Resident[] = [];
    for (const rec of remoteRecords) {
      if (!byLocalId.has(rec.id)) {
        appended.push(new Resident(this, normalizeForLocal(rec)));
      }
    }
    if (appended.length) {
      this.bots.update((list) => [...list, ...appended]);
      if (!this.selected() && this.bots()[0]) await this.select(this.bots()[0]);
      localChanged = true;
    }

    if (localChanged) {
      await Storage.setItem(rosterKey, JSON.stringify(this.bots().map((b) => b.record(true))));
    }
    for (const payload of uploads) {
      await api.api('bots', 'POST', payload).catch((err) => {
        this.notifyHubBotSyncError(err);
      });
    }
  }
  private notifyHubBotSyncError(err: unknown) {
    const text = err instanceof Error ? err.message : String(err);
    if (/\b413\b|too large|payload|invalid/i.test(text)) {
      this.pushToast({
        title: 'Cloud sync rejected Bot update',
        detail: text.slice(0, 140),
        tone: 'warning',
      });
    }
  }
  async setThisMachineCloudAccess(enabled: boolean) {
    if (!this.host) return;
    if (enabled) {
      await this.connectThisMachineToCloud();
    } else {
      await this.policy('local_only');
      await this.cloud.send({ op: 'node.list' }).catch(() => {});
      void this.refreshUsage();
    }
  }
  async unpairThisMachineFromCloud() {
    if (!this.host) return;
    const pairedId = this.info()?.paired_id;
    this.host.unpair();
    this.refreshLocal();
    if (this.api && pairedId) {
      await this.api.api('nodes/' + encodeURIComponent(pairedId), 'DELETE').catch(() => {});
    }
    await this.cloud.send({ op: 'node.list' }).catch(() => {});
    void this.refreshUsage();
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
    await this.syncBotsWithHub().catch(() => {});
    void this.studio.syncLocalSessionsToHub().catch(() => {});
  }
  async policy(mode: Policy) {
    try {
      await this.host?.setSecurityMode(mode);
    } finally {
      this.refreshLocal();
    }
  }
  async authenticate(
    action: 'register' | 'login',
    origin: string,
    username: string,
    password: string,
    opts?: { autoConnectLocal?: boolean },
  ) {
    this.ensureIdle();
    const base = hubOrigin(origin);
    const session = await new Hub(base).api<Session>('auth/' + action, 'POST', { username, password });
    if (this.closed) return;
    await Storage.removeItem('negiko.session');
    await Storage.setItem('negiko.hub', base);
    await Storage.setItem('negiko.session', session.token);
    if (!this.closed) {
      await this.activate(this.sessionHub(base, session.token), session.user);
      if (
        this.hasLocalHost() &&
        opts?.autoConnectLocal !== false &&
        (!this.info()?.paired_id ||
          this.info()?.node.security_mode === 'local_only' ||
          this.hasOriginMismatch())
      ) {
        await this.connectThisMachineToCloud().catch(() => {});
      }
    }
  }
  private async forgetSession() {
    this.stopBotSyncTimer();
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
    this.roomScope = '';
    this.botRooms.set([]);
    this.activeRoom.set(null);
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
    void this.refreshBotRooms();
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
    if (
      this.hasLocalHost() &&
      this.api &&
      this.mode() === 'Local' &&
      !b.running() &&
      Date.now() - this.lastBotSyncAt > 4_000
    ) {
      void this.syncBotsWithHub().catch(() => {});
    }
  }
  persist(bot: Resident) {
    if (!this.bots().includes(bot)) return Promise.resolve();
    const isCloudMode = this.mode() === 'Cloud';
    const api = isCloudMode ? this.hub : null;
    const data = isCloudMode ? bot.recordForHub(this.info()?.paired_id) : this.bots().map((b) => b.record(true));
    const hubMirror = !isCloudMode && this.api ? this.api : null;
    const hubPayload = hubMirror ? bot.recordForHub(this.info()?.paired_id) : null;
    const next = this.writes.then(async () => {
      if (api) await api.api('bots', 'POST', data);
      else {
        await Storage.setItem(rosterKey, JSON.stringify(data));
        if (hubMirror && hubPayload) {
          await hubMirror.api('bots', 'POST', hubPayload).catch((err) => {
            this.notifyHubBotSyncError(err);
          });
        }
      }
    });
    this.writes = next.catch((e) => this.fail(e));
    return next;
  }
  async saveBot(
    spec: BotSpec,
    existing?: Resident,
    auto = false,
    seedSoul?: { soul?: string; user?: string; memory?: string },
  ) {
    const effectiveNodeId =
      this.host && this.info()?.paired_id && spec.node_id === this.info()!.paired_id
        ? 'local'
        : spec.node_id;
    const node = this.link.nodes().find((n) => n.online && n.node_id === effectiveNodeId);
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
      bot.updated.set(Date.now());
    } else this.bots.set([bot, ...this.bots()]);
    try {
      await this.persist(bot);
    } catch (e) {
      if (existing) bot.spec.set(prior);
      else this.bots.update((l) => l.filter((b) => b !== bot));
      throw e;
    }
    if (auto && seedSoul && spec.workspace_dir && !spec.ssh_host_id) {
      const base = spec.workspace_dir.replace(/[\\/]+$/, '');
      const sep = base.includes('\\') ? '\\' : '/';
      const entries: [string, string | undefined][] = [
        ['SOUL.md', seedSoul.soul],
        ['USER.md', seedSoul.user],
        ['MEMORY.md', seedSoul.memory],
      ];
      for (const [fname, content] of entries) {
        if (!content?.trim()) continue;
        try {
          await this.studio.request(spec.node_id, {
            op: 'local.fs_save',
            path: base + sep + fname,
            content,
            expected_sha256: null,
          });
        } catch {
          /* Best-effort seeding for dedicated workspaces */
        }
      }
    }
    await this.select(bot);
  }
  async deleteBot(b: Resident) {
    if (b.running()) throw Error('Stop this Bot first');
    await this.writes;
    if (this.mode() === 'Cloud') {
      await this.hub.api('bots/' + encodeURIComponent(b.spec().id), 'DELETE');
    } else if (this.api) {
      await this.api.api('bots/' + encodeURIComponent(b.spec().id), 'DELETE').catch(() => {});
    }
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
      if (p.nodes.some((n) => n.online)) {
        if (mode === 'Cloud' && !this.hasLocalHost() && this.account()) {
          const onlineDesktop = p.nodes.find((n) => n.online && !n.is_cloud_workspace);
          if (!this.mobileTargetNodeId()) {
            const firstOnline = onlineDesktop ?? p.nodes.find((n) => n.online);
            if (firstOnline) this.mobileTargetNodeId.set(firstOnline.node_id);
          }
        }
        void this.refreshTokenSavings();
        void this.loadV7Settings();
        void this.refreshPendingApprovals();
        void this.refreshMobileState();
        if (mode === this.mode()) void this.refreshBotRooms();
      }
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
    if (p.op === 'bot.event' || p.op === 'acp.event' || p.op === 'acp.closed' || p.op === 'error') {
      for (const b of this.bots()) b.receive(mode, frame);
    }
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

    this.setAppMode('ai');
    this.setAiView('Studio');
    void this.studio
      .launch('acp', nodeId, cwd, agent, brief, undefined, undefined, sshHostId ?? null)
      .catch(this.studio.fail);
  }
}
