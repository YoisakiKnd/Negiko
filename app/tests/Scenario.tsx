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
  let pty = uuid();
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
        send(Protocol.encodeBinary(2, pty, body.length === 1 && body[0] === 3 ? bytes('SIGINT') : body));
        return;
      }
      const { id, payload: p, target_node_id: target } = JSON.parse(data);
      const reply = (payload: object) => emit(id, payload, 'n1');
      const acp = (event: object) => reply({ op: 'acp.event', session_id: agent, event });
      if (p.op.startsWith('acp.') || p.op.startsWith('pty.') || p.op.startsWith('local.')) {
        if (target !== 'n1') throw Error('Missing target node');
        switch (p.op) {
          case 'acp.spawn':
            if (p.agent !== 'codex' || p.cwd !== '/work') throw Error('Wrong agent');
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
            if (!prompt.includes('Add tests')) throw Error('No dispatch note');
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
            return reply({ op: 'ack' });
          case 'pty.close':
            reply({ op: 'ack' });
            return reply({ op: 'pty.closed', session_id: p.session_id, exit_code: 0 });
          case 'local.git_status':
            if (p.cwd !== '/work') throw Error('Wrong root');
            return reply({
              op: 'local.git_state',
              branch: 'main',
              changes: [{ path: 'lib.rs', index_status: ' ', worktree_status: 'M' }],
              worktrees: ['/work', '/work2'],
            });
          case 'local.fs_tree':
            return reply({
              op: 'local.fs_entries',
              entries: [{ name: 'lib.rs', is_dir: false, size_bytes: 12 }],
            });
          case 'local.fs_read':
            if (p.path !== '/work/lib.rs' || p.max_bytes > 65536) throw Error('Unbounded or wrong read');
            return reply({ op: 'local.fs_content', content: 'fn main() {}', truncated: false });
          case 'local.open_app':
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
      event({ kind: 'tool_call_started', call_id: 'tool', name: 'inspect' });
      event({ kind: 'tool_call_args_delta', call_id: 'tool', args_chunk: '{}' });
      event({ kind: 'tool_call_status', call_id: 'tool', status: 'completed', locations: [] });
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
