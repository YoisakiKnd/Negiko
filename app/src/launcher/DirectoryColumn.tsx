import { Scroll, Text, View, type Signal } from 'nsh';
import { Input } from 'nsh/base';
import { inside } from '../sessions';
import { joinPath } from '../studio';
import { colors } from '../theme';
import { t } from '../i18n';
import type { FileEntry, GitState } from '../types';
import { Action, row, wrap } from '../components/kit';
import { Icon } from '../components/icons';
import { monoFont } from '../design/tokens';
import {
  computeColumnChain,
  friendlyRootLabel,
  isCodeFileName,
  normalizeDirPath,
} from '../components/MillerColumnExplorer';
import { parentDirOf, safeTestId, splitBreadcrumbs, type MachineOption } from './types';

export function DirectoryColumn(p: {
  selectedMachine: () => MachineOption | null;
  hasLocalHost: boolean;
  currentDir: Signal<string>;
  selectedPath: Signal<string>;
  folders: Signal<FileEntry[]>;
  columnEntries: Signal<Record<string, FileEntry[]>>;
  loadingDir: Signal<boolean>;
  dirError: Signal<string>;
  addingFolder: Signal<boolean>;
  newFolderName: Signal<string>;
  gitCache: Signal<Record<string, GitState | null>>;
  canGoUp: (mach: MachineOption | null, dir: string) => boolean;
  canNavigateTo: (mach: MachineOption | null, dest: string) => boolean;
  gitKey: (nodeId: string, path: string) => string;
  onBrowse: (mach: MachineOption, path: string, selectOverride?: string) => void;
  onPreviewColumn: (mach: MachineOption, path: string) => void;
  onCreateFolder: () => void;
  onPickLocalFolder: () => void;
}) {
  const rootsForMachine = (): string[] => {
    const mach = p.selectedMachine();
    if (!mach) return [];
    if (mach.sshHost) {
      const def = normalizeDirPath(mach.sshHost.default_dir || '~');
      return def !== '/' ? [def, '/'] : ['/'];
    }
    return mach.node.allowed_roots.map(normalizeDirPath).filter(Boolean);
  };

  const colKey = (mach: MachineOption | null, dir: string) =>
    mach ? `${mach.key}|${normalizeDirPath(dir)}` : '';

  const millerColumns = (): { activeRoot: string; columns: string[] } => {
    const cur = normalizeDirPath(p.currentDir());
    const sel = normalizeDirPath(p.selectedPath());
    const base = computeColumnChain(rootsForMachine(), cur);
    const cols = [...base.columns];
    if (sel && cur && sel !== cur && inside(cur, sel) && !cols.includes(sel)) {
      cols.push(sel);
    }
    return { activeRoot: base.activeRoot, columns: cols };
  };

  return (
    <View
      testID="launcher-col-folders"
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        borderRightWidth: 1,
        borderColor: colors().line,
      }}
    >
      {/* Header (36px) */}
      <View
        style={{
          ...row,
          height: 36,
          paddingHorizontal: 12,
          borderBottomWidth: 1,
          borderColor: colors().line,
          gap: 6,
        }}
      >
        <Text style={{ fontSize: 10.5, fontWeight: 700, color: colors().muted }}>02</Text>
        <Text style={{ fontSize: 12, fontWeight: 600, color: colors().ink }}>
          {t('launcher.stepFolder')}
        </Text>
        <View style={{ flex: 1 }} />
        <Action
          size="xs"
          id="launcher-up-btn"
          icon="arrowUp"
          text={t('launcher.upDir')}
          disabled={!p.canGoUp(p.selectedMachine(), p.currentDir())}
          on={() => {
            const mach = p.selectedMachine();
            if (!mach || !p.canGoUp(mach, p.currentDir())) return;
            p.onBrowse(mach, parentDirOf(p.currentDir()));
          }}
        />
        <Action
          size="xs"
          id="launcher-new-folder-btn"
          icon="folderPlus"
          text={t('launcher.newFolder')}
          disabled={!p.selectedMachine()?.online}
          on={() => {
            p.addingFolder.set(true);
            p.newFolderName.set('');
          }}
        />
      </View>

      {/* Path Breadcrumbs */}
      <View
        testID="launcher-breadcrumbs"
        style={{
          ...wrap,
          paddingHorizontal: 10,
          paddingVertical: 5,
          borderBottomWidth: 1,
          borderColor: colors().line,
          backgroundColor: colors().subtle,
          gap: 2,
        }}
      >
        <Each of={splitBreadcrumbs(p.currentDir())} key={(c) => c.path}>
          {(crumb, idx) => {
            const isLast = () => idx() === splitBreadcrumbs(p.currentDir()).length - 1;
            const allowed = () => p.canNavigateTo(p.selectedMachine(), crumb().path);
            return (
              <View style={{ ...row, gap: 2 }}>
                <If
                  when={
                    idx() > 0 &&
                    !(idx() === 1 && splitBreadcrumbs(p.currentDir())[0]?.label === '/')
                  }
                >
                  <Text style={{ fontFamily: monoFont(), fontSize: 11, color: colors().muted }}>/</Text>
                </If>
                <View
                  role="button"
                  onPress={() => {
                    const mach = p.selectedMachine();
                    if (mach && allowed()) p.onBrowse(mach, crumb().path);
                  }}
                  hoverStyle={allowed() ? { backgroundColor: colors().hover } : undefined}
                  style={{
                    paddingHorizontal: 4,
                    paddingVertical: 1,
                    borderRadius: 4,
                    cursor: allowed() ? 'pointer' : 'default',
                  }}
                >
                  <Text
                    style={{
                      fontFamily: monoFont(),
                      fontSize: 11.5,
                      color: isLast() ? colors().ink : colors().muted,
                    }}
                  >
                    {crumb().label}
                  </Text>
                </View>
              </View>
            );
          }}
        </Each>
      </View>

      <If when={p.dirError()}>
        <Text style={{ fontSize: 11.5, color: colors().danger, paddingHorizontal: 10, paddingTop: 6 }}>
          {p.dirError()}
        </Text>
      </If>

      {/* Cascading Miller Columns Body */}
      <View style={{ flex: 1, minHeight: 0, minWidth: 0, flexDirection: 'row' }}>
        {/* Column 0: Locations (Allowed Roots) vertical rail */}
        <If when={rootsForMachine().length > 0}>
          <View
            testID="launcher-miller-locations"
            style={{
              width: 118,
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
                paddingHorizontal: 8,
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
              <Each of={rootsForMachine()} key={(r) => r}>
                {(root) => {
                  const active = () => millerColumns().activeRoot === root();
                  return (
                    <View
                      role="button"
                      accessibilityLabel={root()}
                      onPress={() => {
                        const mach = p.selectedMachine();
                        if (mach) p.onBrowse(mach, root());
                      }}
                      hoverStyle={{
                        backgroundColor: active() ? colors().activeRow : colors().hover,
                      }}
                      style={{
                        ...row,
                        height: 26,
                        paddingHorizontal: 6,
                        gap: 5,
                        borderRadius: 6,
                        borderCurve: 'continuous',
                        backgroundColor: active() ? colors().activeRow : 'transparent',
                        cursor: 'pointer',
                      }}
                    >
                      <Icon
                        name={p.selectedMachine()?.sshHost ? 'server' : 'folder'}
                        size={12}
                        color={active() ? colors().ink : colors().muted}
                      />
                      <Text
                        style={{
                          flex: 1,
                          fontSize: 11.5,
                          fontWeight: active() ? 600 : 400,
                          color: active() ? colors().ink : colors().secondary,
                          numberOfLines: 1,
                        }}
                      >
                        {friendlyRootLabel(root())}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </Scroll>
          </View>
        </If>

        {/* Columns 1..N: Horizontal cascading directory & file columns */}
        <Scroll
          horizontal
          style={{ flex: 1, minWidth: 0, minHeight: 0 }}
          contentStyle={{ flexDirection: 'row', minHeight: '100%' }}
        >
          <Each of={millerColumns().columns} key={(c) => c}>
            {(colPath, idx) => {
              const normCur = () => normalizeDirPath(p.currentDir());
              const normSel = () => normalizeDirPath(p.selectedPath());
              const isCurrentCol = () => normalizeDirPath(colPath()) === normCur();
              const isPreviewCol = () =>
                normalizeDirPath(colPath()) === normSel() && normSel() !== normCur();
              const nextCol = () => millerColumns().columns[idx() + 1] ?? '';
              const rawEntries = (): FileEntry[] => {
                const mach = p.selectedMachine();
                const cached = p.columnEntries()[colKey(mach, colPath())];
                if (cached) return cached;
                if (isCurrentCol()) return p.folders();
                return [];
              };
              const dirEntries = () => rawEntries().filter((e) => e.is_dir);
              const fileEntries = () => rawEntries().filter((e) => !e.is_dir);

              return (
                <View
                  testID={'launcher-miller-col-' + idx()}
                  style={{
                    width: 196,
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
                        color: isCurrentCol() ? colors().ink : colors().muted,
                        numberOfLines: 1,
                      }}
                    >
                      {friendlyRootLabel(colPath())}
                    </Text>
                  </View>
                  <Scroll
                    style={{ flex: 1, minHeight: 0 }}
                    contentStyle={{ padding: 6, gap: 2 }}
                  >
                    <If when={p.addingFolder() && isCurrentCol()}>
                      <View
                        testID="launcher-new-folder-row"
                        style={{
                          ...row,
                          paddingHorizontal: 7,
                          paddingVertical: 4,
                          borderRadius: 7,
                          borderWidth: 1,
                          borderColor: colors().focusRing,
                          backgroundColor: colors().subtle,
                          gap: 5,
                          marginBottom: 4,
                        }}
                      >
                        <Icon name="folderPlus" size={13} color={colors().secondary} />
                        <Input
                          testID="launcher-new-folder-input"
                          autoFocus
                          placeholder={t('launcher.newFolderPlaceholder')}
                          value={p.newFolderName()}
                          onChange={(e) => p.newFolderName.set(e.value)}
                          onSubmit={p.onCreateFolder}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              p.addingFolder.set(false);
                              p.newFolderName.set('');
                            }
                          }}
                          style={{
                            flex: 1,
                            minWidth: 0,
                            height: 24,
                            fontFamily: monoFont(),
                            fontSize: 11.5,
                            color: colors().ink,
                            placeholderColor: colors().muted,
                          }}
                        />
                        <Action
                          size="xs"
                          primary
                          id="launcher-create-folder-confirm"
                          text={t('launcher.createFolder')}
                          on={p.onCreateFolder}
                        />
                      </View>
                    </If>

                    <If
                      when={dirEntries().length > 0 || fileEntries().length > 0}
                      else={
                        <Text
                          style={{
                            fontSize: 11.5,
                            color: colors().muted,
                            padding: 10,
                            lineHeight: 16,
                          }}
                        >
                          {p.loadingDir() && isCurrentCol()
                            ? t('common.loading')
                            : t('launcher.emptyDir')}
                        </Text>
                      }
                    >
                      <Each of={dirEntries()} key={(entry) => entry.name}>
                        {(entry) => {
                          const fullPath = () => normalizeDirPath(joinPath(colPath(), entry().name));
                          const isHighlighted = () =>
                            normSel() === fullPath() || normalizeDirPath(nextCol()) === fullPath();
                          const branch = () => {
                            const mach = p.selectedMachine();
                            if (!mach || mach.sshHost) return null;
                            return p.gitCache()[p.gitKey(mach.nodeId, fullPath())]?.branch ?? null;
                          };
                          return (
                            <View
                              role="button"
                              testID={
                                isCurrentCol()
                                  ? 'launcher-folder-' + safeTestId(entry().name)
                                  : `launcher-col-${idx()}-folder-${safeTestId(entry().name)}`
                              }
                              accessibilityLabel={entry().name}
                              onPress={(e) => {
                                const mach = p.selectedMachine();
                                if (!mach) return;
                                if (isCurrentCol()) {
                                  if (e.clickCount >= 2) {
                                    p.onBrowse(mach, fullPath());
                                  } else {
                                    p.selectedPath.set(fullPath());
                                    p.onPreviewColumn(mach, fullPath());
                                  }
                                } else if (isPreviewCol()) {
                                  p.onBrowse(mach, colPath(), fullPath());
                                } else {
                                  p.onBrowse(mach, fullPath());
                                }
                              }}
                              hoverStyle={{
                                backgroundColor: isHighlighted()
                                  ? colors().activeRow
                                  : colors().hover,
                              }}
                              style={{
                                ...row,
                                minHeight: 30,
                                paddingHorizontal: 8,
                                paddingVertical: 4,
                                gap: 6,
                                borderRadius: 7,
                                borderCurve: 'continuous',
                                backgroundColor: isHighlighted()
                                  ? colors().activeRow
                                  : 'transparent',
                                cursor: 'pointer',
                              }}
                            >
                              <Icon
                                name="folder"
                                size={13}
                                color={isHighlighted() ? colors().ink : colors().secondary}
                              />
                              <Text
                                style={{
                                  flex: 1,
                                  fontSize: 12,
                                  fontWeight: isHighlighted() ? 600 : 500,
                                  color: isHighlighted() ? colors().ink : colors().secondary,
                                  numberOfLines: 1,
                                }}
                              >
                                {entry().name}
                              </Text>
                              <If when={branch()}>
                                {(br) => (
                                  <Text
                                    style={{
                                      fontFamily: monoFont(),
                                      fontSize: 10,
                                      color: colors().agentGlow,
                                    }}
                                  >
                                    {br()}
                                  </Text>
                                )}
                              </If>
                              <View
                                role="button"
                                testID={
                                  isCurrentCol()
                                    ? 'launcher-enter-' + safeTestId(entry().name)
                                    : undefined
                                }
                                accessibilityLabel={isCurrentCol() ? 'Enter ' + entry().name : undefined}
                                onPress={() => {
                                  const mach = p.selectedMachine();
                                  if (mach) p.onBrowse(mach, fullPath());
                                }}
                                hoverStyle={{ backgroundColor: colors().lineStrong }}
                                style={{
                                  paddingHorizontal: 4,
                                  paddingVertical: 2,
                                  borderRadius: 4,
                                  cursor: 'pointer',
                                }}
                              >
                                <Icon name="chevronRight" size={11.5} color={colors().muted} />
                              </View>
                            </View>
                          );
                        }}
                      </Each>

                      {/* Read-only file preview rows */}
                      <Each of={fileEntries()} key={(entry) => entry.name}>
                        {(entry) => (
                          <View
                            style={{
                              ...row,
                              height: 24,
                              paddingHorizontal: 8,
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
                    </If>
                  </Scroll>
                </View>
              );
            }}
          </Each>
        </Scroll>
      </View>

      {/* Footer status & system folder chooser */}
      <View
        style={{
          paddingHorizontal: 10,
          paddingVertical: 8,
          borderTopWidth: 1,
          borderColor: colors().line,
          gap: 4,
        }}
      >
        <View style={{ ...row, gap: 6 }}>
          <Text
            testID="launcher-selected-path"
            style={{
              flex: 1,
              fontFamily: monoFont(),
              fontSize: 11,
              color: colors().ink,
              numberOfLines: 1,
            }}
          >
            {t('launcher.currentPath', { path: p.selectedPath() || '—' })}
          </Text>
          <If when={p.selectedMachine()?.nodeId === 'local' && p.hasLocalHost}>
            <Action
              size="xs"
              variant="subtle"
              id="launcher-pick-local"
              text={t('launcher.pickLocal')}
              on={p.onPickLocalFolder}
            />
          </If>
        </View>
        <Text style={{ fontSize: 10.5, color: colors().muted, lineHeight: 15 }}>
          {p.selectedMachine()?.nodeId === 'local' && p.hasLocalHost
            ? t('picker.grantHint')
            : p.selectedMachine()?.group === 'cloud'
              ? t('launcher.noteCloud')
              : p.selectedMachine()?.sshHost
                ? t('launcher.noteSsh')
                : t('launcher.noteRemote')}
        </Text>
      </View>
    </View>
  );
}
