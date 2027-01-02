import { signal } from 'nsh';
import { t } from './i18n';
import { TurnAggregator } from 'negiko-native';
import type { Workspace, Draft, Detail, Tool } from './workspace';
import {
  blank,
  uuid,
  type Block,
  type BrowserOutput,
  type Choice,
  type ComputerReport,
  type FallbackTarget,
  type GoalLoopState,
  type InFlightItem,
  type Thread,
  type Message,
  type Frame,
  type Mode,
  type MemoryItem,
  type Permission,
  type AgentEvent,
  type McpToolSpec,
  type WebSearchResult,
} from './types';

export type BotSpec = {
  id: string;
  name: string;
  badge: string;
  color: string;
  avatar_image?: string;
  avatar_icon?: string;
  backdrop?: string;
  tagline?: string;
  greeting?: string;
  starters?: string[];
  backend: 'api' | 'acp';
  node_id: string;
  ssh_host_id?: string | null;
  workspace_dir: string;
  agent: string;
  model: string;
  provider_id: string;
  system_prompt: string;
  tools: boolean;
  web_tools?: boolean;
  project_rules?: boolean;
  mcp_tools?: boolean;
  browser_tools?: boolean;
  computer_tools?: boolean;
  memory_tools?: boolean;
  fallback_targets?: FallbackTarget[];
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
  avatar_image: '',
  avatar_icon: '',
  backdrop: '',
  tagline: '',
  greeting: '',
  starters: [],
  backend: 'api',
  node_id: node,
  ssh_host_id: null,
  workspace_dir: '',
  agent: '',
  model: '',
  provider_id: '',
  system_prompt: '',
  tools: false,
  web_tools: false,
  project_rules: true,
  mcp_tools: false,
  browser_tools: false,
  computer_tools: false,
  memory_tools: true,
  fallback_targets: [],
  effort: '',
  budget: '',
  temperature: 0.7,
  max: '',
  parse: true,
});
export type BranchOption = {
  messages: Message[];
  details: Record<string, Detail>;
};
export type BranchSet = {
  active: number;
  options: BranchOption[];
};
export type SavedTopic = {
  id: string;
  title: string;
  thread_id?: string;
  history?: Thread;
  details?: Record<string, Detail>;
  branches?: Record<number, BranchSet>;
  updated?: number;
};
export type RecordBot = BotSpec & {
  history?: Thread;
  thread_id?: string;
  snippet?: string;
  updated?: number;
  details?: Record<string, Detail>;
  branches?: Record<number, BranchSet>;
  topics?: SavedTopic[];
  active_topic_id?: string;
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
  gateRequests: Map<string, Permission>;
  gateWaiters: Map<string, (perm: Permission) => void>;
  attachments: FileChip[];
  text: string;
  mcpMap: Map<string, { server_id: string; tool_name: string }>;
  rulesPrompt?: string;
  recalledMemories?: MemoryItem[];
  memoryUpdated?: boolean;
  streamMode?: Mode;
};
type ToolSpecDef = { name: string; description: string; parameters: Record<string, unknown> };
const schema = (name: string, description: string, keys: string[]): ToolSpecDef => ({
  name,
  description,
  parameters: {
    type: 'object',
    properties: Object.fromEntries(keys.map((k) => [k, { type: 'string' }])),
    required: keys,
    additionalProperties: false,
  },
});
const workspaceTools: ToolSpecDef[] = [
  schema('list_dir', 'List a workspace directory. Use . for the root.', ['path']),
  schema('read_file', 'Read a UTF-8 file relative to the workspace.', ['path']),
  schema('write_file', 'Propose a replacement with the complete UTF-8 contents.', ['path', 'content']),
  schema('run_command', 'Run a shell command in the isolated workspace.', ['command']),
  schema('git_status', 'Get the workspace Git status.', []),
];
const webToolSpecs: ToolSpecDef[] = [
  schema('web_search', 'Search the public web and return titles, URLs and snippets.', ['query']),
  schema('fetch_url', 'Fetch and extract readable text from a public HTTP(S) URL.', ['url']),
];
const subagentToolSpec: ToolSpecDef = {
  name: 'delegate_subagent',
  description: 'Delegate a coding task to a local CLI sub-agent (optionally in an isolated Git worktree) and wait for its completion report.',
  parameters: {
    type: 'object',
    properties: {
      agent: { type: 'string' },
      prompt: { type: 'string' },
      isolate_worktree: { type: 'boolean' },
    },
    required: ['agent', 'prompt'],
    additionalProperties: false,
  },
};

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

const SOUL_RULE_FILES = [
  'SOUL.md',
  'USER.md',
  'MEMORY.md',
  'IDENTITY.md',
  'AGENTS.md',
  'CLAUDE.md',
] as const;

const RECALL_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'what', 'when',
  'where', 'how', 'please', 'about', 'help', 'make', 'need', 'want', 'into',
  '可以', '帮我', '一下', '什么', '怎么', '请问', '这个', '那个', '我们', '我的',
]);

function extractMemoryQueryTokens(text: string): string[] {
  const clean = text.trim();
  if (!clean) return [];
  const rawTokens: string[] = [];
  const asciiMatches = clean.match(/[a-zA-Z0-9_-]{3,}/g) ?? [];
  for (const tok of asciiMatches) {
    const low = tok.toLowerCase();
    if (!RECALL_STOPWORDS.has(low)) rawTokens.push(low);
  }
  const cjkMatches = clean.match(/[\u4e00-\u9fff]{2,8}/g) ?? [];
  for (const tok of cjkMatches) {
    if (!RECALL_STOPWORDS.has(tok)) rawTokens.push(tok);
  }
  const unique = [...new Set(rawTokens)];
  unique.sort((a, b) => b.length - a.length);
  return unique.slice(0, 3);
}

function withShortTimeout<T>(promise: Promise<T>, ms = 1200): Promise<T | null> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, ms);
    promise
      .then((val) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(val);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(null);
        }
      });
  });
}

function sanitizeMcpName(serverId: string, toolName: string) {
  return ('mcp__' + serverId + '__' + toolName).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
}

export function recordBotMessageCount(rec: RecordBot): number {
  if (rec.topics?.length) {
    return rec.topics.reduce((sum, tp) => sum + (tp.history?.messages?.length ?? 0), 0);
  }
  return rec.history?.messages?.length ?? 0;
}

function topicsOfRecord(rec: RecordBot): SavedTopic[] {
  if (rec.topics?.length) return rec.topics;
  if (rec.history || rec.thread_id) {
    const id = rec.history?.id || rec.thread_id || 'default';
    return [
      {
        id,
        title: rec.history?.title || 'Default topic',
        thread_id: rec.thread_id,
        history: rec.history,
        details: rec.details,
        branches: rec.branches,
        updated: rec.updated ?? 0,
      },
    ];
  }
  return [];
}

function mergeMessageLists(localMsgs: Message[], remoteMsgs: Message[]): {
  messages: Message[];
  localChanged: boolean;
  needsUpload: boolean;
} {
  if (!remoteMsgs.length) {
    return { messages: localMsgs, localChanged: false, needsUpload: localMsgs.length > 0 };
  }
  if (!localMsgs.length) {
    return { messages: remoteMsgs, localChanged: true, needsUpload: false };
  }
  const localIds = new Set(localMsgs.map((m) => m.id));
  const remoteIds = new Set(remoteMsgs.map((m) => m.id));
  const hasRemoteOnly = remoteMsgs.some((m) => !localIds.has(m.id));
  const hasLocalOnly = localMsgs.some((m) => !remoteIds.has(m.id));
  if (!hasRemoteOnly && !hasLocalOnly) {
    return { messages: localMsgs, localChanged: false, needsUpload: false };
  }
  if (!hasLocalOnly) {
    return { messages: remoteMsgs, localChanged: true, needsUpload: false };
  }
  if (!hasRemoteOnly) {
    return { messages: localMsgs, localChanged: false, needsUpload: true };
  }
  // True divergence: union by message.id preserving chronological order.
  const byId = new Map<string, Message>();
  for (const m of localMsgs) byId.set(m.id, m);
  for (const m of remoteMsgs) {
    if (!byId.has(m.id)) byId.set(m.id, m);
  }
  const merged = [...byId.values()].sort(
    (a, b) => (a.created_at_ms ?? 0) - (b.created_at_ms ?? 0),
  );
  return { messages: merged, localChanged: true, needsUpload: true };
}

/**
 * Union-merge a local Bot snapshot with a remote Hub Bot snapshot by topic.id and message.id
 * so concurrent chats on Mac and Web/Mobile never wipe each other's messages or topics.
 */
export function mergeBotRecords(
  localRec: RecordBot,
  remoteRec: RecordBot,
): { merged: RecordBot; localChanged: boolean; needsUpload: boolean } {
  const localUpdated = localRec.updated || 0;
  const remoteUpdated = remoteRec.updated || 0;
  const preferRemoteSpec = remoteUpdated > localUpdated;

  const localTopics = topicsOfRecord(localRec);
  const remoteTopics = topicsOfRecord(remoteRec);
  const localMap = new Map(localTopics.map((tp) => [tp.id, tp]));
  const remoteMap = new Map(remoteTopics.map((tp) => [tp.id, tp]));

  let localChanged = preferRemoteSpec;
  let needsUpload = localUpdated > remoteUpdated;

  const mergedTopics: SavedTopic[] = [];
  const seenTopicIds = new Set<string>();

  for (const lt of localTopics) {
    seenTopicIds.add(lt.id);
    const rt = remoteMap.get(lt.id);
    if (!rt) {
      mergedTopics.push(lt);
      if ((lt.history?.messages?.length ?? 0) > 0 || lt.thread_id) {
        needsUpload = true;
      }
      continue;
    }
    const lMsgs = lt.history?.messages ?? [];
    const rMsgs = rt.history?.messages ?? [];
    const mm = mergeMessageLists(lMsgs, rMsgs);
    if (mm.localChanged) localChanged = true;
    if (mm.needsUpload) needsUpload = true;

    const baseHistory = lt.history ?? rt.history;
    const mergedHistory: Thread | undefined =
      baseHistory || mm.messages.length > 0
        ? {
            id: baseHistory?.id ?? lt.id,
            title:
              (rt.updated ?? 0) > (lt.updated ?? 0)
                ? rt.title || lt.title || baseHistory?.title || 'New thread'
                : lt.title || rt.title || baseHistory?.title || 'New thread',
            messages: mm.messages,
          }
        : undefined;

    mergedTopics.push({
      id: lt.id,
      title: mergedHistory?.title || lt.title || rt.title || 'New thread',
      thread_id: lt.thread_id || rt.thread_id,
      history: mergedHistory,
      details: { ...(rt.details ?? {}), ...(lt.details ?? {}) },
      branches: lt.branches ?? rt.branches,
      updated: Math.max(lt.updated ?? 0, rt.updated ?? 0),
    });
  }

  for (const rt of remoteTopics) {
    if (seenTopicIds.has(rt.id)) continue;
    seenTopicIds.add(rt.id);
    mergedTopics.push(rt);
    if ((rt.history?.messages?.length ?? 0) > 0 || rt.thread_id) {
      localChanged = true;
    }
  }

  mergedTopics.sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));

  const activeTopicId =
    (preferRemoteSpec ? remoteRec.active_topic_id : localRec.active_topic_id) ||
    localRec.active_topic_id ||
    remoteRec.active_topic_id ||
    mergedTopics[0]?.id;
  const activeTopic = mergedTopics.find((tp) => tp.id === activeTopicId) ?? mergedTopics[0];
  const baseSpecSource = preferRemoteSpec ? remoteRec : localRec;
  const mergedSnippet =
    preferRemoteSpec
      ? remoteRec.snippet || localRec.snippet || ''
      : localRec.snippet || remoteRec.snippet || '';

  const merged: RecordBot = {
    ...baseSpecSource,
    // Keep local node_id unless remote spec intentionally points to a distinct remote node
    node_id: localRec.node_id === 'local' ? 'local' : baseSpecSource.node_id,
    snippet: mergedSnippet,
    updated: Math.max(localUpdated, remoteUpdated),
    thread_id: activeTopic?.thread_id || localRec.thread_id || remoteRec.thread_id,
    history: activeTopic?.history,
    details: activeTopic?.details,
    branches: activeTopic?.branches,
    topics: mergedTopics.length > 0 ? mergedTopics : undefined,
    active_topic_id: activeTopic?.id,
  };

  return { merged, localChanged, needsUpload };
}

export class Resident {
  readonly spec;
  readonly thread;
  readonly snippet;
  readonly updated;
  readonly details;
  readonly branches = signal<Record<number, BranchSet>>({});
  readonly topics = signal<SavedTopic[]>([]);
  readonly activeTopicId = signal('');
  readonly prompt = signal('');
  readonly attachments = signal<FileChip[]>([]);
  readonly quote = signal<{ author: string; text: string } | null>(null);
  readonly queuedPrompts = signal<InFlightItem[]>([]);
  readonly goalLoop = signal<GoalLoopState>({
    active: false,
    condition: '',
    maxRounds: 3,
    currentRound: 0,
  });
  readonly draft = signal<Draft | null>(null);
  readonly approval = signal<Pending | null>(null);
  readonly loading = signal(false);
  readonly running = signal(false);
  private active?: Flight;
  private session = '';
  private grants = new Set<string>();
  // A branch created by Edit or Stop doesn't exist on the Hub until its next completed turn.
  private branch = false;
  private pendingBranch: { index: number; option: BranchOption } | null = null;
  private remote = '';
  private disposed = false;

  constructor(
    readonly w: Workspace,
    data: RecordBot,
  ) {
    const { history, details, snippet, updated, thread_id, branches, topics, active_topic_id, ...spec } =
      data;
    this.spec = signal<BotSpec>({ ...newBot(data.name, data.node_id), ...spec });
    this.snippet = signal(snippet ?? '');
    this.updated = signal(updated ?? 0);

    if (topics?.length) {
      this.topics.set(topics);
      const current = topics.find((t) => t.id === active_topic_id) ?? topics[0];
      this.activeTopicId.set(current.id);
      this.thread = signal<Thread>(current.history ?? blank());
      this.details = signal<Record<string, Detail>>(current.details ?? {});
      this.branches.set(current.branches ?? {});
      this.remote = current.history ? '' : (current.thread_id ?? '');
      this.branch = !!current.history && !current.thread_id;
    } else {
      const initialThread = history ?? blank();
      const topicId = initialThread.id;
      this.thread = signal<Thread>(initialThread);
      this.details = signal<Record<string, Detail>>(details ?? {});
      this.branches.set(branches ?? {});
      this.remote = history ? '' : (thread_id ?? '');
      this.branch = !!history && !thread_id;
      this.activeTopicId.set(topicId);
      this.topics.set([
        {
          id: topicId,
          title: initialThread.title || 'Default topic',
          thread_id: this.remote || undefined,
          history: history,
          details: details,
          branches: branches,
          updated: updated ?? Date.now(),
        },
      ]);
    }
  }

  private syncActiveTopic(local: boolean) {
    const t = this.active?.previous ?? this.thread();
    const api = this.spec().backend === 'api';
    const topicId = this.activeTopicId() || t.id;
    const saved: SavedTopic = {
      id: topicId,
      title: t.title || 'New topic',
      thread_id: this.remote || (api && !this.branch && t.messages.length ? t.id : undefined),
      history: local || !api || this.branch ? t : undefined,
      details: this.historyDetails(t),
      branches: Object.keys(this.branches()).length ? this.branches() : undefined,
      updated: this.updated() || Date.now(),
    };
    const existing = this.topics();
    const idx = existing.findIndex((item) => item.id === topicId);
    if (idx >= 0) {
      const copy = existing.slice();
      copy[idx] = saved;
      return copy;
    }
    return [saved, ...existing];
  }

  record(local: boolean): RecordBot {
    // A simultaneous save of another local Bot must not snapshot this Bot mid-tool.
    const t = this.active?.previous ?? this.thread();
    const api = this.spec().backend === 'api';
    const topics = this.syncActiveTopic(local);
    this.topics.set(topics);
    return {
      ...this.spec(),
      snippet: this.snippet(),
      updated: this.updated(),
      thread_id: this.remote || (api && !this.branch && t.messages.length ? t.id : undefined),
      history: local || !api || this.branch ? t : undefined,
      details: this.historyDetails(t),
      branches: Object.keys(this.branches()).length ? this.branches() : undefined,
      topics: topics.length > 1 ? topics : undefined,
      active_topic_id: topics.length > 1 ? this.activeTopicId() : undefined,
    };
  }

  /**
   * Snapshot for Hub cloud sync: always embeds full `history` and `topics` so Web / Mobile
   * can read local Mac API & ACP conversations that do not exist in the Hub's `threads` table.
   */
  recordForHub(pairedNodeId?: string | null): RecordBot {
    const t = this.active?.previous ?? this.thread();
    const hasEmbedded = !this.remote && t.messages.length > 0;
    const topics = this.syncActiveTopic(hasEmbedded || this.w.mode() === 'Local');
    this.topics.set(topics);
    const base = this.spec();
    const mappedNodeId =
      base.node_id === 'local' && pairedNodeId ? pairedNodeId : base.node_id;
    const includeTopics =
      topics.length > 1 || topics.some((tp) => (tp.history?.messages?.length ?? 0) > 0);
    return {
      ...base,
      node_id: mappedNodeId,
      workspace_dir: base.workspace_dir?.trim() || '/',
      snippet: this.snippet(),
      updated: this.updated() || Date.now(),
      thread_id: this.remote || (t.messages.length ? t.id : undefined),
      history: hasEmbedded ? t : undefined,
      details: this.historyDetails(t),
      branches: Object.keys(this.branches()).length ? this.branches() : undefined,
      topics: includeTopics ? topics : undefined,
      active_topic_id: includeTopics ? this.activeTopicId() || topics[0]?.id : undefined,
    };
  }

  totalMessageCount(): number {
    const curId = this.activeTopicId();
    const curCount = this.thread().messages.length;
    const topics = this.topics();
    if (!topics.length) return curCount;
    let sum = 0;
    let sawCurrent = false;
    for (const tp of topics) {
      if (tp.id === curId) {
        sum += curCount;
        sawCurrent = true;
      } else {
        sum += tp.history?.messages?.length ?? 0;
      }
    }
    return sawCurrent ? sum : sum + curCount;
  }

  applySyncedRecord(rec: RecordBot) {
    if (this.running()) return;
    const {
      thread_id,
      snippet,
      updated,
      history,
      details,
      branches,
      topics,
      active_topic_id,
      ...spec
    } = rec;
    this.spec.set({ ...newBot(spec.name, spec.node_id), ...spec });
    this.snippet.set(snippet ?? '');
    this.updated.set(updated ?? Date.now());
    if (topics?.length) {
      this.topics.set(topics);
      const current = topics.find((tp) => tp.id === active_topic_id) ?? topics[0];
      this.activeTopicId.set(current.id);
      this.thread.set(current.history ?? blank());
      this.details.set(current.details ?? {});
      this.branches.set(current.branches ?? {});
      this.remote = current.history?.messages?.length ? '' : (current.thread_id ?? '');
      this.branch = !!current.history && !current.thread_id;
      if (this.remote) void this.restore();
    } else if (history) {
      this.thread.set(history);
      this.details.set(details ?? {});
      this.branches.set(branches ?? {});
      this.remote = history.messages.length ? '' : (thread_id ?? '');
      this.branch = !thread_id;
      this.activeTopicId.set(history.id);
      this.topics.set([
        {
          id: history.id,
          title: history.title || 'Default topic',
          thread_id: thread_id || undefined,
          history,
          details,
          branches,
          updated: updated ?? Date.now(),
        },
      ]);
      if (this.remote) void this.restore();
    } else if (thread_id) {
      this.remote = thread_id;
      this.branch = false;
      void this.restore();
    }
  }

  private historyDetails(t: Thread) {
    const details = this.details();
    return Object.fromEntries(t.messages.filter((m) => details[m.id]).map((m) => [m.id, details[m.id]]));
  }

  async newTopic(title?: string) {
    if (this.running()) throw Error('Stop the Bot first');
    const local = this.w.mode() === 'Local';
    const list = this.syncActiveTopic(local);
    const nextThread = blank();
    if (title?.trim()) nextThread.title = title.trim().slice(0, 64);
    const nextTopic: SavedTopic = {
      id: nextThread.id,
      title: nextThread.title,
      history: nextThread,
      updated: Date.now(),
    };
    this.resetSession();
    this.remote = '';
    this.branch = false;
    this.pendingBranch = null;
    this.topics.set([nextTopic, ...list]);
    this.activeTopicId.set(nextTopic.id);
    this.thread.set(nextThread);
    this.details.set({});
    this.branches.set({});
    this.prompt.set('');
    this.attachments.set([]);
    await this.w.persist(this);
  }

  async switchTopic(topicId: string) {
    if (this.running() || topicId === this.activeTopicId()) return;
    const local = this.w.mode() === 'Local';
    const list = this.syncActiveTopic(local);
    const target = list.find((t) => t.id === topicId);
    if (!target) return;
    this.resetSession();
    this.pendingBranch = null;
    this.topics.set(list);
    this.activeTopicId.set(target.id);
    this.thread.set(target.history ?? { ...blank(), id: target.thread_id || target.id, title: target.title });
    this.details.set(target.details ?? {});
    this.branches.set(target.branches ?? {});
    this.remote = target.history ? '' : (target.thread_id ?? '');
    this.branch = !!target.history && !target.thread_id;
    this.prompt.set('');
    this.attachments.set([]);
    if (this.remote) await this.restore();
    await this.w.persist(this);
  }

  async deleteTopic(topicId: string) {
    if (this.running()) throw Error('Stop the Bot first');
    const rest = this.topics().filter((t) => t.id !== topicId);
    if (!rest.length) {
      this.reset();
      await this.w.persist(this);
      return;
    }
    this.topics.set(rest);
    if (this.activeTopicId() === topicId) {
      const next = rest[0];
      this.resetSession();
      this.pendingBranch = null;
      this.activeTopicId.set(next.id);
      this.thread.set(next.history ?? { ...blank(), id: next.thread_id || next.id, title: next.title });
      this.details.set(next.details ?? {});
      this.branches.set(next.branches ?? {});
      this.remote = next.history ? '' : (next.thread_id ?? '');
      this.branch = !!next.history && !next.thread_id;
      if (this.remote) await this.restore();
    }
    await this.w.persist(this);
  }

  async restore() {
    if (!this.remote || this.loading()) return;
    this.loading.set(true);
    try {
      const t = await this.w.hub.api<Thread>('threads/' + encodeURIComponent(this.remote));
      if (t.messages.length >= this.thread().messages.length) {
        this.thread.set(t);
      }
      this.remote = '';
    } catch {
      // Keep locally embedded / synced history if the Hub threads table does not hold this ID.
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
    this.pendingBranch = null;
    const freshThread = blank();
    this.thread.set(freshThread);
    this.details.set({});
    this.branches.set({});
    this.snippet.set('');
    this.prompt.set('');
    this.attachments.set([]);
    this.quote.set(null);
    this.queuedPrompts.set([]);
    this.goalLoop.set({ active: false, condition: '', maxRounds: 3, currentRound: 0 });
    this.topics.update((list) =>
      list.map((t) =>
        t.id === this.activeTopicId()
          ? { id: freshThread.id, title: freshThread.title, history: freshThread, updated: Date.now() }
          : t,
      ),
    );
    this.activeTopicId.set(freshThread.id);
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
    if (!m) return;
    const tail = t.messages.slice(index);
    const tailDetails = Object.fromEntries(
      tail.filter((msg) => this.details()[msg.id]).map((msg) => [msg.id, this.details()[msg.id]]),
    );
    this.pendingBranch = { index, option: { messages: tail, details: tailDetails } };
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

  switchBranch(index: number, delta: -1 | 1) {
    if (this.running()) return;
    const map = this.branches();
    const set = map[index];
    if (!set || set.options.length < 2) return;
    const nextIdx = (set.active + delta + set.options.length) % set.options.length;
    const t = this.thread();
    const curTail = t.messages.slice(index);
    const curDetails = Object.fromEntries(
      curTail.filter((msg) => this.details()[msg.id]).map((msg) => [msg.id, this.details()[msg.id]]),
    );
    const updatedOptions = set.options.slice();
    updatedOptions[set.active] = { messages: curTail, details: curDetails };
    const chosen = updatedOptions[nextIdx];
    const prefix = t.messages.slice(0, index);
    const nextMessages = [...prefix, ...chosen.messages];
    const prefixDetails = Object.fromEntries(
      prefix.filter((msg) => this.details()[msg.id]).map((msg) => [msg.id, this.details()[msg.id]]),
    );
    this.resetSession();
    this.branch = true;
    this.branches.set({ ...map, [index]: { active: nextIdx, options: updatedOptions } });
    this.thread.set({ ...t, id: uuid(), messages: nextMessages });
    this.details.set({ ...prefixDetails, ...chosen.details });
    void this.w.persist(this).catch(() => {});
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

  enqueuePrompt(text: string, mode?: 'follow_up' | 'steer') {
    const clean = text.trim();
    if (!clean) return;
    const resolvedMode = mode ?? this.w.v7Settings().chat.inflight_behavior;
    const item: InFlightItem = {
      id: uuid(),
      text: clean,
      mode: resolvedMode,
      created_at_ms: Date.now(),
    };
    this.queuedPrompts.update((list) => [...list, item]);
    this.prompt.set('');
    if (resolvedMode === 'steer' && this.running()) {
      this.steerNow(item.id);
    }
  }

  removeQueued(id: string) {
    this.queuedPrompts.update((list) => list.filter((x) => x.id !== id));
  }

  steerNow(id: string) {
    const target = this.queuedPrompts().find((x) => x.id === id);
    if (!target) return;
    this.queuedPrompts.update((list) => list.filter((x) => x.id !== id));
    if (this.running()) {
      this.stop();
    }
    this.prompt.set(target.text);
    this.send();
  }

  startGoalLoop(condition: string, maxRounds: number) {
    const clean = condition.trim();
    if (!clean) return;
    const clamped = Math.max(1, Math.min(8, Math.round(maxRounds) || 3));
    this.goalLoop.set({
      active: true,
      condition: clean,
      maxRounds: clamped,
      currentRound: 0,
      lastVerdict: undefined,
    });
  }

  stopGoalLoop() {
    this.goalLoop.update((g) => ({ ...g, active: false }));
  }

  estimatedContextTokens(): number {
    const msgs = this.thread().messages;
    let chars = this.spec().system_prompt.length;
    for (const m of msgs) {
      for (const b of m.blocks) {
        if (b.type === 'text' || b.type === 'thinking') chars += b.text.length;
        else if (b.type === 'tool_result') chars += b.content.length;
        else if (b.type === 'tool_use') chars += b.input_json.length;
      }
    }
    const lastDetail = [...msgs]
      .reverse()
      .map((m) => this.details()[m.id])
      .find((d) => d?.usage?.input_tokens);
    if (lastDetail?.usage?.input_tokens) {
      return lastDetail.usage.input_tokens + (lastDetail.usage.output_tokens ?? 0);
    }
    return Math.round(chars / 3.6);
  }

  compactContext() {
    if (this.running()) return;
    const cur = this.thread();
    if (cur.messages.length <= 2) return;
    const keep = cur.messages.slice(-2);
    const summaryText = cur.messages
      .slice(0, -2)
      .map((m) => `${m.role}: ${textOf(m).slice(0, 140)}`)
      .join('\n');
    const compacted: Message = message('user', [
      {
        type: 'text',
        text: `[Compacted context summary (${cur.messages.length - 2} earlier messages)]\n${summaryText}`,
      },
    ]);
    this.resetSession();
    this.branch = true;
    this.thread.set({ ...cur, id: uuid(), messages: [compacted, ...keep] });
    void this.w.persist(this).catch(() => {});
  }

  exportMarkdown(): string {
    const b = this.spec();
    const lines = [`# ${b.name} — ${this.thread().title || 'Conversation'}`, ''];
    for (const m of this.thread().messages) {
      if (m.role === 'tool') continue;
      lines.push(`## ${m.role === 'user' ? 'User' : b.name}`);
      lines.push('');
      lines.push(textOf(m));
      lines.push('');
    }
    return lines.join('\n');
  }

  send() {
    if (this.active) {
      if (this.prompt().trim()) this.enqueuePrompt(this.prompt());
      return;
    }
    if (this.loading() || this.disposed || this.remote) return;
    const b = this.spec();
    const quoted = this.quote();
    const rawText = this.prompt().trim();
    const text = quoted
      ? `> ${quoted.author}: ${quoted.text.replace(/\n/g, '\n> ')}\n\n${rawText}`.trim()
      : rawText;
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
    const needsNode =
      b.backend === 'acp' ||
      b.tools ||
      b.mcp_tools ||
      b.browser_tools ||
      b.computer_tools ||
      b.memory_tools ||
      this.w.mode() === 'Local';
    if (needsNode && !this.node()) {
      this.w.fail('Bot machine is offline');
      return;
    }
    const user = message('user', blocks);
    const a: Flight = {
      id: uuid(),
      started: Date.now(),
      round: 0,
      permissions: new Map(),
      gateRequests: new Map(),
      gateWaiters: new Map(),
      user,
      text,
      attachments: this.attachments(),
      previous: this.thread(),
      mcpMap: new Map(),
    };
    this.active = a;
    this.running.set(true);
    this.w.notice.set('');
    this.prompt.set('');
    this.attachments.set([]);
    this.quote.set(null);
    if (!a.previous.messages.length)
      this.thread.set({ ...a.previous, title: text.slice(0, 48) || b.name });
    this.append(user);
    void (b.backend === 'api' ? this.stream(a) : this.acp(a)).catch((e) => this.failed(a, e));
  }

  node() {
    const id = this.spec().node_id;
    const effectiveId =
      this.w.host && this.w.info()?.paired_id && id === this.w.info()!.paired_id ? 'local' : id;
    return (this.w.mode() === 'Local' ? this.w.local : this.w.cloud)
      .nodes()
      .find((n) => n.online && n.node_id === effectiveId);
  }

  request(payload: object, id?: string) {
    if (!this.node()) throw Error('Bot machine is offline');
    return this.w.studio.request(this.spec().node_id, payload, id);
  }

  private isLocalEffectiveNode(): boolean {
    const id = this.spec().node_id;
    if (id === 'cloud-server') return false;
    const targetNode = this.node();
    if (targetNode?.is_cloud_workspace) return false;
    return (
      id === 'local' ||
      Boolean(this.w.host && this.w.info()?.paired_id && id === this.w.info()!.paired_id)
    );
  }

  private async recallMemoriesForPrompt(promptText: string, workspaceDir: string): Promise<MemoryItem[]> {
    const tokens = extractMemoryQueryTokens(promptText);
    const seen = new Map<string, MemoryItem>();
    const addItems = (items: MemoryItem[]) => {
      for (const item of items) {
        if (!item?.id || !item.content?.trim()) continue;
        if (!seen.has(item.id)) seen.set(item.id, item);
      }
    };
    const queries = tokens.length ? [...tokens.slice(0, 2), ''] : [''];
    for (const q of queries) {
      const r = await withShortTimeout(
        this.w.requestLocal({ op: 'memory.list', query: q || undefined }),
        1200,
      );
      if (r && r.op === 'memory.entries' && Array.isArray(r.items)) {
        addItems(r.items);
      }
    }
    const list = [...seen.values()];
    if (!list.length) return [];
    const normWs = workspaceDir.replace(/[\\/]+$/, '').toLowerCase();
    const score = (m: MemoryItem) => {
      let s = 0;
      const body = m.content.toLowerCase();
      for (const tok of tokens) {
        if (body.includes(tok.toLowerCase())) s += 10;
      }
      const mws = (m.workspace ?? '').replace(/[\\/]+$/, '').toLowerCase();
      if (normWs && mws && (mws === normWs || normWs.startsWith(mws + '/'))) s += 6;
      else if (!mws) s += 2;
      return s;
    };
    list.sort((a, b) => score(b) - score(a) || (b.updated_at_ms ?? 0) - (a.updated_at_ms ?? 0));
    return list.slice(0, 8);
  }

  private async assembleToolsAndPrompt(a: Flight): Promise<{ activeTools: ToolSpecDef[]; systemPrompt?: string }> {
    const b = this.spec();
    const activeTools: ToolSpecDef[] = [];
    const memory = !!b.memory_tools && this.isLocalEffectiveNode() && this.w.mode() === 'Local';
    if (a.round < 8) {
      if (b.tools) {
        activeTools.push(...workspaceTools);
        if ((this.node()?.agents.length ?? 0) > 0) activeTools.push(subagentToolSpec);
      }
      if (b.web_tools) activeTools.push(...webToolSpecs);
      if (b.mcp_tools && this.node()) {
        try {
          const r = await this.request({ op: 'local.mcp_tools_list', server_id: null });
          if (r.op === 'local.mcp_tools') {
            a.mcpMap.clear();
            for (const spec of r.tools as McpToolSpec[]) {
              const alias = sanitizeMcpName(spec.server_id, spec.name);
              a.mcpMap.set(alias, { server_id: spec.server_id, tool_name: spec.name });
              activeTools.push({
                name: alias,
                description: spec.description || `MCP tool ${spec.name} on ${spec.server_id}`,
                parameters: spec.input_schema || { type: 'object', properties: {} },
              });
            }
          }
        } catch {
          /* Ignore optional MCP discovery failures so base chat still runs */
        }
      }
      if (b.browser_tools) {
        activeTools.push({ name: 'browser', description: '', parameters: {} });
      }
      if (b.computer_tools) {
        activeTools.push({ name: 'computer', description: '', parameters: {} });
      }
      if (memory) {
        activeTools.push({ name: 'memory', description: '', parameters: {} });
      }
      if (
        b.web_tools ||
        (b.mcp_tools && a.mcpMap.size > 0) ||
        b.browser_tools ||
        b.computer_tools ||
        memory
      ) {
        activeTools.push({ name: 'activate_tool_group', description: '', parameters: {} });
      }
    }

    if (a.rulesPrompt === undefined && b.project_rules !== false && b.workspace_dir && this.node()) {
      a.rulesPrompt = '';
      try {
        if (b.ssh_host_id) {
          const chunks: string[] = [];
          for (const fname of SOUL_RULE_FILES) {
            try {
              const r = await this.request({
                op: 'sftp.read_file',
                ssh_host_id: b.ssh_host_id,
                path: b.workspace_dir.replace(/\/+$/, '') + '/' + fname,
                max_bytes: 65536,
              });
              if (r.op === 'local.fs_content' && r.content.trim()) {
                chunks.push(`# ${fname}\n\n${r.content.trim()}`);
              }
            } catch {
              /* Optional remote soul/rule file */
            }
          }
          a.rulesPrompt = chunks.join('\n\n');
        } else {
          const r = await this.request({ op: 'local.workspace_rules', workspace: b.workspace_dir });
          if (r.op === 'local.workspace_rules_loaded' && r.combined_prompt.trim()) {
            a.rulesPrompt = r.combined_prompt.trim();
          }
        }
      } catch {
        /* Optional rules endpoint */
      }
    }

    if (a.recalledMemories === undefined) {
      a.recalledMemories = [];
      const memCfg = this.w.v7Settings().memory;
      if (memory && memCfg.enabled && memCfg.auto_inject) {
        const recalled = await this.recallMemoriesForPrompt(a.text, b.workspace_dir);
        if (this.active === a) {
          a.recalledMemories = recalled;
          if (recalled.length > 0) {
            this.draft.update((d) => (d ? { ...d, recalledMemories: recalled } : null));
          }
        }
      }
    }

    const recalledSection =
      a.recalledMemories && a.recalledMemories.length > 0
        ? [
            '# Recalled Long-Term Memories',
            ...a.recalledMemories.map(
              (m) => `- ${m.workspace ? `[${m.workspace}] ` : ''}${m.content.trim()}`,
            ),
          ].join('\n')
        : '';

    const memoryProtocol = memory
      ? '# Memory Protocol\nWhen the user shares their preferred name, personal habits, technical preferences, long-term goals, or important decisions, proactively call memory_save to preserve high-signal facts. Avoid saving transient chit-chat.'
      : '';

    const parts = [
      b.system_prompt.trim(),
      a.rulesPrompt || '',
      recalledSection,
      memoryProtocol,
    ].filter(Boolean);
    return {
      activeTools,
      systemPrompt: parts.length ? parts.join('\n\n') : undefined,
    };
  }

  private async stream(a: Flight) {
    const b = this.spec();
    a.id = uuid();
    a.fold = new TurnAggregator(Date.now(), b.model);
    this.draft.set(fresh(b.model));
    const { activeTools, systemPrompt } = await this.assembleToolsAndPrompt(a);
    if (this.active !== a) return;
    const link = this.w.streamLinkForProvider(b.provider_id);
    a.streamMode = link.mode;
    await link.send(
      {
        op: 'bot.turn_start',
        thread_id: this.thread().id,
        provider_id: b.provider_id,
        model: b.model,
        messages: this.thread().messages,
        tools: activeTools,
        system_prompt: systemPrompt,
        temperature: b.temperature,
        reasoning_effort: b.effort || undefined,
        thinking_budget_tokens: b.budget ? Number(b.budget) : undefined,
        max_output_tokens: b.max ? Number(b.max) : undefined,
        parse_think_tags: b.parse,
        ...(b.fallback_targets?.length ? { fallback_targets: b.fallback_targets } : {}),
      },
      a.id,
    );
  }

  private async acp(a: Flight) {
    const b = this.spec();
    this.draft.set(fresh(b.agent));
    const blocks = [...a.user.blocks];
    if (!this.session) {
      const r = await this.request({
        op: 'acp.spawn',
        agent: b.agent,
        cwd: b.workspace_dir,
        ...(b.ssh_host_id ? { ssh_host_id: b.ssh_host_id } : {}),
      });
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
      if (p.op === 'bot.event' && p.thread_id === this.thread().id) {
        if (p.event.kind === 'permission_required') {
          const waiter = a.gateWaiters.get(p.event.session_id);
          if (waiter) {
            a.gateWaiters.delete(p.event.session_id);
            waiter(p.event);
          } else {
            a.gateRequests.set(p.event.session_id, p.event);
          }
          return;
        }
        if (p.event.kind === 'permission_resolved') {
          this.resolvePermission(a, p.event.request_id);
          return;
        }
      }
      const expectedMode = a.streamMode ?? this.w.mode();
      if (mode !== expectedMode || a.id !== f.id || f.target_node_id) return;
      if (p.op === 'error') throw Error(p.message);
      if (p.op === 'bot.event' && p.thread_id === this.thread().id && a.fold) this.event(a, p.event);
    } catch (e) {
      this.failed(a, e);
    }
  }

  private commitPendingBranch() {
    const pb = this.pendingBranch;
    if (!pb) return;
    this.pendingBranch = null;
    const t = this.thread();
    const newTail = t.messages.slice(pb.index);
    const newDetails = Object.fromEntries(
      newTail.filter((msg) => this.details()[msg.id]).map((msg) => [msg.id, this.details()[msg.id]]),
    );
    const cur = this.branches();
    const existing = cur[pb.index];
    let options: BranchOption[];
    if (existing) {
      options = existing.options.slice();
      options[existing.active] = pb.option;
      options.push({ messages: newTail, details: newDetails });
    } else {
      options = [pb.option, { messages: newTail, details: newDetails }];
    }
    this.branches.set({
      ...cur,
      [pb.index]: { active: options.length - 1, options },
    });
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
        this.draft.set({
          ...d,
          reason: d.reason + e.text,
          since: d.since ?? Date.now(),
          firstTokenAt: d.firstTokenAt ?? Date.now(),
        });
        break;
      case 'text_delta':
        this.draft.set({
          ...d,
          text: d.text + e.text,
          elapsed,
          firstTokenAt: d.firstTokenAt ?? Date.now(),
        });
        break;
      case 'tool_call_started':
        this.setTool(e.call_id, { kind: e.name, name: e.title || e.name, status: 'Calling' });
        break;
      case 'tool_call_status':
        this.setTool(e.call_id, { status: e.status, preview: e.output_preview });
        break;
      case 'tool_call_args_delta':
        this.setTool(e.call_id, {
          args: ((d.tools[e.call_id]?.args ?? '') + e.args_chunk).slice(0, 4096),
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
        if (e.resolved_model) reply.model_tag = e.resolved_model;
        this.append(reply);
        a.committed = true;
        const durationMs = Math.max(1, e.duration_ms ?? Date.now() - a.started);
        const ttftMs = e.ttft_ms ?? (d.firstTokenAt ? Math.max(1, d.firstTokenAt - a.started) : undefined);
        const outTokens = e.usage?.output_tokens ?? 0;
        const tokensPerSec =
          outTokens > 0 && durationMs > 0 ? Number(((outTokens / durationMs) * 1000).toFixed(1)) : undefined;
        const savedTokens = e.usage?.saved_input_tokens ?? 0;
        this.details.update((prev) => ({
          ...prev,
          [reply.id]: {
            tools: d.tools,
            elapsed,
            duration: durationMs,
            ttftMs,
            tokensPerSec,
            savedTokens,
            usage: e.usage,
            ...(a.recalledMemories?.length ? { recalledMemories: a.recalledMemories } : {}),
            ...(a.memoryUpdated ? { memoryUpdated: true } : {}),
          },
        }));
        const calls = reply.blocks.filter((b): b is Call => b.type === 'tool_use');
        const hasMemoryTools =
          !!this.spec().memory_tools &&
          this.isLocalEffectiveNode() &&
          this.w.mode() === 'Local';
        const hasTools =
          this.spec().tools ||
          this.spec().web_tools ||
          this.spec().mcp_tools ||
          this.spec().browser_tools ||
          this.spec().computer_tools ||
          hasMemoryTools;
        if (calls.length && hasTools && this.spec().backend === 'api') {
          void this.continue(a, reply.id, calls).catch((err) => this.failed(a, err));
          return;
        }
        this.commitPendingBranch();
        this.active = undefined;
        this.branch = false;
        this.running.set(false);
        this.approval.set(null);
        const replyText = textOf(reply);
        this.snippet.set((replyText || textOf(a.user)).slice(0, 100));
        this.updated.set(Date.now());
        void this.w.persist(this).catch((err) => this.w.fail(err));
        void this.w.refreshTokenSavings();
        if (this.w.mode() === 'Cloud') void this.w.refreshUsage();
        this.postTurnAutomation(replyText);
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

  private notifyApproval(title: string) {
    if (this.w.selected() !== this || this.w.view() !== 'Bot') {
      this.w.pushToast({
        title: t('toast.needsApproval', { name: this.spec().name }),
        detail: title,
        tone: 'warning',
        actionLabel: t('toast.review'),
        onAction: () => {
          this.w.view.set('Bot');
          void this.w.select(this);
        },
      });
    }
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
        const decision = this.w.needsMobileSignature()
          ? this.w.mobileDecision('acp', p.session_id, p.request_id, id, this.spec().node_id)
          : this.request({
              op: 'acp.decide',
              session_id: p.session_id,
              request_id: p.request_id,
              chosen_option_id: id,
            });
        void decision.catch((e) => this.failed(a, e));
      },
    });
    if (!this.approval()) this.approval.set(a.permissions.get(p.request_id)!);
    this.notifyApproval(p.title);
  }

  private allow(name: string, detail: string, patch?: string) {
    if (this.grants.has(name)) return Promise.resolve(true);
    this.notifyApproval(name);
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

  private waitForGatePermission(a: Flight, sessionId: string): Promise<Permission | null> {
    const existing = a.gateRequests.get(sessionId);
    if (existing) {
      a.gateRequests.delete(sessionId);
      return Promise.resolve(existing);
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        a.gateWaiters.delete(sessionId);
        resolve(null);
      }, 2000);
      a.gateWaiters.set(sessionId, (perm) => {
        clearTimeout(timer);
        resolve(perm);
      });
    });
  }

  private promptOnceGate(
    a: Flight,
    requestId: string,
    title: string,
    detail: string,
    options: { label: string; id: string }[],
  ): Promise<string> {
    this.notifyApproval(title);
    return new Promise((resolve) => {
      const entry: Pending = {
        title,
        detail,
        options,
        answer: (choice) => {
          this.resolvePermission(a, requestId);
          resolve(choice);
        },
      };
      a.permissions.set(requestId, entry);
      if (!this.approval()) this.approval.set(entry);
    });
  }

  private formatBrowserOutput(sessionId: string, output: BrowserOutput): string {
    const parts = [`[session_id=${sessionId}]`];
    if (output.text.trim()) parts.push(output.text.trim());
    if (output.webp_base64) parts.push('[Captured WebP screenshot]');
    return parts.join('\n');
  }

  private formatComputerReport(sessionId: string | null, output: ComputerReport): string {
    const parts: string[] = [];
    if (sessionId) parts.push(`[session_id=${sessionId}]`);
    if (output.doctor) parts.push(JSON.stringify(output.doctor));
    if (output.apps) parts.push(JSON.stringify(output.apps));
    if (output.text.trim()) parts.push(output.text.trim());
    if (output.png_base64) parts.push('[Captured PNG screenshot]');
    return parts.join('\n') || 'ok';
  }

  private async runBrowserTool(
    a: Flight,
    name: string,
    args: Record<string, unknown>,
    update: (patch: Partial<Tool>) => void,
  ): Promise<string> {
    const r = await this.request({
      op: 'bot.browser_tool_call',
      thread_id: this.thread().id,
      name,
      arguments: args,
    });
    if (r.op !== 'browser.session_output') throw Error('Unexpected browser response');
    const { session_id, output } = r;
    const gate = output.gate;
    if (gate) {
      if (gate.kind === 'human_verification_required') {
        throw Error(
          `Human verification required at ${gate.url}: ${gate.reason}. Stop immediately and ask the user to complete verification manually; do not retry or bypass.`,
        );
      }
      if (gate.kind === 'approval_required') {
        if (this.w.mode() !== 'Local') {
          throw Error(`Rejected: ${gate.reason}`);
        }
        update({ status: 'Review' });
        const perm = await this.waitForGatePermission(a, session_id);
        if (!perm || this.active !== a) {
          throw Error(`Rejected: ${gate.reason}`);
        }
        const choice = await this.promptOnceGate(
          a,
          perm.request_id,
          perm.title || `Browser ${gate.target_ref}: ${gate.label}`,
          perm.detail || gate.reason,
          perm.options.map((o) => ({ label: labels[o.kind], id: o.id })),
        );
        const allow = choice === 'once';
        await this.request({
          op: 'browser.decide',
          session_id,
          request_id: perm.request_id,
          allow,
        });
        if (!allow || this.active !== a) {
          throw Error(`Rejected: ${gate.reason}`);
        }
        update({ status: 'Running' });
        if (name === 'browser_batch' && Array.isArray(args.steps)) {
          const remaining = args.steps.slice(output.completed_steps);
          if (!remaining.length) return this.formatBrowserOutput(session_id, output);
          return this.runBrowserTool(a, name, { ...args, steps: remaining }, update);
        }
        return this.runBrowserTool(a, name, args, update);
      }
    }
    if (output.error) throw Error(output.error);
    return this.formatBrowserOutput(session_id, output);
  }

  private async runComputerTool(
    a: Flight,
    name: string,
    args: Record<string, unknown>,
    update: (patch: Partial<Tool>) => void,
  ): Promise<string> {
    const r = await this.request({
      op: 'bot.computer_tool_call',
      thread_id: this.thread().id,
      name,
      arguments: args,
    });
    if (r.op !== 'computer.output') throw Error('Unexpected computer response');
    const { session_id, output } = r;
    const gate = output.gate;
    if (gate) {
      if (gate.kind === 'approval_required') {
        if (this.w.mode() !== 'Local' || !session_id) {
          throw Error(`Rejected: ${gate.reason}`);
        }
        update({ status: 'Review' });
        const perm = await this.waitForGatePermission(a, session_id);
        if (!perm || this.active !== a) {
          throw Error(`Rejected: ${gate.reason}`);
        }
        const choice = await this.promptOnceGate(
          a,
          perm.request_id,
          perm.title || `Computer ${gate.target_ref}: ${gate.label}`,
          perm.detail || gate.reason,
          perm.options.map((o) => ({ label: labels[o.kind], id: o.id })),
        );
        const allow = choice === 'once';
        await this.request({
          op: 'computer.decide',
          session_id,
          request_id: perm.request_id,
          allow,
        });
        if (!allow || this.active !== a) {
          throw Error(`Rejected: ${gate.reason}`);
        }
        update({ status: 'Running' });
        if (name === 'computer_batch' && Array.isArray(args.steps)) {
          const remaining = args.steps.slice(output.completed_steps);
          if (!remaining.length) return this.formatComputerReport(session_id, output);
          return this.runComputerTool(a, name, { ...args, steps: remaining }, update);
        }
        return this.runComputerTool(a, name, args, update);
      }
      if (gate.kind === 'target_denied') {
        throw Error(gate.reason);
      }
      throw Error(gate.guidance);
    }
    if (output.error) throw Error(output.error);
    return this.formatComputerReport(session_id, output);
  }

  private requireMemoryAccess() {
    if (!this.spec().memory_tools || !this.isLocalEffectiveNode() || this.w.mode() !== 'Local')
      throw Error('Memory requires an enabled local Bot');
  }

  private async execute(a: Flight, c: Call, update: (patch: Partial<Tool>) => void) {
    const workspace = this.spec().workspace_dir;
    const args = JSON.parse(c.input_json || '{}');

    // Lazy tool-group activation
    if (c.name === 'activate_tool_group') {
      const group = typeof args.group === 'string' ? args.group.trim() : '';
      if (!group) throw Error('Missing tool group');
      if (group === 'browser') {
        await this.request({
          op: 'bot.browser_tool_call',
          thread_id: this.thread().id,
          name: 'activate_tool_group',
          arguments: { group: 'browser' },
        });
      } else if (group === 'computer') {
        await this.request({
          op: 'bot.computer_tool_call',
          thread_id: this.thread().id,
          name: 'activate_tool_group',
          arguments: { group: 'computer' },
        });
      } else if (group === 'memory') {
        this.requireMemoryAccess();
        await this.request({
          op: 'bot.memory_tool_call',
          thread_id: this.thread().id,
          name: 'activate_tool_group',
          arguments: { group: 'memory' },
        });
      }
      return `Activated tool group: ${group}`;
    }

    // Memory tools
    if (c.name.startsWith('memory_')) {
      this.requireMemoryAccess();
      const r = await this.request({
        op: 'bot.memory_tool_call',
        thread_id: this.thread().id,
        name: c.name,
        arguments: args,
      });
      if (r.op === 'memory.tool_output') {
        if (r.is_error) throw Error(r.content);
        if (c.name === 'memory_save' || c.name === 'memory_delete') {
          a.memoryUpdated = true;
        }
        return r.content;
      }
      throw Error('Unexpected memory tool response');
    }

    // BrowserUse tools
    if (c.name.startsWith('browser_')) {
      return this.runBrowserTool(a, c.name, args, update);
    }

    // ComputerUse tools
    if (c.name.startsWith('computer_')) {
      return this.runComputerTool(a, c.name, args, update);
    }

    // Web tools work in Local (Node RPC) OR Cloud (Hub REST, even with 0 paired nodes!)
    if (c.name === 'web_search') {
      const query = args.query;
      if (typeof query !== 'string' || !query.trim()) throw Error('Missing query');
      if (this.w.mode() === 'Cloud') {
        const res = await this.w.hub.api<{ results: WebSearchResult[] }>('web/search', 'POST', {
          query,
          max_results: 6,
        });
        return JSON.stringify(res.results);
      }
      const r = await this.request({ op: 'local.web_search', query, max_results: 6 });
      if (r.op === 'local.web_search_results') return JSON.stringify(r.results);
      throw Error('Web search failed');
    }
    if (c.name === 'fetch_url') {
      const url = args.url;
      if (typeof url !== 'string' || !url.trim()) throw Error('Missing url');
      if (this.w.mode() === 'Cloud') {
        const page = await this.w.hub.api<{
          url: string;
          title: string | null;
          content: string;
          truncated: boolean;
        }>('web/fetch', 'POST', { url });
        return (page.title ? `# ${page.title}\n` : '') + page.content;
      }
      const r = await this.request({ op: 'local.web_fetch', url });
      if (r.op === 'local.web_fetched')
        return (r.title ? `# ${r.title}\n` : '') + r.content;
      throw Error('Web fetch failed');
    }

    // MCP tool routing
    const mcp = a.mcpMap.get(c.name);
    if (mcp) {
      const r = await this.request({
        op: 'local.mcp_tool_call',
        server_id: mcp.server_id,
        tool_name: mcp.tool_name,
        arguments: args,
      });
      if (r.op === 'local.mcp_tool_result') {
        if (r.is_error) throw Error(r.content);
        return r.content;
      }
      throw Error('MCP tool call failed');
    }

    // Sub-agent delegation
    if (c.name === 'delegate_subagent') {
      const agent = args.agent,
        prompt = args.prompt;
      if (typeof agent !== 'string' || typeof prompt !== 'string' || !prompt.trim())
        throw Error('Missing agent or prompt');
      const r = await this.request({
        op: 'subagent.spawn',
        parent_session_id: null,
        agent,
        cwd: workspace,
        prompt,
        isolate_worktree: !!args.isolate_worktree,
        worktree_name: null,
      });
      if (r.op !== 'subagent.spawned') throw Error('Sub-agent spawn failed');
      const report = await this.w.studio.waitForSubagent(r.child_session_id);
      return JSON.stringify(report);
    }

    const path = args.path ?? '.';
    if (typeof path !== 'string') throw Error('Invalid path');
    const sshHostId = this.spec().ssh_host_id?.trim() || null;
    const remoteJoin = (rel: string) => {
      const clean = rel.trim();
      if (!clean || clean === '.') return workspace;
      if (clean.startsWith('/')) return clean;
      return workspace.replace(/\/+$/, '') + '/' + clean.replace(/^\.\//, '');
    };
    const run = (op: string, extra: object = {}) => this.request({ op, workspace, ...extra });
    const job = async (payload: object) => {
      if (this.active !== a) throw Error('Stopped');
      a.job = uuid();
      try {
        return await this.request(payload, a.job);
      } finally {
        a.job = undefined;
      }
    };
    if (sshHostId) {
      switch (c.name) {
        case 'list_dir': {
          const r = await this.request({
            op: 'sftp.list_dir',
            ssh_host_id: sshHostId,
            path: remoteJoin(path),
          });
          if (r.op === 'sftp.entries') return JSON.stringify(r.entries);
          break;
        }
        case 'read_file': {
          const r = await this.request({
            op: 'sftp.read_file',
            ssh_host_id: sshHostId,
            path: remoteJoin(path),
            max_bytes: 262144,
          });
          if (r.op === 'local.fs_content') return r.content + (r.truncated ? '\n[truncated]' : '');
          break;
        }
        case 'write_file': {
          const content = args.content;
          if (typeof content !== 'string') throw Error('Missing content');
          const targetPath = remoteJoin(path);
          const r = await this.request({
            op: 'sftp.diff',
            ssh_host_id: sshHostId,
            path: targetPath,
            content,
          });
          if (this.active !== a || r.op !== 'local.fs_diff_preview') throw Error('Preview failed');
          update({ path, diff: r.unified_diff, status: 'Review' });
          if (!(await this.allow(c.name, path, r.unified_diff)) || this.active !== a)
            throw Error('Write denied');
          const saved = await job({
            op: 'sftp.write_file',
            ssh_host_id: sshHostId,
            path: targetPath,
            content,
          });
          if (saved.op === 'local.fs_saved') return 'Saved ' + path;
          break;
        }
        case 'run_command': {
          const command = args.command;
          if (typeof command !== 'string' || !command.trim()) throw Error('Missing command');
          if (this.node()?.security_mode !== 'full_trust' && !(await this.allow(c.name, command)))
            throw Error('Command denied');
          this.w.terminalPool.recordMirrorCommand(this.spec().node_id, workspace, {
            callId: c.call_id,
            command,
            status: 'running',
            agentSessionId: this.spec().id,
          });
          const r = await job({
            op: 'ssh.exec',
            ssh_host_id: sshHostId,
            cwd: workspace,
            command,
          });
          if (r.op === 'local.exec_output') {
            const output =
              (r.timed_out ? 'Timed out' : 'Exit ' + r.exit_code) + '\n' + r.stdout + r.stderr;
            this.w.terminalPool.recordMirrorCommand(this.spec().node_id, workspace, {
              callId: c.call_id,
              command,
              output: r.stdout + r.stderr,
              status: r.timed_out || r.exit_code !== 0 ? 'failed' : 'completed',
              exitCode: r.timed_out ? 124 : r.exit_code,
              agentSessionId: this.spec().id,
            });
            if (r.timed_out || r.exit_code !== 0) throw Error(output);
            return output;
          }
          break;
        }
        case 'git_status': {
          const r = await this.request({
            op: 'ssh.git_status',
            ssh_host_id: sshHostId,
            cwd: workspace,
          });
          if (r.op === 'local.git_state') return JSON.stringify(r);
          break;
        }
        default:
          throw Error('Unknown tool: ' + c.name);
      }
      throw Error('Unexpected tool response');
    }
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
          this.w.terminalPool.recordMirrorCommand(this.spec().node_id, workspace, {
            callId: c.call_id,
            command,
            status: 'running',
            agentSessionId: this.spec().id,
          });
        }
        const r = await job(
          git ? { op: 'local.workspace_git', workspace } : { op: 'local.exec', workspace, command },
        );
        if (r.op === 'local.exec_output') {
          const output =
            (r.timed_out ? 'Timed out' : 'Exit ' + r.exit_code) + '\n' + r.stdout + r.stderr;
          if (!git && typeof command === 'string') {
            this.w.terminalPool.recordMirrorCommand(this.spec().node_id, workspace, {
              callId: c.call_id,
              command,
              output: r.stdout + r.stderr,
              status: r.timed_out || r.exit_code !== 0 ? 'failed' : 'completed',
              exitCode: r.timed_out ? 124 : r.exit_code,
              agentSessionId: this.spec().id,
            });
          }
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
    if (a.fold) {
      const link = a.streamMode === 'Cloud' ? this.w.cloud : this.w.link;
      void link.send({ op: 'bot.turn_cancel', thread_id: this.thread().id }).catch(() => {});
    }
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

  private postTurnAutomation(replyText: string) {
    if (this.disposed) return;
    const queued = this.queuedPrompts();
    if (queued.length > 0) {
      const [next, ...rest] = queued;
      this.queuedPrompts.set(rest);
      queueMicrotask(() => {
        if (!this.disposed && !this.running()) {
          this.prompt.set(next.text);
          this.send();
        }
      });
      return;
    }
    const loop = this.goalLoop();
    if (!loop.active) return;
    const nextRound = loop.currentRound + 1;
    if (nextRound >= loop.maxRounds) {
      this.goalLoop.set({
        ...loop,
        active: false,
        currentRound: nextRound,
        lastVerdict: 'Max rounds reached',
      });
      return;
    }
    this.goalLoop.set({ ...loop, currentRound: nextRound });
    void (async () => {
      let achieved = false;
      let reason = '';
      try {
        const r = await this.w.assist('goal_verdict', replyText, undefined, loop.condition);
        if (r.op === 'ai.assist_result') {
          achieved = r.achieved === true;
          reason = r.text;
        }
      } catch {
        achieved =
          replyText.toLowerCase().includes('all tests pass') ||
          replyText.toLowerCase().includes('goal achieved');
      }
      if (this.disposed || !this.goalLoop().active) return;
      if (achieved) {
        this.goalLoop.set({
          ...this.goalLoop(),
          active: false,
          lastVerdict: reason || 'Achieved',
        });
        return;
      }
      this.goalLoop.update((g) => ({ ...g, lastVerdict: reason || undefined }));
      if (!this.running()) {
        this.prompt.set(
          `[Goal Loop ${nextRound + 1}/${loop.maxRounds}] Continue toward goal: ${loop.condition}`,
        );
        this.send();
      }
    })();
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
