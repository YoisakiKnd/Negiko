// Headless entry only. Exercise the production socket pump, frame codec,
// aggregator, app state and UI, substituting just the WebSocket peer.
import { mount } from 'nsh';
import { Window } from 'nsh/desktop';
import { Shell } from '../src/Shell';
import { Workspace } from '../src/workspace';
import type { Dial } from '../src/Transport';
import { uuid } from '../src/types';

const dial: Dial = async (url) => {
  if (!url.endsWith('/api/v1/ws?token=session')) throw Error('Missing Hub token');
  const queue: string[] = [];
  let resolve: ((s: string | null) => void) | undefined;
  function emit(id: string, payload: object) {
    const data = JSON.stringify({ id, payload });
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
        new Promise<string | null>((done) => {
          resolve = done;
        })
      );
    },
    async close() {
      resolve?.(null);
    },
    async write(data) {
      const { id, payload: p } = JSON.parse(String(data));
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
              recipes: [],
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
