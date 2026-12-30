import { leaf } from '../sessions';
import { colors } from '../theme';
import { Picker, signal, Image, Scroll, Text, View, type ScrollRef } from 'nsh';
import { Input, Popover } from 'nsh/base';
import type { Pane, Studio } from '../studio';
import { Action, card, label, wrap, row } from './kit';
import { imageBlock, source, Browser } from './Composer';
import { Icon } from './icons';
import type { Block } from '../types';
import { StreamMessage, Patch } from './StreamMessage';

export function AcpAgentPane(props: { studio: Studio; pane: Pane }) {
  const { studio: s, pane: p } = props;
  let scroller: ScrollRef | undefined;
  const mention = signal(false),
    editor = signal('VS Code');
  const submit = () => {
    const blocks: Block[] = p.input().trim() ? [{ type: 'text', text: p.input() }] : [];
    void s.prompt(p, [...blocks, ...p.attachments().map((f) => f.block)]).catch(s.fail);
  };
  const attach = (image: boolean) =>
    s.w.run(async () => {
      const add = (name: string, block: Block) =>
        p.attachments.update((list) => [...list, { name, block }]);
      if (image) {
        for (const f of await Picker.pickImages({ multiple: true, limit: 4, maxDimension: 1800 }))
          add(f.file.name, await imageBlock(f.file));
      } else
        for (const f of await Picker.pickFiles({ multiple: true, maxSize: 131072 })) {
          if (!f.file) throw Error(f.name + ' exceeds 128 KiB');
          const text = await f.file.text();
          if (text.includes('\0')) throw Error('Choose a text file');
          add(f.name, { type: 'text', text: '@file:' + f.name + '\n' + text });
        }
    });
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
                  <Each of={turn().attachments}>
                    {(f) => (
                      <If when={source(f().block)} else={<Text style={label}>{f().name}</Text>}>
                        {(src) => (
                          <Image src={src()} style={{ width: 110, height: 72, borderRadius: 6 }} />
                        )}
                      </If>
                    )}
                  </Each>
                  <Text style={{ color: colors().ink }}>{turn().prompt}</Text>
                </View>
                <StreamMessage draft={turn().data()} completed={turn().done()} />
                <View style={wrap}>
                  <If when={Object.keys(turn().locations()).length}>
                    <Action
                      text={'IDE: ' + editor()}
                      on={() =>
                        editor.set(
                          editor() === 'VS Code' ? 'Cursor' : editor() === 'Cursor' ? 'Zed' : 'VS Code',
                        )
                      }
                    />
                  </If>
                  <Each of={Object.values(turn().locations()).flat()}>
                    {(location) => (
                      <Action
                        text={
                          location().line
                            ? leaf(location().path) + ':' + location().line
                            : 'Open ' + leaf(location().path)
                        }
                        on={() => s.openApp(p, editor().toLowerCase().replace(' ', ''), location())}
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
                      <Patch patch={diff().unified_diff} path={diff().path} />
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
        <If when={p.attachments().length}>
          <View style={wrap}>
            <Each of={p.attachments()}>
              {(f, i) => (
                <Action
                  text={f().name}
                  icon="close"
                  on={() => p.attachments.update((list) => list.filter((_, k) => k !== i()))}
                />
              )}
            </Each>
          </View>
        </If>
        <View style={{ ...row, gap: 2 }}>
          <Action compact icon="image" text="Attach Image" on={() => void attach(true)} />
          <Action compact icon="paperclip" text="Attach File" on={() => void attach(false)} />
          <Popover
            open={mention()}
            onOpenChange={(e) => mention.set(e.open)}
            placement="top"
            popupStyle={{ ...card, width: 310, maxHeight: 420 }}
            trigger={
              <View
                role="button"
                testID="Mention file"
                accessibilityLabel="Mention file"
                style={{ padding: 8 }}
              >
                <Icon name="atSign" />
              </View>
            }
          >
            <If when={mention()}>
              <Browser studio={s} pane={p} mention close={() => mention.set(false)} />
            </If>
          </Popover>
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
