import { Scroll, signal, Text, View, type Signal } from 'nsh';
import { ContextMenu, Input } from 'nsh/base';
import { colors } from '../theme';
import { t } from '../i18n';
import { joinPath, type Pane, type Studio } from '../studio';
import { leaf } from '../sessions';
import { Icon } from '../components/icons';
import { Action, card, row } from '../components/kit';
import type { FileEntry } from '../types';
import {
  DIMMED_DIRS,
  fileIconColor,
  isBinaryPath,
  sha256Hex,
  sortFileEntries,
  type TreeRow,
} from './helpers';
import { FileEditorPane } from './FileEditorPane';

export function FilesTreePane(props: {
  studio: Studio;
  pane: Pane;
  externalOpenFile?: Signal<string>;
}) {
  const { studio: s, pane: p } = props;
  const isSsh = () => !!p.sshHostId;

  const rootDir = signal(p.cwd),
    treeMap = signal<Record<string, FileEntry[]>>({}),
    expandedDirs = signal<Record<string, boolean>>({}),
    creating = signal<{ kind: 'file' | 'folder'; parentDir: string } | null>(null),
    pendingDelete = signal<{ path: string; name: string; parentDir: string } | null>(null),
    renamingTarget = signal<{ path: string; parentDir: string } | null>(null),
    selectedPath = signal(''),
    selectedBinary = signal(false),
    editorText = signal(''),
    expectedSha = signal<string | null>(null),
    dirty = signal(false),
    saving = signal(false),
    newName = signal(''),
    renameTo = signal(''),
    statusMsg = signal('');

  let disposed = false;

  const loadTreeDir = (dirPath: string, isRoot = false) => {
    const req = p.sshHostId
      ? { op: 'sftp.list_dir', ssh_host_id: p.sshHostId, path: dirPath }
      : { op: 'local.fs_tree', path: dirPath };
    void s
      .request(p.node, req)
      .then((r) => {
        if (disposed) return;
        if (r.op === 'sftp.entries') {
          const key = isRoot && r.path ? r.path : dirPath;
          if (isRoot && r.path) rootDir.set(r.path);
          treeMap.set({ ...treeMap(), [key]: sortFileEntries(r.entries) });
        } else if (r.op === 'local.fs_entries') {
          treeMap.set({ ...treeMap(), [dirPath]: sortFileEntries(r.entries) });
        }
      })
      .catch(s.fail);
  };

  const openFile = (path: string) => {
    statusMsg.set('');
    renamingTarget.set(null);
    pendingDelete.set(null);
    creating.set(null);
    if (isBinaryPath(path)) {
      selectedPath.set(path);
      selectedBinary.set(true);
      editorText.set('');
      dirty.set(false);
      expectedSha.set(null);
      return;
    }
    const req = p.sshHostId
      ? { op: 'sftp.read_file', ssh_host_id: p.sshHostId, path, max_bytes: 262144 }
      : { op: 'local.fs_read', path, max_bytes: 262144 };
    void s
      .request(p.node, req)
      .then(async (r) => {
        if (disposed || r.op !== 'local.fs_content') return;
        selectedPath.set(path);
        if (r.content.includes('\0')) {
          selectedBinary.set(true);
          editorText.set('');
          dirty.set(false);
          expectedSha.set(null);
          return;
        }
        selectedBinary.set(false);
        editorText.set(r.content);
        dirty.set(false);
        expectedSha.set(r.truncated ? null : await sha256Hex(r.content));
      })
      .catch(s.fail);
  };

  queueMicrotask(() => {
    if (disposed) return;
    loadTreeDir(rootDir(), true);
    const pending = props.externalOpenFile?.();
    if (pending) {
      props.externalOpenFile?.set('');
      openFile(pending);
    }
  });

  const toggleDir = (dirPath: string) => {
    const cur = expandedDirs();
    const next = !cur[dirPath];
    expandedDirs.set({ ...cur, [dirPath]: next });
    if (next && !treeMap()[dirPath]) loadTreeDir(dirPath);
  };

  const refreshFileTree = () => {
    const root = rootDir();
    loadTreeDir(root, true);
    const exp = expandedDirs();
    for (const dirPath of Object.keys(exp)) {
      if (exp[dirPath] && dirPath !== root) loadTreeDir(dirPath);
    }
  };

  const visibleTreeRows = (): TreeRow[] => {
    const map = treeMap();
    const exp = expandedDirs();
    const rows: TreeRow[] = [];
    const walk = (dirPath: string, depth: number) => {
      if (depth > 12) return;
      const list = map[dirPath];
      if (!list) return;
      for (const entry of list) {
        const fullPath = joinPath(dirPath, entry.name);
        const expanded = entry.is_dir && !!exp[fullPath];
        rows.push({ entry, fullPath, parentDir: dirPath, depth, expanded });
        if (expanded) walk(fullPath, depth + 1);
      }
    };
    walk(rootDir(), 0);
    return rows;
  };

  const saveFile = () => {
    const path = selectedPath();
    if (!path || saving() || selectedBinary()) return;
    saving.set(true);
    statusMsg.set('');
    const req = p.sshHostId
      ? { op: 'sftp.write_file', ssh_host_id: p.sshHostId, path, content: editorText() }
      : { op: 'local.fs_save', path, content: editorText(), expected_sha256: expectedSha() };
    void s
      .request(p.node, req)
      .then((r) => {
        if (r.op === 'local.fs_saved') {
          expectedSha.set(r.sha256);
          dirty.set(false);
          statusMsg.set(t('inspector.saved'));
          if (p.sshHostId) {
            s.w.pushNotification({
              kind: 'sftp',
              title: t('notice.sftpSaved', { name: leaf(path) }),
              detail: `ssh://${s.sshHostLabel(p.node, p.sshHostId)}:${path}`,
              tone: 'success',
              paneId: p.id,
            });
          }
          s.refreshGit(p);
        }
      })
      .catch(s.fail)
      .finally(() => saving.set(false));
  };

  const startCreate = (kind: 'file' | 'folder', parentDir = rootDir()) => {
    pendingDelete.set(null);
    renamingTarget.set(null);
    if (parentDir !== rootDir() && !expandedDirs()[parentDir]) {
      expandedDirs.set({ ...expandedDirs(), [parentDir]: true });
      if (!treeMap()[parentDir]) loadTreeDir(parentDir);
    }
    creating.set({ kind, parentDir });
    newName.set('');
  };

  const submitCreate = () => {
    const target = creating();
    const name = newName().trim();
    if (!target || !name) return;
    const path = joinPath(target.parentDir, name);
    if (target.kind === 'file') {
      const req = p.sshHostId
        ? { op: 'sftp.write_file', ssh_host_id: p.sshHostId, path, content: '' }
        : { op: 'local.fs_save', path, content: '', expected_sha256: 'absent' };
      void s
        .request(p.node, req)
        .then((r) => {
          if (r.op === 'local.fs_saved') {
            creating.set(null);
            newName.set('');
            loadTreeDir(target.parentDir, target.parentDir === rootDir());
            selectedPath.set(path);
            selectedBinary.set(false);
            editorText.set('');
            expectedSha.set(r.sha256);
            dirty.set(false);
            s.refreshGit(p);
          }
        })
        .catch(s.fail);
    } else {
      const req = p.sshHostId
        ? { op: 'sftp.mkdir', ssh_host_id: p.sshHostId, path }
        : { op: 'local.mkdir', path };
      void s
        .request(p.node, req)
        .then(() => {
          creating.set(null);
          newName.set('');
          loadTreeDir(target.parentDir, target.parentDir === rootDir());
        })
        .catch(s.fail);
    }
  };

  const startRename = (path: string, parentDir: string) => {
    creating.set(null);
    pendingDelete.set(null);
    renameTo.set(leaf(path));
    renamingTarget.set({ path, parentDir });
  };

  const doRename = () => {
    const target = renamingTarget();
    const name = renameTo().trim();
    if (!target || !name) return;
    const to = joinPath(target.parentDir, name);
    const req = p.sshHostId
      ? { op: 'sftp.rename', ssh_host_id: p.sshHostId, from_path: target.path, to_path: to }
      : { op: 'local.fs_rename', from_path: target.path, to_path: to };
    void s
      .request(p.node, req)
      .then(() => {
        if (selectedPath() === target.path) selectedPath.set(to);
        renamingTarget.set(null);
        renameTo.set('');
        loadTreeDir(target.parentDir, target.parentDir === rootDir());
        s.refreshGit(p);
      })
      .catch(s.fail);
  };

  const confirmDelete = () => {
    const pending = pendingDelete();
    if (!pending) return;
    const req = p.sshHostId
      ? { op: 'sftp.remove', ssh_host_id: p.sshHostId, path: pending.path }
      : { op: 'local.fs_delete', path: pending.path };
    void s
      .request(p.node, req)
      .then(() => {
        if (
          selectedPath() === pending.path ||
          selectedPath().startsWith(pending.path + '/') ||
          selectedPath().startsWith(pending.path + '\\')
        ) {
          selectedPath.set('');
          selectedBinary.set(false);
          editorText.set('');
          expectedSha.set(null);
        }
        pendingDelete.set(null);
        loadTreeDir(pending.parentDir, pending.parentDir === rootDir());
        s.refreshGit(p);
      })
      .catch(s.fail);
  };

  return (
    <If
      when={selectedPath()}
      else={
        <View testID="inspector-file-tree" style={{ flex: 1, minHeight: 0, gap: 4 }}>
          <View
            style={{
              ...row,
              height: 26,
              paddingHorizontal: 4,
              gap: 2,
              borderBottomWidth: 1,
              borderColor: colors().line,
            }}
          >
            <Text
              style={{
                flex: 1,
                fontSize: 11,
                fontWeight: 700,
                letterSpacing: 0.4,
                color: colors().secondary,
                numberOfLines: 1,
              }}
            >
              {leaf(rootDir()).toUpperCase()}
            </Text>
            <Action size="xs" variant="ghost" compact icon="filePlus" id="+ File" text={t('inspector.addFile')} on={() => startCreate('file', rootDir())} />
            <Action size="xs" variant="ghost" compact icon="folderPlus" id="+ Folder" text={t('inspector.addFolder')} on={() => startCreate('folder', rootDir())} />
            <Action size="xs" variant="ghost" compact icon="minimize" id="collapse-all-files" text={t('inspector.collapseAll')} on={() => expandedDirs.set({})} />
            <Action size="xs" variant="ghost" compact icon="refresh" id="Refresh files" text={t('inspector.refreshFiles')} on={refreshFileTree} />
          </View>

          <If when={creating()}>
            <View testID="inspector-create-bar" style={{ ...row, gap: 4, paddingHorizontal: 4, paddingVertical: 3, borderRadius: 7, backgroundColor: colors().card, borderWidth: 1, borderColor: colors().lineStrong }}>
              <Icon name={creating()?.kind === 'folder' ? 'folderPlus' : 'filePlus'} size={13} color={colors().jade} />
              <Input
                testID="inspector-new-name"
                autoFocus
                placeholder={creating()?.kind === 'folder' ? t('inspector.newFolderInline') : t('inspector.newFileInline')}
                value={newName()}
                onChange={(e) => newName.set(e.value)}
                onSubmit={submitCreate}
                style={{ flex: 1, height: 24, fontSize: 12, paddingHorizontal: 6, borderRadius: 5, color: colors().ink, placeholderColor: colors().muted, backgroundColor: colors().subtle }}
              />
              <Action size="xs" primary compact icon="check" id="confirm-create-entry" text={t('common.save')} on={submitCreate} />
              <Action size="xs" variant="ghost" compact icon="close" id="cancel-create-entry" text={t('common.cancel')} on={() => { creating.set(null); newName.set(''); }} />
            </View>
          </If>

          <If when={renamingTarget()}>
            <View style={{ ...row, gap: 4, paddingHorizontal: 4, paddingVertical: 3, borderRadius: 7, backgroundColor: colors().card, borderWidth: 1, borderColor: colors().lineStrong }}>
              <Input
                testID="inspector-rename-input"
                autoFocus
                value={renameTo()}
                onChange={(e) => renameTo.set(e.value)}
                onSubmit={doRename}
                style={{ flex: 1, height: 24, fontSize: 12, paddingHorizontal: 6, borderRadius: 5, color: colors().ink, backgroundColor: colors().subtle }}
              />
              <Action size="xs" primary id="Apply rename" text={t('inspector.applyRename')} on={doRename} />
              <Action size="xs" variant="ghost" compact icon="close" id="cancel-rename" text={t('common.cancel')} on={() => { renamingTarget.set(null); renameTo.set(''); }} />
            </View>
          </If>

          <If when={pendingDelete()}>
            <View testID="confirm-delete-bar" style={{ ...row, gap: 6, paddingHorizontal: 8, paddingVertical: 6, borderRadius: 8, backgroundColor: colors().dangerSoft, borderWidth: 1, borderColor: colors().danger }}>
              <Text style={{ flex: 1, fontSize: 11.5, fontWeight: 500, color: colors().ink, numberOfLines: 1 }}>
                {t('inspector.confirmDeleteTitle', { name: pendingDelete()?.name ?? '' })}
              </Text>
              <Action size="xs" variant="ghost" id="Cancel delete" text={t('common.cancel')} on={() => pendingDelete.set(null)} />
              <Action size="xs" danger id="Confirm delete" text={t('inspector.confirmDeleteBtn')} on={confirmDelete} />
            </View>
          </If>

          <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ paddingVertical: 2 }}>
            <If when={visibleTreeRows().length > 0} else={<Text style={{ fontSize: 11.5, color: colors().muted, padding: 10 }}>{t('inspector.emptyDir')}</Text>}>
              <Each of={visibleTreeRows()} key={(r) => r.fullPath}>
                {(item) => {
                  const rowMenuOpen = signal(false);
                  const isDimmed = () => item().entry.is_dir && DIMMED_DIRS.has(item().entry.name);
                  return (
                    <ContextMenu
                      open={rowMenuOpen()}
                      onOpenChange={(e) => rowMenuOpen.set(e.open)}
                      popupStyle={{ ...card, padding: 5, gap: 2, width: 176, borderColor: colors().lineStrong, boxShadow: colors().shadowMd }}
                      trigger={
                        <View
                          role="button"
                          testID={'tree-row-' + item().entry.name}
                          accessibilityLabel={item().entry.name}
                          onPress={() => {
                            const cur = item();
                            if (cur.entry.is_dir) toggleDir(cur.fullPath);
                            else openFile(cur.fullPath);
                          }}
                          hoverStyle={{ backgroundColor: colors().hover }}
                          style={{ ...row, position: 'relative', height: 24, paddingLeft: 8 + item().depth * 13, paddingRight: 8, gap: 5, borderRadius: 5, cursor: 'pointer' }}
                        >
                          <If when={item().depth > 0}>
                            <Each of={Array.from({ length: item().depth }, (_, idx) => idx)} key={(idx) => String(idx)}>
                              {(idx) => <View style={{ position: 'absolute', top: 0, bottom: 0, left: 13 + idx() * 13, width: 1, backgroundColor: colors().line }} />}
                            </Each>
                          </If>
                          <If when={item().entry.is_dir} else={<View style={{ width: 11 }} />}>
                            <Icon name={item().expanded ? 'chevronDown' : 'chevronRight'} size={11} color={colors().muted} />
                          </If>
                          <Icon
                            name={item().entry.is_dir ? (item().expanded ? 'folderOpen' : 'folder') : 'fileText'}
                            size={13}
                            color={item().entry.is_dir ? (isDimmed() ? colors().muted : colors().secondary) : fileIconColor(item().entry.name)}
                          />
                          <Text style={{ flex: 1, fontSize: 12.5, fontWeight: item().entry.is_dir ? 500 : 400, color: isDimmed() ? colors().muted : colors().ink, numberOfLines: 1 }}>
                            {item().entry.name}
                          </Text>
                        </View>
                      }
                    >
                      <If
                        when={item().entry.is_dir}
                        else={<Action size="xs" icon="fileText" text={t('git.openFile')} on={() => { rowMenuOpen.set(false); openFile(item().fullPath); }} />}
                      >
                        <Action size="xs" icon="filePlus" text={t('inspector.addFile')} on={() => { rowMenuOpen.set(false); startCreate('file', item().fullPath); }} />
                        <Action size="xs" icon="folderPlus" text={t('inspector.addFolder')} on={() => { rowMenuOpen.set(false); startCreate('folder', item().fullPath); }} />
                      </If>
                      <Action size="xs" icon="edit" text={t('inspector.renameFile')} on={() => { rowMenuOpen.set(false); startRename(item().fullPath, item().parentDir); }} />
                      <If when={!isSsh()}>
                        <Action size="xs" icon="folder" text={t('inspector.revealInFinder')} on={() => { rowMenuOpen.set(false); s.openApp(p, 'finder'); }} />
                      </If>
                      <If when={item().entry.name !== '.git'}>
                        <View style={{ height: 1, backgroundColor: colors().line, marginVertical: 2 }} />
                        <Action
                          size="xs"
                          danger
                          icon="trash"
                          id={'Delete ' + item().entry.name}
                          text={t('inspector.deleteEntry', { name: item().entry.name })}
                          on={() => {
                            rowMenuOpen.set(false);
                            pendingDelete.set({ path: item().fullPath, name: item().entry.name, parentDir: item().parentDir });
                          }}
                        />
                      </If>
                    </ContextMenu>
                  );
                }}
              </Each>
            </If>
          </Scroll>
        </View>
      }
    >
      <FileEditorPane
        selectedPath={selectedPath}
        selectedBinary={selectedBinary}
        editorText={editorText}
        dirty={dirty}
        saving={saving}
        statusMsg={statusMsg}
        renamingTarget={renamingTarget}
        renameTo={renameTo}
        onSave={saveFile}
        onStartRename={startRename}
        onDoRename={doRename}
      />
    </If>
  );
}
