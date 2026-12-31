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
  openUrl,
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

type LinkHit = {
  kind: 'url' | 'path';
  target: string;
  line: number | null;
  col: number | null;
};

function isMultilinePaste(text: string): boolean {
  return text.includes('\n') || /\r[^\r\n]/.test(text);
}

function pasteLineCount(text: string): number {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').length;
}

function pastePreview(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const head = lines.slice(0, 3).join('\n');
  return lines.length > 3 ? head + '\n…' : head;
}

function posixQuoteToken(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

/**
 * Convert dropped `file://` URIs and `http(s)://` links into POSIX shell-quoted tokens
 * safe to inject into a terminal line (Congminal drag-and-drop convention).
 */
export function formatDroppedFileUris(uris: string[], links: string[] = []): string {
  const tokens: string[] = [];
  for (const raw of uris) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    let resolved = trimmed;
    if (trimmed.toLowerCase().startsWith('file://')) {
      try {
        const parsed = new URL(trimmed);
        let pathname = decodeURIComponent(parsed.pathname);
        if (/^\/[A-Za-z]:\//.test(pathname)) pathname = pathname.slice(1);
        resolved = pathname;
      } catch {
        resolved = trimmed.replace(/^file:\/\//i, '');
      }
    }
    if (resolved) tokens.push(posixQuoteToken(resolved));
  }
  for (const link of links) {
    const trimmed = link.trim();
    if (trimmed) tokens.push(posixQuoteToken(trimmed));
  }
  return tokens.join(' ');
}

export function TerminalPane(props: { studio: Studio; pane: Pane }) {
  const { studio: s, pane: p } = props,
    grid = p.grid!;
  const license = signal(false),
    transcript = signal(false),
    searchOpen = signal(false),
    searchQuery = signal(''),
    pendingPaste = signal<string | null>(null),
    dragOver = signal(false),
    edit = signal('');
  let input: InputRef | undefined,
    anchor: Point | undefined,
    unbind: (() => void) | undefined,
    focused = false,
    composing = false,
    modHeld = false,
    lastClickAt = 0,
    lastClickCell: Point | null = null,
    clickCount = 0;

  function special(stroke: string) {
    if (!composing && keys[stroke]) s.type(p, keys[stroke]);
  }
  function blur() {
    unbind?.();
    unbind = undefined;
  }
  function openSearch() {
    searchOpen.set(true);
    if (searchQuery()) {
      grid.setSearch(searchQuery());
      p.paint();
    }
  }
  function closeSearch() {
    searchOpen.set(false);
    grid.clearSearch();
    p.paint();
    input?.focus();
  }
  function updateSearch(q: string) {
    searchQuery.set(q);
    if (q) grid.setSearch(q);
    else grid.clearSearch();
    p.paint();
  }
  function stepSearch(forward: boolean) {
    if (!searchQuery()) return;
    grid.searchStep(forward);
    p.paint();
  }
  function sendPasteBytes(text: string) {
    const bytes = grid.formatPaste(text);
    s.typeBytes(p, new Uint8Array(bytes));
  }
  function handlePaste(text: string) {
    if (!text) return;
    if (isMultilinePaste(text)) {
      pendingPaste.set(text);
    } else {
      sendPasteBytes(text);
    }
  }
  function confirmPendingPaste() {
    const text = pendingPaste();
    if (!text) return;
    pendingPaste.set(null);
    sendPasteBytes(text);
    input?.focus();
  }
  function cancelPendingPaste() {
    pendingPaste.set(null);
    input?.focus();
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
    bindings['mod+f'] = () => openSearch();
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
  function tryOpenLink(pt: Point): boolean {
    try {
      const raw = grid.linkAt(pt[0], pt[1]);
      const hit: LinkHit | null = JSON.parse(raw);
      if (!hit) return false;
      if (hit.kind === 'url') {
        void openUrl(hit.target);
      } else {
        s.openApp(p, 'vscode', { path: hit.target, line: hit.line, column: hit.col });
      }
      return true;
    } catch {
      return false;
    }
  }
  const searchBadge = () => {
    const st = p.meta().search;
    if (!st || st.total === 0) return '0/0';
    return ((st.current_index ?? 0) + 1) + '/' + st.total;
  };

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
          paddingHorizontal: 6,
          gap: 1,
        }}
      >
        <Text
          testID="terminal-size"
          style={{
            fontFamily: 'monospace',
            fontSize: 11,
            fontVariant: ['tabular-nums'],
            color: colors().muted,
            maxWidth: 108,
            maxHeight: 16,
            overflow: 'hidden',
            marginRight: 2,
          }}
        >
          {p.meta().size[1] + ' × ' + p.meta().size[0] + ' ' + p.meta().title}
        </Text>
        <If when={p.meta().last_exit_code != null}>
          <Text
            testID="terminal-exit-status"
            style={{
              fontSize: 11,
              fontWeight: 700,
              color: p.meta().last_exit_code === 0 ? colors().jade : colors().danger,
              marginRight: 2,
            }}
          >
            {p.meta().last_exit_code === 0 ? '✓' : '! ' + p.meta().last_exit_code}
          </Text>
        </If>
        <Action
          size="xs"
          id="+ Tab"
          text={t('term.newTab')}
          disabled={s.launching()}
          on={() => s.duplicate(p)}
        />
        <View style={{ flex: 1 }} />
        <Action
          size="xs"
          compact
          icon="search"
          id="terminal-search-btn"
          text={t('term.search')}
          active={searchOpen()}
          on={() => (searchOpen() ? closeSearch() : openSearch())}
        />
        <Action size="xs" text="A-" on={() => zoom(-1)} />
        <Action size="xs" text={Math.round(100 * p.meta().zoom) + '%'} on={() => zoom(0)} />
        <Action size="xs" text="A+" on={() => zoom(1)} />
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
              .then((text) => handlePaste(text))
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
        style={{
          flex: 1,
          minHeight: 0,
          backgroundColor: '#101217',
          overflow: 'hidden',
          borderWidth: dragOver() ? 1 : 0,
          borderColor: dragOver() ? colors().jade : 'transparent',
        }}
        onFileDragEnter={() => dragOver.set(true)}
        onFileDragLeave={() => dragOver.set(false)}
        onFileDrop={(e) => {
          dragOver.set(false);
          const text = formatDroppedFileUris(e.uris, e.links);
          if (text) handlePaste(text + ' ');
        }}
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
          const pt = point(e);
          if (modHeld && tryOpenLink(pt)) {
            anchor = undefined;
            return true;
          }
          const now = Date.now();
          if (
            lastClickCell &&
            lastClickCell[0] === pt[0] &&
            lastClickCell[1] === pt[1] &&
            now - lastClickAt < 400
          ) {
            clickCount = (clickCount % 3) + 1;
          } else {
            clickCount = 1;
          }
          lastClickAt = now;
          lastClickCell = pt;
          if (clickCount === 2) {
            const range: [Point, Point] | null = JSON.parse(grid.wordRangeAt(pt[0], pt[1]));
            p.selection.set(range);
            anchor = undefined;
            return true;
          }
          if (clickCount === 3) {
            const range: [Point, Point] | null = JSON.parse(grid.lineRangeAt(pt[0], pt[1]));
            p.selection.set(range);
            anchor = undefined;
            return true;
          }
          anchor = pt;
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
          onPaste={(e) => handlePaste(e.text)}
          onFocus={() => {
            focused = true;
            s.focus(p);
            bind();
          }}
          onBlur={() => {
            focused = false;
            modHeld = false;
            blur();
          }}
          onCompositionChange={(e) => {
            composing = e.composing;
            if (composing) blur();
            else bind();
          }}
          onChange={(e) => commit(e.value)}
          onKeyDown={(e) => {
            const mods = e.modifiers as unknown as Record<string, boolean | undefined>;
            modHeld = !!(mods.meta || mods.super || mods.command || e.modifiers.control);
            if (e.isComposing || e.defaultPrevented) return;
            const k = e.key.toLowerCase().replace(/^arrow/, '');
            if (pendingPaste()) {
              if (k === 'enter') {
                confirmPendingPaste();
                return;
              }
              if (k === 'escape') {
                cancelPendingPaste();
                return;
              }
            }
            special(e.modifiers.control ? 'ctrl+' + k : k);
          }}
          onSubmit={() => {
            if (pendingPaste()) confirmPendingPaste();
            else special('enter');
          }}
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
        <If when={searchOpen()}>
          <View
            testID="terminal-search-bar"
            style={{
              ...row,
              position: 'absolute',
              top: 8,
              right: 12,
              zIndex: 20,
              gap: 4,
              paddingHorizontal: 8,
              paddingVertical: 5,
              borderRadius: 10,
              borderCurve: 'continuous',
              backgroundColor: colors().card,
              borderWidth: 1,
              borderColor: colors().lineStrong,
              boxShadow: colors().shadowMd,
            }}
          >
            <Input
              testID="terminal-search-input"
              autoFocus
              value={searchQuery()}
              placeholder={t('term.searchPlaceholder')}
              onChange={(e) => updateSearch(e.value)}
              onSubmit={() => stepSearch(true)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  closeSearch();
                } else if (e.key === 'Enter' && e.modifiers.shift) {
                  stepSearch(false);
                }
              }}
              style={{
                width: 170,
                height: 24,
                fontSize: 12,
                paddingHorizontal: 6,
                color: colors().ink,
                placeholderColor: colors().muted,
                backgroundColor: colors().subtle,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: colors().line,
              }}
            />
            <Text
              testID="terminal-search-count"
              style={{
                fontSize: 11,
                fontVariant: ['tabular-nums'],
                color: p.meta().search.total > 0 ? colors().jade : colors().muted,
                minWidth: 30,
              }}
            >
              {searchBadge()}
            </Text>
            <Action
              size="xs"
              id="terminal-search-prev"
              text="↑"
              on={() => stepSearch(false)}
            />
            <Action
              size="xs"
              id="terminal-search-next"
              text="↓"
              on={() => stepSearch(true)}
            />
            <Action
              size="xs"
              compact
              icon="close"
              id="terminal-search-close"
              text={t('term.searchClose')}
              on={closeSearch}
            />
          </View>
        </If>
        <If when={pendingPaste()}>
          {(pasteText) => (
            <View
              testID="terminal-paste-guard"
              style={{
                position: 'absolute',
                left: 12,
                right: 12,
                bottom: 12,
                zIndex: 25,
                padding: 10,
                gap: 6,
                borderRadius: 11,
                borderCurve: 'continuous',
                backgroundColor: colors().card,
                borderWidth: 1,
                borderColor: colors().amber,
                boxShadow: colors().shadowMd,
              }}
            >
              <View style={row}>
                <Text style={{ flex: 1, fontSize: 12.5, fontWeight: 600, color: colors().amber }}>
                  {t('term.pasteGuardTitle', { lines: pasteLineCount(pasteText()) })}
                </Text>
                <Action
                  size="xs"
                  id="cancel-multiline-paste"
                  text={t('term.pasteCancel')}
                  on={cancelPendingPaste}
                />
                <Action
                  size="xs"
                  primary
                  id="confirm-multiline-paste"
                  text={t('term.pasteConfirm')}
                  on={confirmPendingPaste}
                />
              </View>
              <Text style={{ fontSize: 11, color: colors().secondary }}>
                {t('term.pasteGuardHint')}
              </Text>
              <View
                style={{
                  padding: 7,
                  borderRadius: 7,
                  backgroundColor: colors().subtle,
                  borderWidth: 1,
                  borderColor: colors().line,
                }}
              >
                <Text
                  style={{
                    fontFamily: 'monospace',
                    fontSize: 11.5,
                    color: colors().ink,
                    numberOfLines: 3,
                  }}
                >
                  {pastePreview(pasteText())}
                </Text>
              </View>
            </View>
          )}
        </If>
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
