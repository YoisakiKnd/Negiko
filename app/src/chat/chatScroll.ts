import { signal, type ScrollEvent, type ScrollRef } from 'nsh';

export type ChatScrollController = {
  isNearBottom: () => boolean;
  showJumpPill: () => boolean;
  scrollY: () => number;
  viewportHeight: () => number;
  contentHeight: () => number;
  bindRef: (ref: ScrollRef | undefined) => void;
  onScroll: (e: ScrollEvent) => void;
  onViewportLayout: (height: number) => void;
  onContentLayout: (contentHeight: number) => void;
  markSession: (key: string) => void;
  onStreamProgress: (streaming: boolean, progressKey: string) => void;
  scrollToBottom: (animated?: boolean) => void;
  registerTurnOffset: (turnId: string, y: number) => void;
  clearTurnOffsets: () => void;
  activeTurnId: (turnIds: readonly string[]) => string | null;
  scrollToTurn: (turnId: string) => void;
};

/**
 * Smart chat scroll controller that prevents scroll-snap bugs when users expand/collapse
 * reasoning blocks or tool outputs, tracks per-turn Y offsets for the minimap ruler rail,
 * and preserves smooth auto-follow during active streaming.
 */
export function createChatScrollController(): ChatScrollController {
  let scroller: ScrollRef | undefined;
  let pendingInitialScroll = true;
  let lastSessionKey = '';
  let lastStreamProgress = '';
  const turnOffsets = new Map<string, number>();

  const isNearBottom = signal(true);
  const showJumpPill = signal(false);
  const scrollY = signal(0);
  const viewportHeight = signal(0);
  const contentHeight = signal(0);
  const offsetsVersion = signal(0);

  const scrollToEndNow = (animated: boolean) => {
    try {
      scroller?.scrollToEnd({ animated });
    } catch {
      /* Scroll ref may be unmounted */
    }
  };

  return {
    isNearBottom,
    showJumpPill,
    scrollY,
    viewportHeight,
    contentHeight,
    bindRef(ref) {
      scroller = ref;
    },
    onScroll(e) {
      const y = Math.max(0, e.offset.y);
      const vh = Math.max(0, e.size.height);
      const ch = Math.max(0, e.contentSize.height);
      if (Math.abs(scrollY() - y) >= 1) scrollY.set(y);
      if (Math.abs(viewportHeight() - vh) >= 1) viewportHeight.set(vh);
      if (Math.abs(contentHeight() - ch) >= 1) contentHeight.set(ch);

      const dist = Math.max(0, ch - (y + vh));
      const near = dist <= 60;
      if (isNearBottom() !== near) isNearBottom.set(near);
      const show = dist > 120 && ch > vh + 80;
      if (showJumpPill() !== show) showJumpPill.set(show);
    },
    onViewportLayout(height) {
      const h = Math.max(0, Math.round(height));
      if (Math.abs(viewportHeight() - h) >= 1) viewportHeight.set(h);
    },
    onContentLayout(height) {
      const h = Math.max(0, Math.round(height));
      if (Math.abs(contentHeight() - h) >= 1) contentHeight.set(h);
      if (!pendingInitialScroll || h <= 0) return;
      pendingInitialScroll = false;
      scrollToEndNow(false);
    },
    markSession(key) {
      if (key === lastSessionKey) return;
      lastSessionKey = key;
      lastStreamProgress = '';
      pendingInitialScroll = true;
      turnOffsets.clear();
      queueMicrotask(() => {
        offsetsVersion.update((v) => v + 1);
        if (scrollY() !== 0) scrollY.set(0);
        if (!isNearBottom()) isNearBottom.set(true);
        if (showJumpPill()) showJumpPill.set(false);
      });
    },
    onStreamProgress(streaming, progressKey) {
      if (!streaming) return;
      if (progressKey === lastStreamProgress) return;
      lastStreamProgress = progressKey;
      if (isNearBottom()) {
        queueMicrotask(() => scrollToEndNow(false));
      }
    },
    scrollToBottom(animated = true) {
      pendingInitialScroll = false;
      if (!isNearBottom()) isNearBottom.set(true);
      if (showJumpPill()) showJumpPill.set(false);
      queueMicrotask(() => scrollToEndNow(animated));
    },
    registerTurnOffset(turnId, y) {
      const rounded = Math.max(0, Math.round(y));
      const prev = turnOffsets.get(turnId);
      if (prev !== undefined && Math.abs(prev - rounded) < 1) return;
      turnOffsets.set(turnId, rounded);
      offsetsVersion.update((v) => v + 1);
    },
    clearTurnOffsets() {
      if (turnOffsets.size === 0) return;
      turnOffsets.clear();
      offsetsVersion.update((v) => v + 1);
    },
    activeTurnId(turnIds) {
      void offsetsVersion();
      const len = turnIds.length;
      if (len === 0) return null;
      if (isNearBottom()) return turnIds[len - 1];

      const probe = scrollY() + Math.max(40, viewportHeight() * 0.32);
      let active: string | null = null;
      let hasRegistered = false;
      for (let i = 0; i < len; i++) {
        const id = turnIds[i];
        const y = turnOffsets.get(id);
        if (y === undefined) continue;
        hasRegistered = true;
        if (y <= probe) {
          active = id;
        } else {
          break;
        }
      }
      if (active) return active;
      if (hasRegistered) return turnIds[0];

      // Proportional fallback if layout offsets have not reported yet
      const ch = contentHeight();
      const vh = viewportHeight();
      const maxScroll = Math.max(1, ch - vh);
      const ratio = Math.min(1, Math.max(0, scrollY() / maxScroll));
      return turnIds[Math.min(len - 1, Math.floor(ratio * len))];
    },
    scrollToTurn(turnId) {
      pendingInitialScroll = false;
      const y = turnOffsets.get(turnId);
      if (y === undefined) {
        scrollToEndNow(true);
        return;
      }
      const targetY = Math.max(0, y - 12);
      const vh = viewportHeight();
      const ch = contentHeight();
      const dist = Math.max(0, ch - (targetY + vh));
      const near = dist <= 60;
      if (isNearBottom() !== near) isNearBottom.set(near);
      const show = dist > 120 && ch > vh + 80;
      if (showJumpPill() !== show) showJumpPill.set(show);
      scrollY.set(targetY);
      try {
        scroller?.scrollTo({ y: targetY, animated: true });
      } catch {
        /* Scroll ref may be unmounted */
      }
    },
  };
}
