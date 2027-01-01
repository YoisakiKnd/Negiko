import type { CustomThemeOverrides } from '../theme';
import type { NegikoSettings } from '../types';
import { DEFAULT_V7_SETTINGS } from '../workspace';

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Expected an object');
  return value as Record<string, unknown>;
}

// The node can add fields to a section. Only back up and restore client preferences,
// never forward an arbitrary settings tree (including unknown node fields) to settings.patch.
export function snapshotSettings(input: unknown): NegikoSettings {
  const source = object(input);
  const result: Record<string, Record<string, unknown>> = {};
  for (const [section, defaults] of Object.entries(DEFAULT_V7_SETTINGS)) {
    const fields =
      source[section] === undefined && section === 'terminal'
        ? {}
        : object(source[section]);
    const clean: Record<string, unknown> = {};
    for (const [key, fallback] of Object.entries(defaults)) {
      const value =
        fields[key] === undefined &&
        (fallback === null || key === 'no_proxy' || section === 'terminal')
          ? fallback
          : fields[key];
      if (fallback === null ? value !== null && typeof value !== 'string' : typeof value !== typeof fallback)
        throw Error('Invalid setting: ' + key);
      if (typeof value === 'number' && (!Number.isSafeInteger(value) || value < 0))
        throw Error('Invalid number: ' + key);
      clean[key] = value;
    }
    result[section] = clean;
  }
  const settings = result as NegikoSettings;
  const { general, chat, web_search } = settings;
  if (!['last', 'Bot', 'Studio'].includes(general.startup_view) ||
      !['enter', 'mod_enter'].includes(chat.send_key) ||
      !['commands_only', 'collapsed', 'auto'].includes(chat.tool_expand) ||
      ![70, 80, 90].includes(chat.auto_compact_pct) ||
      !['follow_up', 'steer'].includes(chat.inflight_behavior) ||
      !['duckduckgo', 'brave', 'tavily', 'searxng'].includes(web_search.engine) ||
      (web_search.secret_name && !/^\$\{SECRET:[A-Z0-9_]{1,64}\}$/.test(web_search.secret_name)))
    throw Error('Invalid preference');
  return settings;
}

function validateTheme(input: unknown): CustomThemeOverrides {
  const overrides = object(input);
  for (const [key, value] of Object.entries(overrides)) {
    const valid = typeof value === 'string' && (key === 'borderContrast'
      ? ['subtle', 'standard', 'high'].includes(value)
      : ['accent', 'canvas', 'card'].includes(key) && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value));
    if (!valid) throw Error('Invalid theme override');
  }
  return overrides as CustomThemeOverrides;
}

export function parseBackup(raw: string) {
  const data = object(JSON.parse(raw));
  // The previous export button wrote just the v7 settings object.
  if (!('v7Settings' in data)) return { settings: snapshotSettings(data), theme: undefined };
  if (data.version !== undefined && data.version !== 1) throw Error('Unsupported backup version');
  return {
    settings: snapshotSettings(data.v7Settings),
    theme: data.customTheme === undefined ? undefined : validateTheme(data.customTheme),
  };
}
