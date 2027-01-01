import { mount, Text, cleanup } from 'nsh';
import { Window } from 'nsh/desktop';
import { Protocol } from 'negiko-native';
import { Pane } from '../src/studio';
import { Workspace } from '../src/workspace';
import { uuid } from '../src/types';

function Burst() {
  const a = new Pane(uuid(), 'local', '/work', 'A', 'pty');
  const b = new Pane(uuid(), 'local', '/work', 'B', 'pty');
  const frames: Uint8Array[] = [];
  for (let i = 0; i < 40; i++) {
    for (const pane of [a, b]) {
      frames.push(Protocol.encodeBinary(2, pane.id, new TextEncoder().encode(pane.name)));
    }
  }
  const w = new Workspace(async () => ({
    async write() {},
    async close() {},
    async read() { return frames.shift() ?? new Promise<null>(() => {}); },
  }), false);
  queueMicrotask(() => {
    w.studio.panes.set([a, b]);
    w.local.open('ws://127.0.0.1/');
  });
  cleanup(() => w.close());
  const report = (p: Pane) => p.revision() + ' paint: ' + p.grid!.contents();
  return <Text>{report(a) + ' / ' + report(b)}</Text>;
}
mount(() => <Window id="main">{Burst}</Window>);
