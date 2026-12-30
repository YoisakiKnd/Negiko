import { colorScheme, setColorScheme, signal, Storage } from 'nsh';
export const dark = {
  rail: '#090B0E',
  sidebar: '#0D1016',
  canvas: '#11151C',
  card: '#161C24',
  hover: '#1D2530',
  line: '#232D3B',
  ink: '#F1F5F9',
  secondary: '#8E9BAE',
  muted: '#5B6779',
  accent: '#10B981',
  soft: '#10B98120',
  jade: '#34D399',
  amber: '#F59E0B',
  danger: '#EF4444',
};
const light = {
  rail: '#EEF2F6',
  sidebar: '#F5F7FA',
  canvas: '#FFFFFF',
  card: '#F8FAFC',
  hover: '#EFF4F9',
  line: '#E2E8F0',
  ink: '#0F172A',
  secondary: '#475569',
  muted: '#64748B',
  accent: '#0D9488',
  soft: '#0D948818',
  jade: '#0F766E',
  amber: '#B45309',
  danger: '#DC2626',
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
