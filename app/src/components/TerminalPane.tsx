import { colors } from '../theme';
import { t } from '../i18n';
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
import { Action, Sheet, label, row } from './kit';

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
    bindings['shift+pageup'] = () => scroll(p.meta().size[0]);
    bindings['shift+pagedown'] = () => scroll(-p.meta().size[0]);
    bindings['mod+='] = bindings['mod+shift+='] = () => zoom(1);
    bindings['mod+-'] = () => zoom(-1);
    bindings['mod+0'] = () => zoom(0);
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
  let width = 0,
    height = 0,
    remainder = 0;
  function scroll(delta: number) {
    if (!delta) return;
    grid.scrollBy(delta);
    p.selection.set(null);
    p.paint();
  }
  function live() {
    grid.setScrollback(0);
    remainder = 0;
    p.selection.set(null);
    p.paint();
    input?.focus();
  }
  function zoom(step: number) {
    grid.setZoom(step ? Math.round(p.meta().zoom * 10 + step) / 10 : 1);
    p.selection.set(null);
    p.paint();
    layout(width, height);
  }
  function layout(w: number, h: number) {
    width = w;
    height = h;
    const [cw, ch] = p.meta().cell;
    if (width < cw || height < ch) return;
    const cols = Math.min(1024, Math.floor(width / cw)),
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
    <View style={{ flex: 1, minHeight: 0, gap: 0 }}>
      <Scroll
        horizontal
        style={{
          flexShrink: 0,
          height: 30,
          backgroundColor: colors().sidebar,
          borderBottomWidth: 1,
          borderColor: colors().line,
        }}
        contentStyle={{
          ...row,
          minWidth: '100%',
          height: 30,
          paddingHorizontal: 10,
          gap: 3,
        }}
      >
        <Text
          testID="terminal-size"
          style={{
            fontFamily: 'monospace',
            fontSize: 11,
            fontVariant: ['tabular-nums'],
            color: colors().muted,
            marginRight: 4,
          }}
        >
          {p.meta().size[1] + ' × ' + p.meta().size[0] + ' ' + p.meta().title}
        </Text>
        <Action
          size="xs"
          id="+ Tab"
          text={t('term.newTab')}
          disabled={s.launching()}
          on={() => s.duplicate(p)}
        />
        <View style={{ flex: 1 }} />
        <Action size="xs" text="A-" on={() => zoom(-1)} />
        <Action size="xs" text={Math.round(100 * p.meta().zoom) + '%'} on={() => zoom(0)} />
        <Action size="xs" text="A+" on={() => zoom(1)} />
        <View style={{ width: 1, height: 12, backgroundColor: colors().line, marginHorizontal: 2 }} />
        <Action
          size="xs"
          id="Copy selection"
          text={t('term.copySelection')}
          on={() => void copy().catch(s.fail)}
          disabled={!p.selection()}
        />
        <Action
          size="xs"
          id="Paste"
          text={t('term.paste')}
          on={() =>
            void Clipboard.readText()
              .then((text) => s.type(p, text))
              .catch(s.fail)
          }
        />
        <Action
          size="xs"
          id="Clear"
          text={t('term.clear')}
          on={() => {
            grid.clear();
            p.selection.set(null);
            p.paint();
          }}
        />
        <Action size="xs" id="Transcript" text={t('term.transcript')} on={() => transcript.set(true)} />
      </Scroll>
      <View
        testID="terminal-grid"
        style={{ flex: 1, minHeight: 0, backgroundColor: '#101217', overflow: 'hidden' }}
        onLayout={(e) => layout(e.bounds.size.width, e.bounds.size.height)}
        onWheel={(e) => {
          remainder -= e.deltaMode === 'lines' ? e.delta.y * 3 : e.delta.y / p.meta().cell[1];
          const rows = Math.trunc(remainder);
          remainder -= rows;
          scroll(rows);
        }}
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
          accessibilityLabel={t('term.inputAria')}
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
        <If when={p.meta().scrollback > 0}>
          <View
            style={{
              position: 'absolute',
              bottom: 10,
              right: 10,
              backgroundColor: colors().card,
              borderWidth: 1,
              borderColor: colors().lineStrong,
              borderRadius: 16,
              boxShadow: colors().shadowSm,
            }}
          >
            <Action
              size="xs"
              id="terminal-live"
              text={t('term.liveTail', { n: p.meta().scrollback })}
              on={live}
            />
          </View>
        </If>
      </View>
      <If when={transcript()}>
        <Sheet title={t('term.visibleTitle')} close={() => transcript.set(false)}>
          <Scroll horizontal>
            <View selectable>
              <Text style={{ color: colors().ink, fontFamily: 'monospace', fontSize: 12.5 }}>
                {contents()}
              </Text>
            </View>
          </Scroll>
          <Action
            size="xs"
            id="Font licenses"
            text={t('term.fontLicenses')}
            on={() => license.update((v) => !v)}
          />
          <If when={license()}>
            <Text style={label}>{grid.fontLicense()}</Text>
          </If>
        </Sheet>
      </If>
    </View>
  );
}
