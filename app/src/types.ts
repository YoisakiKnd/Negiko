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
  allowed_roots: string[];
};
export type LocalInfo = { node: NodeInfo; paired_id: string | null; hub_enabled: boolean };
export type Dispatch = { nodeId: string; agent: string; cwd: string; brief: string; threadId: string };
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
  | { kind: 'tool_call_status'; call_id: string; status: string; output_preview?: string }
  | { kind: 'tool_call_args_delta'; call_id: string; args_chunk: string }
  | { kind: 'turn_completed'; stop_reason: string }
  | { kind: 'error'; code: string; message: string };
export type Frame = {
  id: string;
  target_node_id?: string;
  payload:
    | { op: 'node.presence'; nodes: NodeInfo[] }
    | { op: 'bot.event'; thread_id: string; event: StreamEvent }
    | { op: 'error'; code: string; message: string }
    | { op: 'ack' }
    | { op: 'node.policy'; security_mode: Policy };
};
export const uuid = () => crypto.randomUUID();
export const blank = (): Thread => ({ id: uuid(), title: 'New thread', messages: [] });
