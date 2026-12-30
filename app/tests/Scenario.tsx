// Headless entry only. Exercise the production socket pump, frame codec,
// aggregator, app state and UI, substituting just the WebSocket peer.
import { mount } from 'nsh';
import { Window } from 'nsh/desktop';
import { Shell } from '../src/Shell';
import { Workspace } from '../src/workspace';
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
    launches = 0;
  const sizes = new Map<string, string>();
  const agents = new Map(),
    recipes = new Map();
  const folders = new Map<string, string[]>([
    ['/work', ['projects']],
    ['/work/projects', ['app-a', 'app-ab']],
    ['/work/projects/app-a', []],
    ['/work/main', ['src']],
    ['/work/main/src', []],
  ]);
  const agent = uuid(),
    prompts = new Set<string>();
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
        if (header.kind !== 1 || header.session_id !== pty) throw Error('Invalid stdin');
        const body = data.subarray(header.payload_offset);
        if (new TextDecoder().decode(body) === ':size')
          return send(Protocol.encodeBinary(2, pty, bytes('resized ' + sizes.get(pty))));
        send(Protocol.encodeBinary(2, pty, body.length === 1 && body[0] === 3 ? bytes('SIGINT') : body));
        return;
      }
      const { id, payload: p, target_node_id: target } = JSON.parse(data);
      const reply = (payload: object) => emit(id, payload, 'n1');
      const acp = (event: object) => reply({ op: 'acp.event', session_id: agent, event });
      if (p.op.startsWith('acp.') || p.op.startsWith('pty.') || p.op.startsWith('local.')) {
        if (target !== 'n1') throw Error('Missing target node');
        switch (p.op) {
          case 'local.config_get':
          case 'local.agent_upsert':
          case 'local.agent_remove':
          case 'local.recipe_upsert':
          case 'local.recipe_remove': {
            if (p.agent) agents.set(p.agent.id, p.agent);
            if (p.recipe) recipes.set(p.recipe.id, p.recipe);
            if (p.agent_id) agents.delete(p.agent_id);
            if (p.recipe_id) recipes.delete(p.recipe_id);
            return reply({
              op: 'local.config_state',
              agents: [...agents.values()],
              recipes: [...recipes.values()],
              allowed_roots: ['/work'],
            });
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
            if (p.session_id !== agent) throw Error('Wrong ACP session');
            reply({ op: 'ack' });
            return reply({ op: 'acp.closed', session_id: p.session_id, reason: 'ACP closed' });
          case 'acp.spawn':
            if (
              p.agent !== 'codex' ||
              !['/work', '/work/main', '/work/cli', '/work/projects/app-a', '/work/main/src'].includes(
                p.cwd,
              )
            )
              throw Error('Wrong agent');
            actorCwd = p.cwd;
            if (p.cwd === '/work/cli' && ++launches > 1) throw Error('Spawned twice');
            return reply({ op: 'acp.spawned', session_id: agent });
          case 'acp.prompt': {
            const prompt = p.blocks[0].text;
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
            return reply({
              op: 'local.git_state',
              branch: 'main',
              changes: [{ path: 'lib.rs', index_status: ' ', worktree_status: 'M' }],
              worktrees: ['/work', '/work2'],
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
                { name: 'lib.rs', is_dir: false, size_bytes: 12 },
              ],
            });
          case 'local.fs_read':
            if (p.path !== '/work/lib.rs' || p.max_bytes > 65536) throw Error('Unbounded or wrong read');
            return reply({ op: 'local.fs_content', content: 'fn main() {}', truncated: false });
          case 'local.open_app':
            if (
              p.target === '/work/lib.rs' &&
              p.line === 8 &&
              ['vscode', 'cursor', 'zed'].includes(p.app)
            )
              return reply({ op: 'ack' });
            if (p.app !== 'vscode' || p.target !== '/work') throw Error('Bad editor');
            reply({ op: 'ack' });
            return send(Protocol.encodeBinary(2, pty, bytes('opened vscode')));
          case 'local.run_recipe': {
            const run_id = uuid();
            if (p.recipe_id === 'watch') {
              pty = uuid();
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
              node_id: 'n1',
              display_name: 'Build Mac',
              os_info: 'macOS',
              online: true,
              security_mode: 'prompt_high_risk',
              agents: ['claude', 'codex'],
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
      if (last.blocks[0].text === 'write now') {
        if (p.tools?.length !== 5 || p.system_prompt !== 'Workspace rules')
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
  return <Shell w={w} />;
}
mount(() => <Window id="main">{Client}</Window>);
