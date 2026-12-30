import { signal, Text, View, effect, Clipboard, Image } from 'nsh';
import { source } from './Composer';
import { colors } from '../theme';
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
    <View style={{ backgroundColor: colors().card, borderRadius: 9, padding: 6, gap: 5 }}>
      <View style={row}>
        <Action
          icon={open() ? 'chevronDown' : 'chevronRight'}
          text={p.tool.name + ' · ' + p.tool.status}
          on={() => open.set(!open())}
        />
        <Text style={label}>{p.tool.path}</Text>
      </View>
      <If when={open() && p.tool.preview}>
        <View selectable>
          <Text style={{ fontFamily: 'monospace', fontSize: 12, color: colors().secondary }}>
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
        gap: 10,
        alignSelf: user() ? 'flex-end' : 'stretch',
        maxWidth: user() ? '88%' : '100%',
        backgroundColor: user() ? colors().hover : 'transparent',
        padding: user() ? 15 : 2,
        borderRadius: 17,
      }}
    >
      <If
        when={user()}
        else={
          <View style={{ gap: 10 }}>
            <Text style={{ ...label, color: colors().jade }}>
              {p.draft?.model || p.message?.model_tag || 'Assistant'}
            </Text>
            <If when={reason()}>
              <View style={{ gap: 7, borderLeftWidth: 2, borderColor: colors().line, paddingLeft: 10 }}>
                <View style={row}>
                  <Action
                    id="reasoning"
                    text={(open() ? '▾ ' : '▸ ') + (thinking() ? 'Thinking' : 'Reasoning')}
                    on={() => expanded.set(!open())}
                  />
                  <Text style={label}>
                    {elapsed() === null ? '' : (elapsed()! / 1000).toFixed(1) + ' s'}
                  </Text>
                </View>
                <If when={open()}>
                  <View selectable>
                    <Text style={{ fontSize: 14, color: colors().secondary, lineHeight: 21 }}>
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
                  <Text style={{ color: colors().secondary }}>Waiting for a reply…</Text>
                </If>
              }
            >
              <TextView
                selectable
                markdown={answer()}
                codeBlockActions={[{ id: 'copy', label: 'Copy code' }]}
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
                  <Text style={{ ...label, color: colors().jade }}>
                    {'@' + (b() as { text: string }).text.slice(6).split('\n')[0]}
                  </Text>
                </If>
              }
            >
              {(src) => <Image src={src()} style={{ width: 192, height: 140, borderRadius: 10 }} />}
            </If>
          )}
        </Each>
        <View selectable>
          <Text style={{ color: colors().ink, fontSize: 16, lineHeight: 23 }}>{answer()}</Text>
        </View>
      </If>
      <If when={p.message}>
        <View style={{ ...wrap, gap: 3 }}>
          <If when={p.branch && p.branch.total > 1}>
            <View
              testID="branch-switcher"
              style={{
                ...row,
                gap: 2,
                paddingHorizontal: 6,
                paddingVertical: 2,
                borderRadius: 7,
                backgroundColor: colors().card,
                borderWidth: 1,
                borderColor: colors().line,
              }}
            >
              <Action text="◀" id="branch-prev" on={() => p.branch?.prev()} />
              <Text style={{ fontSize: 11, fontWeight: 600, color: colors().ink }}>
                {p.branch!.current + ' / ' + p.branch!.total}
              </Text>
              <Action text="▶" id="branch-next" on={() => p.branch?.next()} />
            </View>
          </If>
          <Action text="Copy" icon="copy" compact on={() => void Clipboard.writeText(answer())} />
          <If when={p.edit}>
            <Action icon="edit" text="Edit & Resend" on={() => p.edit?.()} />
          </If>
          <If when={p.regenerate}>
            <Action icon="refresh" text="Regenerate" on={() => p.regenerate?.()} />
          </If>
          <If when={p.dispatch}>
            <Action
              id={'dispatch-' + p.message?.id}
              text="Send to Studio"
              icon="studio"
              on={() => p.dispatch?.()}
            />
          </If>
        </View>
        <If when={detail()?.duration !== undefined}>
          <Text style={label}>
            {(detail()?.usage
              ? detail()!.usage!.input_tokens +
                ' input / ' +
                detail()!.usage!.output_tokens +
                ' output / ' +
                detail()!.usage!.reasoning_tokens +
                ' reasoning tokens · '
              : '') +
              ((detail()?.duration ?? 0) / 1000).toFixed(1) +
              ' s'}
          </Text>
        </If>
      </If>
    </View>
  );
}
