import { colors } from '../theme';
import {
  Clipboard,
  Scroll,
  Text,
  View,
  signal,
  cleanup,
  keymap,
  type InputRef,
  type GestureResponderEvent,
} from 'nsh';
import { Input } from 'nsh/base';
import { GpuTerminal } from 'negiko-native';
import type { Pane, Point, Studio } from '../studio';
import { Action, Sheet, label, wrap } from './kit';

const keys: Record<string, string> = {
  enter: '\r',
  backspace: '\x7f',
  tab: '\t',
  escape: '\x1b',
  up: '\x1b[A',
  down: '\x1b[B',
  right: '\x1b[C',
  left: '\x1b[D',
  'ctrl+c': '\x03',
  'ctrl+d': '\x04',
  'ctrl+l': '\x0c',
  'ctrl+a': '\x01',
  'ctrl+e': '\x05',
  'ctrl+k': '\x0b',
  'ctrl+r': '\x12',
  'ctrl+u': '\x15',
  'ctrl+z': '\x1a',
  home: '\x1b[H',
  end: '\x1b[F',
  delete: '\x1b[3~',
  pageup: '\x1b[5~',
  pagedown: '\x1b[6~',
};
export function TerminalPane(props: { studio: Studio; pane: Pane }) {
  const { studio: s, pane: p } = props,
    grid = p.grid!;
  const license = signal(false),
    transcript = signal(false),
    edit = signal('');
  let input: InputRef | undefined,
    anchor: Point | undefined,
    unbind: (() => void) | undefined,
    focused = false,
    composing = false;
  function special(stroke: string) {
    if (!composing && keys[stroke]) s.type(p, keys[stroke]);
  }
  function blur() {
    unbind?.();
    unbind = undefined;
  }
  function bind() {
    blur();
    if (!focused || composing) return;
    // Native text controls consume editing keys before onKeyDown, so bind them
    // only for this focused input. Leave Compose and OS paste to the IME.
    const bindings: Record<string, () => void> = {};
    for (const k of Object.keys(keys)) bindings[k] = () => special(k);
    unbind = keymap.bind(bindings, { when: 'always', repeat: true, forFocus: true });
  }
  let reset: number | undefined;
  cleanup(() => {
    clearTimeout(reset);
    blur();
  });
  // A single platform tick can contain several cumulative edits before the
  // controlled value is flushed. Forward only the newly committed suffix.
  function commit(text: string) {
    const prior = edit();
    edit.set(text);
    s.type(p, text.startsWith(prior) ? text.slice(prior.length) : text);
    clearTimeout(reset);
    reset = setTimeout(() => edit.set(''), 50);
  }
  function layout(width: number, height: number) {
    if (width < 8 || height < 18) return;
    const [cw, ch] = p.meta().cell,
      cols = Math.min(1024, Math.floor(width / cw)),
      rows = Math.min(1024, Math.floor(262144 / cols), Math.floor(height / ch));
    s.resize(p, rows, cols);
  }
  const point = (e: GestureResponderEvent) => grid.cellAt(e.locationX, e.locationY) as Point;
  function move(e: GestureResponderEvent) {
    if (anchor) p.selection.set([anchor, point(e)]);
  }
  async function copy() {
    const range = p.selection();
    if (!range) return;
    await Clipboard.writeText(grid.extractSelection(...range[0], ...range[1]));
  }
  function contents() {
    p.revision();
    return grid.contents();
  }
  return (
    <View style={{ flex: 1, minHeight: 0, gap: 5 }}>
      <View style={wrap}>
        <Action text="Copy selection" on={() => void copy().catch(s.fail)} disabled={!p.selection()} />
        <Action
          text="Paste"
          on={() =>
            void Clipboard.readText()
              .then((text) => s.type(p, text))
              .catch(s.fail)
          }
        />
        <Action text="Transcript" on={() => transcript.set(true)} />
        <Text style={label}>{p.meta().size[1] + ' × ' + p.meta().size[0] + ' ' + p.meta().title}</Text>
      </View>
      <View
        testID="terminal-grid"
        style={{ flex: 1, minHeight: 0, backgroundColor: '#0F191D', overflow: 'hidden' }}
        onLayout={(e) => layout(e.bounds.size.width, e.bounds.size.height)}
        onPress={() => input?.focus()}
        onStartShouldSetResponder={() => true}
        onResponderGrant={(e) => {
          s.focus(p);
          input?.focus();
          anchor = point(e);
          p.selection.set(null);
          return true;
        }}
        onResponderMove={move}
        onResponderRelease={(e) => {
          if (anchor && p.selection()) move(e);
          anchor = undefined;
          queueMicrotask(() => input?.focus());
        }}
        onResponderTerminate={() => {
          anchor = undefined;
        }}
      >
        <GpuTerminal
          bufferId={grid.bufferId}
          revision={p.revision()}
          selection={JSON.stringify(p.selection())}
          style={{ flex: 1 }}
        />
        <Input
          ref={(r) => {
            input = r;
          }}
          testID="terminal-input"
          accessibilityLabel="Terminal input"
          value={edit()}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          submitBehavior="submit"
          pasteBehavior="report"
          onPaste={(e) => s.type(p, e.text)}
          onFocus={() => {
            focused = true;
            s.focus(p);
            bind();
          }}
          onBlur={() => {
            focused = false;
            blur();
          }}
          onCompositionChange={(e) => {
            composing = e.composing;
            if (composing) blur();
            else bind();
          }}
          onChange={(e) => commit(e.value)}
          onKeyDown={(e) => {
            if (e.isComposing || e.defaultPrevented) return;
            const k = e.key.toLowerCase().replace(/^arrow/, '');
            special(e.modifiers.control ? 'ctrl+' + k : k);
          }}
          onSubmit={() => special('enter')}
          style={{
            position: 'absolute',
            width: 1,
            height: 1,
            padding: 0,
            opacity: 0,
            left: Math.min(p.meta().cursor[1], p.meta().size[1] - 1) * p.meta().cell[0],
            top: (p.meta().cursor[0] + 1) * p.meta().cell[1],
          }}
        />
      </View>
      <If when={transcript()}>
        <Sheet title="Visible terminal" close={() => transcript.set(false)}>
          <Scroll horizontal>
            <View selectable>
              <Text style={{ color: colors().ink, fontFamily: 'monospace' }}>{contents()}</Text>
            </View>
          </Scroll>
          <Action text="Font licenses" on={() => license.update((v) => !v)} />
          <If when={license()}>
            <Text style={label}>{grid.fontLicense()}</Text>
          </If>
        </Sheet>
      </If>
    </View>
  );
}
