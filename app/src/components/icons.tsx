import { Canvas, Path2D } from 'nsh';
import { colors } from '../theme';
const paths = {
  claude: 'M12 2v20M2 12h20M5 5l14 14M5 19L19 5M8 3l8 18M3 8l18 8M3 16l18-8M8 21l8-18',
  codex: 'M12 2l9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 22V12M7 5v9l9 5M17 5v9l-5 3',
  pi: 'M2 9q1-3 5-3h15M9 6l-2 13M16 6v10q0 5 5 2',
  agy: 'M12 3l9 18h-4.5l-4.5-9-4.5 9H3L12 3zM8 16h8',
  gemini: 'M12 2Q13 11 22 12Q13 13 12 22Q11 13 2 12Q11 11 12 2Z',
  opencode: 'M7 4H3v16h4M17 4h4v16h-4M10 9l-3 3 3 3m4-6 3 3-3 3',
  bot: 'M12 3v4M9 3h3M6 7h12q2 0 2 2v9q0 2-2 2H6q-2 0-2-2V9q0-2 2-2M1 12v3m22-3v3M9 12v2m6-2v2M10 17h4',
  studio: 'M3 4h18v16H3zM9 4v16m0-10h12',
  plus: 'M5 12h14M12 5v14',
  search: 'M18 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M16 15l5 6',
  folder: 'M2 6q0-2 2-2h5l3 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2z',
  folderOpen: 'M3 19V5h6l3 3h8v3M3 19l3-8h17l-3 8z',
  paperclip: 'M21 11l-9 9a6 6 0 0 1-9-8l10-10a4 4 0 0 1 6 6L9 18a2 2 0 0 1-3-3l9-9',
  image: 'M3 3h18v18H3zM3 18l5-5 3 3 5-6 5 6M8 7a1 1 0 1 0 0 2 1 1 0 1 0 0-2',
  sliders: 'M4 6h5m4 0h7M4 12h10m4 0h2M4 18h2m4 0h10M10 4v4m6 2v4m-8 2v4',
  send: 'M12 20V4M5 11l7-7 7 7',
  stop: 'M6 6h12v12H6z',
  copy: 'M8 8h13v13H8zM15 5V3H3v12h2',
  refresh: 'M20 10a8 8 0 1 0-1 7M20 4v6h-6',
  edit: 'M4 16L17 3l4 4-13 13-5 1zM14 6l4 4',
  trash: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  terminal: 'M3 4h18v16H3zM7 9l3 3-3 3m6 0h4',
  gitBranch: 'M6 3v13m0 0a3 3 0 1 0 0 6 3 3 0 1 0 0-6M9 18q9 0 9-9m0 0a3 3 0 1 0 0-6 3 3 0 1 0 0 6',
  code: 'M7 7l-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  check: 'M4 12l5 5L20 6',
  close: 'M5 5l14 14M19 5L5 19',
  chevronRight: 'M9 6l6 6-6 6',
  chevronDown: 'M6 9l6 6 6-6',
  settings:
    'M10 2h4l1 3 3 1 3 1 1 4-3 2 1 4-3 3-4-1-2 3-4-2-1-3-4-2v-5l3-2 1-3zM16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1',
  moon: 'M20 15A9 9 0 0 1 9 3a9 9 0 1 0 11 12',
  shield: 'M12 2l9 4v6q-1 6-9 10-8-4-9-10V6zM8 12l3 3 5-6',
  globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2q-8 10 0 20 8-10 0-20',
  cpu: 'M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
  play: 'M6 3l15 9-15 9z',
  atSign: 'M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0M16 9v5q3 5 6-2a10 10 0 1 0-5 9',
};
export type Glyph = keyof typeof paths;
export function Icon(p: { name: Glyph; color?: string; size?: number }) {
  return (
    <Canvas
      style={{ width: p.size ?? 18, height: p.size ?? 18 }}
      draw={(ctx, s) => {
        ctx.scale(s.width / 24, s.height / 24);
        ctx.lineWidth = 1.75;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = p.color ?? colors().secondary;
        ctx.stroke(new Path2D(paths[p.name]));
      }}
    />
  );
}

export function SessionIcon(p: { kind: 'acp' | 'pty'; name: string }) {
  const brands = {
    claude: '#F28B65',
    codex: '#34D399',
    pi: '#E5A8FF',
    agy: '#38BDF8',
    gemini: '#609BFF',
    opencode: '#A78BFA',
  };
  const brand = () =>
    (Object.keys(brands) as (keyof typeof brands)[]).find((b) =>
      p.name
        .toLowerCase()
        .split(/[^a-z]+/)
        .includes(b),
    );
  return (
    <Icon
      name={p.kind === 'pty' ? 'terminal' : (brand() ?? 'bot')}
      color={p.kind === 'pty' ? colors().secondary : brand() ? brands[brand()!] : colors().jade}
      size={17}
    />
  );
}
