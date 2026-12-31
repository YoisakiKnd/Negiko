export const protocols = {
  openai_responses: 'Responses',
  openai_completions: 'Completions',
  anthropic_messages: 'Messages',
} as const;
export const scopes = { shared: 'Shared', personal: 'Personal', local: 'Local' } as const;
export const policies = {
  local_only: 'Local only',
  prompt_high_risk: 'Prompt high risk',
  full_trust: 'Full trust',
} as const;
export type Scope = keyof typeof scopes;
export type Policy = keyof typeof policies;
export type Mode = 'Local' | 'Cloud';
export type Provider = {
  provider_id: string;
  display_name: string;
  protocol: keyof typeof protocols;
  badge: Scope;
  models: { id: string; display_name?: string | null }[];
};
export type Choice = { provider: Provider; model: string };
export type User = {
  id: string;
  username: string;
  role: 'admin' | 'member';
  daily_token_quota: number | null;
};
export type Session = { user: User; token: string };
export type NodeInfo = {
  node_id: string;
  display_name: string;
  online: boolean;
  security_mode: Policy;
  agents: string[];
  recipes: string[];
  allowed_roots: string[];
};
export type LocalInfo = { node: NodeInfo; paired_id: string | null; hub_enabled: boolean };

export type Block =
  | { type: 'thinking' | 'text'; text: string; signature?: string | null }
  | { type: 'tool_use'; call_id: string; name: string; input_json: string }
  | { type: 'tool_result'; call_id: string; content: string; is_error: boolean }
  | { type: 'image'; mime_type: string; data_base64: string };
export type Message = {
  id: string;
  role: 'system' | 'assistant' | 'user' | 'tool';
  blocks: Block[];
  created_at_ms: number;
  model_tag: string | null;
};
export type Summary = { id: string; title: string; active_provider_id?: string; active_model?: string };
export type Thread = Summary & { messages: Message[] };
export type StreamEvent =
  | { kind: 'turn_started'; turn_id: string }
  | { kind: 'text_delta' | 'thinking_delta'; text: string }
  | { kind: 'tool_call_started'; call_id: string; name: string; title?: string }
  | {
      kind: 'tool_call_status';
      call_id: string;
      status: string;
      output_preview?: string;
      locations?: FileLocation[];
    }
  | { kind: 'tool_call_args_delta'; call_id: string; args_chunk: string }
  | { kind: 'turn_completed'; response_id?: string | null; stop_reason: string; usage?: Usage | null }
  | { kind: 'error'; code: string; message: string };
export type Frame = {
  id: string;
  target_node_id?: string;
  payload:
    | StudioOp
    | { op: 'node.pong'; timestamp_ms: number }
    | { op: 'node.presence'; nodes: NodeInfo[] }
    | { op: 'bot.event'; thread_id: string; event: AgentEvent }
    | { op: 'ssh.auth_prompt'; prompt_id: string; host_id: string; prompt: string; echo: boolean }
    | { op: 'error'; code: string; message: string }
    | { op: 'ack' }
    | { op: 'node.policy'; security_mode: Policy };
};
export const uuid = () => crypto.randomUUID();
export const blank = (): Thread => ({ id: uuid(), title: 'New thread', messages: [] });

export type AgentDriver = 'acp' | 'pi_rpc';
export type PromptDelivery = 'immediate' | 'steer' | 'follow_up';
export type CliChoice = {
  id: string;
  name: string;
  description?: string | null;
  provider?: string | null;
  group?: string | null;
};
export type CliConfigOption = {
  id: string;
  name: string;
  description?: string | null;
  category?: string | null;
  current_value: string;
  options: CliChoice[];
};
export type SlashCommand = {
  name: string;
  description: string;
  input_hint?: string | null;
};
export type PlanItem = {
  content: string;
  priority: string;
  status: string;
};
export type CliSessionState = {
  driver: AgentDriver;
  external_session_id?: string | null;
  current_model?: string | null;
  current_provider?: string | null;
  available_models: CliChoice[];
  thinking_level?: string | null;
  available_thinking_levels: string[];
  current_mode?: string | null;
  available_modes: CliChoice[];
  config_options: CliConfigOption[];
  slash_commands: SlashCommand[];
  context_tokens?: number | null;
  context_window?: number | null;
  context_percent?: number | null;
  cost_usd?: number | null;
};
export type SavedAttachment = {
  name: string;
  mime_type?: string | null;
  size_bytes?: number | null;
};
export type SavedTool = {
  call_id: string;
  name: string;
  title?: string | null;
  status: string;
  output_preview?: string | null;
  locations?: FileLocation[];
};
export type SavedDiff = {
  call_id: string;
  path: string;
  unified_diff: string;
};
export type SavedPermission = {
  request_id: string;
  title: string;
  detail?: string | null;
  chosen_option_id: string;
  decided_by: string;
};
export type SavedStudioTurn = {
  prompt: string;
  attachments?: SavedAttachment[];
  thinking: string;
  text: string;
  tools?: SavedTool[];
  diffs?: SavedDiff[];
  permissions?: SavedPermission[];
  usage?: Usage | null;
  stop_reason?: string | null;
  model?: string | null;
  cost_usd?: number | null;
  context_tokens?: number | null;
  context_window?: number | null;
  duration_ms?: number | null;
};
export type StudioSessionRecord = {
  id: string;
  node_id: string;
  ssh_host_id?: string | null;
  cwd: string;
  worktree_path?: string | null;
  agent_or_program: string;
  kind: 'acp' | 'pty';
  driver?: AgentDriver | null;
  external_session_id?: string | null;
  parent_id?: string | null;
  recipe_id?: string | null;
  title: string;
  renamed?: boolean;
  created_at_ms: number;
  updated_at_ms: number;
  closed_reason?: string | null;
  turns?: SavedStudioTurn[];
};

export type FileLocation = { path: string; line?: number | null; column?: number | null };
export type Decision = { id: string; label: string; kind: 'allow_once' | 'allow_session' | 'deny' };
export type Permission = {
  kind: 'permission_required';
  request_id: string;
  session_id: string;
  title: string;
  detail: string;
  options: Decision[];
};
export type Diff = { kind: 'diff_generated'; call_id: string; path: string; unified_diff: string };
export type AgentEvent =
  | StreamEvent
  | Permission
  | Diff
  | { kind: 'session_state'; state: CliSessionState }
  | { kind: 'plan_updated'; entries: PlanItem[] }
  | { kind: 'permission_resolved'; request_id: string; chosen_option_id: string; decided_by: string };
export type GitState = {
  op: 'local.git_state';
  is_repo?: boolean;
  branch: string | null;
  upstream?: string | null;
  ahead?: number;
  behind?: number;
  changes: {
    path: string;
    index_status: string;
    worktree_status: string;
    original_path?: string | null;
  }[];
  worktrees: string[];
};
export type GitSyncAction = 'fetch' | 'pull' | 'push';
export type GitCommitEntry = {
  hash: string;
  short_hash: string;
  subject: string;
  author: string;
  relative_time: string;
  refs?: string[];
};
export type GitStashEntry = {
  index: number;
  message: string;
  relative_time: string;
};
export type FileEntry = { name: string; is_dir: boolean; size_bytes: number | null };
export type Usage = {
  saved_input_tokens?: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  reasoning_tokens: number;
};

export type TokenSavingsSnapshot = {
  raw_tool_tokens: number;
  compressed_tool_tokens: number;
  saved_tool_tokens: number;
  dedup_hits: number;
  lazy_schema_saved_tokens: number;
  provider_cache_read_tokens: number;
  provider_cache_write_tokens: number;
  provider_uncached_input_tokens: number;
};

export type BrowserGate =
  | { kind: 'human_verification_required'; reason: string; url: string }
  | { kind: 'approval_required'; target_ref: string; label: string; reason: string };

export type BrowserOutput = {
  text: string;
  delta: boolean;
  raw_tokens: number;
  emitted_tokens: number;
  completed_steps: number;
  gate?: BrowserGate | null;
  error?: string | null;
  webp_base64?: string | null;
};

export type ComputerDoctorReport = {
  platform: string;
  ax_trusted: boolean;
  window_capture_ready: boolean;
  guidance: string;
};

export type ComputerRect = { x: number; y: number; w: number; h: number };

export type WindowSummary = {
  window_id: number;
  title: string;
  bounds: ComputerRect;
  onscreen: boolean;
};

export type DesktopAppInfo = {
  pid: number;
  bundle_id: string;
  name: string;
  windows: WindowSummary[];
  frontmost: boolean;
};

export type ComputerGate =
  | { kind: 'ax_permission_required'; guidance: string }
  | { kind: 'window_capture_required'; guidance: string }
  | { kind: 'approval_required'; target_ref: string; label: string; reason: string }
  | { kind: 'target_denied'; reason: string }
  | { kind: 'unsupported_platform'; guidance: string };

export type ComputerReport = {
  text: string;
  delta: boolean;
  completed_steps: number;
  raw_ax_tokens: number;
  emitted_tokens: number;
  ax_coverage_score: number;
  gate?: ComputerGate | null;
  error?: string | null;
  png_base64?: string | null;
  doctor?: ComputerDoctorReport | null;
  apps?: DesktopAppInfo[] | null;
};

export type SshAuthPrompt = {
  prompt_id: string;
  host_id: string;
  prompt: string;
  echo: boolean;
  mode: Mode;
  target_node_id?: string | null;
};
export type AgentDefinition = {
  driver?: AgentDriver;
  id: string;
  label: string;
  command: string;
  args: string[];
  env: Record<string, string>;
};
export type RecipeDefinition = Omit<AgentDefinition, 'env' | 'driver'> & { run_in_pty: boolean };
export type WorktreeInfo = {
  path: string;
  branch: string | null;
  head: string;
  is_main: boolean;
  is_managed: boolean;
};
export type WebSearchResult = { title: string; url: string; snippet: string };
export type McpTransport =
  | { type: 'stdio'; command: string; args?: string[]; env?: Record<string, string> }
  | { type: 'http'; url: string; headers?: Record<string, string> };
export type McpServerDefinition = {
  id: string;
  label: string;
  enabled: boolean;
  transport: McpTransport;
};
export type McpToolSpec = {
  server_id: string;
  name: string;
  description?: string | null;
  input_schema: Record<string, unknown>;
};
export type SubagentReport = {
  child_session_id: string;
  parent_session_id?: string | null;
  agent: string;
  cwd: string;
  worktree_path?: string | null;
  branch?: string | null;
  status: string;
  summary_text: string;
  changed_files: string[];
  usage?: Usage | null;
  duration_ms: number;
};
export type AccountUsage = {
  daily_used_tokens: number;
  daily_token_quota: number | null;
  remaining_percent: number | null;
  online_nodes: number;
};

export type SshHostProfile = {
  id: string;
  label: string;
  host: string;
  user?: string | null;
  port?: number | null;
  identity_file?: string | null;
  jump_host?: string | null;
  local_forwards?: string[];
  remote_forwards?: string[];
  default_dir?: string | null;
};

export type ProcessMetric = {
  pid: number;
  name: string;
  cpu_percent: number;
  memory_bytes: number;
};

export type MonitorData = {
  cpu_percent: number;
  cores: number;
  mem_used_bytes: number;
  mem_total_bytes: number;
  disk_used_bytes: number;
  disk_total_bytes: number;
  disk_mount?: string | null;
  net_down_bps?: number | null;
  net_up_bps?: number | null;
  top_processes: ProcessMetric[];
  latency_ms?: number | null;
  sampled_at_ms: number;
};

export type WorkspaceNotice = {
  id: string;
  kind: 'command' | 'agent' | 'sftp' | 'monitor';
  title: string;
  detail: string;
  tone: 'success' | 'warning' | 'danger';
  paneId?: string;
  timestamp: number;
};

export type NodeConfig = {
  op: 'local.config_state';
  agents: AgentDefinition[];
  recipes: RecipeDefinition[];
  allowed_roots: string[];
  mcp_servers?: McpServerDefinition[];
};
export type StudioOp =
  | NodeConfig
  | { op: 'local.studio_sessions'; sessions: StudioSessionRecord[] }
  | { op: 'local.studio_session'; session: StudioSessionRecord }
  | { op: 'local.mcp_tools'; tools: McpToolSpec[] }
  | { op: 'local.mcp_tool_result'; content: string; is_error: boolean }
  | { op: 'local.workspace_rules_loaded'; files: string[]; combined_prompt: string }
  | { op: 'local.web_fetched'; url: string; title: string | null; content: string; truncated: boolean }
  | { op: 'local.web_search_results'; results: WebSearchResult[] }
  | { op: 'local.fs_saved'; sha256: string }
  | { op: 'local.git_diff_preview'; path: string | null; unified_diff: string; truncated: boolean }
  | { op: 'local.git_committed'; commit_hash: string; summary: string }
  | { op: 'local.git_commits'; commits: GitCommitEntry[] }
  | { op: 'local.git_stashes'; entries: GitStashEntry[] }
  | { op: 'local.git_branch_list'; current: string | null; branches: string[]; worktrees: WorktreeInfo[] }
  | { op: 'local.worktree_created'; worktree: WorktreeInfo }
  | { op: 'local.worktree_merged'; commit_hash: string; removed: boolean }
  | {
      op: 'subagent.spawned';
      child_session_id: string;
      driver?: AgentDriver;
      external_session_id?: string | null;
      cwd: string;
      worktree_path?: string | null;
      branch?: string | null;
    }
  | { op: 'subagent.completed'; report: SubagentReport }
  | { op: 'local.fs_diff_preview'; revision: string; path: string; unified_diff: string }
  | {
      op: 'local.exec_output';
      exit_code: number | null;
      stdout: string;
      stderr: string;
      timed_out: boolean;
    }
  | {
      op: 'acp.spawned';
      session_id: string;
      driver?: AgentDriver;
      external_session_id?: string | null;
    }
  | { op: 'pty.opened'; session_id: string }
  | { op: 'pty.foreground_state'; session_id: string; foreground_program: string | null; live_cwd?: string | null }
  | { op: 'token.savings_state'; snapshot: TokenSavingsSnapshot }
  | { op: 'browser.session_output'; session_id: string; output: BrowserOutput }
  | { op: 'computer.output'; session_id: string | null; output: ComputerReport }
  | { op: 'ssh.host_entries'; configured: SshHostProfile[]; discovered: SshHostProfile[] }
  | { op: 'sftp.entries'; path: string; entries: FileEntry[] }
  | ({ op: 'monitor.snapshot' } & MonitorData)
  | { op: 'acp.closed'; session_id: string; reason: string }
  | { op: 'acp.event'; session_id: string; event: AgentEvent }
  | { op: 'pty.closed'; session_id: string; exit_code: number | null }
  | GitState
  | { op: 'local.fs_entries'; entries: FileEntry[] }
  | { op: 'local.fs_content'; content: string; truncated: boolean }
  | { op: 'local.recipe_started'; run_id: string; pty_session_id: string | null }
  | { op: 'local.recipe_finished'; run_id: string; exit_code: number | null; output: string };
