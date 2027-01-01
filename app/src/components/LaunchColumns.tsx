import { cleanup, effect, keymap, Overlay, Scroll, signal, Storage, Text, View } from 'nsh';
import { Input } from 'nsh/base';
import { inside } from '../sessions';
import { joinPath, type Pane, type SplitAxis, type Studio } from '../studio';
import { colors } from '../theme';
import { t } from '../i18n';
import type { FileEntry, GitState, NativeAgentCatalogEntry, NodeInfo, SshHostProfile } from '../types';
import { Action, BoxCheck, Segments, row, wrap } from './kit';
import { Icon, SessionIcon, type Glyph } from './icons';

export type LaunchKind = 'acp' | 'pty' | 'pin';
export type LaunchTarget = {
  kind: LaunchKind;
  parent?: Pane;
  splitFrom?: { pane: Pane; axis: SplitAxis };
  fromTerminalMode?: boolean;
};

type MachineOption = {
  key: string;
  group: 'cloud' | 'remote' | 'local';
  nodeId: string;
  node: NodeInfo;
  sshHost: SshHostProfile | null;
  name: string;
  subtitle: string;
  icon: Glyph;
  online: boolean;
  locked: boolean;
  defaultRoot: string;
};

const LAUNCHER_LAST_KEY = 'negiko.launcher.last';

function safeTestId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'item';
}

function friendlyAgentLabel(id: string, catalog?: NativeAgentCatalogEntry[]): string {
  const fromCatalog = catalog?.find((a) => a.id === id)?.label;
  if (fromCatalog) return fromCatalog;
  const lower = id.toLowerCase();
  if (lower === 'claude' || lower === 'claude-code') return 'Claude Code';
  if (lower === 'codex') return 'Codex';
  if (lower === 'pi') return 'Pi';
  if (lower === 'agy') return 'Antigravity';
  if (lower === 'gemini') return 'Gemini CLI';
  if (lower === 'opencode') return 'OpenCode';
  return id;
}

function parentDirOf(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  if (!trimmed || trimmed === '/' || trimmed === '~') return trimmed || '/';
  const sepIdx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (sepIdx < 0) return trimmed;
  if (sepIdx === 0 || (sepIdx === 2 && trimmed[1] === ':')) return trimmed.slice(0, sepIdx + 1);
  return trimmed.slice(0, sepIdx);
}

function splitBreadcrumbs(path: string): { label: string; path: string }[] {
  if (!path) return [];
  if (path === '~') return [{ label: '~', path: '~' }];
  if (path.startsWith('~/')) {
    const parts = path.slice(2).split('/').filter(Boolean);
    const out: { label: string; path: string }[] = [{ label: '~', path: '~' }];
    let acc = '~';
    for (const part of parts) {
      acc += '/' + part;
      out.push({ label: part, path: acc });
    }
    return out;
  }
  const winDrive = path.match(/^([A-Za-z]:)[\\/]?/);
  if (winDrive) {
    const drive = winDrive[1] + '\\';
    const rest = path.slice(winDrive[0].length).split(/[\\/]/).filter(Boolean);
    const out: { label: string; path: string }[] = [{ label: winDrive[1], path: drive }];
    let acc = drive.replace(/\\+$/, '');
    for (const part of rest) {
      acc += '\\' + part;
      out.push({ label: part, path: acc });
    }
    return out;
  }
  const parts = path.split('/').filter(Boolean);
  const out: { label: string; path: string }[] = [{ label: '/', path: '/' }];
  let acc = '';
  for (const part of parts) {
    acc += '/' + part;
    out.push({ label: part, path: acc });
  }
  return out;
}

export function LaunchColumns(props: { s: Studio; target: LaunchTarget; close: () => void }) {
  const { s, target, close } = props;
  const w = s.w;
  const parent = target.parent;
  const splitFrom = target.splitFrom;
  const anchor = splitFrom?.pane ?? parent;
  const project = s.filter();

  const buildMachines = (): MachineOption[] => {
    const byId = new Map<string, NodeInfo>();
    for (const n of [...w.local.nodes(), ...w.cloud.nodes()]) {
      const prev = byId.get(n.node_id);
      if (!prev || (!prev.online && n.online)) byId.set(n.node_id, n);
    }
    const allNodes = [...byId.values()];
    const lockedTo = anchor ? { nodeId: anchor.node, sshHostId: anchor.sshHostId ?? null } : null;
    const isLockedOut = (nodeId: string, sshHostId: string | null) =>
      !!lockedTo && (lockedTo.nodeId !== nodeId || lockedTo.sshHostId !== sshHostId);

    const cloudItems: MachineOption[] = [];
    const remoteItems: MachineOption[] = [];
    const localItems: MachineOption[] = [];

    for (const n of allNodes) {
      const isCloud = Boolean(n.is_cloud_workspace);
      const isLocal = n.node_id === 'local';
      const locked = isLockedOut(n.node_id, null);
      const opt: MachineOption = {
        key: 'node:' + n.node_id,
        group: isCloud ? 'cloud' : isLocal ? 'local' : 'remote',
        nodeId: n.node_id,
        node: n,
        sshHost: null,
        name: n.display_name,
        subtitle: !n.online
          ? t('launcher.offlineReason')
          : locked
            ? t('launcher.lockedReason')
            : isCloud
              ? t('launcher.subCloud')
              : isLocal
                ? t('launcher.subLocal', { count: n.allowed_roots.length })
                : t('launcher.subRemote'),
        icon: isCloud ? 'cloud' : isLocal ? 'laptop' : 'server',
        online: n.online,
        locked,
        defaultRoot: n.allowed_roots[0] ?? '',
      };
      if (isCloud) cloudItems.push(opt);
      else if (isLocal) localItems.push(opt);
      else remoteItems.push(opt);

      const sshEntry = s.sshHosts()[n.node_id];
      const hosts = sshEntry ? [...sshEntry.configured, ...sshEntry.discovered] : [];
      for (const host of hosts) {
        const sshLocked = isLockedOut(n.node_id, host.id);
        remoteItems.push({
          key: 'ssh:' + n.node_id + ':' + host.id,
          group: 'remote',
          nodeId: n.node_id,
          node: n,
          sshHost: host,
          name: host.label || host.host,
          subtitle: !n.online
            ? t('launcher.offlineReason')
            : sshLocked
              ? t('launcher.lockedReason')
              : t('launcher.subSsh', { node: n.display_name }),
          icon: 'key',
          online: n.online,
          locked: sshLocked,
          defaultRoot: host.default_dir || '~',
        });
      }
    }

    return [...cloudItems, ...remoteItems, ...localItems];
  };

  const machines = () => buildMachines();

  const pickInitialMachineKey = () => {
    const list = buildMachines();
    if (anchor) {
      const k = anchor.sshHostId
        ? 'ssh:' + anchor.node + ':' + anchor.sshHostId
        : 'node:' + anchor.node;
      if (list.some((m) => m.key === k)) return k;
    }
    if (project) {
      const k = project.sshHostId
        ? 'ssh:' + project.node + ':' + project.sshHostId
        : 'node:' + project.node;
      if (list.some((m) => m.key === k && m.online)) return k;
    }
    const selNode = s.selectedNode();
    if (selNode) {
      const match = list.find((m) => !m.sshHost && m.nodeId === selNode && m.online);
      if (match) return match.key;
    }
    // Discovering an SSH host must not silently redirect a new local shell.
    return list.find((m) => m.online && !m.locked && !m.sshHost)?.key ??
      list.find((m) => m.online && !m.locked)?.key ?? list[0]?.key ?? '';
  };

  const initialKey = pickInitialMachineKey();
  const initialMach = buildMachines().find((m) => m.key === initialKey) ?? null;

  const initialPath = (() => {
    if (splitFrom) return s.inheritedCwd(splitFrom.pane);
    if (parent) return parent.cwd;
    if (project && initialMach && project.node === initialMach.nodeId && (project.sshHostId ?? null) === (initialMach.sshHost?.id ?? null)) {
      return project.path;
    }
    const focused = s.focused();
    if (
      focused &&
      initialMach &&
      focused.node === initialMach.nodeId &&
      (focused.sshHostId ?? null) === (initialMach.sshHost?.id ?? null)
    ) {
      return focused.cwd;
    }
    return initialMach?.defaultRoot ?? '';
  })();

  const machineKey = signal(initialKey);
  const currentDir = signal(initialPath);
  const selectedPath = signal(initialPath);
  const folders = signal<FileEntry[]>([]);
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

  const canGoUp = (mach: MachineOption | null, dir: string): boolean => {
    if (!mach || !dir) return false;
    const up = parentDirOf(dir);
    if (!up || up === dir) return false;
    if (mach.sshHost) {
      const floor = (mach.sshHost.default_dir || '~').replace(/\/+$/, '');
      if (dir.replace(/\/+$/, '') === floor) return false;
      return floor === '~' ? up === '~' || up.startsWith('~/') : inside(floor, up);
    }
    return mach.node.allowed_roots.some((r) => inside(r, up));
  };

  const canNavigateTo = (mach: MachineOption | null, dest: string): boolean => {
    if (!mach || !dest) return false;
    if (mach.sshHost) {
      const floor = (mach.sshHost.default_dir || '~').replace(/\/+$/, '');
      return floor === '~' ? dest === '~' || dest.startsWith('~/') : inside(floor, dest);
    }
    return mach.node.allowed_roots.some((r) => inside(r, dest));
  };

  const gitKey = (nodeId: string, path: string) => nodeId + '|' + path;

  const probeGit = (mach: MachineOption, path: string) => {
    if (mach.sshHost || !mach.online || !path) return;
    const key = gitKey(mach.nodeId, path);
    if (key in gitCache()) return;
    gitCache.update((prev) => ({ ...prev, [key]: null }));
    void s
      .request(mach.nodeId, { op: 'local.git_status', cwd: path })
      .then((reply) => {
        if (reply.op === 'local.git_state') {
          gitCache.update((prev) => ({ ...prev, [key]: reply }));
        }
      })
      .catch(() => {
        /* ignore non-repo or unavailable git_status */
      });
  };

  let browseSeq = 0;
  const browseDir = async (mach: MachineOption, path: string, selectOverride?: string) => {
    if (!mach.online || !path) {
      folders.set([]);
      return;
    }
    const seq = ++browseSeq;
    loadingDir.set(true);
    dirError.set('');
    currentDir.set(path);
    selectedPath.set(selectOverride ?? path);
    try {
      const reply = mach.sshHost
        ? await s.request(mach.nodeId, {
            op: 'sftp.list_dir',
            ssh_host_id: mach.sshHost.id,
            path,
          })
        : await s.request(mach.nodeId, { op: 'local.fs_tree', path });
      if (seq !== browseSeq) return;
      if (reply.op === 'sftp.entries') {
        const resolved = reply.path || path;
        currentDir.set(resolved);
        if (!selectOverride) selectedPath.set(resolved);
        folders.set(reply.entries.filter((e) => e.is_dir));
      } else if (reply.op === 'local.fs_entries') {
        const dirs = reply.entries.filter((e) => e.is_dir);
        folders.set(dirs);
        probeGit(mach, selectOverride ?? path);
        for (const d of dirs.slice(0, 6)) {
          probeGit(mach, joinPath(path, d.name));
        }
      }
    } catch (e) {
      if (seq === browseSeq) {
        folders.set([]);
        dirError.set(e instanceof Error ? e.message : String(e));
      }
    } finally {
      if (seq === browseSeq) loadingDir.set(false);
    }
  };

  // Initial load + restore last machine/folder when no explicit anchor/filter
  queueMicrotask(() => {
    void (async () => {
      let mach = selectedMachine();
      let dir = currentDir();
      if (!anchor && !project) {
        try {
          const raw = await Storage.getItem(LAUNCHER_LAST_KEY);
          if (raw) {
            const saved = JSON.parse(raw) as { machineKey?: string; cwd?: string };
            const savedMach = saved.machineKey
              ? machines().find((m) => m.key === saved.machineKey && m.online && !m.locked)
              : null;
            if (savedMach) {
              mach = savedMach;
              machineKey.set(savedMach.key);
              if (saved.cwd && canNavigateTo(savedMach, saved.cwd)) {
                dir = saved.cwd;
              } else {
                dir = savedMach.defaultRoot;
              }
            }
          }
        } catch {
          /* ignore invalid saved launcher state */
        }
      }
      if (mach && mach.online) {
        if (!(mach.nodeId in w.nativeCatalogSupported())) {
          void w.refreshNativeCatalog(mach.nodeId);
        }
        await browseDir(mach, dir || mach.defaultRoot);
      }
    })();
  });

  // Lazily probe git status whenever selectedPath changes, and auto-load root if machine arrives late
  effect(() => {
    const mach = selectedMachine();
    if (mach && mach.online && !currentDir() && mach.defaultRoot) {
      void browseDir(mach, mach.defaultRoot);
      return;
    }
    const sel = selectedPath();
    if (mach && !mach.sshHost && sel) {
      probeGit(mach, sel);
    }
  });

  const selectMachine = (m: MachineOption) => {
    if (!m.online || m.locked) return;
    if (machineKey() === m.key) return;
    machineKey.set(m.key);
    addingFolder.set(false);
    newFolderName.set('');
    dirError.set('');
    w.notice.set('');
    if (!(m.nodeId in w.nativeCatalogSupported())) {
      void w.refreshNativeCatalog(m.nodeId);
    }
    const curH = harness();
    if (curH.startsWith('agent:')) {
      const aid = curH.slice(6);
      if (!m.node.agents.includes(aid)) {
        harness.set(m.node.agents[0] ? 'agent:' + m.node.agents[0] : 'term');
      }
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
      if (mach.sshHost) {
        await s.request(mach.nodeId, {
          op: 'sftp.mkdir',
          ssh_host_id: mach.sshHost.id,
          path: targetPath,
        });
      } else {
        await s.request(mach.nodeId, { op: 'local.mkdir', path: targetPath });
      }
      addingFolder.set(false);
      newFolderName.set('');
      await browseDir(mach, baseDir, targetPath);
    } catch (e) {
      dirError.set(e instanceof Error ? e.message : String(e));
    }
  };

  const pickLocalFolder = async () => {
    const mach = selectedMachine();
    if (!mach || mach.nodeId !== 'local' || !w.host) return;
    try {
      const path = await w.host.chooseDirectory();
      if (!path) return;
      const roots = mach.node.allowed_roots;
      if (!roots.some((r) => inside(r, path))) {
        w.roots([...roots, path]);
      }
      await browseDir(mach, path, path);
    } catch (e) {
      dirError.set(e instanceof Error ? e.message : String(e));
    }
  };

  const selectedAgentId = () => (harness().startsWith('agent:') ? harness().slice(6) : null);

  const catalogForSelected = (): NativeAgentCatalogEntry[] => {
    const mach = selectedMachine();
    if (!mach) return [];
    return w.nativeCatalog()[mach.nodeId] ?? [];
  };

  const nativeEntryForAgent = (agentId: string): NativeAgentCatalogEntry | null => {
    const mach = selectedMachine();
    if (!mach || mach.node.is_cloud_workspace || !w.nativeCatalogSupported()[mach.nodeId]) return null;
    const entry = catalogForSelected().find((a) => a.id === agentId);
    return entry && entry.available ? entry : null;
  };

  const agentModeFor = (agentId: string): 'native_pty' | 'structured' => {
    const nativeEntry = nativeEntryForAgent(agentId);
    if (!nativeEntry) return 'structured';
    return modeOverrides()[agentId] ?? nativeEntry.default_mode;
  };

  const selectedGit = (): GitState | null => {
    const mach = selectedMachine();
    const sel = selectedPath();
    if (!mach || mach.sshHost || !sel) return null;
    return gitCache()[gitKey(mach.nodeId, sel)] ?? null;
  };

  const isSelectedGitRepo = (): boolean => {
    const g = selectedGit();
    if (!g) return true; // optimistic while lazy check resolves; explicitly false disables
    return g.is_repo !== false;
  };

  const canLaunch = (): boolean => {
    const mach = selectedMachine();
    if (!mach || !mach.online || mach.locked) return false;
    if (!selectedPath()) return false;
    if (s.launching()) return false;
    const aid = selectedAgentId();
    if (aid && !mach.node.agents.includes(aid)) return false;
    return true;
  };

  const submitLaunch = async () => {
    if (!canLaunch()) return;
    const mach = selectedMachine()!;
    const path = selectedPath();
    const h = harness();
    const sshId = mach.sshHost?.id ?? null;

    try {
      w.notice.set('');
      void Storage.setItem(
        LAUNCHER_LAST_KEY,
        JSON.stringify({ machineKey: mach.key, cwd: path }),
      );

      if (h === 'pin') {
        if (sshId) {
          const reply = await s.request(mach.nodeId, {
            op: 'sftp.list_dir',
            ssh_host_id: sshId,
            path,
          });
          if (reply.op !== 'sftp.entries') throw Error('Unable to verify remote directory');
          s.pin({ node: mach.nodeId, path: reply.path || path, sshHostId: sshId });
        } else {
          if (!mach.node.allowed_roots.some((r) => inside(r, path))) {
            throw Error('Select an allowed workspace');
          }
          const reply = await s.request(mach.nodeId, { op: 'local.fs_tree', path });
          if (reply.op !== 'local.fs_entries') throw Error('Unable to verify workspace');
          s.pin({ node: mach.nodeId, path });
        }
        if (target.fromTerminalMode) {
          w.setAppMode('ai');
          w.setAiView('Studio');
        }
        close();
        return;
      }

      if (h === 'term') {
        if (target.fromTerminalMode && !splitFrom && !parent) {
          await s.openSharedPty(mach.nodeId, path, sshId ? '' : shellOverride(), sshId, {
            focusInStudio: false,
            focusInTerminal: true,
          });
        } else {
          await s.launch(
            'pty',
            mach.nodeId,
            path,
            sshId ? '' : shellOverride(),
            undefined,
            parent?.id,
            isolateWorktree() && !sshId && isSelectedGitRepo()
              ? { isolateWorktree: true, worktreeName: worktreeName() }
              : undefined,
            sshId,
            splitFrom ? { paneId: splitFrom.pane.id, axis: splitFrom.axis } : undefined,
          );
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

      if (target.fromTerminalMode) {
        w.setAppMode('ai');
        w.setAiView('Studio');
      }

      if (parent && promptText) {
        await s.spawnSubagent(
          parent,
          mach.nodeId,
          path,
          aid,
          promptText,
          useWt,
          worktreeName(),
        );
      } else {
        await s.launch(
          'acp',
          mach.nodeId,
          path,
          aid,
          promptText || undefined,
          parent?.id,
          useWt ? { isolateWorktree: true, worktreeName: worktreeName() } : undefined,
          sshId,
          splitFrom ? { paneId: splitFrom.pane.id, axis: splitFrom.axis } : undefined,
        );
      }
      close();
    } catch (e) {
      s.fail(e);
    }
  };

  const stops = [
    keymap.bind('escape', () => {
      if (addingFolder()) {
        addingFolder.set(false);
        newFolderName.set('');
      } else {
        close();
      }
    }),
    keymap.bind('enter', () => {
      if (addingFolder() || promptFocused()) return;
      void submitLaunch();
    }),
  ];
  cleanup(() => {
    for (const stop of stops) stop();
  });

  const machineGroups = () => {
    const list = machines();
    const out: { id: 'cloud' | 'remote' | 'local'; label: string; items: MachineOption[] }[] = [
      {
        id: 'cloud',
        label: t('launcher.groupCloud'),
        items: list.filter((m) => m.group === 'cloud'),
      },
      {
        id: 'remote',
        label: t('launcher.groupRemote'),
        items: list.filter((m) => m.group === 'remote'),
      },
      {
        id: 'local',
        label: t('launcher.groupLocal'),
        items: list.filter((m) => m.group === 'local'),
      },
    ];
    return out.filter((g) => g.items.length > 0);
  };

  const summaryLaunchLabel = () => {
    const h = harness();
    if (h === 'term') return t('launcher.itemTerm');
    if (h === 'pin') return t('launcher.itemPin');
    const aid = h.slice(6);
    const label = friendlyAgentLabel(aid, catalogForSelected());
    const native = nativeEntryForAgent(aid);
    if (!native) return label;
    const modeLabel =
      agentModeFor(aid) === 'native_pty' ? t('launcher.modeNative') : t('launcher.modeStructured');
    return `${label} (${modeLabel.replace(/^[›_✦]\s*/, '')})`;
  };

  return (
    <Overlay
      onCancel={close}
      style={{
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        backgroundColor: '#00000080',
        backdropFilter: 'blur(6px)',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <View
        onPress={close}
        style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 }}
      />
      <View
        testID="launch-columns-modal"
        onLayout={(e) => compact.set(e.bounds.size.width < 760)}
        style={{
          width: '96%',
          maxWidth: 1040,
          height: '88%',
          maxHeight: 600,
          backgroundColor: colors().canvas,
          borderWidth: 1,
          borderColor: colors().lineStrong,
          borderRadius: 14,
          borderCurve: 'continuous',
          boxShadow: colors().shadowLg,
          overflow: 'hidden',
        }}
      >
        {/* Header */}
        <View
          style={{
            ...row,
            height: 48,
            paddingHorizontal: 18,
            borderBottomWidth: 1,
            borderColor: colors().line,
            gap: 10,
          }}
        >
          <Text
            style={{
              fontSize: 14,
              fontWeight: 700,
              color: colors().ink,
              fontSmoothing: 'antialiased',
            }}
          >
            {t('launcher.title')}
          </Text>
          <Text style={{ fontSize: 12, color: colors().muted, flex: 1, numberOfLines: 1 }}>
            {splitFrom
              ? t('launcher.splitContext', { title: splitFrom.pane.title() })
              : parent
                ? t('launcher.parentContext', { title: parent.title() })
                : t('launcher.subtitle')}
          </Text>
          <Action
            size="xs"
            icon="close"
            id="launcher-close"
            text={t('common.close') + '  Esc'}
            on={close}
          />
        </View>

        <If when={w.notice()}>
          <View
            style={{
              ...row,
              marginHorizontal: 16,
              marginTop: 8,
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 8,
              backgroundColor: colors().dangerSoft,
              borderWidth: 1,
              borderColor: colors().danger,
            }}
          >
            <Text style={{ flex: 1, fontSize: 12, color: colors().danger }}>{w.notice()}</Text>
          </View>
        </If>

        {/* Three Columns */}
        <View style={{ flex: 1, minHeight: 0, flexDirection: 'row' }}>
          {/* Column 1: Machines */}
          <View
            testID="launcher-col-machines"
            style={{
              width: compact() ? 190 : 256,
              flexShrink: 0,
              minHeight: 0,
              borderRightWidth: 1,
              borderColor: colors().line,
            }}
          >
            <View
              style={{
                ...row,
                height: 38,
                paddingHorizontal: 14,
                borderBottomWidth: 1,
                borderColor: colors().line,
                gap: 8,
              }}
            >
              <View
                style={{
                  width: 18,
                  height: 18,
                  borderRadius: 9,
                  backgroundColor: colors().jade,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Text style={{ fontSize: 10, fontWeight: 700, color: '#04110C' }}>1</Text>
              </View>
              <Text style={{ fontSize: 11.5, fontWeight: 700, color: colors().jade }}>
                {t('launcher.stepMachine')}
              </Text>
            </View>
            <Scroll
              style={{ flex: 1, minWidth: 0 }}
              contentStyle={{ width: '100%', minWidth: 0, padding: 8, gap: 2 }}
            >
              <Each of={machineGroups()} key={(g) => g.id}>
                {(grp) => (
                  <View style={{ gap: 2, marginBottom: 6 }}>
                    <Text
                      style={{
                        fontSize: 10.5,
                        fontWeight: 700,
                        color: colors().muted,
                        letterSpacing: 0.4,
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                      }}
                    >
                      {grp().label}
                    </Text>
                    <Each of={grp().items} key={(m) => m.key}>
                      {(item) => {
                        const active = () => selectedMachine()?.key === item().key;
                        const disabled = () => !item().online || item().locked;
                        const testId = () =>
                          item().sshHost
                            ? 'launcher-machine-ssh-' + safeTestId(item().sshHost!.id)
                            : 'launcher-machine-' + safeTestId(item().nodeId);
                        return (
                          <View
                            role="button"
                            testID={testId()}
                            accessibilityLabel={item().name}
                            onPress={() => selectMachine(item())}
                            hoverStyle={disabled() ? undefined : { backgroundColor: colors().hover }}
                            style={{
                              ...row,
                              minHeight: 40,
                              paddingHorizontal: 9,
                              paddingVertical: 6,
                              gap: 9,
                              borderRadius: 8,
                              borderCurve: 'continuous',
                              backgroundColor: active() ? colors().subtle : 'transparent',
                              borderWidth: active() ? 1 : 0,
                              borderColor: active() ? colors().lineStrong : 'transparent',
                              opacity: disabled() ? 0.45 : 1,
                              cursor: disabled() ? 'not-allowed' : 'pointer',
                            }}
                          >
                            <View style={{ width: 20, alignItems: 'center', justifyContent: 'center' }}>
                              <Icon
                                name={item().icon}
                                size={14}
                                color={active() ? colors().jade : colors().secondary}
                              />
                            </View>
                            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                              <Text
                                style={{
                                  fontSize: 12.5,
                                  fontWeight: 600,
                                  color: active() ? colors().ink : colors().secondary,
                                  numberOfLines: 1,
                                }}
                              >
                                {item().name}
                              </Text>
                              <Text
                                style={{
                                  fontSize: 10.5,
                                  color: colors().muted,
                                  numberOfLines: 1,
                                }}
                              >
                                {item().subtitle}
                              </Text>
                            </View>
                            <Icon name="chevronRight" size={12} color={colors().muted} />
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                )}
              </Each>
            </Scroll>
          </View>

          {/* Column 2: Folders */}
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
                height: 38,
                paddingHorizontal: 12,
                borderBottomWidth: 1,
                borderColor: colors().line,
                gap: 6,
              }}
            >
              <View
                style={{
                  width: 18,
                  height: 18,
                  borderRadius: 9,
                  backgroundColor: selectedPath() ? colors().jade : colors().subtle,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Text
                  style={{
                    fontSize: 10,
                    fontWeight: 700,
                    color: selectedPath() ? '#04110C' : colors().secondary,
                  }}
                >
                  2
                </Text>
              </View>
              <Text
                style={{
                  fontSize: 11.5,
                  fontWeight: 700,
                  color: selectedPath() ? colors().jade : colors().muted,
                }}
              >
                {t('launcher.stepFolder')}
              </Text>
              <View style={{ flex: 1 }} />
              <Action
                size="xs"
                id="launcher-up-btn"
                text={'⬆ ' + t('launcher.upDir')}
                disabled={!canGoUp(selectedMachine(), currentDir())}
                on={() => {
                  const mach = selectedMachine();
                  if (!mach || !canGoUp(mach, currentDir())) return;
                  void browseDir(mach, parentDirOf(currentDir()));
                }}
              />
              <Action
                size="xs"
                id="launcher-new-folder-btn"
                text={'＋ ' + t('launcher.newFolder')}
                disabled={!selectedMachine()?.online}
                on={() => {
                  addingFolder.set(true);
                  newFolderName.set('');
                }}
              />
            </View>

            {/* Multiple allowed roots bar (if >1) */}
            <If when={selectedMachine() && !selectedMachine()!.sshHost && selectedMachine()!.node.allowed_roots.length > 1}>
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
                <Each of={selectedMachine()!.node.allowed_roots} key={(r) => r}>
                  {(root) => (
                    <Action
                      size="xs"
                      variant="subtle"
                      active={inside(root(), currentDir())}
                      text={root()}
                      on={() => {
                        const mach = selectedMachine();
                        if (mach) void browseDir(mach, root());
                      }}
                    />
                  )}
                </Each>
              </View>
            </If>

            {/* Breadcrumbs */}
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
              <Each of={splitBreadcrumbs(currentDir())} key={(c) => c.path}>
                {(crumb, idx) => {
                  const isLast = () => idx() === splitBreadcrumbs(currentDir()).length - 1;
                  const allowed = () => canNavigateTo(selectedMachine(), crumb().path);
                  return (
                    <View style={{ ...row, gap: 2 }}>
                      <If when={idx() > 0}>
                        <Text style={{ fontFamily: 'monospace', fontSize: 11, color: colors().muted }}>
                          /
                        </Text>
                      </If>
                      <View
                        role="button"
                        onPress={() => {
                          const mach = selectedMachine();
                          if (mach && allowed()) void browseDir(mach, crumb().path);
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
                            fontFamily: 'monospace',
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

            {/* Folder list */}
            <Scroll
              style={{ flex: 1, minWidth: 0 }}
              contentStyle={{ width: '100%', minWidth: 0, padding: 8, gap: 2 }}
            >
              <If when={addingFolder()}>
                <View
                  testID="launcher-new-folder-row"
                  style={{
                    ...row,
                    paddingHorizontal: 9,
                    paddingVertical: 5,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: colors().jade,
                    backgroundColor: colors().soft,
                    gap: 6,
                    marginBottom: 4,
                  }}
                >
                  <Icon name="folderPlus" size={14} color={colors().jade} />
                  <Input
                    testID="launcher-new-folder-input"
                    autoFocus
                    placeholder={t('launcher.newFolderPlaceholder')}
                    value={newFolderName()}
                    onChange={(e) => newFolderName.set(e.value)}
                    onSubmit={() => void createNewFolder()}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        addingFolder.set(false);
                        newFolderName.set('');
                      }
                    }}
                    style={{
                      flex: 1,
                      height: 26,
                      fontFamily: 'monospace',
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
                    on={() => void createNewFolder()}
                  />
                </View>
              </If>

              <If when={dirError()}>
                <Text style={{ fontSize: 11.5, color: colors().danger, padding: 6 }}>
                  {dirError()}
                </Text>
              </If>

              <If
                when={folders().length > 0}
                else={
                  <Text style={{ fontSize: 12, color: colors().muted, padding: 12, lineHeight: 18 }}>
                    {loadingDir() ? t('common.loading') : t('launcher.emptyDir')}
                  </Text>
                }
              >
                <Each of={folders()} key={(entry) => entry.name}>
                  {(entry) => {
                    const fullPath = () => joinPath(currentDir(), entry().name);
                    const isSelected = () => selectedPath() === fullPath();
                    const branch = () => {
                      const mach = selectedMachine();
                      if (!mach || mach.sshHost) return null;
                      return gitCache()[gitKey(mach.nodeId, fullPath())]?.branch ?? null;
                    };
                    return (
                      <View
                        role="button"
                        testID={'launcher-folder-' + safeTestId(entry().name)}
                        accessibilityLabel={entry().name}
                        onPress={(e) => {
                          const mach = selectedMachine();
                          if (!mach) return;
                          if (e.clickCount >= 2) {
                            void browseDir(mach, fullPath());
                          } else {
                            selectedPath.set(fullPath());
                          }
                        }}
                        hoverStyle={{ backgroundColor: colors().hover }}
                        style={{
                          ...row,
                          minHeight: 36,
                          paddingHorizontal: 9,
                          paddingVertical: 5,
                          gap: 8,
                          borderRadius: 8,
                          borderCurve: 'continuous',
                          backgroundColor: isSelected() ? colors().subtle : 'transparent',
                          borderWidth: isSelected() ? 1 : 0,
                          borderColor: isSelected() ? colors().lineStrong : 'transparent',
                          cursor: 'pointer',
                        }}
                      >
                        <Icon
                          name="folder"
                          size={14}
                          color={isSelected() ? colors().jade : colors().secondary}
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
                            <View
                              style={{
                                paddingHorizontal: 6,
                                paddingVertical: 1,
                                borderRadius: 5,
                                backgroundColor: '#A78BFA1C',
                              }}
                            >
                              <Text
                                style={{
                                  fontFamily: 'monospace',
                                  fontSize: 10.5,
                                  color: '#A78BFA',
                                }}
                              >
                                {'⎇ ' + br()}
                              </Text>
                            </View>
                          )}
                        </If>
                        <View
                          role="button"
                          testID={'launcher-enter-' + safeTestId(entry().name)}
                          accessibilityLabel={'Enter ' + entry().name}
                          onPress={() => {
                            const mach = selectedMachine();
                            if (mach) void browseDir(mach, fullPath());
                          }}
                          hoverStyle={{ backgroundColor: colors().lineStrong }}
                          style={{
                            paddingHorizontal: 5,
                            paddingVertical: 3,
                            borderRadius: 4,
                            cursor: 'pointer',
                          }}
                        >
                          <Icon name="chevronRight" size={12} color={colors().muted} />
                        </View>
                      </View>
                    );
                  }}
                </Each>
              </If>
            </Scroll>

            {/* Folder footer note */}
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
                    fontFamily: 'monospace',
                    fontSize: 11,
                    color: colors().ink,
                    numberOfLines: 1,
                  }}
                >
                  {t('launcher.currentPath', { path: selectedPath() || '—' })}
                </Text>
                <If when={selectedMachine()?.nodeId === 'local' && w.host}>
                  <Action
                    size="xs"
                    variant="subtle"
                    id="launcher-pick-local"
                    text={t('launcher.pickLocal')}
                    on={() => void pickLocalFolder()}
                  />
                </If>
              </View>
              <Text style={{ fontSize: 10.5, color: colors().muted, lineHeight: 15 }}>
                {selectedMachine()?.nodeId === 'local' && w.host
                  ? t('picker.grantHint')
                  : selectedMachine()?.group === 'cloud'
                    ? t('launcher.noteCloud')
                    : selectedMachine()?.sshHost
                      ? t('launcher.noteSsh')
                      : t('launcher.noteRemote')}
              </Text>
            </View>
          </View>

          {/* Column 3: Launch */}
          <View
            testID="launcher-col-launch"
            style={{
              width: compact() ? 240 : 312,
              flexShrink: 0,
              minHeight: 0,
            }}
          >
            <View
              style={{
                ...row,
                height: 38,
                paddingHorizontal: 14,
                borderBottomWidth: 1,
                borderColor: colors().line,
                gap: 8,
              }}
            >
              <View
                style={{
                  width: 18,
                  height: 18,
                  borderRadius: 9,
                  backgroundColor: colors().jade,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Text style={{ fontSize: 10, fontWeight: 700, color: '#04110C' }}>3</Text>
              </View>
              <Text style={{ fontSize: 11.5, fontWeight: 700, color: colors().jade }}>
                {t('launcher.stepLaunch')}
              </Text>
            </View>

            <Scroll
              style={{ flex: 1, minWidth: 0 }}
              contentStyle={{ width: '100%', minWidth: 0, padding: 8, gap: 2 }}
            >
              {/* Terminal */}
              <View
                role="button"
                testID="launcher-item-term"
                accessibilityLabel={t('launcher.itemTerm')}
                onPress={() => harness.set('term')}
                hoverStyle={{ backgroundColor: colors().hover }}
                style={{
                  ...row,
                  minHeight: 38,
                  paddingHorizontal: 9,
                  paddingVertical: 6,
                  gap: 9,
                  borderRadius: 8,
                  borderCurve: 'continuous',
                  backgroundColor: harness() === 'term' ? colors().subtle : 'transparent',
                  borderWidth: harness() === 'term' ? 1 : 0,
                  borderColor: harness() === 'term' ? colors().lineStrong : 'transparent',
                  cursor: 'pointer',
                }}
              >
                <Text style={{ fontFamily: 'monospace', fontSize: 13, color: colors().jade, width: 20 }}>
                  ›_
                </Text>
                <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                  <Text
                    style={{
                      fontSize: 12.5,
                      fontWeight: 600,
                      color: harness() === 'term' ? colors().ink : colors().secondary,
                    }}
                  >
                    {t('launcher.itemTerm')}
                  </Text>
                  <Text style={{ fontSize: 10.5, color: colors().muted, numberOfLines: 1 }}>
                    {t('launcher.itemTermSub')}
                  </Text>
                </View>
              </View>

              {/* Node's Agents */}
              <Each of={selectedMachine()?.node.agents ?? []} key={(a) => a}>
                {(agentId) => {
                  const key = () => 'agent:' + agentId();
                  const active = () => harness() === key();
                  const labelText = () => friendlyAgentLabel(agentId(), catalogForSelected());
                  const native = () => nativeEntryForAgent(agentId());
                  const subText = () =>
                    native()
                      ? native()!.default_mode === 'native_pty'
                        ? t('launcher.agentDefaultNative')
                        : t('launcher.agentDefaultChat')
                      : t('launcher.agentDefaultChat');
                  return (
                    <View
                      role="button"
                      testID={'launcher-item-agent-' + safeTestId(agentId())}
                      accessibilityLabel={labelText()}
                      onPress={() => harness.set(key())}
                      hoverStyle={{ backgroundColor: colors().hover }}
                      style={{
                        ...row,
                        minHeight: 38,
                        paddingHorizontal: 9,
                        paddingVertical: 6,
                        gap: 9,
                        borderRadius: 8,
                        borderCurve: 'continuous',
                        backgroundColor: active() ? colors().subtle : 'transparent',
                        borderWidth: active() ? 1 : 0,
                        borderColor: active() ? colors().lineStrong : 'transparent',
                        cursor: 'pointer',
                      }}
                    >
                      <SessionIcon kind="acp" name={agentId()} size={15} />
                      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                        <Text
                          style={{
                            fontSize: 12.5,
                            fontWeight: 600,
                            color: active() ? colors().ink : colors().secondary,
                            numberOfLines: 1,
                          }}
                        >
                          {labelText()}
                        </Text>
                        <Text style={{ fontSize: 10.5, color: colors().muted, numberOfLines: 1 }}>
                          {subText()}
                        </Text>
                      </View>
                    </View>
                  );
                }}
              </Each>

              {/* Divider + Pin as project */}
              <If when={!anchor}>
                <View style={{ height: 1, backgroundColor: colors().line, marginVertical: 6 }} />
                <View
                  role="button"
                  testID="launcher-item-pin"
                  accessibilityLabel={t('launcher.itemPin')}
                  onPress={() => harness.set('pin')}
                  hoverStyle={{ backgroundColor: colors().hover }}
                  style={{
                    ...row,
                    minHeight: 38,
                    paddingHorizontal: 9,
                    paddingVertical: 6,
                    gap: 9,
                    borderRadius: 8,
                    borderCurve: 'continuous',
                    backgroundColor: harness() === 'pin' ? colors().subtle : 'transparent',
                    borderWidth: harness() === 'pin' ? 1 : 0,
                    borderColor: harness() === 'pin' ? colors().lineStrong : 'transparent',
                    cursor: 'pointer',
                  }}
                >
                  <View style={{ width: 20, alignItems: 'center', justifyContent: 'center' }}>
                    <Icon
                      name="pin"
                      size={14}
                      color={harness() === 'pin' ? colors().jade : colors().secondary}
                    />
                  </View>
                  <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                    <Text
                      style={{
                        fontSize: 12.5,
                        fontWeight: 600,
                        color: harness() === 'pin' ? colors().ink : colors().secondary,
                      }}
                    >
                      {t('launcher.itemPin')}
                    </Text>
                    <Text style={{ fontSize: 10.5, color: colors().muted, numberOfLines: 1 }}>
                      {t('launcher.itemPinSub')}
                    </Text>
                  </View>
                </View>
              </If>
            </Scroll>

            {/* Options area */}
            <View
              style={{
                padding: 12,
                borderTopWidth: 1,
                borderColor: colors().line,
                gap: 8,
              }}
            >
              <If when={selectedAgentId()}>
                {(aid) => {
                  const native = () => nativeEntryForAgent(aid());
                  const curMode = () => agentModeFor(aid());
                  const agentLabel = () => friendlyAgentLabel(aid(), catalogForSelected());
                  return (
                    <View style={{ gap: 8 }}>
                      <If when={native()}>
                        <Segments
                          size="xs"
                          items={['native_pty', 'structured']}
                          labels={{
                            native_pty: t('launcher.modeNative'),
                            structured: t('launcher.modeStructured'),
                          }}
                          testIDs={{
                            native_pty: 'launcher-mode-native',
                            structured: 'launcher-mode-structured',
                          }}
                          value={curMode()}
                          set={(val) =>
                            modeOverrides.update((prev) => ({
                              ...prev,
                              [aid()]: val as 'native_pty' | 'structured',
                            }))
                          }
                        />
                      </If>
                      <Text style={{ fontSize: 11, color: colors().muted, lineHeight: 16 }}>
                        {curMode() === 'native_pty'
                          ? t('launcher.modeNativeDesc', { name: agentLabel() })
                          : t('launcher.modeStructuredDesc')}
                      </Text>
                      <If when={!selectedMachine()?.sshHost}>
                        <View
                          role="button"
                          testID="launcher-worktree-flag"
                          onPress={() => {
                            if (isSelectedGitRepo()) isolateWorktree.update((v) => !v);
                          }}
                          style={{
                            ...row,
                            gap: 8,
                            opacity: isSelectedGitRepo() ? 1 : 0.45,
                            cursor: isSelectedGitRepo() ? 'pointer' : 'not-allowed',
                          }}
                        >
                          <BoxCheck
                            testID="launcher-worktree-check"
                            accessibilityLabel={t('launcher.worktreeToggle')}
                            checked={isolateWorktree() && isSelectedGitRepo()}
                            onChange={(e) => {
                              if (isSelectedGitRepo()) isolateWorktree.set(e.checked);
                            }}
                          />
                          <Text style={{ flex: 1, fontSize: 11.5, color: colors().secondary }}>
                            {isSelectedGitRepo()
                              ? t('launcher.worktreeToggle')
                              : t('launcher.worktreeNotGit')}
                          </Text>
                        </View>
                        <If when={isolateWorktree() && isSelectedGitRepo()}>
                          <Input
                            testID="launcher-worktree-name"
                            value={worktreeName()}
                            placeholder={t('launcher.worktreeNamePlaceholder')}
                            onChange={(e) => worktreeName.set(e.value)}
                            onFocus={() => promptFocused.set(true)}
                            onBlur={() => promptFocused.set(false)}
                            style={{
                              height: 30,
                              fontSize: 11.5,
                              paddingHorizontal: 8,
                              borderRadius: 7,
                              borderWidth: 1,
                              borderColor: colors().lineStrong,
                              backgroundColor: colors().subtle,
                              color: colors().ink,
                              placeholderColor: colors().muted,
                            }}
                          />
                        </If>
                      </If>
                      <Input
                        testID="launcher-initial-prompt"
                        multiline
                        value={initialPrompt()}
                        placeholder={t('launcher.initialPromptPlaceholder', { name: agentLabel() })}
                        onChange={(e) => initialPrompt.set(e.value)}
                        onFocus={() => promptFocused.set(true)}
                        onBlur={() => promptFocused.set(false)}
                        style={{
                          height: 54,
                          fontSize: 12,
                          paddingHorizontal: 8,
                          paddingVertical: 6,
                          borderRadius: 8,
                          borderWidth: 1,
                          borderColor: colors().lineStrong,
                          backgroundColor: colors().card,
                          color: colors().ink,
                          placeholderColor: colors().muted,
                        }}
                      />
                    </View>
                  );
                }}
              </If>

              <If when={harness() === 'term'}>
                <View style={{ gap: 8 }}>
                  <Text style={{ fontSize: 11, color: colors().muted, lineHeight: 16 }}>
                    {t('launcher.termDesc', { path: selectedPath() || '~' })}
                  </Text>
                  <If when={!selectedMachine()?.sshHost}>
                    <Input
                      testID="shell"
                      value={shellOverride()}
                      placeholder={t('studio.shellPath')}
                      autoCorrect={false}
                      autoCapitalize="none"
                      onChange={(e) => shellOverride.set(e.value)}
                      onFocus={() => promptFocused.set(true)}
                      onBlur={() => promptFocused.set(false)}
                      onSubmit={() => void submitLaunch()}
                      style={{
                        height: 30,
                        fontSize: 11.5,
                        fontFamily: 'monospace',
                        paddingHorizontal: 8,
                        borderRadius: 7,
                        borderWidth: 1,
                        borderColor: colors().lineStrong,
                        backgroundColor: colors().subtle,
                        color: colors().ink,
                        placeholderColor: colors().muted,
                      }}
                    />
                  </If>
                </View>
              </If>

              <If when={harness() === 'pin'}>
                <Text style={{ fontSize: 11, color: colors().muted, lineHeight: 16 }}>
                  {t('launcher.pinDesc')}
                </Text>
              </If>
            </View>
          </View>
        </View>

        {/* Footer */}
        <View
          style={{
            ...row,
            height: 56,
            paddingHorizontal: 18,
            borderTopWidth: 1,
            borderColor: colors().line,
            gap: 10,
          }}
        >
          <View testID="launcher-summary" style={{ ...row, flex: 1, minWidth: 0, gap: 6 }}>
            <If when={selectedMachine()}>
              {(m) => (
                <View
                  style={{
                    ...row,
                    gap: 5,
                    paddingHorizontal: 8,
                    paddingVertical: 3,
                    borderRadius: 6,
                    backgroundColor: colors().subtle,
                    borderWidth: 1,
                    borderColor: colors().line,
                    maxWidth: 170,
                  }}
                >
                  <Icon name={m().icon} size={12} color={colors().jade} />
                  <Text style={{ fontSize: 11.5, color: colors().ink, numberOfLines: 1 }}>
                    {m().name}
                  </Text>
                </View>
              )}
            </If>
            <Text style={{ fontSize: 11.5, color: colors().muted }}>›</Text>
            <View
              style={{
                paddingHorizontal: 8,
                paddingVertical: 3,
                borderRadius: 6,
                backgroundColor: colors().subtle,
                borderWidth: 1,
                borderColor: colors().line,
                flexShrink: 1,
                maxWidth: 280,
              }}
            >
              <Text
                style={{
                  fontFamily: 'monospace',
                  fontSize: 11.5,
                  color: colors().ink,
                  numberOfLines: 1,
                }}
              >
                {selectedPath() + (selectedGit()?.branch ? ' ⎇ ' + selectedGit()!.branch : '')}
              </Text>
            </View>
            <Text style={{ fontSize: 11.5, color: colors().muted }}>›</Text>
            <View
              style={{
                paddingHorizontal: 8,
                paddingVertical: 3,
                borderRadius: 6,
                backgroundColor: colors().subtle,
                borderWidth: 1,
                borderColor: colors().line,
                maxWidth: 200,
              }}
            >
              <Text style={{ fontSize: 11.5, color: colors().ink, numberOfLines: 1 }}>
                {summaryLaunchLabel()}
              </Text>
            </View>
          </View>
          <Action
            size="sm"
            variant="outline"
            id="launcher-cancel"
            text={t('common.cancel')}
            on={close}
          />
          <Action
            size="sm"
            primary
            id="launcher-submit"
            disabled={!canLaunch()}
            text={
              s.launching()
                ? t('launcher.launchingBtn')
                : harness() === 'pin'
                  ? t('launcher.addProjectBtn')
                  : t('launcher.launchBtn')
            }
            on={() => void submitLaunch()}
          />
        </View>
      </View>
    </Overlay>
  );
}
