import { cleanup, keymap, signal, Scroll, Text, View, type ScrollRef } from 'nsh';
import { Input } from 'nsh/base';
import type { Workspace } from '../workspace';
import { protocols, scopes, type Scope } from '../types';
import {
  Action,
  card,
  Field,
  Sheet,
  ink,
  jade,
  muted,
  label,
  line,
  row,
  wash,
  wrap,
} from '../components/kit';
import { StreamMessage } from '../components/StreamMessage';

function Models(props: { w: Workspace; close: () => void }) {
  const { w, close } = props;
  const filter = signal('');
  const group = (key: Scope) =>
    w.choices.filter(
      (c) =>
        c.provider.badge === key &&
        (c.provider.display_name + ' ' + c.model + ' ' + protocols[c.provider.protocol])
          .toLowerCase()
          .includes(filter().toLowerCase()),
    );
  return (
    <Sheet title="Choose model" close={close}>
      <Field title="Filter models" id="model-filter" value={filter} />
      <Each of={Object.keys(scopes) as Scope[]}>
        {(scope) => (
          <If when={group(scope()).length > 0}>
            <Text style={label}>{scopes[scope()]}</Text>
            <Each of={group(scope())}>
              {(c) => (
                <View style={wrap}>
                  <Action
                    text={c().model}
                    active={w.choice()?.model === c().model && w.choice()?.provider === c().provider}
                    on={() => {
                      w.choice.set(c());
                      close();
                    }}
                  />
                  <Text style={label}>
                    {c().provider.display_name + ' · ' + protocols[c().provider.protocol]}
                  </Text>
                </View>
              )}
            </Each>
          </If>
        )}
      </Each>
      <Action
        text="Manage providers"
        on={() => {
          close();
          w.openSettings();
        }}
      />
    </Sheet>
  );
}
function DispatchSheet(props: { w: Workspace; through: number; close: () => void }) {
  const { w, through, close } = props;
  const id = signal(w.nodes[0]?.node_id ?? ''),
    note = signal('');
  const node = () => w.nodes.find((n) => n.node_id === id());
  const agent = signal(node()?.agents[0] ?? ''),
    cwd = signal(node()?.allowed_roots[0] ?? '');
  const error = signal('');
  return (
    <Sheet title="Dispatch to workspace" close={close} notice={error()}>
      <Text style={label}>ONLINE MACHINES</Text>
      <If when={!w.nodes.length}>
        <Text style={label}>No machine online. Pair a node in Settings.</Text>
      </If>
      <View style={wrap}>
        <Each of={w.nodes}>
          {(n) => (
            <Action
              text={n().display_name}
              active={id() === n().node_id}
              on={() => {
                id.set(n().node_id);
                agent.set(n().agents[0] ?? '');
                cwd.set(n().allowed_roots[0] ?? '');
              }}
            />
          )}
        </Each>
      </View>
      <Text style={label}>WORKING DIRECTORY</Text>
      <If when={!node()?.allowed_roots.length}>
        <Text style={label}>Allow a workspace on the selected machine first.</Text>
      </If>
      <View style={wrap}>
        <Each of={node()?.allowed_roots}>
          {(r) => <Action text={r()} active={r() === cwd()} on={() => cwd.set(r())} />}
        </Each>
      </View>
      <Text style={label}>CLI AGENT</Text>
      <View style={wrap}>
        <Each of={node()?.agents}>
          {(a) => <Action text={a()} active={a() === agent()} on={() => agent.set(a())} />}
        </Each>
      </View>
      <Field id="dispatch-note" title="Instructions · optional" value={note} />
      <Action
        text="Send to Studio"
        primary
        on={() => {
          try {
            w.handoff(id(), agent(), cwd(), note(), through);
            close();
          } catch (e) {
            error.set(String(e));
          }
        }}
      />
    </Sheet>
  );
}
export function BotView(props: { w: Workspace }) {
  const { w } = props;
  const models = signal(false),
    dispatch = signal(-1),
    manage = signal(false),
    title = signal(''),
    history = signal(false),
    compact = signal(false);
  const empty = () => w.thread().messages.length === 0;
  const choice = () => w.choice();
  const select = () => {
    if (!w.settings() && !w.draft()) models.set(true);
  };
  cleanup(keymap.bind('mod+k', select));
  let scroll: ScrollRef | undefined;
  const follow = () => scroll?.scrollToEnd({ animated: false });
  const showSidebar = () => !compact() || history();
  return (
    <View
      style={{ flex: 1, flexDirection: 'row' }}
      onLayout={(e) => compact.set(e.bounds.size.width < 690)}
    >
      <If when={showSidebar()}>
        <View style={{ width: compact() ? '100%' : 220, backgroundColor: wash, gap: 14, padding: 14 }}>
          <Action
            text="+ New thread"
            primary
            on={() =>
              w.run(() => {
                w.newThread();
                history.set(false);
              })
            }
          />
          <Text style={label}>{w.mode().toUpperCase() + ' HISTORY'}</Text>
          <Scroll style={{ flex: 1 }} contentStyle={{ gap: 6 }}>
            <Each of={w.threads()} key={(t) => t.id}>
              {(t) => (
                <View
                  role="button"
                  focusable
                  onPress={() =>
                    w.run(async () => {
                      await w.open(t());
                      history.set(false);
                    })
                  }
                  style={{
                    borderRadius: 11,
                    padding: 11,
                    backgroundColor: t().id === w.thread().id ? '#FFFFFF' : 'transparent',
                  }}
                  hoverStyle={{ backgroundColor: '#FFFFFF' }}
                >
                  <Text style={{ numberOfLines: 2, color: ink, fontSize: 14 }}>{t().title}</Text>
                </View>
              )}
            </Each>
          </Scroll>
          <If when={compact()}>
            <Action text="Back to chat" on={() => history.set(false)} />
          </If>
        </View>
      </If>
      <If when={!compact() || !history()}>
        <View style={{ flex: 1, minWidth: 0, padding: 16, gap: 12 }}>
          <View style={row}>
            <If when={compact()}>
              <Action text="History" on={() => history.set(true)} />
            </If>
            <If when={!empty()}>
              <Text style={{ fontWeight: 600, color: ink, flex: 1, numberOfLines: 1 }}>
                {w.thread().title}
              </Text>
              <Action
                text="Edit thread"
                disabled={!!w.draft()}
                on={() => {
                  title.set(w.thread().title);
                  manage.set(true);
                }}
              />
            </If>
          </View>
          <If
            when={!empty()}
            else={
              <View
                style={{
                  flex: 1,
                  justifyContent: 'flex-end',
                  alignItems: 'center',
                  gap: 10,
                  paddingBottom: 16,
                }}
              >
                <Text style={{ fontSize: 12, fontWeight: 700, color: jade, letterSpacing: 2 }}>
                  NEGIKO / BOT
                </Text>
                <Text style={{ fontSize: 30, fontWeight: 700, color: ink }}>What shall we build?</Text>
              </View>
            }
          >
            <Scroll
              ref={(r) => {
                scroll = r;
              }}
              style={{ flex: 1 }}
              contentStyle={{ alignItems: 'center' }}
            >
              <View
                onLayout={follow}
                style={{ gap: 24, width: '100%', maxWidth: 760, paddingVertical: 16 }}
              >
                <Each of={w.thread().messages} key={(m) => m.id}>
                  {(m, i) => (
                    <StreamMessage
                      message={m()}
                      detail={w.details()[m().id]}
                      dispatch={m().role === 'assistant' ? () => dispatch.set(i()) : undefined}
                    />
                  )}
                </Each>
                <If when={w.draft()}>{(draft) => <StreamMessage draft={draft()} />}</If>
              </View>
            </Scroll>
          </If>
          <View
            style={{ ...card, alignSelf: 'center', width: '100%', maxWidth: 760, borderColor: line }}
          >
            <Input
              testID="composer"
              placeholder="Ask anything…"
              value={w.prompt()}
              multiline
              submitBehavior="submit"
              onSubmit={() => w.send()}
              onChange={(e) => w.prompt.set(e.value)}
              style={{ height: empty() ? 94 : 58, fontSize: 17, color: ink, placeholderColor: muted }}
            />
            <View style={wrap}>
              <Action
                id="models"
                text={
                  choice()
                    ? scopes[choice()!.provider.badge] + ' · ' + choice()!.model + ' ▾'
                    : 'Choose model'
                }
                on={select}
                disabled={!!w.draft()}
              />
              <Action
                text="Parse <think>"
                active={w.parseThink()}
                on={() => w.parseThink.update((v) => !v)}
              />
              <View style={{ flex: 1 }} />
              <If when={!empty() && !w.draft()}>
                <Action text="Dispatch" on={() => dispatch.set(w.thread().messages.length - 1)} />
              </If>
              <If when={w.draft()} else={<Action primary text="Send" on={() => w.send()} />}>
                <Action danger text="Stop" on={() => w.cancel()} />
              </If>
            </View>
          </View>
          <If when={empty()}>
            <View style={{ flex: 1, alignItems: 'center', gap: 12 }}>
              <Text style={label}>⌘ / Ctrl K · Switch models</Text>
              <If when={!choice()}>
                <Action
                  text={w.mode() === 'Cloud' && !w.account() ? 'Connect to Hub' : 'Add a provider'}
                  on={() => w.openSettings()}
                />
              </If>
            </View>
          </If>
        </View>
      </If>
      <If when={models()}>
        <Models w={w} close={() => models.set(false)} />
      </If>
      <If when={dispatch() >= 0}>
        <DispatchSheet w={w} through={dispatch()} close={() => dispatch.set(-1)} />
      </If>
      <If when={manage()}>
        <Sheet title="Edit thread" notice={w.notice()} close={() => manage.set(false)}>
          <Field title="Title" id="thread-title" value={title} />
          <View style={row}>
            <Action
              text="Rename"
              primary
              on={() =>
                w.run(async () => {
                  await w.rename(title());
                  manage.set(false);
                })
              }
            />
            <Action
              text="Delete thread"
              danger
              on={() =>
                w.run(async () => {
                  await w.remove();
                  manage.set(false);
                })
              }
            />
          </View>
        </Sheet>
      </If>
    </View>
  );
}
