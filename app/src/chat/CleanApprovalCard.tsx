import { Scroll, Text, View } from 'nsh';
import { colors } from '../theme';
import { t } from '../i18n';
import { Action, row, wrap } from '../components/kit';
import { StatusDot } from '../design/Primitives';
import { monoFont } from '../design/tokens';

export type ApprovalOption = {
  id: string;
  testID?: string;
  label: string;
  primary?: boolean;
  danger?: boolean;
  subtle?: boolean;
  disabled?: boolean;
  onSelect: () => void;
};

export type ParsedApproval = {
  heading: string;
  command: string;
  targetPath: string;
  note: string;
  summary: string;
};

function firstString(obj: Record<string, unknown> | null | undefined, keys: string[]): string {
  if (!obj) return '';
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

function looksLikeShellCommand(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.includes('\n')) return true;
  return /^(echo|ls|cd|cat|grep|rg|find|git|cargo|npm|pnpm|yarn|bun|python|python3|sh|bash|zsh|sysctl|sw_vers|df|du|ps|top|curl|wget|ssh|scp|rm|mv|cp|mkdir|chmod|chown|sed|awk|head|tail|wc|env|export|sudo)\b/.test(
    trimmed,
  );
}

/**
 * Parses raw ACP / tool permission payloads into clean human-readable display fields.
 * Never leaks raw protocol JSON blobs or 20-line shell scripts into the card heading.
 */
export function parseApprovalDisplay(rawTitle: string, rawDetail?: string | null): ParsedApproval {
  const title = (rawTitle || '').trim();
  const detail = (rawDetail || '').trim();

  let summary = '';
  let command = '';
  let targetPath = '';
  let note = '';
  let parsedKind = '';
  let parsedJson = false;

  if (detail.startsWith('{')) {
    try {
      const obj = JSON.parse(detail) as Record<string, unknown>;
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        parsedJson = true;
        parsedKind = typeof obj.kind === 'string' ? obj.kind.trim().toLowerCase() : '';
        const rawInput =
          obj.rawInput && typeof obj.rawInput === 'object' && !Array.isArray(obj.rawInput)
            ? (obj.rawInput as Record<string, unknown>)
            : null;
        summary =
          firstString(rawInput, ['toolSummary', 'description']) ||
          firstString(obj, ['description']);
        command = firstString(rawInput, ['CommandLine', 'command', 'cmd', 'script']);
        targetPath = firstString(rawInput, ['Path', 'path', 'file_path', 'TargetFile']);
        if (!command && parsedKind === 'execute' && looksLikeShellCommand(title)) {
          command = title;
        }
      }
    } catch {
      parsedJson = false;
    }
  }

  if (!parsedJson) {
    if (title.includes('\n')) {
      command = title;
      if (detail && detail !== title) note = detail;
    } else if (detail && detail !== title) {
      note = detail;
    }
  }

  let heading = title;
  if (command && (title.includes('\n') || title === command || title.length > 72)) {
    heading = summary
      ? t('approval.runCommandSummary', { summary })
      : t('approval.runCommand');
  } else if (summary && title.length > 72) {
    heading = summary;
  } else if (!heading) {
    heading = summary || t('approval.waiting');
  }

  return { heading, command, targetPath, note, summary };
}

/**
 * Produces a clean single-line summary for audit receipts, sidebar badges, and toasts.
 * Preserves short single-line titles (<= 48 chars) verbatim.
 */
export function summarizeApprovalOneLine(rawTitle: string, rawDetail?: string | null): string {
  const parsed = parseApprovalDisplay(rawTitle, rawDetail);
  if (parsed.summary) return parsed.summary;
  const raw = (rawTitle || '').trim();
  if (!raw.includes('\n') && raw.length <= 48) return raw;
  const firstLine = (raw.split(/\r?\n/).find((l) => l.trim()) || raw)
    .replace(/\s+/g, ' ')
    .trim();
  if (raw.includes('\n') || firstLine.length > 48) {
    return firstLine.slice(0, 44).trimEnd() + '…';
  }
  return firstLine;
}

/**
 * Flat, clean inline permission approval card.
 * Parses structured JSON payloads and multiline shell scripts into a compact heading + scrollable code box.
 */
export function CleanApprovalCard(p: {
  title: string;
  detail: string;
  options: ApprovalOption[];
  maxWidth?: number;
}) {
  const parsed = () => parseApprovalDisplay(p.title, p.detail);

  return (
    <View
      testID="clean-approval-card"
      style={{
        alignSelf: 'center',
        width: '100%',
        maxWidth: p.maxWidth ?? 780,
        backgroundColor: colors().card,
        borderWidth: 1,
        borderColor: colors().lineStrong,
        borderRadius: 11,
        borderCurve: 'continuous',
        paddingHorizontal: 13,
        paddingVertical: 10,
        gap: 8,
      }}
    >
      <View style={{ ...row, gap: 7 }}>
        <StatusDot tone="pending" size={5} />
        <Text
          style={{
            flex: 1,
            color: colors().ink,
            fontWeight: 600,
            fontSize: 13,
            numberOfLines: 1,
            fontSmoothing: 'antialiased',
          }}
        >
          {parsed().heading}
        </Text>
      </View>

      <If when={parsed().command}>
        <View
          style={{
            backgroundColor: colors().codeBg,
            borderWidth: 1,
            borderColor: colors().line,
            borderRadius: 8,
            borderCurve: 'continuous',
            overflow: 'hidden',
          }}
        >
          <Scroll
            style={{ maxHeight: 110 }}
            contentStyle={{ paddingHorizontal: 10, paddingVertical: 8 }}
          >
            <View selectable>
              <Text
                style={{
                  fontFamily: monoFont(),
                  fontSize: 11.5,
                  lineHeight: 17,
                  color: colors().secondary,
                }}
              >
                {parsed().command}
              </Text>
            </View>
          </Scroll>
        </View>
      </If>

      <If when={!parsed().command && (parsed().targetPath || parsed().note)}>
        <Scroll style={{ maxHeight: 72 }}>
          <View selectable>
            <Text
              style={{
                color: colors().muted,
                fontSize: 12,
                lineHeight: 18,
                fontSmoothing: 'antialiased',
              }}
            >
              {parsed().targetPath || parsed().note}
            </Text>
          </View>
        </Scroll>
      </If>

      <View style={{ ...wrap, gap: 6, justifyContent: 'flex-end' }}>
        <Each of={p.options} key={(o) => o.id}>
          {(opt) => (
            <Action
              size="xs"
              id={opt().testID}
              primary={opt().primary}
              danger={opt().danger}
              variant={opt().primary ? 'solid' : opt().subtle ? 'subtle' : 'ghost'}
              disabled={opt().disabled}
              text={opt().label}
              on={() => opt().onSelect()}
            />
          )}
        </Each>
      </View>
    </View>
  );
}
