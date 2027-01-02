import { signal, Storage } from 'nsh';
import { appLocale, t } from './i18n';
import { brandGlyphFor, type Glyph } from './components/icons';
import type { CliQuotaEntry, Provider } from './types';
import type { Workspace } from './workspace';

export type QuotaSource = 'auto' | 'local_budget' | 'provider_api' | 'hub';
export type QuotaCycle = '5h' | 'daily' | 'weekly' | 'monthly';

export type CustomQuotaWindow = {
  id: string;
  label: string;
  windowMinutes: number;
  remainingPercent: number;
  resetsAtMs?: number | null;
};

export type CustomQuotaGroup = {
  id: string;
  title: string;
  icon?: Glyph;
  plan?: string;
  subtitle?: string;
  windows: CustomQuotaWindow[];
};

export type AiQuotaConfig = {
  enabled: boolean;
  source: QuotaSource;
  label: string;
  cycle: QuotaCycle;
  budgetUsd: number;
  budgetTokens: number;
  manualUsedUsdOffset: number;
  warnPercent: number;
  balanceProviderId: string;
  customBalanceUrl: string;
  pinnedSourceId: string;
  hideFooterPct: boolean;
  customGroups: CustomQuotaGroup[];
};

export type ProviderBalanceSnapshot = {
  ok: boolean;
  providerName: string;
  remainingUsd: number | null;
  totalUsd: number | null;
  usedUsd: number | null;
  updatedAt: number;
  error?: string;
};

export type QuotaViewModel = {
  title: string;
  primaryMetric: string;
  remainingPercent: number;
  usedPercent: number;
  status: 'normal' | 'warn' | 'depleted';
  subLeft: string;
  subRight: string;
  sourceKind: 'hub' | 'provider_api' | 'local_budget';
};

export type QuotaWindowRow = {
  id: string;
  label: string;
  remainingPercent: number;
  timeRemainingRatio: number;
  resetText: string;
  status: 'normal' | 'warn' | 'depleted';
};

export type QuotaSourceSection = {
  subtitle?: string;
  rows: QuotaWindowRow[];
};

export type QuotaSourceGroup = {
  id: string;
  title: string;
  icon: Glyph;
  plan?: string;
  sections: QuotaSourceSection[];
};

export type QuotaPopoverModel = {
  groups: QuotaSourceGroup[];
  pinnedGroup: QuotaSourceGroup;
  pinnedRow: QuotaWindowRow;
  pinnedPercent: number;
  pinnedIcon: Glyph;
  hideFooterPct: boolean;
  cpuPercent: number | null;
  memSummary: string;
};

export const QUOTA_STORAGE_KEY = 'negiko.ai.quota.prefs';

export const DEFAULT_QUOTA_CONFIG: AiQuotaConfig = {
  enabled: true,
  source: 'auto',
  label: '',
  cycle: 'monthly',
  budgetUsd: 20,
  budgetTokens: 2_000_000,
  manualUsedUsdOffset: 0,
  warnPercent: 20,
  balanceProviderId: '',
  customBalanceUrl: '',
  pinnedSourceId: '',
  hideFooterPct: false,
  customGroups: [],
};

export const quotaPrefs = signal<AiQuotaConfig>({ ...DEFAULT_QUOTA_CONFIG });
export const providerBalance = signal<ProviderBalanceSnapshot | null>(null);
export const cliQuotaEntries = signal<CliQuotaEntry[]>([]);
export const localCpuPercent = signal<number | null>(null);
export const localMemSummary = signal<string>('');
export const quotaRefreshing = signal(false);

function sanitizeNumber(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function normalizeCustomGroups(raw: unknown): CustomQuotaGroup[] {
  if (!Array.isArray(raw)) return [];
  const out: CustomQuotaGroup[] = [];
  for (const item of raw.slice(0, 12)) {
    if (!item || typeof item !== 'object') continue;
    const g = item as Record<string, unknown>;
    const id = typeof g.id === 'string' && g.id.trim() ? g.id.trim() : '';
    const title = typeof g.title === 'string' && g.title.trim() ? g.title.trim().slice(0, 40) : '';
    if (!id || !title) continue;
    const rawWins = Array.isArray(g.windows) ? g.windows : [];
    const windows: CustomQuotaWindow[] = [];
    for (const w of rawWins.slice(0, 6)) {
      if (!w || typeof w !== 'object') continue;
      const rw = w as Record<string, unknown>;
      const wid = typeof rw.id === 'string' && rw.id.trim() ? rw.id.trim() : `w-${windows.length}`;
      const wlabel = typeof rw.label === 'string' && rw.label.trim() ? rw.label.trim().slice(0, 24) : '7d';
      windows.push({
        id: wid,
        label: wlabel,
        windowMinutes: sanitizeNumber(rw.windowMinutes, 10080, 1, 525_600),
        remainingPercent: sanitizeNumber(rw.remainingPercent, 100, 0, 100),
        resetsAtMs: typeof rw.resetsAtMs === 'number' && Number.isFinite(rw.resetsAtMs) ? rw.resetsAtMs : null,
      });
    }
    if (!windows.length) continue;
    out.push({
      id,
      title,
      icon: typeof g.icon === 'string' && g.icon.trim() ? (g.icon.trim() as Glyph) : undefined,
      plan: typeof g.plan === 'string' && g.plan.trim() ? g.plan.trim().slice(0, 24) : undefined,
      subtitle: typeof g.subtitle === 'string' && g.subtitle.trim() ? g.subtitle.trim().slice(0, 40) : undefined,
      windows,
    });
  }
  return out;
}

function normalizeQuotaConfig(raw: Partial<AiQuotaConfig> | null | undefined): AiQuotaConfig {
  const src = raw ?? {};
  const source: QuotaSource =
    src.source === 'local_budget' || src.source === 'provider_api' || src.source === 'hub'
      ? src.source
      : 'auto';
  const cycle: QuotaCycle =
    src.cycle === '5h' || src.cycle === 'daily' || src.cycle === 'weekly' || src.cycle === 'monthly'
      ? src.cycle
      : 'monthly';
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_QUOTA_CONFIG.enabled,
    source,
    label: typeof src.label === 'string' ? src.label.slice(0, 48) : '',
    cycle,
    budgetUsd: sanitizeNumber(src.budgetUsd, DEFAULT_QUOTA_CONFIG.budgetUsd, 0.1, 100_000),
    budgetTokens: sanitizeNumber(
      src.budgetTokens,
      DEFAULT_QUOTA_CONFIG.budgetTokens,
      1_000,
      1_000_000_000,
    ),
    manualUsedUsdOffset: sanitizeNumber(src.manualUsedUsdOffset, 0, 0, 100_000),
    warnPercent: sanitizeNumber(src.warnPercent, DEFAULT_QUOTA_CONFIG.warnPercent, 1, 90),
    balanceProviderId: typeof src.balanceProviderId === 'string' ? src.balanceProviderId : '',
    customBalanceUrl: typeof src.customBalanceUrl === 'string' ? src.customBalanceUrl.trim() : '',
    pinnedSourceId: typeof src.pinnedSourceId === 'string' ? src.pinnedSourceId : '',
    hideFooterPct: typeof src.hideFooterPct === 'boolean' ? src.hideFooterPct : false,
    customGroups: normalizeCustomGroups(src.customGroups),
  };
}

export async function initQuotaPrefs(): Promise<void> {
  try {
    const raw = await Storage.getItem(QUOTA_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<AiQuotaConfig>;
    quotaPrefs.set(normalizeQuotaConfig(parsed));
  } catch {
    /* ignore malformed stored quota prefs */
  }
}

export function updateQuotaPrefs(patch: Partial<AiQuotaConfig>): void {
  const next = normalizeQuotaConfig({ ...quotaPrefs(), ...patch });
  quotaPrefs.set(next);
  void Storage.setItem(QUOTA_STORAGE_KEY, JSON.stringify(next));
}

export function formatCompactTokens(tokens: number): string {
  const n = Math.max(0, Math.round(tokens));
  if (n >= 1_000_000) {
    const val = n / 1_000_000;
    return (val >= 10 ? val.toFixed(0) : val.toFixed(1).replace(/\.0$/, '')) + 'M';
  }
  if (n >= 1_000) {
    const val = n / 1_000;
    return (val >= 100 ? val.toFixed(0) : val.toFixed(1).replace(/\.0$/, '')) + 'K';
  }
  return String(n);
}

function formatUsd(amount: number): string {
  const n = Math.max(0, amount);
  if (n >= 100) return '$' + n.toFixed(0);
  if (n >= 10) return '$' + n.toFixed(2).replace(/\.00$/, '');
  return '$' + n.toFixed(2);
}

function cycleBoundsMs(cycle: QuotaCycle, now = Date.now()): { start: number; end: number } {
  if (cycle === '5h') {
    const len = 5 * 3600_000;
    const start = Math.floor(now / len) * len;
    return { start, end: start + len };
  }
  const d = new Date(now);
  if (cycle === 'daily') {
    d.setHours(0, 0, 0, 0);
    const start = d.getTime();
    return { start, end: start + 86_400_000 };
  }
  if (cycle === 'weekly') {
    const day = d.getDay();
    const diff = (day + 6) % 7;
    d.setDate(d.getDate() - diff);
    d.setHours(0, 0, 0, 0);
    const start = d.getTime();
    return { start, end: start + 7 * 86_400_000 };
  }
  d.setDate(1);
  d.setHours(0, 0, 0, 0);
  const start = d.getTime();
  const nextMonth = new Date(d.getFullYear(), d.getMonth() + 1, 1);
  return { start, end: nextMonth.getTime() };
}

function cycleStartMs(cycle: QuotaCycle, now = Date.now()): number {
  return cycleBoundsMs(cycle, now).start;
}

function cycleLabel(cycle: QuotaCycle): string {
  if (cycle === '5h') return t('quota.window5h');
  if (cycle === 'daily') return t('quota.windowDaily');
  if (cycle === 'weekly') return t('quota.windowWeekly');
  return t('quota.windowMonthly');
}

const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatResetLabel(resetsAtMs: number | null | undefined, now = Date.now()): string {
  if (!resetsAtMs || !Number.isFinite(resetsAtMs)) return '';
  const diff = resetsAtMs - now;
  const d = new Date(resetsAtMs);
  if (diff < 86_400_000) {
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return t('quota.resetsAt', { time: `${hh}:${mm}` });
  }
  const dateText =
    appLocale() === 'zh-CN'
      ? `${d.getMonth() + 1}月${d.getDate()}日`
      : `${EN_MONTHS[d.getMonth()] ?? ''} ${d.getDate()}`;
  return t('quota.resetsAt', { time: dateText });
}

function formatWindowMinutesLabel(windowMinutes: number, fallback: string): string {
  if (windowMinutes >= 280 && windowMinutes <= 320) return t('quota.window5h');
  if (windowMinutes >= 9600 && windowMinutes <= 10800) return t('quota.window7d');
  if (windowMinutes >= 1380 && windowMinutes <= 1500) return t('quota.windowDaily');
  if (windowMinutes >= 40000) return t('quota.windowMonthly');
  return fallback;
}

function computeTimeRemainingRatio(
  resetsAtMs: number | null | undefined,
  windowMinutes: number,
  now = Date.now(),
): number {
  if (!resetsAtMs || !Number.isFinite(resetsAtMs) || windowMinutes <= 0) return 0.5;
  const totalMs = windowMinutes * 60_000;
  const remainingMs = Math.max(0, resetsAtMs - now);
  return Math.max(0.03, Math.min(0.97, remainingMs / totalMs));
}

function statusForPct(remPct: number, warnPercent: number): 'normal' | 'warn' | 'depleted' {
  if (remPct <= 5) return 'depleted';
  if (remPct <= warnPercent) return 'warn';
  return 'normal';
}

export function computeLocalCycleUsage(
  w: Workspace,
  cycle: QuotaCycle,
): { tokens: number; costUsd: number } {
  const since = cycleStartMs(cycle);
  let tokens = 0;
  let costUsd = 0;

  for (const bot of w.bots()) {
    const seenMsgs = new Set<string>();
    const activeMsgs = bot.thread().messages;
    const activeDetails = bot.details();
    for (const msg of activeMsgs) {
      seenMsgs.add(msg.id);
      if (msg.created_at_ms && msg.created_at_ms < since) continue;
      const d = activeDetails[msg.id];
      if (!d) continue;
      if (d.usage) {
        tokens += (d.usage.input_tokens ?? 0) + (d.usage.output_tokens ?? 0);
      }
      const cost = (d as { cost_usd?: number | null }).cost_usd;
      if (typeof cost === 'number' && Number.isFinite(cost)) {
        costUsd += cost;
      }
    }
    for (const topic of bot.topics()) {
      if (topic.id === bot.activeTopicId()) continue;
      if (topic.updated && topic.updated < since) continue;
      const msgs = topic.history?.messages ?? [];
      const details = topic.details ?? {};
      for (const msg of msgs) {
        if (seenMsgs.has(msg.id)) continue;
        seenMsgs.add(msg.id);
        if (msg.created_at_ms && msg.created_at_ms < since) continue;
        const d = details[msg.id];
        if (!d) continue;
        if (d.usage) {
          tokens += (d.usage.input_tokens ?? 0) + (d.usage.output_tokens ?? 0);
        }
        const cost = (d as { cost_usd?: number | null }).cost_usd;
        if (typeof cost === 'number' && Number.isFinite(cost)) {
          costUsd += cost;
        }
      }
    }
    const draft = bot.draft();
    if (draft?.usage) {
      tokens += (draft.usage.input_tokens ?? 0) + (draft.usage.output_tokens ?? 0);
    }
  }

  for (const pane of w.studio.panes()) {
    const paneUpdated = pane.updatedAt();
    for (const turn of pane.turns()) {
      const data = turn.data();
      const stamp = turn.startedAt || paneUpdated;
      if (stamp && stamp < since) continue;
      if (data.usage) {
        tokens += (data.usage.input_tokens ?? 0) + (data.usage.output_tokens ?? 0);
      }
      const cost = (data as { cost_usd?: number | null }).cost_usd;
      if (typeof cost === 'number' && Number.isFinite(cost)) {
        costUsd += cost;
      }
    }
  }

  return { tokens, costUsd };
}

export function detectBalanceEndpoint(provider?: Provider | null, customUrl?: string): {
  url: string;
  vendor: 'openrouter' | 'deepseek' | 'moonshot' | 'siliconflow' | 'custom';
  name: string;
} | null {
  if (customUrl && /^https?:\/\//i.test(customUrl.trim())) {
    return {
      url: customUrl.trim(),
      vendor: 'custom',
      name: provider?.display_name || 'API',
    };
  }
  if (!provider) return null;
  const hay = (provider.display_name + ' ' + provider.provider_id).toLowerCase();
  if (hay.includes('openrouter')) {
    return { url: 'https://openrouter.ai/api/v1/credits', vendor: 'openrouter', name: provider.display_name };
  }
  if (hay.includes('deepseek')) {
    return { url: 'https://api.deepseek.com/user/balance', vendor: 'deepseek', name: provider.display_name };
  }
  if (hay.includes('moonshot') || hay.includes('kimi')) {
    return { url: 'https://api.moonshot.cn/v1/users/me/balance', vendor: 'moonshot', name: provider.display_name };
  }
  if (hay.includes('siliconflow') || hay.includes('硅基')) {
    return { url: 'https://api.siliconflow.cn/v1/user/info', vendor: 'siliconflow', name: provider.display_name };
  }
  return null;
}

function parseProviderBalancePayload(
  vendor: 'openrouter' | 'deepseek' | 'moonshot' | 'siliconflow' | 'custom',
  providerName: string,
  json: Record<string, any>,
): ProviderBalanceSnapshot | null {
  const now = Date.now();
  if (vendor === 'openrouter' && json?.data) {
    const total = Number(json.data.total_credits);
    const used = Number(json.data.total_usage ?? 0);
    if (Number.isFinite(total)) {
      return {
        ok: true,
        providerName,
        totalUsd: total,
        usedUsd: Number.isFinite(used) ? used : 0,
        remainingUsd: Math.max(0, total - (Number.isFinite(used) ? used : 0)),
        updatedAt: now,
      };
    }
  }
  if (vendor === 'deepseek' && Array.isArray(json?.balance_infos)) {
    const info =
      json.balance_infos.find((b: any) => b?.currency === 'USD') ?? json.balance_infos[0];
    const rem = Number(info?.total_balance);
    if (Number.isFinite(rem)) {
      return {
        ok: true,
        providerName,
        totalUsd: null,
        usedUsd: null,
        remainingUsd: rem,
        updatedAt: now,
      };
    }
  }
  if (vendor === 'moonshot' && json?.data) {
    const rem = Number(json.data.available_balance);
    if (Number.isFinite(rem)) {
      return {
        ok: true,
        providerName,
        totalUsd: null,
        usedUsd: null,
        remainingUsd: rem,
        updatedAt: now,
      };
    }
  }
  if (vendor === 'siliconflow' && json?.data) {
    const rem = Number(json.data.totalBalance ?? json.data.balance);
    if (Number.isFinite(rem)) {
      return {
        ok: true,
        providerName,
        totalUsd: null,
        usedUsd: null,
        remainingUsd: rem,
        updatedAt: now,
      };
    }
  }
  const data = json?.data ?? json;
  const remaining = Number(
    data?.remaining_usd ??
      data?.available_balance ??
      data?.total_balance ??
      data?.balance ??
      data?.remaining,
  );
  const total = Number(data?.total_usd ?? data?.total_credits ?? data?.hard_limit_usd ?? data?.quota);
  const used = Number(data?.used_usd ?? data?.total_usage ?? data?.used);
  if (Number.isFinite(remaining) || Number.isFinite(total)) {
    const resolvedTotal = Number.isFinite(total) ? total : null;
    const resolvedUsed = Number.isFinite(used) ? used : null;
    const resolvedRem = Number.isFinite(remaining)
      ? remaining
      : resolvedTotal != null && resolvedUsed != null
        ? Math.max(0, resolvedTotal - resolvedUsed)
        : null;
    return {
      ok: true,
      providerName,
      totalUsd: resolvedTotal,
      usedUsd: resolvedUsed,
      remainingUsd: resolvedRem,
      updatedAt: now,
    };
  }
  return null;
}

export async function refreshAiQuota(
  w: Workspace,
  opts?: { includeMonitor?: boolean },
): Promise<void> {
  if (quotaRefreshing()) return;
  quotaRefreshing.set(true);
  try {
    const tasks: Promise<void>[] = [];

    // 1. Local CLI real rate-limit probe (Codex sessions + auth plan)
    if (w.local.nodes().some((n) => n.online)) {
      tasks.push(
        w
          .requestLocal({ op: 'cli.quota_probe' })
          .then((r) => {
            if (r.op === 'cli.quota_state') cliQuotaEntries.set(r.entries);
          })
          .catch(() => {}),
      );
    }

    // 2. On-demand local CPU snapshot (only when user opens Popover or clicks Refresh!)
    if (opts?.includeMonitor) {
      const nid = w.local.nodes().find((n) => n.online)?.node_id ?? w.nodes[0]?.node_id;
      if (nid) {
        tasks.push(
          w.studio
            .request(nid, { op: 'monitor.query' })
            .then((r) => {
              if (r.op === 'monitor.snapshot') {
                localCpuPercent.set(Math.round(r.cpu_percent));
                if (r.mem_total_bytes > 0) {
                  const usedGb = (r.mem_used_bytes / 1_073_741_824).toFixed(1);
                  const totalGb = (r.mem_total_bytes / 1_073_741_824).toFixed(0);
                  localMemSummary.set(`${usedGb}/${totalGb}G`);
                }
              }
            })
            .catch(() => {}),
        );
      }
    }

    // 3. Hub usage & provider balance API
    const cfg = quotaPrefs();
    if (cfg.source === 'hub' || (cfg.source === 'auto' && w.mode() === 'Cloud' && w.account())) {
      tasks.push(w.refreshUsage().catch(() => {}));
    }

    if (cfg.source !== 'hub' && cfg.source !== 'local_budget') {
      const chosenProvider =
        (cfg.balanceProviderId
          ? w.providers.find((p) => p.provider_id === cfg.balanceProviderId)
          : null) ??
        w.providers.find((p) => detectBalanceEndpoint(p) !== null) ??
        null;
      const endpoint = detectBalanceEndpoint(chosenProvider, cfg.customBalanceUrl);
      if (endpoint && typeof fetch === 'function') {
        tasks.push(
          fetch(endpoint.url, { method: 'GET', headers: { accept: 'application/json' } })
            .then(async (res) => {
              if (!res.ok) {
                providerBalance.set({
                  ok: false,
                  providerName: endpoint.name,
                  remainingUsd: null,
                  totalUsd: null,
                  usedUsd: null,
                  updatedAt: Date.now(),
                  error: `HTTP ${res.status}`,
                });
                return;
              }
              const body = (await res.json()) as Record<string, any>;
              const snap = parseProviderBalancePayload(endpoint.vendor, endpoint.name, body);
              if (snap) providerBalance.set(snap);
            })
            .catch(() => {}),
        );
      }
    }

    await Promise.all(tasks);
  } finally {
    quotaRefreshing.set(false);
  }
}

export function computeQuotaView(w: Workspace): QuotaViewModel {
  const cfg = quotaPrefs();
  const customTitle = cfg.label.trim();
  const local = computeLocalCycleUsage(w, cfg.cycle);
  const cycText = cycleLabel(cfg.cycle);

  const hubUsage = w.usage();
  if (hubUsage && (cfg.source === 'hub' || (cfg.source === 'auto' && w.mode() === 'Cloud'))) {
    const remPct =
      hubUsage.remaining_percent != null
        ? Math.max(0, Math.min(100, Math.round(hubUsage.remaining_percent)))
        : 100;
    const usedPct = 100 - remPct;
    const status = statusForPct(remPct, cfg.warnPercent);
    const primaryMetric =
      hubUsage.remaining_percent != null
        ? t('quota.remainingPct', { pct: remPct })
        : formatCompactTokens(hubUsage.daily_used_tokens ?? local.tokens) + ' tok';
    const usedSummary =
      hubUsage.daily_used_tokens != null
        ? formatCompactTokens(hubUsage.daily_used_tokens) + ' tok'
        : formatCompactTokens(local.tokens) + ' tok';
    return {
      title: customTitle || t('quota.title'),
      primaryMetric,
      remainingPercent: remPct,
      usedPercent: usedPct,
      status,
      subLeft: t('quota.usedCycle', { cycle: cycText, used: usedSummary }),
      subRight: t('quota.settingsLink') + ' ›',
      sourceKind: 'hub',
    };
  }

  const bal = providerBalance();
  if (
    bal?.ok &&
    bal.remainingUsd != null &&
    (cfg.source === 'provider_api' || cfg.source === 'auto')
  ) {
    const total = bal.totalUsd ?? Math.max(cfg.budgetUsd, bal.remainingUsd);
    const remPct =
      total > 0 ? Math.max(0, Math.min(100, Math.round((bal.remainingUsd / total) * 100))) : 100;
    const usedPct = 100 - remPct;
    const status = statusForPct(remPct, cfg.warnPercent);
    const primaryMetric =
      bal.totalUsd != null
        ? `${formatUsd(bal.remainingUsd)} / ${formatUsd(bal.totalUsd)}`
        : formatUsd(bal.remainingUsd);
    return {
      title: customTitle || bal.providerName || t('quota.title'),
      primaryMetric,
      remainingPercent: remPct,
      usedPercent: usedPct,
      status,
      subLeft: t('quota.providerSynced', { name: bal.providerName }),
      subRight: t('quota.settingsLink') + ' ›',
      sourceKind: 'provider_api',
    };
  }

  const effectiveUsd = local.costUsd + cfg.manualUsedUsdOffset;
  const useUsdScale = effectiveUsd > 0 && cfg.budgetUsd > 0;
  let usedPct: number;
  let primaryMetric: string;
  if (useUsdScale) {
    const remUsd = Math.max(0, cfg.budgetUsd - effectiveUsd);
    usedPct = Math.min(100, Math.round((effectiveUsd / cfg.budgetUsd) * 100));
    primaryMetric = `${formatUsd(remUsd)} / ${formatUsd(cfg.budgetUsd)}`;
  } else {
    usedPct =
      cfg.budgetTokens > 0
        ? Math.min(100, Math.round((local.tokens / cfg.budgetTokens) * 100))
        : 0;
    primaryMetric = `${formatCompactTokens(local.tokens)} / ${formatCompactTokens(cfg.budgetTokens)} tok`;
  }
  const remainingPercent = Math.max(0, 100 - usedPct);
  const status = statusForPct(remainingPercent, cfg.warnPercent);
  const usedSummary =
    effectiveUsd > 0
      ? `${formatUsd(effectiveUsd)} · ${formatCompactTokens(local.tokens)} tok`
      : `${formatCompactTokens(local.tokens)} tok`;

  return {
    title: customTitle || t('quota.title'),
    primaryMetric,
    remainingPercent,
    usedPercent: usedPct,
    status,
    subLeft: t('quota.usedCycle', { cycle: cycText, used: usedSummary }),
    subRight: t('quota.settingsLink') + ' ›',
    sourceKind: 'local_budget',
  };
}

function iconForSource(raw: string, fallback: Glyph = 'sparkles'): Glyph {
  return brandGlyphFor(raw, fallback);
}

export function computeQuotaPopoverModel(w: Workspace): QuotaPopoverModel {
  const cfg = quotaPrefs();
  const now = Date.now();
  const groups: QuotaSourceGroup[] = [];

  // 1. Live local CLI probed quota groups (e.g. Codex 5h + 7d)
  for (const entry of cliQuotaEntries()) {
    const rows: QuotaWindowRow[] = entry.windows.map((win) => {
      const rem = Math.max(0, Math.min(100, Math.round(win.remaining_percent)));
      return {
        id: `${entry.cli_id}:${win.id}`,
        label: formatWindowMinutesLabel(win.window_minutes, win.label),
        remainingPercent: rem,
        timeRemainingRatio: computeTimeRemainingRatio(win.resets_at_ms, win.window_minutes, now),
        resetText: formatResetLabel(win.resets_at_ms, now),
        status: statusForPct(rem, cfg.warnPercent),
      };
    });
    if (rows.length > 0) {
      groups.push({
        id: `cli:${entry.cli_id}`,
        title: entry.label,
        icon: iconForSource(entry.cli_id, 'terminal'),
        plan: entry.plan ?? undefined,
        sections: [{ rows }],
      });
    }
  }

  // 2. Cloud Hub quota group (if signed in with usage)
  const hubUsage = w.usage();
  if (hubUsage && hubUsage.remaining_percent != null) {
    const rem = Math.max(0, Math.min(100, Math.round(hubUsage.remaining_percent)));
    const bounds = cycleBoundsMs('daily', now);
    const totalMs = Math.max(1, bounds.end - bounds.start);
    groups.push({
      id: 'hub',
      title: 'Negiko Hub',
      icon: 'negiko',
      plan: 'team',
      sections: [
        {
          rows: [
            {
              id: 'hub:daily',
              label: t('quota.windowDaily'),
              remainingPercent: rem,
              timeRemainingRatio: Math.max(0.03, Math.min(0.97, (bounds.end - now) / totalMs)),
              resetText: formatResetLabel(bounds.end, now),
              status: statusForPct(rem, cfg.warnPercent),
            },
          ],
        },
      ],
    });
  }

  // 3. Provider API Balance group (if synced)
  const bal = providerBalance();
  if (bal?.ok && bal.remainingUsd != null) {
    const total = bal.totalUsd ?? Math.max(cfg.budgetUsd, bal.remainingUsd);
    const rem = total > 0 ? Math.max(0, Math.min(100, Math.round((bal.remainingUsd / total) * 100))) : 100;
    const bounds = cycleBoundsMs('monthly', now);
    const totalMs = Math.max(1, bounds.end - bounds.start);
    groups.push({
      id: 'provider_api',
      title: bal.providerName || 'API',
      icon: iconForSource(bal.providerName, 'sparkles'),
      plan: 'API',
      sections: [
        {
          rows: [
            {
              id: 'provider:bal',
              label: formatUsd(bal.remainingUsd),
              remainingPercent: rem,
              timeRemainingRatio: Math.max(0.03, Math.min(0.97, (bounds.end - now) / totalMs)),
              resetText: formatResetLabel(bounds.end, now),
              status: statusForPct(rem, cfg.warnPercent),
            },
          ],
        },
      ],
    });
  }

  // 4. User Custom / Calibrated Quota Groups
  for (const cg of cfg.customGroups) {
    const rows: QuotaWindowRow[] = cg.windows.map((win) => {
      const rem = Math.max(0, Math.min(100, Math.round(win.remainingPercent)));
      const fallbackReset = now + Math.round(win.windowMinutes * 60_000 * 0.5);
      const resetMs = win.resetsAtMs ?? fallbackReset;
      return {
        id: `${cg.id}:${win.id}`,
        label: win.label,
        remainingPercent: rem,
        timeRemainingRatio: computeTimeRemainingRatio(resetMs, win.windowMinutes, now),
        resetText: formatResetLabel(resetMs, now),
        status: statusForPct(rem, cfg.warnPercent),
      };
    });
    groups.push({
      id: `custom:${cg.id}`,
      title: cg.title,
      icon: cg.icon ?? iconForSource(cg.title, 'sparkles'),
      plan: cg.plan,
      sections: [{ subtitle: cg.subtitle, rows }],
    });
  }

  // 5. Local Cycle Budget Group (always included so popover is never empty)
  const vm = computeQuotaView(w);
  const bounds = cycleBoundsMs(cfg.cycle, now);
  const totalMs = Math.max(1, bounds.end - bounds.start);
  groups.push({
    id: 'local_budget',
    title: cfg.label.trim() || t('quota.title'),
    icon: cfg.label.trim() ? iconForSource(cfg.label, 'zap') : 'zap',
    plan: 'local',
    sections: [
      {
        rows: [
          {
            id: 'local:cycle',
            label: cycleLabel(cfg.cycle),
            remainingPercent: vm.remainingPercent,
            timeRemainingRatio: Math.max(0.03, Math.min(0.97, (bounds.end - now) / totalMs)),
            resetText: formatResetLabel(bounds.end, now),
            status: vm.status,
          },
        ],
      },
    ],
  });

  const pinnedGroup =
    groups.find((g) => g.id === cfg.pinnedSourceId) ?? groups[0];
  const flatRows = pinnedGroup.sections.flatMap((s) => s.rows);
  // Prefer 7d / secondary window for pinned pill when available, else first row
  const pinnedRow =
    flatRows.find((r) => r.id.endsWith(':secondary')) ?? flatRows[0];

  return {
    groups,
    pinnedGroup,
    pinnedRow,
    pinnedPercent: pinnedRow?.remainingPercent ?? 100,
    pinnedIcon: pinnedGroup.icon,
    hideFooterPct: cfg.hideFooterPct,
    cpuPercent: localCpuPercent(),
    memSummary: localMemSummary(),
  };
}
