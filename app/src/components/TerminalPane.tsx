import { colors, TERMINAL_BG } from '../theme';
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
import { ContextMenu, Input } from 'nsh/base';
import { GpuTerminal } from 'negiko-native';
import type { Pane, Point, Studio } from '../studio';
import type { CommandBlock } from '../types';
import { Icon } from './icons';
import { Action, Sheet, card, label, row, typeScale } from './kit';
import { CommandBlocksPanel, CommandBlocksToggle, setBlocksPanelOpen } from './CommandBlocksStrip';
import { InlineBlockAiPopover } from './InlineBlockAiPopover';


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
 * safe to inject into a terminal line (Negiko terminal drag-and-drop convention).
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

export function TerminalPane(props: {
  studio: Studio;
  pane: Pane;
  onFocusPane?: () => void;
}) {
  const { studio: s, pane: p } = props,
    grid = p.grid!;
  const focusThisPane = () => {
    if (props.onFocusPane) props.onFocusPane();
    else s.focus(p);
  };
  const license = signal(false),
    transcript = signal(false),
    searchOpen = signal(false),
    searchQuery = signal(''),
    pendingPaste = signal<string | null>(null),
    menuOpen = signal(false),
    dragOver = signal(false),
    inlineAiBlock = signal<CommandBlock | null>(null),
    edit = signal('');
  const ghostCmd = () => s.w.terminalPool.ghostCommand(p.sessionId);
  const acceptGhostCommand = () => {
    const cmd = ghostCmd();
    if (!cmd) return;
    s.w.terminalPool.clearGhostCommand(p.sessionId);
    void s.w.terminalPool.pasteText(p.sessionId, cmd).catch(s.fail);
    input?.focus();
  };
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
    if (stroke === 'tab' && ghostCmd()) {
      acceptGhostCommand();
      return;
    }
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
  function clearTerminal() {
    grid.clear();
    p.selection.set(null);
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
    bindings['shift+pageup'] = () => scroll(p.screen().size[0]);
    bindings['shift+pagedown'] = () => scroll(-p.screen().size[0]);
    bindings['mod+='] = bindings['mod+shift+='] = () => zoom(1);
    bindings['mod+-'] = () => zoom(-1);
    bindings['mod+0'] = () => zoom(0);
    bindings['mod+f'] = () => openSearch();
    bindings['mod+k'] = () => {
      const selected = s.w.terminalPool.selectedBlock(p.sessionId);
      if (selected) {
        inlineAiBlock.set(selected);
      } else {
        clearTerminal();
      }
    };
    bindings['mod+c'] = () => {
      if (p.selection()) void copy().catch(s.fail);
    };
    bindings['mod+v'] = () =>
      void Clipboard.readText()
        .then((text) => handlePaste(text))
        .catch(s.fail);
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
    grid.setZoom(step ? Math.round(p.screen().zoom * 10 + step) / 10 : 1);
    p.selection.set(null);
    p.paint();
    layout(width, height);
  }
  function layout(w: number, h: number) {
    width = w;
    height = h;
    const [cw, ch] = p.screen().cell;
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
    const st = p.screen().search;
    if (!st || st.total === 0) return '0/0';
    return ((st.current_index ?? 0) + 1) + '/' + st.total;
  };

  s.w.onCommand((command) => {
    if (!command.startsWith('term-')) return;
    const isFocusedHere =
      s.w.appMode() === 'terminal'
        ? s.w.terminalPool.focusedPane() === p
        : s.w.view() === 'Studio' && s.focused() === p;
    if (!isFocusedHere) {
      return;
    }
    if (command === 'term-clear') {
      clearTerminal();
    } else if (command === 'term-transcript') {
      transcript.set(true);
    } else if (command === 'term-search') {
      if (searchOpen()) closeSearch();
      else openSearch();
    } else if (command === 'term-copy') {
      void copy().catch(s.fail);
    } else if (command === 'term-zoom-in') {
      zoom(1);
    } else if (command === 'term-zoom-out') {
      zoom(-1);
    } else if (command === 'term-zoom-reset') {
      zoom(0);
    }
  });

  const runMenu = (fn: () => void) => {
    menuOpen.set(false);
    fn();
  };

  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: TERMINAL_BG }}>
      <ContextMenu
        open={menuOpen()}
        onOpenChange={(e) => menuOpen.set(e.open)}
        popupStyle={{
          ...card,
          padding: 5,
          gap: 2,
          width: 212,
          borderColor: colors().lineStrong,
          boxShadow: colors().shadowMd,
        }}
        trigger={
          <View
            style={{
              flex: 1,
              minHeight: 0,
              backgroundColor: TERMINAL_BG,
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderWidth: dragOver() ? 1 : 0,
              borderColor: dragOver() ? colors().jade : 'transparent',
            }}
          >
            <View
              testID="terminal-grid"
              style={{
                flex: 1,
                minHeight: 0,
                backgroundColor: TERMINAL_BG,
                overflow: 'hidden',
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
                remainder -=
                  e.deltaMode === 'lines' ? e.delta.y * 3 : e.delta.y / p.screen().cell[1];
                const rows = Math.trunc(remainder);
                remainder -= rows;
                scroll(rows);
              }}
              onPress={() => input?.focus()}
              onStartShouldSetResponder={() => true}
              onResponderGrant={(e) => {
                focusThisPane();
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
                ios={{ inputAccessoryViewID: 'negiko-term-accessory' }}
                value={edit()}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                submitBehavior="submit"
                pasteBehavior="report"
                onPaste={(e) => handlePaste(e.text)}
                onFocus={() => {
                  focused = true;
                  focusThisPane();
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
                  left: Math.min(p.screen().cursor[1], Math.max(0, p.screen().size[1] - 1)) * p.screen().cell[0],
                  top: Math.min(p.screen().cursor[0], Math.max(0, p.screen().size[0] - 1)) * p.screen().cell[1],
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
                      color: p.screen().search.total > 0 ? colors().jade : colors().muted,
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
              <CommandBlocksToggle studio={s} pane={p} />
              <CommandBlocksPanel
                studio={s}
                pane={p}
                onAskAi={(block) => inlineAiBlock.set(block)}
              />
              <If when={inlineAiBlock()}>
                {(blk) => (
                  <InlineBlockAiPopover
                    studio={s}
                    pane={p}
                    block={blk()}
                    close={() => {
                      inlineAiBlock.set(null);
                      input?.focus();
                    }}
                  />
                )}
              </If>
              <If when={p.screen().scrollback > 0}>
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
                    text={t('term.liveTail', { n: p.screen().scrollback })}
                    on={live}
                  />
                </View>
              </If>
            </View>
          </View>
        }
      >
        <View testID="terminal-context-menu" style={{ gap: 2 }}>
          <Action
            size="xs"
            id="Copy selection"
            text={t('term.copySelection') + '  ⌘C'}
            disabled={!p.selection()}
            on={() => runMenu(() => void copy().catch(s.fail))}
          />
          <Action
            size="xs"
            id="Paste"
            text={t('term.paste') + '  ⌘V'}
            on={() =>
              runMenu(() =>
                void Clipboard.readText()
                  .then((text) => handlePaste(text))
                  .catch(s.fail),
              )
            }
          />
          <Action
            size="xs"
            icon="search"
            id="terminal-search-btn"
            text={t('term.search') + '  ⌘F'}
            on={() => runMenu(() => (searchOpen() ? closeSearch() : openSearch()))}
          />
          <If when={s.w.terminalPool.blocksForSession(p.sessionId).length > 0}>
            <Action
              size="xs"
              icon="clock"
              id="terminal-blocks-menu"
              text={t('blocks.title', { count: s.w.terminalPool.blocksForSession(p.sessionId).length })}
              on={() => runMenu(() => setBlocksPanelOpen(p.sessionId, true))}
            />
          </If>
          <View style={{ height: 1, backgroundColor: colors().line, marginVertical: 2 }} />
          <Action
            size="xs"
            icon="columns"
            text={t('studio.splitRight')}
            disabled={s.launching()}
            on={() => runMenu(() => s.splitWithTerminal('horizontal', p))}
          />
          <Action
            size="xs"
            icon="rows"
            text={t('studio.splitDown')}
            disabled={s.launching()}
            on={() => runMenu(() => s.splitWithTerminal('vertical', p))}
          />
          <View style={{ height: 1, backgroundColor: colors().line, marginVertical: 2 }} />
          <View style={{ ...row, gap: 3, paddingHorizontal: 4 }}>
            <Action size="xs" text="A-" on={() => runMenu(() => zoom(-1))} />
            <Action
              size="xs"
              text={Math.round(100 * p.screen().zoom) + '%'}
              on={() => runMenu(() => zoom(0))}
            />
            <Action size="xs" text="A+" on={() => runMenu(() => zoom(1))} />
          </View>
          <Action
            size="xs"
            id="Clear"
            text={t('term.clear') + '  ⌘K'}
            on={() => runMenu(clearTerminal)}
          />
          <Action
            size="xs"
            id="Transcript"
            text={t('term.transcript')}
            on={() => runMenu(() => transcript.set(true))}
          />
          <View style={{ height: 1, backgroundColor: colors().line, marginVertical: 2 }} />
          <Action
            size="xs"
            danger
            id="Close PTY"
            text={t('studio.closePty') + '  ⌘W'}
            disabled={p.closing()}
            on={() => runMenu(() => s.end(p))}
          />
        </View>
      </ContextMenu>
      <If when={ghostCmd()}>
        <View
          testID="terminal-ghost-bar"
          style={{
            ...row,
            paddingHorizontal: 10,
            paddingVertical: 6,
            gap: 8,
            borderTopWidth: 1,
            borderColor: colors().line,
            backgroundColor: colors().sidebar,
          }}
        >
          <Icon name="wand" size={12.5} color="#A78BFA" />
          <Text
            style={{
              fontFamily: 'monospace',
              fontSize: typeScale.sm,
              color: colors().muted,
              flex: 1,
              numberOfLines: 1,
            }}
          >
            {`$ ${ghostCmd()}`}
          </Text>
          <Action
            size="xs"
            variant="subtle"
            id="terminal-accept-ghost"
            text={t('blocks.acceptGhost')}
            on={acceptGhostCommand}
          />
          <Action
            size="xs"
            compact
            icon="close"
            id="terminal-dismiss-ghost"
            text={t('common.dismiss')}
            on={() => s.w.terminalPool.clearGhostCommand(p.sessionId)}
          />
        </View>
      </If>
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
