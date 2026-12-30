import { cleanup, computed, signal, Scroll, View, Text } from 'nsh';
import { ContextMenu, Tooltip } from 'nsh/base';
import { colors } from '../theme';
import { Action, card, label, row, wrap } from './kit';
import { SessionIcon } from './icons';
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
          <Tooltip style={{ backgroundColor: colors().hover, padding: 6, borderRadius: 7 }}>
            <Text style={label}>{p.detail}</Text>
          </Tooltip>
        ) : undefined
      }
      testID={p.id}
      role="button"
      accessibilityLabel={p.title}
      onPress={p.on}
      hoverStyle={{ backgroundColor: colors().card }}
      style={{
        maxWidth: '100%',
        borderRadius: 16,
        paddingHorizontal: 11,
        paddingVertical: 6,
        backgroundColor: p.active ? colors().hover : 'transparent',
      }}
    >
      <Text
        style={{
          color: p.active ? colors().ink : colors().secondary,
          fontSize: 13,
          fontWeight: p.active ? 700 : 500,
          numberOfLines: 1,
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
  const menuOpen = signal(false);
  return (
    <View style={{ ...row, alignItems: 'stretch', gap: 0 }}>
      <Each of={props.item.lines.slice(-6)} key="index">
        {(more, i) => (
          <View style={{ width: 14, marginLeft: 1 }}>
            <View
              style={{
                position: 'absolute',
                top: 0,
                bottom: more() ? 0 : '50%',
                left: 5,
                width: 1,
                backgroundColor: colors().line,
              }}
            />
            <If when={i() === Math.min(props.item.lines.length, 6) - 1}>
              <View
                style={{
                  position: 'absolute',
                  left: 5,
                  top: '50%',
                  right: 0,
                  height: 1,
                  backgroundColor: colors().line,
                }}
              />
            </If>
          </View>
        )}
      </Each>
      <If
        when={props.item.completed}
        else={
          <View
            style={{
              flex: 1,
              minWidth: 0,
              borderRadius: 9,
              backgroundColor: props.s.focused() === pane() ? colors().hover : 'transparent',
            }}
          >
            <ContextMenu
              open={menuOpen()}
              onOpenChange={(e) => menuOpen.set(e.open)}
              popupStyle={{ ...card, padding: 6, gap: 2, width: 170 }}
              trigger={
                <View
                  testID={'session-' + pane().id}
                  accessibilityLabel={pane().title()}
                  role="button"
                  onPress={() => props.jump(pane())}
                  hoverStyle={{ backgroundColor: colors().hover }}
                  style={{ padding: 9, gap: 4, borderRadius: 9 }}
                >
                  <View style={{ ...row, gap: 7 }}>
                    <SessionIcon kind={pane().kind} name={pane().name} />
                    <Text
                      style={{
                        fontSize: 13,
                        flex: 1,
                        numberOfLines: 1,
                        fontWeight: props.s.focused() === pane() ? 700 : 500,
                        color: colors().ink,
                      }}
                    >
                      {pane().title()}
                    </Text>
                    <Text style={{ color: colors().secondary, fontSize: 11 }}>
                      {timestamp(pane().updatedAt(), props.now, !pane().closed())}
                    </Text>
                  </View>
                  <View style={{ ...row, paddingLeft: 24, gap: 6 }}>
                    <Text style={{ flex: 1, fontSize: 11, numberOfLines: 1, color: colors().secondary }}>
                      {leaf(pane().cwd) + ' · ' + props.s.machine(pane().node)}
                    </Text>
                    <If when={pane().git()}>
                      {(git) => (
                        <Text
                          style={{
                            fontSize: 10,
                            numberOfLines: 1,
                            maxWidth: 95,
                            paddingHorizontal: 5,
                            paddingVertical: 2,
                            borderRadius: 5,
                            backgroundColor: colors().soft,
                            color: git().changes.length ? colors().amber : colors().jade,
                          }}
                        >
                          {(git().branch || 'HEAD') + (git().changes.length ? ' •' : '')}
                        </Text>
                      )}
                    </If>
                  </View>
                </View>
              }
            >
              <Action
                text="+ Sub-session"
                on={() => {
                  menuOpen.set(false);
                  props.child?.(pane());
                }}
              />
              <If when={pane().closed()}>
                <Action
                  text={pane().externalSessionId() ? 'Resume' : 'Reopen'}
                  on={() => {
                    menuOpen.set(false);
                    props.s.reopen(pane());
                  }}
                />
              </If>
              <Action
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
                <View style={{ ...row, paddingHorizontal: 8, paddingBottom: 5, gap: 3 }}>
                  <Text
                    style={{
                      flex: 1,
                      color: colors().amber,
                      numberOfLines: 1,
                      fontSize: 11,
                      fontWeight: 700,
                    }}
                  >
                    {'● ' + q().title}
                  </Text>
                  <If when={q().options.find((o) => o.kind === 'allow_once')}>
                    {(once) => (
                      <Action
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
        <View style={{ flex: 1, alignItems: 'flex-start' }}>
          <Action
            text={(props.item.expanded ? '▾ ' : '▸ ') + props.item.completed + ' 个已完成'}
            on={() => props.toggle(pane().id)}
          />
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
        paddingHorizontal: 12,
        paddingTop: 12,
        gap: 8,
      }}
    >
      <View style={row}>
        <Text style={{ color: colors().ink, fontWeight: 700, fontSize: 16, flex: 1 }}>工作区</Text>
        <If when={props.compact}>
          <Action text="Back to panes" on={hide} />
        </If>
        <If when={s.filter() && s.pins().some((pin) => projectKey(pin) === projectKey(s.filter()!))}>
          <Action compact icon="close" text="Unpin workspace" on={() => s.unpin(s.filter()!)} />
        </If>
        <Action compact icon="plus" text="Pin workspace" on={() => open('pin')} />
      </View>
      <Scroll style={{ maxHeight: '28%', flexShrink: 0 }}>
        <View style={{ ...wrap, gap: 4 }}>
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
          <Text style={{ ...label, padding: 10 }}>No sessions here</Text>
        </If>
        <Each of={groups()} key={(g) => g.label}>
          {(group) => (
            <View style={{ gap: 1 }}>
              <Text style={{ ...label, paddingHorizontal: 8, paddingTop: 14, paddingBottom: 6 }}>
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
        <Scroll style={{ maxHeight: 140 }}>
          <Each of={[...s.w.local.nodes(), ...s.w.cloud.nodes()]}>
            {(n) => (
              <Action
                text={n().display_name + ' · ' + (n().online ? policies[n().security_mode] : 'Offline')}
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
      </If>
      <View
        style={{ ...row, gap: 0, paddingVertical: 8, borderTopWidth: 1, borderColor: colors().line }}
      >
        <Action compact text="Studio settings" icon="settings" on={() => s.w.openSettings()} />
        <Action text="+ CLI" id="+ ACP Agent" on={() => open('acp')} />
        <Action text="+ 终端" id="+ Terminal" on={() => open('pty')} />
        <View
          role="button"
          accessibilityLabel="Machines"
          style={{ flex: 1, alignItems: 'flex-end', paddingVertical: 7 }}
          onPress={() => machines.set(!machines())}
        >
          <Text
            style={{
              fontSize: 10,
              numberOfLines: 1,
              color: node() ? colors().jade : colors().secondary,
            }}
          >
            {summary()}
          </Text>
        </View>
      </View>
    </View>
  );
}
