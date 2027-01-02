import { Clipboard, effect, host, Scroll, signal, Text, View } from 'nsh';
import { Input, Popover } from 'nsh/base';
import { colors } from '../theme';
import { appLocale, t, tProtocol, tScope } from '../i18n';
import {
  protocols,
  scopes,
  uuid,
  type AgentDefinition,
  type AgentDriver,
  type CliAccountKind,
  type CliAccountProfile,
  type CliDefaultAccountStatus,
  type NodeConfig,
  type Provider,
  type Scope,
} from '../types';
import type { SettingsCategory, Workspace } from '../workspace';
import { Action, BoxCheck, Flag, PillSwitch, Segments, label, row, wrap } from '../components/kit';
import { FluidReveal, StatusDot } from '../design/Primitives';
import { brandGlyphFor, Icon } from '../components/icons';
import { EASE_FLUID, MOTION_FAST, PRESS_SCALE, SPRING_TACTILE } from '../design/motion';
import { CapabilityTestCard, FilledField, type CapabilityTestResult } from './MasterDetailKit';

const scopePath = (scope: Scope) =>
  scope === 'shared' ? 'admin/providers/shared' : 'providers/personal';

type ProviderPreset = {
  id: string;
  label: () => string;
  name: string;
  subtitleZh: string;
  subtitleEn: string;
  url: string;
  keyUrl: string;
  protocol: Provider['protocol'];
  bearer: boolean;
  badgeColor: string;
  badgeText: string;
};

const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'openai',
    label: () => 'OpenAI',
    name: 'OpenAI',
    subtitleZh: 'OpenAI 的 GPT 与推理模型',
    subtitleEn: 'GPT & reasoning models by OpenAI',
    url: 'https://api.openai.com/v1',
    keyUrl: 'https://platform.openai.com/api-keys',
    protocol: 'openai_responses',
    bearer: false,
    badgeColor: '#10A37F',
    badgeText: 'OA',
  },
  {
    id: 'anthropic',
    label: () => 'Anthropic',
    name: 'Anthropic',
    subtitleZh: 'Claude 系列编程与对话模型',
    subtitleEn: 'Claude models by Anthropic',
    url: 'https://api.anthropic.com',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    protocol: 'anthropic_messages',
    bearer: false,
    badgeColor: '#D97757',
    badgeText: 'AN',
  },
  {
    id: 'gemini',
    label: () => 'Google Gemini',
    name: 'Google Gemini',
    subtitleZh: 'Google Gemini 多模态模型',
    subtitleEn: 'Multimodal models by Google',
    url: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keyUrl: 'https://aistudio.google.com/apikey',
    protocol: 'openai_completions',
    bearer: false,
    badgeColor: '#4285F4',
    badgeText: 'GM',
  },
  {
    id: 'aihubmix',
    label: () => 'AiHubMix',
    name: 'AiHubMix',
    subtitleZh: '一站式多厂商模型路由聚合',
    subtitleEn: 'Unified multi-provider model gateway',
    url: 'https://aihubmix.com/v1',
    keyUrl: 'https://aihubmix.com/token',
    protocol: 'openai_completions',
    bearer: false,
    badgeColor: '#6366F1',
    badgeText: 'AH',
  },
  {
    id: 'deepseek',
    label: () => 'DeepSeek',
    name: 'DeepSeek',
    subtitleZh: 'DeepSeek 通用与深度思考模型',
    subtitleEn: 'DeepSeek chat & reasoning models',
    url: 'https://api.deepseek.com/v1',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    protocol: 'openai_completions',
    bearer: false,
    badgeColor: '#4D6BFE',
    badgeText: 'DS',
  },
  {
    id: 'moonshot',
    label: () => 'Moonshot',
    name: 'Moonshot',
    subtitleZh: '月之暗面 Kimi 长上下文模型',
    subtitleEn: 'Moonshot Kimi long-context models',
    url: 'https://api.moonshot.cn/v1',
    keyUrl: 'https://platform.moonshot.cn/console/api-keys',
    protocol: 'openai_completions',
    bearer: false,
    badgeColor: '#38BDF8',
    badgeText: 'MS',
  },
  {
    id: 'zai',
    label: () => 'Z.AI Coding Plan',
    name: 'Z.AI Coding Plan',
    subtitleZh: '智谱 Z.AI 编程专属套餐接口',
    subtitleEn: 'Z.AI dedicated coding plan endpoint',
    url: 'https://open.bigmodel.cn/api/coding/paas/v4',
    keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
    protocol: 'openai_completions',
    bearer: false,
    badgeColor: '#0EA5E9',
    badgeText: 'ZA',
  },
  {
    id: 'kimi-coding',
    label: () => 'Kimi Coding Plan',
    name: 'Kimi Coding Plan',
    subtitleZh: 'Kimi 编程订阅专属接口',
    subtitleEn: 'Kimi Coding Plan Anthropic-compatible API',
    url: 'https://api.kimi.com/coding/v1',
    keyUrl: 'https://www.kimi.com/coding',
    protocol: 'anthropic_messages',
    bearer: false,
    badgeColor: '#818CF8',
    badgeText: 'KC',
  },
  {
    id: 'openrouter',
    label: () => 'OpenRouter',
    name: 'OpenRouter',
    subtitleZh: '聚合全球主流开源与闭源模型',
    subtitleEn: 'Unified API across 200+ models',
    url: 'https://openrouter.ai/api/v1',
    keyUrl: 'https://openrouter.ai/keys',
    protocol: 'openai_completions',
    bearer: false,
    badgeColor: '#8B5CF6',
    badgeText: 'OR',
  },
  {
    id: 'siliconflow',
    label: () => 'SiliconFlow',
    name: 'SiliconFlow',
    subtitleZh: '硅基流动高速推理云平台',
    subtitleEn: 'High-throughput model inference cloud',
    url: 'https://api.siliconflow.cn/v1',
    keyUrl: 'https://cloud.siliconflow.cn/account/ak',
    protocol: 'openai_completions',
    bearer: false,
    badgeColor: '#A855F7',
    badgeText: 'SF',
  },
  {
    id: 'xai',
    label: () => 'xAI Grok',
    name: 'xAI Grok',
    subtitleZh: 'xAI Grok 实时推理与代码模型',
    subtitleEn: 'Grok models by xAI',
    url: 'https://api.x.ai/v1',
    keyUrl: 'https://console.x.ai/',
    protocol: 'openai_responses',
    bearer: false,
    badgeColor: '#CBD5E1',
    badgeText: 'xA',
  },
  {
    id: 'azure',
    label: () => 'Azure OpenAI',
    name: 'Azure OpenAI',
    subtitleZh: '微软 Azure 企业级部署端点',
    subtitleEn: 'Microsoft Azure OpenAI deployment',
    url: 'https://YOUR_RESOURCE.openai.azure.com/openai/v1',
    keyUrl: 'https://portal.azure.com/',
    protocol: 'openai_responses',
    bearer: false,
    badgeColor: '#0284C7',
    badgeText: 'AZ',
  },
  {
    id: 'ollama',
    label: () => t('providers.preset.ollama'),
    name: 'Ollama',
    subtitleZh: '本机私有运行的开源大模型',
    subtitleEn: 'Run open-source models locally',
    url: 'http://127.0.0.1:11434/v1',
    keyUrl: 'https://ollama.com/',
    protocol: 'openai_completions',
    bearer: false,
    badgeColor: '#94A3B8',
    badgeText: 'OL',
  },
];

type BuiltinCliMeta = {
  id: string;
  label: string;
  defaultCommand: string;
  defaultArgs: string[];
  defaultDriver: AgentDriver;
  defaultTuiCommand: string;
  loginProgram: string;
  loginArgs: string[];
  homeEnvKey: string;
};

const BUILTIN_CLIS: BuiltinCliMeta[] = [
  {
    id: 'codex',
    label: 'Codex CLI',
    defaultCommand: 'npx',
    defaultArgs: ['-y', '@zed-industries/codex-acp'],
    defaultDriver: 'acp',
    defaultTuiCommand: 'codex',
    loginProgram: 'codex',
    loginArgs: ['login'],
    homeEnvKey: 'CODEX_HOME',
  },
  {
    id: 'claude',
    label: 'Claude Code',
    defaultCommand: 'npx',
    defaultArgs: ['-y', '@zed-industries/claude-agent-acp'],
    defaultDriver: 'acp',
    defaultTuiCommand: 'claude',
    loginProgram: 'claude',
    loginArgs: [],
    homeEnvKey: 'CLAUDE_CONFIG_DIR',
  },
  {
    id: 'gemini',
    label: 'Gemini CLI',
    defaultCommand: 'gemini',
    defaultArgs: ['--experimental-acp'],
    defaultDriver: 'acp',
    defaultTuiCommand: 'gemini',
    loginProgram: 'gemini',
    loginArgs: [],
    homeEnvKey: 'GEMINI_CLI_HOME',
  },
  {
    id: 'pi',
    label: 'Pi',
    defaultCommand: 'pi',
    defaultArgs: ['--mode', 'rpc'],
    defaultDriver: 'pi_rpc',
    defaultTuiCommand: 'pi',
    loginProgram: 'pi',
    loginArgs: [],
    homeEnvKey: 'PI_HOME',
  },
];

function canonicalCliKey(id: string): string {
  const lower = id.trim().toLowerCase();
  if (lower === 'claude-code' || lower === 'claude_code') return 'claude';
  return lower;
}

export function ProvidersMasterDetail(props: {
  w: Workspace;
  onNavigate?: (cat: SettingsCategory) => void;
}) {
  const { w } = props;
  const admin = () => w.account()?.role === 'admin';
  const available = () =>
    (Object.keys(scopes) as Scope[]).filter((s) =>
      s === 'local' ? !!w.host : s === 'personal' ? !!w.account() : admin(),
    );

  const stageMode = signal<'provider' | 'cli'>('provider');
  const search = signal('');
  const addMenuOpen = signal(false);
  const batchMode = signal(false);
  const batchSelected = signal<string[]>([]);

  // Provider selection & form state
  const selectedId = signal<string | null>(null);
  const activePresetId = signal<string | null>(null);
  const pinnedIds = signal(w.providers.filter((p) => p.pinned).map((p) => p.provider_id));
  const disabledIds = signal(w.providers.filter((p) => p.disabled).map((p) => p.provider_id));

  const scope = signal<Scope>(w.mode() === 'Local' ? 'local' : 'personal');
  const protocol = signal<Provider['protocol']>('openai_responses');
  const name = signal('');
  const url = signal('');
  const key = signal('');
  const showKey = signal(false);
  const models = signal('');
  const bearer = signal(false);
  const timeoutSec = signal('120');
  const keyRoutes = signal('');
  const fallbackChain = signal('');
  const advancedOpen = signal(false);
  const modelSearch = signal('');
  const editing = signal('');
  const found = signal<Provider['models']>([]);

  const testCap = signal('probe_list');
  const testInput = signal('Hello');
  const testRunning = signal(false);
  const testResult = signal<CapabilityTestResult | null>(null);

  // CLI / ACP & Multi-Account state
  const targetNodeId = () => w.local.nodes()[0]?.node_id ?? w.nodes[0]?.node_id ?? 'local';
  const configState = signal<NodeConfig | null>(null);
  const cliDefaults = signal<CliDefaultAccountStatus[]>([]);
  const cliProfiles = signal<CliAccountProfile[]>([]);
  const cliActiveByCli = () => {
    const map: Record<string, string> = {};
    for (const d of cliDefaults()) {
      if (d.active_profile_id) map[canonicalCliKey(d.cli_id)] = d.active_profile_id;
    }
    return map;
  };

  const selectedCliId = signal<string>('codex');
  const cliCreatingNew = signal(false);
  const cliAdvancedOpen = signal(false);
  const cliDefId = signal('codex');
  const cliDefLabel = signal('Codex CLI');
  const cliDefDriver = signal<AgentDriver>('acp');
  const cliDefCmd = signal('');
  const cliDefArgs = signal('[]');
  const cliDefTuiCmd = signal('');
  const cliDefEnv = signal('{}');
  const cliProbeBusy = signal(false);
  const cliProbeResult = signal<{ ok: boolean; summary: string; details: string[]; latencyMs: number } | null>(null);

  // Add account slot form state
  const addingAccount = signal(false);
  const acctKind = signal<CliAccountKind>('isolated_home');
  const acctLabel = signal('');
  const acctApiKey = signal('');
  const acctBaseUrl = signal('');

  let lastLoadedNode = '';
  let lastLoadedLocalOnline = false;
  const loadLocalCliData = () => {
    const nid = targetNodeId();
    if (!nid) return;
    void w.studio
      .request(nid, { op: 'local.config_get' })
      .then((r) => {
        if (r.op === 'local.config_state') configState.set(r);
      })
      .catch(() => {});
    if (w.local.nodes().some((n) => n.online)) {
      void w
        .requestLocal({ op: 'cli.accounts_list' })
        .then((r) => {
          if (r.op === 'cli.accounts_state') {
            cliDefaults.set(r.defaults);
            cliProfiles.set(r.profiles);
          }
        })
        .catch(() => {});
    }
  };
  effect(() => {
    const nid = targetNodeId();
    const localOnline = w.local.nodes().some((n) => n.online);
    if (!nid) return;
    if (nid === lastLoadedNode && localOnline === lastLoadedLocalOnline) return;
    lastLoadedNode = nid;
    lastLoadedLocalOnline = localOnline;
    queueMicrotask(loadLocalCliData);
  });

  const clearProviderForm = () => {
    stageMode.set('provider');
    selectedId.set(null);
    activePresetId.set(null);
    editing.set('');
    key.set('');
    showKey.set(false);
    name.set('');
    url.set('');
    models.set('');
    found.set([]);
    bearer.set(false);
    timeoutSec.set('120');
    keyRoutes.set('');
    fallbackChain.set('');
    testResult.set(null);
    advancedOpen.set(false);
  };

  const applyPreset = (preset: ProviderPreset) => {
    clearProviderForm();
    activePresetId.set(preset.id);
    name.set(preset.name);
    url.set(preset.url);
    protocol.set(preset.protocol);
    bearer.set(preset.bearer);
    found.set([]);
    testResult.set(null);
    advancedOpen.set(false);
  };

  const selectProvider = (p: Provider) =>
    w.run(async () => {
      stageMode.set('provider');
      selectedId.set(p.provider_id);
      activePresetId.set(null);
      editing.set(p.provider_id);
      scope.set(p.badge);
      url.set('');
      bearer.set(false);
      timeoutSec.set(String(p.timeout_secs ?? ''));
      keyRoutes.set((p.key_routes ?? []).map((route) => route.pattern + '=••••••••').join('\n'));
      const bot = w.selected()?.spec();
      fallbackChain.set(
        bot?.provider_id === p.provider_id
          ? (bot.fallback_targets ?? []).map((ft) => ft.provider_id + ':' + ft.model).join(', ')
          : '',
      );
      name.set(p.display_name);
      protocol.set(p.protocol);
      models.set(p.models.map((x) => x.id).join(', '));
      key.set('');
      showKey.set(false);
      found.set([]);
      testResult.set(null);
      advancedOpen.set(false);
      try {
        const endpoint: [string, string] =
          p.badge === 'local'
            ? JSON.parse(w.host!.providerEndpoint(p.provider_id))
            : await w.hub.api(scopePath(p.badge) + '/' + encodeURIComponent(p.provider_id));
        if (editing() !== p.provider_id) return;
        url.set(endpoint[0]);
        bearer.set(endpoint[1] === 'bearer');
      } catch {
        /* Some shared providers do not expose endpoint details to non-admins */
      }
    });

  const selectCliAgent = (cliId: string) => {
    stageMode.set('cli');
    selectedId.set(null);
    activePresetId.set(null);
    selectedCliId.set(cliId);
    cliCreatingNew.set(false);
    cliAdvancedOpen.set(false);
    addingAccount.set(false);
    cliProbeResult.set(null);
    const configured = (configState()?.agents ?? []).find(
      (a) => a.id === cliId || canonicalCliKey(a.id) === canonicalCliKey(cliId),
    );
    const builtin = BUILTIN_CLIS.find((b) => b.id === canonicalCliKey(cliId));
    cliDefId.set(configured?.id ?? builtin?.id ?? cliId);
    cliDefLabel.set(configured?.label ?? builtin?.label ?? cliId);
    cliDefDriver.set(configured?.driver ?? builtin?.defaultDriver ?? 'acp');
    cliDefCmd.set(configured?.command ?? builtin?.defaultCommand ?? cliId);
    cliDefArgs.set(JSON.stringify(configured?.args ?? builtin?.defaultArgs ?? []));
    cliDefTuiCmd.set(configured?.tui_command ?? builtin?.defaultTuiCommand ?? '');
    cliDefEnv.set(JSON.stringify(configured?.env ?? {}));
  };

  const startNewCliAgent = () => {
    stageMode.set('cli');
    selectedId.set(null);
    activePresetId.set(null);
    selectedCliId.set('');
    cliCreatingNew.set(true);
    cliAdvancedOpen.set(true);
    addingAccount.set(false);
    cliProbeResult.set(null);
    cliDefId.set('');
    cliDefLabel.set('');
    cliDefDriver.set('acp');
    cliDefCmd.set('');
    cliDefArgs.set('[]');
    cliDefTuiCmd.set('');
    cliDefEnv.set('{}');
  };

  const selectedModels = () =>
    models()
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);

  const probe = () =>
    w.run(async () => {
      const started = Date.now();
      const data = {
        provider_id: editing() || undefined,
        base_url: url().trim() || undefined,
        protocol: protocol(),
        auth_style: bearer() ? 'bearer' : 'x-api-key',
        api_key: key().trim() || undefined,
      };
      const list: Provider['models'] =
        scope() === 'local'
          ? JSON.parse(await w.host!.probeProvider(JSON.stringify(data)))
          : (await w.hub.api<{ models: Provider['models'] }>('providers/probe', 'POST', data))
              .models;
      found.set(list);
      if (!list.length) throw Error('No models reported by the provider');
      testResult.set({
        ok: true,
        latencyMs: Date.now() - started,
        summary: `${list.length} models`,
        output: list.map((m) => m.id).join(', '),
      });
    });

  const runCapabilityTest = () => {
    if (testCap() === 'probe_list') {
      void probe();
      return;
    }
    testRunning.set(true);
    const started = Date.now();
    void (async () => {
      try {
        const target = editing() ? { provider_id: editing(), model: selectedModels()[0] } : undefined;
        const r = await w.assist('provider_probe', testInput().trim() || 'Hello', target);
        if (r.op === 'ai.assist_result') {
          const elapsed = r.ttft_ms ?? r.duration_ms ?? Date.now() - started;
          testResult.set({
            ok: true,
            latencyMs: elapsed,
            summary: 'TTFT ' + elapsed + 'ms',
            output: r.text,
          });
        }
      } catch (e) {
        testResult.set({
          ok: false,
          latencyMs: Date.now() - started,
          summary: e instanceof Error ? e.message : String(e),
        });
      } finally {
        testRunning.set(false);
      }
    })();
  };

  const activeProvider = () => w.providers.find((p) => p.provider_id === selectedId()) ?? null;
  const activePreset = () => {
    const pid = activePresetId();
    if (pid) return PROVIDER_PRESETS.find((p) => p.id === pid) ?? null;
    const u = url().trim().toLowerCase();
    const n = name().trim().toLowerCase();
    return (
      PROVIDER_PRESETS.find(
        (p) => (u && p.url.toLowerCase() === u) || (n && p.name.toLowerCase() === n),
      ) ?? null
    );
  };

  const saveProvider = () =>
    w.run(async () => {
      const ids = [...new Set(selectedModels())];
      if (
        !name().trim() ||
        !ids.length ||
        !url().trim() ||
        (scope() !== 'local' && !editing() && !key().trim())
      )
        throw Error('Enter a name, base URL, model IDs and Hub provider key');
      const endpoint = new URL(url().trim());
      if (
        !['https:', 'http:'].includes(endpoint.protocol) ||
        endpoint.username ||
        endpoint.password ||
        endpoint.search ||
        endpoint.hash
      )
        throw Error('Use an HTTP(S) base URL without credentials or query');
      const timeout = timeoutSec() ? Number(timeoutSec()) : null;
      if (timeout != null && (!Number.isInteger(timeout) || timeout < 1 || timeout > 600))
        throw Error('Timeout must be 1–600 seconds');
      const existing = activeProvider();
      const patterns = new Set<string>();
      const routes = keyRoutes()
        .split('\n')
        .filter((line) => line.trim())
        .map((line) => {
          const eq = line.indexOf('=');
          const pattern = line.slice(0, eq).trim();
          const value = line.slice(eq + 1).trim();
          const saved = existing?.key_routes?.find((route) => route.pattern === pattern);
          const masked = !value || value === '••••••••';
          if (eq < 1 || !pattern || patterns.has(pattern) || (!saved && masked))
            throw Error('Use a unique pattern=key per line');
          patterns.add(pattern);
          return { id: saved?.id ?? uuid(), pattern, api_key: masked ? undefined : value };
        });
      const bot = w.selected();
      const editFallbacks = bot && editing() === bot.spec().provider_id && !!editing();
      const fallbacks = fallbackChain()
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean)
        .map((entry) => {
          const choice = w.choices.find((c) => c.provider.provider_id + ':' + c.model === entry);
          if (!choice) throw Error('Unknown fallback: ' + entry);
          return { provider_id: choice.provider.provider_id, model: choice.model };
        });
      const profile = {
        provider_id: editing() || uuid(),
        timeout_secs: timeout,
        key_routes: routes,
        pinned: pinnedIds().includes(editing()),
        disabled: disabledIds().includes(editing()),
        display_name: name().trim(),
        protocol: protocol(),
        base_url: url().trim(),
        api_key: key().trim() || null,
        models: ids.map(
          (id) =>
            found().find((m) => m.id === id) ??
            w.providers.find((p) => p.provider_id === editing())?.models.find((m) => m.id === id) ?? {
              id,
            },
        ),
        auth_style: protocol() === 'anthropic_messages' && bearer() ? 'bearer' : 'x-api-key',
      };
      if (scope() === 'local')
        w.host!.upsertLocalProvider(JSON.stringify({ ...profile, scope: 'local' }));
      else
        await w.hub.api(
          scopePath(scope()) + (editing() ? '/' + encodeURIComponent(editing()) : ''),
          editing() ? 'PUT' : 'POST',
          profile,
        );
      if (editFallbacks && bot) {
        bot.spec.set({ ...bot.spec(), fallback_targets: fallbacks });
        await w.persist(bot);
      }
      clearProviderForm();
      await w.refreshProviders();
    });

  const removeProvider = (p: Provider) =>
    w.run(async () => {
      if (p.badge === 'local') w.host!.removeLocalProvider(p.provider_id);
      else await w.hub.api(scopePath(p.badge) + '/' + encodeURIComponent(p.provider_id), 'DELETE');
      if (selectedId() === p.provider_id) clearProviderForm();
      await w.refreshProviders();
    });

  const parseJsonObj = (raw: string, field: string): Record<string, string> => {
    const val = raw.trim() ? JSON.parse(raw) : {};
    if (
      !val ||
      Array.isArray(val) ||
      typeof val !== 'object' ||
      Object.values(val).some((s) => typeof s !== 'string')
    )
      throw Error(field + ' must be a JSON object of strings');
    return val;
  };
  const parseJsonArray = (raw: string): string[] => {
    const val = raw.trim() ? JSON.parse(raw) : [];
    if (!Array.isArray(val) || val.some((s) => typeof s !== 'string'))
      throw Error('Args must be a JSON array of strings');
    return val;
  };

  const saveCliAgent = () =>
    w.run(async () => {
      const nid = targetNodeId();
      const item: AgentDefinition = {
        id: cliDefId().trim(),
        label: cliDefLabel().trim(),
        driver: cliDefDriver(),
        command: cliDefCmd().trim(),
        args: parseJsonArray(cliDefArgs()),
        tui_command: cliDefTuiCmd().trim() || null,
        env: parseJsonObj(cliDefEnv(), 'Environment'),
      };
      if (!item.id || !item.label || !item.command) throw Error('Enter ID, label and command');
      const r = await w.studio.request(nid, { op: 'local.agent_upsert', agent: item });
      if (r.op === 'local.config_state') configState.set(r);
      selectedCliId.set(item.id);
      cliCreatingNew.set(false);
    });

  const removeCliAgent = () =>
    w.run(async () => {
      const nid = targetNodeId();
      const id = cliDefId().trim();
      if (!id) return;
      const r = await w.studio.request(nid, { op: 'local.agent_remove', agent_id: id });
      if (r.op === 'local.config_state') configState.set(r);
      selectCliAgent('codex');
    });

  const probeCliAgent = () => {
    const id = cliDefId().trim() || selectedCliId();
    if (!id) return;
    cliProbeBusy.set(true);
    void w
      .requestLocal({ op: 'probe.cli_agent', agent_id: id })
      .then((r) => {
        if (r.op === 'probe.result') {
          cliProbeResult.set({
            ok: r.ok,
            summary: r.summary,
            details: r.details,
            latencyMs: r.latency_ms,
          });
        }
      })
      .catch((e) => {
        cliProbeResult.set({
          ok: false,
          summary: e instanceof Error ? e.message : String(e),
          details: [],
          latencyMs: 0,
        });
      })
      .finally(() => cliProbeBusy.set(false));
  };

  const applyAccountsState = (r: {
    defaults: CliDefaultAccountStatus[];
    profiles: CliAccountProfile[];
  }) => {
    cliDefaults.set(r.defaults);
    cliProfiles.set(r.profiles);
    // Refresh agent definitions so Advanced env stays in sync
    const nid = targetNodeId();
    if (nid) {
      void w.studio
        .request(nid, { op: 'local.config_get' })
        .then((cfg) => {
          if (cfg.op === 'local.config_state') {
            configState.set(cfg);
            const cur = cfg.agents.find(
              (a) => canonicalCliKey(a.id) === canonicalCliKey(selectedCliId()),
            );
            if (cur) cliDefEnv.set(JSON.stringify(cur.env ?? {}));
          }
        })
        .catch(() => {});
    }
  };

  const snapshotDefaultAccount = () =>
    w.run(async () => {
      const cliId = canonicalCliKey(selectedCliId() || cliDefId());
      const labelText = t('cliAccounts.snapshotDefaultName', { cli: cliDefLabel() || cliId });
      const r = await w.requestLocal({
        op: 'cli.account_save',
        cli_id: cliId,
        label: labelText,
        kind: 'isolated_home',
        snapshot_from_default: true,
      });
      if (r.op === 'cli.accounts_state') applyAccountsState(r);
    });

  const saveNewAccount = () =>
    w.run(async () => {
      const cliId = canonicalCliKey(selectedCliId() || cliDefId());
      const labelText = acctLabel().trim();
      if (!labelText) throw Error('Enter account label');
      const r = await w.requestLocal({
        op: 'cli.account_save',
        cli_id: cliId,
        label: labelText,
        kind: acctKind(),
        api_key: acctKind() === 'api_key' ? acctApiKey().trim() || null : null,
        base_url: acctKind() === 'api_key' ? acctBaseUrl().trim() || null : null,
        snapshot_from_default: false,
      });
      if (r.op === 'cli.accounts_state') applyAccountsState(r);
      addingAccount.set(false);
      acctLabel.set('');
      acctApiKey.set('');
      acctBaseUrl.set('');
    });

  const activateAccount = (profileId: string | null) =>
    w.run(async () => {
      const cliId = canonicalCliKey(selectedCliId() || cliDefId());
      const r = await w.requestLocal({
        op: 'cli.account_activate',
        cli_id: cliId,
        profile_id: profileId,
      });
      if (r.op === 'cli.accounts_state') applyAccountsState(r);
    });

  const removeAccount = (profileId: string) =>
    w.run(async () => {
      const cliId = canonicalCliKey(selectedCliId() || cliDefId());
      const r = await w.requestLocal({
        op: 'cli.account_remove',
        cli_id: cliId,
        profile_id: profileId,
      });
      if (r.op === 'cli.accounts_state') applyAccountsState(r);
    });

  const launchTerminalLogin = (profile: CliAccountProfile) =>
    w.run(async () => {
      const cliKey = canonicalCliKey(profile.cli_id);
      const builtin = BUILTIN_CLIS.find((b) => b.id === cliKey);
      const env: Record<string, string> = { ...(profile.extra_env ?? {}) };
      if (profile.home_dir) {
        env[builtin?.homeEnvKey ?? `${cliKey.toUpperCase()}_HOME`] = profile.home_dir;
      }
      const program = builtin?.loginProgram ?? (cliDefTuiCmd().trim() || cliDefCmd().trim() || cliKey);
      const args = builtin?.loginArgs ?? [];
      const nid = w.local.nodes()[0]?.node_id ?? 'local';
      const cwd = w.info()?.node.allowed_roots[0] || '~';
      await w.studio.openSharedPty(nid, cwd, program, null, {
        args,
        env,
        focusInTerminal: true,
        customTitle: `${cliDefLabel() || cliKey} · ${profile.label}`,
      });
      w.settings.set(null);
      w.setAppMode('terminal');
      w.pushToast({
        title: t('cliAccounts.loginOpened', { name: profile.label }),
        tone: 'info',
      });
    });

  const openKeyUrl = (targetUrl: string) => {
    try {
      const opener = (host as unknown as { openExternal?: (u: string) => void })?.openExternal;
      if (typeof opener === 'function') {
        opener(targetUrl);
        return;
      }
    } catch {
      /* fallback to clipboard */
    }
    void Clipboard.writeText(targetUrl);
    w.pushToast({ title: t('providers.keyUrlCopied'), detail: targetUrl, tone: 'info' });
  };

  // Filtered lists for the 3-group left rail
  const q = () => search().trim().toLowerCase();

  const enabledProviders = () =>
    w.providers.filter(
      (p) =>
        !disabledIds().includes(p.provider_id) &&
        (!q() ||
          p.display_name.toLowerCase().includes(q()) ||
          p.models.some((m) => m.id.toLowerCase().includes(q()))),
    );

  const disabledProviders = () =>
    w.providers.filter(
      (p) =>
        disabledIds().includes(p.provider_id) &&
        (!q() || p.display_name.toLowerCase().includes(q())),
    );

  const onComputerClis = () => {
    const nid = targetNodeId();
    const nativeEntries = w.nativeCatalog()[nid] ?? [];
    const configuredAgents = configState()?.agents ?? [];
    const merged: {
      id: string;
      canonical: string;
      label: string;
      installed: boolean;
      version?: string | null;
      activeAccountLabel?: string | null;
    }[] = [];
    const seen = new Set<string>();

    const activeLabelFor = (canonical: string) => {
      const activeId = cliActiveByCli()[canonical];
      if (!activeId) return null;
      return cliProfiles().find((p) => p.id === activeId)?.label ?? null;
    };

    for (const b of BUILTIN_CLIS) {
      seen.add(b.id);
      const native = nativeEntries.find((e) => canonicalCliKey(e.id) === b.id);
      const configured = configuredAgents.find((a) => canonicalCliKey(a.id) === b.id);
      const defStat = cliDefaults().find((d) => canonicalCliKey(d.cli_id) === b.id);
      merged.push({
        id: b.id,
        canonical: b.id,
        label: configured?.label || native?.label || b.label,
        installed: Boolean(native?.available || configured || defStat?.logged_in),
        version: native?.version ?? null,
        activeAccountLabel: activeLabelFor(b.id),
      });
    }
    for (const a of configuredAgents) {
      const c = canonicalCliKey(a.id);
      if (seen.has(c)) continue;
      seen.add(c);
      merged.push({
        id: a.id,
        canonical: c,
        label: a.label,
        installed: true,
        activeAccountLabel: activeLabelFor(c),
      });
    }
    if (!q()) return merged;
    return merged.filter(
      (item) =>
        item.label.toLowerCase().includes(q()) || item.id.toLowerCase().includes(q()),
    );
  };

  const catalogPresets = () =>
    PROVIDER_PRESETS.filter(
      (p) =>
        !q() ||
        p.name.toLowerCase().includes(q()) ||
        p.label().toLowerCase().includes(q()) ||
        p.id.toLowerCase().includes(q()),
    );

  const selectedCliKey = () => canonicalCliKey(selectedCliId() || cliDefId());
  const selectedCliDefault = () =>
    cliDefaults().find((d) => canonicalCliKey(d.cli_id) === selectedCliKey()) ?? null;
  const selectedCliProfiles = () =>
    cliProfiles().filter((p) => canonicalCliKey(p.cli_id) === selectedCliKey());
  const selectedCliActiveId = () => cliActiveByCli()[selectedCliKey()] ?? null;
  const selectedCliNative = () =>
    (w.nativeCatalog()[targetNodeId()] ?? []).find(
      (e) => canonicalCliKey(e.id) === selectedCliKey(),
    ) ?? null;

  const isBlankCustomProvider = () => !editing() && !activePresetId();
  const isProviderEnabled = () =>
    editing() ? !disabledIds().includes(editing()) : true;

  const providerSubtitle = () => {
    const preset = activePreset();
    const desc = preset
      ? appLocale() === 'zh-CN'
        ? preset.subtitleZh
        : preset.subtitleEn
      : '';
    const meta = `${tScope(scope())}  /  ${tProtocol(protocol())}`;
    return desc ? `${desc} · ${meta}` : meta;
  };

  return (
    <View
      testID="providers-master-detail"
      style={{ flex: 1, flexDirection: 'row', minHeight: 0, minWidth: 0 }}
    >
      {/* Left Rail (256px, borderless outer frame aligned cleanly under Settings / Providers breadcrumb) */}
      <View
        style={{
          width: 256,
          flexShrink: 0,
          backgroundColor: colors().canvas,
          paddingLeft: 20,
          paddingRight: 0,
          paddingTop: 4,
          paddingBottom: 18,
          gap: 10,
          minHeight: 0,
        }}
      >
        {/* Search + Batch + Add toolbar */}
        <View style={{ ...row, gap: 6 }}>
          <View
            focusWithinStyle={{ backgroundColor: colors().activeRow }}
            style={{
              ...row,
              flex: 1,
              height: 30,
              paddingHorizontal: 9,
              gap: 6,
              borderRadius: 8,
              borderCurve: 'continuous',
              backgroundColor: colors().subtle,
            }}
          >
            <Icon name="search" size={13} color={colors().muted} />
            <Input
              testID="providers-search"
              placeholder={t('providers.searchPlaceholder')}
              value={search()}
              onChange={(e) => search.set(e.value)}
              style={{
                flex: 1,
                height: 26,
                fontSize: 12,
                color: colors().ink,
                placeholderColor: colors().muted,
              }}
            />
            <If when={search()}>
              <View role="button" onPress={() => search.set('')} style={{ cursor: 'pointer' }}>
                <Icon name="close" size={11} color={colors().muted} />
              </View>
            </If>
          </View>
          <Action
            size="xs"
            compact
            primary={batchMode()}
            variant="subtle"
            icon="check"
            id="providers-batch-btn"
            text={t('p1.batch')}
            on={() => {
              batchMode.set(!batchMode());
              batchSelected.set([]);
            }}
          />
          <Popover
            open={addMenuOpen()}
            onOpenChange={(e) => addMenuOpen.set(e.open)}
            placement="bottom"
            trigger={
              <Action
                size="xs"
                compact
                variant="subtle"
                icon="plus"
                id="providers-add-btn"
                text={t('providers.addHeader')}
                on={() => addMenuOpen.set(!addMenuOpen())}
              />
            }
          >
            <View
              style={{
                width: 210,
                padding: 6,
                borderRadius: 10,
                borderCurve: 'continuous',
                backgroundColor: colors().card,
                borderWidth: 1,
                borderColor: colors().lineStrong,
                boxShadow: colors().shadowMd,
                gap: 2,
              }}
            >
              <View
                role="button"
                testID="providers-add-custom"
                onPress={() => {
                  addMenuOpen.set(false);
                  clearProviderForm();
                }}
                hoverStyle={{ backgroundColor: colors().hover }}
                style={{ ...row, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 7, gap: 8, cursor: 'pointer' }}
              >
                <Icon name="sparkles" size={13} color={colors().secondary} />
                <Text style={{ fontSize: 12.5, color: colors().ink }}>{t('providers.customProvider')}</Text>
              </View>
              <View
                role="button"
                testID="providers-add-cli"
                onPress={() => {
                  addMenuOpen.set(false);
                  startNewCliAgent();
                }}
                hoverStyle={{ backgroundColor: colors().hover }}
                style={{ ...row, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 7, gap: 8, cursor: 'pointer' }}
              >
                <Icon name="terminal" size={13} color={colors().secondary} />
                <Text style={{ fontSize: 12.5, color: colors().ink }}>{t('providers.customCli')}</Text>
              </View>
            </View>
          </Popover>
        </View>

        {/* Batch action bar */}
        <If when={batchMode() && batchSelected().length > 0}>
          <View style={{ ...row, gap: 4, flexWrap: 'wrap' }}>
            <Action
              size="xs"
              variant="subtle"
              id="providers-batch-enable"
              text={t('p1.batchEnable')}
              on={() => {
                disabledIds.update((c) => c.filter((x) => !batchSelected().includes(x)));
                batchSelected.set([]);
              }}
            />
            <Action
              size="xs"
              variant="subtle"
              id="providers-batch-disable"
              text={t('p1.batchDisable')}
              on={() => {
                disabledIds.update((c) => [...new Set([...c, ...batchSelected()])]);
                batchSelected.set([]);
              }}
            />
            <Action
              size="xs"
              danger
              id="providers-batch-delete"
              text={t('common.delete')}
              on={() => {
                for (const id of batchSelected()) {
                  const p = w.providers.find((x) => x.provider_id === id);
                  if (p && (p.badge !== 'shared' || admin())) void removeProvider(p);
                }
                batchSelected.set([]);
              }}
            />
          </View>
        </If>

        {/* Self-contained 12px bordered 3-group directory card */}
        <View
          style={{
            flex: 1,
            minHeight: 0,
            borderRadius: 12,
            borderCurve: 'continuous',
            borderWidth: 1,
            borderColor: colors().lineStrong,
            backgroundColor: colors().sidebar,
            overflow: 'hidden',
          }}
        >
          <Scroll
            scrollbar={false}
            style={{ flex: 1, minHeight: 0 }}
            contentStyle={{ padding: 6, gap: 10 }}
          >
            {/* Group 1: Enabled Providers */}
            <If when={enabledProviders().length > 0}>
              <View style={{ gap: 2 }}>
                <Text
                  style={{
                    fontSize: 10.5,
                    fontWeight: 600,
                    color: colors().muted,
                    paddingHorizontal: 8,
                    paddingVertical: 3,
                    letterSpacing: 0.3,
                  }}
                >
                  {t('providers.group.enabled')}
                </Text>
                <Each of={enabledProviders()} key={(p) => p.provider_id}>
                  {(p) => {
                    const active = () =>
                      stageMode() === 'provider' && selectedId() === p().provider_id;
                    const checked = () => batchSelected().includes(p().provider_id);
                    return (
                      <View
                        hoverStyle={{ backgroundColor: active() ? colors().activeRow : colors().hover }}
                        style={{
                          ...row,
                          minHeight: 34,
                          paddingHorizontal: 7,
                          gap: 6,
                          borderRadius: 8,
                          borderCurve: 'continuous',
                          backgroundColor: active() ? colors().activeRow : 'transparent',
                          transitionProperty: 'colors',
                          transitionDuration: MOTION_FAST,
                          transitionTimingFunction: EASE_FLUID,
                        }}
                      >
                        <If when={batchMode()}>
                          <BoxCheck
                            testID={'providers-batch-check-' + p().provider_id}
                            checked={checked()}
                            accessibilityLabel={p().display_name}
                            onChange={(e) =>
                              batchSelected.update((cur) =>
                                e.checked
                                  ? [...new Set([...cur, p().provider_id])]
                                  : cur.filter((x) => x !== p().provider_id),
                              )
                            }
                          />
                        </If>
                        <View
                          role="button"
                          testID={'edit-' + p().provider_id}
                          onPress={() => void selectProvider(p())}
                          style={{ flex: 1, minWidth: 0, cursor: 'pointer' }}
                        >
                          <View
                            role="button"
                            testID={'providers-card-' + p().provider_id}
                            onPress={() => void selectProvider(p())}
                            style={{ ...row, flex: 1, minHeight: 32, gap: 8, cursor: 'pointer' }}
                          >
                            <View
                              style={{
                                width: 22,
                                height: 22,
                                borderRadius: 6,
                                borderCurve: 'continuous',
                                backgroundColor: colors().subtle,
                                alignItems: 'center',
                                justifyContent: 'center',
                              }}
                            >
                              <Icon
                                name={brandGlyphFor(p().display_name + ' ' + p().provider_id, 'sparkles')}
                                size={13.5}
                                color={active() ? colors().ink : colors().secondary}
                              />
                            </View>
                            <View style={{ flex: 1, minWidth: 0 }}>
                              <Text
                                style={{
                                  fontSize: 12.5,
                                  fontWeight: active() ? 600 : 500,
                                  color: colors().ink,
                                  numberOfLines: 1,
                                }}
                              >
                                {p().display_name}
                              </Text>
                            </View>
                            <StatusDot tone="online" size={5} />
                          </View>
                        </View>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </If>

            {/* Group 2: On This Computer (CLI / ACP Agents) */}
            <View style={{ gap: 2 }}>
              <Text
                style={{
                  fontSize: 10.5,
                  fontWeight: 600,
                  color: colors().muted,
                  paddingHorizontal: 8,
                  paddingVertical: 3,
                  letterSpacing: 0.3,
                }}
              >
                {t('providers.group.onComputer')}
              </Text>
              <Each of={onComputerClis()} key={(c) => c.id}>
                {(c) => {
                  const active = () =>
                    stageMode() === 'cli' &&
                    !cliCreatingNew() &&
                    canonicalCliKey(selectedCliId()) === c().canonical;
                  return (
                    <View
                      role="button"
                      testID={'nodes-cli-card-cli-' + c().id}
                      onPress={() => selectCliAgent(c().id)}
                      hoverStyle={{ backgroundColor: active() ? colors().activeRow : colors().hover }}
                      activeStyle={PRESS_SCALE}
                      style={{
                        ...row,
                        minHeight: 34,
                        paddingHorizontal: 8,
                        gap: 8,
                        borderRadius: 8,
                        borderCurve: 'continuous',
                        backgroundColor: active() ? colors().activeRow : 'transparent',
                        cursor: 'pointer',
                        transitionProperty: 'colors, transform',
                        transitionDuration: MOTION_FAST,
                        transitionTimingFunction: EASE_FLUID,
                      }}
                    >
                      <Icon
                        name={brandGlyphFor(c().id + ' ' + c().label, 'terminal')}
                        size={14}
                        color={active() ? colors().ink : colors().secondary}
                      />
                      <Text
                        style={{
                          flex: 1,
                          fontSize: 12.5,
                          fontWeight: active() ? 600 : 500,
                          color: colors().ink,
                          numberOfLines: 1,
                        }}
                      >
                        {c().label}
                      </Text>
                      <View
                        style={{
                          paddingHorizontal: 6,
                          paddingVertical: 2,
                          borderRadius: 999,
                          backgroundColor: c().activeAccountLabel
                            ? colors().soft
                            : colors().subtle,
                          maxWidth: 82,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 10,
                            fontWeight: 500,
                            color: c().activeAccountLabel
                              ? colors().jade
                              : c().installed
                                ? colors().secondary
                                : colors().muted,
                            numberOfLines: 1,
                          }}
                        >
                          {c().activeAccountLabel ||
                            (c().installed ? t('providers.installedTag') : t('providers.useTag'))}
                        </Text>
                      </View>
                    </View>
                  );
                }}
              </Each>
            </View>

            {/* Group 3: Built-in Provider Catalog + Disabled Custom Providers */}
            <View style={{ gap: 2 }}>
              <View style={{ ...row, paddingHorizontal: 8, paddingVertical: 3, gap: 6 }}>
                <Text
                  style={{
                    fontSize: 10.5,
                    fontWeight: 600,
                    color: colors().muted,
                    letterSpacing: 0.3,
                  }}
                >
                  {t('providers.group.catalog')}
                </Text>
                <Text style={{ fontSize: 10, color: colors().muted, numberOfLines: 1 }}>
                  {t('providers.quickPresets')}
                </Text>
              </View>
              <Each of={disabledProviders()} key={(p) => 'dis-' + p.provider_id}>
                {(p) => {
                  const active = () =>
                    stageMode() === 'provider' && selectedId() === p().provider_id;
                  return (
                    <View
                      role="button"
                      testID={'providers-card-' + p().provider_id}
                      onPress={() => void selectProvider(p())}
                      hoverStyle={{ backgroundColor: active() ? colors().activeRow : colors().hover }}
                      style={{
                        ...row,
                        minHeight: 34,
                        paddingHorizontal: 8,
                        gap: 8,
                        borderRadius: 8,
                        borderCurve: 'continuous',
                        backgroundColor: active() ? colors().activeRow : 'transparent',
                        opacity: 0.72,
                        cursor: 'pointer',
                      }}
                    >
                      <View
                        style={{
                          width: 22,
                          height: 22,
                          borderRadius: 6,
                          backgroundColor: colors().subtle,
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        <Icon
                          name={brandGlyphFor(p().display_name + ' ' + p().provider_id, 'sparkles')}
                          size={13}
                          color={colors().muted}
                        />
                      </View>
                      <Text
                        style={{
                          flex: 1,
                          fontSize: 12.5,
                          color: colors().secondary,
                          numberOfLines: 1,
                        }}
                      >
                        {p().display_name}
                      </Text>
                      <Text style={{ fontSize: 10, color: colors().muted }}>
                        {t('providers.disabledTag')}
                      </Text>
                    </View>
                  );
                }}
              </Each>
              <Each of={catalogPresets()} key={(preset) => preset.id}>
                {(preset) => {
                  const active = () =>
                    stageMode() === 'provider' && activePresetId() === preset().id;
                  return (
                    <View
                      role="button"
                      testID={'preset-' + preset().id}
                      onPress={() => applyPreset(preset())}
                      hoverStyle={{ backgroundColor: active() ? colors().activeRow : colors().hover }}
                      activeStyle={PRESS_SCALE}
                      style={{
                        ...row,
                        minHeight: 34,
                        paddingHorizontal: 8,
                        gap: 8,
                        borderRadius: 8,
                        borderCurve: 'continuous',
                        backgroundColor: active() ? colors().activeRow : 'transparent',
                        cursor: 'pointer',
                        transitionProperty: 'colors, transform',
                        transitionDuration: MOTION_FAST,
                        transitionTimingFunction: EASE_FLUID,
                      }}
                    >
                      <View
                        style={{
                          width: 22,
                          height: 22,
                          borderRadius: 6,
                          borderCurve: 'continuous',
                          backgroundColor: colors().subtle,
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        <Icon
                          name={brandGlyphFor(preset().id + ' ' + preset().name, 'sparkles')}
                          size={13.5}
                          color={active() ? colors().ink : colors().secondary}
                        />
                      </View>
                      <Text
                        style={{
                          flex: 1,
                          fontSize: 12.5,
                          fontWeight: active() ? 600 : 500,
                          color: active() ? colors().ink : colors().secondary,
                          numberOfLines: 1,
                        }}
                      >
                        {preset().label()}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </Scroll>
        </View>
      </View>

      {/* Right Detail Stage */}
      <Scroll
        style={{ flex: 1, minWidth: 0, minHeight: 0, backgroundColor: colors().canvas }}
        contentStyle={{ paddingHorizontal: 28, paddingTop: 4, paddingBottom: 28, alignItems: 'center' }}
      >
        <View style={{ width: '100%', maxWidth: 680, gap: 18 }}>
          {/* ─── STAGE A: API PROVIDER ─── */}
          <If when={stageMode() === 'provider'}>
            {/* Clean Brand Header Row */}
            <View style={{ ...row, gap: 12 }}>
              <View
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 10,
                  borderCurve: 'continuous',
                  backgroundColor: colors().subtle,
                  borderWidth: 1,
                  borderColor: colors().lineStrong,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Icon
                  name={brandGlyphFor(
                    (activePreset()?.id ?? '') + ' ' + (activePreset()?.name ?? name()),
                    'sparkles',
                  )}
                  size={18}
                  color={colors().ink}
                />
              </View>
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text
                  style={{
                    fontSize: 17,
                    fontWeight: 700,
                    color: colors().ink,
                    fontSmoothing: 'antialiased',
                  }}
                >
                  {editing()
                    ? name() || t('providers.editHeader')
                    : activePreset()
                      ? activePreset()!.name
                      : t('providers.addHeader')}
                </Text>
                <Text style={{ fontSize: 12, color: colors().muted, numberOfLines: 1 }}>
                  {providerSubtitle()}
                </Text>
              </View>
              <Action
                size="xs"
                compact
                variant="subtle"
                icon="zap"
                id="providers-quick-probe"
                text={t('providers.testAndFetch')}
                on={probe}
              />
              <PillSwitch
                id="providers-disabled-switch"
                label={name() || t('providers.addHeader')}
                checked={isProviderEnabled()}
                set={(enabled) => {
                  const id = editing();
                  if (!id) return;
                  disabledIds.update((cur) =>
                    enabled ? cur.filter((x) => x !== id) : [...new Set([...cur, id])],
                  );
                }}
              />
            </View>

            <If
              when={available().length > 0}
              else={<Text style={label}>{t('providers.signInHint')}</Text>}
            >
              {/* For blank custom provider creation, surface endpoint basics right away */}
              <If when={isBlankCustomProvider()}>
                <View
                  style={{
                    padding: 14,
                    borderRadius: 11,
                    borderCurve: 'continuous',
                    borderWidth: 1,
                    borderColor: colors().line,
                    backgroundColor: colors().card,
                    gap: 12,
                  }}
                >
                  <View style={{ ...wrap, gap: 12 }}>
                    <View style={{ ...row, gap: 2, padding: 3, borderRadius: 8, backgroundColor: colors().subtle }}>
                      <Each of={available()}>
                        {(s) => (
                          <Action
                            size="xs"
                            id={scopes[s()]}
                            text={tScope(s())}
                            active={scope() === s()}
                            on={() => scope.set(s())}
                          />
                        )}
                      </Each>
                    </View>
                    <View style={{ ...row, gap: 2, padding: 3, borderRadius: 8, backgroundColor: colors().subtle }}>
                      <Each of={Object.keys(protocols) as Provider['protocol'][]}>
                        {(p) => (
                          <Action
                            size="xs"
                            id={protocols[p()]}
                            text={tProtocol(p())}
                            active={protocol() === p()}
                            on={() => protocol.set(p())}
                          />
                        )}
                      </Each>
                    </View>
                  </View>
                  <View style={{ ...row, gap: 10 }}>
                    <View style={{ flex: 1 }}>
                      <FilledField
                        id="provider-name"
                        label={t('providers.name')}
                        value={name()}
                        placeholder="OpenAI / DeepSeek"
                        onChange={(v) => name.set(v)}
                      />
                    </View>
                    <View style={{ flex: 1.4 }}>
                      <FilledField
                        id="provider-url"
                        label={t('providers.baseUrl')}
                        value={url()}
                        placeholder="https://api.example.org/v1"
                        onChange={(v) => url.set(v)}
                      />
                    </View>
                  </View>
                </View>
              </If>

              {/* Connection Card (Horizontal Alma Style) */}
              <View style={{ gap: 8 }}>
                <Text style={{ fontSize: 12.5, fontWeight: 600, color: colors().secondary }}>
                  {t('providers.connection')}
                </Text>
                <View
                  style={{
                    ...row,
                    paddingHorizontal: 16,
                    paddingVertical: 13,
                    borderRadius: 11,
                    borderCurve: 'continuous',
                    borderWidth: 1,
                    borderColor: colors().lineStrong,
                    backgroundColor: colors().card,
                    gap: 14,
                  }}
                >
                  <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                    <Text style={{ fontSize: 13.5, fontWeight: 600, color: colors().ink }}>
                      API Key
                    </Text>
                    <If when={activePreset()?.keyUrl}>
                      <View
                        role="button"
                        testID="providers-get-key-link"
                        onPress={() => openKeyUrl(activePreset()!.keyUrl)}
                        style={{ ...row, gap: 4, alignSelf: 'flex-start', cursor: 'pointer' }}
                      >
                        <Text style={{ fontSize: 12, color: colors().agentGlow }}>
                          {t('providers.getKey')}
                        </Text>
                        <Icon name="externalLink" size={11} color={colors().agentGlow} />
                      </View>
                    </If>
                  </View>
                  <View style={{ ...row, gap: 6 }}>
                    <Input
                      testID="provider-key"
                      value={key()}
                      masked={!showKey()}
                      autoCorrect={false}
                      autoCapitalize="none"
                      placeholder={
                        editing()
                          ? t('providers.apiKeyEdit')
                          : t('providers.apiKeyPlaceholder')
                      }
                      onChange={(e) => key.set(e.value)}
                      focusStyle={{ borderColor: colors().focusRing }}
                      style={{
                        width: 244,
                        height: 34,
                        fontSize: 13,
                        color: colors().ink,
                        placeholderColor: colors().muted,
                        paddingHorizontal: 10,
                        borderRadius: 8,
                        borderCurve: 'continuous',
                        borderWidth: 1,
                        borderColor: colors().line,
                        backgroundColor: colors().subtle,
                      }}
                    />
                    <View
                      role="button"
                      testID="provider-key-toggle-vis"
                      accessibilityLabel={showKey() ? 'Hide API key' : 'Show API key'}
                      onPress={() => showKey.set(!showKey())}
                      hoverStyle={{ backgroundColor: colors().hover }}
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: 8,
                        borderCurve: 'continuous',
                        borderWidth: 1,
                        borderColor: colors().line,
                        backgroundColor: colors().subtle,
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'pointer',
                      }}
                    >
                      <Icon
                        name={showKey() ? 'eyeOff' : 'eye'}
                        size={14}
                        color={colors().secondary}
                      />
                    </View>
                  </View>
                </View>
              </View>

              {/* Compact Models & Save Card */}
              <View
                style={{
                  padding: 15,
                  borderRadius: 11,
                  borderCurve: 'continuous',
                  borderWidth: 1,
                  borderColor: colors().line,
                  backgroundColor: colors().card,
                  gap: 12,
                }}
              >
                <View style={{ ...row, gap: 8 }}>
                  <Text style={{ flex: 1, fontSize: 13, fontWeight: 600, color: colors().ink }}>
                    {t('providers.modelsSection')}
                  </Text>
                  <Action
                    size="xs"
                    variant="subtle"
                    id="Test & Fetch Models"
                    text={t('providers.testAndFetch')}
                    icon="refresh"
                    on={probe}
                  />
                </View>

                <If when={found().length > 0}>
                  <View style={{ gap: 8 }}>
                    <If when={found().length > 4}>
                      <Input
                        placeholder={t('composer.filterFiles')}
                        value={modelSearch()}
                        onChange={(e) => modelSearch.set(e.value)}
                        style={{
                          height: 28,
                          fontSize: 12,
                          paddingHorizontal: 9,
                          borderRadius: 7,
                          borderWidth: 1,
                          borderColor: colors().line,
                          backgroundColor: colors().subtle,
                          color: colors().ink,
                        }}
                      />
                    </If>
                    <View style={{ ...wrap, gap: 8 }}>
                      <Each
                        of={found().filter(
                          (m) =>
                            !modelSearch().trim() ||
                            m.id.toLowerCase().includes(modelSearch().toLowerCase()),
                        )}
                      >
                        {(m) => (
                          <View style={{ ...row, gap: 5 }}>
                            <BoxCheck
                              checked={selectedModels().includes(m().id)}
                              accessibilityLabel={m().id}
                              onChange={(e) =>
                                models.set(
                                  [
                                    ...selectedModels().filter((id) => id !== m().id),
                                    ...(e.checked ? [m().id] : []),
                                  ].join(', '),
                                )
                              }
                            />
                            <View
                              role="button"
                              testID={'model-' + m().id}
                              onPress={() =>
                                models.set(
                                  selectedModels().includes(m().id)
                                    ? selectedModels()
                                        .filter((v) => v !== m().id)
                                        .join(', ')
                                    : [...selectedModels(), m().id].join(', '),
                                )
                              }
                              style={{ cursor: 'pointer' }}
                            >
                              <Text style={{ fontSize: 12, color: colors().ink }}>
                                {m().display_name || m().id}
                              </Text>
                            </View>
                          </View>
                        )}
                      </Each>
                    </View>
                  </View>
                </If>

                <FilledField
                  id="provider-models"
                  label={t('providers.models')}
                  value={models()}
                  placeholder="gpt-4o, claude-sonnet-4, deepseek-chat"
                  onChange={(v) => models.set(v)}
                />

                <View style={{ ...row, gap: 10 }}>
                  <Text style={{ flex: 1, fontSize: 11.5, color: colors().muted }}>
                    {scope() === 'local'
                      ? t('providers.scopeHint.local')
                      : scope() === 'personal'
                        ? t('providers.scopeHint.personal')
                        : t('providers.scopeHint.shared')}
                  </Text>
                  <Action
                    size="sm"
                    primary
                    id="Save provider"
                    text={t('providers.save')}
                    on={saveProvider}
                  />
                </View>
              </View>
            </If>

            {/* Collapsible Advanced Section (collapsed by default, always available for probes) */}
            <View
              style={{
                borderRadius: 11,
                borderCurve: 'continuous',
                borderWidth: 1,
                borderColor: colors().line,
                backgroundColor: colors().card,
                overflow: 'hidden',
              }}
            >
              <View
                role="button"
                testID="providers-advanced-toggle"
                onPress={() => advancedOpen.set(!advancedOpen())}
                hoverStyle={{ backgroundColor: colors().hover }}
                style={{
                  ...row,
                  paddingHorizontal: 15,
                  paddingVertical: 11,
                  gap: 8,
                  cursor: 'pointer',
                }}
              >
                <View
                  style={{
                    transform: [{ rotate: advancedOpen() ? '90deg' : '0deg' }],
                    transitionProperty: 'transform',
                    transitionTimingFunction: SPRING_TACTILE,
                  }}
                >
                  <Icon name="chevronRight" size={13} color={colors().muted} />
                </View>
                <Text style={{ flex: 1, fontSize: 13, fontWeight: 600, color: colors().ink }}>
                  {t('providers.advanced')}
                </Text>
                <Text style={{ fontSize: 11.5, color: colors().muted }}>
                  {url().trim() || tProtocol(protocol())}
                </Text>
              </View>

              <If when={advancedOpen()}>
                <FluidReveal
                  testID="providers-advanced-body"
                  offsetY={-5}
                  style={{
                    paddingHorizontal: 15,
                    paddingBottom: 16,
                    paddingTop: 10,
                    borderTopWidth: 1,
                    borderColor: colors().line,
                    gap: 14,
                  }}
                >
                  <If when={available().length > 0 && !isBlankCustomProvider()}>
                    <View style={{ ...wrap, gap: 12 }}>
                      <View style={{ ...row, gap: 2, padding: 3, borderRadius: 8, backgroundColor: colors().subtle }}>
                        <Each of={editing() ? [scope()] : available()}>
                          {(s) => (
                            <Action
                              size="xs"
                              id={scopes[s()]}
                              text={tScope(s())}
                              active={scope() === s()}
                              on={() => {
                                if (!editing()) scope.set(s());
                              }}
                            />
                          )}
                        </Each>
                      </View>
                      <View style={{ ...row, gap: 2, padding: 3, borderRadius: 8, backgroundColor: colors().subtle }}>
                        <Each of={Object.keys(protocols) as Provider['protocol'][]}>
                          {(p) => (
                            <Action
                              size="xs"
                              id={protocols[p()]}
                              text={tProtocol(p())}
                              active={protocol() === p()}
                              on={() => protocol.set(p())}
                            />
                          )}
                        </Each>
                      </View>
                    </View>

                    <If when={protocol() === 'anthropic_messages'}>
                      <Flag
                        id="anthropic-bearer"
                        text={t('providers.useBearer')}
                        checked={bearer()}
                        set={(v) => bearer.set(v)}
                      />
                    </If>

                    <View style={{ ...row, gap: 10 }}>
                      <View style={{ flex: 1 }}>
                        <FilledField
                          id="provider-name"
                          label={t('providers.name')}
                          value={name()}
                          placeholder="OpenAI / DeepSeek"
                          onChange={(v) => name.set(v)}
                        />
                      </View>
                      <View style={{ width: 120 }}>
                        <FilledField
                          id="provider-timeout"
                          label={t('p1.timeoutLabel')}
                          value={timeoutSec()}
                          placeholder="120"
                          onChange={(v) => timeoutSec.set(v.replace(/[^0-9]/g, ''))}
                        />
                      </View>
                    </View>

                    <FilledField
                      id="provider-url"
                      label={t('providers.baseUrl')}
                      value={url()}
                      placeholder="https://api.example.org/v1"
                      onChange={(v) => url.set(v)}
                    />
                  </If>

                  <If when={available().length > 0}>
                    <FilledField
                      id="provider-key-routes"
                      label={t('p1.keyRoutes')}
                      value={keyRoutes()}
                      secret
                      multiline
                      placeholder="gpt-4o*=sk-..."
                      onChange={(v) => keyRoutes.set(v)}
                    />

                    <If when={!!editing() && editing() === w.selected()?.spec().provider_id}>
                      <FilledField
                        id="provider-fallback-chain"
                        label={t('p1.fallbackChain')}
                        value={fallbackChain()}
                        placeholder="openai:gpt-4o-mini, deepseek:deepseek-chat"
                        onChange={(v) => fallbackChain.set(v)}
                      />
                    </If>
                  </If>

                  <CapabilityTestCard
                    idPrefix="providers"
                    capabilities={[
                      { id: 'probe_list', label: t('p1.probeList'), placeholder: 'GET /models' },
                      { id: 'probe_chat', label: t('p1.probeChat'), placeholder: 'Hello' },
                    ]}
                    selectedCap={testCap}
                    testInput={testInput}
                    running={testRunning}
                    result={testResult}
                    onRun={runCapabilityTest}
                  />

                  <View style={{ ...row, gap: 8, paddingTop: 6, borderTopWidth: 1, borderColor: colors().line }}>
                    <If when={props.onNavigate}>
                      <Action
                        size="xs"
                        variant="subtle"
                        icon="activity"
                        id="providers-ai-quota-link"
                        text={t('providers.aiQuotaShortcut')}
                        on={() => props.onNavigate?.('AI Quota')}
                      />
                    </If>
                    <View style={{ flex: 1 }} />
                    <If when={activeProvider()}>
                      <Action
                        size="xs"
                        variant="ghost"
                        icon="copy"
                        text={t('p1.clone')}
                        on={() => {
                          editing.set('');
                          selectedId.set(null);
                          name.set(name() + ' Copy');
                        }}
                      />
                    </If>
                    <Action
                      size="xs"
                      variant="ghost"
                      text={t('p1.exportJson')}
                      on={() => {
                        void Clipboard.writeText(
                          JSON.stringify(
                            {
                              display_name: name(),
                              protocol: protocol(),
                              base_url: url(),
                              models: selectedModels(),
                              timeout_sec: Number(timeoutSec()) || 120,
                            },
                            null,
                            2,
                          ),
                        );
                      }}
                    />
                    <If when={activeProvider() && (activeProvider()!.badge !== 'shared' || admin())}>
                      <Action
                        size="xs"
                        danger
                        icon="trash"
                        id="providers-delete-btn"
                        text={t('common.delete')}
                        on={() => void removeProvider(activeProvider()!)}
                      />
                    </If>
                  </View>
                </FluidReveal>
              </If>
            </View>
          </If>

          {/* ─── STAGE B: CLI / ACP AGENT & MULTI-ACCOUNT MANAGER ─── */}
          <If when={stageMode() === 'cli'}>
            {/* Header Row */}
            <View style={{ ...row, gap: 12 }}>
              <View
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 10,
                  borderCurve: 'continuous',
                  backgroundColor: colors().subtle,
                  borderWidth: 1,
                  borderColor: colors().line,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Icon
                  name={brandGlyphFor(selectedCliId() + ' ' + cliDefLabel(), 'terminal')}
                  size={18}
                  color={colors().ink}
                />
              </View>
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text
                  style={{
                    fontSize: 17,
                    fontWeight: 700,
                    color: colors().ink,
                    fontSmoothing: 'antialiased',
                  }}
                >
                  {cliCreatingNew()
                    ? t('providers.customCli')
                    : cliDefLabel() || selectedCliId()}
                </Text>
                <Text style={{ fontSize: 12, color: colors().muted, numberOfLines: 1 }}>
                  {cliProbeResult()
                    ? cliProbeResult()!.summary
                    : selectedCliNative()?.version
                      ? `${selectedCliNative()!.version} · ${cliDefDriver() === 'pi_rpc' ? 'Pi RPC' : 'ACP'}`
                      : `${cliDefCmd() || selectedCliId()} · ${cliDefDriver() === 'pi_rpc' ? 'Pi RPC' : 'ACP'}`}
                </Text>
              </View>
              <If when={!cliCreatingNew()}>
                <Action
                  size="xs"
                  variant="subtle"
                  icon="zap"
                  id="ProbeCliAgent"
                  disabled={cliProbeBusy()}
                  text={t('cliAccounts.checkVersion')}
                  on={probeCliAgent}
                />
              </If>
            </View>

            <If when={cliProbeResult()}>
              {(pr) => (
                <View
                  testID="cli-probe-result"
                  style={{
                    paddingHorizontal: 13,
                    paddingVertical: 10,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: pr().ok ? colors().lineStrong : colors().danger,
                    backgroundColor: colors().subtle,
                    gap: 4,
                  }}
                >
                  <View style={{ ...row, gap: 8 }}>
                    <StatusDot tone={pr().ok ? 'online' : 'error'} size={6} />
                    <Text style={{ flex: 1, fontSize: 12.5, fontWeight: 600, color: colors().ink }}>
                      {pr().summary}
                    </Text>
                    <Text style={{ fontSize: 11, color: colors().muted }}>
                      {`${pr().latencyMs}ms`}
                    </Text>
                  </View>
                  <If when={pr().details.length > 0}>
                    <Text style={{ fontFamily: 'monospace', fontSize: 11.5, color: colors().secondary }}>
                      {pr().details.join('\n')}
                    </Text>
                  </If>
                </View>
              )}
            </If>

            {/* Account Manager Block */}
            <If when={!cliCreatingNew()}>
              <View
                testID="cli-accounts-manager"
                style={{
                  padding: 16,
                  borderRadius: 12,
                  borderCurve: 'continuous',
                  borderWidth: 1,
                  borderColor: colors().lineStrong,
                  backgroundColor: colors().card,
                  gap: 12,
                }}
              >
                <View style={{ ...row, gap: 10, alignItems: 'flex-start' }}>
                  <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                    <Text style={{ fontSize: 14, fontWeight: 700, color: colors().ink }}>
                      {t('cliAccounts.title')}
                    </Text>
                    <Text style={{ fontSize: 12, color: colors().muted, lineHeight: 17 }}>
                      {t('cliAccounts.subtitle')}
                    </Text>
                  </View>
                  <View style={{ ...wrap, gap: 6 }}>
                    <Action
                      size="xs"
                      variant="subtle"
                      icon="copy"
                      id="cli-account-snapshot-btn"
                      text={t('cliAccounts.snapshotBtn')}
                      on={snapshotDefaultAccount}
                    />
                    <Action
                      size="xs"
                      primary
                      icon="plus"
                      id="cli-account-add-btn"
                      text={t('cliAccounts.addBtn')}
                      on={() => addingAccount.set(!addingAccount())}
                    />
                  </View>
                </View>

                {/* Inline Add Account Form */}
                <If when={addingAccount()}>
                  <View
                    testID="cli-account-add-form"
                    style={{
                      padding: 13,
                      borderRadius: 10,
                      borderCurve: 'continuous',
                      borderWidth: 1,
                      borderColor: colors().line,
                      backgroundColor: colors().subtle,
                      gap: 10,
                    }}
                  >
                    <Segments
                      size="xs"
                      items={['isolated_home', 'api_key']}
                      labels={{
                        isolated_home: t('cliAccounts.kindIsolated'),
                        api_key: t('cliAccounts.kindApiKey'),
                      }}
                      testIDs={{
                        isolated_home: 'cli-account-kind-isolated',
                        api_key: 'cli-account-kind-apikey',
                      }}
                      value={acctKind()}
                      set={(v) => acctKind.set(v as CliAccountKind)}
                    />
                    <FilledField
                      id="cli-account-label-input"
                      label={t('cliAccounts.label')}
                      value={acctLabel()}
                      placeholder={t('cliAccounts.labelPlaceholder')}
                      onChange={(v) => acctLabel.set(v)}
                    />
                    <If when={acctKind() === 'api_key'}>
                      <FilledField
                        id="cli-account-apikey-input"
                        label="API Key"
                        value={acctApiKey()}
                        secret
                        placeholder={t('cliAccounts.apiKeyPlaceholder')}
                        onChange={(v) => acctApiKey.set(v)}
                      />
                      <FilledField
                        id="cli-account-baseurl-input"
                        label={t('providers.baseUrl')}
                        value={acctBaseUrl()}
                        placeholder={t('cliAccounts.baseUrlPlaceholder')}
                        onChange={(v) => acctBaseUrl.set(v)}
                      />
                    </If>
                    <View style={{ ...row, justifyContent: 'flex-end', gap: 8 }}>
                      <Action
                        size="xs"
                        variant="ghost"
                        text={t('common.cancel')}
                        on={() => addingAccount.set(false)}
                      />
                      <Action
                        size="xs"
                        primary
                        id="cli-account-save-confirm"
                        text={t('cliAccounts.createBtn')}
                        on={saveNewAccount}
                      />
                    </View>
                  </View>
                </If>

                {/* System Default Account Card */}
                <View
                  testID="cli-account-card-default"
                  style={{
                    ...row,
                    paddingHorizontal: 13,
                    paddingVertical: 11,
                    borderRadius: 10,
                    borderCurve: 'continuous',
                    borderWidth: 1,
                    borderColor: !selectedCliActiveId() ? colors().focusRing : colors().line,
                    backgroundColor: !selectedCliActiveId() ? colors().activeRow : colors().subtle,
                    gap: 10,
                  }}
                >
                  <StatusDot
                    tone={!selectedCliActiveId() ? 'online' : 'idle'}
                    size={6}
                  />
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <View style={{ ...row, gap: 6 }}>
                      <Text style={{ fontSize: 13, fontWeight: 600, color: colors().ink }}>
                        {t('cliAccounts.systemDefault')}
                      </Text>
                    </View>
                    <Text style={{ fontSize: 11.5, color: colors().muted, numberOfLines: 1 }}>
                      {selectedCliDefault()?.logged_in
                        ? selectedCliDefault()!.auth_summary || t('cliAccounts.loggedIn')
                        : t('cliAccounts.noDefaultAuth')}
                    </Text>
                  </View>
                  <If
                    when={!selectedCliActiveId()}
                    else={
                      <Action
                        size="xs"
                        variant="subtle"
                        id="cli-account-activate-default"
                        text={t('cliAccounts.switchBtn')}
                        on={() => void activateAccount(null)}
                      />
                    }
                  >
                    <View
                      testID="cli-account-active-default"
                      style={{
                        ...row,
                        gap: 5,
                        paddingHorizontal: 8,
                        paddingVertical: 3,
                        borderRadius: 999,
                        backgroundColor: colors().soft,
                      }}
                    >
                      <StatusDot tone="online" size={5} />
                      <Text style={{ fontSize: 11, fontWeight: 600, color: colors().jade }}>
                        {t('cliAccounts.activeBadge')}
                      </Text>
                    </View>
                  </If>
                </View>

                {/* Saved Account Slot Cards */}
                <Each of={selectedCliProfiles()} key={(acct) => acct.id}>
                  {(acct) => {
                    const isActive = () => selectedCliActiveId() === acct().id;
                    return (
                      <View
                        testID={'cli-account-card-' + acct().id}
                        style={{
                          ...row,
                          paddingHorizontal: 13,
                          paddingVertical: 11,
                          borderRadius: 10,
                          borderCurve: 'continuous',
                          borderWidth: 1,
                          borderColor: isActive() ? colors().focusRing : colors().line,
                          backgroundColor: isActive() ? colors().activeRow : colors().subtle,
                          gap: 10,
                        }}
                      >
                        <StatusDot
                          tone={isActive() ? 'online' : acct().logged_in ? 'agent' : 'idle'}
                          size={6}
                        />
                        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                          <View style={{ ...row, gap: 6 }}>
                            <Text style={{ fontSize: 13, fontWeight: 600, color: colors().ink }}>
                              {acct().label}
                            </Text>
                            <Text
                              style={{
                                fontSize: 10.5,
                                color: colors().secondary,
                                backgroundColor: colors().canvas,
                                paddingHorizontal: 6,
                                paddingVertical: 1,
                                borderRadius: 5,
                              }}
                            >
                              {acct().kind === 'isolated_home'
                                ? t('cliAccounts.kindIsolated')
                                : t('cliAccounts.kindApiKey')}
                            </Text>
                          </View>
                          <Text style={{ fontSize: 11.5, color: colors().muted, numberOfLines: 1 }}>
                            {acct().kind === 'api_key'
                              ? [acct().api_key_masked, acct().base_url].filter(Boolean).join(' · ')
                              : acct().logged_in
                                ? acct().auth_summary || t('cliAccounts.loggedIn')
                                : t('cliAccounts.readyForLogin')}
                          </Text>
                        </View>
                        <View style={{ ...row, gap: 6 }}>
                          <If when={acct().kind === 'isolated_home'}>
                            <Action
                              size="xs"
                              variant="subtle"
                              icon="terminal"
                              id={'cli-account-login-' + acct().id}
                              text={t('cliAccounts.terminalLogin')}
                              on={() => void launchTerminalLogin(acct())}
                            />
                          </If>
                          <If
                            when={isActive()}
                            else={
                              <Action
                                size="xs"
                                primary
                                id={'cli-account-activate-' + acct().id}
                                text={t('cliAccounts.switchBtn')}
                                on={() => void activateAccount(acct().id)}
                              />
                            }
                          >
                            <View
                              testID={'cli-account-active-' + acct().id}
                              style={{
                                ...row,
                                gap: 5,
                                paddingHorizontal: 8,
                                paddingVertical: 3,
                                borderRadius: 999,
                                backgroundColor: colors().soft,
                              }}
                            >
                              <StatusDot tone="online" size={5} />
                              <Text style={{ fontSize: 11, fontWeight: 600, color: colors().jade }}>
                                {t('cliAccounts.activeBadge')}
                              </Text>
                            </View>
                          </If>
                          <Action
                            size="xs"
                            compact
                            danger
                            icon="trash"
                            id={'cli-account-remove-' + acct().id}
                            text={t('common.delete')}
                            on={() => void removeAccount(acct().id)}
                          />
                        </View>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </If>

            {/* Collapsible Advanced CLI Config */}
            <View
              style={{
                borderRadius: 11,
                borderCurve: 'continuous',
                borderWidth: 1,
                borderColor: colors().line,
                backgroundColor: colors().card,
                overflow: 'hidden',
              }}
            >
              <View
                role="button"
                testID="cli-advanced-toggle"
                onPress={() => cliAdvancedOpen.set(!cliAdvancedOpen())}
                hoverStyle={{ backgroundColor: colors().hover }}
                style={{
                  ...row,
                  paddingHorizontal: 15,
                  paddingVertical: 11,
                  gap: 8,
                  cursor: 'pointer',
                }}
              >
                <View
                  style={{
                    transform: [{ rotate: cliAdvancedOpen() ? '90deg' : '0deg' }],
                    transitionProperty: 'transform',
                    transitionTimingFunction: SPRING_TACTILE,
                  }}
                >
                  <Icon name="chevronRight" size={13} color={colors().muted} />
                </View>
                <Text style={{ flex: 1, fontSize: 13, fontWeight: 600, color: colors().ink }}>
                  {t('cliAccounts.advancedConfig')}
                </Text>
                <Text style={{ fontSize: 11.5, color: colors().muted }}>
                  {cliDefDriver() === 'pi_rpc' ? 'Pi RPC' : 'ACP'}
                </Text>
              </View>

              <If when={cliAdvancedOpen()}>
                <FluidReveal
                  offsetY={-5}
                  style={{
                    paddingHorizontal: 15,
                    paddingBottom: 16,
                    paddingTop: 10,
                    borderTopWidth: 1,
                    borderColor: colors().line,
                    gap: 12,
                  }}
                >
                  <View style={{ ...row, gap: 10 }}>
                    <View style={{ flex: 1 }}>
                      <FilledField
                        id="config-id"
                        label={t('defs.id')}
                        value={cliDefId()}
                        onChange={(v) => cliDefId.set(v)}
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <FilledField
                        id="config-label"
                        label={t('defs.label')}
                        value={cliDefLabel()}
                        onChange={(v) => cliDefLabel.set(v)}
                      />
                    </View>
                  </View>

                  <Segments
                    items={['ACP', 'Pi RPC']}
                    labels={{ ACP: t('defs.driver.acp'), 'Pi RPC': t('defs.driver.pi_rpc') }}
                    value={cliDefDriver() === 'pi_rpc' ? 'Pi RPC' : 'ACP'}
                    set={(v) => cliDefDriver.set(v === 'Pi RPC' ? 'pi_rpc' : 'acp')}
                  />

                  <View style={{ ...row, gap: 10 }}>
                    <View style={{ flex: 1 }}>
                      <FilledField
                        id="config-command"
                        label={t('defs.command')}
                        value={cliDefCmd()}
                        onChange={(v) => cliDefCmd.set(v)}
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <FilledField
                        id="config-tui-command"
                        label={t('cliAccounts.tuiCommand')}
                        value={cliDefTuiCmd()}
                        placeholder="codex / claude / gemini"
                        onChange={(v) => cliDefTuiCmd.set(v)}
                      />
                    </View>
                  </View>

                  <FilledField
                    id="config-args"
                    label={t('defs.args')}
                    value={cliDefArgs()}
                    placeholder='["--acp"]'
                    onChange={(v) => cliDefArgs.set(v)}
                  />

                  <FilledField
                    id="config-env"
                    label={t('defs.env') + ' (${SECRET:NAME})'}
                    value={cliDefEnv()}
                    placeholder='{"CODEX_HOME":"/path/to/slot"}'
                    onChange={(v) => cliDefEnv.set(v)}
                  />

                  <View style={{ ...row, justifyContent: 'flex-end', gap: 8 }}>
                    <If
                      when={
                        !cliCreatingNew() &&
                        (configState()?.agents ?? []).some((a) => a.id === cliDefId())
                      }
                    >
                      <Action
                        size="xs"
                        danger
                        icon="trash"
                        id="cli-delete-agent-btn"
                        text={t('common.delete')}
                        on={removeCliAgent}
                      />
                    </If>
                    <Action
                      size="sm"
                      primary
                      id="Save agent"
                      text={t('defs.saveAgent')}
                      on={saveCliAgent}
                    />
                  </View>
                </FluidReveal>
              </If>
            </View>
          </If>
        </View>
      </Scroll>
    </View>
  );
}
