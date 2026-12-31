import { signal, Text, View, effect, Clipboard, Image } from 'nsh';
import { source } from './Composer';
import { colors } from '../theme';
import { t } from '../i18n';
import type { Tool } from '../workspace';
import { DiffView, TextView } from 'nsh/base';
import type { Message } from '../types';
import type { Detail, Draft } from '../workspace';
import { Action, row, wrap, label } from './kit';

export function Patch(p: { patch: string; path?: string }) {
  return (
    <DiffView
      testID="workspace-diff"
      patch={p.patch}
      lineNumbers
      layout="unified"
      language={p.path?.split('.').at(-1)}
      highlighting
      softWrap
      style={{ height: Math.min(320, 82 + p.patch.split('\n').length * 20), borderRadius: 8 }}
    />
  );
}

function ToolCard(p: { tool: Tool }) {
  const open = signal(false);
  return (
    <View
      style={{
        backgroundColor: colors().subtle,
        borderWidth: 1,
        borderColor: colors().line,
        borderRadius: 8,
        borderCurve: 'continuous',
        paddingHorizontal: 8,
        paddingVertical: 5,
        gap: 6,
      }}
    >
      <View style={{ ...row, gap: 6, minHeight: 20 }}>
        <Action
          size="xs"
          icon={open() ? 'chevronDown' : 'chevronRight'}
          text={p.tool.name + ' · ' + p.tool.status}
          on={() => open.set(!open())}
        />
        <Text style={{ fontSize: 11.5, color: colors().muted, numberOfLines: 1, flexShrink: 1 }}>
          {p.tool.path}
        </Text>
      </View>
      <If when={open() && p.tool.preview}>
        <View
          selectable
          style={{
            padding: 8,
            borderRadius: 6,
            backgroundColor: colors().canvas,
            borderWidth: 1,
            borderColor: colors().line,
          }}
        >
          <Text style={{ fontFamily: 'monospace', fontSize: 11.5, color: colors().secondary }}>
            {p.tool.preview}
          </Text>
        </View>
      </If>
      <If when={p.tool.diff}>{(diff) => <Patch patch={diff()} path={p.tool.path} />}</If>
    </View>
  );
}

// TextView maintains incremental Markdown blocks and supplies a native copy
// action for each fence. Thinking and opaque signatures never enter Markdown.
export function StreamMessage(p: {
  message?: Message;
  draft?: Draft;
  completed?: boolean;
  detail?: Detail;
  branch?: { current: number; total: number; prev: () => void; next: () => void };
  dispatch?: () => void;
  edit?: () => void;
  regenerate?: () => void;
}) {
  const user = () => p.message?.role === 'user';
  const blocks = () => p.message?.blocks ?? [];
  const answer = () =>
    p.draft?.text ??
    blocks()
      .map((b) =>
        b.type === 'text'
          ? b.text.startsWith('@file:')
            ? ''
            : b.text
          : b.type === 'tool_result'
            ? b.content
            : '',
      )
      .join('');
  const reason = () =>
    p.draft?.reason ??
    blocks()
      .map((b) => (b.type === 'thinking' ? b.text : ''))
      .join('');
  const detail = () => p.draft ?? p.detail;
  const tools = () => {
    const live = Object.values(detail()?.tools ?? {});
    return live.length
      ? live
      : blocks().flatMap((b) =>
          b.type === 'tool_use' ? [{ name: b.name, status: 'called', preview: b.input_json }] : [],
        );
  };
  const expanded = signal<boolean | null>(null),
    clock = signal(Date.now());
  const thinking = () => !!p.draft && !p.completed && !answer();
  effect(() => {
    if (!thinking() || !reason()) return;
    const tick = setInterval(() => clock.set(Date.now()), 250);
    return () => clearInterval(tick);
  });
  const elapsed = () =>
    detail()?.elapsed ?? (p.draft?.since ? Math.max(0, clock() - p.draft.since) : null);
  const open = () => expanded() ?? thinking();

  return (
    <View
      style={{
        gap: 8,
        alignSelf: user() ? 'flex-end' : 'stretch',
        maxWidth: user() ? '84%' : '100%',
        backgroundColor: user() ? colors().userBubble : 'transparent',
        borderWidth: user() ? 1 : 0,
        borderColor: user() ? colors().line : 'transparent',
        paddingHorizontal: user() ? 14 : 2,
        paddingVertical: user() ? 10 : 2,
        borderRadius: 14,
        borderBottomRightRadius: user() ? 4 : 14,
        borderCurve: 'continuous',
      }}
    >
      <If
        when={user()}
        else={
          <View style={{ gap: 10 }}>
            <View style={{ ...row, gap: 6 }}>
              <View
                style={{
                  width: 5,
                  height: 5,
                  borderRadius: 3,
                  backgroundColor: colors().jade,
                }}
              />
              <Text
                style={{
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: colors().secondary,
                  fontSmoothing: 'antialiased',
                }}
              >
                {p.draft?.model || p.message?.model_tag || t('msg.assistant')}
              </Text>
            </View>
            <If when={reason()}>
              <View
                style={{
                  gap: 6,
                  borderLeftWidth: 2,
                  borderColor: colors().lineStrong,
                  paddingLeft: 10,
                }}
              >
                <View style={{ ...row, gap: 6 }}>
                  <Action
                    size="xs"
                    id="reasoning"
                    text={(open() ? '▾ ' : '▸ ') + (thinking() ? t('msg.thinking') : t('msg.reasoning'))}
                    on={() => expanded.set(!open())}
                  />
                  <Text style={{ fontSize: 11, color: colors().muted, fontVariant: ['tabular-nums'] }}>
                    {elapsed() === null ? '' : t('msg.seconds', { sec: (elapsed()! / 1000).toFixed(1) })}
                  </Text>
                </View>
                <If when={open()}>
                  <View selectable>
                    <Text
                      style={{
                        fontSize: 13.5,
                        color: colors().secondary,
                        lineHeight: 20,
                        fontSmoothing: 'antialiased',
                      }}
                    >
                      {reason()}
                    </Text>
                  </View>
                </If>
              </View>
            </If>
            <Each of={tools()} key="index">
              {(tool) => <ToolCard tool={tool()} />}
            </Each>
            <If
              when={answer()}
              else={
                <If when={p.draft && !p.completed && !reason()}>
                  <Text style={{ fontSize: 13, color: colors().muted }}>{t('msg.waiting')}</Text>
                </If>
              }
            >
              <TextView
                selectable
                markdown={answer()}
                codeBlockActions={[{ id: 'copy', label: t('msg.copyCode') }]}
              />
            </If>
          </View>
        }
      >
        <Each of={blocks()}>
          {(b) => (
            <If
              when={source(b())}
              else={
                <If when={b().type === 'text' && (b() as { text: string }).text.startsWith('@file:')}>
                  <Text style={{ ...label, fontSize: 11.5, color: colors().jade }}>
                    {'@' + (b() as { text: string }).text.slice(6).split('\n')[0]}
                  </Text>
                </If>
              }
            >
              {(src) => <Image src={src()} style={{ width: 192, height: 140, borderRadius: 9 }} />}
            </If>
          )}
        </Each>
        <View selectable>
          <Text
            style={{
              color: colors().ink,
              fontSize: 14.5,
              lineHeight: 22,
              fontSmoothing: 'antialiased',
            }}
          >
            {answer()}
          </Text>
        </View>
      </If>
      <If when={p.message}>
        <View style={{ ...wrap, gap: 3, alignItems: 'center' }}>
          <If when={p.branch && p.branch.total > 1}>
            <View
              testID="branch-switcher"
              style={{
                ...row,
                gap: 2,
                paddingHorizontal: 5,
                paddingVertical: 1,
                borderRadius: 6,
                backgroundColor: colors().subtle,
                borderWidth: 1,
                borderColor: colors().line,
              }}
            >
              <Action size="xs" text="◀" id="branch-prev" on={() => p.branch?.prev()} />
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  fontVariant: ['tabular-nums'],
                  color: colors().ink,
                }}
              >
                {p.branch!.current + ' / ' + p.branch!.total}
              </Text>
              <Action size="xs" text="▶" id="branch-next" on={() => p.branch?.next()} />
            </View>
          </If>
          <Action
            size="xs"
            id="Copy"
            text={t('common.copy')}
            icon="copy"
            compact
            on={() => void Clipboard.writeText(answer())}
          />
          <If when={p.edit}>
            <Action
              size="xs"
              icon="edit"
              id="Edit & Resend"
              text={t('msg.editResend')}
              on={() => p.edit?.()}
            />
          </If>
          <If when={p.regenerate}>
            <Action
              size="xs"
              icon="refresh"
              id="Regenerate"
              text={t('msg.regenerate')}
              on={() => p.regenerate?.()}
            />
          </If>
          <If when={p.dispatch}>
            <Action
              size="xs"
              id={'dispatch-' + p.message?.id}
              text={t('msg.sendToStudio')}
              icon="studio"
              on={() => p.dispatch?.()}
            />
          </If>
          <If when={detail()?.duration !== undefined}>
            <Text
              style={{
                fontSize: 11,
                color: colors().muted,
                fontVariant: ['tabular-nums'],
                marginLeft: 4,
              }}
            >
              {detail()?.usage
                ? t('msg.usageStats', {
                    in: detail()!.usage!.input_tokens,
                    out: detail()!.usage!.output_tokens,
                    think: detail()!.usage!.reasoning_tokens,
                    sec: ((detail()?.duration ?? 0) / 1000).toFixed(1),
                  })
                : t('msg.durationOnly', { sec: ((detail()?.duration ?? 0) / 1000).toFixed(1) })}
            </Text>
          </If>
        </View>
      </If>
    </View>
  );
}
