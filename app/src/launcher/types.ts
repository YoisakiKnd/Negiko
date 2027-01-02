import type { Pane, SplitAxis } from '../studio';
import type { NativeAgentCatalogEntry, NodeInfo, SshHostProfile } from '../types';
import type { Glyph } from '../components/icons';

export type LaunchKind = 'acp' | 'pty' | 'pin';

export type LaunchTarget = {
  kind: LaunchKind;
  parent?: Pane;
  splitFrom?: { pane: Pane; axis: SplitAxis };
  fromTerminalMode?: boolean;
};

export type MachineOption = {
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

export const LAUNCHER_LAST_KEY = 'negiko.launcher.last';

export function safeTestId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'item';
}

export function friendlyAgentLabel(id: string, catalog?: NativeAgentCatalogEntry[]): string {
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

export function parentDirOf(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  if (!trimmed || trimmed === '/' || trimmed === '~') return trimmed || '/';
  const sepIdx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (sepIdx < 0) return trimmed;
  if (sepIdx === 0 || (sepIdx === 2 && trimmed[1] === ':')) return trimmed.slice(0, sepIdx + 1);
  return trimmed.slice(0, sepIdx);
}

export function splitBreadcrumbs(path: string): { label: string; path: string }[] {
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
