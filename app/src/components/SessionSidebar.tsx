import { computed, effect, signal, Scroll, View, Text } from 'nsh';
import { ContextMenu, Popover, Tooltip } from 'nsh/base';
import { colors } from '../theme';
import { appLocale, t, tPolicy } from '../i18n';
import { Action, Segments, card, label, row } from './kit';
import { Icon, SessionIcon } from './icons';
import { SidebarFooter } from './Chrome';
import { SPRING_TACTILE } from '../design/motion';
import { SidebarChromeHeader, SidebarIconBtn } from '../shell/SidebarChromeHeader';
import { summarizeApprovalOneLine } from '../chat/CleanApprovalCard';
import {
  compactAge,
  inside,
  leaf,
  projectGroups,
  projectKey,
  sessionGroups,
  timestamp,
  type ProjectGroup,
  type TreeRow,
} from '../sessions';
import type { Pane, Studio } from '../studio';
import type { AgentStateInfo, SshHostProfile } from '../types';

function safeAgentTestId(id: string): string {
  return id.replace(/[^a-zA-Z0-9._-]+/g, '-');
}

function nativeAgentBadge(state: AgentStateInfo['state']): { text: string; color: string; bg: string } {
  switch (state) {
    case 'starting':
    case 'working':
      return { text: t('nativeAgent.working'), color: colors().agentGlow, bg: colors().soft };
    case 'waiting_approval':
      return { text: t('nativeAgent.waitingApproval'), color: colors().amber, bg: colors().amberSoft };
    case 'idle':
    case 'done':
      return { text: t('nativeAgent.idle'), color: colors().muted, bg: colors().subtle };
    case 'error':
      return { text: t('nativeAgent.error'), color: colors().danger, bg: colors().dangerSoft };
    default:
      return { text: t('nativeAgent.unknown'), color: colors().secondary, bg: colors().subtle };
  }
}

type SidebarProps = {
  s: Studio;
  open: (kind: 'pin' | 'acp' | 'pty') => void;
  child?: (p: Pane) => void;
  hide: () => void;
  onToggleSidebar?: () => void;
  compact: boolean;
  embedded?: boolean;
  hideSshSection?: boolean;
  onAddSsh?: () => void;
  onEditSsh?: (node: string, host: SshHostProfile) => void;
  onPinSsh?: (node: string, host: SshHostProfile) => void;
};

function BranchRow(props: {
  s: Studio;
  item: TreeRow;
  now: number;
  jump: (p: Pane) => void;
  child?: (p: Pane) => void;
  toggle: (id: string) => void;
  p2?: boolean;
}) {
  const pane = () => props.item.pane;
  const focused = () => props.s.focused() === pane();
  const menuOpen = signal(false);
  const deciding = signal(false);
  const nativeState = (): AgentStateInfo | null => {
    const p = pane();
    return (
      props.s.w
        .agentStates()
        .find(
          (a) =>
            a.nodeId === p.node &&
            ((p.ownerAgentSessionId && a.agent_session_id === p.ownerAgentSessionId) ||
              (a.pty_session_id && a.pty_session_id === p.sessionId)),
        ) ?? null
    );
  };
  const decideNative = (allow: boolean) => {
    const st = nativeState();
    if (!st || deciding()) return;
    deciding.set(true);
    void props.s.w
      .decideNativeAgent(st.agent_session_id, allow)
      .catch(props.s.fail)
      .finally(() => deciding.set(false));
  };
  const depthCount = () => Math.min(props.item.lines.length, 6);
  const completedLabel = () => t('sidebar.completedCount', { count: props.item.completed ?? 0 });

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
              borderRadius: props.p2 ? 7 : 8,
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
                    height: props.p2 ? 30 : 32,
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    gap: 6,
                    borderRadius: props.p2 ? 7 : 8,
                    borderCurve: 'continuous',
                    cursor: 'pointer',
                    transitionProperty: 'colors',
                    transitionDuration: 180,
                    transitionTimingFunction: 'cubic-bezier(0.16, 1, 0.3, 1)',
                  }}
                >
                  <SessionIcon
                    kind={pane().kind}
                    name={pane().name}
                    size={props.p2 ? 14 : 15}
                    agentNative={pane().ptyKind === 'agent_native'}
                  />
                  <If when={props.p2 && (pane().pending.length > 0 || pane().running())}>
                    <View
                      style={{
                        width: 5,
                        height: 5,
                        borderRadius: 2.5,
                        backgroundColor: pane().pending.length ? colors().amber : colors().jade,
                      }}
                    />
                  </If>
                  <Text
                    style={{
                      fontSize: 13,
                      flex: 1,
                      numberOfLines: 1,
                      fontWeight: focused() ? 600 : props.p2 ? 400 : 500,
                      color: colors().ink,
                      opacity: props.p2 ? (focused() ? 1 : 0.88) : 1,
                      fontSmoothing: 'antialiased',
                    }}
                  >
                    {pane().title()}
                  </Text>
                  <If when={pane().unreadOutput() && !focused()}>
                    <Text
                      testID={'unread-' + pane().id}
                      style={{
                        fontSize: 13,
                        fontWeight: 700,
                        color: colors().amber,
                        lineHeight: 14,
                      }}
                    >
                      •
                    </Text>
                  </If>
                  <If when={pane().kind === 'pty' && pane().meta().last_exit_code != null}>
                    <View
                      testID={'exit-badge-' + pane().id}
                      accessibilityLabel={
                        pane().meta().last_exit_code === 0
                          ? t('term.exitOk')
                          : t('term.exitFail', { code: pane().meta().last_exit_code ?? '' })
                      }
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: 3,
                        backgroundColor:
                          pane().meta().last_exit_code === 0 ? colors().jade : colors().danger,
                      }}
                    />
                  </If>
                  <If when={!props.p2 && pane().git()?.branch}>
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
                      fontSize: props.p2 ? 11.5 : 11,
                      fontVariant: ['tabular-nums'],
                      color: pane().running() ? colors().jade : colors().muted,
                    }}
                  >
                    {props.p2
                      ? compactAge(pane().updatedAt(), props.now, !pane().closed(), appLocale())
                      : timestamp(pane().updatedAt(), props.now, !pane().closed(), appLocale())}
                  </Text>
                </View>
              }
            >
              <Action
                size="xs"
                id="+ Sub-session"
                text={t('studio.subsession')}
                on={() => {
                  menuOpen.set(false);
                  props.child?.(pane());
                }}
              />
              <If when={pane().closed()}>
                <Action
                  size="xs"
                  id={pane().externalSessionId() ? 'Resume' : 'Reopen'}
                  text={pane().externalSessionId() ? t('studio.resume') : t('studio.reopen')}
                  on={() => {
                    menuOpen.set(false);
                    props.s.reopen(pane());
                  }}
                />
              </If>
              <Action
                size="xs"
                danger
                id={pane().closed() ? 'Remove' : 'Close'}
                text={pane().closed() ? t('common.remove') : t('common.close')}
                on={() => {
                  menuOpen.set(false);
                  props.s.end(pane());
                }}
              />
            </ContextMenu>
            <If when={nativeState()}>
              {(st) => {
                const badge = () => nativeAgentBadge(st().state);
                const sid = () => safeAgentTestId(st().agent_session_id);
                return (
                  <View style={{ paddingHorizontal: 8, paddingBottom: 5, gap: 4 }}>
                    <View style={{ ...row, gap: 5 }}>
                      <View
                        testID={'native-agent-state-' + sid()}
                        style={{
                          paddingHorizontal: 6,
                          paddingVertical: 1,
                          borderRadius: 5,
                          backgroundColor: badge().bg,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 10.5,
                            fontWeight: 600,
                            color: badge().color,
                            numberOfLines: 1,
                          }}
                        >
                          {badge().text}
                        </Text>
                      </View>
                      <If when={st().state === 'waiting_approval'}>
                        <Action
                          size="xs"
                          primary
                          id={'native-agent-allow-' + sid()}
                          disabled={deciding()}
                          text={t('nativeAgent.allow')}
                          on={() => decideNative(true)}
                        />
                        <Action
                          size="xs"
                          danger
                          variant="subtle"
                          id={'native-agent-deny-' + sid()}
                          disabled={deciding()}
                          text={t('nativeAgent.deny')}
                          on={() => decideNative(false)}
                        />
                      </If>
                    </View>
                  </View>
                );
              }}
            </If>
            <If when={pane().pending[0]}>
              {(q) => (
                <View style={{ ...row, paddingHorizontal: 8, paddingBottom: 6, gap: 4 }}>
                  <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors().amber }} />
                  <Text
                    style={{
                      flex: 1,
                      color: colors().amber,
                      numberOfLines: 1,
                      fontSize: 11,
                      fontWeight: 600,
                    }}
                  >
                    {summarizeApprovalOneLine(q().title, q().detail)}
                  </Text>
                  <If when={q().options.find((o) => o.kind === 'allow_once')}>
                    {(once) => (
                      <Action
                        size="xs"
                        id="Quick approve"
                        text={t('sidebar.quickApprove')}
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
            accessibilityLabel={completedLabel()}
            onPress={() => props.toggle(pane().id)}
            hoverStyle={{ backgroundColor: colors().hover }}
            style={{
              ...row,
              gap: 4,
              paddingHorizontal: 7,
              paddingVertical: 3,
              borderRadius: 6,
              cursor: 'pointer',
            }}
          >
            <Icon
              name={props.item.expanded ? 'chevronDown' : 'chevronRight'}
              size={11}
              color={colors().muted}
            />
            <Text style={{ fontSize: 11, color: colors().muted, fontWeight: 500 }}>
              {completedLabel()}
            </Text>
          </View>
        </View>
      </If>
    </View>
  );
}

function ProjectFolderSection(props: {
  s: Studio;
  group: ProjectGroup;
  collapsed: boolean;
  onToggleCollapse: () => void;
  now: number;
  open: (kind: 'pin' | 'acp' | 'pty') => void;
  jump: (p: Pane) => void;
  child?: (p: Pane) => void;
  toggleSub: (id: string) => void;
}) {
  const { s } = props;
  const project = () => props.group.project;
  const menuOpen = signal(false);
  const isSelected = () => !!s.filter() && projectKey(s.filter()!) === props.group.key;
  const folderName = () => leaf(project().path);

  return (
    <View style={{ gap: 1, marginBottom: 4 }}>
      <ContextMenu
        open={menuOpen()}
        onOpenChange={(e) => menuOpen.set(e.open)}
        popupStyle={{
          ...card,
          padding: 5,
          gap: 2,
          width: 176,
          borderColor: colors().lineStrong,
          boxShadow: colors().shadowMd,
        }}
        trigger={
          <View
            hoverStyle={{ backgroundColor: colors().hover }}
            style={{
              ...row,
              height: 30,
              paddingHorizontal: 6,
              gap: 4,
              borderRadius: 7,
              borderCurve: 'continuous',
              backgroundColor: isSelected() ? colors().subtle : 'transparent',
              transitionProperty: 'colors',
              transitionDuration: 120,
            }}
          >
            <View
              role="button"
              testID={'toggle-project-' + project().node + '-' + project().path}
              accessibilityLabel={folderName()}
              onPress={props.onToggleCollapse}
              style={{
                width: 14,
                height: 20,
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <Icon
                name={props.collapsed ? 'chevronRight' : 'chevronDown'}
                size={11}
                color={colors().muted}
              />
            </View>
            <View
              role="button"
              testID={'project-' + project().node + '-' + project().path}
              accessibilityLabel={folderName()}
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
                    {s.machine(project().node) + ' · ' + project().path}
                  </Text>
                </Tooltip>
              }
              onPress={() => {
                if (isSelected()) {
                  props.onToggleCollapse();
                } else {
                  s.select(project());
                  if (props.collapsed) props.onToggleCollapse();
                }
              }}
              style={{
                ...row,
                flex: 1,
                minWidth: 0,
                height: 28,
                gap: 6,
                cursor: 'pointer',
              }}
            >
              <Icon
                name={props.collapsed ? 'folder' : 'folderOpen'}
                size={14}
                color={isSelected() ? colors().jade : colors().secondary}
              />
              <Text
                style={{
                  fontSize: 13,
                  fontWeight: 500,
                  color: isSelected() ? colors().ink : colors().secondary,
                  numberOfLines: 1,
                  flex: 1,
                  fontSmoothing: 'antialiased',
                }}
              >
                {folderName()}
              </Text>
              <If when={project().sshHostId}>
                {(sshId) => (
                  <View
                    testID={'project-ssh-badge-' + sshId()}
                    style={{
                      paddingHorizontal: 5,
                      paddingVertical: 1,
                      borderRadius: 5,
                      backgroundColor: colors().soft,
                      borderWidth: 1,
                      borderColor: colors().focusRing,
                      flexShrink: 0,
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 10,
                        fontWeight: 600,
                        color: colors().jade,
                        numberOfLines: 1,
                        maxWidth: 64,
                      }}
                    >
                      {s.sshHostLabel(project().node, sshId())}
                    </Text>
                  </View>
                )}
              </If>
            </View>
            <Action
              size="xs"
              variant="ghost"
              compact
              icon="harness"
              id={'launch-in-' + project().node + '-' + project().path}
              text={t('sidebar.launchInProject', { name: folderName() })}
              on={() => {
                s.select(project());
                props.open('acp');
              }}
            />
            <Action
              size="xs"
              variant="ghost"
              compact
              icon="terminal"
              id={'launch-pty-in-' + project().node + '-' + project().path}
              text={t('sidebar.launchPtyInProject', { name: folderName() })}
              on={() => {
                s.select(project());
                props.open('pty');
              }}
            />
            <If when={props.group.pinned}>
              <Action
                size="xs"
                compact
                icon="close"
                id={
                  isSelected()
                    ? 'Unpin workspace'
                    : 'unpin-' + project().node + '-' + project().path
                }
                text={t('sidebar.unpinWorkspace')}
                on={() => s.unpin(project())}
              />
            </If>
          </View>
        }
      >
        <Action
          size="xs"
          icon="harness"
          text={t('sidebar.addAcp')}
          on={() => {
            menuOpen.set(false);
            s.select(project());
            props.open('acp');
          }}
        />
        <Action
          size="xs"
          icon="terminal"
          text={t('sidebar.addPty')}
          on={() => {
            menuOpen.set(false);
            s.select(project());
            props.open('pty');
          }}
        />
        <If when={props.group.pinned}>
          <Action
            size="xs"
            danger
            icon="close"
            text={t('sidebar.unpinWorkspace')}
            on={() => {
              menuOpen.set(false);
              s.unpin(project());
            }}
          />
        </If>
      </ContextMenu>

      <If when={!props.collapsed && props.group.rows.length > 0}>
        <View style={{ paddingLeft: 20, gap: 1 }}>
          <Each of={props.group.rows} key={(item) => item.pane.id + (item.completed ? ':done' : '')}>
            {(item) => (
              <BranchRow
                s={s}
                item={item()}
                now={props.now}
                jump={props.jump}
                child={props.child}
                toggle={props.toggleSub}
                p2
              />
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}

export function SessionSidebar(props: SidebarProps) {
  const { s, open, hide } = props;
  const expanded = signal(new Set<string>()),
    collapsedProjects = signal(new Set<string>()),
    groupMode = signal<'project' | 'time'>('project'),
    activeOnly = signal(false),
    optionsOpen = signal(false),
    now = signal(Date.now()),
    machines = signal(false);
  const showAges = computed(() => s.w.uiActive() && s.panes().length > 0);
  effect(() => {
    if (!showAges()) return;
    const timer = setInterval(() => now.set(Date.now()), 30000);
    return () => clearInterval(timer);
  });

  const isInternalBotWorkspaces = (p: string) =>
    /[\\/]\.config[\\/]negiko[\\/]workspaces[\\/]?$/i.test(p);

  const rootProjects = computed(() => {
    const panes = s.panes();
    const pinKeys = new Set(s.pins().map(projectKey));
    return s.w.nodes.flatMap((n) =>
      n.allowed_roots
        .filter((path) => {
          if (n.allowed_roots.length <= 1 || !isInternalBotWorkspaces(path)) return true;
          if (pinKeys.has(projectKey({ node: n.node_id, path }))) return true;
          return panes.some(
            (p) => p.node === n.node_id && !p.sshHostId && inside(path, p.cwd),
          );
        })
        .map((path) => ({ node: n.node_id, path })),
    );
  });
  const pGroups = computed(() =>
    projectGroups(s.panes(), rootProjects(), s.pins(), expanded(), activeOnly()),
  );
  const tGroups = computed(() =>
    sessionGroups(s.panes(), s.filter(), expanded(), now(), appLocale(), activeOnly()),
  );

  const toggleSub = (id: string) =>
    expanded.update((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleCollapse = (key: string) =>
    collapsedProjects.update((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const jump = (p: Pane) => {
    s.w.setAppMode('ai');
    s.w.setAiView('Studio');
    s.focus(p);
    hide();
  };
  const node = () => s.w.nodes.find((n) => n.node_id === s.selectedNode()) ?? s.w.nodes[0];
  const standaloneNativeAgents = () => {
    const panes = s.panes();
    return s.w.agentStates().filter((st) => {
      if (st.driver !== 'native_pty') return false;
      return !panes.some(
        (p) =>
          p.node === st.nodeId &&
          ((p.ownerAgentSessionId && p.ownerAgentSessionId === st.agent_session_id) ||
            (st.pty_session_id && p.sessionId === st.pty_session_id)),
      );
    });
  };
  const nativeDecidingId = signal('');
  const decideStandaloneNative = (agentSessionId: string, allow: boolean) => {
    if (nativeDecidingId() === agentSessionId) return;
    nativeDecidingId.set(agentSessionId);
    void s.w
      .decideNativeAgent(agentSessionId, allow)
      .catch(s.fail)
      .finally(() => nativeDecidingId.set(''));
  };
  const summary = () =>
    t('nav.machinesOnline', { count: s.w.nodes.length }) +
    (node() && s.latency()[node()!.node_id] != null ? ' · ' + s.latency()[node()!.node_id] + 'ms' : '');

  const viewOptionsPopover = () => (
    <Popover
      open={optionsOpen()}
      onOpenChange={(e) => optionsOpen.set(e.open)}
      placement="bottom"
      popupStyle={{
        ...card,
        width: 230,
        padding: 10,
        gap: 10,
        borderColor: colors().lineStrong,
        boxShadow: colors().shadowMd,
      }}
      trigger={
        <View
          role="button"
          testID="studio-view-options"
          accessibilityLabel={t('sidebar.viewOptions')}
          hoverStyle={{ backgroundColor: colors().hover }}
          style={{
            width: 26,
            height: 26,
            borderRadius: 6,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor:
              optionsOpen() || groupMode() === 'time' || activeOnly()
                ? colors().activeRow
                : 'transparent',
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          <Icon name="sliders" size={13} color={colors().secondary} />
        </View>
      }
    >
      <View style={{ gap: 8 }}>
        <View style={{ gap: 4 }}>
          <Text style={label}>{t('sidebar.groupBy')}</Text>
          <Segments
            size="xs"
            items={['project', 'time']}
            labels={{
              project: t('sidebar.groupProject'),
              time: t('sidebar.groupTime'),
            }}
            value={groupMode()}
            set={(v) => {
              groupMode.set(v as 'project' | 'time');
              optionsOpen.set(false);
            }}
          />
        </View>
        <View style={{ gap: 4 }}>
          <Text style={label}>{t('sidebar.statusFilter')}</Text>
          <Segments
            size="xs"
            items={['all', 'active']}
            labels={{
              all: t('sidebar.filterAll'),
              active: t('sidebar.filterActive'),
            }}
            value={activeOnly() ? 'active' : 'all'}
            set={(v) => {
              activeOnly.set(v === 'active');
              optionsOpen.set(false);
            }}
          />
        </View>
      </View>
    </Popover>
  );

  const studioActive = () => s.w.appMode() !== 'terminal' && s.w.view() === 'Studio';

  return (
    <View
      style={{
        flex: 1,
        minHeight: 0,
        backgroundColor: colors().sidebar,
        borderRightWidth: props.compact || props.embedded ? 0 : 1,
        borderColor: colors().line,
      }}
    >
      <If
        when={props.embedded}
        else={
          <If
            when={!props.compact}
            else={
              <View
                style={{
                  ...row,
                  height: 36,
                  paddingHorizontal: 10,
                  gap: 6,
                  borderBottomWidth: 1,
                  borderColor: colors().line,
                }}
              >
                <Action size="xs" id="Back to panes" text={t('sidebar.backToPanes')} on={hide} />
                <View style={{ flex: 1 }} />
                {viewOptionsPopover()}
                <SidebarIconBtn
                  id="Pin workspace"
                  label={t('sidebar.pinWorkspace')}
                  icon="plus"
                  on={() => open('pin')}
                />
              </View>
            }
          >
            <SidebarChromeHeader
              w={s.w}
              onToggleSidebar={() => props.onToggleSidebar?.()}
              row1Right={
                <SidebarIconBtn
                  id="Pin workspace"
                  label={t('sidebar.pinWorkspace')}
                  icon="plus"
                  on={() => open('pin')}
                />
              }
              row2Right={viewOptionsPopover()}
            />
          </If>
        }
      >
        {/* Embedded Orca lower zone header (Projects / Studio) */}
        <View
          style={{
            ...row,
            height: 28,
            paddingLeft: 10,
            paddingRight: 8,
            gap: 4,
            flexShrink: 0,
          }}
        >
          <View
            role="button"
            testID="Studio"
            accessibilityLabel={t('nav.studio')}
            onPress={() => {
              s.w.setAppMode('ai');
              s.w.setAiView('Studio');
            }}
            hoverStyle={{ backgroundColor: colors().hover }}
            style={{
              ...row,
              height: 22,
              paddingHorizontal: 5,
              borderRadius: 5,
              gap: 5,
              cursor: 'pointer',
            }}
          >
            <Text
              style={{
                fontSize: 11.5,
                fontWeight: 600,
                color: studioActive() ? colors().ink : colors().muted,
                fontSmoothing: 'antialiased',
              }}
            >
              {appLocale() === 'zh-CN' ? t('sidebar.projects') : 'Projects'}
            </Text>
            <If when={appLocale() === 'zh-CN'}>
              <Text
                style={{
                  fontSize: 10.5,
                  fontWeight: 500,
                  color: colors().muted,
                  fontSmoothing: 'antialiased',
                }}
              >
                {t('nav.studio')}
              </Text>
            </If>
          </View>
          <View style={{ flex: 1 }} />
          {viewOptionsPopover()}
          <SidebarIconBtn
            id="Pin workspace"
            label={t('sidebar.pinWorkspace')}
            icon="plus"
            size={13}
            on={() => open('pin')}
          />
        </View>
      </If>

      <View style={{ flex: 1, minHeight: 0, paddingHorizontal: 8, paddingTop: props.embedded ? 2 : 4, gap: 6 }}>

        <If when={groupMode() === 'time' ? s.filter() : null}>
          {(filtered) => (
            <View style={{ ...row, paddingHorizontal: 4, gap: 4 }}>
              <Action
                size="xs"
                variant="subtle"
                icon="close"
                id="clear-project-filter"
                text={leaf(filtered().path)}
                on={() => s.select(null)}
              />
            </View>
          )}
        </If>

        <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ paddingBottom: 10 }}>
          <If when={!props.embedded}>
            <Text
              style={{
                fontSize: 10.5,
                fontWeight: 600,
                color: colors().muted,
                paddingHorizontal: 8,
                paddingTop: 4,
                paddingBottom: 3,
                fontSmoothing: 'antialiased',
              }}
            >
              {t('sidebar.projects')}
            </Text>
          </If>
          <If when={standaloneNativeAgents().length > 0}>
            <View
              testID="native-agents-status-section"
              style={{
                marginBottom: 8,
                paddingBottom: 6,
                borderBottomWidth: 1,
                borderColor: colors().line,
                gap: 4,
              }}
            >
              <Text
                style={{
                  fontSize: 10.5,
                  fontWeight: 700,
                  color: colors().muted,
                  paddingHorizontal: 6,
                  paddingVertical: 2,
                }}
              >
                {t('nativeAgent.sectionTitle')}
              </Text>
              <Each of={standaloneNativeAgents()} key={(a) => a.agent_session_id}>
                {(st) => {
                  const badge = () => nativeAgentBadge(st().state);
                  const sid = () => safeAgentTestId(st().agent_session_id);
                  const busy = () => nativeDecidingId() === st().agent_session_id;
                  return (
                    <View
                      testID={'native-agent-row-' + sid()}
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 6,
                        borderRadius: 6,
                        backgroundColor:
                          st().state === 'waiting_approval' ? colors().amberSoft : colors().subtle,
                        borderWidth: 1,
                        borderColor:
                          st().state === 'waiting_approval' ? colors().amber : colors().line,
                        gap: 5,
                      }}
                    >
                      <View style={{ ...row, gap: 6 }}>
                        <SessionIcon kind="pty" name={st().agent} size={13} agentNative />
                        <Text
                          style={{
                            flex: 1,
                            fontSize: 12,
                            fontWeight: 600,
                            color: colors().ink,
                            numberOfLines: 1,
                          }}
                        >
                          {st().agent}
                        </Text>
                        <View
                          testID={'native-agent-state-' + sid()}
                          style={{
                            paddingHorizontal: 5,
                            paddingVertical: 1,
                            borderRadius: 4,
                            backgroundColor: badge().bg,
                          }}
                        >
                          <Text style={{ fontSize: 10, fontWeight: 600, color: badge().color }}>
                            {badge().text}
                          </Text>
                        </View>
                      </View>
                      <If when={st().prompt_excerpt}>
                        <Text style={{ fontSize: 11, color: colors().secondary, numberOfLines: 1 }}>
                          {st().prompt_excerpt!}
                        </Text>
                      </If>
                      <If when={st().state === 'waiting_approval'}>
                        <View style={{ ...row, gap: 6 }}>
                          <Action
                            size="xs"
                            primary
                            id={'native-agent-allow-' + sid()}
                            disabled={busy()}
                            text={t('nativeAgent.allow')}
                            on={() => decideStandaloneNative(st().agent_session_id, true)}
                          />
                          <Action
                            size="xs"
                            danger
                            variant="subtle"
                            id={'native-agent-deny-' + sid()}
                            disabled={busy()}
                            text={t('nativeAgent.deny')}
                            on={() => decideStandaloneNative(st().agent_session_id, false)}
                          />
                        </View>
                      </If>
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>
          <If
            when={groupMode() === 'project'}
            else={
              <View>
                <If when={!tGroups().length}>
                  <View style={{ alignItems: 'center', paddingVertical: 24, gap: 6 }}>
                    <Icon name="studio" size={18} color={colors().muted} />
                    <Text style={{ fontSize: 12, color: colors().muted }}>
                      {t('sidebar.noSessions')}
                    </Text>
                  </View>
                </If>
                <Each of={tGroups()} key={(g) => g.label}>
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
                      <Each
                        of={group().rows}
                        key={(item) => item.pane.id + (item.completed ? ':done' : '')}
                      >
                        {(item) => (
                          <BranchRow
                            s={s}
                            item={item()}
                            now={now()}
                            jump={jump}
                            child={props.child}
                            toggle={toggleSub}
                          />
                        )}
                      </Each>
                    </View>
                  )}
                </Each>
              </View>
            }
          >
            <View>
              <If when={!pGroups().length}>
                <View style={{ alignItems: 'center', paddingVertical: 24, gap: 6 }}>
                  <Icon name="studio" size={18} color={colors().muted} />
                  <Text style={{ fontSize: 12, color: colors().muted }}>
                    {t('sidebar.noSessions')}
                  </Text>
                </View>
              </If>
              <Each of={pGroups()} key={(g) => g.key}>
                {(group) => (
                  <ProjectFolderSection
                    s={s}
                    group={group()}
                    collapsed={collapsedProjects().has(group().key)}
                    onToggleCollapse={() => toggleCollapse(group().key)}
                    now={now()}
                    open={open}
                    jump={jump}
                    child={props.child}
                    toggleSub={toggleSub}
                  />
                )}
              </Each>
            </View>
          </If>

          <If when={!props.hideSshSection}>
            <View
              style={{
                marginTop: 12,
                paddingTop: 10,
                borderTopWidth: 1,
                borderColor: colors().line,
              }}
            >
              <SshHostsPanel
                s={s}
                hide={hide}
                onAddSsh={props.onAddSsh}
                onEditSsh={props.onEditSsh}
                onPinSsh={props.onPinSsh}
              />
            </View>
          </If>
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
                      n().display_name +
                      ' · ' +
                      (n().online ? tPolicy(n().security_mode) : t('common.offline'))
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

      <If when={!props.compact && !props.embedded}>
        <SidebarFooter
          w={s.w}
          machineSummary={summary()}
          onMachines={() => machines.set(!machines())}
        />
      </If>
    </View>
  );
}

/**
 * Reusable SSH Hosts tunnel section — rendered either as the 3rd vertically
 * resizable panel in `UnifiedOrcaSidebar` or inline in standalone `SessionSidebar`.
 */
export function SshHostsPanel(props: {
  s: Studio;
  hide: () => void;
  onAddSsh?: () => void;
  onEditSsh?: (node: string, host: SshHostProfile) => void;
  onPinSsh?: (node: string, host: SshHostProfile) => void;
  collapsible?: boolean;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  scrollable?: boolean;
}) {
  const { s, hide } = props;
  const hosts = () => s.allSshHosts();

  const renderHostRows = () => (
    <If
      when={hosts().length > 0}
      else={
        <Text style={{ fontSize: 11, color: colors().muted, paddingHorizontal: 8 }}>
          {t('ssh.empty')}
        </Text>
      }
    >
      <Each of={hosts()} key={(item) => item.node + ':' + item.host.id}>
        {(item) => {
          const fwdCount = () =>
            (item().host.local_forwards?.length ?? 0) +
            (item().host.remote_forwards?.length ?? 0);
          return (
            <View
              testID={'ssh-host-' + item().host.id}
              hoverStyle={{ backgroundColor: colors().hover }}
              style={{
                ...row,
                height: 30,
                paddingHorizontal: 6,
                gap: 5,
                borderRadius: 7,
                borderCurve: 'continuous',
              }}
            >
              <View
                role="button"
                accessibilityLabel={item().host.label}
                onPress={() => props.onEditSsh?.(item().node, item().host)}
                style={{ ...row, flex: 1, minWidth: 0, gap: 6, cursor: 'pointer' }}
              >
                <Icon name="server" size={13} color={colors().jade} />
                <Text
                  style={{
                    fontSize: 12.5,
                    fontWeight: 500,
                    color: colors().ink,
                    flex: 1,
                    numberOfLines: 1,
                  }}
                >
                  {item().host.label}
                </Text>
                <If when={fwdCount() > 0}>
                  <Text
                    style={{
                      fontSize: 10,
                      fontFamily: 'monospace',
                      color: colors().jade,
                      backgroundColor: colors().soft,
                      paddingHorizontal: 4,
                      paddingVertical: 1,
                      borderRadius: 4,
                    }}
                  >
                    {fwdCount() + 'F'}
                  </Text>
                </If>
                <If when={item().discovered}>
                  <Text
                    style={{
                      fontSize: 9.5,
                      color: colors().muted,
                      backgroundColor: colors().subtle,
                      paddingHorizontal: 4,
                      paddingVertical: 1,
                      borderRadius: 4,
                    }}
                  >
                    {t('ssh.discoveredTag')}
                  </Text>
                </If>
              </View>
              <Action
                size="xs"
                variant="ghost"
                compact
                icon="terminal"
                id={'ssh-term-' + item().host.id}
                text={t('ssh.openTerminal', { name: item().host.label })}
                on={() => {
                  s.w.setAppMode('ai');
                  s.w.setAiView('Studio');
                  hide();
                  void s
                    .launch(
                      'pty',
                      item().node,
                      item().host.default_dir || '~',
                      '',
                      undefined,
                      undefined,
                      undefined,
                      item().host.id,
                    )
                    .catch(s.fail);
                }}
              />
              <Action
                size="xs"
                variant="ghost"
                compact
                icon="folderPlus"
                id={'ssh-pin-' + item().host.id}
                text={t('ssh.pinRemoteDir', { name: item().host.label })}
                on={() => props.onPinSsh?.(item().node, item().host)}
              />
            </View>
          );
        }}
      </Each>
    </If>
  );

  return (
    <View
      testID="ssh-hosts-section"
      style={{
        flex: props.scrollable ? 1 : undefined,
        minHeight: props.scrollable ? 0 : undefined,
        gap: props.collapsed ? 0 : 4,
      }}
    >
      <View
        style={{
          ...row,
          paddingHorizontal: props.scrollable || props.collapsed ? 10 : 6,
          height: props.collapsed ? 28 : 26,
          gap: 4,
          flexShrink: 0,
        }}
      >
        <If when={props.collapsible}>
          <View
            role="button"
            testID="ssh-hosts-collapse-toggle"
            accessibilityLabel={t('ssh.sectionTitle')}
            onPress={() => props.onToggleCollapse?.()}
            hoverStyle={{ backgroundColor: colors().hover }}
            style={{
              ...row,
              flex: 1,
              minWidth: 0,
              height: 22,
              paddingHorizontal: 3,
              gap: 5,
              borderRadius: 5,
              cursor: 'pointer',
            }}
          >
            <View
              style={{
                transform: [{ rotate: props.collapsed ? '0deg' : '90deg' }],
                transitionProperty: 'transform',
                transitionTimingFunction: SPRING_TACTILE,
              }}
            >
              <Icon name="chevronRight" size={11} color={colors().muted} />
            </View>
            <Text
              style={{
                fontSize: 11.5,
                fontWeight: 600,
                color: colors().muted,
                flex: 1,
                numberOfLines: 1,
                fontSmoothing: 'antialiased',
              }}
            >
              {t('ssh.sectionTitle')}
            </Text>
            <If when={props.collapsed && hosts().length > 0}>
              <Text
                style={{
                  fontSize: 10.5,
                  color: colors().muted,
                  fontVariant: ['tabular-nums'],
                }}
              >
                {String(hosts().length)}
              </Text>
            </If>
          </View>
        </If>
        <If when={!props.collapsible}>
          <Text
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: colors().muted,
              flex: 1,
              fontSmoothing: 'antialiased',
            }}
          >
            {t('ssh.sectionTitle')}
          </Text>
        </If>
        <Action
          size="xs"
          variant="ghost"
          compact
          icon="plus"
          id="add-ssh-host"
          text={t('ssh.addHost')}
          on={() => props.onAddSsh?.()}
        />
      </View>

      <If when={!props.collapsed}>
        <If
          when={props.scrollable}
          else={<View style={{ gap: 2 }}>{renderHostRows()}</View>}
        >
          <Scroll
            style={{ flex: 1, minHeight: 0 }}
            contentStyle={{ paddingHorizontal: 8, paddingBottom: 6, gap: 2 }}
          >
            {renderHostRows()}
          </Scroll>
        </If>
      </If>
    </View>
  );
}
