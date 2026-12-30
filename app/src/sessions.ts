import type { Pane } from './studio';
export type Project = { node: string; path: string };
export type SessionInfo = {
  id: string;
  node: string;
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
export const projectKey = (p: Project) => JSON.stringify([p.node, p.path]);
export const leaf = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
export function inside(root: string, path: string) {
  const windows = /^[A-Za-z]:|^\\\\/.test(root);
  const normalize = (v: string) =>
    (windows ? v.replace(/\\/g, '/').toLowerCase() : v).replace(/\/+$/, '') + '/';
  return !!root && !path.split(/[\\/]/).includes('..') && normalize(path).startsWith(normalize(root));
}
// Compare calendar dates, not elapsed 24-hour periods (midnight and DST).
const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;
export function timestamp(ms: number, now: number, live: boolean) {
  const t = new Date(ms),
    age = day(new Date(now)) - day(t);
  if (live || age <= 0)
    return [t.getHours(), t.getMinutes()].map((v) => String(v).padStart(2, '0')).join(':');
  if (age === 1) return '昨天';
  if (age <= 7) return '周' + '日一二三四五六'[t.getDay()];
  return t.getMonth() + 1 + '/' + t.getDate();
}
export type TreeRow = { pane: Pane; lines: boolean[]; completed?: number; expanded?: boolean };
interface Branch {
  pane: Pane;
  children: Branch[];
  active: boolean;
  pending: boolean;
  latest: number;
}
export function sessionGroups(
  panes: Pane[],
  filter: Project | null,
  expanded: Set<string>,
  now: number,
) {
  const nodes = new Map<string, Branch>();
  for (const p of panes) {
    if (filter && (p.node !== filter.node || !inside(filter.path, p.cwd))) continue;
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
  const order = (a: Branch, b: Branch) => Number(b.pending) - Number(a.pending) || b.latest - a.latest;
  function summarize(item: Branch) {
    for (const child of item.children) {
      summarize(child);
      item.pending ||= child.pending;
      item.active ||= child.active;
      item.latest = Math.max(item.latest, child.latest);
    }
    item.children.sort(order);
  }
  function append(rows: TreeRow[], item: Branch, lines: boolean[]) {
    const { pane, children } = item;
    rows.push({ pane, lines });
    const live = children.filter((c) => c.active),
      done = children.filter((c) => !c.active);
    live.forEach((c, i) => append(rows, c, [...lines, i < children.length - 1]));
    if (!done.length) return;
    const open = expanded.has(pane.id);
    rows.push({ pane, lines: [...lines, open], completed: done.length, expanded: open });
    if (open) done.forEach((c, i) => append(rows, c, [...lines, i < done.length - 1]));
  }
  const groups = ['进行中', '今天', '昨天', '过去 7 天', '更早'].map((label) => ({
    label,
    rows: [] as TreeRow[],
  }));
  roots.forEach(summarize);
  for (const root of roots.sort(order)) {
    const age = day(new Date(now)) - day(new Date(root.latest));
    const index = root.active ? 0 : age <= 0 ? 1 : age === 1 ? 2 : age <= 7 ? 3 : 4;
    append(groups[index].rows, root, []);
  }
  return groups.filter((g) => g.rows.length);
}
