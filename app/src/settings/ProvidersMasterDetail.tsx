import { Clipboard, signal, Text, View } from 'nsh';
import { Input } from 'nsh/base';
import { colors } from '../theme';
import { t, tProtocol, tScope } from '../i18n';
import { protocols, scopes, uuid, type Provider, type Scope } from '../types';
import type { Workspace } from '../workspace';
import { Action, BoxCheck, Flag, row, wrap, label } from '../components/kit';
import {
  CapabilityTestCard,
  ChipField,
  FilledField,
  MasterDetailLayout,
  type AddMenuOption,
  type CapabilityTestResult,
  type MasterListItem,
} from './MasterDetailKit';

const scopePath = (scope: Scope) =>
  scope === 'shared' ? 'admin/providers/shared' : 'providers/personal';

type ProviderPreset = {
  id: string;
  label: () => string;
  name: string;
  url: string;
  protocol: Provider['protocol'];
  bearer: boolean;
  badgeColor: string;
  badgeText: string;
};

const providerPresets: ProviderPreset[] = [
  {
    id: 'openai',
    label: () => 'OpenAI',
    name: 'OpenAI',
    url: 'https://api.openai.com/v1',
    protocol: 'openai_responses',
    bearer: false,
    badgeColor: '#10A37F',
    badgeText: 'OA',
  },
  {
    id: 'anthropic',
    label: () => 'Anthropic',
    name: 'Anthropic',
    url: 'https://api.anthropic.com',
    protocol: 'anthropic_messages',
    bearer: false,
    badgeColor: '#D97757',
    badgeText: 'AN',
  },
  {
    id: 'gemini',
    label: () => 'Gemini',
    name: 'Google Gemini',
    url: 'https://generativelanguage.googleapis.com/v1beta/openai',
    protocol: 'openai_completions',
    bearer: false,
    badgeColor: '#4285F4',
    badgeText: 'GM',
  },
  {
    id: 'xai',
    label: () => 'xAI Grok',
    name: 'xAI Grok',
    url: 'https://api.x.ai/v1',
    protocol: 'openai_responses',
    bearer: false,
    badgeColor: '#E5E7EB',
    badgeText: 'xA',
  },
  {
    id: 'deepseek',
    label: () => 'DeepSeek',
    name: 'DeepSeek',
    url: 'https://api.deepseek.com/v1',
    protocol: 'openai_completions',
    bearer: false,
    badgeColor: '#4D6BFE',
    badgeText: 'DS',
  },
  {
    id: 'openrouter',
    label: () => 'OpenRouter',
    name: 'OpenRouter',
    url: 'https://openrouter.ai/api/v1',
    protocol: 'openai_completions',
    bearer: false,
    badgeColor: '#8B5CF6',
    badgeText: 'OR',
  },
  {
    id: 'ollama',
    label: () => t('providers.preset.ollama'),
    name: 'Ollama',
    url: 'http://127.0.0.1:11434/v1',
    protocol: 'openai_completions',
    bearer: false,
    badgeColor: '#E2E8F0',
    badgeText: 'OL',
  },
];

export function ProvidersMasterDetail(props: { w: Workspace }) {
  const { w } = props;
  const admin = () => w.account()?.role === 'admin';
  const available = () =>
    (Object.keys(scopes) as Scope[]).filter((s) =>
      s === 'local' ? !!w.host : s === 'personal' ? !!w.account() : admin(),
    );

  const selectedId = signal<string | null>(null);
  const sortMode = signal<'pinned' | 'name'>('pinned');
  const pinnedIds = signal(w.providers.filter((p) => p.pinned).map((p) => p.provider_id));
  const disabledIds = signal(w.providers.filter((p) => p.disabled).map((p) => p.provider_id));

  const scope = signal<Scope>(w.mode() === 'Local' ? 'local' : 'personal');
  const protocol = signal<Provider['protocol']>('openai_responses');
  const name = signal('');
  const url = signal('');
  const key = signal('');
  const models = signal('');
  const bearer = signal(false);
  const timeoutSec = signal('120');
  const caps = signal<string[]>(['chat', 'tools', 'stream']);
  const keyRoutes = signal('');
  const fallbackChain = signal('');
  const moreOpen = signal(false);
  const modelSearch = signal('');
  const editing = signal('');
  const found = signal<Provider['models']>([]);

  const testCap = signal('probe_list');
  const testInput = signal('Hello');
  const testRunning = signal(false);
  const testResult = signal<CapabilityTestResult | null>(null);

  const clear = () => {
    selectedId.set(null);
    editing.set('');
    key.set('');
    name.set('');
    url.set('');
    models.set('');
    found.set([]);
    bearer.set(false);
    timeoutSec.set('120');
    keyRoutes.set('');
    fallbackChain.set('');
    testResult.set(null);
  };

  const applyPreset = (preset: ProviderPreset) => {
    clear();
    name.set(preset.name);
    url.set(preset.url);
    protocol.set(preset.protocol);
    bearer.set(preset.bearer);
    found.set([]);
    testResult.set(null);
  };

  const selectProvider = (p: Provider) =>
    w.run(async () => {
      selectedId.set(p.provider_id);
      editing.set(p.provider_id);
      scope.set(p.badge);
      url.set('');
      bearer.set(false);
      timeoutSec.set(String(p.timeout_secs ?? ''));
      keyRoutes.set((p.key_routes ?? []).map((route) => route.pattern + '=••••••••').join('\n'));
      const bot = w.selected()?.spec();
      fallbackChain.set(bot?.provider_id === p.provider_id
        ? (bot.fallback_targets ?? []).map((ft) => ft.provider_id + ':' + ft.model).join(', ')
        : '');
      name.set(p.display_name);
      protocol.set(p.protocol);
      models.set(p.models.map((x) => x.id).join(', '));
      key.set('');
      found.set([]);
      testResult.set(null);
      try {
        const endpoint: [string, string] =
          p.badge === 'local'
            ? JSON.parse(w.host!.providerEndpoint(p.provider_id))
            : await w.hub.api(scopePath(p.badge) + '/' + encodeURIComponent(p.provider_id));
        if (editing() !== p.provider_id) return;
        url.set(endpoint[0]);
        bearer.set(endpoint[1] === 'bearer');
      } catch {
        /* Some shared providers may not expose endpoint details to non-admins */
      }
    });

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

  const save = () =>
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
      const routes = keyRoutes().split('\n').filter((line) => line.trim()).map((line) => {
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
      const fallbacks = fallbackChain().split(',').map((entry) => entry.trim()).filter(Boolean).map((entry) => {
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
      clear();
      await w.refreshProviders();
    });

  const remove = (p: Provider) =>
    w.run(async () => {
      if (p.badge === 'local') w.host!.removeLocalProvider(p.provider_id);
      else await w.hub.api(scopePath(p.badge) + '/' + encodeURIComponent(p.provider_id), 'DELETE');
      if (selectedId() === p.provider_id) clear();
      await w.refreshProviders();
    });

  const masterItems = (): MasterListItem[] => {
    const list = w.providers.map<MasterListItem>((p) => ({
      id: p.provider_id,
      title: p.display_name,
      subtitle: `${tScope(p.badge)} · ${tProtocol(p.protocol)}`,
      badgeText: p.display_name.slice(0, 2).toUpperCase(),
      badgeColor: p.badge === 'local' ? '#2DD4BF' : p.badge === 'shared' ? '#60A5FA' : '#A78BFA',
      disabled: disabledIds().includes(p.provider_id),
      pinned: pinnedIds().includes(p.provider_id),
    }));
    if (sortMode() === 'name') {
      list.sort((a, b) => a.title.localeCompare(b.title));
    } else {
      list.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
    }
    return list;
  };

  const addOptions = (): AddMenuOption[] => [
    {
      id: 'blank',
      label: t('providers.addHeader'),
      icon: 'plus',
      onSelect: clear,
    },
    ...providerPresets.map((preset) => ({
      id: preset.id,
      label: preset.label(),
      subtitle: preset.url,
      icon: 'sparkles' as const,
      onSelect: () => applyPreset(preset),
    })),
  ];

  const activeProvider = () => w.providers.find((p) => p.provider_id === selectedId()) ?? null;

  return (
    <MasterDetailLayout
      idPrefix="providers"
      items={masterItems()}
      selectedId={selectedId()}
      onSelect={(id) => {
        const p = w.providers.find((x) => x.provider_id === id);
        if (p) void selectProvider(p);
      }}
      addOptions={addOptions()}
      sortMode={sortMode}
      onBatchAction={(action, ids) => {
        if (action === 'disable') disabledIds.update((c) => [...new Set([...c, ...ids])]);
        else if (action === 'enable') disabledIds.update((c) => c.filter((x) => !ids.includes(x)));
        else if (action === 'delete') {
          for (const id of ids) {
            const p = w.providers.find((x) => x.provider_id === id);
            if (p && (p.badge !== 'shared' || admin())) void remove(p);
          }
        }
      }}
      detailHeader={{
        title: editing() ? name() || t('providers.editHeader') : t('providers.addHeader'),
        subtitle: `${tScope(scope())}  /  ${tProtocol(protocol())}`,
        disabled: editing() ? disabledIds().includes(editing()) : false,
        pinned: editing() ? pinnedIds().includes(editing()) : false,
        onToggleDisabled: editing()
          ? (next) =>
              disabledIds.update((cur) =>
                next ? [...new Set([...cur, editing()])] : cur.filter((x) => x !== editing()),
              )
          : undefined,
        onTogglePinned: editing()
          ? (next) =>
              pinnedIds.update((cur) =>
                next ? [...new Set([...cur, editing()])] : cur.filter((x) => x !== editing()),
              )
          : undefined,
      }}
      detailBody={
        <View style={{ gap: 10 }}>
          {/* Quick Presets Row */}
          <If when={!editing()}>
            <View style={{ gap: 5 }}>
              <Text style={label}>{t('providers.quickPresets')}</Text>
              <View style={{ ...wrap, gap: 5 }}>
                <Each of={providerPresets} key={(preset) => preset.id}>
                  {(preset) => (
                    <Action
                      size="xs"
                      variant="subtle"
                      id={'preset-' + preset().id}
                      text={preset().label()}
                      active={url().trim() === preset().url && protocol() === preset().protocol}
                      on={() => applyPreset(preset())}
                    />
                  )}
                </Each>
              </View>
            </View>
          </If>

          {/* Existing Provider Quick Edit Row for Backward-Compatible Selectors */}
          <If when={w.providers.length > 0}>
            <View style={{ ...wrap, gap: 5 }}>
              <Text style={label}>{t('providers.library')}</Text>
              <Each of={w.providers} key={(p) => p.provider_id}>
                {(p) => (
                  <View style={{ ...row, gap: 4 }}>
                    <Action
                      size="xs"
                      variant="subtle"
                      active={selectedId() === p().provider_id}
                      id={'edit-' + p().provider_id}
                      text={`${p().display_name} (${p().models.map((m) => m.id).join(', ')})`}
                      on={() => void selectProvider(p())}
                    />
                  </View>
                )}
              </Each>
            </View>
          </If>

          <If
            when={available().length > 0}
            else={<Text style={label}>{t('providers.signInHint')}</Text>}
          >
            <View style={{ ...wrap, gap: 6 }}>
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
              <View style={{ width: 1, height: 18, backgroundColor: colors().line }} />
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

            <If when={protocol() === 'anthropic_messages'}>
              <Flag
                id="anthropic-bearer"
                text={t('providers.useBearer')}
                checked={bearer()}
                set={(v) => bearer.set(v)}
              />
            </If>

            <FilledField
              id="provider-name"
              label={t('providers.name')}
              value={name()}
              placeholder="OpenAI / DeepSeek"
              onChange={(v) => name.set(v)}
            />

            <View style={{ ...row, gap: 8 }}>
              <View style={{ flex: 2 }}>
                <ChipField
                  label={t('p1.enabledCaps')}
                  options={[
                    { id: 'chat', label: 'Chat' },
                    { id: 'tools', label: 'Tools' },
                    { id: 'stream', label: 'Stream' },
                    { id: 'vision', label: 'Vision' },
                  ]}
                  selected={caps()}
                  onToggle={(id) =>
                    caps.update((cur) =>
                      cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id],
                    )
                  }
                />
              </View>
              <View style={{ flex: 1 }}>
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

            <FilledField
              id="provider-key"
              label={
                editing()
                  ? t('providers.apiKeyEdit')
                  : scope() === 'local'
                    ? t('providers.apiKeyLocal')
                    : t('providers.apiKey')
              }
              value={key()}
              secret
              onChange={(v) => key.set(v)}
            />

            <View style={{ ...row, gap: 8 }}>
              <Action
                size="xs"
                id="Test & Fetch Models"
                text={t('providers.testAndFetch')}
                icon="refresh"
                active
                on={probe}
              />
              <If when={found().length > 3}>
                <Input
                  placeholder={t('composer.filterFiles')}
                  value={modelSearch()}
                  onChange={(e) => modelSearch.set(e.value)}
                  style={{
                    flex: 1,
                    height: 26,
                    fontSize: 12,
                    paddingHorizontal: 8,
                    borderRadius: 6,
                    borderWidth: 1,
                    borderColor: colors().line,
                    backgroundColor: colors().subtle,
                    color: colors().ink,
                  }}
                />
              </If>
            </View>

            <If when={found().length > 0}>
              <View style={{ ...wrap, gap: 8 }}>
                <Each
                  of={found().filter(
                    (m) =>
                      !modelSearch().trim() ||
                      m.id.toLowerCase().includes(modelSearch().toLowerCase()),
                  )}
                >
                  {(m) => (
                    <View style={row}>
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
                      >
                        <Text style={label}>{m().display_name || m().id}</Text>
                      </View>
                    </View>
                  )}
                </Each>
              </View>
            </If>

            <FilledField
              id="provider-models"
              label={t('providers.models')}
              value={models()}
              placeholder="gpt-4o, claude-sonnet-4"
              onChange={(v) => models.set(v)}
            />

            {/* More Fold: Per-Model Key Routes + Fallback Model Chain */}
            <If when={moreOpen()}>
              <View
                testID="providers-more-fold"
                style={{
                  gap: 8,
                  paddingTop: 6,
                  borderTopWidth: 1,
                  borderColor: colors().line,
                }}
              >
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
              </View>
            </If>

            <Text style={{ fontSize: 11.5, color: colors().muted }}>
              {scope() === 'local'
                ? t('providers.scopeHint.local')
                : scope() === 'personal'
                  ? t('providers.scopeHint.personal')
                  : t('providers.scopeHint.shared')}
            </Text>
          </If>
        </View>
      }
      detailFooter={
        available().length > 0
          ? {
              saveId: 'Save provider',
              saveLabel: t('providers.save'),
              onSave: save,
              hasMore: true,
              moreOpen,
              onClone: activeProvider()
                ? () => {
                    editing.set('');
                    selectedId.set(null);
                    name.set(name() + ' Copy');
                  }
                : undefined,
              onExportJson: () => {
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
              },
              onDelete:
                activeProvider() && (activeProvider()!.badge !== 'shared' || admin())
                  ? () => void remove(activeProvider()!)
                  : undefined,
            }
          : undefined
      }
      capabilityCard={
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
      }
    />
  );
}
