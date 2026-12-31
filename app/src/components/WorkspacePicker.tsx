import { signal, Scroll, Text, View, type Signal } from 'nsh';
import { Action, Field, label, row, wrap, card } from './kit';
import type { Studio } from '../studio';
import { joinPath } from '../studio';
import { inside } from '../sessions';
import { colors } from '../theme';
import { t } from '../i18n';

// Choosing a directory does not launch anything. The same selection drives
// pinning, normal launches and the destination of a Bot handoff.
export function WorkspacePicker(props: { s: Studio; node: Signal<string>; cwd: Signal<string> }) {
  const { s, node, cwd } = props;
  const roots = () => s.w.nodes.find((n) => n.node_id === node())?.allowed_roots ?? [];
  const paths = () => [
    ...new Set([
      ...roots(),
      ...s.projects
        .filter((p) => p.node === node() && roots().some((r) => inside(r, p.path)))
        .map((p) => p.path),
    ]),
  ];
  const browsing = signal<{ node: string; path: string } | null>(null),
    dirs = signal<string[]>([]),
    folder = signal(''),
    error = signal(''),
    busy = signal(false);
  const guard = async (task: () => Promise<void>) => {
    if (busy()) return;
    busy.set(true);
    error.set('');
    try {
      await task();
    } catch (e) {
      error.set(String(e));
    } finally {
      busy.set(false);
    }
  };
  const read = async (path: string) => {
    const target = node(),
      previous = cwd();
    const r = await s.request(target, { op: 'local.fs_tree', path });
    if (target !== node() || previous !== cwd() || r.op !== 'local.fs_entries') return;
    cwd.set(path);
    browsing.set({ node: target, path });
    dirs.set(r.entries.filter((e) => e.is_dir).map((e) => e.name));
    folder.set('');
  };
  const up = () => {
    const path = cwd().replace(/[\\/]+$/, '');
    const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
    if (i < 0) return cwd();
    // A drive root must keep its separator: C: refers to the current directory on C.
    return path.slice(0, i === 0 || (i === 2 && path[1] === ':') ? i + 1 : i);
  };
  const choose = () =>
    guard(async () => {
      const path = await s.w.host!.chooseDirectory();
      if (!path || node() !== 'local') return;
      if (!roots().some((r) => inside(r, path))) s.w.roots([...roots(), path]);
      cwd.set(path);
      browsing.set(null);
    });
  const mkdir = () =>
    guard(async () => {
      const name = folder().trim();
      if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\'))
        throw Error('Enter a single folder name');
      const target = node(),
        path = joinPath(cwd(), name);
      await s.request(target, { op: 'local.mkdir', path });
      if (node() === target) await read(path);
    });
  return (
    <View testID="workspace-picker" style={{ gap: 8 }}>
      <Text style={label}>{t('picker.title')}</Text>
      <View style={wrap}>
        <Each of={paths()}>
          {(path) => (
            <Action
              icon="folder"
              text={path()}
              active={cwd() === path()}
              disabled={busy()}
              on={() => {
                cwd.set(path());
                browsing.set(null);
                error.set('');
              }}
            />
          )}
        </Each>
      </View>
      <If when={cwd()} else={<Text style={label}>{t('picker.allowRootFirst')}</Text>}>
        <Text style={{ color: colors().ink, fontSize: 13 }}>
          {t('picker.selected', { path: cwd() })}
        </Text>
      </If>
      <View style={wrap}>
        <Action
          id="Browse subfolders"
          text={t('picker.browseSubfolders')}
          icon="folderOpen"
          disabled={!cwd() || busy()}
          on={() => void guard(() => read(cwd()))}
        />
        <If when={node() === 'local' && s.w.host}>
          <Action
            id="Choose local folder…"
            text={t('picker.chooseLocal')}
            icon="folder"
            on={() => void choose()}
          />
        </If>
      </View>
      <If when={node() === 'local' && s.w.host}>
        <Text style={label}>{t('picker.grantHint')}</Text>
      </If>
      <If when={browsing()?.node === node() && browsing()?.path === cwd()}>
        <View style={card}>
          <Scroll style={{ maxHeight: 170 }}>
            <If when={roots().some((r) => inside(r, up())) && up() !== cwd()}>
              <Action text=".." on={() => void guard(() => read(up()))} />
            </If>
            <Each of={dirs()}>
              {(d) => (
                <Action
                  text={d()}
                  icon="folder"
                  on={() => void guard(() => read(joinPath(cwd(), d())))}
                />
              )}
            </Each>
            <If when={!dirs().length}>
              <Text style={label}>{t('picker.noSubfolders')}</Text>
            </If>
          </Scroll>
          <View style={row}>
            <View style={{ flex: 1 }}>
              <Field id="folder-name" title={t('picker.newFolder')} value={folder} submit={mkdir} />
            </View>
            <Action
              icon="plus"
              id="Create subfolder"
              text={t('picker.createSubfolder')}
              on={() => void mkdir()}
            />
          </View>
        </View>
      </If>
      <If when={error()}>
        <Text style={{ color: colors().danger }}>{error()}</Text>
      </If>
    </View>
  );
}
