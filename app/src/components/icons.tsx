import { Canvas, Path2D } from 'nsh';
import { colors } from '../theme';

const paths = {
  // Brand & Agent marks (clean 24x24 Lucide-grade geometry)
  negiko:
    'M4.5 14.5C4.5 10.5 6 8.5 7 5l3.2 2.5c1.2-.3 2.4-.3 3.6 0L17 5c1 3.5 2.5 5.5 2.5 9.5 0 3.6-3.2 6-7.5 6s-7.5-2.4-7.5-6ZM9.5 13.5v1M14.5 13.5v1M11 16.5q1 .9 2 0M12 2.5v3.2M12 4.5c1.4-1.5 2.8-1.5 3.8-1',
  claude:
    'M12 3v18M3 12h18M5.64 5.64l12.72 12.72M18.36 5.64L5.64 18.36',
  codex:
    'M9.2 10.4V5.8C9.2 3.1 14.8 3.1 14.8 5.8V7.5M12 8.8L16 6.5C18.3 5.1 21.1 10 18.8 11.3L17.3 12.2M14.8 10.4L18.8 12.7C21.1 14 18.3 18.9 16 17.5L14.5 16.7M14.8 13.6V18.2C14.8 20.9 9.2 20.9 9.2 18.2V16.5M12 15.2L8 17.5C5.7 18.9 2.9 14 5.2 12.7L6.7 11.8M9.2 13.6L5.2 11.3C2.9 10 5.7 5.1 8 6.5L9.5 7.3',
  codexPrompt:
    'M7.5 19h9a4.5 4.5 0 0 0 .9-8.9A5.5 5.5 0 0 0 6.8 8.3 4 4 0 0 0 7.5 19ZM8.5 11.5l2.2 2-2.2 2M12.5 15.5h3',
  antigravity:
    'M4.5 19.5C7 12.5 9.6 4.5 12 4.5s5 8 7.5 15M8.2 15.5c2.2-1.8 5.4-1.8 7.6 0',
  openai:
    'M9.4 10.4V5.8a2.8 2.8 0 0 1 5.6 0v1.8M12 8.9l4-2.3a2.8 2.8 0 0 1 2.8 4.8l-1.5.9M14.6 10.4l4 2.3a2.8 2.8 0 0 1-2.8 4.8l-1.5-.9M14.6 13.6v4.6a2.8 2.8 0 0 1-5.6 0v-1.8M12 15.1l-4 2.3a2.8 2.8 0 0 1-2.8-4.8l1.5-.9M9.4 13.6l-4-2.3a2.8 2.8 0 0 1 2.8-4.8l1.5.9',
  anthropic: 'M4.5 19L10 5h2.2l5.5 14M6.8 14.2h6.8M14.2 5l5.3 14',
  deepseek:
    'M3.5 13.5c1.2-4.2 4.8-7 9-7 4 0 7 2.5 7.8 6.2-1.8.8-3.4.3-4.6-.8-.8 3.2-3.5 5.6-7.2 5.6-2.5 0-4.3-1.4-5-4ZM14.5 10.2h.01M8 14.2c1.2.8 2.8.8 4 0',
  moonshot:
    'M12 4.5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15ZM3.5 14.5c4.5 2.2 12.5 1.2 17-3.5M7 9.5h6M9 13h5',
  zai: 'M5 5.5h14L5 18.5h14M13.5 12h5.5',
  openrouter:
    'M4 12h6.5l4-5.5H20M17.5 4l2.5 2.5-2.5 2.5M10.5 12l4 5.5H20M17.5 15l2.5 2.5-2.5 2.5',
  aihubmix:
    'M4 17l1.8-9 4.2 4 2-6 2 6 4.2-4L20 17H4ZM5.5 20h13',
  siliconflow:
    'M3 15c2.5-5 5-5 7.5 0s5 5 7.5 0 3-5 3-5M3 10c2.5-3.5 5-3.5 7.5 0s5 3.5 7.5 0',
  xai: 'M5 4.5l14 15M19 4.5l-5.8 6.3M10.8 13.2L5 19.5M15.5 4.5H19',
  azure: 'M4 18.5L10.8 5l4.2 8.2-3.2 2.3H20L13.5 5M4 18.5h7.8',
  github:
    'M9 19c-4 1.2-4-2-5.5-2.5M15 21v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21',
  ollama:
    'M8.5 9V4.5c0-1 1.5-1 1.8.2L11 7.5h2l.7-2.8c.3-1.2 1.8-1.2 1.8-.2V9a5.5 5.5 0 0 1 2 4.2V16a4 4 0 0 1-4 4h-3a4 4 0 0 1-4-4v-2.8A5.5 5.5 0 0 1 8.5 9ZM10 13.5h.01M14 13.5h.01M11 16h2',
  pi: 'M4 8.5c.8-2 2.2-2.5 4.5-2.5h11.5M9.5 6L7.5 19M15.5 6v10.5c0 2 1.2 2.8 3 2',
  agy: 'M12 3.5L20 19.5h-3.6L12 10.7 7.6 19.5H4L12 3.5ZM8.5 16h7',
  gemini:
    'M12 2.5C12.8 9 15 11.2 21.5 12 15 12.8 12.8 15 12 21.5 11.2 15 9 12.8 2.5 12 9 11.2 11.2 9 12 2.5Z',
  opencode:
    'M7 4H4v16h3M17 4h3v16h-3M10 9l-3 3 3 3M14 9l3 3-3 3',
  harness:
    'M12 8V4.5M9.5 4.5h5M6 8h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2ZM9 12.5v1.5M15 12.5v1.5M2 13.5h2M20 13.5h2',

  // Core navigation & UI icons (24x24 Lucide standard)
  bot: 'M12 8V4H8M5 8h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2ZM2 14h1M21 14h1M9 13v2M15 13v2',
  studio:
    'M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5ZM9 3v18M9 12h11',
  panelRight:
    'M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5ZM15 3v18',
  columns:
    'M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5ZM12 3v18',
  rows:
    'M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5ZM3 12h18',
  pin: 'M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6a1 1 0 0 1 1-1h1V3H7v2h1a1 1 0 0 1 1 1v4.76Z',
  maximize: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7',
  minimize: 'M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7',
  bookmark: 'M6 4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18l-6-4-6 4V4Z',
  grid: 'M4 4h6.5v6.5H4V4ZM13.5 4H20v6.5h-6.5V4ZM4 13.5h6.5V20H4v-6.5ZM13.5 13.5H20V20h-6.5v-6.5Z',
  sparkles:
    'M10 3.5l1.7 4.8 4.8 1.7-4.8 1.7L10 16.5l-1.7-4.8L3.5 10l4.8-1.7L10 3.5ZM18 14v6M15 17h6',
  fileText:
    'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6ZM14 2v6h6M8 13h8M8 17h6',
  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6ZM14 2v6h6',
  compass:
    'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM16.24 7.76l-2.12 6.36-6.36 2.12 2.12-6.36 6.36-2.12Z',
  externalLink:
    'M15 3h6v6M10 14L21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6',
  arrowUp: 'M12 19V5M5 12l7-7 7 7',
  arrowDown: 'M12 5v14M19 12l-7 7-7-7',
  arrowLeft: 'M19 12H5M12 19l-7-7 7-7',
  arrowRight: 'M5 12h14M12 5l7 7-7 7',
  smartphone: 'M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2ZM12 18h.01',
  inbox: 'M22 12h-6l-2 3h-4l-2-3H2M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11Z',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7ZM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  eyeOff:
    'M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-10-8-10-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 10 8 10 8a18.5 18.5 0 0 1-2.16 3.19M14.12 14.12a3 3 0 1 1-4.24-4.24M1 1l22 22',
  mic: 'M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3ZM19 10v2a7 7 0 0 1-14 0v-2M12 19v3M8 22h8',
  qrCode: 'M3 3h6v6H3V3ZM15 3h6v6h-6V3ZM3 15h6v6H3v-6ZM15 15h2v2h-2v-2ZM19 15h2v2h-2v-2ZM15 19h2v2h-2v-2ZM19 19h2v2h-2v-2Z',
  filePlus:
    'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6ZM14 2v6h6M12 18v-6M9 15h6',
  minus: 'M5 12h14',
  rotateCcw: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5',
  archive: 'M3 4h18v4H3V4ZM5 8v11a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8M10 12h4',
  gitCommit: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM3 12h6M15 12h6',

  plus: 'M12 5v14M5 12h14',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM20 20l-4.35-4.35',
  folder:
    'M3 7a2 2 0 0 1 2-2h4.2l2 2.4H19a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z',
  folderOpen:
    'M3 18V6a2 2 0 0 1 2-2h4.2l2 2.4H19a2 2 0 0 1 2 2V10M3 18l2.2-7.5A1.5 1.5 0 0 1 6.6 9.5h13.8a1 1 0 0 1 .95 1.3L19.4 18a2 2 0 0 1-1.9 1.5H4.5A1.5 1.5 0 0 1 3 18Z',
  paperclip:
    'M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48',
  image:
    'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM8.5 8.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3ZM21 15l-5-5L5 21',
  sliders:
    'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
  send: 'M12 19V5M5 12l7-7 7 7',
  stop: 'M6 6h12v12H6V6Z',
  copy: 'M9 9h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2ZM5 15H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v1',
  refresh: 'M21 12a9 9 0 1 1-2.64-6.36L21 8M21 3v5h-5',
  edit: 'M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5Z',
  trash: 'M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M6 6l1 14a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-14M10 11v6M14 11v6',
  terminal: 'M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5ZM8 9l3 3-3 3M13 15h3',
  gitBranch:
    'M6 3v12M18 6a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM18 12a6 6 0 0 1-6 6H9',
  code: 'M16 18l6-6-6-6M8 6l-6 6 6 6',
  check: 'M20 6L9 17l-5-5',
  close: 'M18 6L6 18M6 6l12 12',
  chevronRight: 'M9 18l6-6-6-6',
  chevronDown: 'M6 9l6 6 6-6',
  chevronLeft: 'M15 18l-6-6 6-6',
  chevronUp: 'M18 15l-6-6-6 6',
  settings:
    'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2ZM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41',
  moon: 'M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z',
  shield: 'M12 2.5L4.5 5.5v6c0 5 3.2 8.7 7.5 10 4.3-1.3 7.5-5 7.5-10v-6L12 2.5ZM9 12l2 2 4-4',
  globe:
    'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM2 12h20M12 2a15 15 0 0 1 4 10 15 15 0 0 1-4 10 15 15 0 0 1-4-10 15 15 0 0 1 4-10Z',
  cpu: 'M6 6h12v12H6V6ZM9.5 9.5h5v5h-5v-5ZM9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4',
  play: 'M6 4l14 8-14 8V4Z',
  atSign:
    'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8',
  server:
    'M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5ZM4 15a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4ZM8 7h.01M8 17h.01',
  folderPlus:
    'M3 7a2 2 0 0 1 2-2h4.2l2 2.4H19a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7ZM12 11v6M9 14h6',
  command:
    'M7 4a3 3 0 1 0 3 3v10a3 3 0 1 0-3-3h10a3 3 0 1 0-3 3V7a3 3 0 1 0 3 3H7',
  bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9ZM13.73 21a2 2 0 0 1-3.46 0',
  activity: 'M22 12h-4l-3 9L9 3l-3 9H2',
  grip: 'M9 5h.01M9 12h.01M9 19h.01M15 5h.01M15 12h.01M15 19h.01',
  star: 'M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2Z',
  zap: 'M13 2L3 14h9l-1 8 10-12h-9l1-8Z',
  lock: 'M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2ZM7 11V7a5 5 0 0 1 10 0v4',
  clock: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM12 6v6l4 2',
  database: 'M4 6c0 1.66 3.58 3 8 3s8-1.34 8-3-3.58-3-8-3-8 1.34-8 3ZM4 6v12c0 1.66 3.58 3 8 3s8-1.34 8-3V6M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3',
  layers: 'M12 2L2 7l10 5 10-5-10-5ZM2 17l10 5 10-5M2 12l10 5 10-5',
  camera: 'M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2v11ZM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z',
  users: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',
  key: 'M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777Zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4',
  target: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM12 6a6 6 0 1 0 0 12 6 6 0 0 0 0-12ZM12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z',
  quote: 'M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1ZM15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3c0 1 0 1 1 1Z',
  palette: 'M12 2a10 10 0 0 0 0 20 2 2 0 0 0 2-2v-.5a1.5 1.5 0 0 1 1.5-1.5H18a4 4 0 0 0 4-4c0-5.5-4.5-10-10-10ZM7.5 10.5h.01M10.5 7.5h.01M15.5 7.5h.01M17.5 11.5h.01',
  keyboard: 'M2 6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6ZM6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14h8',
  sort: 'M7 15l5 5 5-5M7 9l5-5 5 5',
  volume2: 'M11 5L6 9H2v6h4l5 4V5ZM15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14',
  pause: 'M6 4h4v16H6V4ZM14 4h4v16h-4V4Z',
  messageSquare: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z',
  home: 'M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1v-9.5Z',
  rocket: 'M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09ZM12 15l-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2Z',
  crosshair: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM22 12h-4M6 12H2M12 6V2M12 22v-4',
  radio: 'M4.9 19.1C1 15.2 1 8.8 4.9 4.9M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5M19.1 4.9c3.9 3.9 3.9 10.2 0 14.1M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5M12 12h.01',
  cloud: 'M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z',
  laptop: 'M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10H4V6ZM2 19h20',
  kanban: 'M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5ZM9 7v10M15 7v6',
  wand: 'M15 4V2M15 16v-2M8 9h2M20 9h2M17.8 11.8 19 13M17.8 6.2 19 5M3 21l9-9M12.2 6.2 11 5',
  drawerBottom: 'M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5ZM4 14h16M8 17h4',
  moreHorizontal: 'M5 12h.01M12 12h.01M19 12h.01',
};

export type Glyph = keyof typeof paths;

export const BRAND_GLYPH_OPTIONS: { id: Glyph; label: string }[] = [
  { id: 'codexPrompt', label: 'Codex' },
  { id: 'antigravity', label: 'Antigravity' },
  { id: 'claude', label: 'Claude' },
  { id: 'gemini', label: 'Gemini' },
  { id: 'openai', label: 'OpenAI' },
  { id: 'anthropic', label: 'Anthropic' },
  { id: 'deepseek', label: 'DeepSeek' },
  { id: 'moonshot', label: 'Moonshot' },
  { id: 'zai', label: 'Z.AI' },
  { id: 'openrouter', label: 'OpenRouter' },
  { id: 'aihubmix', label: 'AiHubMix' },
  { id: 'siliconflow', label: 'SiliconFlow' },
  { id: 'xai', label: 'xAI' },
  { id: 'azure', label: 'Azure' },
  { id: 'ollama', label: 'Ollama' },
  { id: 'github', label: 'GitHub' },
];

export function brandGlyphFor(raw: string | null | undefined, fallback: Glyph = 'sparkles'): Glyph {
  const s = (raw ?? '').trim().toLowerCase();
  if (!s) return fallback;
  if (s.includes('codex')) return 'codexPrompt';
  if (s.includes('antigravity') || s === 'agy' || s.includes(' agy')) return 'antigravity';
  if (s.includes('claude')) return 'claude';
  if (s.includes('anthropic')) return 'anthropic';
  if (s.includes('gemini') || s.includes('google')) return 'gemini';
  if (s.includes('azure')) return 'azure';
  if (s.includes('openai') || s.includes('gpt') || s.includes('chatgpt')) return 'openai';
  if (s.includes('deepseek')) return 'deepseek';
  if (s.includes('moonshot') || s.includes('kimi')) return 'moonshot';
  if (s.includes('z.ai') || s.includes('zai') || s.includes('glm') || s.includes('zhipu')) return 'zai';
  if (s.includes('openrouter')) return 'openrouter';
  if (s.includes('aihubmix')) return 'aihubmix';
  if (s.includes('siliconflow') || s.includes('硅基')) return 'siliconflow';
  if (s.includes('xai') || s.includes('grok')) return 'xai';
  if (s.includes('ollama')) return 'ollama';
  if (s.includes('github')) return 'github';
  if (s === 'pi' || s.startsWith('pi ') || s.endsWith('-pi')) return 'pi';
  if (s.includes('opencode')) return 'opencode';
  if (s.includes('negiko') || s.includes('hub')) return 'negiko';
  return fallback;
}

export function Icon(p: { name: Glyph; color?: string; size?: number; strokeWidth?: number }) {
  return (
    <Canvas
      style={{ width: p.size ?? 16, height: p.size ?? 16 }}
      draw={(ctx, s) => {
        ctx.scale(s.width / 24, s.height / 24);
        ctx.lineWidth = p.strokeWidth ?? 1.5;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = p.color ?? colors().secondary;
        ctx.stroke(new Path2D(paths[p.name]));
      }}
    />
  );
}

export function SessionIcon(p: {
  kind: 'acp' | 'pty';
  name: string;
  size?: number;
  agentNative?: boolean;
}) {
  const brands = {
    claude: '#F28B65',
    codex: '#2DD4BF',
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
  const showAgentBrand = p.kind === 'acp' || p.agentNative;
  return (
    <Icon
      name={!showAgentBrand ? 'terminal' : (brand() ?? 'harness')}
      color={!showAgentBrand ? colors().secondary : brand() ? brands[brand()!] : colors().jade}
      size={p.size ?? 15}
    />
  );
}
