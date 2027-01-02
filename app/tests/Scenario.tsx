// Headless entry only. Exercise the production socket pump, frame codec,
// aggregator, app state and UI, substituting just the WebSocket peer.
import { host, mount, platform } from 'nsh';
import { Window } from 'nsh/desktop';
import { Shell } from '../src/Shell';
import { Workspace } from '../src/workspace';
import { Resident, newBot } from '../src/resident';
import type { Dial } from '../src/Transport';
import { uuid, type AgentStateInfo, type PendingApprovalSummary } from '../src/types';

import { Protocol, TerminalBuffer } from 'negiko-native';
import { verifyApproval } from '../src/mobile/mobileCrypto';
const bytes = (s: string) => new TextEncoder().encode(s);
type Wire = string | Uint8Array;
const dial: Dial = async (url) => {
  if (!url.endsWith('/api/v1/ws?token=session')) throw Error('Missing Hub token');
  let pty = uuid(),
    written = '',
    actorCwd = '',
    commands = 0,
    launches = 0,
    monitorPolls = 0;
  const ptys = new Set<string>([pty]);
  const ptySessions = new Map<string, Record<string, unknown>>();
  const blockStore = new Map<string, { block: Record<string, unknown>; output: string }[]>();
  const agentStatesList: AgentStateInfo[] = [];
  if (host.params.withRunningAgent === true) {
    agentStatesList.push({
      agent_session_id: uuid(),
      pty_session_id: null,
      agent: 'codex',
      cwd: '/work',
      driver: 'native_pty',
      state: 'working',
      source: 'hook',
      prompt_excerpt: 'Fix auth timeout',
      last_reply_excerpt: null,
      updated_at_ms: Date.now(),
    });
  }
  if (host.params.withWaitingNativeAgent === true && url.startsWith('ws://127.0.0.1/api/')) {
    agentStatesList.push({
      agent_session_id: '09913c6e-f026-4921-be88-63f459ea6244',
      pty_session_id: null,
      agent: 'claude',
      cwd: '/work',
      driver: 'native_pty',
      state: 'waiting_approval',
      source: 'hook',
      prompt_excerpt: 'Run npm run build?',
      last_reply_excerpt: null,
      updated_at_ms: Date.now(),
    });
  }
  const sizes = new Map<string, string>();
  const foregroundJobs = new Map<string, string | null>();
  const sshHosts = new Map<string, Record<string, unknown>>();
  if (host.params.withCloudServer === true && !url.startsWith('ws://127.0.0.1/api/')) {
    sshHosts.set('gpu-box', {
      id: 'gpu-box',
      label: 'GPU Server',
      host: '10.0.0.8',
      user: 'ubuntu',
      port: 22,
      default_dir: '/srv/train',
    });
  }
  const sftpDirs = new Map<string, string[]>([['/srv/train', []]]);
  const sftpFiles = new Map<string, string>([
    ['/srv/train/train.py', 'print("epoch 1")\n'],
    ['/srv/train/AGENTS.md', 'Use FP16 on remote GPU.\n'],
  ]);
  const agents = new Map(),
    recipes = new Map(),
    mcps = new Map();
  const files = new Map<string, string>([['/work/lib.rs', 'fn main() {}']]);
  let stagedLib = false,
    committed = false,
    discardedLib = false,
    noRepoInited = false,
    currentBranch = 'main';
  const branchList = ['main'];
  const commitList = [
    {
      hash: 'abc1234000000000000000000000000000000000',
      short_hash: 'abc1234',
      subject: 'chore: bootstrap workspace',
      author: 'Negiko',
      relative_time: '2 hours ago',
      refs: ['main'],
    },
  ];
  const stashList: { index: number; message: string; relative_time: string }[] = [];
  const worktreeList: {
    path: string;
    branch: string | null;
    head: string;
    is_main: boolean;
    is_managed: boolean;
  }[] = [{ path: '/work', branch: 'main', head: 'abc1234', is_main: true, is_managed: false }];
  let piModel = 'claude-sonnet-4',
    piThinking = 'medium',
    piMode = 'code',
    piCtx = 25,
    piStreaming = false,
    piSteered = '',
    piQueued = '';
  const piSession = uuid();
  let lastResumedSession = '';
  const folders = new Map<string, string[]>([
    ['/work', ['projects']],
    ['/work/projects', ['app-a', 'app-ab', 'norepo']],
    ['/work/projects/app-a', []],
    ['/work/projects/norepo', []],
    ['/work/main', ['src']],
    ['/work/main/src', []],
  ]);
  let agent = uuid(),
    agentClosed = false;
  const localMode = url.startsWith('ws://127.0.0.1/api/');
  const nodeId = localMode ? 'local' : 'n1';
  const browserSid = uuid(),
    browserReqId = uuid(),
    computerSid = uuid(),
    computerReqId = uuid();
  let browserGranted = false,
    computerGranted = false,
    doctorCalls = 0,
    askpassPty = '';
  const askpassPromptId = uuid();
  const prompts = new Set<string>();
  let v7Settings = {
    general: {
      tool_model: null as string | null,
      vision_enabled: false,
      vision_model: null as string | null,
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
      default_shell: '/bin/zsh',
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
    memory: { enabled: true, auto_inject: true },
    web_search: { engine: 'duckduckgo', secret_name: null, endpoint: null },
    proxy: { http_proxy: '', socks5_proxy: '', scope_llm: true, scope_search: true, scope_mcp: true },
    terminal: { shell_integration: true },
  };
  let browserCfg = {
    driver: 'extension_relay',
    chrome_path: null,
    headless: true,
    viewport_w: 1280,
    viewport_h: 800,
    allowed_local_ports: [3000, 5173, 8080],
    require_high_risk_approval: true,
    webp_quality: 72,
  };
  const relay = {
    connected: true, browser_name: 'Chrome', extension_version: '1.0.0',
    extension_dir: '~/Negiko/browser-extension', relay_port: 19450,
    attached_tabs: 0, auth_token_preview: 'ngk_re…',
  };
  let browserRelayToken = 'ngk_relay_init_123456';
  let computerCfg = {
    ask_before_new_app: true,
    strict_high_risk: true,
    action_logging: true,
  };
  let approvedApps = [
    { bundle_id: 'com.apple.Notes', app_name: 'Notes', approved_at_ms: Date.now() - 90000, last_used_at_ms: Date.now() - 60000 as number | null },
  ];
  let skillsList = [
    {
      id: 'personal:rust-review',
      name: 'rust-review',
      description: 'Audit Rust crates for safety and perf',
      source: 'personal',
      path: '~/.agents/skills/rust-review/SKILL.md',
      enabled: true,
      content: '# Rust Review Skill\nCheck unwrap(), locks, and async cancellation.',
    },
  ];
  let promptTemplates = [
    {
      id: 'tpl-arch',
      title: 'Architecture Review',
      pinned: false,
      category: 'Engineering',
      content: 'Focus on boundaries, failure modes, and wire contracts.',
      updated_at_ms: Date.now(),
    },
  ];
  let memoryItems = [
    {
      id: 'mem-1',
      source: 'manual',
      content: 'Always use strict zero-conflict frontend/backend boundaries.',
      tags: ['architecture'],
      workspace: '/work',
      created_at_ms: Date.now() - 3600000,
      updated_at_ms: Date.now() - 3600000,
    },
  ];
  let cronJobs = [
    {
      id: 'cron-1',
      name: 'Morning Health Check',
      schedule: '0 9 * * *',
      enabled: true,
      kind: 'command',
      cwd: '/work',
      command: 'git status',
      last_run_ms: null as number | null,
      last_status: null as string | null,
    },
  ];
  let secretsList = [{ name: 'OPENAI_API_KEY', hint: '••••••••', updated_at_ms: Date.now() }];
  let cliProfiles: {
    id: string;
    cli_id: string;
    label: string;
    kind: 'isolated_home' | 'api_key';
    home_dir?: string | null;
    has_api_key: boolean;
    api_key_masked?: string | null;
    base_url?: string | null;
    extra_env?: Record<string, string>;
    logged_in: boolean;
    auth_summary?: string | null;
    created_at_ms: number;
  }[] = [];
  let cliActiveByCli: Record<string, string> = {};
  const cliAccountsPayload = () => ({
    op: 'cli.accounts_state',
    defaults: [
      { cli_id: 'codex', logged_in: true, auth_summary: 'OAuth · dev@example.com', active_profile_id: cliActiveByCli.codex ?? null },
      { cli_id: 'claude', logged_in: true, auth_summary: 'Claude OAuth', active_profile_id: cliActiveByCli.claude ?? null },
      { cli_id: 'gemini', logged_in: false, auth_summary: null, active_profile_id: cliActiveByCli.gemini ?? null },
      { cli_id: 'pi', logged_in: false, auth_summary: null, active_profile_id: cliActiveByCli.pi ?? null },
    ],
    profiles: cliProfiles,
  });
  let botRooms: Record<string, unknown>[] = [];
  let missionsList: Record<string, any>[] = [];
  let channelsList: Record<string, any>[] = [];
  let voiceCfg = {
    stt_enabled: true,
    tts_enabled: true,
    auto_read_replies: false,
    stt_driver: 'local_whisper',
    tts_driver: 'system_native',
    stt_model: 'whisper-1',
    stt_language: 'zh',
    tts_model: 'tts-1',
    tts_voice: 'Tingting',
    tts_rate: 1.0,
  };
  const voiceDoctor = {
    local_whisper_available: true,
    local_whisper_path: '/opt/homebrew/bin/whisper-cli',
    system_tts_available: true,
    system_tts_engine: 'say',
    system_voices: ['Tingting', 'Samantha'],
    recorder_available: true,
    recorder_engine: 'sox',
  };
  let goalVerdictCalls = 0;
  let tokenSavingsReset = false;
  let mobileConfig = {
    lan_enabled: false,
    bind_port: 18420,
    static_web_dir: null as string | null,
  };
  let mobileDevices = [
    {
      device_id: 'ios-iphone-16',
      device_name: 'Alice iPhone 16',
      platform: 'ios',
      ed25519_pubkey_b64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      x25519_pubkey_b64: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=',
      can_approve_high_risk: false,
      paired_at_ms: Date.now() - 3600000,
      last_seen_ms: Date.now() - 120000,
    },
  ];
  let mobileTicketCounter = 0;
  let activeMobileTicket = {
    ticket_id: 'ticket-v020-1',
    pin: '482910',
    pairing_uri: 'negiko://pair?ticket=ticket-v020-1&pin=482910&lan=http%3A%2F%2F192.168.1.42%3A18420',
    qr_svg:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 21 21"><rect width="21" height="21" fill="#ffffff"/><rect x="1" y="1" width="7" height="7" fill="#000000"/><rect x="2" y="2" width="5" height="5" fill="#ffffff"/><rect x="3" y="3" width="3" height="3" fill="#000000"/><rect x="13" y="1" width="7" height="7" fill="#000000"/><rect x="14" y="2" width="5" height="5" fill="#ffffff"/><rect x="15" y="3" width="3" height="3" fill="#000000"/><rect x="1" y="13" width="7" height="7" fill="#000000"/><rect x="2" y="14" width="5" height="5" fill="#ffffff"/><rect x="3" y="15" width="3" height="3" fill="#000000"/><rect x="10" y="10" width="2" height="2" fill="#000000"/><rect x="13" y="13" width="2" height="2" fill="#000000"/><rect x="16" y="16" width="3" height="3" fill="#000000"/></svg>',
    lan_urls: ['http://192.168.1.42:18420'],
    node_ed25519_pubkey_b64: 'NODEED25519PUBKEYB64AAAAAAAAAAAAAAAAAAAAAAA=',
    node_x25519_pubkey_b64: 'NODEX25519PUBKEYB64BBBBBBBBBBBBBBBBBBBBBBBB=',
    expires_at_ms: Date.now() + 300000,
  };
  let mobilePendingApprovals: PendingApprovalSummary[] = [
    {
      kind: 'acp',
      session_id: agent,
      request_id: 'req-mobile-deploy-1',
      title: 'Run production migration',
      detail: '--- a/schema.sql\n+++ b/schema.sql\n@@ -1 +1,2 @@\n CREATE TABLE nodes (id TEXT);\n+ALTER TABLE nodes ADD COLUMN mobile_key TEXT;\n',
      options: [
        { id: 'once', label: 'Allow once', kind: 'allow_once' },
        { id: 'deny', label: 'Deny', kind: 'deny' },
      ],
      created_at_ms: Date.now() - 15000,
    },
  ];
  for (const a of agentStatesList) {
    if (a.state !== 'waiting_approval') continue;
    mobilePendingApprovals.push({
      kind: 'native_agent',
      session_id: a.agent_session_id,
      request_id: a.agent_session_id,
      title: a.agent + ' requests permission',
      detail: a.prompt_excerpt ?? '',
      options: [
        { id: 'allow_once', label: 'Allow once', kind: 'allow_once' },
        { id: 'deny', label: 'Deny', kind: 'deny' },
      ],
      created_at_ms: a.updated_at_ms,
    });
  }
  const mobileStatePayload = () => ({
    op: 'mobile.state',
    config: { ...mobileConfig },
    listening_addr: mobileConfig.lan_enabled ? `0.0.0.0:${mobileConfig.bind_port}` : null,
    lan_urls: mobileConfig.lan_enabled ? [`http://192.168.1.42:${mobileConfig.bind_port}`] : [],
    node_ed25519_pubkey_b64: 'NODEED25519PUBKEYB64AAAAAAAAAAAAAAAAAAAAAAA=',
    node_x25519_pubkey_b64: 'NODEX25519PUBKEYB64BBBBBBBBBBBBBBBBBBBBBBBB=',
    devices: mobileDevices.map((d) => ({ ...d })),
  });
  const computerReport = {
    text: '', delta: false, completed_steps: 0,
    raw_ax_tokens: 0, emitted_tokens: 0, ax_coverage_score: 1,
  };
  const mockPngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const queue: Wire[] = [];
  let resolve: ((s: Wire | null) => void) | undefined;
  function emit(id: string, payload: object, target_node_id?: string) {
    send(JSON.stringify({ id, payload, target_node_id }));
  }
  function send(data: Wire) {
    if (resolve) {
      const next = resolve;
      resolve = undefined;
      next(data);
    } else queue.push(data);
  }
  return {
    async read() {
      return (
        queue.shift() ??
        new Promise<Wire | null>((done) => {
          resolve = done;
        })
      );
    },
    async close() {
      resolve?.(null);
    },
    async write(data) {
      if (typeof data !== 'string') {
        const header = JSON.parse(Protocol.decodeBinary(data));
        if (header.kind !== 1 || !ptys.has(header.session_id)) throw Error('Invalid stdin');
        const sid = header.session_id as string;
        const body = data.subarray(header.payload_offset);
        const text = new TextDecoder().decode(body);
        if (text === ':size')
          return send(Protocol.encodeBinary(2, sid, bytes('resized ' + sizes.get(sid))));
        if (text === ':poll-count')
          return send(Protocol.encodeBinary(2, sid, bytes('monitor_polls=' + monitorPolls)));
        if (text.startsWith(':bg ')) {
          const [, targetSid, exitCode = '0'] = text.trim().split(' ');
          return send(
            Protocol.encodeBinary(
              2,
              targetSid,
              bytes(
                `\x1b]133;A\x07$ \x1b]133;B\x07\x1b]133;C\x07bg job finished\r\n\x1b]133;D;${exitCode}\x07`,
              ),
            ),
          );
        }
        if (text.startsWith(':fg ')) {
          const prog = text.slice(4).trim();
          foregroundJobs.set(sid, prog === 'none' ? null : prog);
          return send(Protocol.encodeBinary(2, sid, bytes('fg=' + prog)));
        }
        if (text === ':askpass') {
          askpassPty = sid;
          return emit(
            uuid(),
            {
              op: 'ssh.auth_prompt',
              prompt_id: askpassPromptId,
              host_id: 'gpu-box',
              prompt: 'Enter passphrase for key ~/.ssh/id_ed25519:',
              echo: false,
            },
            localMode ? undefined : 'n1',
          );
        }
        send(Protocol.encodeBinary(2, sid, body.length === 1 && body[0] === 3 ? bytes('SIGINT') : body));
        return;
      }
      const { id, payload: p, target_node_id: target } = JSON.parse(data);
      const reply = (payload: object) => emit(id, payload, localMode ? undefined : (target || 'n1'));
      const acp = (event: object, sid: string = agent) =>
        reply({ op: 'acp.event', session_id: sid, event });
      const emitPiState = () =>
        acp(
          {
            kind: 'session_state',
            state: {
              driver: 'pi_rpc',
              external_session_id: '/tmp/pi-session-1.jsonl',
              current_model: piModel,
              current_provider: piModel === 'gpt-5.4' ? 'openai' : 'anthropic',
              available_models: [
                { id: 'claude-sonnet-4', name: 'Claude Sonnet 4', provider: 'anthropic' },
                { id: 'gpt-5.4', name: 'GPT-5.4', provider: 'openai' },
              ],
              thinking_level: piThinking,
              available_thinking_levels: ['off', 'medium', 'high', 'xhigh'],
              current_mode: piMode,
              available_modes: [
                { id: 'code', name: 'Code' },
                { id: 'architect', name: 'Architect' },
              ],
              config_options: [],
              slash_commands: [
                { name: 'fix-tests', description: 'Fix failing tests' },
                { name: 'compact', description: 'Compact context' },
              ],
              context_tokens: piCtx * 2000,
              context_window: 200000,
              context_percent: piCtx,
              cost_usd: 0.04,
            },
          },
          piSession,
        );
      if (
        p.op.startsWith('acp.') ||
        p.op.startsWith('agent.') ||
        p.op.startsWith('cli.') ||
        p.op.startsWith('pty.') ||
        p.op.startsWith('local.') ||
        p.op.startsWith('subagent.') ||
        p.op.startsWith('ssh.') ||
        p.op.startsWith('sftp.') ||
        p.op.startsWith('monitor.') ||
        p.op.startsWith('token.') ||
        p.op.startsWith('browser.') ||
        p.op.startsWith('computer.') ||
        p.op.startsWith('settings.') ||
        p.op.startsWith('skills.') ||
        p.op.startsWith('prompts.') ||
        p.op.startsWith('memory.') ||
        p.op.startsWith('search.') ||
        p.op.startsWith('cron.') ||
        p.op.startsWith('secrets.') ||
        p.op.startsWith('probe.') ||
        p.op.startsWith('ai.') ||
        p.op.startsWith('rooms.') ||
        p.op.startsWith('mobile.') ||
        p.op.startsWith('missions.') ||
        p.op.startsWith('preview.') ||
        p.op.startsWith('channels.') ||
        p.op.startsWith('voice.') ||
        p.op === 'bot.browser_tool_call' ||
        p.op === 'bot.computer_tool_call' ||
        p.op === 'bot.memory_tool_call'
      ) {
        if (!localMode && /^(settings|skills|prompts|memory|search|cron|secrets|missions|channels|preview|voice|cli)\.|^ssh[.]daemon_|^probe\.(?!active_ports$)/.test(p.op)) {
          throw Error('Local-only operation sent to Hub: ' + p.op);
        }
        if (!localMode && target !== 'n1' && target !== 'cloud-server' && p.op !== 'ai.assist')
          throw Error('Missing target node');
        switch (p.op) {
          case 'mobile.status':
            return reply(mobileStatePayload());
          case 'mobile.config_set': {
            mobileConfig = {
              ...mobileConfig,
              lan_enabled: Boolean(p.lan_enabled),
              bind_port: typeof p.bind_port === 'number' ? p.bind_port : mobileConfig.bind_port,
            };
            return reply(mobileStatePayload());
          }
          case 'mobile.pair_create': {
            mobileTicketCounter++;
            const ticketId = `ticket-v020-${mobileTicketCounter}`;
            const pin = '482910';
            const lanUrl = `http://192.168.1.42:${mobileConfig.bind_port}`;
            activeMobileTicket = {
              ...activeMobileTicket,
              ticket_id: ticketId,
              pin,
              pairing_uri: `negiko://pair?ticket=${ticketId}&pin=${pin}&lan=${encodeURIComponent(lanUrl)}`,
              lan_urls: [lanUrl],
              expires_at_ms: Date.now() + 300000,
            };
            return reply({ op: 'mobile.pair_ticket', ...activeMobileTicket });
          }
          case 'mobile.pair_claim': {
            if (p.ticket_id !== activeMobileTicket.ticket_id || String(p.pin) !== activeMobileTicket.pin) {
              throw Error('Invalid pairing PIN');
            }
            const deviceId = `${String(p.platform || 'mobile')}-${mobileDevices.length + 1}`;
            mobileDevices = [
              ...mobileDevices.filter((d) => d.device_id !== deviceId),
              {
                device_id: deviceId,
                device_name: String(p.device_name || 'Mobile Device'),
                platform: String(p.platform || 'ios'),
                ed25519_pubkey_b64: String(p.ed25519_pubkey_b64 || ''),
                x25519_pubkey_b64: String(p.x25519_pubkey_b64 || ''),
                can_approve_high_risk: true,
                paired_at_ms: Date.now(),
                last_seen_ms: Date.now(),
              },
            ];
            return reply({
              op: 'mobile.pair_claimed',
              device_id: deviceId,
              session_token: 'mob_tok_' + deviceId,
              node_display_name: localMode ? 'Local Mac Studio' : 'Work Mac Studio',
              node_ed25519_pubkey_b64: activeMobileTicket.node_ed25519_pubkey_b64,
              node_x25519_pubkey_b64: activeMobileTicket.node_x25519_pubkey_b64,
            });
          }
          case 'mobile.hub_enroll': {
            const pub = String(p.ed25519_pubkey_b64 || '');
            const existing = mobileDevices.find((d) => d.ed25519_pubkey_b64 === pub && pub);
            const deviceId =
              existing?.device_id ??
              `hub-${String(p.platform || 'ios')}-${mobileDevices.length + 1}`;
            const nextDevice = {
              device_id: deviceId,
              device_name: String(p.device_name || 'Mobile Device'),
              platform: String(p.platform || 'ios'),
              ed25519_pubkey_b64: pub,
              x25519_pubkey_b64: String(p.x25519_pubkey_b64 || ''),
              can_approve_high_risk: existing ? existing.can_approve_high_risk : true,
              paired_at_ms: existing?.paired_at_ms ?? Date.now(),
              last_seen_ms: Date.now(),
            };
            mobileDevices = [
              ...mobileDevices.filter((d) => d.device_id !== deviceId),
              nextDevice,
            ];
            return reply({
              op: 'mobile.pair_claimed',
              device_id: deviceId,
              session_token: 'mob_hub_' + deviceId,
              node_display_name: localMode ? 'Local Mac Studio' : 'Work Mac Studio',
              node_ed25519_pubkey_b64: activeMobileTicket.node_ed25519_pubkey_b64,
              node_x25519_pubkey_b64: activeMobileTicket.node_x25519_pubkey_b64,
            });
          }
          case 'mobile.device_update': {
            mobileDevices = mobileDevices.map((d) =>
              d.device_id === p.device_id
                ? { ...d, can_approve_high_risk: Boolean(p.can_approve_high_risk) }
                : d,
            );
            return reply(mobileStatePayload());
          }
          case 'mobile.device_revoke': {
            mobileDevices = mobileDevices.filter((d) => d.device_id !== p.device_id);
            return reply(mobileStatePayload());
          }
          case 'mobile.pending_approvals':
            return reply({
              op: 'mobile.approvals_state',
              items: mobilePendingApprovals.map((item) => ({ ...item })),
            });
          case 'mobile.decide': {
            const device = mobileDevices.find((d) => d.device_id === p.device_id);
            if (!device?.can_approve_high_risk || !verifyApproval(device.ed25519_pubkey_b64, p, p.signature_b64)) {
              throw Error('Invalid signed mobile decision');
            }
            if (p.kind === 'native_agent') {
              const entry = agentStatesList.find((a) => a.agent_session_id === p.session_id);
              if (p.request_id !== p.session_id || entry?.state !== 'waiting_approval' ||
                  !['allow_once', 'deny'].includes(p.choice)) throw Error('Invalid native approval');
              entry.state = p.choice === 'deny' ? 'idle' : 'working';
              entry.updated_at_ms = Date.now();
              emit(uuid(), { op: 'agent.state', info: { ...entry } }, target);
            }
            mobilePendingApprovals = mobilePendingApprovals.filter(
              (item) => item.request_id !== p.request_id,
            );
            return reply({ op: 'ack' });
          }
          case 'settings.get':
            return reply({ op: 'settings.state', settings: v7Settings });
          case 'settings.patch': {
            const patch = p.patch ?? {};
            v7Settings = {
              general: { ...v7Settings.general, ...(patch.general ?? {}) },
              chat: { ...v7Settings.chat, ...(patch.chat ?? {}) },
              toksave: { ...v7Settings.toksave, ...(patch.toksave ?? {}) },
              memory: { ...v7Settings.memory, ...(patch.memory ?? {}) },
              web_search: { ...v7Settings.web_search, ...(patch.web_search ?? {}) },
              proxy: { ...v7Settings.proxy, ...(patch.proxy ?? {}) },
              terminal: { ...v7Settings.terminal, ...(patch.terminal ?? {}) },
            };
            return reply({ op: 'settings.state', settings: v7Settings });
          }
          case 'token.savings_reset':
            tokenSavingsReset = true;
            return reply({
              op: 'token.savings_state',
              snapshot: {
                raw_tool_tokens: 0,
                compressed_tool_tokens: 0,
                saved_tool_tokens: 0,
                dedup_hits: 0,
                lazy_schema_saved_tokens: 0,
                provider_cache_read_tokens: 0,
                provider_cache_write_tokens: 0,
                provider_uncached_input_tokens: 0,
                by_source: [],
                recent: [],
              },
            });
          case 'token.preview_compress': {
            if (!['cli', 'file', 'diff'].includes(p.kind)) throw Error('Invalid preview kind');
            const rawText = p.content;
            const rawTokens = Math.max(40, Math.round(rawText.length / 3));
            const compressedTokens = Math.max(10, Math.round(rawTokens * 0.25));
            return reply({
              op: 'token.preview_compressed',
              raw_tokens: rawTokens,
              compressed_tokens: compressedTokens,
              saved_tokens: rawTokens - compressedTokens,
              duration_us: 145,
              compressed: `[toksave folded] ${rawText.split('\n')[0]} (folded verbose lines)`,
            });
          }
          case 'token.savings_query':
            return reply({
              op: 'token.savings_state',
              snapshot: tokenSavingsReset
                ? {
                    raw_tool_tokens: 0,
                    compressed_tool_tokens: 0,
                    saved_tool_tokens: 0,
                    dedup_hits: 0,
                    lazy_schema_saved_tokens: 0,
                    provider_cache_read_tokens: 0,
                    provider_cache_write_tokens: 0,
                    provider_uncached_input_tokens: 0,
                    by_source: [],
                    recent: [],
                  }
                : {
                    raw_tool_tokens: 4800,
                    compressed_tool_tokens: 1200,
                    saved_tool_tokens: 3600,
                    dedup_hits: 3,
                    lazy_schema_saved_tokens: 1400,
                    provider_cache_read_tokens: 9000,
                    provider_cache_write_tokens: 1000,
                    provider_uncached_input_tokens: 2000,
                    by_source: [
                      { source: 'cargo test', raw_tokens: 2800, compressed_tokens: 600, saved_tokens: 2200, calls: 4, avg_time_us: 210 },
                      { source: 'read_file', raw_tokens: 2000, compressed_tokens: 600, saved_tokens: 1400, calls: 6, avg_time_us: 130 },
                    ],
                    recent: [
                      {
                        dedup_hit: false,
                        source: 'cargo test',
                        timestamp_ms: Date.now() - 5000,
                        raw_tokens: 1400,
                        compressed_tokens: 300,
                        saved_tokens: 1100,
                        duration_us: 210,
                      },
                    ],
                  },
            });
          case 'browser.config_get':
          case 'browser.relay_export':
          case 'browser.relay_launch':
            return reply({ op: 'browser.config_state', config: browserCfg, relay });
          case 'browser.config_set':
            browserCfg = p.config;
            return reply({ op: 'browser.config_state', config: browserCfg, relay });
          case 'browser.relay_token':
          case 'browser.relay_rotate_token':
            if (p.op === 'browser.relay_rotate_token') browserRelayToken = 'ngk_relay_rotated_999999';
            return reply({ op: 'browser.relay_token_value', token: browserRelayToken });
          case 'computer.config_get':
            return reply({
              op: 'computer.config_state',
              config: computerCfg,
              approvals: approvedApps,
            });
          case 'computer.config_set':
            computerCfg = { ...computerCfg, ...(p.config ?? {}) };
            return reply({
              op: 'computer.config_state',
              config: computerCfg,
              approvals: approvedApps,
            });
          case 'computer.open_privacy':
            return reply({ op: 'ack' });
          case 'computer.approval_grant':
            approvedApps = [
              ...approvedApps.filter((a) => a.bundle_id !== p.bundle_id),
              {
                bundle_id: p.bundle_id,
                app_name: p.app_name,
                approved_at_ms: Date.now(),
                last_used_at_ms: null,
              },
            ];
            return reply({
              op: 'computer.config_state',
              config: computerCfg,
              approvals: approvedApps,
            });
          case 'computer.approval_revoke':
            approvedApps = approvedApps.filter((a) => a.bundle_id !== p.bundle_id);
            return reply({
              op: 'computer.config_state',
              config: computerCfg,
              approvals: approvedApps,
            });
          case 'computer.action_log_query':
            return reply({
              op: 'computer.action_log',
              entries: [
                {
                  saved_tokens: 12,
                  timestamp_ms: Date.now() - 15000,
                  bundle_id: 'com.apple.Notes',
                  action_summary: 'click',
                  window_title: 'Sprint Plan',
                  outcome: 'ok',
                },
              ],
            });
          case 'computer.list_apps':
            return reply({
              op: 'computer.output',
              session_id: null,
              output: {
                ...computerReport,
                apps: [
                  {
                    pid: 4242,
                    bundle_id: 'com.apple.Notes',
                    name: 'Notes',
                    frontmost: false,
                    windows: [
                      { window_id: 7001, title: 'Sprint Plan', bounds: { x: 0, y: 0, w: 800, h: 600 }, onscreen: true },
                    ],
                  },
                ],
              },
            });
          case 'computer.snapshot':
            return reply({ op: 'computer.output', session_id: computerSid, output: computerReport });
          case 'computer.screenshot':
            if (p.session_id !== computerSid) throw Error('Unexpected screenshot session');
            return reply({ op: 'computer.output', session_id: computerSid, output: { ...computerReport, png_base64: mockPngBase64 } });
          case 'computer.close':
            return reply({ op: 'computer.output', session_id: null, output: computerReport });
          case 'computer.capture_window_quick':
            return reply({
              op: 'computer.window_captured',
              pid: p.pid, window_id: p.window_id,
              png_base64: mockPngBase64,
              title: 'Sprint Plan',
              app_name: 'Notes',
              width: 800,
              height: 600,
            });
          case 'skills.list':
            return reply({ op: 'skills.entries', skills: skillsList, personal_dir: '~/.agents/skills' });
          case 'skills.read': {
            const sk = skillsList.find((x) => x.id === p.id);
            return reply({ op: 'skills.content', id: p.id, content: sk?.content || '# Skill', path: sk?.path ?? '' });
          }
          case 'skills.toggle':
            skillsList = skillsList.map((x) => (x.id === p.id ? { ...x, enabled: p.enabled } : x));
            return reply({ op: 'ack' });
          case 'skills.upsert':
          case 'skills.delete': {
            const id = 'personal:' + p.name;
            skillsList = skillsList.filter((x) => x.id !== id);
            if (p.op === 'skills.upsert') skillsList.push({
              id, path: '~/.agents/skills/' + p.name + '/SKILL.md', source: 'personal',
              name: p.name, description: p.description, content: p.body, enabled: true,
            });
            return reply({ op: 'skills.entries', skills: skillsList, personal_dir: '~/.agents/skills' });
          }
          case 'prompts.list':
          case 'prompts.upsert':
          case 'prompts.delete':
            if (p.op === 'prompts.upsert') promptTemplates = [
              ...promptTemplates.filter((x) => x.id !== p.template.id), p.template,
            ];
            if (p.op === 'prompts.delete') promptTemplates = promptTemplates.filter((x) => x.id !== p.id);
            return reply({ op: 'prompts.entries', templates: promptTemplates });
          case 'memory.list':
          case 'memory.upsert':
          case 'memory.delete':
          case 'memory.clear': {
            if (p.op === 'memory.upsert') memoryItems = [
              { id: p.id ?? uuid(), content: p.content, tags: p.tags, workspace: p.workspace,
                source: 'manual', created_at_ms: Date.now(), updated_at_ms: Date.now() },
              ...memoryItems.filter((m) => m.id !== p.id),
            ];
            if (p.op === 'memory.delete') memoryItems = memoryItems.filter((m) => m.id !== p.id);
            if (p.op === 'memory.clear') memoryItems = [];
            const q = String(p.query ?? '').toLowerCase();
            const items = memoryItems.filter((m) => m.content.toLowerCase().includes(q));
            return reply({ op: 'memory.entries', items, total: items.length });
          }
          case 'search.global':
            return reply({
              op: 'search.results',
              hits: [{ id: 'hit-studio-1', kind: 'studio_session', title: 'Studio Session · ' + p.query,
                snippet: 'Matched ' + p.query + ' in FTS5 cross-session index',
                updated_at_ms: Date.now(), workspace: '/work' }],
            });
          case 'cron.list':
          case 'cron.upsert':
          case 'cron.delete':
          case 'cron.run_now':
            if (p.op === 'cron.upsert') cronJobs = [...cronJobs.filter((j) => j.id !== p.job.id), p.job];
            if (p.op === 'cron.delete') cronJobs = cronJobs.filter((j) => j.id !== p.id);
            if (p.op === 'cron.run_now') cronJobs = cronJobs.map((j) => j.id === p.id
              ? { ...j, last_run_ms: Date.now(), last_status: 'ok', last_output: 'Triggered' } : j);
            return reply({ op: 'cron.entries', jobs: cronJobs });
          case 'secrets.list':
          case 'secrets.set':
          case 'secrets.delete':
            if (p.op !== 'secrets.list') secretsList = secretsList.filter((s) => s.name !== p.name);
            if (p.op === 'secrets.set') secretsList.push({ name: p.name, hint: '••••••••', updated_at_ms: Date.now() });
            return reply({ op: 'secrets.entries', secrets: secretsList });
          case 'probe.cli_agent':
            return reply({ op: 'probe.result', ok: true, latency_ms: 18, summary: 'CLI ready · v2.1.0',
              details: ['/usr/local/bin/' + p.agent_id, '2.1.0'] });
          case 'cli.accounts_list':
            return reply(cliAccountsPayload());
          case 'cli.account_save': {
            const cliId = String(p.cli_id || 'codex').toLowerCase();
            const pid = String(p.profile_id || `slot-${cliProfiles.length + 1}`);
            const kind = p.kind === 'api_key' ? 'api_key' : 'isolated_home';
            const homeDir = kind === 'isolated_home' ? `/tmp/negiko/cli-accounts/${cliId}/${pid}` : null;
            const entry = {
              id: pid,
              cli_id: cliId,
              label: String(p.label || 'Account'),
              kind: kind as 'isolated_home' | 'api_key',
              home_dir: homeDir,
              has_api_key: kind === 'api_key' && Boolean(p.api_key),
              api_key_masked: kind === 'api_key' && p.api_key ? '••••••••' : null,
              base_url: p.base_url || null,
              extra_env: p.extra_env || {},
              logged_in: Boolean(p.snapshot_from_default || (kind === 'api_key' && p.api_key)),
              auth_summary: p.snapshot_from_default
                ? 'OAuth · dev@example.com'
                : kind === 'api_key'
                  ? 'API Key'
                  : null,
              created_at_ms: Date.now(),
            };
            cliProfiles = [...cliProfiles.filter((x) => !(x.cli_id === cliId && x.id === pid)), entry];
            return reply(cliAccountsPayload());
          }
          case 'cli.account_activate': {
            const cliId = String(p.cli_id || 'codex').toLowerCase();
            const pid = p.profile_id ? String(p.profile_id) : null;
            if (!pid) {
              delete cliActiveByCli[cliId];
            } else {
              cliActiveByCli[cliId] = pid;
              const slot = cliProfiles.find((x) => x.cli_id === cliId && x.id === pid);
              if (slot) {
                const existing = agents.get(cliId) ?? {
                  id: cliId,
                  label: cliId,
                  driver: 'acp',
                  command: cliId,
                  args: [],
                  env: {},
                };
                const nextEnv = { ...(existing.env ?? {}) };
                if (cliId === 'codex' && slot.home_dir) nextEnv.CODEX_HOME = slot.home_dir;
                if (cliId === 'claude' && slot.home_dir) nextEnv.CLAUDE_CONFIG_DIR = slot.home_dir;
                if (cliId === 'gemini' && slot.home_dir) nextEnv.GEMINI_CLI_HOME = slot.home_dir;
                agents.set(cliId, { ...existing, env: nextEnv });
              }
            }
            return reply(cliAccountsPayload());
          }
          case 'cli.account_remove': {
            const cliId = String(p.cli_id || 'codex').toLowerCase();
            const pid = String(p.profile_id || '');
            cliProfiles = cliProfiles.filter((x) => !(x.cli_id === cliId && x.id === pid));
            if (cliActiveByCli[cliId] === pid) delete cliActiveByCli[cliId];
            return reply(cliAccountsPayload());
          }
          case 'cli.quota_probe': {
            const now = Date.now();
            return reply({
              op: 'cli.quota_state',
              entries: [
                {
                  cli_id: 'codex',
                  label: 'Codex',
                  plan: 'prolite',
                  account_summary: 'dev@example.com',
                  windows: [
                    {
                      id: 'primary',
                      label: '5h',
                      window_minutes: 300,
                      remaining_percent: 71,
                      resets_at_ms: now + 3 * 3600_000,
                    },
                    {
                      id: 'secondary',
                      label: '7d',
                      window_minutes: 10080,
                      remaining_percent: 47,
                      resets_at_ms: now + 4 * 86_400_000,
                    },
                  ],
                  updated_at_ms: now,
                },
              ],
            });
          }
          case 'probe.ssh_host':
            return reply({ op: 'probe.result', ok: true, latency_ms: 24, summary: 'SSH handshake ok (24ms)',
              details: ['Linux gpu-box 6.8.0 · SFTP ready'] });
          case 'probe.web_search':
            return reply({ op: 'probe.result', ok: true, latency_ms: 92,
              summary: p.engine + ' returned 3 hits', details: ['• Negiko v7 Architecture (https://negiko.dev)'] });
          case 'probe.active_ports':
            return reply({ op: 'probe.ports', ports: [{ port: 5173, pid: 8821, process_name: 'vite', url: 'http://localhost:5173' }] });
          case 'ai.assist': {
            if (!p.input && !p.cwd) throw Error('Missing assist input');
            if (!localMode && p.provider_id !== 'heuristic' && target) throw Error('Hub assist was routed to a node');
            const assist = (text: string, achieved?: boolean) => emit(id, {
              op: 'ai.assist_result', text, achieved, ttft_ms: 38, duration_ms: 64,
            }, target);
            if (p.kind === 'git_commit_message') return assist('feat(v7): update lib.rs with clean commit summary');
            if (p.kind === 'goal_verdict') {
              const achieved = ++goalVerdictCalls >= 2;
              return assist(achieved ? 'All tests passed' : 'One more round needed', achieved);
            }
            if (p.kind === 'provider_probe') return assist('Pong from provider capability probe!');
            if (p.kind === 'room_turn') {
              if (String(p.input).includes('Suggest the single best next shell command')) {
                return assist('```sh\ncargo test -- --nocapture\n```');
              }
              return assist('Concurred on ' + p.input);
            }
            throw Error('Unknown assist kind');
          }
          case 'rooms.list':
          case 'rooms.upsert':
          case 'rooms.delete':
            if (p.op === 'rooms.upsert') botRooms = [p.room, ...botRooms.filter((r) => r.id !== p.room.id)];
            if (p.op === 'rooms.delete') botRooms = botRooms.filter((r) => r.id !== p.id);
            return reply({ op: 'rooms.entries', rooms: botRooms });
          case 'missions.list':
            return reply({ op: 'missions.entries', missions: missionsList });
          case 'missions.plan_ai': {
            const now = Date.now();
            const mission = {
              id: 'mission-ai-1',
              title: String(p.goal || 'AI Mission').slice(0, 48),
              goal: String(p.goal || 'AI Mission'),
              workspace_dir: p.workspace_dir,
              max_parallel: 3,
              status: 'draft',
              created_at_ms: now,
              updated_at_ms: now,
              tasks: [
                {
                  id: 't-api',
                  title: 'Build backend API',
                  prompt: 'Implement REST/WS endpoints',
                  agent: 'codex',
                  depends_on: [],
                  status: 'ready',
                  isolate_worktree: true,
                  diff_additions: 0,
                  diff_deletions: 0,
                  verify_passed: null,
                },
                {
                  id: 't-ui',
                  title: 'Wire frontend components',
                  prompt: 'Connect views to new endpoints',
                  agent: 'claude',
                  depends_on: ['t-api'],
                  status: 'pending',
                  isolate_worktree: true,
                  diff_additions: 0,
                  diff_deletions: 0,
                  verify_passed: null,
                },
              ],
            };
            missionsList = [mission, ...missionsList.filter((m) => m.id !== mission.id)];
            return reply({ op: 'missions.updated', mission });
          }
          case 'missions.upsert': {
            const mission = p.mission;
            missionsList = [mission, ...missionsList.filter((m) => m.id !== mission.id)];
            return reply({ op: 'missions.updated', mission });
          }
          case 'missions.delete':
            missionsList = missionsList.filter((m) => m.id !== p.mission_id);
            return reply({ op: 'missions.entries', missions: missionsList });
          case 'missions.start': {
            const cur = missionsList.find((m) => m.id === p.mission_id);
            if (!cur) throw Error('Mission not found');
            const started = {
              ...cur,
              status: 'running',
              updated_at_ms: Date.now(),
              tasks: cur.tasks.map((tk: any) =>
                tk.id === 't-api' ? { ...tk, status: 'running' } : tk,
              ),
            };
            missionsList = missionsList.map((m) => (m.id === cur.id ? started : m));
            setTimeout(() => {
              const reviewed = {
                ...started,
                status: 'completed',
                updated_at_ms: Date.now(),
                tasks: started.tasks.map((tk: any) =>
                  tk.id === 't-api'
                    ? {
                        ...tk,
                        status: 'review',
                        branch: 'negiko/mission-api',
                        worktree_path: '/work/.negiko/worktrees/mission-api',
                        diff_additions: 42,
                        diff_deletions: 8,
                        verify_passed: true,
                        summary_text: 'API handlers and tests passed',
                      }
                    : { ...tk, status: 'review', branch: 'negiko/mission-ui', worktree_path: '/work/.negiko/worktrees/mission-ui' },
                ),
              };
              missionsList = missionsList.map((m) => (m.id === cur.id ? reviewed : m));
              emit(uuid(), { op: 'missions.event', mission: reviewed }, localMode ? undefined : (target || 'n1'));
            }, 25);
            return reply({ op: 'missions.updated', mission: started });
          }
          case 'missions.pause': {
            const cur = missionsList.find((m) => m.id === p.mission_id);
            if (!cur) throw Error('Mission not found');
            const paused = { ...cur, status: 'paused', updated_at_ms: Date.now() };
            missionsList = missionsList.map((m) => (m.id === cur.id ? paused : m));
            return reply({ op: 'missions.updated', mission: paused });
          }
          case 'missions.task_merge': {
            const cur = missionsList.find((m) => m.id === p.mission_id);
            if (!cur) throw Error('Mission not found');
            const merged = {
              ...cur,
              updated_at_ms: Date.now(),
              tasks: cur.tasks.map((tk: any) =>
                tk.id === p.task_id ? { ...tk, status: 'merged' } : tk,
              ),
            };
            missionsList = missionsList.map((m) => (m.id === cur.id ? merged : m));
            return reply({ op: 'missions.updated', mission: merged });
          }
          case 'missions.task_retry': {
            const cur = missionsList.find((m) => m.id === p.mission_id);
            if (!cur) throw Error('Mission not found');
            const retried = {
              ...cur,
              updated_at_ms: Date.now(),
              tasks: cur.tasks.map((tk: any) =>
                tk.id === p.task_id ? { ...tk, status: 'running', error: null } : tk,
              ),
            };
            missionsList = missionsList.map((m) => (m.id === cur.id ? retried : m));
            return reply({ op: 'missions.updated', mission: retried });
          }
          case 'ssh.daemon_probe':
            return reply({
              op: 'ssh.daemon_status',
              status: {
                ssh_host_id: p.ssh_host_id,
                os: 'linux',
                arch: 'x86_64',
                negikod_installed: false,
                negikod_version: null,
                daemon_running: false,
                hub_connected: false,
                detail: 'SSH reachable; negikod binary not installed yet',
              },
            });
          case 'ssh.daemon_deploy':
            if (p.install_method !== 'cargo_install') throw Error('Select an installer for a bare host');
            return reply({
              op: 'ssh.daemon_status',
              status: {
                ssh_host_id: p.ssh_host_id,
                os: 'linux',
                arch: 'x86_64',
                negikod_installed: true,
                negikod_version: '0.3.0',
                daemon_running: true,
                hub_connected: true,
                detail: 'negikod 0.3.0 deployed and running on systemd',
              },
            });
          case 'preview.resolve_element':
            return reply({
              op: 'preview.element_resolved',
              context: {
                tag: p.tag || 'button',
                element_id: p.element_id || null,
                classes: p.classes || ['checkout-btn'],
                text: p.text || 'Checkout',
                dom_path: p.dom_path || 'main > section > button.checkout-btn',
                rect: p.rect,
                matched_files: [{
                  path: 'src/components/CheckoutBar.tsx',
                  line: 42,
                  snippet: '<button className="checkout-btn">Checkout</button>',
                }],
                prompt_snippet:
                  'Target element <button.checkout-btn> resolved to src/components/CheckoutBar.tsx:42',
              },
            });
          case 'channels.list':
            return reply({ op: 'channels.entries', channels: channelsList });
          case 'channels.upsert':
            channelsList = [p.channel, ...channelsList.filter((c) => c.id !== p.channel.id)];
            return reply({ op: 'channels.entries', channels: channelsList });
          case 'channels.delete':
            channelsList = channelsList.filter((c) => c.id !== p.channel_id);
            return reply({ op: 'channels.entries', channels: channelsList });
          case 'channels.test_send':
            if (!p.text || !channelsList.some((c) => c.id === p.channel_id)) throw Error('Invalid channel test');
            return reply({
              op: 'channels.test_result',
              channel_id: p.channel_id,
              ok: true,
              detail: 'Delivered test alert to channel',
              latency_ms: 42,
            });
          case 'voice.config_get':
            return reply({ op: 'voice.state', config: { ...voiceCfg }, doctor: { ...voiceDoctor } });
          case 'voice.config_set':
            voiceCfg = { ...voiceCfg, ...(p.config || {}) };
            return reply({ op: 'voice.state', config: { ...voiceCfg }, doctor: { ...voiceDoctor } });
          case 'voice.record_clip':
          case 'voice.transcribe':
            return reply({
              op: 'voice.transcribed',
              text: 'Run all unit tests and summarize failures',
              duration_ms: 1420,
              driver: voiceCfg.stt_driver,
            });
          case 'voice.synthesize':
            return reply({
              op: 'voice.synthesized',
              // A self-contained 820 ms silent mono PCM WAV (8 kHz, 16 bit).
              // The headless peer has no local node cache or /tmp read grant.
              file_url: '',
              audio_base64: 'UklGRmQzAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YUAzAAAA' + 'A'.repeat(17492),
              mime_type: 'audio/wav',
              duration_ms: 820,
            });
          case 'bot.memory_tool_call':
            return reply({ op: 'memory.tool_output', content: 'memory ok', is_error: false });
          case 'computer.doctor': {
            doctorCalls++;
            return reply({
              op: 'computer.output',
              session_id: null,
              output: {
                text: '',
                delta: false,
                completed_steps: 0,
                raw_ax_tokens: 0,
                emitted_tokens: 0,
                ax_coverage_score: 0,
                doctor: {
                  platform: 'macos',
                  ax_trusted: true,
                  window_capture_ready: doctorCalls > 1,
                  guidance:
                    doctorCalls > 1
                      ? ''
                      : '请在系统设置中启用屏幕录制权限。',
                },
              },
            });
          }
          case 'browser.close':
            return reply({ op: 'ack' });
          case 'browser.open':
          case 'bot.browser_tool_call': {
            if (p.name === 'activate_tool_group') {
              if (p.arguments?.group !== 'browser') throw Error('Bad browser group');
              return reply({ op: 'ack' });
            }
            if (p.op === 'browser.open' || p.name === 'browser_open') {
              return reply({
                op: 'browser.session_output',
                session_id: browserSid,
                output: {
                  text: 'SNAPSHOT_SECRET_BODY_DO_NOT_DUMP\n@b1 [button] Checkout',
                  delta: false,
                  raw_tokens: 600,
                  emitted_tokens: 80,
                  completed_steps: 1,
                },
              });
            }
            if (p.name === 'browser_act') {
              if (!browserGranted) {
                reply({
                  op: 'bot.event',
                  thread_id: p.thread_id,
                  event: {
                    kind: 'permission_required',
                    request_id: browserReqId,
                    session_id: browserSid,
                    title: 'Browser @b1: Checkout',
                    detail: 'Sensitive action requires operator approval',
                    options: [
                      { id: 'once', label: 'Allow once', kind: 'allow_once' },
                      { id: 'deny', label: 'Deny', kind: 'deny' },
                    ],
                  },
                });
                return reply({
                  op: 'browser.session_output',
                  session_id: browserSid,
                  output: {
                    text: '',
                    delta: false,
                    raw_tokens: 0,
                    emitted_tokens: 0,
                    completed_steps: 0,
                    gate: {
                      kind: 'approval_required',
                      target_ref: '@b1',
                      label: 'Checkout',
                      reason: 'Sensitive action requires operator approval',
                    },
                  },
                });
              }
              browserGranted = false;
              return reply({
                op: 'browser.session_output',
                session_id: browserSid,
                output: {
                  text: '[Browser Delta] Clicked @b1 -> order confirmed',
                  delta: true,
                  raw_tokens: 300,
                  emitted_tokens: 40,
                  completed_steps: 1,
                },
              });
            }
            throw Error('Unknown mock browser tool: ' + p.name);
          }
          case 'browser.decide': {
            if (p.session_id !== browserSid || p.request_id !== browserReqId)
              throw Error('Bad browser decision');
            browserGranted = !!p.allow;
            reply({
              op: 'bot.event',
              thread_id: browserSid,
              event: {
                kind: 'permission_resolved',
                request_id: browserReqId,
                chosen_option_id: p.allow ? 'once' : 'deny',
                decided_by: 'local',
              },
            });
            return reply({ op: 'ack' });
          }
          case 'bot.computer_tool_call': {
            if (p.name === 'activate_tool_group') {
              if (p.arguments?.group !== 'computer') throw Error('Bad computer group');
              return reply({ op: 'ack' });
            }
            if (p.name === 'computer_act') {
              if (!computerGranted) {
                reply({
                  op: 'bot.event',
                  thread_id: p.thread_id,
                  event: {
                    kind: 'permission_required',
                    request_id: computerReqId,
                    session_id: computerSid,
                    title: 'Computer @c1: Delete Note',
                    detail: 'Destructive desktop click requires approval',
                    options: [
                      { id: 'once', label: 'Allow once', kind: 'allow_once' },
                      { id: 'deny', label: 'Deny', kind: 'deny' },
                    ],
                  },
                });
                return reply({
                  op: 'computer.output',
                  session_id: computerSid,
                  output: {
                    text: '',
                    delta: false,
                    completed_steps: 0,
                    raw_ax_tokens: 0,
                    emitted_tokens: 0,
                    ax_coverage_score: 0.9,
                    gate: {
                      kind: 'approval_required',
                      target_ref: '@c1',
                      label: 'Delete Note',
                      reason: 'Destructive desktop click requires approval',
                    },
                  },
                });
              }
              computerGranted = false;
              return reply({
                op: 'computer.output',
                session_id: computerSid,
                output: {
                  text: '[Computer Delta] Clicked @c1 -> note deleted',
                  delta: true,
                  completed_steps: 1,
                  raw_ax_tokens: 500,
                  emitted_tokens: 50,
                  ax_coverage_score: 0.95,
                },
              });
            }
            throw Error('Unknown mock computer tool: ' + p.name);
          }
          case 'computer.decide': {
            if (p.session_id !== computerSid || p.request_id !== computerReqId)
              throw Error('Bad computer decision');
            computerGranted = !!p.allow;
            reply({
              op: 'bot.event',
              thread_id: computerSid,
              event: {
                kind: 'permission_resolved',
                request_id: computerReqId,
                chosen_option_id: p.allow ? 'once' : 'deny',
                decided_by: 'local',
              },
            });
            return reply({ op: 'ack' });
          }
          case 'ssh.auth_reply': {
            if (p.prompt_id !== askpassPromptId) throw Error('Bad askpass prompt_id');
            if (askpassPty) {
              send(
                Protocol.encodeBinary(
                  2,
                  askpassPty,
                  bytes('askpass_reply=' + (p.secret ?? '<cancelled>')),
                ),
              );
            }
            return reply({ op: 'ack' });
          }
          case 'monitor.query': {
            monitorPolls++;
            const gib = 1024 * 1024 * 1024;
            const mib = 1024 * 1024;
            if (p.ssh_host_id) {
              return reply({
                op: 'monitor.snapshot',
                cpu_percent: 93.4,
                cores: 32,
                mem_used_bytes: 48 * gib,
                mem_total_bytes: 64 * gib,
                disk_used_bytes: 940 * gib,
                disk_total_bytes: 1000 * gib,
                disk_mount: '/',
                net_down_bps: 12_582_912,
                net_up_bps: 4_194_304,
                top_processes: [
                  { pid: 901, name: 'python3', cpu_percent: 88.2, memory_bytes: 18 * gib },
                  { pid: 902, name: 'torchrun', cpu_percent: 5.2, memory_bytes: 4 * gib },
                ],
                latency_ms: 23,
                sampled_at_ms: Date.now(),
              });
            }
            return reply({
              op: 'monitor.snapshot',
              cpu_percent: 42.5,
              cores: 8,
              mem_used_bytes: 9 * gib,
              mem_total_bytes: 16 * gib,
              disk_used_bytes: 120 * gib,
              disk_total_bytes: 500 * gib,
              disk_mount: '/',
              net_down_bps: 2_621_440,
              net_up_bps: 655_360,
              top_processes: [
                { pid: 101, name: 'rust-analyzer', cpu_percent: 28.4, memory_bytes: 512 * mib },
                { pid: 102, name: 'cargo', cpu_percent: 14.1, memory_bytes: 256 * mib },
              ],
              latency_ms: null,
              sampled_at_ms: Date.now(),
            });
          }
          case 'pty.foreground_query':
            return reply({
              op: 'pty.foreground_state',
              session_id: p.session_id,
              foreground_program: foregroundJobs.get(p.session_id) ?? null,
            });
          case 'ssh.host_list':
            return reply({
              op: 'ssh.host_entries',
              configured: [...sshHosts.values()],
              discovered: [],
            });
          case 'ssh.host_upsert':
            sshHosts.set(p.host.id, p.host);
            return reply({
              op: 'ssh.host_entries',
              configured: [...sshHosts.values()],
              discovered: [],
            });
          case 'ssh.host_remove':
            sshHosts.delete(p.host_id);
            return reply({
              op: 'ssh.host_entries',
              configured: [...sshHosts.values()],
              discovered: [],
            });
          case 'sftp.list_dir': {
            const base = (p.path || '/srv/train').replace(/\/+$/, '');
            const dirEntries = (sftpDirs.get(base) ?? []).map((name) => ({
              name,
              is_dir: true,
              size_bytes: null,
            }));
            const fileEntries = [...sftpFiles.keys()]
              .filter((k) => k.startsWith(base + '/') && !k.slice(base.length + 1).includes('/'))
              .map((k) => ({
                name: k.slice(base.length + 1),
                is_dir: false,
                size_bytes: sftpFiles.get(k)!.length,
              }));
            return reply({ op: 'sftp.entries', path: base, entries: [...dirEntries, ...fileEntries] });
          }
          case 'sftp.read_file': {
            const content = sftpFiles.get(p.path);
            if (content === undefined) throw Error('SFTP file not found: ' + p.path);
            return reply({ op: 'local.fs_content', content, truncated: false });
          }
          case 'sftp.write_file':
            sftpFiles.set(p.path, p.content);
            return reply({ op: 'local.fs_saved', sha256: 'sftp-sha-' + p.content.length });
          case 'sftp.mkdir': {
            const slash = String(p.path).lastIndexOf('/');
            const parent = String(p.path).slice(0, slash);
            const name = String(p.path).slice(slash + 1);
            const list = sftpDirs.get(parent) ?? [];
            if (!list.includes(name)) list.push(name);
            sftpDirs.set(parent, list);
            sftpDirs.set(p.path, []);
            return reply({ op: 'ack' });
          }
          case 'sftp.rename': {
            const val = sftpFiles.get(p.from_path) ?? '';
            sftpFiles.delete(p.from_path);
            sftpFiles.set(p.to_path, val);
            return reply({ op: 'ack' });
          }
          case 'sftp.remove':
            sftpFiles.delete(p.path);
            return reply({ op: 'ack' });
          case 'sftp.diff': {
            const prev = sftpFiles.get(p.path) ?? '';
            return reply({
              op: 'local.fs_diff_preview',
              revision: 'sftp-rev-1',
              path: p.path,
              unified_diff: `--- a/${p.path}\n+++ b/${p.path}\n@@ -1 +1 @@\n-${prev.trim()}\n+${String(p.content).trim()}\n`,
            });
          }
          case 'ssh.git_status':
            return reply({
              op: 'local.git_state',
              branch: 'gpu-main',
              changes: [{ path: 'train.py', index_status: ' ', worktree_status: 'M' }],
              worktrees: [],
            });
          case 'ssh.git_diff':
            return reply({
              op: 'local.git_diff_preview',
              path: p.path ?? 'train.py',
              unified_diff: `--- a/train.py (remote ${p.ssh_host_id})\n+++ b/train.py\n@@ -1 +1 @@\n-print("epoch 1")\n+print("epoch 2")\n`,
              truncated: false,
            });
          case 'ssh.exec':
            return reply({
              op: 'local.exec_output',
              exit_code: 0,
              stdout: `ssh:${p.ssh_host_id}:${p.command}\n`,
              stderr: '',
              timed_out: false,
            });
          case 'local.config_get':
          case 'local.agent_upsert':
          case 'local.agent_remove':
          case 'local.recipe_upsert':
          case 'local.recipe_remove':
          case 'local.mcp_upsert':
          case 'local.mcp_remove': {
            if (p.agent) agents.set(p.agent.id, p.agent);
            if (p.recipe) recipes.set(p.recipe.id, p.recipe);
            if (p.server) mcps.set(p.server.id, p.server);
            if (p.agent_id) agents.delete(p.agent_id);
            if (p.recipe_id) recipes.delete(p.recipe_id);
            if (p.server_id) mcps.delete(p.server_id);
            return reply({
              op: 'local.config_state',
              agents: [...agents.values()],
              recipes: [...recipes.values()],
              allowed_roots: ['/work'],
              mcp_servers: [...mcps.values()],
            });
          }
          case 'local.mcp_tools_list':
            return reply({
              op: 'local.mcp_tools',
              tools: [
                {
                  server_id: p.server_id || 'demo',
                  name: 'ping',
                  description: 'Ping MCP probe',
                  input_schema: { type: 'object', properties: { text: { type: 'string' } } },
                },
              ],
            });
          case 'local.mcp_tool_call':
            return reply({
              op: 'local.mcp_tool_result',
              content: `mcp:${p.server_id}:${p.tool_name}:${p.arguments?.text ?? 'ok'}`,
              is_error: false,
            });
          case 'local.workspace_rules': {
            if (p.workspace === '/work/rules-bot') {
              return reply({
                op: 'local.workspace_rules_loaded',
                files: ['AGENTS.md'],
                combined_prompt: '# AGENTS.md\n\nFollow strict v3 rules.',
              });
            }
            const base = String(p.workspace || '').replace(/\/+$/, '');
            const found: string[] = [];
            const parts: string[] = [];
            for (const fname of ['SOUL.md', 'USER.md', 'MEMORY.md', 'IDENTITY.md', 'AGENTS.md', 'CLAUDE.md']) {
              const body = files.get(`${base}/${fname}`)?.trim();
              if (body) {
                found.push(fname);
                parts.push(`# ${fname}\n\n${body}`);
              }
            }
            return reply({
              op: 'local.workspace_rules_loaded',
              files: found,
              combined_prompt: parts.join('\n\n'),
            });
          }
          case 'local.fs_save':
            files.set(p.path, p.content);
            return reply({ op: 'local.fs_saved', sha256: 'sha-' + p.content.length });
          case 'local.fs_rename': {
            const val = files.get(p.from_path) ?? '';
            files.delete(p.from_path);
            files.set(p.to_path, val);
            return reply({ op: 'ack' });
          }
          case 'local.fs_delete':
            files.delete(p.path);
            return reply({ op: 'ack' });
          case 'local.git_clone': {
            const rawUrl = String(p.url || '').trim();
            if (!rawUrl) throw Error('Missing repository URL');
            const fallbackDir =
              rawUrl
                .split('/')
                .filter(Boolean)
                .pop()
                ?.replace(/\.git$/i, '') || 'cloned-repo';
            const dir = String(p.directory_name || fallbackDir).replace(/[^a-zA-Z0-9._-]/g, '-');
            const clonedPath = (p.target_parent || '/work') + '/' + dir;
            folders.set(clonedPath, []);
            return reply({ op: 'local.git_cloned', path: clonedPath });
          }
          case 'local.git_branches':
            if (p.cwd === '/work/projects/norepo' && !noRepoInited) {
              throw Error('git: not a git repository');
            }
            return reply({
              op: 'local.git_branch_list',
              current: currentBranch,
              branches: [...branchList],
              worktrees: [...worktreeList],
            });
          case 'local.git_diff':
            return reply({
              op: 'local.git_diff_preview',
              path: p.path ?? p.commit ?? null,
              unified_diff: p.commit
                ? `--- a/README.md (${p.commit.slice(0, 7)})\n+++ b/README.md\n@@ -1 +1 @@\n-init\n+commit diff ${p.commit.slice(0, 7)}\n`
                : `--- a/${p.path || 'lib.rs'} (${p.base_ref || 'HEAD'} @ ${p.cwd})\n+++ b/${p.path || 'lib.rs'}\n@@ -1 +1 @@\n-old line\n+new line\n`,
              truncated: false,
            });
          case 'local.git_init':
            if (p.cwd === '/work/projects/norepo') noRepoInited = true;
            return reply({
              op: 'local.git_state',
              is_repo: true,
              branch: 'main',
              changes: [],
              worktrees: [p.cwd],
            });
          case 'local.git_discard':
            discardedLib = true;
            stagedLib = false;
            return reply({
              op: 'local.git_state',
              is_repo: true,
              branch: currentBranch,
              changes: [],
              worktrees: worktreeList.map((w) => w.path),
            });
          case 'local.git_sync':
            return reply({
              op: 'local.git_state',
              is_repo: true,
              branch: currentBranch,
              upstream: 'origin/' + currentBranch,
              ahead: 0,
              behind: 0,
              changes:
                committed || discardedLib
                  ? []
                  : [{ path: 'lib.rs', index_status: stagedLib ? 'M' : ' ', worktree_status: stagedLib ? ' ' : 'M' }],
              worktrees: worktreeList.map((w) => w.path),
            });
          case 'local.git_log':
            return reply({
              op: 'local.git_commits',
              commits: [...commitList],
            });
          case 'local.git_stash': {
            if (p.action?.kind === 'push') {
              stashList.unshift({
                index: 0,
                message: p.action.message || 'WIP on ' + currentBranch,
                relative_time: 'just now',
              });
              stashList.forEach((entry, idx) => (entry.index = idx));
              discardedLib = true;
            } else if (p.action?.kind === 'pop' || p.action?.kind === 'drop') {
              stashList.splice(p.action.index ?? 0, 1);
              stashList.forEach((entry, idx) => (entry.index = idx));
              if (p.action.kind === 'pop') discardedLib = false;
            }
            return reply({ op: 'local.git_stashes', entries: [...stashList] });
          }
          case 'local.git_stage':
            stagedLib = !!p.stage;
            return reply({
              op: 'local.git_state',
              is_repo: true,
              branch: currentBranch,
              changes:
                committed || discardedLib
                  ? []
                  : [{ path: 'lib.rs', index_status: stagedLib ? 'M' : ' ', worktree_status: stagedLib ? ' ' : 'M' }],
              worktrees: worktreeList.map((w) => w.path),
            });
          case 'local.git_commit':
            committed = true;
            stagedLib = false;
            commitList.unshift({
              hash: 'c0ffee1000000000000000000000000000000000',
              short_hash: 'c0ffee1',
              subject: p.message,
              author: 'operator',
              relative_time: 'just now',
              refs: [currentBranch],
            });
            return reply({ op: 'local.git_committed', commit_hash: 'c0ffee1', summary: p.message });
          case 'local.git_checkout':
            if (p.create && !branchList.includes(p.branch)) branchList.push(p.branch);
            currentBranch = p.branch;
            return reply({
              op: 'local.git_state',
              is_repo: true,
              branch: currentBranch,
              changes:
                committed || discardedLib
                  ? []
                  : [{ path: 'lib.rs', index_status: stagedLib ? 'M' : ' ', worktree_status: stagedLib ? ' ' : 'M' }],
              worktrees: worktreeList.map((w) => w.path),
            });
          case 'local.worktree_create': {
            const slug = p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
            const wt = {
              path: '/work/.negiko/worktrees/' + slug,
              branch: 'negiko/' + slug,
              head: 'abc1234',
              is_main: false,
              is_managed: true,
            };
            worktreeList.push(wt);
            folders.set(wt.path, []);
            return reply({ op: 'local.worktree_created', worktree: wt });
          }
          case 'local.worktree_merge': {
            if (p.remove_after) {
              const idx = worktreeList.findIndex((w) => w.path === p.worktree_path);
              if (idx >= 0) worktreeList.splice(idx, 1);
            }
            return reply({ op: 'local.worktree_merged', commit_hash: 'mer9e42', removed: !!p.remove_after });
          }
          case 'local.worktree_remove': {
            const idx = worktreeList.findIndex((w) => w.path === p.worktree_path);
            if (idx >= 0) worktreeList.splice(idx, 1);
            return reply({ op: 'ack' });
          }
          case 'subagent.spawn': {
            const childId = uuid();
            const wtPath = p.isolate_worktree
              ? '/work/.negiko/worktrees/' + (p.worktree_name || 'sub')
              : null;
            const branch = p.isolate_worktree ? 'negiko/' + (p.worktree_name || 'sub') : null;
            if (wtPath) {
              worktreeList.push({ path: wtPath, branch, head: 'abc1234', is_main: false, is_managed: true });
              folders.set(wtPath, []);
            }
            reply({
              op: 'subagent.spawned',
              child_session_id: childId,
              driver: p.agent === 'pi' ? 'pi_rpc' : 'acp',
              external_session_id: 'sub-ext-1',
              cwd: wtPath ?? p.cwd,
              worktree_path: wtPath,
              branch,
            });
            setTimeout(() => {
              acp({ kind: 'turn_started', turn_id: uuid(), provider_or_agent: p.agent }, childId);
              acp({ kind: 'text_delta', text: 'Sub-agent finished: ' + p.prompt }, childId);
              acp({ kind: 'turn_completed', stop_reason: 'end_turn' }, childId);
              reply({
                op: 'subagent.completed',
                report: {
                  child_session_id: childId,
                  parent_session_id: p.parent_session_id ?? null,
                  agent: p.agent,
                  cwd: wtPath ?? p.cwd,
                  worktree_path: wtPath,
                  branch,
                  status: 'end_turn',
                  summary_text: 'Sub-agent finished: ' + p.prompt,
                  changed_files: ['sub_result.rs'],
                  usage: null,
                  duration_ms: 120,
                },
              });
            }, 25);
            return;
          }
          case 'local.exec': {
            if (p.workspace !== '/work/main' || p.command !== 'pwd') throw Error('Unexpected command');
            commands++;
            return reply({
              op: 'local.exec_output',
              stdout: String(commands),
              stderr: '',
              exit_code: 0,
              timed_out: false,
            });
          }
          case 'local.workspace_tree':
            return reply({
              op: 'local.fs_entries',
              entries: [{ name: 'notes.txt', is_dir: false, size_bytes: written.length }],
            });
          case 'local.workspace_read':
            return reply({ op: 'local.fs_content', content: written, truncated: false });
          case 'local.fs_diff':
            if (p.workspace !== '/work/api' || p.path !== 'notes.txt') throw Error('wrong jail');
            return reply({
              op: 'local.fs_diff_preview',
              revision: 'rev1',
              path: p.path,
              unified_diff: '--- a/notes.txt\n+++ b/notes.txt\n@@ -1 +1 @@\n-before\n+after\n',
            });
          case 'local.fs_write':
            if (p.revision !== 'rev1' || p.workspace !== '/work/api' || p.path !== 'notes.txt')
              throw Error('wrong write');
            written = p.content;
            return reply({ op: 'ack' });
          case 'acp.close':
            if (p.session_id !== agent && p.session_id !== piSession) throw Error('Wrong ACP session');
            if (p.session_id === agent) agentClosed = true;
            reply({ op: 'ack' });
            return reply({ op: 'acp.closed', session_id: p.session_id, reason: 'ACP closed' });
          case 'acp.set_model':
            piModel = p.model_id;
            reply({ op: 'ack' });
            return emitPiState();
          case 'acp.set_thinking':
            piThinking = p.level;
            reply({ op: 'ack' });
            return emitPiState();
          case 'acp.set_mode':
            piMode = p.mode_id;
            reply({ op: 'ack' });
            return emitPiState();
          case 'acp.set_config':
            reply({ op: 'ack' });
            return emitPiState();
          case 'acp.compact':
            piCtx = 8;
            reply({ op: 'ack' });
            return emitPiState();
          case 'acp.spawn':
            if (p.agent === 'pi') {
              lastResumedSession = p.resume_session || '';
              reply({
                op: 'acp.spawned',
                session_id: piSession,
                driver: 'pi_rpc',
                external_session_id: p.resume_session || '/tmp/pi-session-1.jsonl',
              });
              return emitPiState();
            }
            if (
              !['codex', 'agy'].includes(p.agent) ||
              (!p.ssh_host_id &&
                !(
                  folders.has(p.cwd) ||
                  ['/work', '/work/main', '/work/cli', '/work/projects/app-a', '/work/main/src'].includes(
                    p.cwd,
                  ) ||
                  p.cwd.startsWith('/work/.negiko/worktrees/')
                ))
            )
              throw Error('Wrong agent');
            actorCwd = p.cwd;
            if (p.cwd === '/work/cli' && ++launches > 1) throw Error('Spawned twice');
            if (agentClosed) {
              agent = uuid();
              agentClosed = false;
            }
            reply({ op: 'acp.spawned', session_id: agent, driver: 'acp', external_session_id: 'acp-ext-1' });
            return acp({
              kind: 'session_state',
              state: {
                driver: 'acp',
                external_session_id: 'acp-ext-1',
                current_model: 'gemini-4-neon',
                available_models: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon' }],
                thinking_level: 'high',
                available_thinking_levels: ['low', 'high'],
                current_mode: 'default',
                available_modes: [
                  { id: 'default', name: 'Default' },
                  { id: 'plan', name: 'Plan' },
                ],
                config_options: [
                  {
                    id: 'mode',
                    name: 'Mode',
                    category: 'mode',
                    current_value: 'default',
                    options: [
                      { id: 'default', name: 'Default' },
                      { id: 'plan', name: 'Plan' },
                    ],
                  },
                  {
                    id: 'model',
                    name: 'Model',
                    category: 'model',
                    current_value: 'gemini-4-neon',
                    options: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon' }],
                  },
                ],
                slash_commands: [],
              },
            });
          case 'acp.prompt': {
            const prompt = p.blocks[0].text;
            if (p.session_id === piSession) {
              reply({ op: 'ack' });
              if (p.delivery === 'steer') {
                piSteered = prompt;
                return;
              }
              if (p.delivery === 'follow_up') {
                piQueued = prompt;
                if (piStreaming) {
                  piStreaming = false;
                  acp(
                    {
                      kind: 'text_delta',
                      text: `pi-complete steer=${piSteered} queue=${piQueued}`,
                    },
                    piSession,
                  );
                  return acp({ kind: 'turn_completed', stop_reason: 'end_turn' }, piSession);
                }
                return;
              }
              acp({ kind: 'turn_started', turn_id: uuid(), provider_or_agent: 'pi' }, piSession);
              acp(
                {
                  kind: 'plan_updated',
                  entries: [
                    { content: 'Analyze code', priority: 'high', status: 'completed' },
                    { content: 'Verify patch', priority: 'medium', status: 'in_progress' },
                  ],
                },
                piSession,
              );
              if (prompt === 'stream-pi') {
                piStreaming = true;
                return acp({ kind: 'text_delta', text: 'pi-streaming ' }, piSession);
              }
              acp(
                {
                  kind: 'text_delta',
                  text: `pi-reply:${prompt}:resumed=${lastResumedSession}:model=${piModel}:think=${piThinking}:mode=${piMode}`,
                },
                piSession,
              );
              return acp({ kind: 'turn_completed', stop_reason: 'end_turn' }, piSession);
            }
            if (p.session_id !== agent || prompts.has(prompt))
              throw Error('Duplicate or misrouted prompt');
            prompts.add(prompt);
            reply({ op: 'ack' });
            acp({ kind: 'turn_started', turn_id: uuid(), provider_or_agent: 'codex' });
            acp({ kind: 'thinking_delta', text: 'Reviewing edits' });
            if (prompt === 'hold') return;
            if (actorCwd === '/work/cli') {
              acp({ kind: 'text_delta', text: 'Agent in ' + actorCwd + ' · ' + prompts.size });
              return acp({ kind: 'turn_completed', stop_reason: 'end_turn' });
            }
            if (prompt === 'tool-trace-demo') {
              acp({
                kind: 'tool_call_started',
                call_id: 'read-1',
                name: 'read',
                title: 'File README.md',
              });
              acp({
                kind: 'tool_call_status',
                call_id: 'read-1',
                status: 'completed',
                output_preview: 'SECRET_RAW_FILE_BODY_SHOULD_NOT_EXPAND',
                locations: [{ path: 'README.md', line: 1 }],
              });
              acp({
                kind: 'tool_call_started',
                call_id: 'cmd-1',
                name: 'execute',
                title: 'Run cargo test',
              });
              acp({
                kind: 'tool_call_args_delta',
                call_id: 'cmd-1',
                args_chunk: '{"command":"cargo test --workspace"}',
              });
              acp({
                kind: 'tool_call_status',
                call_id: 'cmd-1',
                status: 'completed',
                output_preview: 'test result: ok. 42 passed',
                locations: [],
              });
              acp({ kind: 'text_delta', text: '全部检查已完成。' });
              return acp({ kind: 'turn_completed', stop_reason: 'end_turn' });
            }
            if (prompt === 'Rich review') {
              const [, image, file, mention] = p.blocks;
              if (
                image?.type !== 'image' ||
                !image.data_base64.startsWith('iVBOR') ||
                file?.text !== '@file:local.txt\nlocal context' ||
                mention?.text !== '@file:lib.rs\nfn main() {}'
              )
                throw Error('Missing ACP attachments');
              acp({ kind: 'text_delta', text: 'Verified attachment blocks' });
            } else if (!prompt.includes('Add tests')) throw Error('No dispatch note');
            acp({ kind: 'tool_call_started', call_id: 'edit', name: 'write' });
            acp({
              kind: 'tool_call_status',
              call_id: 'edit',
              status: 'running',
              locations: [{ path: 'lib.rs', line: 8 }],
            });
            acp({
              kind: 'diff_generated',
              call_id: 'edit',
              path: 'lib.rs',
              unified_diff: '--- a/lib.rs\n+++ b/lib.rs\n@@ -1 +1 @@\n-before\n+after',
            });
            return acp({
              kind: 'permission_required',
              session_id: agent,
              request_id: 'ticket',
              title: 'Write lib.rs',
              detail: 'Apply this patch?',
              options: [
                { kind: 'allow_once', label: 'Once', id: 'only-this' },
                { kind: 'allow_session', label: 'Session', id: 'all' },
                { kind: 'deny', label: 'No', id: 'reject' },
              ],
            });
          }
          case 'acp.decide':
            if (
              p.session_id !== agent ||
              p.request_id !== 'ticket' ||
              p.chosen_option_id !== 'only-this'
            )
              throw Error('Bad decision');
            reply({ op: 'ack' });
            acp({
              kind: 'permission_resolved',
              request_id: 'ticket',
              chosen_option_id: p.chosen_option_id,
              decided_by: 'operator',
            });
            acp({ kind: 'tool_call_status', call_id: 'edit', status: 'completed', locations: [] });
            acp({ kind: 'text_delta', text: 'Changes applied' });
            return acp({ kind: 'turn_completed', stop_reason: 'end_turn' });
          case 'acp.cancel':
            reply({ op: 'ack' });
            acp({ kind: 'turn_completed', stop_reason: 'cancelled' });
            return reply({ op: 'acp.closed', session_id: agent, reason: 'Agent exited' });
          case 'agent.native_catalog':
            if (host.params.noNativeCatalog === true) {
              throw Error('Unknown op: agent.native_catalog');
            }
            return reply({
              op: 'agent.native_catalog_state',
              agents: [
                { id: 'claude', label: 'Claude Code', available: true, version: '2.1.0', default_mode: 'native_pty' },
                { id: 'codex', label: 'Codex', available: true, version: '0.42.0', default_mode: 'native_pty' },
                { id: 'pi', label: 'Pi', available: true, version: '0.9.0', default_mode: 'structured' },
                { id: 'agy', label: 'Antigravity', available: false, version: null, default_mode: 'structured' },
              ],
            });
          case 'agent.native_spawn': {
            if (target === 'cloud-server') throw Error('Native agents are not allowed on Cloud workspaces');
            const allowedKeys = new Set([
              'op',
              'agent',
              'cwd',
              'ssh_host_id',
              'rows',
              'cols',
              'initial_prompt',
              'isolate_worktree',
              'worktree_name',
            ]);
            for (const key of Object.keys(p)) {
              if (!allowedKeys.has(key)) throw Error('Unexpected field in agent.native_spawn: ' + key);
            }
            const nativePty = uuid();
            const nativeAgentSid = uuid();
            pty = nativePty;
            ptys.add(nativePty);
            const sessionInfo = {
              session_id: nativePty,
              cwd: p.cwd || '/work',
              ssh_host_id: p.ssh_host_id ?? null,
              title: p.agent,
              kind: 'agent_native',
              owner_agent_session_id: nativeAgentSid,
              shell_integration: 'none',
              pinned: false,
              created_at_ms: Date.now(),
              exited: false,
              exit_code: null,
            };
            ptySessions.set(nativePty, sessionInfo);
            reply({ op: 'pty.session_updated', session: sessionInfo });
            const stateInfo: AgentStateInfo = {
              agent_session_id: nativeAgentSid,
              pty_session_id: nativePty,
              agent: p.agent,
              cwd: p.cwd || '/work',
              driver: 'native_pty',
              state: 'working',
              source: 'hook',
              prompt_excerpt: p.initial_prompt ?? null,
              last_reply_excerpt: null,
              updated_at_ms: Date.now(),
            };
            agentStatesList.push(stateInfo);
            emit(uuid(), { op: 'agent.state', info: stateInfo }, localMode ? undefined : (target || 'n1'));
            return reply({
              op: 'agent.native_spawned',
              agent_session_id: nativeAgentSid,
              pty_session_id: nativePty,
              cwd: p.cwd || '/work',
            });
          }
          case 'agent.state_list':
            return reply({ op: 'agent.states', agents: agentStatesList.map((a) => ({ ...a })) });
          case 'agent.native_decide': {
            if (!localMode || host.params.requireSignedApproval) throw Error('Signed decision required');
            const allowedKeys = new Set(['op', 'agent_session_id', 'allow']);
            for (const key of Object.keys(p)) {
              if (!allowedKeys.has(key)) throw Error('Unexpected field in agent.native_decide: ' + key);
            }
            const entry = agentStatesList.find((a) => a.agent_session_id === p.agent_session_id);
            if (entry?.state !== 'waiting_approval') throw Error('No pending native approval');
            entry.state = p.allow ? 'working' : 'idle';
            entry.updated_at_ms = Date.now();
            emit(
              uuid(),
              { op: 'agent.state', info: { ...entry } },
              localMode ? undefined : (target || 'n1'),
            );
            if (p.allow) {
              setTimeout(() => {
                entry.state = 'idle';
                entry.updated_at_ms = Date.now();
                emit(
                  uuid(),
                  { op: 'agent.state', info: { ...entry } },
                  localMode ? undefined : (target || 'n1'),
                );
              }, 20);
            }
            return reply({ op: 'ack' });
          }
          case 'pty.list':
            return reply({ op: 'pty.entries', sessions: [...ptySessions.values()] });
          case 'pty.block_query': {
            const allowedKeys = new Set(['op', 'session_id', 'block_id', 'max_bytes']);
            for (const key of Object.keys(p)) {
              if (!allowedKeys.has(key)) throw Error('Unexpected field in pty.block_query: ' + key);
            }
            const entries = blockStore.get(p.session_id) ?? [];
            const found = entries.find((e) => e.block.block_id === p.block_id);
            if (!found) throw Error('Unknown command block: ' + p.block_id);
            const max = typeof p.max_bytes === 'number' ? p.max_bytes : 16384;
            const out = found.output.slice(0, max);
            return reply({
              op: 'pty.block_output',
              block: { ...found.block },
              output: out,
              truncated: found.output.length > max,
            });
          }
          case 'pty.paste': {
            const allowedKeys = new Set(['op', 'session_id', 'text']);
            for (const key of Object.keys(p)) {
              if (!allowedKeys.has(key)) throw Error('Unexpected field in pty.paste: ' + key);
            }
            if (!ptys.has(p.session_id)) throw Error('Unknown PTY for paste: ' + p.session_id);
            send(
              Protocol.encodeBinary(
                2,
                p.session_id,
                bytes('[PASTED:' + JSON.stringify(String(p.text ?? '')) + ']'),
              ),
            );
            return reply({ op: 'ack' });
          }
          case 'pty.set_meta': {
            const cur = ptySessions.get(p.session_id);
            if (cur) {
              if (p.title !== undefined) cur.title = p.title;
              if (p.pinned !== undefined) cur.pinned = Boolean(p.pinned);
              emit(
                uuid(),
                { op: 'pty.session_updated', session: { ...cur } },
                localMode ? undefined : (target || 'n1'),
              );
            }
            return reply({ op: 'ack' });
          }
          case 'pty.open': {
            pty = uuid();
            ptys.add(pty);
            const useShellInt =
              p.shell_integration === null || p.shell_integration === undefined
                ? v7Settings.terminal.shell_integration
                : Boolean(p.shell_integration);
            ptySessions.set(pty, {
              session_id: pty,
              cwd: p.cwd || '/work',
              ssh_host_id: p.ssh_host_id ?? null,
              title: p.ssh_host_id ? String(p.ssh_host_id) : 'Shell',
              kind: 'shell',
              owner_agent_session_id: null,
              shell_integration: useShellInt ? 'osc133' : 'none',
              pinned: false,
              created_at_ms: Date.now(),
              exited: false,
              exit_code: null,
            });
            if (host.params.withSampleBlocks === true) {
              const now = Date.now();
              const out0 = 'error[E0425]: cannot find value foo in this scope\n';
              const out1 = 'src/lib.rs | 4 ++--\n';
              blockStore.set(pty, [
                {
                  block: {
                    block_id: uuid(),
                    session_id: pty,
                    seq: 0,
                    command: 'cargo test --lib',
                    cwd: p.cwd || '/work',
                    started_at_ms: now - 4200,
                    finished_at_ms: now - 3100,
                    exit_code: 1,
                    source: 'shell',
                    agent_session_id: null,
                    output_bytes: out0.length,
                  },
                  output: out0,
                },
                {
                  block: {
                    block_id: uuid(),
                    session_id: pty,
                    seq: 1,
                    command: 'git diff --stat',
                    cwd: p.cwd || '/work',
                    started_at_ms: now - 2000,
                    finished_at_ms: now - 1800,
                    exit_code: 0,
                    source: 'agent_pty',
                    agent_session_id: uuid(),
                    output_bytes: out1.length,
                  },
                  output: out1,
                },
              ]);
            }
            return reply({ op: 'pty.opened', session_id: pty });
          }
          case 'pty.snapshot_request': {
            const screen = new TerminalBuffer(24, 80);
            const info = ptySessions.get(p.session_id);
            if (info?.kind === 'agent_native') {
              screen.process(bytes(`native:${info.title}:${info.cwd}`));
            } else {
              screen.process(bytes('\x1b[32mHello世界\x1b[m'));
            }
            send(Protocol.encodeBinary(3, p.session_id, screen.snapshot()));
            screen.dispose();
            const sampleBlocks = blockStore.get(p.session_id);
            if (sampleBlocks?.length) {
              emit(
                uuid(),
                {
                  op: 'pty.blocks',
                  session_id: p.session_id,
                  blocks: sampleBlocks.map((e) => ({ ...e.block })),
                },
                localMode ? undefined : (target || 'n1'),
              );
            }
            return send(Protocol.encodeBinary(2, p.session_id, bytes(' output ')));
          }
          case 'pty.resize':
            sizes.set(p.session_id, p.cols + ' × ' + p.rows);
            return reply({ op: 'ack' });
          case 'pty.close': {
            const cur = ptySessions.get(p.session_id);
            if (cur) {
              cur.exited = true;
              cur.exit_code = 0;
            }
            reply({ op: 'ack' });
            return reply({ op: 'pty.closed', session_id: p.session_id, exit_code: 0 });
          }
          case 'local.git_status':
            if (!folders.has(p.cwd) && p.cwd !== '/work/cli') throw Error('Wrong root');
            if (p.cwd === '/work/projects/norepo' && !noRepoInited) {
              return reply({
                op: 'local.git_state',
                is_repo: false,
                branch: null,
                changes: [],
                worktrees: [],
              });
            }
            return reply({
              op: 'local.git_state',
              is_repo: true,
              branch: currentBranch,
              upstream: 'origin/' + currentBranch,
              ahead: 1,
              behind: 0,
              changes:
                committed || discardedLib || p.cwd === '/work/projects/norepo'
                  ? []
                  : [{ path: 'lib.rs', index_status: stagedLib ? 'M' : ' ', worktree_status: stagedLib ? ' ' : 'M' }],
              worktrees:
                worktreeList.length > 1 ? worktreeList.map((w) => w.path) : ['/work', '/work2'],
            });
          case 'local.mkdir': {
            const slash = p.path.lastIndexOf('/');
            const parent = folders.get(p.path.slice(0, slash));
            if (!parent) throw Error('No directory');
            parent.push(p.path.slice(slash + 1));
            folders.set(p.path, []);
            return reply({ op: 'ack' });
          }
          case 'local.fs_tree':
            return reply({
              op: 'local.fs_entries',
              entries: [
                ...(folders.get(p.path) ?? []).map((name) => ({ name, is_dir: true })),
                ...[...files.keys()]
                  .filter((k) => k.startsWith(p.path + '/') && !k.slice(p.path.length + 1).includes('/'))
                  .map((k) => ({
                    name: k.slice(p.path.length + 1),
                    is_dir: false,
                    size_bytes: files.get(k)!.length,
                  })),
              ],
            });
          case 'local.fs_read': {
            const content = files.get(p.path);
            if (content === undefined || p.max_bytes > 262144)
              throw Error('Unbounded or wrong read');
            return reply({ op: 'local.fs_content', content, truncated: false });
          }
          case 'local.open_app':
            if (
              p.target === '/work/lib.rs' &&
              p.line === 8 &&
              ['vscode', 'cursor', 'zed'].includes(p.app)
            )
              return reply({ op: 'ack' });
            if (!['vscode', 'finder'].includes(p.app) || p.target !== '/work')
              throw Error('Bad editor');
            reply({ op: 'ack' });
            return send(Protocol.encodeBinary(2, pty, bytes('opened ' + p.app)));
          case 'local.run_recipe': {
            const run_id = uuid();
            if (p.recipe_id === 'watch') {
              pty = uuid();
              ptys.add(pty);
              return reply({ op: 'local.recipe_started', run_id, pty_session_id: pty });
            }
            reply({ op: 'local.recipe_started', run_id, pty_session_id: null });
            return reply({
              op: 'local.recipe_finished',
              run_id,
              exit_code: 0,
              output: 'Checked ' + p.recipe_id,
            });
          }
          default:
            throw Error(p.op);
        }
      }
      if (p.op === 'node.ping') return reply({ op: 'node.pong', timestamp_ms: p.timestamp_ms });
      if (p.op === 'node.list') {
        const nodes: Record<string, unknown>[] = [];
        if (!localMode && host.params.withCloudServer === true) {
          nodes.push({
            node_id: 'cloud-server',
            display_name: 'Self-Hosted Cloud',
            os_info: 'Linux',
            online: true,
            is_cloud_workspace: true,
            security_mode: 'full_trust',
            agents: host.params.cloudOnly ? [] : ['claude', 'codex', 'pi', 'agy'],
            allowed_roots: ['/work'],
            recipes: ['lint', 'watch'],
          });
        }
        if (localMode || (!host.params.cloudOnly && (host.params.withCloudServer !== true || host.params.localScenario !== true))) {
          nodes.push({
            node_id: nodeId,
            display_name: 'Build Mac',
            os_info: 'macOS',
            online: true,
            is_cloud_workspace: false,
            security_mode: localMode ? 'full_trust' : 'prompt_high_risk',
            agents: ['claude', 'codex', 'pi', 'agy'],
            allowed_roots: ['/work'],
            recipes: ['lint', 'watch'],
          });
        }
        if (!localMode && host.params.withOfflineNode === true) {
          nodes.push({
            node_id: 'offline-box',
            display_name: 'Offline Box',
            os_info: 'Linux',
            online: false,
            is_cloud_workspace: false,
            security_mode: 'prompt_high_risk',
            agents: ['codex'],
            allowed_roots: ['/srv'],
            recipes: [],
          });
        }
        emit(id, { op: 'node.presence', nodes });
      }
      if (p.op === 'bot.turn_cancel') emit(id, { op: 'ack' });
      if (p.op !== 'bot.turn_start') return;
      const event = (event: object) => emit(id, { op: 'bot.event', event, thread_id: p.thread_id });
      event({ kind: 'turn_started', turn_id: uuid(), provider_or_agent: p.provider_id });
      event({ kind: 'thinking_delta', text: 'Private analysis', signature_delta: 'hidden-signature' });
      if (p.messages.at(-1).blocks[0].text === 'hold') return;
      const last = p.messages.at(-1);
      const instruction = p.messages.filter((m: { role: string }) => m.role === 'user').at(-1)
        ?.blocks[0].text;
      if (instruction === '8 commands' || instruction === 'deny command') {
        const previous = last.role === 'tool' ? last.blocks[0] : null;
        if (previous?.is_error || !p.tools?.length) {
          event({
            kind: 'text_delta',
            text: previous?.is_error
              ? 'Denied, executions: ' + commands
              : 'Completed commands: ' + commands,
          });
          return event({ kind: 'turn_completed', stop_reason: 'end_turn' });
        }
        const call_id = 'command-' + commands;
        event({ kind: 'tool_call_started', call_id, name: 'run_command' });
        event({ kind: 'tool_call_args_delta', call_id, args_chunk: JSON.stringify({ command: 'pwd' }) });
        return event({ kind: 'turn_completed', stop_reason: 'tool_calls' });
      }
      if (instruction === 'check attachments') {
        const [, file, folder, image, mention] = last.blocks;
        if (
          file.text !== '@file:brief.txt\nhello' ||
          folder.text !== '@file:spec/brief.txt\nhello' ||
          image.type !== 'image' ||
          image.mime_type !== 'image/png' ||
          !image.data_base64.startsWith('iVBOR') ||
          !mention.text.startsWith('@file:notes.txt\n')
        )
          throw Error('Attachment replay failed');
        event({ kind: 'text_delta', text: 'Received 4 attachments' });
        return event({ kind: 'turn_completed', stop_reason: 'end_turn' });
      }
      if (instruction === 'artifact-demo') {
        event({
          kind: 'text_delta',
          text:
            'Here is a visual summary:\n\n```csv\nMetric,Before,After\nTokens,4800,1200\nLatency,240ms,45ms\n```\n\n```mermaid\nflowchart LR\n  User --> Negiko\n  Negiko --> Engine\n```\n',
        });
        return event({
          kind: 'turn_completed',
          stop_reason: 'end_turn',
          usage: {
            saved_input_tokens: 900,
            input_tokens: 150,
            output_tokens: 80,
            reasoning_tokens: 0,
            cache_read_input_tokens: 120,
            cache_creation_input_tokens: 0,
          },
        });
      }
      if (instruction === 'v6-browser-and-computer') {
        const toolNames = (p.tools ?? []).map((t: { name: string }) => t.name);
        if (
          !toolNames.includes('browser') ||
          !toolNames.includes('computer') ||
          !toolNames.includes('activate_tool_group')
        ) {
          throw Error('Missing lazy v6 tool markers: ' + toolNames.join(','));
        }
        const toolMsgs = p.messages.filter((m: { role: string }) => m.role === 'tool');
        if (toolMsgs.length === 0) {
          event({ kind: 'tool_call_started', call_id: 'act-b', name: 'activate_tool_group' });
          event({
            kind: 'tool_call_args_delta',
            call_id: 'act-b',
            args_chunk: JSON.stringify({ group: 'browser' }),
          });
          event({ kind: 'tool_call_started', call_id: 'act-c', name: 'activate_tool_group' });
          event({
            kind: 'tool_call_args_delta',
            call_id: 'act-c',
            args_chunk: JSON.stringify({ group: 'computer' }),
          });
          return event({ kind: 'turn_completed', stop_reason: 'tool_calls' });
        }
        if (toolMsgs.length === 1) {
          event({ kind: 'tool_call_started', call_id: 'b-open', name: 'browser_open' });
          event({
            kind: 'tool_call_args_delta',
            call_id: 'b-open',
            args_chunk: JSON.stringify({ url: 'https://example.com' }),
          });
          event({ kind: 'tool_call_started', call_id: 'b-act', name: 'browser_act' });
          event({
            kind: 'tool_call_args_delta',
            call_id: 'b-act',
            args_chunk: JSON.stringify({
              session_id: browserSid,
              step: { action: 'click', target_ref: '@b1' },
            }),
          });
          event({ kind: 'tool_call_started', call_id: 'c-act', name: 'computer_act' });
          event({
            kind: 'tool_call_args_delta',
            call_id: 'c-act',
            args_chunk: JSON.stringify({
              session_id: computerSid,
              step: { action: 'click', target_ref: '@c1' },
            }),
          });
          return event({ kind: 'turn_completed', stop_reason: 'tool_calls' });
        }
        const resultsText = last.blocks.map((b: { content?: string }) => b.content ?? '').join(' | ');
        if (!resultsText.includes('order confirmed') || !resultsText.includes('note deleted')) {
          throw Error('Expected approved browser & computer deltas, got: ' + resultsText);
        }
        event({ kind: 'text_delta', text: 'v6 自动化全部完成' });
        return event({
          kind: 'turn_completed',
          response_id: 'resp_v6_done',
          stop_reason: 'end_turn',
          usage: {
            saved_input_tokens: 1800,
            input_tokens: 120,
            output_tokens: 30,
            reasoning_tokens: 0,
            cache_read_input_tokens: 90,
            cache_creation_input_tokens: 0,
          },
        });
      }
      if (instruction === 'web_and_mcp') {
        if (last.role !== 'tool') {
          if (!p.system_prompt?.includes('Follow strict v3 rules.'))
            throw Error('Missing AGENTS.md project rules in system_prompt');
          const toolNames = (p.tools ?? []).map((t: { name: string }) => t.name);
          if (
            !toolNames.includes('web_search') ||
            !toolNames.includes('fetch_url') ||
            !toolNames.includes('mcp__demo__ping')
          )
            throw Error('Missing web or MCP tools: ' + toolNames.join(','));
          event({ kind: 'tool_call_started', call_id: 'w1', name: 'web_search' });
          event({
            kind: 'tool_call_args_delta',
            call_id: 'w1',
            args_chunk: JSON.stringify({ query: 'negiko' }),
          });
          event({ kind: 'tool_call_started', call_id: 'm1', name: 'mcp__demo__ping' });
          event({
            kind: 'tool_call_args_delta',
            call_id: 'm1',
            args_chunk: JSON.stringify({ text: 'v3' }),
          });
          return event({ kind: 'turn_completed', stop_reason: 'tool_calls' });
        }
        const resultsText = last.blocks.map((b: { content?: string }) => b.content ?? '').join(' | ');
        event({ kind: 'text_delta', text: 'Web+MCP ok: ' + resultsText });
        return event({ kind: 'turn_completed', stop_reason: 'end_turn' });
      }
      if (instruction === 'remote sftp edit') {
        if (last.role !== 'tool') {
          if (!p.system_prompt?.includes('Use FP16 on remote GPU.'))
            throw Error('Missing remote AGENTS.md rules via SFTP');
          event({ kind: 'tool_call_started', call_id: 'sftp-w1', name: 'write_file' });
          event({
            kind: 'tool_call_args_delta',
            call_id: 'sftp-w1',
            args_chunk: JSON.stringify({ path: 'train.py', content: 'print("gpu updated")\n' }),
          });
          return event({ kind: 'turn_completed', stop_reason: 'tool_calls' });
        }
        if (sftpFiles.get('/srv/train/train.py') !== 'print("gpu updated")\n')
          throw Error('Remote SFTP write did not land');
        event({ kind: 'text_delta', text: 'Saved remote train.py' });
        return event({ kind: 'turn_completed', stop_reason: 'end_turn' });
      }
      if (last.blocks[0].text === 'write now') {
        const names = (p.tools ?? []).map((t: { name: string }) => t.name);
        if (
          names.length < 5 ||
          !names.includes('write_file') ||
          !names.includes('delegate_subagent') ||
          p.system_prompt !== 'Workspace rules'
        )
          throw Error('Missing workspace tools or tuning');
        event({ kind: 'tool_call_started', call_id: 'write', name: 'write_file' });
        event({
          kind: 'tool_call_args_delta',
          call_id: 'write',
          args_chunk: JSON.stringify({ path: 'notes.txt', content: 'after' }),
        });
        return event({ kind: 'turn_completed', stop_reason: 'tool_calls' });
      }
      if (last.role === 'tool') {
        if (
          written !== 'after' ||
          last.blocks[0].is_error ||
          last.blocks[0].call_id !== 'write' ||
          !p.messages.at(-2).blocks.some((b: { type: string }) => b.type === 'tool_use')
        )
          throw Error('No completed write');
        event({ kind: 'text_delta', text: 'Saved notes.txt' });
        return event({
          kind: 'turn_completed',
          stop_reason: 'end_turn',
          usage: {
            input_tokens: 21,
            output_tokens: 7,
            reasoning_tokens: 3,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
        });
      }
      if (
        instruction?.includes('帮我拆解本周最想推进的一件事') ||
        instruction?.includes('Help me break down my top focus')
      ) {
        const sp = String(p.system_prompt || '');
        const flags = [
          sp.includes('CUSTOM_MUSE_SOUL') ? 'soul=ok' : 'soul=miss',
          sp.includes('USER_LIKES_RUST') ? 'user=ok' : 'user=miss',
          sp.includes('# Recalled Long-Term Memories') && sp.includes('weekly sprint cadence')
            ? 'mem=ok'
            : 'mem=miss',
          sp.includes('# Memory Protocol') ? 'proto=ok' : 'proto=miss',
        ].join(' ');
        event({ kind: 'text_delta', text: 'Muse verified: ' + flags });
        return event({ kind: 'turn_completed', stop_reason: 'end_turn' });
      }
      if (!p.tools?.length) {
        event({ kind: 'tool_call_started', call_id: 'tool', name: 'inspect' });
        event({ kind: 'tool_call_args_delta', call_id: 'tool', args_chunk: '{}' });
        event({ kind: 'tool_call_status', call_id: 'tool', status: 'completed', locations: [] });
      }
      const count = p.messages.length;
      const result =
        p.model + ' saw ' + count + ' messages' + (p.parse_think_tags ? ' with parsing' : '');
      event({ kind: 'text_delta', text: result });
      event({ kind: 'text_delta', text: '\n\n~~~rust\nlet x = 1;\n~~~' });
      event({ kind: 'turn_completed', stop_reason: 'end_turn' });
    },
  };
};
function Client() {
  const w = new Workspace(dial, false);
  // Desktop scenarios simulate a local node without starting an EmbeddedNode.
  if (host.params.forceWebAuthGate !== true && host.params.mobileZeroScan !== true) {
    w.hasLocalHost = () => true;
  }
  if (host.params.withMockDesktopHost === true) {
    let securityMode = 'local_only';
    let pairedId: string | null = null;
    let pairedOrigin: string | null = null;
    let allowedRoots = ['/work', '/work/main'];
    const localProviders = [
      {
        display_name: 'Local',
        badge: 'local',
        provider_id: 'local-p',
        protocol: 'openai_responses',
        models: [{ id: 'Alpha' }],
      },
    ];
    const mockHost = {
      url: 'ws://127.0.0.1/api/v1/ws?token=session',
      info: () =>
        JSON.stringify({
          node: {
            node_id: 'local',
            display_name: 'Build Mac',
            os_info: 'macOS',
            online: true,
            security_mode: securityMode,
            agents: ['claude', 'codex', 'pi', 'agy'],
            recipes: ['lint', 'watch'],
            allowed_roots: allowedRoots,
          },
          paired_id: pairedId,
          paired_origin: pairedOrigin,
          hub_enabled: true,
        }),
      publicProviders: () => JSON.stringify(localProviders),
      pair: async (origin: string, _code: string) => {
        pairedId = 'mac-paired-1';
        pairedOrigin = origin;
      },
      unpair: () => {
        pairedId = null;
        pairedOrigin = null;
      },
      setSecurityMode: async (mode: string) => {
        securityMode = mode;
      },
      setAllowedRoots: (roots: string[]) => {
        allowedRoots = roots;
      },
      chooseDirectory: async () => '/work/picked-folder',
      dispose: () => {},
    };
    (w as any).host = mockHost;
    w.refreshLocal();
  }
  if (host.params.withLocalNode === true) {
    // Signed-in desktop sessions have a separate trusted loopback connection.
    queueMicrotask(() => w.local.open('ws://127.0.0.1/api/v1/ws?token=session'));
  }
  if (host.params.localScenario === true) {
    queueMicrotask(() => {
      w.mode.set('Local');
      w.localProviders.set([
        {
          display_name: 'Local',
          badge: 'local',
          provider_id: 'local-p',
          protocol: 'openai_responses',
          models: [{ id: 'Alpha' }],
        },
      ]);
      const spec = {
        ...newBot('Negiko', 'local'),
        provider_id: 'local-p',
        model: 'Alpha',
        workspace_dir: '/work/main',
      };
      const bot = new Resident(w, spec);
      w.bots.set([bot]);
      w.selected.set(bot);
      // Real embedded startup restores the local storage scope before connecting.
      void w.studio.restore('Local').then(() => {
        w.local.open('ws://127.0.0.1/api/v1/ws?token=session');
        if (host.params.withCloudServer === true) {
          w.cloud.open('ws://127.0.0.1:8787/api/v1/ws?token=session');
        }
      });
    });
  }
  return <Shell w={w} />;
}
mount(() => <Window id="main">{Client}</Window>);
