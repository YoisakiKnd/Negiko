import { signal, Text, View } from 'nsh';
import { colors } from '../theme';
import { t } from '../i18n';
import type { Message } from '../types';
import type { Turn } from '../studio';
import type { Draft } from '../workspace';
import { SPRING_TACTILE } from '../design/motion';

export type ChatTurnNavItem = {
  id: string;
  prompt: string;
  reply: string;
  streaming?: boolean;
};

const MAX_RENDERED_TICKS = 48;

/** Strip markdown code fences, heading hashes, blockquotes and extra whitespace for clean card previews. */
export function cleanPreviewText(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/```/g, ' ')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function blocksText(m: Message): string {
  const parts: string[] = [];
  for (const b of m.blocks) {
    if (b.type === 'text' && b.text) parts.push(b.text);
  }
  return parts.join('\n').trim();
}

function blocksFallbackLabel(m: Message): string {
  const hasImage = m.blocks.some((b) => b.type === 'image');
  return hasImage ? t('chatRail.attachmentOnly') : '';
}

/**
 * Pair each `user` message in a Resident Bot thread with its corresponding `assistant` reply
 * (or live streaming `draft`) for the minimap ruler rail.
 */
export function extractBotTurnNavItems(
  messages: readonly Message[],
  draft?: Draft | null,
): ChatTurnNavItem[] {
  const items: ChatTurnNavItem[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role !== 'user') continue;
    const promptRaw = blocksText(m) || blocksFallbackLabel(m);
    const replyParts: string[] = [];
    let j = i + 1;
    while (j < messages.length && messages[j].role !== 'user') {
      if (messages[j].role === 'assistant') {
        const txt = blocksText(messages[j]);
        if (txt) replyParts.push(txt);
      }
      j++;
    }
    const isLastUser = j >= messages.length;
    const streaming = isLastUser && Boolean(draft);
    if (streaming && draft?.text) {
      replyParts.push(draft.text);
    }
    items.push({
      id: m.id,
      prompt: cleanPreviewText(promptRaw) || t('chatRail.attachmentOnly'),
      reply: cleanPreviewText(replyParts.join('\n')),
      streaming,
    });
  }
  return items;
}

/**
 * Map Studio ACP turns into minimap ruler items.
 * Turn IDs use the stable index-based key `'acp-turn-' + idx` matching `AcpAgentPane`.
 */
export function extractAcpTurnNavItems(turns: readonly Turn[]): ChatTurnNavItem[] {
  const items: ChatTurnNavItem[] = [];
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i];
    const d = turn.data();
    const hasPrompt = turn.prompt.trim().length > 0 || turn.attachments.length > 0;
    const hasBody =
      !turn.done() ||
      !!d.text ||
      !!d.reason ||
      Object.keys(d.tools).length > 0 ||
      turn.diffs().length > 0 ||
      !!turn.errorText() ||
      turn.stopState() === 'cancelled';
    if (!hasPrompt && !hasBody) continue;
    const promptRaw =
      turn.prompt.trim() ||
      turn.attachments.map((a) => a.name).join(', ') ||
      turn.agent ||
      t('chatRail.attachmentOnly');
    const replyRaw = d.text || turn.errorText() || '';
    items.push({
      id: 'acp-turn-' + i,
      prompt: cleanPreviewText(promptRaw),
      reply: cleanPreviewText(replyRaw),
      streaming: !turn.done(),
    });
  }
  return items;
}

type SampledTick = {
  item: ChatTurnNavItem;
  origIndex: number;
};

function sampleItems(items: readonly ChatTurnNavItem[], activeId: string | null): SampledTick[] {
  const len = items.length;
  if (len <= MAX_RENDERED_TICKS) {
    return items.map((item, origIndex) => ({ item, origIndex }));
  }
  const indices = new Set<number>([0, len - 1]);
  if (activeId) {
    const activeIdx = items.findIndex((x) => x.id === activeId);
    if (activeIdx >= 0) indices.add(activeIdx);
  }
  const step = (len - 1) / (MAX_RENDERED_TICKS - 1);
  for (let k = 0; k < MAX_RENDERED_TICKS && indices.size < MAX_RENDERED_TICKS; k++) {
    indices.add(Math.min(len - 1, Math.round(k * step)));
  }
  return [...indices]
    .sort((a, b) => a - b)
    .map((origIndex) => ({ item: items[origIndex], origIndex }));
}

/**
 * Right-edge precision ruler minimap for multi-turn conversations:
 * - Long/short ruler ticks with spring-animated highlight on active & hovered turn
 * - Dual-paragraph Q&A floating preview card on hover (clamped inside viewport)
 * - 1-click smooth jump to any turn
 */
export function ChatTurnRail(props: {
  items: () => ChatTurnNavItem[];
  activeId: () => string | null;
  onSelect: (id: string) => void;
  compact?: boolean;
}) {
  const hoveredIdx = signal<number | null>(null);
  const railHeight = signal(240);
  const stackHeight = signal(0);

  const visibleTicks = () => sampleItems(props.items(), props.activeId());
  const tickRowHeight = () => {
    const count = visibleTicks().length;
    if (count > 36) return 8;
    if (count > 22) return 10;
    return props.compact ? 11 : 13;
  };

  const hoveredEntry = (): SampledTick | null => {
    const idx = hoveredIdx();
    if (idx === null) return null;
    return visibleTicks()[idx] ?? null;
  };

  const previewTop = () => {
    const idx = hoveredIdx();
    if (idx === null) return 12;
    const h = railHeight();
    const sh = stackHeight() || visibleTicks().length * tickRowHeight();
    const stackTop = Math.max(0, (h - sh) / 2);
    const rowH = tickRowHeight();
    const tickCenterY = stackTop + idx * rowH + rowH / 2;
    const estimatedCardH = 98;
    const desired = tickCenterY - estimatedCardH / 2;
    return Math.round(Math.max(8, Math.min(Math.max(8, h - estimatedCardH - 8), desired)));
  };

  return (
    <If when={props.items().length >= 2}>
      <View
        testID="chat-turn-rail"
        onLayout={(e) => railHeight.set(Math.max(120, Math.round(e.bounds.size.height)))}
        style={{
          position: 'absolute',
          right: 3,
          top: 14,
          bottom: 14,
          justifyContent: 'center',
          alignItems: 'flex-end',
          zIndex: 12,
          pointerEvents: 'box-none',
        }}
      >
        {/* Ruler tick stack */}
        <View
          onLayout={(e) => stackHeight.set(Math.round(e.bounds.size.height))}
          onMouseLeave={() => hoveredIdx.set(null)}
          style={{
            alignItems: 'flex-end',
            justifyContent: 'center',
          }}
        >
          <Each of={visibleTicks()} key={(entry) => entry.item.id}>
            {(entry, idx) => {
              const isActive = () => props.activeId() === entry().item.id;
              const isHovered = () => hoveredIdx() === idx();
              const isMajor = () => entry().origIndex % 5 === 0;
              const highlighted = () => isActive() || isHovered();
              const barWidth = () => (highlighted() ? 14 : isMajor() ? 11.5 : 7.5);
              const barHeight = () => (highlighted() ? 2.5 : 1.5);
              const barRadius = () => (highlighted() ? 1.5 : 1);
              const barOpacity = () => (highlighted() ? 1 : isMajor() ? 0.55 : 0.34);

              return (
                <View
                  role="button"
                  testID={'chat-turn-tick-' + idx()}
                  accessibilityLabel={t('chatRail.jumpToTurn', { n: entry().origIndex + 1 })}
                  onMouseEnter={() => hoveredIdx.set(idx())}
                  onMouseLeave={() => {
                    if (hoveredIdx() === idx()) hoveredIdx.set(null);
                  }}
                  onPress={() => props.onSelect(entry().item.id)}
                  style={{
                    width: props.compact ? 18 : 22,
                    height: tickRowHeight(),
                    alignItems: 'flex-end',
                    justifyContent: 'center',
                    paddingRight: 4,
                    cursor: 'pointer',
                  }}
                >
                  <View
                    style={{
                      width: barWidth(),
                      height: barHeight(),
                      borderRadius: barRadius(),
                      backgroundColor: highlighted() ? colors().ink : colors().muted,
                      opacity: barOpacity(),
                      transitionProperty: 'all',
                      transitionTimingFunction: SPRING_TACTILE,
                    }}
                  />
                </View>
              );
            }}
          </Each>
        </View>

        {/* Dual-paragraph Q&A Hover Preview Floating Card */}
        <If when={hoveredEntry()}>
          {(entry) => {
            const item = () => entry().item;
            const replyPreview = () =>
              item().reply ||
              (item().streaming ? t('chatRail.thinking') : t('chatRail.noReply'));
            return (
              <View
                testID="chat-turn-preview"
                style={{
                  position: 'absolute',
                  right: props.compact ? 20 : 24,
                  top: previewTop(),
                  width: props.compact ? 228 : 268,
                  paddingHorizontal: 13,
                  paddingVertical: 10,
                  borderRadius: 11,
                  borderCurve: 'continuous',
                  backgroundColor: colors().card,
                  borderWidth: 1,
                  borderColor: colors().lineStrong,
                  boxShadow: colors().shadowLg,
                  pointerEvents: 'none',
                }}
              >
                <Text
                  style={{
                    fontSize: 12.5,
                    fontWeight: 600,
                    lineHeight: 17.5,
                    color: colors().ink,
                    numberOfLines: 2,
                    fontSmoothing: 'antialiased',
                  }}
                >
                  {item().prompt}
                </Text>
                <Text
                  style={{
                    fontSize: 11.5,
                    lineHeight: 16.5,
                    color: colors().secondary,
                    numberOfLines: 3,
                    marginTop: 4,
                    fontSmoothing: 'antialiased',
                  }}
                >
                  {replyPreview()}
                </Text>
              </View>
            );
          }}
        </If>
      </View>
    </If>
  );
}
