import { effect, Scroll, signal, Text, View, type Signal } from 'nsh';
import { Input } from 'nsh/base';
import type { Workspace } from '../workspace';
import { joinPath } from '../studio';
import { inside, leaf } from '../sessions';
import { colors } from '../theme';
import { t } from '../i18n';
import type { FileEntry, NodeInfo } from '../types';
import { Action, row } from './kit';
import { Icon } from './icons';
import { monoFont } from '../design/tokens';
import { EASE_FLUID, MOTION_FAST } from '../design/motion';
import { parentDirOf, safeTestId } from '../launcher/types';

type ColumnEntryState = {
  entries: FileEntry[];
  loading: boolean;
  error?: string;
};

const CODE_EXTS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'rs', 'py', 'go', 'java', 'kt', 'swift',
  'c', 'cc', 'cpp', 'h', 'hpp', 'cs', 'rb', 'php', 'sh', 'zsh', 'bash', 'json',
  'toml', 'yaml', 'yml', 'md', 'css', 'scss', 'html', 'sql', 'xml', 'lua', 'zig',
]);

export function isCodeFileName(name: string): boolean {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return false;
  return CODE_EXTS.has(name.slice(dot + 1).toLowerCase());
}

export function friendlyRootLabel(root: string, sshHome?: string): string {
  const trimmed = root.replace(/[\\/]+$/, '');
  if (!trimmed || trimmed === '/') return '/';
  if (trimmed === '~') return '~';
  if (sshHome && normalizeDirPath(sshHome) === normalizeDirPath(trimmed)) return '~';
  if (/^\/Users\/[^/]+$/.test(trimmed) || /^\/home\/[^/]+$/.test(trimmed)) return '~';
  return leaf(trimmed) || trimmed;
}

function resolveSshTilde(path: string, sshHome?: string): string {
  const norm = normalizeDirPath(path);
  if (!sshHome) return norm;
  const home = normalizeDirPath(sshHome);
  if (!home) return norm;
  if (norm === '~') return home;
  if (norm.startsWith('~/')) return home + norm.slice(1);
  return norm;
}

export function normalizeDirPath(p: string): string {
  const s = p.trim();
  if (!s) return '';
  if (s === '/' || s === '~') return s;
  if (/^[A-Za-z]:[\\/]?$/.test(s)) return s.slice(0, 2) + '\\';
  return s.replace(/[\\/]+$/, '');
}

export function computeColumnChain(roots: string[], targetRaw: string): {
  activeRoot: string;
  columns: string[];
} {
  const target = normalizeDirPath(targetRaw);
  const cleanRoots = roots.map(normalizeDirPath).filter(Boolean);
  let activeRoot = '';
  for (const r of cleanRoots) {
    if (target && inside(r, target) && r.length > activeRoot.length) {
      activeRoot = r;
    }
  }
  if (!activeRoot) activeRoot = cleanRoots[0] ?? '';
  if (!target) {
    return { activeRoot, columns: activeRoot ? [activeRoot] : [] };
  }
  if (!activeRoot || !inside(activeRoot, target)) {
    return { activeRoot, columns: [target] };
  }
  if (target === activeRoot) {
    return { activeRoot, columns: [activeRoot] };
  }
  const sep = activeRoot.includes('\\') ? '\\' : '/';
  const rest = target
    .slice(activeRoot.length)
    .replace(/^[\\/]+/, '')
    .split(/[\\/]+/)
    .filter(Boolean);
  const columns = [activeRoot];
  let acc = activeRoot;
  for (const seg of rest) {
    acc = acc === '/' || acc.endsWith(sep) ? acc + seg : acc + sep + seg;
    columns.push(acc);
  }
  return { activeRoot, columns };
}

export function sortFileEntries(entries: FileEntry[]): FileEntry[] {
  return [...entries].sort((a, b) => {
    if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export type MillerColumnExplorerProps = {
  w: Workspace;
  nodeId: () => string;
  sshHostId?: () => string | null;
  cwd: Signal<string>;
  testID?: string;
  height?: number;
  pathInputId?: string;
  upBtnId?: string;
  newFolderBtnId?: string;
  newFolderInputId?: string;
  newFolderConfirmId?: string;
  refreshBtnId?: string;
  refreshBtnText?: string;
  chooseLocalBtnId?: string;
  showChooseLocal?: boolean;
  onSelectPath?: (path: string) => void;
};

/**
 * macOS Finder-style cascading Miller Column file explorer.
 * Replaces legacy horizontal pill stacks across WorkspacePicker, BotEditor, BotsSettingsTab, and DispatchSheet.
 */
export function MillerColumnExplorer(props: MillerColumnExplorerProps) {
  const { w, cwd } = props;
  const cache = signal<Record<string, ColumnEntryState>>({});
  const sshHomeMap = signal<Record<string, string>>({});
  const addingFolder = signal(false);
  const newFolderName = signal('');
  const statusError = signal('');
  const busy = signal(false);

  const findNode = (): NodeInfo | undefined => {
    const id = props.nodeId();
    const effective =
      w.host && w.info()?.paired_id && id === w.info()!.paired_id ? 'local' : id;
    const all = [...w.link.nodes(), ...w.local.nodes(), ...w.cloud.nodes()];
    return all.find((n) => n.node_id === id) ?? all.find((n) => n.node_id === effective);
  };

  const sshId = () => props.sshHostId?.() ?? null;
  const sshScopeKey = () => `${props.nodeId()}|${sshId() ?? ''}`;
  const resolvedSshHome = () => (sshId() ? sshHomeMap()[sshScopeKey()] : undefined);

  const roots = (): string[] => {
    const sid = sshId();
    if (sid) {
      const hosts = w.studio.allSshHosts(props.nodeId());
      const host = hosts.find((h) => h.host.id === sid)?.host;
      const home = resolvedSshHome();
      const def = resolveSshTilde(host?.default_dir || '~', home);
      const list = [def];
      if (home && !list.includes(home)) list.unshift(home);
      if (def !== '/' && !list.includes('/')) list.push('/');
      return list;
    }
    const node = findNode();
    return (node?.allowed_roots ?? []).map(normalizeDirPath).filter(Boolean);
  };

  const resolvedCwd = () =>
    sshId() ? resolveSshTilde(cwd(), resolvedSshHome()) : normalizeDirPath(cwd());

  const chain = () => computeColumnChain(roots(), resolvedCwd());
  const cacheKey = (dir: string) =>
    `${props.nodeId()}|${sshId() ?? ''}|${normalizeDirPath(dir)}`;

  const loadColumn = async (dirRaw: string, force = false) => {
    const dir = normalizeDirPath(dirRaw);
    const nid = props.nodeId();
    if (!dir || !nid) return;
    const key = cacheKey(dir);
    const prev = cache()[key];
    if (!force && prev && (prev.loading || (!prev.error && prev.entries))) return;
    cache.update((m) => ({
      ...m,
      [key]: { entries: prev?.entries ?? [], loading: true },
    }));
    try {
      const sid = sshId();
      const reply = sid
        ? await w.studio.request(nid, { op: 'sftp.list_dir', ssh_host_id: sid, path: dir })
        : await w.studio.request(nid, { op: 'local.fs_tree', path: dir });
      if (reply.op === 'sftp.entries') {
        const sorted = sortFileEntries(reply.entries);
        const resolved = normalizeDirPath(reply.path || dir);
        const scope = `${nid}|${sid ?? ''}`;
        if (resolved && resolved !== '~' && !resolved.startsWith('~/')) {
          if (dir === '~') {
            sshHomeMap.update((m) => (m[scope] === resolved ? m : { ...m, [scope]: resolved }));
          } else if (dir.startsWith('~/')) {
            const suffix = dir.slice(1);
            if (resolved.endsWith(suffix)) {
              const inferredHome = normalizeDirPath(resolved.slice(0, resolved.length - suffix.length));
              if (inferredHome) {
                sshHomeMap.update((m) =>
                  m[scope] === inferredHome ? m : { ...m, [scope]: inferredHome },
                );
              }
            }
          }
        }
        cache.update((m) => {
          const next: Record<string, ColumnEntryState> = {
            ...m,
            [key]: { entries: sorted, loading: false },
          };
          if (resolved && resolved !== dir) {
            next[`${nid}|${sid ?? ''}|${resolved}`] = { entries: sorted, loading: false };
          }
          return next;
        });
      } else if (reply.op === 'local.fs_entries') {
        const sorted = sortFileEntries(reply.entries);
        cache.update((m) => ({
          ...m,
          [key]: { entries: sorted, loading: false },
        }));
      } else {
        cache.update((m) => ({
          ...m,
          [key]: { entries: prev?.entries ?? [], loading: false },
        }));
      }
    } catch (e) {
      cache.update((m) => ({
        ...m,
        [key]: {
          entries: [],
          loading: false,
          error: e instanceof Error ? e.message : String(e),
        },
      }));
    }
  };

  effect(() => {
    const nid = props.nodeId();
    const sid = sshId();
    const cols = chain().columns;
    if (!nid || !cols.length) return;
    const snapshot = cache();
    for (const colPath of cols) {
      const key = `${nid}|${sid ?? ''}|${normalizeDirPath(colPath)}`;
      if (!snapshot[key]) {
        queueMicrotask(() => void loadColumn(colPath));
      }
    }
  });

  const selectPath = (next: string, forceReload = false) => {
    const normalized = normalizeDirPath(next);
    if (!normalized) return;
    statusError.set('');
    addingFolder.set(false);
    cwd.set(normalized);
    props.onSelectPath?.(normalized);
    void loadColumn(normalized, forceReload);
  };

  const canGoUp = (): boolean => {
    const cur = normalizeDirPath(cwd());
    if (!cur) return false;
    const up = normalizeDirPath(parentDirOf(cur));
    if (!up || up === cur) return false;
    const list = roots();
    if (!list.length) return true;
    return list.some((r) => inside(r, up));
  };

  const goUp = () => {
    if (!canGoUp()) return;
    selectPath(parentDirOf(cwd()));
  };

  const refreshActive = () => {
    statusError.set('');
    const cols = chain().columns;
    if (!cols.length && cwd().trim()) {
      void loadColumn(cwd().trim(), true);
      return;
    }
    for (const col of cols) {
      void loadColumn(col, true);
    }
  };

  const chooseLocal = async () => {
    if (busy() || props.nodeId() !== 'local' || sshId() || !w.host) return;
    busy.set(true);
    statusError.set('');
    try {
      const picked = await w.host.chooseDirectory();
      if (!picked || props.nodeId() !== 'local') return;
      const curRoots = roots();
      if (!curRoots.some((r) => inside(r, picked))) {
        w.roots([...curRoots, picked]);
      }
      selectPath(picked, true);
    } catch (e) {
      statusError.set(e instanceof Error ? e.message : String(e));
    } finally {
      busy.set(false);
    }
  };

  const createFolder = async () => {
    const name = newFolderName().trim();
    if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
      statusError.set(t('explorer.invalidFolderName'));
      return;
    }
    const base = normalizeDirPath(cwd()) || chain().activeRoot;
    if (!base) return;
    const targetPath = joinPath(base, name);
    const nid = props.nodeId();
    const sid = sshId();
    busy.set(true);
    statusError.set('');
    try {
      if (sid) {
        await w.studio.request(nid, { op: 'sftp.mkdir', ssh_host_id: sid, path: targetPath });
      } else {
        await w.studio.request(nid, { op: 'local.mkdir', path: targetPath });
      }
      addingFolder.set(false);
      newFolderName.set('');
      await loadColumn(base, true);
      selectPath(targetPath, true);
    } catch (e) {
      statusError.set(e instanceof Error ? e.message : String(e));
    } finally {
      busy.set(false);
    }
  };

  const activeColStats = () => {
    const cols = chain().columns;
    const last = cols[cols.length - 1];
    if (!last) return '';
    const state = cache()[cacheKey(last)];
    if (!state) return '';
    if (state.loading) return t('common.loading');
    const dirs = state.entries.filter((e) => e.is_dir).length;
    const files = state.entries.length - dirs;
    return t('explorer.itemStats', { dirs, files });
  };

  return (
    <View
      testID={props.testID ?? 'miller-explorer'}
      style={{
        borderRadius: 10,
        borderCurve: 'continuous',
        borderWidth: 1,
        borderColor: colors().lineStrong,
        backgroundColor: colors().canvas,
        overflow: 'hidden',
      }}
    >
      {/* Top Integrated Address & Action Bar (34px) */}
      <View
        style={{
          ...row,
          height: 34,
          paddingHorizontal: 8,
          gap: 5,
          backgroundColor: colors().subtle,
          borderBottomWidth: 1,
          borderColor: colors().line,
        }}
      >
        <Icon name="folder" size={13} color={colors().secondary} />
        <Input
          testID={props.pathInputId ?? 'miller-path-input'}
          placeholder={t('explorer.pathPlaceholder')}
          value={cwd()}
          onChange={(e) => {
            cwd.set(e.value);
            statusError.set('');
          }}
          onSubmit={() => {
            const val = cwd().trim();
            if (val) selectPath(val, true);
          }}
          style={{
            flex: 1,
            minWidth: 0,
            height: 26,
            paddingHorizontal: 4,
            fontFamily: monoFont(),
            fontSize: 11.5,
            color: colors().ink,
            placeholderColor: colors().muted,
          }}
        />
        <Action
          size="xs"
          compact
          variant="ghost"
          icon="arrowUp"
          id={props.upBtnId ?? 'miller-up-btn'}
          text={t('launcher.upDir')}
          disabled={!canGoUp() || busy()}
          on={goUp}
        />
        <Action
          size="xs"
          compact
          variant="ghost"
          icon="folderPlus"
          id={props.newFolderBtnId ?? 'miller-new-folder-btn'}
          text={t('launcher.newFolder')}
          disabled={(!cwd().trim() && !chain().activeRoot) || busy()}
          on={() => {
            addingFolder.set(true);
            newFolderName.set('');
            statusError.set('');
          }}
        />
        <Action
          size="xs"
          compact={!props.refreshBtnText}
          variant="ghost"
          icon="refresh"
          id={props.refreshBtnId ?? 'miller-refresh-btn'}
          text={props.refreshBtnText ?? t('common.refresh')}
          disabled={!cwd().trim() || busy()}
          on={refreshActive}
        />
        <If
          when={
            props.showChooseLocal !== false &&
            props.nodeId() === 'local' &&
            !sshId() &&
            !!w.host
          }
        >
          <Action
            size="xs"
            variant="subtle"
            icon="folderOpen"
            id={props.chooseLocalBtnId ?? 'miller-choose-local-btn'}
            text={t('explorer.systemFinder')}
            disabled={busy()}
            on={() => void chooseLocal()}
          />
        </If>
      </View>

      {/* Main Cascading Miller Columns Body */}
      <View
        style={{
          height: props.height ?? 242,
          flexDirection: 'row',
          minWidth: 0,
          backgroundColor: colors().canvas,
        }}
      >
        {/* Column 0: Locations / Allowed Roots Rail (146px) */}
        <View
          testID="miller-col-locations"
          style={{
            width: 146,
            flexShrink: 0,
            borderRightWidth: 1,
            borderColor: colors().line,
            backgroundColor: colors().sidebar,
            minHeight: 0,
          }}
        >
          <View
            style={{
              height: 24,
              paddingHorizontal: 9,
              justifyContent: 'center',
              borderBottomWidth: 1,
              borderColor: colors().line,
            }}
          >
            <Text style={{ fontSize: 10, fontWeight: 600, color: colors().muted }}>
              {t('explorer.locations')}
            </Text>
          </View>
          <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ padding: 5, gap: 2 }}>
            <If
              when={roots().length > 0}
              else={
                <Text style={{ fontSize: 11, color: colors().muted, padding: 6 }}>
                  {t('picker.allowRootFirst')}
                </Text>
              }
            >
              <Each of={roots()} key={(r) => r}>
                {(root) => {
                  const isActive = () => chain().activeRoot === root();
                  return (
                    <View
                      role="button"
                      testID={'miller-root-' + safeTestId(root())}
                      accessibilityLabel={root()}
                      onPress={() => selectPath(root(), true)}
                      hoverStyle={{
                        backgroundColor: isActive() ? colors().activeRow : colors().hover,
                      }}
                      style={{
                        ...row,
                        height: 28,
                        paddingHorizontal: 7,
                        gap: 6,
                        borderRadius: 6,
                        borderCurve: 'continuous',
                        backgroundColor: isActive() ? colors().activeRow : 'transparent',
                        cursor: 'pointer',
                        transitionProperty: 'colors',
                        transitionDuration: MOTION_FAST,
                        transitionTimingFunction: EASE_FLUID,
                      }}
                    >
                      <Icon
                        name={sshId() ? 'server' : 'folder'}
                        size={12.5}
                        color={isActive() ? colors().ink : colors().muted}
                      />
                      <Text
                        style={{
                          flex: 1,
                          fontSize: 12,
                          fontWeight: isActive() ? 600 : 400,
                          color: isActive() ? colors().ink : colors().secondary,
                          numberOfLines: 1,
                        }}
                      >
                        {friendlyRootLabel(root(), resolvedSshHome())}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </If>
          </Scroll>
        </View>

        {/* Columns 1..N: Cascading Subdirectory Panes */}
        <Scroll
          horizontal
          style={{ flex: 1, minWidth: 0, minHeight: 0 }}
          contentStyle={{ flexDirection: 'row', minHeight: '100%' }}
        >
          <If
            when={chain().columns.length > 0}
            else={
              <View
                style={{
                  width: 240,
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: 16,
                }}
              >
                <Text style={{ fontSize: 12, color: colors().muted, textAlign: 'center' }}>
                  {t('picker.allowRootFirst')}
                </Text>
              </View>
            }
          >
            <Each of={chain().columns} key={(col) => col}>
              {(colPath, idx) => {
                const isLastCol = () => idx() === chain().columns.length - 1;
                const nextColPath = () => chain().columns[idx() + 1] ?? '';
                const colState = () => cache()[cacheKey(colPath())];
                const entries = () => colState()?.entries ?? [];
                const dirs = () => entries().filter((e) => e.is_dir);
                const files = () => entries().filter((e) => !e.is_dir);

                return (
                  <View
                    testID={'miller-col-' + idx()}
                    style={{
                      width: 180,
                      flexShrink: 0,
                      borderRightWidth: 1,
                      borderColor: colors().line,
                      minHeight: 0,
                    }}
                  >
                    <View
                      style={{
                        height: 24,
                        paddingHorizontal: 8,
                        justifyContent: 'center',
                        borderBottomWidth: 1,
                        borderColor: colors().line,
                        backgroundColor: colors().subtle,
                      }}
                    >
                      <Text
                        style={{
                          fontFamily: monoFont(),
                          fontSize: 10.5,
                          color: colors().muted,
                          numberOfLines: 1,
                        }}
                      >
                        {friendlyRootLabel(colPath(), resolvedSshHome())}
                      </Text>
                    </View>
                    <Scroll
                      style={{ flex: 1, minHeight: 0 }}
                      contentStyle={{ padding: 5, gap: 1 }}
                    >
                      <If when={addingFolder() && isLastCol()}>
                        <View
                          testID="miller-new-folder-row"
                          style={{
                            ...row,
                            paddingHorizontal: 6,
                            paddingVertical: 4,
                            gap: 4,
                            borderRadius: 6,
                            borderWidth: 1,
                            borderColor: colors().lineStrong,
                            backgroundColor: colors().subtle,
                            marginBottom: 4,
                          }}
                        >
                          <Input
                            testID={props.newFolderInputId ?? 'miller-new-folder-input'}
                            autoFocus
                            placeholder={t('picker.newFolder')}
                            value={newFolderName()}
                            onChange={(e) => newFolderName.set(e.value)}
                            onSubmit={() => void createFolder()}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') {
                                addingFolder.set(false);
                                newFolderName.set('');
                              }
                            }}
                            style={{
                              flex: 1,
                              minWidth: 0,
                              height: 22,
                              fontFamily: monoFont(),
                              fontSize: 11.5,
                              color: colors().ink,
                              placeholderColor: colors().muted,
                            }}
                          />
                          <Action
                            size="xs"
                            primary
                            id={props.newFolderConfirmId ?? 'miller-new-folder-confirm'}
                            text={t('launcher.createFolder')}
                            on={() => void createFolder()}
                          />
                        </View>
                      </If>

                      <If when={colState()?.loading && !entries().length}>
                        <Text style={{ fontSize: 11.5, color: colors().muted, padding: 8 }}>
                          {t('common.loading')}
                        </Text>
                      </If>

                      <If when={colState()?.error}>
                        {(err) => (
                          <Text style={{ fontSize: 11, color: colors().danger, padding: 6 }}>
                            {err()}
                          </Text>
                        )}
                      </If>

                      {/* Directories first */}
                      <Each of={dirs()} key={(d) => d.name}>
                        {(entry) => {
                          const full = () => normalizeDirPath(joinPath(colPath(), entry().name));
                          const active = () =>
                            normalizeDirPath(nextColPath()) === full() ||
                            normalizeDirPath(cwd()) === full();
                          return (
                            <View
                              role="button"
                              testID={`miller-dir-${idx()}-${safeTestId(entry().name)}`}
                              accessibilityLabel={entry().name}
                              onPress={() => selectPath(full(), true)}
                              hoverStyle={{
                                backgroundColor: active() ? colors().activeRow : colors().hover,
                              }}
                              style={{
                                ...row,
                                height: 26,
                                paddingHorizontal: 7,
                                gap: 6,
                                borderRadius: 6,
                                borderCurve: 'continuous',
                                backgroundColor: active() ? colors().activeRow : 'transparent',
                                cursor: 'pointer',
                              }}
                            >
                              <Icon
                                name="folder"
                                size={12.5}
                                color={active() ? colors().ink : colors().secondary}
                              />
                              <Text
                                style={{
                                  flex: 1,
                                  fontSize: 12,
                                  fontWeight: active() ? 600 : 400,
                                  color: active() ? colors().ink : colors().secondary,
                                  numberOfLines: 1,
                                }}
                              >
                                {entry().name}
                              </Text>
                              <Icon name="chevronRight" size={11} color={colors().muted} />
                            </View>
                          );
                        }}
                      </Each>

                      {/* Read-only file preview rows */}
                      <Each of={files()} key={(f) => f.name}>
                        {(entry) => (
                          <View
                            testID={`miller-file-${idx()}-${safeTestId(entry().name)}`}
                            style={{
                              ...row,
                              height: 24,
                              paddingHorizontal: 7,
                              gap: 6,
                              opacity: 0.55,
                            }}
                          >
                            <Icon
                              name={isCodeFileName(entry().name) ? 'code' : 'file'}
                              size={12}
                              color={colors().muted}
                            />
                            <Text
                              style={{
                                flex: 1,
                                fontSize: 11.5,
                                color: colors().muted,
                                numberOfLines: 1,
                              }}
                            >
                              {entry().name}
                            </Text>
                          </View>
                        )}
                      </Each>

                      <If
                        when={
                          !colState()?.loading &&
                          !colState()?.error &&
                          entries().length === 0 &&
                          !addingFolder()
                        }
                      >
                        <Text style={{ fontSize: 11.5, color: colors().muted, padding: 8 }}>
                          {t('explorer.emptyColumn')}
                        </Text>
                      </If>
                    </Scroll>
                  </View>
                );
              }}
            </Each>
          </If>
        </Scroll>
      </View>

      {/* Bottom Status Bar (26px) */}
      <View
        style={{
          ...row,
          height: 26,
          paddingHorizontal: 10,
          gap: 8,
          backgroundColor: colors().subtle,
          borderTopWidth: 1,
          borderColor: colors().line,
        }}
      >
        <Text
          testID="miller-selected-status"
          style={{
            flex: 1,
            fontFamily: monoFont(),
            fontSize: 11,
            color: statusError() ? colors().danger : colors().secondary,
            numberOfLines: 1,
          }}
        >
          {statusError() ||
            (cwd().trim()
              ? t('picker.selected', { path: cwd().trim() })
              : t('picker.allowRootFirst'))}
        </Text>
        <If when={activeColStats()}>
          <Text
            style={{
              fontSize: 10.5,
              fontVariant: ['tabular-nums'],
              color: colors().muted,
              flexShrink: 0,
            }}
          >
            {activeColStats()}
          </Text>
        </If>
      </View>
    </View>
  );
}
