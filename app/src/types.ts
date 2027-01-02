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
  disabled?: boolean;
  pinned?: boolean;
  timeout_secs?: number | null;
  key_routes?: { id: string; pattern: string }[];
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
  is_cloud_workspace?: boolean;
  security_mode: Policy;
  agents: string[];
  recipes: string[];
  allowed_roots: string[];
};
export type LocalInfo = {
  node: NodeInfo;
  paired_id: string | null;
  paired_origin?: string | null;
  hub_enabled: boolean;
};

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
  | { kind: 'turn_completed'; response_id?: string | null; stop_reason: string; usage?: Usage | null; ttft_ms?: number; duration_ms?: number; resolved_model?: string }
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

export type TokenSavingsSourceStat = {
  source: string;
  raw_tokens: number;
  compressed_tokens: number;
  saved_tokens: number;
  calls: number;
  avg_time_us: number;
};

export type TokenSavingsEntry = {
  dedup_hit: boolean;
  source: string;
  timestamp_ms: number;
  raw_tokens: number;
  compressed_tokens: number;
  saved_tokens: number;
  duration_us: number;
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
  by_source?: TokenSavingsSourceStat[];
  recent?: TokenSavingsEntry[];
};

export type TokenPreviewResult = {
  raw_tokens: number;
  compressed_tokens: number;
  saved_tokens: number;
  duration_us: number;
  compressed: string;
};

export type BrowserDriver = 'extension_relay' | 'isolated_cdp';

export type BrowserRelayStatus = {
  connected: boolean;
  browser_name?: string | null;
  extension_version?: string | null;
  extension_dir: string;
  relay_port: number;
  attached_tabs: number;
  auth_token_preview: string;
};

export type BrowserConfig = {
  driver: BrowserDriver;
  chrome_path: string | null;
  headless: boolean;
  viewport_w: number;
  viewport_h: number;
  allowed_local_ports: number[];
  require_high_risk_approval: boolean;
  webp_quality: number;
};

export type ComputerConfig = {
  ask_before_new_app: boolean;
  strict_high_risk: boolean;
  action_logging: boolean;
};

export type ApprovedAppEntry = {
  bundle_id: string;
  app_name: string;
  last_used_at_ms?: number | null;
  approved_at_ms: number;
};

export type ComputerActionLogEntry = {
  saved_tokens: number;
  timestamp_ms: number;
  bundle_id: string;
  action_summary: string;
  window_title: string;
  outcome: string;
};

export type SkillSource = 'personal' | 'claude' | 'codex' | 'project';

export type SkillSummary = {
  id: string;
  name: string;
  description: string;
  source: SkillSource;
  path: string;
  enabled: boolean;
  content?: string;
};

export type PromptTemplate = {
  id: string;
  name?: string;
  title: string;
  pinned: boolean;
  category: string;
  content: string;
  updated_at_ms?: number;
};

export type MemoryItem = {
  id: string;
  content: string;
  tags: string[];
  source: string;
  workspace?: string | null;
  created_at_ms: number;
  updated_at_ms: number;
};

export type SearchHit = {
  id: string;
  kind: 'bot' | 'studio' | 'studio_session' | 'terminal' | 'memory' | 'skill';
  title: string;
  snippet: string;
  target_id?: string;
  updated_at_ms: number;
  workspace?: string | null;
};

export type CronJob = {
  id: string;
  name: string;
  schedule: string;
  enabled: boolean;
  kind: 'command' | 'recipe';
  command?: string | null;
  args?: string[];
  recipe_id?: string | null;
  cwd: string;
  last_output?: string | null;
  last_run_ms?: number | null;
  last_status?: string | null;
};

export type SecretEntry = {
  name: string;
  hint: string;
  description?: string | null;
  updated_at_ms?: number;
};

export type ProbeResult = {
  ok: boolean;
  latency_ms: number;
  summary: string;
  details: string[];
};

export type ActivePortInfo = {
  port: number;
  pid: number;
  process?: string;
  process_name?: string;
  url: string;
};

export type BotRoomMessage = {
  id: string;
  sender_kind?: 'user' | 'bot';
  author_kind?: 'user' | 'bot';
  sender_id?: string;
  author_id?: string;
  sender_name?: string;
  author_name?: string;
  sender_color?: string;
  text: string;
  timestamp_ms?: number;
  created_at_ms?: number;
};

export type BotRoom = {
  id: string;
  name?: string;
  title?: string;
  goal: string;
  workspace_dir: string;
  bot_ids: string[];
  max_rounds: number;
  paused?: boolean;
  budget_tokens?: number | null;
  used_tokens?: number;
  messages: BotRoomMessage[];
  updated_at_ms: number;
};

export type FallbackTarget = {
  provider_id: string;
  model: string;
};

export type WebSearchEngine = 'duckduckgo' | 'brave' | 'tavily' | 'searxng';

export type NegikoSettings = {
  general: {
    tool_model?: string | null;
    vision_enabled: boolean;
    vision_model?: string | null;
    default_harness: string;
    startup_view: 'last' | 'Bot' | 'Studio';
    keep_awake: boolean;
  };
  chat: {
    send_key: 'enter' | 'mod_enter';
    fold_thinking: boolean;
    tool_expand: 'commands_only' | 'collapsed' | 'auto';
    copy_on_select: boolean;
    auto_compact_pct: 70 | 80 | 90;
    inflight_behavior: 'follow_up' | 'steer';
    default_shell: string;
    cursor_blink: boolean;
    confirm_close_terminal: boolean;
  };
  toksave: {
    enabled: boolean;
    cli_folding: boolean;
    ansi_scrub: boolean;
    read_dedup: boolean;
    skeleton_lines: number;
    strip_lockfile_diffs: boolean;
    lazy_tool_schema: boolean;
    prompt_cache_pin: boolean;
    tool_token_budget: number;
  };
  memory: {
    enabled: boolean;
    auto_inject: boolean;
  };
  web_search: {
    engine: WebSearchEngine;
    secret_name: string | null;
    endpoint: string | null;
  };
  proxy: {
    http_proxy: string;
    socks5_proxy: string;
    no_proxy?: string;
    scope_llm: boolean;
    scope_search: boolean;
    scope_mcp: boolean;
  };
  terminal: {
    shell_integration: boolean;
  };
};

export type PtySessionInfo = {
  session_id: string;
  cwd: string;
  ssh_host_id?: string | null;
  title: string;
  kind: 'shell' | 'agent_native' | 'agent_exec';
  owner_agent_session_id?: string | null;
  shell_integration: 'none' | 'osc133';
  pinned: boolean;
  created_at_ms: number;
  exited: boolean;
  exit_code?: number | null;
};

export type BlockSource = 'shell' | 'agent_pty' | 'agent_mirror';

export type CommandBlock = {
  block_id: string;
  session_id: string;
  seq: number;
  command: string;
  cwd?: string | null;
  started_at_ms: number;
  finished_at_ms?: number | null;
  exit_code?: number | null;
  source: BlockSource;
  agent_session_id?: string | null;
  output_bytes: number;
};

export type NativeAgentCatalogEntry = {
  id: string;
  label: string;
  available: boolean;
  version?: string | null;
  default_mode: 'structured' | 'native_pty';
};

export type AgentStateInfo = {
  agent_session_id: string;
  pty_session_id?: string | null;
  agent: string;
  cwd: string;
  driver: 'structured' | 'native_pty';
  state: 'starting' | 'working' | 'waiting_approval' | 'idle' | 'done' | 'error' | 'unknown';
  source: 'structured' | 'hook' | 'osc' | 'screen';
  prompt_excerpt?: string | null;
  last_reply_excerpt?: string | null;
  updated_at_ms: number;
};

export type InFlightItem = {
  id: string;
  text: string;
  mode: 'follow_up' | 'steer';
  created_at_ms: number;
};

export type GoalLoopState = {
  active: boolean;
  condition: string;
  maxRounds: number;
  currentRound: number;
  lastVerdict?: string;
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
  tui_command?: string | null;
  tui_args?: string[];
  env: Record<string, string>;
};
export type CliAccountKind = 'isolated_home' | 'api_key';
export type CliAccountProfile = {
  id: string;
  cli_id: string;
  label: string;
  kind: CliAccountKind;
  home_dir?: string | null;
  has_api_key: boolean;
  api_key_masked?: string | null;
  base_url?: string | null;
  extra_env?: Record<string, string>;
  logged_in: boolean;
  auth_summary?: string | null;
  created_at_ms: number;
};
export type CliDefaultAccountStatus = {
  cli_id: string;
  logged_in: boolean;
  auth_summary?: string | null;
  active_profile_id?: string | null;
};
export type CliQuotaWindow = {
  id: string;
  label: string;
  window_minutes: number;
  remaining_percent: number;
  resets_at_ms?: number | null;
};
export type CliQuotaEntry = {
  cli_id: string;
  label: string;
  plan?: string | null;
  account_summary?: string | null;
  windows: CliQuotaWindow[];
  updated_at_ms?: number | null;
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

export type PairedMobileDevice = {
  device_id: string;
  device_name: string;
  platform: string;
  ed25519_pubkey_b64: string;
  x25519_pubkey_b64: string;
  can_approve_high_risk: boolean;
  paired_at_ms: number;
  last_seen_ms: number;
};

export type MobileGatewayConfig = {
  lan_enabled: boolean;
  bind_port: number;
  static_web_dir?: string | null;
};

export type MobileState = {
  config: MobileGatewayConfig;
  listening_addr?: string | null;
  lan_urls: string[];
  node_ed25519_pubkey_b64: string;
  node_x25519_pubkey_b64: string;
  devices: PairedMobileDevice[];
};

export type MobilePairTicket = {
  ticket_id: string;
  pin: string;
  pairing_uri: string;
  qr_svg: string;
  lan_urls: string[];
  node_ed25519_pubkey_b64: string;
  node_x25519_pubkey_b64: string;
  expires_at_ms: number;
};

export type MobilePairClaimed = {
  device_id: string;
  session_token: string;
  node_display_name: string;
  node_ed25519_pubkey_b64: string;
  node_x25519_pubkey_b64: string;
};

export type PendingApprovalSummary = {
  kind: 'acp' | 'browser' | 'computer' | 'ssh_auth' | string;
  session_id: string;
  request_id: string;
  title: string;
  detail: string;
  options: Decision[];
  created_at_ms: number;
};

export type MissionTaskStatus =
  | 'pending'
  | 'ready'
  | 'running'
  | 'verifying'
  | 'review'
  | 'merged'
  | 'failed'
  | 'skipped';

export type MissionStatus = 'draft' | 'running' | 'paused' | 'completed' | 'failed';

export type MissionTask = {
  id: string;
  title: string;
  prompt: string;
  agent: string;
  depends_on: string[];
  status: MissionTaskStatus;
  isolate_worktree: boolean;
  branch?: string | null;
  worktree_path?: string | null;
  session_id?: string | null;
  diff_additions: number;
  diff_deletions: number;
  changed_files: string[];
  verify_command?: string | null;
  verify_passed?: boolean | null;
  verify_output: string;
  error?: string | null;
  summary_text: string;
  duration_ms: number;
};

export type MissionBoard = {
  id: string;
  title: string;
  goal: string;
  workspace_dir: string;
  base_branch?: string | null;
  max_parallel: number;
  status: MissionStatus;
  tasks: MissionTask[];
  created_at_ms: number;
  updated_at_ms: number;
};

export type SshDaemonStatus = {
  ssh_host_id: string;
  os: string;
  arch: string;
  negikod_installed: boolean;
  negikod_path?: string | null;
  negikod_version?: string | null;
  daemon_running: boolean;
  hub_connected: boolean;
  detail: string;
};

export type PreviewFileMatch = { path: string; line: number; snippet: string };

export type PickedElementContext = {
  tag: string;
  element_id?: string | null;
  classes: string[];
  text: string;
  dom_path: string;
  rect?: ComputerRect | null;
  matched_files: PreviewFileMatch[];
  prompt_snippet: string;
};

export type ImChannelKind = 'telegram' | 'discord' | 'feishu' | 'webhook';

export type ImChannelProfile = {
  id: string;
  name: string;
  kind: ImChannelKind;
  enabled: boolean;
  token_secret?: string | null;
  webhook_url?: string | null;
  api_base?: string | null;
  allowed_senders: string[];
  default_chat_id?: string | null;
  target_kind: 'bot' | 'room' | 'cron_only';
  target_provider_id?: string | null;
  target_model?: string | null;
  system_prompt?: string | null;
  notify_cron: boolean;
  notify_approvals: boolean;
  connected: boolean;
  last_error?: string | null;
  messages_handled: number;
};

export type VoiceSttDriver = 'local_whisper' | 'openai_compatible';
export type VoiceTtsDriver = 'system_native' | 'openai_compatible';

export type VoiceConfig = {
  stt_enabled: boolean;
  tts_enabled: boolean;
  auto_read_replies: boolean;
  stt_driver: VoiceSttDriver;
  tts_driver: VoiceTtsDriver;
  stt_provider_id?: string | null;
  stt_model: string;
  stt_language: string;
  local_whisper_bin?: string | null;
  local_whisper_model_path?: string | null;
  tts_provider_id?: string | null;
  tts_model: string;
  tts_voice: string;
  tts_rate: number;
};

export type VoiceDoctorReport = {
  local_whisper_available: boolean;
  local_whisper_path?: string | null;
  system_tts_available: boolean;
  system_tts_engine: string;
  system_voices: string[];
  recorder_available: boolean;
  recorder_engine?: string | null;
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
  | { op: 'local.git_cloned'; path: string }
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
  | { op: 'pty.entries'; sessions: PtySessionInfo[] }
  | { op: 'pty.session_updated'; session: PtySessionInfo }
  | { op: 'pty.blocks'; session_id: string; blocks: CommandBlock[] }
  | { op: 'pty.block_output'; block: CommandBlock; output: string; truncated: boolean }
  | { op: 'pty.foreground_state'; session_id: string; foreground_program: string | null; live_cwd?: string | null }
  | { op: 'agent.native_catalog_state'; agents: NativeAgentCatalogEntry[] }
  | {
      op: 'cli.accounts_state';
      defaults: CliDefaultAccountStatus[];
      profiles: CliAccountProfile[];
    }
  | {
      op: 'cli.quota_state';
      entries: CliQuotaEntry[];
    }
  | { op: 'agent.native_spawned'; agent_session_id: string; pty_session_id: string; cwd: string }
  | { op: 'agent.state'; info: AgentStateInfo }
  | { op: 'agent.states'; agents: AgentStateInfo[] }
  | { op: 'token.savings_state'; snapshot: TokenSavingsSnapshot }
  | ({ op: 'token.preview_compressed' } & TokenPreviewResult)
  | { op: 'settings.state'; settings: Partial<NegikoSettings> }
  | { op: 'browser.config_state'; config: BrowserConfig; relay: BrowserRelayStatus }
  | { op: 'browser.relay_token_value'; token: string }
  | {
      op: 'computer.config_state';
      config: ComputerConfig;
      approvals: ApprovedAppEntry[];
    }
  | { op: 'computer.action_log'; entries: ComputerActionLogEntry[] }
  | {
      op: 'computer.window_captured';
      pid: number;
      window_id: number;
      png_base64: string;
      title: string;
      app_name: string;
      width?: number;
      height?: number;
    }
  | { op: 'skills.entries'; skills: SkillSummary[]; personal_dir: string }
  | { op: 'skills.content'; id: string; content: string; path: string }
  | { op: 'prompts.entries'; templates: PromptTemplate[] }
  | { op: 'memory.entries'; items: MemoryItem[]; total?: number }
  | { op: 'search.results'; hits: SearchHit[] }
  | { op: 'cron.entries'; jobs: CronJob[] }
  | { op: 'secrets.entries'; secrets: SecretEntry[] }
  | ({ op: 'probe.result' } & ProbeResult)
  | { op: 'probe.ports'; ports: ActivePortInfo[] }
  | {
      op: 'ai.assist_result';
      text: string;
      ttft_ms?: number | null;
      duration_ms?: number | null;
      achieved?: boolean | null;
      next_nudge?: string | null;
      usage?: Usage | null;
    }
  | { op: 'rooms.entries'; rooms: BotRoom[] }
  | { op: 'memory.tool_output'; content: string; is_error: boolean }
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
  | { op: 'local.recipe_finished'; run_id: string; exit_code: number | null; output: string }
  | ({ op: 'mobile.state' } & MobileState)
  | ({ op: 'mobile.pair_ticket' } & MobilePairTicket)
  | ({ op: 'mobile.pair_claimed' } & MobilePairClaimed)
  | { op: 'mobile.approvals_state'; items: PendingApprovalSummary[] }
  | { op: 'missions.entries'; missions: MissionBoard[] }
  | { op: 'missions.updated'; mission: MissionBoard }
  | { op: 'missions.event'; mission: MissionBoard }
  | { op: 'ssh.daemon_status'; status: SshDaemonStatus }
  | { op: 'preview.element_resolved'; context: PickedElementContext }
  | { op: 'channels.entries'; channels: ImChannelProfile[] }
  | { op: 'channels.test_result'; channel_id: string; ok: boolean; detail: string; latency_ms: number }
  | { op: 'voice.state'; config: VoiceConfig; doctor: VoiceDoctorReport }
  | { op: 'voice.transcribed'; text: string; duration_ms: number; driver: string }
  | {
      op: 'voice.synthesized';
      file_url: string;
      audio_base64: string;
      mime_type: string;
      duration_ms: number;
    };
