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
import { parentDirOf, safeTestId, splitBreadcrumbs, type MachineOption } from './types';

export function DirectoryColumn(p: {
  selectedMachine: () => MachineOption | null;
  hasLocalHost: boolean;
  currentDir: Signal<string>;
  selectedPath: Signal<string>;
  folders: Signal<FileEntry[]>;
  loadingDir: Signal<boolean>;
  dirError: Signal<string>;
  addingFolder: Signal<boolean>;
  newFolderName: Signal<string>;
  gitCache: Signal<Record<string, GitState | null>>;
  canGoUp: (mach: MachineOption | null, dir: string) => boolean;
  canNavigateTo: (mach: MachineOption | null, dest: string) => boolean;
  gitKey: (nodeId: string, path: string) => string;
  onBrowse: (mach: MachineOption, path: string, selectOverride?: string) => void;
  onCreateFolder: () => void;
  onPickLocalFolder: () => void;
}) {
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

      <If
        when={
          p.selectedMachine() &&
          !p.selectedMachine()!.sshHost &&
          p.selectedMachine()!.node.allowed_roots.length > 1
        }
      >
        <View
          style={{
            ...wrap,
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderBottomWidth: 1,
            borderColor: colors().line,
            gap: 4,
          }}
        >
          <Each of={p.selectedMachine()!.node.allowed_roots} key={(r) => r}>
            {(root) => (
              <Action
                size="xs"
                variant="subtle"
                active={inside(root(), p.currentDir())}
                text={root()}
                on={() => {
                  const mach = p.selectedMachine();
                  if (mach) p.onBrowse(mach, root());
                }}
              />
            )}
          </Each>
        </View>
      </If>

      <View
        testID="launcher-breadcrumbs"
        style={{
          ...wrap,
          paddingHorizontal: 10,
          paddingVertical: 6,
          borderBottomWidth: 1,
          borderColor: colors().line,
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

      <Scroll
        style={{ flex: 1, minWidth: 0 }}
        contentStyle={{ width: '100%', minWidth: 0, padding: 8, gap: 2 }}
      >
        <If when={p.addingFolder()}>
          <View
            testID="launcher-new-folder-row"
            style={{
              ...row,
              paddingHorizontal: 9,
              paddingVertical: 5,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: colors().focusRing,
              backgroundColor: colors().subtle,
              gap: 6,
              marginBottom: 4,
            }}
          >
            <Icon name="folderPlus" size={14} color={colors().jade} />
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
                height: 26,
                fontFamily: monoFont(),
                fontSize: 12,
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

        <If when={p.dirError()}>
          <Text style={{ fontSize: 11.5, color: colors().danger, padding: 6 }}>{p.dirError()}</Text>
        </If>

        <If
          when={p.folders().length > 0}
          else={
            <Text style={{ fontSize: 12, color: colors().muted, padding: 12, lineHeight: 18 }}>
              {p.loadingDir() ? t('common.loading') : t('launcher.emptyDir')}
            </Text>
          }
        >
          <Each of={p.folders()} key={(entry) => entry.name}>
            {(entry) => {
              const fullPath = () => joinPath(p.currentDir(), entry().name);
              const isSelected = () => p.selectedPath() === fullPath();
              const branch = () => {
                const mach = p.selectedMachine();
                if (!mach || mach.sshHost) return null;
                return p.gitCache()[p.gitKey(mach.nodeId, fullPath())]?.branch ?? null;
              };
              return (
                <View
                  role="button"
                  testID={'launcher-folder-' + safeTestId(entry().name)}
                  accessibilityLabel={entry().name}
                  onPress={(e) => {
                    const mach = p.selectedMachine();
                    if (!mach) return;
                    if (e.clickCount >= 2) p.onBrowse(mach, fullPath());
                    else p.selectedPath.set(fullPath());
                  }}
                  hoverStyle={{ backgroundColor: colors().hover }}
                  style={{
                    ...row,
                    minHeight: 34,
                    paddingHorizontal: 9,
                    paddingVertical: 5,
                    gap: 8,
                    borderRadius: 8,
                    borderCurve: 'continuous',
                    backgroundColor: isSelected() ? colors().activeRow : 'transparent',
                    cursor: 'pointer',
                  }}
                >
                  <Icon
                    name="folder"
                    size={14}
                    color={isSelected() ? colors().ink : colors().secondary}
                  />
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 12.5,
                      fontWeight: isSelected() ? 600 : 500,
                      color: isSelected() ? colors().ink : colors().secondary,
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
                          fontSize: 10.5,
                          color: colors().agentGlow,
                        }}
                      >
                        {br()}
                      </Text>
                    )}
                  </If>
                  <View
                    role="button"
                    testID={'launcher-enter-' + safeTestId(entry().name)}
                    accessibilityLabel={'Enter ' + entry().name}
                    onPress={() => {
                      const mach = p.selectedMachine();
                      if (mach) p.onBrowse(mach, fullPath());
                    }}
                    hoverStyle={{ backgroundColor: colors().lineStrong }}
                    style={{ paddingHorizontal: 5, paddingVertical: 3, borderRadius: 4, cursor: 'pointer' }}
                  >
                    <Icon name="chevronRight" size={12} color={colors().muted} />
                  </View>
                </View>
              );
            }}
          </Each>
        </If>
      </Scroll>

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
            style={{ flex: 1, fontFamily: monoFont(), fontSize: 11, color: colors().ink, numberOfLines: 1 }}
          >
            {t('launcher.currentPath', { path: p.selectedPath() || '—' })}
          </Text>
          <If when={p.selectedMachine()?.nodeId === 'local' && p.hasLocalHost}>
            <Action size="xs" variant="subtle" id="launcher-pick-local" text={t('launcher.pickLocal')} on={p.onPickLocalFolder} />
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
