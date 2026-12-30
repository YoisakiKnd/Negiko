import { colors } from '../theme';
import { Scroll, Text, View, type ScrollRef } from 'nsh';
import { Input } from 'nsh/base';
import type { Pane, Studio } from '../studio';
import { Action, label, wrap, row } from './kit';
import { StreamMessage } from './StreamMessage';

export function AcpAgentPane(props: { studio: Studio; pane: Pane }) {
  const { studio: s, pane: p } = props;
  let scroller: ScrollRef | undefined;
  const submit = () => void s.prompt(p, p.input()).catch(s.fail);
  return (
    <View style={{ flex: 1, minHeight: 0, gap: 7 }}>
      <Scroll
        ref={(r) => {
          scroller = r;
        }}
        style={{ flex: 1 }}
      >
        <View
          style={{ gap: 14, padding: 6 }}
          onLayout={() => scroller?.scrollToEnd({ animated: false })}
        >
          <Each of={p.turns()}>
            {(turn) => (
              <View style={{ gap: 9 }}>
                <View
                  selectable
                  style={{ backgroundColor: colors().soft, borderRadius: 12, padding: 12 }}
                >
                  <Text style={{ color: colors().ink }}>{turn().prompt}</Text>
                </View>
                <StreamMessage draft={turn().data()} completed={turn().done()} />
                <View style={wrap}>
                  <Each of={Object.values(turn().locations()).flat()}>
                    {(location) => (
                      <Action
                        text={location().path + (location().line ? ':' + location().line : '')}
                        on={() => s.openApp(p, 'vscode', location())}
                      />
                    )}
                  </Each>
                </View>
                <Each of={turn().diffs()}>
                  {(diff) => (
                    <View
                      style={{
                        borderWidth: 1,
                        borderColor: colors().line,
                        borderRadius: 10,
                        overflow: 'hidden',
                      }}
                    >
                      <Text style={{ ...label, padding: 10 }}>{diff().path}</Text>
                      <View selectable>
                        <Each of={diff().unified_diff.split('\n')} key="index">
                          {(ln) => (
                            <Text
                              style={{
                                fontFamily: 'monospace',
                                fontSize: 13,
                                paddingHorizontal: 8,
                                lineHeight: 20,
                                backgroundColor: ln().startsWith('+')
                                  ? colors().soft
                                  : ln().startsWith('-')
                                    ? colors().danger + '20'
                                    : colors().canvas,
                                color: ln().startsWith('+')
                                  ? colors().jade
                                  : ln().startsWith('-')
                                    ? colors().danger
                                    : colors().secondary,
                              }}
                            >
                              {ln()}
                            </Text>
                          )}
                        </Each>
                      </View>
                    </View>
                  )}
                </Each>
              </View>
            )}
          </Each>
          <Each of={p.permissions().filter((q) => q.resolved)}>
            {(q) => (
              <Text style={{ ...label, color: colors().jade }}>{q().title + ' · ' + q().resolved}</Text>
            )}
          </Each>
        </View>
      </Scroll>
      <If when={p.pending.length > 0}>
        <Scroll style={{ maxHeight: '45%' }}>
          <Each of={p.pending} key={(q) => q.request_id}>
            {(q) => (
              <View
                style={{
                  padding: 12,
                  gap: 8,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: colors().amber,
                  backgroundColor: colors().card,
                }}
              >
                <Text style={{ fontWeight: 700, color: colors().amber }}>{q().title}</Text>
                <View selectable>
                  <Text style={{ color: colors().ink, fontSize: 13 }}>{q().detail}</Text>
                </View>
                <View style={wrap}>
                  <Each of={q().options}>
                    {(opt) => (
                      <Action
                        primary={opt().kind === 'allow_once'}
                        danger={opt().kind === 'deny'}
                        disabled={q().sending}
                        text={
                          { allow_once: 'Allow once', allow_session: 'Allow for session', deny: 'Deny' }[
                            opt().kind
                          ]
                        }
                        on={() => s.decide(p, q(), opt().id)}
                      />
                    )}
                  </Each>
                </View>
              </View>
            )}
          </Each>
        </Scroll>
      </If>
      <If when={!p.closed()}>
        <View style={row}>
          <Input
            testID="acp-input"
            value={p.input()}
            placeholder="Message agent…"
            onChange={(e) => p.input.set(e.value)}
            onSubmit={submit}
            style={{
              flex: 1,
              borderWidth: 1,
              borderColor: colors().line,
              borderRadius: 10,
              padding: 10,
              fontSize: 14,
              color: colors().ink,
            }}
          />
          <If when={p.running()} else={<Action text="Prompt" primary on={submit} />}>
            <Action text="Cancel" danger on={() => s.cancel(p)} />
          </If>
        </View>
      </If>
    </View>
  );
}
