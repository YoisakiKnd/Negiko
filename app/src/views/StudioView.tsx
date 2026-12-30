import { signal, View, Text } from 'nsh';
import { Input, ResizablePanelGroup, ResizablePanel } from 'nsh/base';
import { AcpAgentPane } from '../components/AcpAgentPane';
import { TerminalPane } from '../components/TerminalPane';
import { WorkspaceInspector } from '../components/WorkspaceInspector';
import { WorkspacePicker } from '../components/WorkspacePicker';
import { SessionSidebar } from '../components/SessionSidebar';
import { SessionIcon } from '../components/icons';
import { Action, Field, Flag, Sheet, label, row, wrap } from '../components/kit';
import { colors } from '../theme';
import type { Workspace } from '../workspace';
import type { Studio, Pane } from '../studio';
import { inside } from '../sessions';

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
        kind() === 'pin' ? 'Register workspace' : kind() === 'acp' ? 'Start ACP agent' : 'Start terminal'
      }
      close={close}
      notice={w.notice()}
    >
      <If when={parent}>
        <Text style={label}>{'派生子会话 · ' + parent?.title()}</Text>
        <View style={row}>
          <Action text="ACP Agent" active={kind() === 'acp'} on={() => kind.set('acp')} />
          <Action text="Terminal" active={kind() === 'pty'} on={() => kind.set('pty')} />
        </View>
      </If>
      <Text style={label}>ONLINE MACHINES</Text>
      <View style={wrap}>
        <Each of={w.nodes}>
          {(n, i) => (
            <Action
              id={'node-' + i()}
              text={n().display_name + (n().node_id === 'local' ? ' · Local' : '')}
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
          text="Isolate in new Git Worktree"
          checked={isolateWorktree()}
          set={(v) => isolateWorktree.set(v)}
        />
        <If when={isolateWorktree()}>
          <Field
            id="launch-worktree-name"
            title="Worktree name · optional"
            placeholder="feature-slug"
            value={worktreeName}
          />
        </If>
      </If>
      <If when={kind() === 'pty'}>
        <Field id="shell" value={shell} title="Shell path · blank for default" />
      </If>
      <If when={kind() === 'acp'}>
        <Text style={label}>CLI AGENT</Text>
        <View style={wrap}>
          <Each of={node()?.agents}>
            {(a) => <Action text={a()} active={agent() === a()} on={() => agent.set(a())} />}
          </Each>
        </View>
        <If when={parent}>
          <Field
            id="subagent-prompt"
            title="Task prompt (auto-run & report to parent)"
            placeholder="Optional — leave blank for interactive child session"
            value={taskPrompt}
          />
        </If>
      </If>
      <Action
        primary
        text={
          s.launching()
            ? 'Starting…'
            : kind() === 'acp'
              ? parent && taskPrompt().trim()
                ? 'Dispatch sub-agent'
                : 'Start agent'
              : kind() === 'pin'
                ? 'Pin project'
                : 'Open terminal'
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
        borderWidth: 1,
        borderRadius: 12,
        borderColor: s.layout() > 1 && s.focused() === p ? colors().accent : colors().line,
        gap: 6,
        padding: 8,
        backgroundColor: colors().card,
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
              paddingHorizontal: 10,
              paddingVertical: 6,
              minHeight: 34,
              alignItems: 'center',
            }}
          >
            <View
              role="button"
              testID="Rename session"
              accessibilityLabel="Rename session"
              onPress={() => {
                s.focus(p);
                title.set(p.title());
                editing.set(true);
              }}
              style={{ ...row, flex: 1, minWidth: 140, gap: 8 }}
            >
              <SessionIcon name={p.name} kind={p.kind} />
              <Text
                style={{
                  fontSize: 13,
                  fontWeight: 600,
                  color: colors().ink,
                  numberOfLines: 1,
                  flexShrink: 1,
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
                      ? colors().secondary
                      : colors().jade,
                }}
              />
              <Text
                style={{
                  fontSize: 12,
                  lineHeight: 16,
                  numberOfLines: 1,
                  color: p.pending.length
                    ? colors().amber
                    : p.running()
                      ? colors().jade
                      : colors().secondary,
                }}
              >
                {p.closed() || (!online() ? 'Offline' : p.status)}
              </Text>
            </View>
            <View style={{ ...row, gap: 4 }}>
              <Action text="+ Sub-session" disabled={!online()} on={() => child(p)} />
              <If when={p.closed()}>
                <Action
                  text={p.kind === 'acp' && p.externalSessionId() ? 'Resume' : 'Reopen'}
                  disabled={!online()}
                  on={() => s.reopen(p)}
                />
              </If>
              <Action
                text={p.closed() ? 'Remove' : p.kind === 'pty' ? 'Close PTY' : 'Close ACP'}
                disabled={p.closing()}
                on={() => s.end(p)}
              />
            </View>
          </View>
        }
      >
        <View style={row}>
          <Input
            testID="session-name"
            autoFocus
            value={title()}
            onChange={(e) => title.set(e.value)}
            onSubmit={save}
            style={{
              flex: 1,
              fontSize: 14,
              padding: 7,
              color: colors().ink,
              backgroundColor: colors().canvas,
              borderRadius: 7,
            }}
          />
          <Action compact text="Save title" icon="check" on={save} />
          <Action compact text="Cancel rename" icon="close" on={() => editing.set(false)} />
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
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10 }}>
          <Text style={{ color: colors().ink, fontSize: 18 }}>{p.title()}</Text>
          <Text style={label}>{p.cwd}</Text>
          <Text style={label}>Archived · Reopen starts a new session</Text>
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
  return (
    <ResizablePanelGroup
      axis="horizontal"
      handleAccessibilityLabel="Resize columns"
      handleStyle={{ width: 2, backgroundColor: colors().line }}
      style={{ flex: 1, minHeight: 0 }}
    >
      <ResizablePanel minSize={230} style={{ padding: 3 }}>
        <Slot s={props.s} child={props.child} index={props.start} />
      </ResizablePanel>
      <ResizablePanel
        minSize={230}
        visible={props.s.visible().length > props.start + 1}
        style={{ padding: 3 }}
      >
        <Slot s={props.s} child={props.child} index={props.start + 1} />
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
export function StudioView(props: { w: Workspace }) {
  const s = props.w.studio,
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
        <ResizablePanel fixed size={290} minSize={235} maxSize={480} visible={!compact()}>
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
              <View style={{ flex: 1, minHeight: 0, minWidth: 0, padding: 9, gap: 7 }}>
                <View style={{ ...wrap, gap: 4 }}>
                  <Text style={{ fontSize: 18, fontWeight: 700, color: colors().ink }}>Studio</Text>
                  <If when={compact()}>
                    <Action text="Sessions" on={() => drawer.set(true)} />
                  </If>
                  <View style={{ flex: 1 }} />
                  <Each of={[1, 2, 4] as const}>
                    {(n) => (
                      <Action
                        id={'layout-' + n()}
                        text={({ 1: 'Single', 2: 'Split', 4: 'Grid' } as const)[n()]}
                        active={s.layout() === n()}
                        on={() => s.arrange(n())}
                      />
                    )}
                  </Each>
                  <Action
                    text="Inspector"
                    id="toggle-inspector"
                    icon="code"
                    active={inspector()}
                    disabled={!s.focused()}
                    on={toggleInspector}
                  />
                </View>
                <If
                  when={s.visible().length}
                  else={
                    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
                      <Text style={{ fontSize: 21, color: colors().ink }}>
                        {s.launching() ? 'Starting session…' : 'Open a workspace'}
                      </Text>
                      <Text style={label}>
                        Start an agent or terminal, or dispatch a reply from Bot.
                      </Text>
                    </View>
                  }
                >
                  <ResizablePanelGroup
                    axis="vertical"
                    handleAccessibilityLabel="Resize rows"
                    handleStyle={{ height: 2, backgroundColor: colors().line }}
                    style={{ flex: 1, minHeight: 0 }}
                  >
                    <ResizablePanel minSize={165}>
                      <Split s={s} child={child} start={0} />
                    </ResizablePanel>
                    <ResizablePanel minSize={165} visible={s.visible().length > 2}>
                      <Split s={s} child={child} start={2} />
                    </ResizablePanel>
                  </ResizablePanelGroup>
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
          size={340}
          minSize={260}
          maxSize={560}
          visible={inspector() && !!s.focused()}
        >
          <Each of={inspector() && s.focused() ? [s.focused()!] : []} key={(p) => p.id}>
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
