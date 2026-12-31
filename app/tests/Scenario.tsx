// Headless entry only. Exercise the production socket pump, frame codec,
// aggregator, app state and UI, substituting just the WebSocket peer.
import { host, mount } from 'nsh';
import { Window } from 'nsh/desktop';
import { Shell } from '../src/Shell';
import { Workspace } from '../src/workspace';
import { Resident, newBot } from '../src/resident';
import type { Dial } from '../src/Transport';
import { uuid } from '../src/types';

import { Protocol, TerminalBuffer } from 'negiko-native';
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
  const sizes = new Map<string, string>();
  const foregroundJobs = new Map<string, string | null>();
  const sshHosts = new Map<string, Record<string, unknown>>();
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
  const localMode = host.params.localScenario === true;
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
      const reply = (payload: object) => emit(id, payload, localMode ? undefined : 'n1');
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
        p.op.startsWith('pty.') ||
        p.op.startsWith('local.') ||
        p.op.startsWith('subagent.') ||
        p.op.startsWith('ssh.') ||
        p.op.startsWith('sftp.') ||
        p.op.startsWith('monitor.') ||
        p.op.startsWith('token.') ||
        p.op.startsWith('browser.') ||
        p.op.startsWith('computer.') ||
        p.op === 'bot.browser_tool_call' ||
        p.op === 'bot.computer_tool_call'
      ) {
        if (!localMode && target !== 'n1') throw Error('Missing target node');
        switch (p.op) {
          case 'token.savings_query':
            return reply({
              op: 'token.savings_state',
              snapshot: {
                raw_tool_tokens: 4800,
                compressed_tool_tokens: 1200,
                saved_tool_tokens: 3600,
                dedup_hits: 3,
                lazy_schema_saved_tokens: 1400,
                provider_cache_read_tokens: 9000,
                provider_cache_write_tokens: 1000,
                provider_uncached_input_tokens: 2000,
              },
            });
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
          case 'bot.browser_tool_call': {
            if (p.name === 'activate_tool_group') {
              if (p.arguments?.group !== 'browser') throw Error('Bad browser group');
              return reply({ op: 'ack' });
            }
            if (p.name === 'browser_open') {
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
            const entries = [...sftpFiles.keys()]
              .filter((k) => k.startsWith(base + '/') && !k.slice(base.length + 1).includes('/'))
              .map((k) => ({
                name: k.slice(base.length + 1),
                is_dir: false,
                size_bytes: sftpFiles.get(k)!.length,
              }));
            return reply({ op: 'sftp.entries', path: base, entries });
          }
          case 'sftp.read_file': {
            const content = sftpFiles.get(p.path);
            if (content === undefined) throw Error('SFTP file not found: ' + p.path);
            return reply({ op: 'local.fs_content', content, truncated: false });
          }
          case 'sftp.write_file':
            sftpFiles.set(p.path, p.content);
            return reply({ op: 'local.fs_saved', sha256: 'sftp-sha-' + p.content.length });
          case 'sftp.mkdir':
            return reply({ op: 'ack' });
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
          case 'local.workspace_rules':
            if (p.workspace === '/work/rules-bot') {
              return reply({
                op: 'local.workspace_rules_loaded',
                files: ['AGENTS.md'],
                combined_prompt: '# AGENTS.md\n\nFollow strict v3 rules.',
              });
            }
            return reply({ op: 'local.workspace_rules_loaded', files: [], combined_prompt: '' });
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
                  ['/work', '/work/main', '/work/cli', '/work/projects/app-a', '/work/main/src'].includes(
                    p.cwd,
                  ) || p.cwd.startsWith('/work/.negiko/worktrees/')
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
          case 'pty.open':
            pty = uuid();
            ptys.add(pty);
            return reply({ op: 'pty.opened', session_id: pty });
          case 'pty.snapshot_request': {
            const screen = new TerminalBuffer(24, 80);
            screen.process(bytes('\x1b[32mHello世界\x1b[m'));
            send(Protocol.encodeBinary(3, p.session_id, screen.snapshot()));
            screen.dispose();
            return send(Protocol.encodeBinary(2, p.session_id, bytes(' output ')));
          }
          case 'pty.resize':
            sizes.set(p.session_id, p.cols + ' × ' + p.rows);
            return reply({ op: 'ack' });
          case 'pty.close':
            reply({ op: 'ack' });
            return reply({ op: 'pty.closed', session_id: p.session_id, exit_code: 0 });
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
      if (p.op === 'node.list')
        emit(id, {
          op: 'node.presence',
          nodes: [
            {
              node_id: nodeId,
              display_name: 'Build Mac',
              os_info: 'macOS',
              online: true,
              security_mode: localMode ? 'full_trust' : 'prompt_high_risk',
              agents: ['claude', 'codex', 'pi', 'agy'],
              allowed_roots: ['/work'],
              recipes: ['lint', 'watch'],
            },
          ],
        });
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
  if (host.params.localScenario === true) {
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
    queueMicrotask(() => {
      w.local.open('ws://127.0.0.1/api/v1/ws?token=session');
    });
  }
  return <Shell w={w} />;
}
mount(() => <Window id="main">{Client}</Window>);
