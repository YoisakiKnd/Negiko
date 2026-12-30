import { cleanup, computed, signal, Scroll, View, Text } from 'nsh';
import { ContextMenu, Tooltip } from 'nsh/base';
import { colors } from '../theme';
import { Action, card, label, row, wrap } from './kit';
import { Icon, SessionIcon } from './icons';
import { SidebarHeader, SidebarFooter } from './Chrome';
import { leaf, projectKey, sessionGroups, timestamp, type TreeRow } from '../sessions';
import type { Pane, Studio } from '../studio';
import { policies } from '../types';

type SidebarProps = {
  s: Studio;
  open: (kind: 'pin' | 'acp' | 'pty') => void;
  child?: (p: Pane) => void;
  hide: () => void;
  compact: boolean;
};

function Pill(p: { title: string; active: boolean; on: () => void; id?: string; detail?: string }) {
  return (
    <View
      tooltip={
        p.detail ? (
          <Tooltip
            style={{
              backgroundColor: colors().card,
              borderWidth: 1,
              borderColor: colors().lineStrong,
              paddingHorizontal: 8,
              paddingVertical: 5,
              borderRadius: 7,
              boxShadow: colors().shadowSm,
            }}
          >
            <Text style={{ fontSize: 11.5, color: colors().ink }}>{p.detail}</Text>
          </Tooltip>
        ) : undefined
      }
      testID={p.id}
      role="button"
      accessibilityLabel={p.title}
      onPress={p.on}
      hoverStyle={{ backgroundColor: p.active ? colors().activeRow : colors().hover }}
      style={{
        maxWidth: '100%',
        borderRadius: 7,
        borderCurve: 'continuous',
        paddingHorizontal: 9,
        paddingVertical: 4,
        backgroundColor: p.active ? colors().activeRow : 'transparent',
        cursor: 'pointer',
        transitionProperty: 'colors',
        transitionDuration: 120,
      }}
    >
      <Text
        style={{
          color: p.active ? colors().ink : colors().secondary,
          fontSize: 12,
          fontWeight: p.active ? 600 : 500,
          numberOfLines: 1,
          fontSmoothing: 'antialiased',
        }}
      >
        {p.title}
      </Text>
    </View>
  );
}

function BranchRow(props: {
  s: Studio;
  item: TreeRow;
  now: number;
  jump: (p: Pane) => void;
  child?: (p: Pane) => void;
  toggle: (id: string) => void;
}) {
  const pane = () => props.item.pane;
  const focused = () => props.s.focused() === pane();
  const menuOpen = signal(false);
  const depthCount = () => Math.min(props.item.lines.length, 6);

  return (
    <View style={{ ...row, alignItems: 'stretch', gap: 0 }}>
      <Each of={props.item.lines.slice(-6)} key="index">
        {(more, i) => {
          const isElbow = () => i() === depthCount() - 1;
          return (
            <View style={{ width: 14, marginLeft: 2 }}>
              <If
                when={isElbow()}
                else={
                  <If when={more()}>
                    <View
                      style={{
                        position: 'absolute',
                        top: 0,
                        bottom: 0,
                        left: 5,
                        width: 1,
                        backgroundColor: colors().lineStrong,
                      }}
                    />
                  </If>
                }
              >
                <View
                  style={{
                    position: 'absolute',
                    top: 0,
                    height: '52%',
                    left: 5,
                    right: 1,
                    borderLeftWidth: 1,
                    borderBottomWidth: 1,
                    borderBottomLeftRadius: 6,
                    borderColor: colors().lineStrong,
                  }}
                />
                <If when={more()}>
                  <View
                    style={{
                      position: 'absolute',
                      top: '50%',
                      bottom: 0,
                      left: 5,
                      width: 1,
                      backgroundColor: colors().lineStrong,
                    }}
                  />
                </If>
              </If>
            </View>
          );
        }}
      </Each>
      <If
        when={props.item.completed}
        else={
          <View
            style={{
              flex: 1,
              minWidth: 0,
              borderRadius: 8,
              borderCurve: 'continuous',
              backgroundColor: focused() ? colors().activeRow : 'transparent',
            }}
          >
            <ContextMenu
              open={menuOpen()}
              onOpenChange={(e) => menuOpen.set(e.open)}
              popupStyle={{
                ...card,
                padding: 5,
                gap: 2,
                width: 172,
                borderColor: colors().lineStrong,
                boxShadow: colors().shadowMd,
              }}
              trigger={
                <View
                  testID={'session-' + pane().id}
                  accessibilityLabel={pane().title()}
                  role="button"
                  tooltip={
                    <Tooltip
                      style={{
                        backgroundColor: colors().card,
                        borderWidth: 1,
                        borderColor: colors().lineStrong,
                        paddingHorizontal: 8,
                        paddingVertical: 5,
                        borderRadius: 7,
                        boxShadow: colors().shadowSm,
                      }}
                    >
                      <Text style={{ fontSize: 11.5, color: colors().ink }}>
                        {props.s.machine(pane().node) + ' · ' + pane().cwd}
                      </Text>
                    </Tooltip>
                  }
                  onPress={() => props.jump(pane())}
                  hoverStyle={{ backgroundColor: focused() ? colors().activeRow : colors().hover }}
                  style={{
                    ...row,
                    height: 32,
                    paddingHorizontal: 8,
                    paddingVertical: 6,
                    gap: 7,
                    borderRadius: 8,
                    borderCurve: 'continuous',
                    cursor: 'pointer',
                    transitionProperty: 'colors',
                    transitionDuration: 120,
                  }}
                >
                  <SessionIcon kind={pane().kind} name={pane().name} size={15} />
                  <Text
                    style={{
                      fontSize: 13,
                      flex: 1,
                      numberOfLines: 1,
                      fontWeight: focused() ? 600 : 500,
                      color: focused() ? colors().ink : colors().ink,
                      fontSmoothing: 'antialiased',
                    }}
                  >
                    {pane().title()}
                  </Text>
                  <If when={pane().git()?.branch}>
                    {(branch) => (
                      <Text
                        style={{
                          fontSize: 10,
                          numberOfLines: 1,
                          maxWidth: 64,
                          paddingHorizontal: 5,
                          paddingVertical: 1,
                          borderRadius: 4,
                          backgroundColor: colors().subtle,
                          color: pane().git()?.changes.length ? colors().amber : colors().muted,
                        }}
                      >
                        {branch() + (pane().git()?.changes.length ? ' •' : '')}
                      </Text>
                    )}
                  </If>
                  <Text
                    style={{
                      fontSize: 11,
                      fontVariant: ['tabular-nums'],
                      color: pane().running() ? colors().jade : colors().muted,
                    }}
                  >
                    {timestamp(pane().updatedAt(), props.now, !pane().closed())}
                  </Text>
                </View>
              }
            >
              <Action
                size="xs"
                text="+ Sub-session"
                on={() => {
                  menuOpen.set(false);
                  props.child?.(pane());
                }}
              />
              <If when={pane().closed()}>
                <Action
                  size="xs"
                  text={pane().externalSessionId() ? 'Resume' : 'Reopen'}
                  on={() => {
                    menuOpen.set(false);
                    props.s.reopen(pane());
                  }}
                />
              </If>
              <Action
                size="xs"
                danger
                text={pane().closed() ? 'Remove' : 'Close'}
                on={() => {
                  menuOpen.set(false);
                  props.s.end(pane());
                }}
              />
            </ContextMenu>
            <If when={pane().pending[0]}>
              {(q) => (
                <View style={{ ...row, paddingHorizontal: 8, paddingBottom: 6, gap: 4 }}>
                  <Text
                    style={{
                      flex: 1,
                      color: colors().amber,
                      numberOfLines: 1,
                      fontSize: 11,
                      fontWeight: 600,
                    }}
                  >
                    {'● ' + q().title}
                  </Text>
                  <If when={q().options.find((o) => o.kind === 'allow_once')}>
                    {(once) => (
                      <Action
                        size="xs"
                        text="Quick approve"
                        active
                        disabled={q().sending}
                        on={() => {
                          const p = pane(),
                            request = q(),
                            id = once().id;
                          props.jump(p);
                          props.s.decide(p, request, id);
                        }}
                      />
                    )}
                  </If>
                </View>
              )}
            </If>
          </View>
        }
      >
        <View style={{ flex: 1, alignItems: 'flex-start', paddingVertical: 1 }}>
          <View
            role="button"
            accessibilityLabel={
              (props.item.expanded ? '▾ ' : '▸ ') + props.item.completed + ' 个已完成'
            }
            onPress={() => props.toggle(pane().id)}
            hoverStyle={{ backgroundColor: colors().hover }}
            style={{
              paddingHorizontal: 7,
              paddingVertical: 3,
              borderRadius: 6,
              cursor: 'pointer',
            }}
          >
            <Text style={{ fontSize: 11, color: colors().muted, fontWeight: 500 }}>
              {(props.item.expanded ? '▾ ' : '▸ ') + props.item.completed + ' 个已完成'}
            </Text>
          </View>
        </View>
      </If>
    </View>
  );
}

export function SessionSidebar(props: SidebarProps) {
  const { s, open, hide } = props;
  const expanded = signal(new Set<string>()),
    all = signal(false),
    now = signal(Date.now()),
    machines = signal(false);
  const timer = setInterval(() => now.set(Date.now()), 30000);
  cleanup(() => clearInterval(timer));
  const projects = computed(() => s.projects);
  const groups = computed(() => sessionGroups(s.panes(), s.filter(), expanded(), now()));
  const toggle = (id: string) =>
    expanded.update((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const jump = (p: Pane) => {
    s.focus(p);
    hide();
  };
  const node = () => s.w.nodes.find((n) => n.node_id === s.selectedNode()) ?? s.w.nodes[0];
  const summary = () =>
    s.w.nodes.length +
    ' 在线' +
    (node() && s.latency()[node()!.node_id] != null ? ' · ' + s.latency()[node()!.node_id] + 'ms' : '');

  return (
    <View
      style={{
        flex: 1,
        backgroundColor: colors().sidebar,
      }}
    >
      <SidebarHeader w={s.w} />

      <View style={{ flex: 1, minHeight: 0, paddingHorizontal: 10, paddingTop: 10, gap: 8 }}>
        <View style={{ ...row, gap: 6 }}>
          <View style={{ flex: 1 }}>
            <Action
              size="sm"
              variant="subtle"
              icon="bot"
              text="+ CLI"
              id="+ ACP Agent"
              on={() => open('acp')}
            />
          </View>
          <View style={{ flex: 1 }}>
            <Action
              size="sm"
              variant="subtle"
              icon="terminal"
              text="+ 终端"
              id="+ Terminal"
              on={() => open('pty')}
            />
          </View>
        </View>

        <View style={{ ...row, paddingHorizontal: 2, gap: 4 }}>
          <Text
            style={{
              color: colors().muted,
              fontWeight: 600,
              fontSize: 11,
              flex: 1,
              letterSpacing: 0.4,
            }}
          >
            工作区
          </Text>
          <If when={props.compact}>
            <Action size="xs" text="Back to panes" on={hide} />
          </If>
          <If when={s.filter() && s.pins().some((pin) => projectKey(pin) === projectKey(s.filter()!))}>
            <Action
              size="xs"
              compact
              icon="close"
              text="Unpin workspace"
              on={() => s.unpin(s.filter()!)}
            />
          </If>
          <Action size="xs" compact icon="plus" text="Pin workspace" on={() => open('pin')} />
        </View>

        <Scroll style={{ maxHeight: '24%', flexShrink: 0 }}>
          <View style={{ ...wrap, gap: 3 }}>
            <Pill title="全部" active={!s.filter()} on={() => s.select(null)} />
            <Each of={all() ? projects() : projects().slice(0, 8)} key={projectKey}>
              {(p) => (
                <Pill
                  id={'project-' + p().node + '-' + p().path}
                  detail={s.machine(p().node) + ' · ' + p().path}
                  title={leaf(p().path)}
                  active={!!s.filter() && projectKey(s.filter()!) === projectKey(p())}
                  on={() => s.select(p())}
                />
              )}
            </Each>
            <If when={projects().length > 8}>
              <Pill
                title={all() ? '收起 ▴' : '+' + (projects().length - 8) + ' ▾'}
                active={false}
                on={() => all.set(!all())}
              />
            </If>
          </View>
        </Scroll>

        <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ paddingBottom: 10 }}>
          <If when={!groups().length}>
            <View style={{ alignItems: 'center', paddingVertical: 24, gap: 6 }}>
              <Icon name="studio" size={18} color={colors().muted} />
              <Text style={{ fontSize: 12, color: colors().muted }}>No sessions here</Text>
            </View>
          </If>
          <Each of={groups()} key={(g) => g.label}>
            {(group) => (
              <View style={{ gap: 2 }}>
                <Text
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    color: colors().muted,
                    paddingHorizontal: 8,
                    paddingTop: 12,
                    paddingBottom: 4,
                  }}
                >
                  {group().label}
                </Text>
                <Each of={group().rows} key={(item) => item.pane.id + (item.completed ? ':done' : '')}>
                  {(item) => (
                    <BranchRow
                      s={s}
                      item={item()}
                      now={now()}
                      jump={jump}
                      child={props.child}
                      toggle={toggle}
                    />
                  )}
                </Each>
              </View>
            )}
          </Each>
        </Scroll>

        <If when={machines()}>
          <View
            style={{
              ...card,
              padding: 6,
              gap: 2,
              marginBottom: 4,
              borderColor: colors().lineStrong,
            }}
          >
            <Scroll style={{ maxHeight: 130 }}>
              <Each of={[...s.w.local.nodes(), ...s.w.cloud.nodes()]}>
                {(n) => (
                  <Action
                    size="xs"
                    text={
                      n().display_name + ' · ' + (n().online ? policies[n().security_mode] : 'Offline')
                    }
                    active={node()?.node_id === n().node_id}
                    disabled={!n().online}
                    on={() => {
                      s.select(null);
                      s.selectedNode.set(n().node_id);
                      s.probe(n().node_id);
                      machines.set(false);
                    }}
                  />
                )}
              </Each>
            </Scroll>
          </View>
        </If>
      </View>

      <SidebarFooter
        w={s.w}
        machineSummary={summary()}
        onMachines={() => machines.set(!machines())}
      />
    </View>
  );
}
