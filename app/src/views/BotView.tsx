import { cleanup, effect, keymap, signal, Scroll, Text, View, type ScrollRef } from 'nsh';
import { Input, Command, Popover, ResizablePanel, ResizablePanelGroup } from 'nsh/base';
import type { Workspace } from '../workspace';
import { colors } from '../theme';
import type { Resident } from '../resident';
import { Action, Field, Sheet, card, label, row, wrap } from '../components/kit';
import { Icon } from '../components/icons';
import { StreamMessage } from '../components/StreamMessage';
import { WorkspacePicker } from '../components/WorkspacePicker';
import { leaf } from '../sessions';
import { BotEditor } from '../components/BotEditor';
import { Composer, Browser } from '../components/Composer';
function DispatchSheet(props: { w: Workspace; through: number; close: () => void }) {
  const { w, through, close } = props;
  const id = signal(w.selected()?.spec().node_id ?? w.nodes[0]?.node_id ?? ''),
    note = signal('');
  const node = () => w.nodes.find((n) => n.node_id === id());
  const agent = signal(node()?.agents[0] ?? ''),
    cwd = signal(w.selected()?.spec().workspace_dir ?? node()?.allowed_roots[0] ?? '');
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
      <WorkspacePicker s={w.studio} node={id} cwd={cwd} />
      <Text style={label}>CLI AGENT</Text>
      <View style={wrap}>
        <Each of={node()?.agents}>
          {(a) => <Action text={a()} active={a() === agent()} on={() => agent.set(a())} />}
        </Each>
      </View>
      <Field id="dispatch-note" title="Instructions · optional" value={note} />
      <Action
        text="Send to Studio"
        id="dispatch-confirm"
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

function clock(ms: number) {
  const t = new Date(ms);
  return [t.getHours(), t.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':');
}
function Avatar(p: { bot: Resident }) {
  const pulse = signal(false);
  effect(() => {
    if (!p.bot.running()) return;
    const timer = setInterval(() => pulse.set(!pulse()), 600);
    return () => clearInterval(timer);
  });
  return (
    <View
      style={{
        width: 38,
        height: 38,
        borderRadius: 14,
        backgroundColor: p.bot.spec().color,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text style={{ fontSize: 16, fontWeight: 700, color: '#fff' }}>
        {p.bot.spec().badge || p.bot.spec().name.slice(0, 1).toUpperCase()}
      </Text>
      <View
        style={{
          position: 'absolute',
          bottom: -1,
          right: -1,
          width: 12,
          height: 12,
          borderRadius: 6,
          borderWidth: 2,
          borderColor: colors().sidebar,
          backgroundColor: p.bot.approval()
            ? colors().amber
            : p.bot.running()
              ? colors().accent
              : colors().muted,
          opacity: p.bot.running() && !p.bot.approval() && pulse() ? 0.45 : 1,
        }}
      />
    </View>
  );
}
function Roster(props: { w: Workspace; create: () => void; hide: () => void }) {
  const { w, create, hide } = props;
  const query = signal('');
  return (
    <View style={{ flex: 1, backgroundColor: colors().sidebar, gap: 12, padding: 12 }}>
      <View style={row}>
        <Text style={{ color: colors().ink, fontSize: 19, fontWeight: 700, flex: 1 }}>Bots</Text>
        <Action text="+ New Bot" active on={create} />
      </View>
      <View style={{ ...row, backgroundColor: colors().card, paddingHorizontal: 10, borderRadius: 9 }}>
        <Icon name="search" size={16} />
        <Input
          testID="search-bots"
          placeholder="Search Bots"
          value={query()}
          onChange={(e) => query.set(e.value)}
          style={{ flex: 1, height: 36, color: colors().ink, placeholderColor: colors().secondary }}
        />
      </View>
      <Scroll style={{ flex: 1 }} contentStyle={{ gap: 4 }}>
        <Each
          of={w
            .bots()
            .filter((b) =>
              (
                b.spec().name +
                ' ' +
                b.spec().workspace_dir +
                ' ' +
                b.spec().model +
                ' ' +
                b.spec().agent
              )
                .toLowerCase()
                .includes(query().toLowerCase()),
            )}
          key={(b) => b.spec().id}
        >
          {(b) => (
            <View
              role="button"
              accessibilityLabel={b().spec().name}
              onPress={() => {
                hide();
                void w.run(() => w.select(b()));
              }}
              hoverStyle={{ backgroundColor: colors().hover }}
              style={{
                padding: 10,
                borderRadius: 10,
                flexDirection: 'row',
                gap: 10,
                backgroundColor: w.selected() === b() ? colors().hover : 'transparent',
              }}
            >
              <Avatar bot={b()} />
              <View style={{ flex: 1, gap: 5 }}>
                <View style={row}>
                  <Text style={{ flex: 1, fontWeight: 600, color: colors().ink, fontSize: 15 }}>
                    {b().spec().name}
                  </Text>
                  <Text style={{ ...label, fontSize: 10 }}>
                    {b().updated() ? clock(b().updated()) : ''}
                  </Text>
                </View>
                <Text
                  style={{
                    color: colors().jade,
                    backgroundColor: colors().soft,
                    fontSize: 11,
                    fontWeight: 600,
                    alignSelf: 'flex-start',
                    paddingHorizontal: 5,
                    paddingVertical: 2,
                    borderRadius: 5,
                  }}
                >
                  {b().spec().backend === 'api'
                    ? 'API · ' + (b().spec().model || 'Choose model')
                    : 'CLI · ' + b().spec().agent}
                </Text>
                <View style={{ ...row, gap: 4 }}>
                  <Icon name="folder" size={13} />
                  <Text style={label}>{leaf(b().spec().workspace_dir)}</Text>
                </View>
                <Text
                  style={{ color: b().approval() ? colors().amber : colors().secondary, fontSize: 12 }}
                >
                  {b().approval()
                    ? 'Needs approval'
                    : b().running()
                      ? 'Working…'
                      : b().snippet().replace(/\s+/g, ' ').slice(0, 35) || 'Ready'}
                </Text>
              </View>
            </View>
          )}
        </Each>
      </Scroll>
      <Text style={label}>{w.mode() + '  /  ' + (w.account()?.username ?? 'This machine')}</Text>
    </View>
  );
}
function Stage(props: { w: Workspace; bot: Resident; models: () => void; edit: () => void }) {
  const { w, bot, models, edit } = props;
  const browse = signal(false),
    topicsOpen = signal(false),
    dispatch = signal(-1);
  let scroller: ScrollRef | undefined;
  const activeTopicTitle = () =>
    bot.topics().find((t) => t.id === bot.activeTopicId())?.title ||
    bot.thread().title ||
    'New thread';
  return (
    <View style={{ flex: 1, minWidth: 0 }}>
      <View
        style={{
          ...wrap,
          paddingHorizontal: 18,
          paddingVertical: 13,
          borderBottomWidth: 1,
          borderColor: colors().line,
        }}
      >
        <Avatar bot={bot} />
        <View style={{ gap: 2 }}>
          <Text style={{ color: colors().ink, fontSize: 16, fontWeight: 700 }}>{bot.spec().name}</Text>
          <Text style={label}>{bot.node()?.display_name ?? 'Offline'}</Text>
        </View>
        <Popover
          open={topicsOpen()}
          onOpenChange={(e) => topicsOpen.set(e.open)}
          placement="bottom"
          popupStyle={{ ...card, width: 270, maxHeight: 340, padding: 10, gap: 6 }}
          trigger={
            <View
              role="button"
              testID="topic-switcher"
              accessibilityLabel="Switch topic"
              style={{
                ...row,
                gap: 5,
                paddingHorizontal: 9,
                paddingVertical: 6,
                borderRadius: 8,
                backgroundColor: colors().hover,
              }}
            >
              <Text style={{ fontSize: 12, fontWeight: 600, color: colors().ink, maxWidth: 140, numberOfLines: 1 }}>
                {activeTopicTitle()}
              </Text>
              <Icon name="chevronDown" size={13} />
            </View>
          }
        >
          <View style={{ gap: 6 }}>
            <Action
              primary
              icon="plus"
              text="+ New Topic"
              disabled={bot.running()}
              on={() => {
                topicsOpen.set(false);
                void w.run(() => bot.newTopic());
              }}
            />
            <Scroll style={{ maxHeight: 240 }} contentStyle={{ gap: 2 }}>
              <Each of={bot.topics()} key={(t) => t.id}>
                {(topic) => (
                  <View style={row}>
                    <View style={{ flex: 1 }}>
                      <Action
                        active={topic().id === bot.activeTopicId()}
                        text={topic().title || 'New topic'}
                        on={() => {
                          topicsOpen.set(false);
                          void w.run(() => bot.switchTopic(topic().id));
                        }}
                      />
                    </View>
                    <If when={bot.topics().length > 1}>
                      <Action
                        compact
                        danger
                        icon="trash"
                        text={'Delete topic ' + topic().title}
                        on={() => {
                          topicsOpen.set(false);
                          void w.run(() => bot.deleteTopic(topic().id));
                        }}
                      />
                    </If>
                  </View>
                )}
              </Each>
            </Scroll>
          </View>
        </Popover>
        <Action
          id="models"
          icon="chevronDown"
          text={bot.spec().backend === 'api' ? bot.spec().model || 'Choose model' : bot.spec().agent}
          on={models}
        />
        <Action
          icon="folderOpen"
          text={leaf(bot.spec().workspace_dir)}
          id="workspace-browser"
          on={() => browse.set(true)}
        />
        <View style={{ flex: 1 }} />
        <Action
          compact
          icon="trash"
          text="Clear context"
          disabled={bot.running()}
          on={() =>
            w.run(async () => {
              bot.reset();
              await w.persist(bot);
            })
          }
        />
        <Action compact icon="edit" text="Edit Bot" disabled={bot.running()} on={edit} />
      </View>
      <Scroll
        ref={(r) => {
          scroller = r;
        }}
        style={{ flex: 1 }}
        contentStyle={{ alignItems: 'center', paddingHorizontal: 20 }}
      >
        <View
          onLayout={() => scroller?.scrollToEnd({ animated: false })}
          style={{ gap: 20, width: '100%', maxWidth: 800, paddingVertical: 25 }}
        >
          <If when={!bot.thread().messages.length}>
            <View style={{ alignItems: 'center', gap: 12, paddingTop: 80 }}>
              <Icon name="bot" size={34} color={colors().jade} />
              <Text style={{ fontWeight: 600, color: colors().ink, fontSize: 26 }}>
                What shall we build?
              </Text>
              <Text style={label}>{bot.loading() ? 'Loading…' : bot.spec().workspace_dir}</Text>
              <If when={bot.spec().backend === 'api' && !bot.spec().model}>
                <Action
                  text="Configure Providers"
                  icon="settings"
                  on={() => w.settings.set('Providers')}
                />
              </If>
            </View>
          </If>
          <Each of={bot.thread().messages} key={(m) => m.id}>
            {(m, i) => (
              <If when={m().role !== 'tool'}>
                <StreamMessage
                  message={m()}
                  detail={bot.details()[m().id]}
                  branch={
                    bot.branches()[i()] && bot.branches()[i()].options.length > 1
                      ? {
                          current: bot.branches()[i()].active + 1,
                          total: bot.branches()[i()].options.length,
                          prev: () => bot.switchBranch(i(), -1),
                          next: () => bot.switchBranch(i(), 1),
                        }
                      : undefined
                  }
                  edit={!bot.running() && m().role === 'user' ? () => bot.edit(i()) : undefined}
                  regenerate={
                    !bot.running() &&
                    bot.spec().backend === 'api' &&
                    m().role === 'assistant' &&
                    !m().blocks.some((x) => x.type === 'tool_use')
                      ? () => bot.regenerate(i())
                      : undefined
                  }
                  dispatch={() => dispatch.set(i())}
                />
              </If>
            )}
          </Each>
          <If when={bot.draft()}>{(d) => <StreamMessage draft={d()} />}</If>
        </View>
      </Scroll>
      <View style={{ padding: 15, gap: 10 }}>
        <If when={bot.approval()}>
          {(p) => (
            <View
              style={{
                alignSelf: 'center',
                width: '100%',
                maxWidth: 820,
                borderWidth: 1,
                borderColor: colors().amber,
                padding: 12,
                gap: 6,
                borderRadius: 12,
              }}
            >
              <Text style={{ color: colors().amber, fontWeight: 600 }}>{p().title}</Text>
              <View selectable>
                <Text style={{ color: colors().ink }}>{p().detail}</Text>
              </View>
              <View style={wrap}>
                <Each of={p().options}>
                  {(opt) => (
                    <Action
                      active={opt().label === 'Allow once'}
                      danger={opt().label === 'Deny'}
                      text={opt().label}
                      on={() => p().answer(opt().id)}
                    />
                  )}
                </Each>
              </View>
            </View>
          )}
        </If>
        <Composer bot={bot} />
      </View>
      <If when={browse()}>
        <Sheet title="Workspace" close={() => browse.set(false)} notice={w.notice()}>
          <Browser bot={bot} mention={false} close={() => browse.set(false)} />
        </Sheet>
      </If>
      <If when={dispatch() >= 0}>
        <DispatchSheet w={w} through={dispatch()} close={() => dispatch.set(-1)} />
      </If>
    </View>
  );
}
export function BotView(props: { w: Workspace }) {
  const { w } = props;
  const editing = signal<Resident | 'new' | null>(null),
    palette = signal(false),
    compact = signal(false),
    show = signal(false);
  const create = () => {
    if (w.mode() === 'Cloud' && !w.account()) {
      w.openSettings();
      return;
    }
    editing.set('new');
    show.set(false);
  };
  const items = () => [
    ...w.bots().map((b) => ({ id: 'bot:' + b.spec().id, label: b.spec().name, group: 'Bots' })),
    ...(w.selected()?.spec().backend === 'acp'
      ? (w.selected()?.node()?.agents ?? []).map((agent) => ({
          id: 'agent:' + agent,
          label: agent,
          group: 'Agents',
        }))
      : w.choices.map((c, i) => ({ id: 'model:' + i, label: c.model, group: c.provider.display_name }))),
  ];
  const choose = (id: string) => {
    palette.set(false);
    void w.run(async () => {
      const b = w.selected();
      if (id.startsWith('bot:')) return w.select(w.bots().find((x) => x.spec().id === id.slice(4))!);
      if (!b || b.running()) return;
      if (id.startsWith('agent:')) {
        b.resetSession();
        b.spec.set({ ...b.spec(), agent: id.slice(6) });
        await w.persist(b);
      } else await b.choose(w.choices[Number(id.slice(6))]);
    });
  };
  cleanup(
    keymap.bind('mod+k', () => {
      if (!w.settings()) palette.set(true);
    }),
  );
  return (
    <View style={{ flex: 1 }} onLayout={(e) => compact.set(e.bounds.size.width < 680)}>
      <If when={compact()}>
        <View style={row}>
          <Action icon="bot" text="Bots" on={() => show.set(!show())} />
          <Action text="+ New Bot" on={create} />
        </View>
      </If>
      <ResizablePanelGroup
        style={{ flex: 1 }}
        handleStyle={{ width: 1, backgroundColor: colors().line }}
      >
        <ResizablePanel fixed size={270} minSize={210} maxSize={415} visible={!compact() || show()}>
          <Roster w={w} create={create} hide={() => show.set(false)} />
        </ResizablePanel>
        <ResizablePanel minSize={260} visible={!compact() || !show()}>
          <If when={!w.selected()}>
            <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', gap: 16 }}>
              <Icon name="bot" size={38} color={colors().jade} />
              <Text style={{ fontSize: 28, color: colors().ink, fontWeight: 600 }}>
                What shall we build?
              </Text>
              <Text style={label}>Give each Bot a workspace and a model or CLI agent.</Text>
              <Action
                primary
                icon="plus"
                text={w.host || w.account() ? 'Create your first Bot' : 'Connect to Hub'}
                on={create}
              />
            </View>
          </If>
          <Each of={w.selected() ? [w.selected()!] : []} key={(b) => b.spec().id}>
            {(b) => (
              <Stage w={w} bot={b()} models={() => palette.set(true)} edit={() => editing.set(b())} />
            )}
          </Each>
        </ResizablePanel>
      </ResizablePanelGroup>
      <If when={editing()}>
        {(v) => (
          <BotEditor
            w={w}
            bot={v() === 'new' ? undefined : (v() as Resident)}
            close={() => editing.set(null)}
          />
        )}
      </If>
      <If when={palette()}>
        <Sheet title="Switch Bot or model" close={() => palette.set(false)}>
          <Command
            items={items()}
            placeholder="Search Bots, models and agents"
            autoFocus
            style={{ height: 320 }}
            onSelect={(e) => choose(e.id)}
            onCancel={() => palette.set(false)}
          />
        </Sheet>
      </If>
    </View>
  );
}
