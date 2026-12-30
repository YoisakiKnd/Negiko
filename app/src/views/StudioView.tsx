import { signal, Scroll, View, Text } from 'nsh';
import { AcpAgentPane } from '../components/AcpAgentPane';
import { TerminalPane } from '../components/TerminalPane';
import { LocalActionDock } from '../components/LocalActionDock';
import { Action, Field, Sheet, label, row, wrap } from '../components/kit';
import { colors } from '../theme';
import type { Workspace } from '../workspace';
import type { Studio, Pane, Status } from '../studio';
import { policies } from '../types';

function Launch(props: { s: Studio; kind: 'acp' | 'pty'; close: () => void }) {
  const { s, kind, close } = props,
    w = s.w;
  const id = signal(
    w.nodes.find((n) => n.node_id === s.selectedNode())?.node_id ?? w.nodes[0]?.node_id ?? '',
  );
  const node = () => w.nodes.find((n) => n.node_id === id());
  const cwd = signal(
      (s.focused()?.node === id() ? s.focused()?.cwd : null) ?? node()?.allowed_roots[0] ?? '',
    ),
    agent = signal(node()?.agents[0] ?? ''),
    shell = signal('');
  const start = async () => {
    try {
      w.notice.set('');
      await s.launch(kind, id(), cwd(), kind === 'acp' ? agent() : shell());
      close();
    } catch (e) {
      s.fail(e);
    }
  };
  return (
    <Sheet
      title={kind === 'acp' ? 'Start ACP agent' : 'Start terminal'}
      close={close}
      notice={w.notice()}
    >
      <Text style={label}>ONLINE MACHINES</Text>
      <View style={wrap}>
        <Each of={w.nodes}>
          {(n, index) => (
            <Action
              id={'node-' + index()}
              text={n().display_name + (n().node_id === 'local' ? ' · Local' : '')}
              active={id() === n().node_id}
              on={() => {
                id.set(n().node_id);
                cwd.set(n().allowed_roots[0] ?? '');
                agent.set(n().agents[0] ?? '');
              }}
            />
          )}
        </Each>
      </View>
      <Text style={label}>WORKSPACE</Text>
      <If when={!node()?.allowed_roots.length}>
        <Text style={label}>Pair a machine and allow a root in Settings → Nodes.</Text>
      </If>
      <Each of={node()?.allowed_roots}>
        {(root) => <Action text={root()} active={cwd() === root()} on={() => cwd.set(root())} />}
      </Each>
      <If
        when={kind === 'acp'}
        else={<Field id="shell" value={shell} title="Shell path · blank for default" />}
      >
        <Text style={label}>CLI AGENT</Text>
        <View style={wrap}>
          <Each of={node()?.agents}>
            {(a) => <Action text={a()} active={a() === agent()} on={() => agent.set(a())} />}
          </Each>
        </View>
      </If>
      <Action
        primary
        text={s.launching() ? 'Starting…' : kind === 'acp' ? 'Start agent' : 'Open terminal'}
        disabled={s.launching() || !cwd() || !node() || (kind === 'acp' && !agent())}
        on={() => void start()}
      />
    </Sheet>
  );
}
const groups: Status[] = ['Needs Input', 'Running', 'Idle'];
const statusColor = (status: Status) =>
  status === 'Needs Input' ? colors().danger : status === 'Running' ? colors().jade : colors().secondary;
function Tile(props: { s: Studio; pane: Pane }) {
  const { s, pane: p } = props;
  return (
    <View
      style={{
        width: s.layout() === 1 ? '100%' : '50%',
        height: s.layout() === 4 ? '50%' : '100%',
        padding: 3,
      }}
    >
      <View
        onTouchStartCapture={() => s.focus(p)}
        onFocusIn={() => s.focus(p)}
        style={{
          flex: 1,
          minHeight: 0,
          borderWidth: 1,
          borderColor: s.focused() === p ? colors().jade : colors().line,
          borderRadius: 13,
          gap: 7,
          padding: 9,
          backgroundColor: colors().card,
          overflow: 'hidden',
        }}
      >
        <View style={row}>
          <View role="button" onPress={() => s.focus(p)} style={{ flex: 1 }}>
            <Text style={{ ...label, color: colors().ink, numberOfLines: 1 }}>
              {p.name + ' · ' + s.machine(p.node)}
            </Text>
            <Text style={{ ...label, color: statusColor(p.status) }}>
              {p.closed() || (!s.online().includes(p.node) ? 'Offline' : p.status)}
            </Text>
          </View>
          <If when={p.grid || p.closed()}>
            <Action text={p.closed() ? 'Remove' : 'Close PTY'} on={() => s.end(p)} />
          </If>
        </View>
        <If when={p.kind === 'pty'} else={<AcpAgentPane studio={s} pane={p} />}>
          <TerminalPane studio={s} pane={p} />
        </If>
      </View>
    </View>
  );
}
export function StudioView(props: { w: Workspace }) {
  const { w } = props,
    s = w.studio;
  const launcher = signal<'acp' | 'pty' | null>(null),
    compact = signal(false),
    sidebar = signal(false);
  const jump = (p: Pane) => {
    s.focus(p);
    sidebar.set(false);
  };
  return (
    <View
      style={{ flex: 1, flexDirection: 'row' }}
      onLayout={(e) => compact.set(e.bounds.size.width < 760)}
    >
      <If when={!compact() || sidebar()}>
        <Scroll
          style={{ width: compact() ? '100%' : 225, backgroundColor: colors().hover }}
          contentStyle={{ gap: 10, padding: 12 }}
        >
          <Text style={label}>MACHINES</Text>
          <Each of={[...w.local.nodes(), ...w.cloud.nodes()]}>
            {(node) => (
              <View
                role="button"
                onPress={() => {
                  if (node().online) {
                    s.selectedNode.set(node().node_id);
                    s.probe(node().node_id);
                  }
                }}
                style={{
                  gap: 3,
                  padding: 6,
                  borderRadius: 8,
                  backgroundColor: s.selectedNode() === node().node_id ? colors().card : 'transparent',
                }}
              >
                <Text
                  style={{ color: node().online ? colors().jade : colors().secondary, fontWeight: 600 }}
                >
                  {node().display_name + ' · ' + (node().online ? 'Online' : 'Offline')}
                </Text>
                <Text style={label}>
                  {policies[node().security_mode] +
                    (node().online && s.latency()[node().node_id] != null
                      ? ' · ' + s.latency()[node().node_id] + ' ms'
                      : '')}
                </Text>
              </View>
            )}
          </Each>
          <Action primary text="+ ACP Agent" on={() => launcher.set('acp')} />
          <Action primary text="+ Terminal" on={() => launcher.set('pty')} />
          <Each of={groups}>
            {(status) => (
              <View style={{ gap: 6, paddingTop: 10 }}>
                <Text style={{ ...label, color: statusColor(status()) }}>{status()}</Text>
                <Each of={s.panes().filter((p) => p.status === status())}>
                  {(p) => (
                    <View
                      style={{
                        backgroundColor: s.focused() === p() ? colors().card : 'transparent',
                        padding: 7,
                        borderRadius: 10,
                        gap: 5,
                      }}
                    >
                      <View role="button" onPress={() => jump(p())}>
                        <Text style={{ fontWeight: 600, color: colors().ink }}>
                          {p().name + ' · ' + s.machine(p().node)}
                        </Text>
                        <Text style={{ ...label, numberOfLines: 1 }}>{p().closed() || p().cwd}</Text>
                      </View>
                      <If when={p().pending[0]}>
                        {(q) => (
                          <View style={{ gap: 4 }}>
                            <Text style={{ color: colors().danger, fontSize: 12 }}>{q().title}</Text>
                            <If when={q().options.find((o) => o.kind === 'allow_once')}>
                              {(once) => (
                                <Action
                                  text="Quick approve"
                                  disabled={q().sending}
                                  on={() => {
                                    jump(p());
                                    s.decide(p(), q(), once().id);
                                  }}
                                />
                              )}
                            </If>
                          </View>
                        )}
                      </If>
                    </View>
                  )}
                </Each>
              </View>
            )}
          </Each>
          <If when={compact()}>
            <Action text="Back to panes" on={() => sidebar.set(false)} />
          </If>
        </Scroll>
      </If>
      <If when={!compact() || !sidebar()}>
        <View style={{ flex: 1, minWidth: 0, gap: 8, padding: 10 }}>
          <View style={wrap}>
            <Text style={{ fontSize: 19, fontWeight: 700, color: colors().ink }}>Studio</Text>
            <If when={compact()}>
              <Action text="Sessions" on={() => sidebar.set(true)} />
            </If>
            <View style={{ flex: 1 }} />
            <Each of={[1, 2, 4] as const}>
              {(n) => (
                <Action
                  id={'layout-' + n()}
                  text={compact() ? String(n()) : ({ 1: 'Single', 2: 'Split', 4: 'Grid' } as const)[n()]}
                  active={s.layout() === n()}
                  on={() => s.arrange(n())}
                />
              )}
            </Each>
          </View>
          <If when={!s.visible().length}>
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
              <Text style={{ fontSize: 21, color: colors().ink }}>
                {s.launching() ? 'Starting session…' : 'Open a workspace'}
              </Text>
              <Text style={label}>Start an agent or terminal, or dispatch a reply from Bot.</Text>
            </View>
          </If>
          <If when={s.visible().length}>
            <View
              style={{
                flex: 1,
                minHeight: 0,
                flexDirection: 'row',
                flexWrap: 'wrap',
                alignContent: 'flex-start',
              }}
            >
              <Each of={s.visible()}>{(p) => <Tile s={s} pane={p()} />}</Each>
            </View>
          </If>
          <Each of={s.focused() ? [s.focused()!] : []}>
            {(p) => <LocalActionDock studio={s} pane={p()} />}
          </Each>
        </View>
      </If>
      <If when={launcher()}>
        {(kind) => (
          <Launch
            s={s}
            kind={kind()}
            close={() => {
              launcher.set(null);
              sidebar.set(false);
            }}
          />
        )}
      </If>
    </View>
  );
}
