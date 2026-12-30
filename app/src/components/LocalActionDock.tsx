import { colors } from '../theme';
import { signal, Scroll, View, Text } from 'nsh';
import { joinPath, type Studio, type Pane } from '../studio';
import { Action, Sheet, label, wrap } from './kit';
const editors = { cursor: 'Cursor', vscode: 'VS Code', zed: 'Zed', finder: 'Finder' };

export function LocalActionDock(props: { studio: Studio; pane: Pane }) {
  const { studio: s, pane: p } = props;
  const changes = signal(false),
    files = signal(false);
  const machine = () => s.w.nodes.find((n) => n.node_id === p.node);
  const git = () => p.git();
  const untracked = () =>
    git()?.changes.filter((c) => c.index_status === '?' || c.worktree_status === '?').length ?? 0;
  const parent = () =>
    p
      .directory()
      .slice(0, Math.max(p.cwd.length, p.directory().lastIndexOf('/'), p.directory().lastIndexOf('\\')));
  return (
    <View style={{ gap: 7, padding: 10, backgroundColor: colors().hover, borderRadius: 12 }}>
      <Text style={label}>{s.machine(p.node) + '  ·  ' + p.cwd}</Text>
      <View style={wrap}>
        <Action
          id="git-status"
          text={
            git()
              ? (git()!.branch || 'Detached') +
                ' · ' +
                (git()!.changes.length - untracked()) +
                ' changed · ' +
                untracked() +
                ' untracked'
              : p.gitError()
                ? 'Git unavailable'
                : 'Git status'
          }
          active={changes()}
          on={() => {
            s.refreshGit(p);
            changes.update((x) => !x);
          }}
        />
        <Action
          text="Files"
          on={() => {
            s.browse(p, p.cwd);
            files.set(true);
          }}
        />
        <Each of={Object.entries(editors)}>
          {(item) => <Action text={item()[1]} on={() => s.openApp(p, item()[0])} />}
        </Each>
        <Each of={machine()?.recipes}>
          {(recipe) => <Action text={'Run ' + recipe()} on={() => s.recipe(p, recipe())} />}
        </Each>
      </View>
      <If when={p.recipe()}>
        <Scroll style={{ maxHeight: 92 }}>
          <View selectable>
            <Text style={{ color: colors().ink, fontFamily: 'monospace', fontSize: 13 }}>
              {p.recipe()}
            </Text>
          </View>
        </Scroll>
      </If>
      <If when={changes()}>
        <Scroll style={{ maxHeight: 135 }} contentStyle={{ gap: 5 }}>
          <Text style={label}>{p.gitError() || 'CHANGED FILES'}</Text>
          <Each of={git()?.changes}>
            {(change) => (
              <Text style={{ color: colors().ink }}>
                {change().index_status +
                  change().worktree_status +
                  '  ' +
                  (change().original_path ? change().original_path + ' → ' : '') +
                  change().path}
              </Text>
            )}
          </Each>
          <Text style={label}>WORKTREES</Text>
          <Each of={git()?.worktrees}>
            {(path) => <Text style={{ color: colors().secondary }}>{path()}</Text>}
          </Each>
        </Scroll>
      </If>
      <If when={files()}>
        <Sheet
          title="Workspace files"
          close={() => {
            p.preview.set(null);
            files.set(false);
          }}
          notice={s.w.notice()}
        >
          <Text style={label}>{p.directory()}</Text>
          <If when={p.directory() !== p.cwd}>
            <Action text="Parent directory" on={() => s.browse(p, parent())} />
          </If>
          <Each of={p.files()}>
            {(file) => (
              <Action
                text={(file().is_dir ? '▸ ' : '') + file().name}
                on={() => {
                  const path = joinPath(p.directory(), file().name);
                  if (file().is_dir) s.browse(p, path);
                  else s.read(p, path);
                }}
              />
            )}
          </Each>
          <If when={p.preview()}>
            {(preview) => (
              <View style={{ gap: 6 }}>
                <Text style={label}>{preview().path}</Text>
                <View selectable>
                  <Text style={{ color: colors().ink, fontFamily: 'monospace', fontSize: 13 }}>
                    {preview().text}
                  </Text>
                </View>
              </View>
            )}
          </If>
        </Sheet>
      </If>
    </View>
  );
}
