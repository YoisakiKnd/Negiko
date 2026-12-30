import { colorScheme, setColorScheme, signal, Storage } from 'nsh';

export const dark = {
  rail: '#101014',
  sidebar: '#121216',
  canvas: '#16161B',
  card: '#1C1D24',
  subtle: '#191A20',
  hover: '#22232C',
  activeRow: '#272934',
  line: '#FFFFFF12',
  lineStrong: '#FFFFFF20',
  focusRing: '#2DD4BF55',
  ink: '#F3F4F6',
  secondary: '#9497A6',
  muted: '#5E6273',
  accent: '#14B8A6',
  jade: '#2DD4BF',
  soft: '#2DD4BF18',
  userBubble: '#232530',
  amber: '#F59E0B',
  amberSoft: '#F59E0B1A',
  danger: '#F87171',
  dangerSoft: '#EF44441A',
  shadowSm: '0 1px 3px rgba(0, 0, 0, 0.32)',
  shadowMd: '0 8px 26px rgba(0, 0, 0, 0.42)',
  shadowLg: '0 22px 56px rgba(0, 0, 0, 0.60)',
};

const light = {
  rail: '#EFEFF3',
  sidebar: '#F4F4F6',
  canvas: '#FFFFFF',
  card: '#F8F9FB',
  subtle: '#F1F2F6',
  hover: '#EAECEF',
  activeRow: '#E2E5EC',
  line: '#00000012',
  lineStrong: '#00000020',
  focusRing: '#0D948844',
  ink: '#111318',
  secondary: '#575B6A',
  muted: '#8A8F9E',
  accent: '#0D9488',
  jade: '#0F766E',
  soft: '#0D948814',
  userBubble: '#EEF0F5',
  amber: '#D97706',
  amberSoft: '#D9770616',
  danger: '#DC2626',
  dangerSoft: '#DC262614',
  shadowSm: '0 1px 2px rgba(15, 23, 42, 0.06)',
  shadowMd: '0 8px 24px rgba(15, 23, 42, 0.10)',
  shadowLg: '0 20px 48px rgba(15, 23, 42, 0.16)',
};

export type Scheme = 'dark' | 'light' | 'system';
export const scheme = signal<Scheme>('dark');
export const colors = () => (colorScheme() === 'light' ? light : dark);

export function appearance(value: Scheme) {
  setColorScheme(value);
  scheme.set(value);
  void Storage.setItem('negiko.theme', value);
}

export async function initTheme() {
  setColorScheme('dark');
  const value = await Storage.getItem('negiko.theme');
  if (value === 'light' || value === 'system' || value === 'dark') {
    scheme.set(value);
    setColorScheme(value);
  }
}
