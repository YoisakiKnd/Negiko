import type { Pane } from './studio';
import type { AppLocale } from './i18n';

export type Project = { node: string; path: string; sshHostId?: string | null };
export type SessionInfo = {
  id: string;
  node: string;
  sshHostId?: string | null;
  cwd: string;
  worktreePath?: string | null;
  name: string;
  kind: 'acp' | 'pty';
  driver?: 'acp' | 'pi_rpc' | null;
  externalSessionId?: string | null;
  parentId?: string;
  createdAt: number;
  updatedAt: number;
  title: string;
  renamed?: boolean;
  recipeId?: string;
  closedReason?: string | null;
};
export type SavedStudio = { pins: Project[]; sessions: SessionInfo[] };
export const projectKey = (p: Project) =>
  p.sshHostId ? JSON.stringify([p.node, p.sshHostId, p.path]) : JSON.stringify([p.node, p.path]);
export const leaf = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
export function inside(root: string, path: string) {
  const windows = /^[A-Za-z]:|^\\\\/.test(root);
  const normalize = (v: string) =>
    (windows ? v.replace(/\\/g, '/').toLowerCase() : v).replace(/\/+$/, '') + '/';
  return !!root && !path.split(/[\\/]/).includes('..') && normalize(path).startsWith(normalize(root));
}

// Compare calendar dates, not elapsed 24-hour periods (midnight and DST).
const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;

export function timestamp(ms: number, now: number, live: boolean, loc: AppLocale = 'zh-CN') {
  const t = new Date(ms),
    age = day(new Date(now)) - day(t);
  if (live || age <= 0)
    return [t.getHours(), t.getMinutes()].map((v) => String(v).padStart(2, '0')).join(':');
  if (age === 1) return loc === 'zh-CN' ? '昨天' : 'Yesterday';
  if (age <= 7) {
    return loc === 'zh-CN'
      ? '周' + '日一二三四五六'[t.getDay()]
      : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][t.getDay()];
  }
  return t.getMonth() + 1 + '/' + t.getDate();
}

export function compactAge(ms: number, now: number, _live: boolean, loc: AppLocale = 'zh-CN') {
  const diffSec = Math.max(0, Math.floor((now - ms) / 1000));
  if (diffSec < 60) return loc === 'zh-CN' ? '刚刚' : 'now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return diffMin + 'm';
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return diffHr + 'h';
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return diffDay + 'd';
  const diffMo = Math.floor(diffDay / 30);
  if (diffMo < 12) return diffMo + 'mo';
  const diffYr = Math.floor(diffDay / 365);
  return Math.max(1, diffYr) + 'y';
}

export type TreeRow = { pane: Pane; lines: boolean[]; completed?: number; expanded?: boolean };

export type ProjectGroup = {
  project: Project;
  key: string;
  pinned: boolean;
  rows: TreeRow[];
  latest: number;
  hasActive: boolean;
  hasPending: boolean;
};

interface Branch {
  pane: Pane;
  children: Branch[];
  active: boolean;
  pending: boolean;
  latest: number;
}

const branchOrder = (a: Branch, b: Branch) =>
  Number(b.pending) - Number(a.pending) || b.latest - a.latest;

function buildBranches(panes: Pane[], filter: Project | null): Branch[] {
  const nodes = new Map<string, Branch>();
  for (const p of panes) {
    if (
      filter &&
      (p.node !== filter.node ||
        (p.sshHostId ?? null) !== (filter.sshHostId ?? null) ||
        !inside(filter.path, p.cwd))
    )
      continue;
    nodes.set(p.id, {
      pane: p,
      children: [],
      active: !p.closed(),
      pending: p.status === 'Needs Input',
      latest: p.updatedAt(),
    });
  }
  const roots: Branch[] = [];
  for (const item of nodes.values()) {
    const parent = item.pane.parentId && nodes.get(item.pane.parentId);
    if (parent && parent.pane.node === item.pane.node) parent.children.push(item);
    else roots.push(item);
  }
  function summarize(item: Branch) {
    for (const child of item.children) {
      summarize(child);
      item.pending ||= child.pending;
      item.active ||= child.active;
      item.latest = Math.max(item.latest, child.latest);
    }
    item.children.sort(branchOrder);
  }
  roots.forEach(summarize);
  return roots.sort(branchOrder);
}

function appendBranchRows(rows: TreeRow[], item: Branch, lines: boolean[], expanded: Set<string>) {
  const { pane, children } = item;
  rows.push({ pane, lines });
  const live = children.filter((c) => c.active),
    done = children.filter((c) => !c.active);
  live.forEach((c, i) => appendBranchRows(rows, c, [...lines, i < children.length - 1], expanded));
  if (!done.length) return;
  const open = expanded.has(pane.id);
  rows.push({ pane, lines: [...lines, open], completed: done.length, expanded: open });
  if (open) done.forEach((c, i) => appendBranchRows(rows, c, [...lines, i < done.length - 1], expanded));
}

export function sessionGroups(
  panes: Pane[],
  filter: Project | null,
  expanded: Set<string>,
  now: number,
  loc: AppLocale = 'zh-CN',
  activeOnly = false,
) {
  const labels =
    loc === 'zh-CN'
      ? ['进行中', '今天', '昨天', '过去 7 天', '更早']
      : ['Active', 'Today', 'Yesterday', 'Last 7 days', 'Older'];
  const groups = labels.map((label) => ({
    label,
    rows: [] as TreeRow[],
  }));
  const roots = buildBranches(panes, filter);
  for (const root of roots) {
    if (activeOnly && !root.active) continue;
    const age = day(new Date(now)) - day(new Date(root.latest));
    const index = root.active ? 0 : age <= 0 ? 1 : age === 1 ? 2 : age <= 7 ? 3 : 4;
    appendBranchRows(groups[index].rows, root, [], expanded);
  }
  return groups.filter((g) => g.rows.length);
}

export function projectGroups(
  panes: Pane[],
  roots: Project[],
  pins: Project[],
  expanded: Set<string>,
  activeOnly = false,
): ProjectGroup[] {
  const pinKeys = new Set(pins.map(projectKey));
  const knownMap = new Map<string, Project>();
  for (const proj of pins) knownMap.set(projectKey(proj), proj);
  for (const proj of roots) {
    const key = projectKey(proj);
    if (!knownMap.has(key)) knownMap.set(key, proj);
  }
  const known = [...knownMap.values()];
  const groups = new Map<string, ProjectGroup>();
  const ensure = (project: Project): ProjectGroup => {
    const key = projectKey(project);
    let g = groups.get(key);
    if (!g) {
      g = {
        project,
        key,
        pinned: pinKeys.has(key),
        rows: [],
        latest: 0,
        hasActive: false,
        hasPending: false,
      };
      groups.set(key, g);
    }
    return g;
  };

  for (const proj of known) ensure(proj);

  const matchProject = (pane: Pane): Project => {
    let best: Project | null = null;
    for (const proj of known) {
      if (proj.node !== pane.node) continue;
      if ((proj.sshHostId ?? null) !== (pane.sshHostId ?? null)) continue;
      if (!inside(proj.path, pane.cwd)) continue;
      if (!best || proj.path.length > best.path.length) best = proj;
    }
    return best ?? { node: pane.node, path: pane.cwd, sshHostId: pane.sshHostId ?? null };
  };

  const branches = buildBranches(panes, null);
  for (const root of branches) {
    if (activeOnly && !root.active) continue;
    const group = ensure(matchProject(root.pane));
    appendBranchRows(group.rows, root, [], expanded);
    group.latest = Math.max(group.latest, root.latest);
    group.hasActive ||= root.active;
    group.hasPending ||= root.pending;
  }

  return [...groups.values()]
    .filter((g) => (activeOnly ? g.rows.length > 0 : g.pinned || g.rows.length > 0 || known.length > 0))
    .sort(
      (a, b) =>
        Number(b.hasPending) - Number(a.hasPending) ||
        b.latest - a.latest ||
        Number(b.pinned) - Number(a.pinned),
    );
}
