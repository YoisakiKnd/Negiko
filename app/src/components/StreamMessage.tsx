import { signal, Text, View, effect } from 'nsh';
import { TextView } from 'nsh/base';
import type { Message } from '../types';
import type { Detail, Draft } from '../workspace';
import { Action, ink, jade, muted, line, row, wash, label } from './kit';

// TextView maintains incremental Markdown blocks and supplies a native copy
// action for each fence. Thinking and opaque signatures never enter Markdown.
export function StreamMessage(p: {
  message?: Message;
  draft?: Draft;
  completed?: boolean;
  detail?: Detail;
  dispatch?: () => void;
}) {
  const user = () => p.message?.role === 'user';
  const blocks = () => p.message?.blocks ?? [];
  const answer = () =>
    p.draft?.text ??
    blocks()
      .map((b) => (b.type === 'text' ? b.text : b.type === 'tool_result' ? b.content : ''))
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
        backgroundColor: user() ? wash : 'transparent',
        padding: user() ? 15 : 2,
        borderRadius: 17,
      }}
    >
      <If
        when={user()}
        else={
          <View style={{ gap: 10 }}>
            <Text style={{ ...label, color: jade }}>
              {p.draft?.model || p.message?.model_tag || 'Assistant'}
            </Text>
            <If when={reason()}>
              <View style={{ gap: 7, borderLeftWidth: 2, borderColor: line, paddingLeft: 10 }}>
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
                    <Text style={{ fontSize: 14, color: muted, lineHeight: 21 }}>{reason()}</Text>
                  </View>
                </If>
              </View>
            </If>
            <Each of={tools()} key="index">
              {(tool) => (
                <View style={{ backgroundColor: wash, borderRadius: 10, padding: 10, gap: 5 }}>
                  <Text style={label}>{tool().name + ' · ' + tool().status}</Text>
                  <If when={tool().preview}>
                    <View selectable>
                      <Text style={{ color: ink }}>{tool().preview}</Text>
                    </View>
                  </If>
                </View>
              )}
            </Each>
            <If
              when={answer()}
              else={
                <If when={p.draft && !p.completed && !reason()}>
                  <Text style={{ color: muted }}>Waiting for a reply…</Text>
                </If>
              }
            >
              <TextView
                selectable
                markdown={answer()}
                codeBlockActions={[{ id: 'copy', label: 'Copy code' }]}
              />
            </If>
            <If when={p.dispatch}>
              <View style={row}>
                <Action text="Dispatch to CLI" on={() => p.dispatch?.()} />
              </View>
            </If>
          </View>
        }
      >
        <View selectable>
          <Text style={{ color: ink, fontSize: 16, lineHeight: 23 }}>{answer()}</Text>
        </View>
      </If>
    </View>
  );
}
