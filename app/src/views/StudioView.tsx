import { signal, View, Text } from 'nsh';
import { Input, ResizablePanelGroup, ResizablePanel } from 'nsh/base';
import { AcpAgentPane } from '../components/AcpAgentPane';
import { TerminalPane } from '../components/TerminalPane';
import { WorkspaceInspector } from '../components/WorkspaceInspector';
import { WorkspacePicker } from '../components/WorkspacePicker';
import { SessionSidebar } from '../components/SessionSidebar';
import { CompactNavPrefix, useTitleBar } from '../components/Chrome';
import { Icon, SessionIcon } from '../components/icons';
import { Action, Field, Flag, Sheet, label, row, wrap } from '../components/kit';
import { colors } from '../theme';
import { t, tPaneStatus } from '../i18n';
import type { Workspace } from '../workspace';
import type { Studio, Pane } from '../studio';
import { inside, leaf } from '../sessions';

type LaunchKind = 'acp' | 'pty' | 'pin';
type Target = { kind: LaunchKind; parent?: Pane };

function Launch(props: { s: Studio; target: Target; close: () => void }) {
  const { s, target, close } = props,
    w = s.w,
    parent = target.parent,
    project = s.filter();
  const kind = signal(target.kind);
  const id = signal(
    parent?.node ??
      project?.node ??
      w.nodes.find((n) => n.node_id === s.selectedNode())?.node_id ??
      w.nodes[0]?.node_id ??
      '',
  );
  const node = () => w.nodes.find((n) => n.node_id === id());
  const cwd = signal(
    parent?.cwd ??
      project?.path ??
      (s.focused()?.node === id() ? s.focused()?.cwd : null) ??
      node()?.allowed_roots[0] ??
      '',
  );
  const agent = signal(parent?.kind === 'acp' ? parent.name : (node()?.agents[0] ?? '')),
    shell = signal(''),
    isolateWorktree = signal(false),
    worktreeName = signal(''),
    taskPrompt = signal('');
  const start = async () => {
    try {
      w.notice.set('');
      const k = kind();
      if (k === 'pin') {
        const path = cwd(),
          targetNode = id();
        if (!node()?.allowed_roots.some((r) => inside(r, path)))
          throw Error('Select an allowed workspace');
        const reply = await s.request(targetNode, { op: 'local.fs_tree', path });
        if (id() !== targetNode || cwd() !== path) return;
        if (reply.op !== 'local.fs_entries') throw Error('Unable to verify workspace');
        s.pin({ node: targetNode, path });
      } else if (k === 'acp' && parent && taskPrompt().trim()) {
        await s.spawnSubagent(
          parent,
          id(),
          cwd(),
          agent(),
          taskPrompt().trim(),
          isolateWorktree(),
          worktreeName(),
        );
      } else {
        await s.launch(
          k,
          id(),
          cwd(),
          k === 'acp' ? agent() : shell(),
          undefined,
          parent?.id,
          isolateWorktree() ? { isolateWorktree: true, worktreeName: worktreeName() } : undefined,
        );
      }
      close();
    } catch (e) {
      s.fail(e);
    }
  };
  return (
    <Sheet
      title={
        kind() === 'pin'
          ? t('studio.launchPin')
          : kind() === 'acp'
            ? t('studio.launchAcp')
            : t('studio.launchPty')
      }
      close={close}
      notice={w.notice()}
    >
      <If when={parent}>
        <Text style={label}>{t('studio.subsessionOf', { title: parent?.title() ?? '' })}</Text>
        <View style={row}>
          <Action
            id="ACP Agent"
            text={t('studio.kindAcp')}
            active={kind() === 'acp'}
            on={() => kind.set('acp')}
          />
          <Action
            id="Terminal"
            text={t('studio.kindPty')}
            active={kind() === 'pty'}
            on={() => kind.set('pty')}
          />
        </View>
      </If>
      <Text style={label}>{t('bot.onlineMachines')}</Text>
      <View style={wrap}>
        <Each of={w.nodes}>
          {(n, i) => (
            <Action
              id={'node-' + i()}
              text={n().display_name + (n().node_id === 'local' ? ' · ' + t('studio.localTag') : '')}
              active={id() === n().node_id}
              disabled={!!parent && parent.node !== n().node_id}
              on={() => {
                if (id() === n().node_id) return;
                id.set(n().node_id);
                cwd.set(n().allowed_roots[0] ?? '');
                agent.set(n().agents[0] ?? '');
              }}
            />
          )}
        </Each>
      </View>
      <WorkspacePicker s={s} node={id} cwd={cwd} />
      <If when={kind() !== 'pin'}>
        <Flag
          id="Isolate in new Git Worktree"
          text={t('studio.isolateWorktree')}
          checked={isolateWorktree()}
          set={(v) => isolateWorktree.set(v)}
        />
        <If when={isolateWorktree()}>
          <Field
            id="launch-worktree-name"
            title={t('studio.worktreeName')}
            placeholder={t('studio.worktreePlaceholder')}
            value={worktreeName}
          />
        </If>
      </If>
      <If when={kind() === 'pty'}>
        <Field id="shell" value={shell} title={t('studio.shellPath')} />
      </If>
      <If when={kind() === 'acp'}>
        <Text style={label}>{t('bot.cliAgent')}</Text>
        <View style={wrap}>
          <Each of={node()?.agents}>
            {(a) => <Action text={a()} active={agent() === a()} on={() => agent.set(a())} />}
          </Each>
        </View>
        <If when={parent}>
          <Field
            id="subagent-prompt"
            title={t('studio.subagentPrompt')}
            placeholder={t('studio.subagentPlaceholder')}
            value={taskPrompt}
          />
        </If>
      </If>
      <Action
        primary
        id={
          kind() === 'acp'
            ? parent && taskPrompt().trim()
              ? 'Dispatch sub-agent'
              : 'Start agent'
            : kind() === 'pin'
              ? 'Pin project'
              : 'Open terminal'
        }
        text={
          s.launching()
            ? t('studio.starting')
            : kind() === 'acp'
              ? parent && taskPrompt().trim()
                ? t('studio.dispatchSubagent')
                : t('studio.startAgent')
              : kind() === 'pin'
                ? t('studio.pinProject')
                : t('studio.openTerminal')
        }
        disabled={s.launching() || !cwd() || !node() || (kind() === 'acp' && !agent())}
        on={() => void start()}
      />
    </Sheet>
  );
}

type Panels = { s: Studio; child: (p: Pane) => void };

function Tile(props: Panels & { pane: Pane }) {
  const { s, pane: p, child } = props;
  const online = () => s.online().includes(p.node);
  const single = () => s.layout() === 1;
  const editing = signal(false),
    title = signal('');
  const save = () => {
    s.rename(p, title());
    editing.set(false);
  };
  const showArchivedPlaceholder = () =>
    p.historical() &&
    (p.kind === 'pty' || (!p.turns().length && !p.externalSessionId() && !p.loadingTranscript()));

  return (
    <View
      onTouchStartCapture={() => s.focus(p)}
      onFocusIn={() => s.focus(p)}
      testID={'tile-' + p.id}
      style={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        borderWidth: single() ? 0 : 1,
        borderRadius: single() ? 0 : 10,
        borderCurve: 'continuous',
        borderColor: !single() && s.focused() === p ? colors().focusRing : colors().line,
        gap: 0,
        padding: 0,
        backgroundColor: single() ? colors().canvas : colors().card,
        overflow: 'hidden',
      }}
    >
      <If
        when={editing()}
        else={
          <View
            style={{
              ...wrap,
              gap: 6,
              paddingHorizontal: single() ? 14 : 10,
              paddingVertical: 5,
              minHeight: 34,
              alignItems: 'center',
              borderBottomWidth: 1,
              borderColor: colors().line,
              backgroundColor: single() ? colors().canvas : colors().subtle,
            }}
          >
            <View
              role="button"
              testID="Rename session"
              accessibilityLabel={t('studio.renameSession')}
              onPress={() => {
                s.focus(p);
                title.set(p.title());
                editing.set(true);
              }}
              style={{ ...row, flex: 1, minWidth: 140, gap: 7, cursor: 'pointer' }}
            >
              <SessionIcon name={p.name} kind={p.kind} size={14} />
              <Text
                style={{
                  fontSize: 12.5,
                  fontWeight: 600,
                  color: colors().ink,
                  numberOfLines: 1,
                  flexShrink: 1,
                  fontSmoothing: 'antialiased',
                }}
              >
                {p.name + ' · ' + s.machine(p.node)}
              </Text>
              <View
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 3,
                  backgroundColor: p.pending.length
                    ? colors().amber
                    : p.closed() || !online()
                      ? colors().muted
                      : colors().jade,
                }}
              />
              <Text
                style={{
                  fontSize: 11.5,
                  lineHeight: 15,
                  numberOfLines: 1,
                  color: p.pending.length
                    ? colors().amber
                    : p.running()
                      ? colors().jade
                      : colors().secondary,
                  fontSmoothing: 'antialiased',
                }}
              >
                {tPaneStatus(p.closed() || (!online() ? 'Offline' : p.status))}
              </Text>
            </View>
            <View style={{ ...row, gap: 2 }}>
              <Action
                size="xs"
                id="+ Sub-session"
                text={t('studio.subsession')}
                disabled={!online()}
                on={() => child(p)}
              />
              <If when={p.closed()}>
                <Action
                  size="xs"
                  id={p.kind === 'acp' && p.externalSessionId() ? 'Resume' : 'Reopen'}
                  text={p.kind === 'acp' && p.externalSessionId() ? t('studio.resume') : t('studio.reopen')}
                  disabled={!online()}
                  on={() => s.reopen(p)}
                />
              </If>
              <Action
                size="xs"
                id={p.closed() ? 'Remove' : p.kind === 'pty' ? 'Close PTY' : 'Close ACP'}
                text={
                  p.closed()
                    ? t('common.remove')
                    : p.kind === 'pty'
                      ? t('studio.closePty')
                      : t('studio.closeAcp')
                }
                disabled={p.closing()}
                on={() => s.end(p)}
              />
            </View>
          </View>
        }
      >
        <View
          style={{
            ...row,
            paddingHorizontal: 10,
            paddingVertical: 5,
            minHeight: 34,
            borderBottomWidth: 1,
            borderColor: colors().line,
          }}
        >
          <Input
            testID="session-name"
            autoFocus
            value={title()}
            onChange={(e) => title.set(e.value)}
            onSubmit={save}
            style={{
              flex: 1,
              height: 26,
              fontSize: 13,
              paddingHorizontal: 8,
              color: colors().ink,
              backgroundColor: colors().subtle,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: colors().lineStrong,
            }}
          />
          <Action size="xs" compact id="Save title" text={t('studio.saveTitle')} icon="check" on={save} />
          <Action
            size="xs"
            compact
            id="Cancel rename"
            text={t('studio.cancelRename')}
            icon="close"
            on={() => editing.set(false)}
          />
        </View>
      </If>
      <If
        when={showArchivedPlaceholder()}
        else={
          <If
            when={p.kind === 'acp'}
            else={
              <If when={p.grid}>
                <TerminalPane studio={s} pane={p} />
              </If>
            }
          >
            <AcpAgentPane studio={s} pane={p} />
          </If>
        }
      >
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8, padding: 24 }}>
          <SessionIcon name={p.name} kind={p.kind} size={24} />
          <Text style={{ color: colors().ink, fontSize: 16, fontWeight: 600 }}>{p.title()}</Text>
          <Text style={label}>{p.cwd}</Text>
          <Text style={{ fontSize: 12, color: colors().muted }}>{t('studio.archivedHint')}</Text>
        </View>
      </If>
    </View>
  );
}

function Slot(props: Panels & { index: number }) {
  return (
    <Each of={props.s.visible().slice(props.index, props.index + 1)} key={(p) => p.id}>
      {(p) => <Tile s={props.s} child={props.child} pane={p()} />}
    </Each>
  );
}

function Split(props: Panels & { start: number }) {
  const single = () => props.s.layout() === 1;
  return (
    <ResizablePanelGroup
      axis="horizontal"
      handleAccessibilityLabel="Resize columns"
      handleStyle={{ width: single() ? 0 : 1, backgroundColor: colors().line }}
      style={{ flex: 1, minHeight: 0 }}
    >
      <ResizablePanel minSize={230} style={{ padding: single() ? 0 : 4 }}>
        <Slot s={props.s} child={props.child} index={props.start} />
      </ResizablePanel>
      <ResizablePanel
        minSize={230}
        visible={props.s.visible().length > props.start + 1}
        style={{ padding: single() ? 0 : 4 }}
      >
        <Slot s={props.s} child={props.child} index={props.start + 1} />
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}

export function StudioView(props: { w: Workspace }) {
  const s = props.w.studio,
    tb = useTitleBar(),
    launcher = signal<Target | null>(null),
    compact = signal(false),
    drawer = signal(false),
    inspector = signal(true),
    inspectorTouched = signal(false);
  const open = (kind: LaunchKind) => launcher.set({ kind });
  const child = (parent: Pane) => launcher.set({ kind: parent.kind, parent });
  const toggleInspector = () => {
    inspectorTouched.set(true);
    inspector.set(!inspector());
  };
  const showRight = () => inspector() && !!s.focused();

  return (
    <View
      style={{ flex: 1 }}
      onLayout={(e) => {
        const w = e.bounds.size.width;
        compact.set(w < 760);
        if (!inspectorTouched()) inspector.set(w >= 960);
      }}
    >
      <ResizablePanelGroup
        style={{ flex: 1 }}
        handleAccessibilityLabel="Resize workspaces"
        handleStyle={{ backgroundColor: colors().line, width: 1 }}
      >
        <ResizablePanel fixed size={276} minSize={225} maxSize={440} visible={!compact()}>
          <If when={!compact()}>
            <SessionSidebar
              s={s}
              open={open}
              child={child}
              compact={false}
              hide={() => drawer.set(false)}
            />
          </If>
        </ResizablePanel>
        <ResizablePanel minSize={310}>
          <If
            when={compact() && drawer()}
            else={
              <View
                style={{
                  flex: 1,
                  minHeight: 0,
                  minWidth: 0,
                  backgroundColor: colors().canvas,
                  overflow: 'hidden',
                }}
              >
                <View
                  desktop={{ windowDrag: true }}
                  style={{
                    ...row,
                    height: 42,
                    paddingLeft: 12,
                    paddingRight: showRight() ? 12 : Math.max(12, (tb().right ?? 0) + 10),
                    borderBottomWidth: 1,
                    borderColor: colors().line,
                    gap: 6,
                  }}
                >
                  <If when={compact()}>
                    <CompactNavPrefix w={props.w} />
                    <Action
                      size="xs"
                      variant="subtle"
                      id="Sessions"
                      text={t('studio.sessions')}
                      on={() => drawer.set(true)}
                    />
                  </If>
                  <If when={!compact()}>
                    <Text
                      style={{
                        fontSize: 13,
                        fontWeight: 600,
                        color: colors().ink,
                        fontSmoothing: 'antialiased',
                      }}
                    >
                      {t('studio.title')}
                    </Text>
                    <If when={s.focused()}>
                      {(f) => (
                        <View
                          style={{
                            ...row,
                            gap: 4,
                            paddingHorizontal: 7,
                            paddingVertical: 2,
                            borderRadius: 6,
                            backgroundColor: colors().subtle,
                            borderWidth: 1,
                            borderColor: colors().line,
                          }}
                        >
                          <Icon name="folder" size={11} color={colors().muted} />
                          <Text
                            style={{
                              fontSize: 11.5,
                              color: colors().secondary,
                              numberOfLines: 1,
                              maxWidth: 160,
                            }}
                          >
                            {leaf(f().cwd)}
                          </Text>
                        </View>
                      )}
                    </If>
                  </If>
                  <Action
                    size="xs"
                    variant="ghost"
                    compact
                    icon="harness"
                    id="+ ACP Agent"
                    text={t('sidebar.addAcp')}
                    on={() => open('acp')}
                  />
                  <Action
                    size="xs"
                    variant="ghost"
                    compact
                    icon="terminal"
                    id="+ Terminal"
                    text={t('sidebar.addPty')}
                    on={() => open('pty')}
                  />
                  <View style={{ flex: 1 }} />
                  <If when={!compact() || !showRight()}>
                    <View
                      style={{
                        ...row,
                        gap: 1,
                        padding: 2,
                        borderRadius: 8,
                        borderCurve: 'continuous',
                        backgroundColor: colors().subtle,
                        borderWidth: 1,
                        borderColor: colors().line,
                      }}
                    >
                      <Each of={[1, 2, 4] as const}>
                        {(n) => (
                          <Action
                            size="xs"
                            id={'layout-' + n()}
                            text={
                              n() === 1
                                ? t('studio.layout.1')
                                : n() === 2
                                  ? t('studio.layout.2')
                                  : t('studio.layout.4')
                            }
                            active={s.layout() === n()}
                            on={() => s.arrange(n())}
                          />
                        )}
                      </Each>
                    </View>
                  </If>
                  <Action
                    size="xs"
                    text={t('studio.inspector')}
                    id="toggle-inspector"
                    icon="panelRight"
                    active={inspector()}
                    disabled={!s.focused()}
                    on={toggleInspector}
                  />
                </View>

                <If
                  when={s.visible().length}
                  else={
                    <View
                      style={{
                        flex: 1,
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 12,
                        padding: 24,
                      }}
                    >
                      <View
                        style={{
                          width: 44,
                          height: 44,
                          borderRadius: 12,
                          borderCurve: 'continuous',
                          backgroundColor: colors().subtle,
                          borderWidth: 1,
                          borderColor: colors().line,
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        <Icon name="studio" size={20} color={colors().jade} />
                      </View>
                      <Text
                        style={{
                          fontSize: 18,
                          fontWeight: 600,
                          color: colors().ink,
                          fontSmoothing: 'antialiased',
                        }}
                      >
                        {s.launching() ? t('studio.startingSession') : t('studio.openWorkspace')}
                      </Text>
                      <Text style={{ fontSize: 13, color: colors().secondary }}>
                        {t('studio.emptyHint')}
                      </Text>
                    </View>
                  }
                >
                  <View style={{ flex: 1, minHeight: 0, padding: s.layout() === 1 ? 0 : 4 }}>
                    <ResizablePanelGroup
                      axis="vertical"
                      handleAccessibilityLabel="Resize rows"
                      handleStyle={{ height: s.layout() === 1 ? 0 : 1, backgroundColor: colors().line }}
                      style={{ flex: 1, minHeight: 0 }}
                    >
                      <ResizablePanel minSize={165}>
                        <Split s={s} child={child} start={0} />
                      </ResizablePanel>
                      <ResizablePanel minSize={165} visible={s.visible().length > 2}>
                        <Split s={s} child={child} start={2} />
                      </ResizablePanel>
                    </ResizablePanelGroup>
                  </View>
                </If>
              </View>
            }
          >
            <SessionSidebar
              s={s}
              open={open}
              child={child}
              compact
              hide={() => drawer.set(false)}
            />
          </If>
        </ResizablePanel>
        <ResizablePanel
          fixed
          size={compact() ? 270 : 340}
          minSize={240}
          maxSize={540}
          visible={showRight()}
        >
          <Each of={showRight() ? [s.focused()!] : []} key={(p) => p.id}>
            {(p) => (
              <WorkspaceInspector
                studio={s}
                pane={p()}
                close={() => {
                  inspectorTouched.set(true);
                  inspector.set(false);
                }}
              />
            )}
          </Each>
        </ResizablePanel>
      </ResizablePanelGroup>
      <If when={launcher()}>
        {(v) => (
          <Launch
            s={s}
            target={v()}
            close={() => {
              launcher.set(null);
              drawer.set(false);
            }}
          />
        )}
      </If>
    </View>
  );
}
