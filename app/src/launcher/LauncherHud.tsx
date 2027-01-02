import { cleanup, effect, keymap, signal, Storage, Text, View } from 'nsh';
import { inside } from '../sessions';
import { joinPath, type Studio } from '../studio';
import { colors } from '../theme';
import { t } from '../i18n';
import type { FileEntry, GitState, NativeAgentCatalogEntry } from '../types';
import { Action, row } from '../components/kit';
import { Icon } from '../components/icons';
import { ModalSurface } from '../design/ModalSurface';
import { monoFont } from '../design/tokens';
import {
  friendlyAgentLabel,
  LAUNCHER_LAST_KEY,
  type LaunchTarget,
  type MachineOption,
} from './types';
import {
  buildMachineOptions,
  canGoUpInMachine,
  canNavigateInMachine,
  pickInitialMachineKey,
} from './helpers';
import { MachineColumn } from './MachineColumn';
import { DirectoryColumn } from './DirectoryColumn';
import { HarnessColumn } from './HarnessColumn';
import {
  computeColumnChain,
  normalizeDirPath,
  sortFileEntries,
} from '../components/MillerColumnExplorer';

export function LauncherHud(props: { s: Studio; target: LaunchTarget; close: () => void }) {
  const { s, target, close } = props;
  const w = s.w;
  const parent = target.parent;
  const splitFrom = target.splitFrom;
  const anchor = splitFrom?.pane ?? parent;
  const project = s.filter();

  const machines = () => buildMachineOptions(s, anchor);
  const initialList = buildMachineOptions(s, anchor);
  const initialKey = pickInitialMachineKey(s, initialList, anchor);
  const initialMach = initialList.find((m) => m.key === initialKey) ?? null;

  const initialPath = (() => {
    if (splitFrom) return s.inheritedCwd(splitFrom.pane);
    if (parent) return parent.cwd;
    if (project && initialMach && project.node === initialMach.nodeId && (project.sshHostId ?? null) === (initialMach.sshHost?.id ?? null)) {
      return project.path;
    }
    const focused = s.focused();
    if (focused && initialMach && focused.node === initialMach.nodeId && (focused.sshHostId ?? null) === (initialMach.sshHost?.id ?? null)) {
      return focused.cwd;
    }
    return initialMach?.defaultRoot ?? '';
  })();

  const machineKey = signal(initialKey);
  const currentDir = signal(initialPath);
  const selectedPath = signal(initialPath);
  const folders = signal<FileEntry[]>([]);
  const columnEntries = signal<Record<string, FileEntry[]>>({});
  const loadingDir = signal(false);
  const dirError = signal('');
  const addingFolder = signal(false);
  const newFolderName = signal('');
  const gitCache = signal<Record<string, GitState | null>>({});

  const initialHarness = (() => {
    if (target.kind === 'pin' && !anchor) return 'pin';
    if (target.kind === 'pty') return 'term';
    if (anchor?.kind === 'acp') return 'agent:' + anchor.name;
    const nodeAgents = initialMach?.node.agents ?? [];
    const pref = w.v7Settings().general.default_harness;
    if (pref && nodeAgents.includes(pref)) return 'agent:' + pref;
    if (nodeAgents[0]) return 'agent:' + nodeAgents[0];
    return 'term';
  })();

  const harness = signal<string>(initialHarness);
  const modeOverrides = signal<Record<string, 'native_pty' | 'structured'>>({});
  const isolateWorktree = signal(false);
  const worktreeName = signal('');
  const initialPrompt = signal('');
  const shellOverride = signal('');
  const promptFocused = signal(false);
  const compact = signal(false);

  const selectedMachine = (): MachineOption | null =>
    machines().find((m) => m.key === machineKey()) ?? machines().find((m) => m.online) ?? null;

  const canGoUp = canGoUpInMachine;
  const canNavigateTo = canNavigateInMachine;

  const gitKey = (nodeId: string, path: string) => nodeId + '|' + path;

  const probeGit = (mach: MachineOption, path: string) => {
    if (mach.sshHost || !mach.online || !path) return;
    const key = gitKey(mach.nodeId, path);
    if (key in gitCache()) return;
    gitCache.update((prev) => ({ ...prev, [key]: null }));
    void s.request(mach.nodeId, { op: 'local.git_status', cwd: path }).then((reply) => {
      if (reply.op === 'local.git_state') gitCache.update((prev) => ({ ...prev, [key]: reply }));
    }).catch(() => {});
  };

  const fetchColumnEntries = async (mach: MachineOption, path: string): Promise<{ resolved: string; entries: FileEntry[] } | null> => {
    const norm = normalizeDirPath(path);
    if (!mach.online || !norm) return null;
    try {
      const reply = mach.sshHost
        ? await s.request(mach.nodeId, { op: 'sftp.list_dir', ssh_host_id: mach.sshHost.id, path: norm })
        : await s.request(mach.nodeId, { op: 'local.fs_tree', path: norm });
      if (reply.op === 'sftp.entries') {
        const resolved = normalizeDirPath(reply.path || norm);
        const sorted = sortFileEntries(reply.entries);
        columnEntries.update((m) => ({ ...m, [`${mach.key}|${resolved}`]: sorted }));
        return { resolved, entries: sorted };
      }
      if (reply.op === 'local.fs_entries') {
        const sorted = sortFileEntries(reply.entries);
        columnEntries.update((m) => ({ ...m, [`${mach.key}|${norm}`]: sorted }));
        return { resolved: norm, entries: sorted };
      }
    } catch {
      /* ignore optional preview/ancestor fetch failures */
    }
    return null;
  };

  let browseSeq = 0;
  const browseDir = async (mach: MachineOption, path: string, selectOverride?: string) => {
    if (!mach.online || !path) { folders.set([]); return; }
    const seq = ++browseSeq;
    loadingDir.set(true); dirError.set(''); currentDir.set(path); selectedPath.set(selectOverride ?? path);
    try {
      const reply = mach.sshHost
        ? await s.request(mach.nodeId, { op: 'sftp.list_dir', ssh_host_id: mach.sshHost.id, path })
        : await s.request(mach.nodeId, { op: 'local.fs_tree', path });
      if (seq !== browseSeq) return;
      if (reply.op === 'sftp.entries') {
        const resolved = normalizeDirPath(reply.path || path);
        const sorted = sortFileEntries(reply.entries);
        currentDir.set(resolved);
        if (!selectOverride) selectedPath.set(resolved);
        folders.set(sorted.filter((e) => e.is_dir));
        columnEntries.update((m) => ({ ...m, [`${mach.key}|${resolved}`]: sorted }));
      } else if (reply.op === 'local.fs_entries') {
        const norm = normalizeDirPath(path);
        const sorted = sortFileEntries(reply.entries);
        const dirs = sorted.filter((e) => e.is_dir);
        folders.set(dirs);
        columnEntries.update((m) => ({ ...m, [`${mach.key}|${norm}`]: sorted }));
        probeGit(mach, selectOverride ?? path);
        for (const d of dirs.slice(0, 6)) probeGit(mach, joinPath(path, d.name));
        // Cascade-load ancestor columns and preview column silently
        const roots = mach.node.allowed_roots.map(normalizeDirPath).filter(Boolean);
        const chain = computeColumnChain(roots, norm).columns;
        const snapshot = columnEntries();
        for (const col of chain) {
          if (col !== norm && !snapshot[`${mach.key}|${col}`]) {
            void fetchColumnEntries(mach, col);
          }
        }
        if (selectOverride && normalizeDirPath(selectOverride) !== norm) {
          void fetchColumnEntries(mach, selectOverride);
        }
      }
    } catch (e) {
      if (seq === browseSeq) { folders.set([]); dirError.set(e instanceof Error ? e.message : String(e)); }
    } finally {
      if (seq === browseSeq) loadingDir.set(false);
    }
  };

  queueMicrotask(() => {
    void (async () => {
      let mach = selectedMachine();
      let dir = currentDir();
      if (!anchor && !project) {
        try {
          const raw = await Storage.getItem(LAUNCHER_LAST_KEY);
          if (raw) {
            const saved = JSON.parse(raw) as { machineKey?: string; cwd?: string };
            const savedMach = saved.machineKey ? machines().find((m) => m.key === saved.machineKey && m.online && !m.locked) : null;
            if (savedMach) {
              mach = savedMach;
              machineKey.set(savedMach.key);
              dir = saved.cwd && canNavigateTo(savedMach, saved.cwd) ? saved.cwd : savedMach.defaultRoot;
            }
          }
        } catch { /* ignore */ }
      }
      if (mach && mach.online) {
        if (!(mach.nodeId in w.nativeCatalogSupported())) void w.refreshNativeCatalog(mach.nodeId);
        await browseDir(mach, dir || mach.defaultRoot);
      }
    })();
  });

  effect(() => {
    const mach = selectedMachine();
    if (!mach?.online) return;
    const root = !currentDir() && mach.defaultRoot;
    const sel = selectedPath();
    let stale = false;
    queueMicrotask(() => {
      if (stale) return;
      if (root && !currentDir()) void browseDir(mach, root);
      else if (sel && !mach.sshHost) probeGit(mach, sel);
    });
    return () => { stale = true; };
  });

  const selectMachine = (m: MachineOption) => {
    if (!m.online || m.locked || machineKey() === m.key) return;
    machineKey.set(m.key); addingFolder.set(false); newFolderName.set(''); dirError.set(''); w.notice.set('');
    if (!(m.nodeId in w.nativeCatalogSupported())) void w.refreshNativeCatalog(m.nodeId);
    const curH = harness();
    if (curH.startsWith('agent:') && !m.node.agents.includes(curH.slice(6))) {
      harness.set(m.node.agents[0] ? 'agent:' + m.node.agents[0] : 'term');
    }
    void browseDir(m, m.defaultRoot);
  };

  const createNewFolder = async () => {
    const mach = selectedMachine();
    if (!mach || !mach.online) return;
    const name = newFolderName().trim();
    if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
      dirError.set('Enter a single folder name');
      return;
    }
    const baseDir = currentDir() || mach.defaultRoot;
    const targetPath = joinPath(baseDir, name);
    dirError.set('');
    try {
      if (mach.sshHost) await s.request(mach.nodeId, { op: 'sftp.mkdir', ssh_host_id: mach.sshHost.id, path: targetPath });
      else await s.request(mach.nodeId, { op: 'local.mkdir', path: targetPath });
      addingFolder.set(false); newFolderName.set('');
      await browseDir(mach, baseDir, targetPath);
    } catch (e) { dirError.set(e instanceof Error ? e.message : String(e)); }
  };

  const pickLocalFolder = async () => {
    const mach = selectedMachine();
    if (!mach || mach.nodeId !== 'local' || !w.host) return;
    try {
      const path = await w.host.chooseDirectory();
      if (!path) return;
      const roots = mach.node.allowed_roots;
      if (!roots.some((r) => inside(r, path))) w.roots([...roots, path]);
      await browseDir(mach, path, path);
    } catch (e) { dirError.set(e instanceof Error ? e.message : String(e)); }
  };

  const catalogForSelected = (): NativeAgentCatalogEntry[] => {
    const mach = selectedMachine();
    return mach ? (w.nativeCatalog()[mach.nodeId] ?? []) : [];
  };

  const nativeEntryForAgent = (agentId: string): NativeAgentCatalogEntry | null => {
    const mach = selectedMachine();
    if (!mach || mach.node.is_cloud_workspace || !w.nativeCatalogSupported()[mach.nodeId]) return null;
    const entry = catalogForSelected().find((a) => a.id === agentId);
    return entry && entry.available ? entry : null;
  };

  const agentModeFor = (agentId: string): 'native_pty' | 'structured' => {
    const nativeEntry = nativeEntryForAgent(agentId);
    return nativeEntry ? (modeOverrides()[agentId] ?? nativeEntry.default_mode) : 'structured';
  };

  const selectedGit = (): GitState | null => {
    const mach = selectedMachine();
    const sel = selectedPath();
    return mach && !mach.sshHost && sel ? (gitCache()[gitKey(mach.nodeId, sel)] ?? null) : null;
  };

  const isSelectedGitRepo = (): boolean => {
    const g = selectedGit();
    return g ? g.is_repo !== false : true;
  };

  const canLaunch = (): boolean => {
    const mach = selectedMachine();
    if (!mach || !mach.online || mach.locked || !selectedPath() || s.launching()) return false;
    const aid = harness().startsWith('agent:') ? harness().slice(6) : null;
    return !aid || mach.node.agents.includes(aid);
  };

  const submitLaunch = async () => {
    if (!canLaunch()) return;
    const mach = selectedMachine()!;
    const path = selectedPath();
    const h = harness();
    const sshId = mach.sshHost?.id ?? null;

    try {
      w.notice.set('');
      void Storage.setItem(LAUNCHER_LAST_KEY, JSON.stringify({ machineKey: mach.key, cwd: path }));

      if (h === 'pin') {
        if (sshId) {
          const reply = await s.request(mach.nodeId, { op: 'sftp.list_dir', ssh_host_id: sshId, path });
          if (reply.op !== 'sftp.entries') throw Error('Unable to verify remote directory');
          s.pin({ node: mach.nodeId, path: reply.path || path, sshHostId: sshId });
        } else {
          if (!mach.node.allowed_roots.some((r) => inside(r, path))) throw Error('Select an allowed workspace');
          const reply = await s.request(mach.nodeId, { op: 'local.fs_tree', path });
          if (reply.op !== 'local.fs_entries') throw Error('Unable to verify workspace');
          s.pin({ node: mach.nodeId, path });
        }
        if (target.fromTerminalMode) { w.setAppMode('ai'); w.setAiView('Studio'); }
        close();
        return;
      }

      if (h === 'term') {
        if (target.fromTerminalMode && !splitFrom && !parent) {
          await s.openSharedPty(mach.nodeId, path, sshId ? '' : shellOverride(), sshId, { focusInStudio: false, focusInTerminal: true });
        } else {
          await s.launch('pty', mach.nodeId, path, sshId ? '' : shellOverride(), undefined, parent?.id,
            isolateWorktree() && !sshId && isSelectedGitRepo() ? { isolateWorktree: true, worktreeName: worktreeName() } : undefined,
            sshId, splitFrom ? { paneId: splitFrom.pane.id, axis: splitFrom.axis } : undefined);
        }
        close();
        return;
      }

      const aid = h.slice(6);
      const mode = agentModeFor(aid);
      const useWt = isolateWorktree() && !sshId && isSelectedGitRepo();
      const promptText = initialPrompt().trim();

      if (mode === 'native_pty') {
        await s.launchNativeAgent(mach.nodeId, path, aid, {
          sshHostId: sshId,
          initialPrompt: promptText || undefined,
          isolateWorktree: useWt,
          worktreeName: worktreeName().trim() || undefined,
          parentId: parent?.id,
          splitTarget: splitFrom ? { paneId: splitFrom.pane.id, axis: splitFrom.axis } : undefined,
          stayInTerminalMode: Boolean(target.fromTerminalMode && !splitFrom && !parent),
          label: friendlyAgentLabel(aid, catalogForSelected()),
        });
        close();
        return;
      }

      if (target.fromTerminalMode) { w.setAppMode('ai'); w.setAiView('Studio'); }
      if (parent && promptText) {
        await s.spawnSubagent(parent, mach.nodeId, path, aid, promptText, useWt, worktreeName());
      } else {
        await s.launch('acp', mach.nodeId, path, aid, promptText || undefined, parent?.id,
          useWt ? { isolateWorktree: true, worktreeName: worktreeName() } : undefined,
          sshId, splitFrom ? { paneId: splitFrom.pane.id, axis: splitFrom.axis } : undefined);
      }
      close();
    } catch (e) { s.fail(e); }
  };

  const stops = [
    keymap.bind('escape', () => {
      if (addingFolder()) { addingFolder.set(false); newFolderName.set(''); } else close();
    }),
    keymap.bind('enter', () => {
      if (!addingFolder() && !promptFocused()) void submitLaunch();
    }),
  ];
  cleanup(() => { for (const stop of stops) stop(); });

  const machineGroups = () => {
    const list = machines();
    return [
      { id: 'cloud' as const, label: t('launcher.groupCloud'), items: list.filter((m) => m.group === 'cloud') },
      { id: 'remote' as const, label: t('launcher.groupRemote'), items: list.filter((m) => m.group === 'remote') },
      { id: 'local' as const, label: t('launcher.groupLocal'), items: list.filter((m) => m.group === 'local') },
    ].filter((g) => g.items.length > 0);
  };

  const summaryLaunchLabel = () => {
    const h = harness();
    if (h === 'term') return t('launcher.itemTerm');
    if (h === 'pin') return t('launcher.itemPin');
    const aid = h.slice(6);
    const labelText = friendlyAgentLabel(aid, catalogForSelected());
    const native = nativeEntryForAgent(aid);
    if (!native) return labelText;
    return `${labelText} (${agentModeFor(aid) === 'native_pty' ? t('launcher.modeNative') : t('launcher.modeStructured')})`;
  };

  return (
    <ModalSurface
      variant="modal"
      testID="launch-columns-modal"
      width="96%"
      maxWidth={1100}
      height="88%"
      maxHeight={620}
      onClose={close}
    >
      <View style={{ flex: 1, minHeight: 0 }} onLayout={(e) => compact.set(e.bounds.size.width < 760)}>
        <View style={{ ...row, height: 46, paddingHorizontal: 18, borderBottomWidth: 1, borderColor: colors().line, gap: 10 }}>
          <Text style={{ fontSize: 14, fontWeight: 700, color: colors().ink, fontSmoothing: 'antialiased' }}>
            {t('launcher.title')}
          </Text>
          <Text style={{ fontSize: 12, color: colors().muted, flex: 1, numberOfLines: 1 }}>
            {splitFrom ? t('launcher.splitContext', { title: splitFrom.pane.title() }) : parent ? t('launcher.parentContext', { title: parent.title() }) : ''}
          </Text>
          <Action size="xs" icon="close" id="launcher-close" text={t('common.close') + '  Esc'} on={close} />
        </View>

        <If when={w.notice()}>
          <View style={{ ...row, marginHorizontal: 16, marginTop: 8, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: colors().dangerSoft, borderWidth: 1, borderColor: colors().danger }}>
            <Text style={{ flex: 1, fontSize: 12, color: colors().danger }}>{w.notice()}</Text>
          </View>
        </If>

        <View style={{ flex: 1, minHeight: 0, flexDirection: 'row' }}>
          <MachineColumn compact={compact()} groups={machineGroups} selectedKey={() => selectedMachine()?.key} onSelect={selectMachine} />
          <DirectoryColumn
            selectedMachine={selectedMachine}
            hasLocalHost={!!w.host}
            currentDir={currentDir}
            selectedPath={selectedPath}
            folders={folders}
            columnEntries={columnEntries}
            loadingDir={loadingDir}
            dirError={dirError}
            addingFolder={addingFolder}
            newFolderName={newFolderName}
            gitCache={gitCache}
            canGoUp={canGoUp}
            canNavigateTo={canNavigateTo}
            gitKey={gitKey}
            onBrowse={(mach, path, sel) => void browseDir(mach, path, sel)}
            onPreviewColumn={(mach, path) => void fetchColumnEntries(mach, path)}
            onCreateFolder={() => void createNewFolder()}
            onPickLocalFolder={() => void pickLocalFolder()}
          />
          <HarnessColumn
            compact={compact()}
            hasAnchor={!!anchor}
            selectedMachine={selectedMachine}
            selectedPath={selectedPath}
            harness={harness}
            modeOverrides={modeOverrides}
            isolateWorktree={isolateWorktree}
            worktreeName={worktreeName}
            initialPrompt={initialPrompt}
            shellOverride={shellOverride}
            promptFocused={promptFocused}
            catalog={catalogForSelected}
            nativeEntryForAgent={nativeEntryForAgent}
            agentModeFor={agentModeFor}
            isSelectedGitRepo={isSelectedGitRepo}
            onSubmit={() => void submitLaunch()}
          />
        </View>

        <View style={{ ...row, height: 54, paddingHorizontal: 18, borderTopWidth: 1, borderColor: colors().line, gap: 10 }}>
          <View testID="launcher-summary" style={{ ...row, flex: 1, minWidth: 0, gap: 6 }}>
            <If when={selectedMachine()}>
              {(m) => (
                <View style={{ ...row, gap: 5, maxWidth: 160 }}>
                  <Icon name={m().icon} size={13} color={colors().secondary} />
                  <Text style={{ fontSize: 12, color: colors().secondary, numberOfLines: 1 }}>{m().name}</Text>
                </View>
              )}
            </If>
            <Icon name="chevronRight" size={12} color={colors().muted} />
            <Text style={{ fontFamily: monoFont(), fontSize: 11.5, color: colors().ink, flexShrink: 1, maxWidth: 300, numberOfLines: 1 }}>
              {selectedPath() + (selectedGit()?.branch ? ' · ' + selectedGit()!.branch : '')}
            </Text>
            <Icon name="chevronRight" size={12} color={colors().muted} />
            <Text style={{ fontSize: 12, fontWeight: 500, color: colors().ink, maxWidth: 200, numberOfLines: 1 }}>
              {summaryLaunchLabel()}
            </Text>
          </View>
          <Action size="sm" variant="ghost" id="launcher-cancel" text={t('common.cancel')} on={close} />
          <Action
            size="sm"
            primary
            id="launcher-submit"
            disabled={!canLaunch()}
            text={s.launching() ? t('launcher.launchingBtn') : harness() === 'pin' ? t('launcher.addProjectBtn') : t('launcher.launchBtn')}
            on={() => void submitLaunch()}
          />
        </View>
      </View>
    </ModalSurface>
  );
}
