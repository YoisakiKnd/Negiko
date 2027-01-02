import { colors } from '../theme';
import type { FileEntry } from '../types';
import { monoFont, radiusTokens } from '../design/tokens';

export type TreeRow = {
  entry: FileEntry;
  fullPath: string;
  parentDir: string;
  depth: number;
  expanded: boolean;
};

export function formatBytes(bytes: number): string {
  const gib = 1024 * 1024 * 1024;
  const mib = 1024 * 1024;
  if (bytes >= gib) return (bytes / gib).toFixed(1) + ' GiB';
  if (bytes >= mib) return Math.round(bytes / mib) + ' MiB';
  return Math.round(bytes / 1024) + ' KiB';
}

export function formatRate(bps: number | null | undefined): string {
  if (bps == null) return '—';
  const mb = 1024 * 1024;
  if (bps >= mb) return (bps / mb).toFixed(1) + ' MB/s';
  if (bps >= 1024) return (bps / 1024).toFixed(1) + ' KB/s';
  return bps + ' B/s';
}

export function pctOf(used: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(100, Math.max(0, (used / total) * 100));
}

export function meterColor(pct: number): string {
  if (pct >= 90) return colors().danger;
  if (pct >= 75) return colors().amber;
  return colors().jade;
}

export async function sha256Hex(text: string): Promise<string | null> {
  try {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

const BINARY_EXTS = new Set([
  'zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar',
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'ico', 'icns', 'bmp',
  'pdf', 'wasm', 'bin', 'dylib', 'so', 'dll', 'exe', 'app', 'dmg', 'pkg',
  'mp3', 'mp4', 'mov', 'wav', 'flac', 'ttf', 'otf', 'woff', 'woff2',
]);

export const DIMMED_DIRS = new Set([
  '.git', 'node_modules', 'target', '.nsh', 'dist', 'build', '.next', '__pycache__', '.venv',
]);

export function fileExt(path: string): string {
  const base = path.split(/[\\/]/).at(-1) ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

export function isBinaryPath(path: string): boolean {
  return BINARY_EXTS.has(fileExt(path));
}

export function fileIconColor(name: string): string {
  const ext = fileExt(name);
  if (ext === 'rs' || ext === 'toml') return '#F59E0B';
  if (ext === 'ts' || ext === 'tsx') return '#60A5FA';
  if (ext === 'js' || ext === 'jsx' || ext === 'mjs' || ext === 'cjs') return '#FBBF24';
  if (ext === 'json' || ext === 'yaml' || ext === 'yml') return colors().jade;
  if (ext === 'md' || ext === 'txt') return colors().secondary;
  if (ext === 'css' || ext === 'scss' || ext === 'html') return '#C084FC';
  if (ext === 'sh' || ext === 'zsh' || ext === 'bash') return colors().jade;
  return colors().muted;
}

export function sortFileEntries(list: FileEntry[]): FileEntry[] {
  return [...list].sort((a, b) => {
    if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });
}

export function parentPathOf(path: string): string {
  const clean = path.replace(/[\\/]+$/, '');
  const idx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  return idx > 0 ? clean.slice(0, idx) : clean;
}

export function splitRelPath(rel: string): { name: string; dir: string } {
  const slash = rel.lastIndexOf('/');
  if (slash < 0) return { name: rel, dir: '' };
  return { name: rel.slice(slash + 1), dir: rel.slice(0, slash) };
}

export function compactInputStyle() {
  return {
    flex: 1,
    height: 28,
    fontSize: 12,
    paddingHorizontal: 8,
    borderRadius: radiusTokens().control,
    borderCurve: 'continuous' as const,
    borderWidth: 1,
    borderColor: colors().lineStrong,
    color: colors().ink,
    placeholderColor: colors().muted,
    backgroundColor: colors().subtle,
  };
}

export { monoFont };
