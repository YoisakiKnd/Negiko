import { inside } from '../sessions';
import type { Pane, Studio } from '../studio';
import { t } from '../i18n';
import type { NodeInfo } from '../types';
import { parentDirOf, type MachineOption } from './types';

export function buildMachineOptions(s: Studio, anchor?: Pane): MachineOption[] {
  const w = s.w;
  const byId = new Map<string, NodeInfo>();
  for (const n of [...w.local.nodes(), ...w.cloud.nodes()]) {
    const prev = byId.get(n.node_id);
    if (!prev || (!prev.online && n.online)) byId.set(n.node_id, n);
  }
  const lockedTo = anchor ? { nodeId: anchor.node, sshHostId: anchor.sshHostId ?? null } : null;
  const isLockedOut = (nodeId: string, sshHostId: string | null) =>
    !!lockedTo && (lockedTo.nodeId !== nodeId || lockedTo.sshHostId !== sshHostId);

  const cloudItems: MachineOption[] = [];
  const remoteItems: MachineOption[] = [];
  const localItems: MachineOption[] = [];

  for (const n of byId.values()) {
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
}

export function pickInitialMachineKey(
  s: Studio,
  list: MachineOption[],
  anchor?: Pane,
): string {
  const project = s.filter();
  if (anchor) {
    const k = anchor.sshHostId ? 'ssh:' + anchor.node + ':' + anchor.sshHostId : 'node:' + anchor.node;
    if (list.some((m) => m.key === k)) return k;
  }
  if (project) {
    const k = project.sshHostId ? 'ssh:' + project.node + ':' + project.sshHostId : 'node:' + project.node;
    if (list.some((m) => m.key === k && m.online)) return k;
  }
  const selNode = s.selectedNode();
  if (selNode) {
    const match = list.find((m) => !m.sshHost && m.nodeId === selNode && m.online);
    if (match) return match.key;
  }
  return (
    list.find((m) => m.online && !m.locked && !m.sshHost)?.key ??
    list.find((m) => m.online && !m.locked)?.key ??
    list[0]?.key ??
    ''
  );
}

export function canGoUpInMachine(mach: MachineOption | null, dir: string): boolean {
  if (!mach || !dir) return false;
  const up = parentDirOf(dir);
  if (!up || up === dir) return false;
  if (mach.sshHost) {
    const floor = (mach.sshHost.default_dir || '~').replace(/\/+$/, '');
    if (dir.replace(/\/+$/, '') === floor) return false;
    return floor === '~' ? up === '~' || up.startsWith('~/') : inside(floor, up);
  }
  return mach.node.allowed_roots.some((r) => inside(r, up));
}

export function canNavigateInMachine(mach: MachineOption | null, dest: string): boolean {
  if (!mach || !dest) return false;
  if (mach.sshHost) {
    const floor = (mach.sshHost.default_dir || '~').replace(/\/+$/, '');
    return floor === '~' ? dest === '~' || dest.startsWith('~/') : inside(floor, dest);
  }
  return mach.node.allowed_roots.some((r) => inside(r, dest));
}
