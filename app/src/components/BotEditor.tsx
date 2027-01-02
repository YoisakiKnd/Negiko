import { Text, View, signal, type Signal } from 'nsh';
import { Input } from 'nsh/base';
import { Action, Field, Flag, Segments, Sheet, StyledSlider, row, wrap, label, card } from './kit';
import { colors } from '../theme';
import { t } from '../i18n';
import type { Workspace } from '../workspace';
import { newBot, type BotSpec, type Resident } from '../resident';
import { joinPath } from '../studio';
import type { FileEntry } from '../types';

export const EXPERT_TEMPLATES = [
  {
    id: 'architect',
    nameZh: '架构师',
    nameEn: 'Architect',
    badge: 'AR',
    color: '#2563EB',
    prompt:
      'You are a Principal Systems Architect. Design clean module boundaries, strict wire contracts, and zero-conflict scalable architectures before coding.',
  },
  {
    id: 'designer',
    nameZh: '前端审美官',
    nameEn: 'UI Aestheticist',
    badge: 'UI',
    color: '#7C3AED',
    prompt:
      'You are a High-Craft UI Designer & Frontend Engineer. Focus on spacing rhythm, clear visual hierarchy, dark-mode contrast, and responsive precision.',
  },
  {
    id: 'security',
    nameZh: '安全审计',
    nameEn: 'Security Auditor',
    badge: 'SC',
    color: '#BE466E',
    prompt:
      'You are a Security Auditor. Inspect SSRF boundaries, credential redaction, command injection risks, and permission gates ruthlessly.',
  },
  {
    id: 'qa',
    nameZh: '测试专家',
    nameEn: 'QA Engineer',
    badge: 'QA',
    color: '#0D9488',
    prompt:
      'You are a Verification & E2E QA Engineer. Write deterministic assertions, edge-case coverage, and verify every workflow end to end.',
  },
];

export function Tune(props: { spec: Signal<BotSpec>; w?: Workspace }) {
  const { spec } = props;
  const set = (patch: Partial<BotSpec>) => spec.update((b) => ({ ...b, ...patch }));
  const effort = ['Auto', 'Low', 'Med', 'High'];
  const values = ['', 'low', 'medium', 'high'];
  return (
    <View style={{ gap: 10 }}>
      <Text style={label}>{t('editor.systemPrompt')}</Text>
      <Input
        testID="system-prompt"
        multiline
        style={{
          height: 66,
          padding: 9,
          borderRadius: 8,
          color: colors().ink,
          backgroundColor: colors().canvas,
        }}
        value={spec().system_prompt}
        onChange={(e) => set({ system_prompt: e.value })}
        placeholder={t('editor.systemPromptPlaceholder')}
      />
      <If when={spec().backend === 'api'}>
        <Flag
          id="Enable Workspace Tools"
          text={t('editor.enableWorkspaceTools')}
          checked={spec().tools}
          set={(tools) => set({ tools })}
        />
        <Flag
          id="Enable Web Search & Fetch"
          text={t('editor.enableWebTools')}
          checked={!!spec().web_tools}
          set={(web_tools) => set({ web_tools })}
        />
        <Flag
          id="Auto-load AGENTS.md / CLAUDE.md"
          text={t('editor.autoProjectRules')}
          checked={spec().project_rules !== false}
          set={(project_rules) => set({ project_rules })}
        />
        <Flag
          id="Enable MCP Tools"
          text={t('editor.enableMcpTools')}
          checked={!!spec().mcp_tools}
          set={(mcp_tools) => set({ mcp_tools })}
        />
        <Flag
          id="bot-browser-tools-switch"
          text={t('editor.enableBrowserTools')}
          checked={!!spec().browser_tools}
          set={(browser_tools) => set({ browser_tools })}
        />
        <Flag
          id="bot-computer-tools-switch"
          text={t('editor.enableComputerTools')}
          checked={!!spec().computer_tools}
          set={(computer_tools) => set({ computer_tools })}
        />
        <Flag
          id="bot-memory-tools-switch"
          text={t('editor.enableMemoryTools')}
          checked={!!spec().memory_tools}
          set={(memory_tools) => set({ memory_tools })}
        />
        <If when={props.w && props.w.choices.length > 1}>
          <View style={{ gap: 5 }}>
            <Text style={label}>{t('editor.fallbackTargets')}</Text>
            <View style={{ ...wrap, gap: 5 }}>
              <Each of={props.w!.choices}>
                {(c) => {
                  const key = () => `${c().provider.provider_id}:${c().model}`;
                  const active = () =>
                    (spec().fallback_targets ?? []).some(
                      (ft) => ft.provider_id === c().provider.provider_id && ft.model === c().model,
                    );
                  return (
                    <Action
                      size="xs"
                      variant="subtle"
                      id={'fallback-choice-' + key().replace(/:/g, '-')}
                      active={active()}
                      text={`${c().provider.display_name} · ${c().model}`}
                      on={() => {
                        const cur = spec().fallback_targets ?? [];
                        const next = active()
                          ? cur.filter(
                              (ft) =>
                                !(
                                  ft.provider_id === c().provider.provider_id &&
                                  ft.model === c().model
                                ),
                            )
                          : [...cur, { provider_id: c().provider.provider_id, model: c().model }];
                        set({ fallback_targets: next });
                      }}
                    />
                  );
                }}
              </Each>
            </View>
          </View>
        </If>
        <Text style={label}>{t('editor.reasoningEffort')}</Text>
        <Segments
          items={effort}
          labels={{
            Auto: t('editor.effort.auto'),
            Low: t('editor.effort.low'),
            Med: t('editor.effort.med'),
            High: t('editor.effort.high'),
          }}
          value={effort[Math.max(0, values.indexOf(spec().effort))]}
          set={(v) => set({ effort: values[effort.indexOf(v)] })}
        />
        <Text style={label}>
          {t('editor.temperature', { v: spec().temperature.toFixed(2) })}
        </Text>
        <StyledSlider
          testID="bot-temperature-slider"
          accessibilityLabel={t('editor.temperatureLabel')}
          min={0}
          max={2}
          step={0.05}
          value={spec().temperature}
          onChange={(e) => set({ temperature: Number(e.value) })}
        />
        <View style={row}>
          <Each of={['budget', 'max'] as const}>
            {(key) => (
              <View style={{ gap: 5, flex: 1 }}>
                <Text style={label}>
                  {key() === 'budget' ? t('editor.thinkingBudget') : t('editor.maxTokens')}
                </Text>
                <Input
                  testID={key()}
                  placeholder={t('common.auto')}
                  value={spec()[key()]}
                  onChange={(e) => set({ [key()]: e.value.replace(/[^0-9]/g, '') })}
                  style={{
                    padding: 8,
                    backgroundColor: colors().canvas,
                    color: colors().ink,
                    borderRadius: 7,
                  }}
                />
              </View>
            )}
          </Each>
        </View>
        <Flag
          id="Parse <think>"
          text={t('editor.parseThink')}
          checked={spec().parse}
          set={(parse) => set({ parse })}
        />
      </If>
    </View>
  );
}

export function BotEditor(props: { w: Workspace; bot?: Resident; close: () => void }) {
  const { w, bot, close } = props;
  const nodes = () => w.link.nodes().filter((n) => n.online);
  const first = nodes()[0];
  const choice = w.choices[0];
  const start = bot?.spec() ?? {
    ...newBot('', first?.node_id ?? ''),
    workspace_dir: first?.allowed_roots[0] ?? '',
    agent: first?.agents[0] ?? '',
    model: choice?.model ?? '',
    provider_id: choice?.provider.provider_id ?? '',
  };
  const spec = signal(start),
    name = signal(start.name),
    badge = signal(start.badge),
    folder = signal(start.workspace_dir),
    auto = signal(!bot && start.node_id === 'local'),
    dirs = signal<FileEntry[]>([]),
    confirm = signal(false);
  const machine = () => nodes().find((n) => n.node_id === spec().node_id);
  const sshHosts = () => w.studio.allSshHosts(spec().node_id);
  const patch = (p: Partial<BotSpec>) => spec.update((s) => ({ ...s, ...p }));
  const browse = (path: string) =>
    w.run(async () => {
      const sshId = spec().ssh_host_id;
      const r = sshId
        ? await w.studio.request(spec().node_id, {
            op: 'sftp.list_dir',
            ssh_host_id: sshId,
            path,
          })
        : await w.studio.request(spec().node_id, { op: 'local.fs_tree', path });
      if (r.op === 'sftp.entries') {
        folder.set(r.path || path);
        auto.set(false);
        dirs.set(r.entries.filter((e) => e.is_dir));
      } else if (r.op === 'local.fs_entries') {
        folder.set(path);
        auto.set(false);
        dirs.set(r.entries.filter((e) => e.is_dir));
      }
    });
  const save = () =>
    w.run(async () => {
      await w.saveBot(
        { ...spec(), name: name().trim(), badge: badge().slice(0, 2), workspace_dir: folder().trim() },
        bot,
        auto(),
      );
      close();
    });
  return (
    <Sheet title={bot ? t('editor.editBot') : t('editor.newBot')} close={close} notice={w.notice()}>
      <If when={!bot}>
        <View style={{ gap: 6 }}>
          <Text style={label}>{t('editor.expertTemplates')}</Text>
          <View style={{ ...wrap, gap: 6 }}>
            <Each of={EXPERT_TEMPLATES} key={(tpl) => tpl.id}>
              {(tpl) => (
                <Action
                  size="xs"
                  variant="subtle"
                  icon="sparkles"
                  id={'expert-tpl-' + tpl().id}
                  text={tpl().nameZh}
                  on={() => {
                    name.set(tpl().nameZh);
                    badge.set(tpl().badge);
                    patch({ color: tpl().color, system_prompt: tpl().prompt, tools: true });
                  }}
                />
              )}
            </Each>
          </View>
        </View>
      </If>
      <View style={row}>
        <View style={{ flex: 1 }}>
          <Field title={t('editor.name')} id="bot-name" value={name} submit={save} />
        </View>
        <View style={{ width: 94 }}>
          <Field title={t('editor.badge')} id="bot-badge" value={badge} placeholder="AB" />
        </View>
      </View>
      <View style={row}>
        <Text style={label}>{t('editor.avatar')}</Text>
        <Each of={['#2563EB', '#0D9488', '#7C3AED', '#BE466E', '#C26328', '#475569']}>
          {(c) => (
            <View
              role="button"
              accessibilityLabel={t('editor.colorLabel', { c: c() })}
              onPress={() => patch({ color: c() })}
              style={{
                height: 27,
                width: 27,
                borderRadius: 14,
                backgroundColor: c(),
                borderWidth: spec().color === c() ? 2 : 0,
                borderColor: colors().ink,
              }}
            />
          )}
        </Each>
      </View>
      <View style={card}>
        <Text style={label}>{t('editor.targetMachine')}</Text>
        <View style={wrap}>
          <Each of={nodes()}>
            {(n) => (
              <Action
                icon="cpu"
                text={n().display_name}
                active={n().node_id === spec().node_id}
                on={() => {
                  patch({ node_id: n().node_id, agent: n().agents[0] ?? '' });
                  folder.set(n().allowed_roots[0] ?? '');
                  auto.set(n().node_id === 'local');
                  dirs.set([]);
                }}
              />
            )}
          </Each>
        </View>
        <If when={!machine()}>
          <Text style={label}>{t('editor.pairFirst')}</Text>
        </If>
        <If when={sshHosts().length > 0}>
          <Text style={label}>{t('ssh.borrowChannel')}</Text>
          <View style={wrap}>
            <Action
              size="xs"
              icon="cpu"
              id="bot-ssh-none"
              text={t('ssh.localChannel')}
              active={!spec().ssh_host_id}
              on={() => {
                patch({ ssh_host_id: null });
                folder.set(machine()?.allowed_roots[0] ?? '');
                auto.set(!bot && spec().node_id === 'local');
                dirs.set([]);
              }}
            />
            <Each of={sshHosts()} key={(item) => item.host.id}>
              {(item) => (
                <Action
                  size="xs"
                  icon="server"
                  id={'bot-ssh-' + item().host.id}
                  text={'ssh:' + item().host.label}
                  active={spec().ssh_host_id === item().host.id}
                  on={() => {
                    patch({ ssh_host_id: item().host.id });
                    auto.set(false);
                    folder.set(item().host.default_dir || '~/work');
                    dirs.set([]);
                  }}
                />
              )}
            </Each>
          </View>
        </If>
        <If when={spec().node_id === 'local' && !spec().ssh_host_id}>
          <Flag
            id="Auto-create dedicated folder"
            text={t('editor.autoFolder')}
            checked={auto()}
            set={(v) => auto.set(v)}
          />
          <Action
            icon="folderOpen"
            id="Browse local folder…"
            text={t('editor.browseLocal')}
            on={() =>
              w.run(async () => {
                const path = await w.host!.chooseDirectory();
                if (path) {
                  auto.set(false);
                  folder.set(path);
                }
              })
            }
          />
        </If>
        <If when={!auto() || !!spec().ssh_host_id}>
          <Field title={t('editor.dedicatedWorkspace')} value={folder} id="bot-workspace" />
          <If when={!spec().ssh_host_id}>
            <View style={wrap}>
              <Each of={machine()?.allowed_roots}>
                {(r) => <Action icon="folder" text={r()} on={() => browse(r())} />}
              </Each>
            </View>
          </If>
          <View style={wrap}>
            <Each of={dirs()}>
              {(d) => (
                <Action icon="folder" text={d().name} on={() => browse(joinPath(folder(), d().name))} />
              )}
            </Each>
          </View>
          <Action
            id="Create subfolder"
            text={t('editor.createSubfolder')}
            icon="plus"
            on={() =>
              w.run(async () => {
                const sshId = spec().ssh_host_id;
                await w.studio.request(
                  spec().node_id,
                  sshId
                    ? { op: 'sftp.mkdir', ssh_host_id: sshId, path: folder() }
                    : { op: 'local.mkdir', path: folder() },
                );
                dirs.set([]);
              })
            }
          />
          <If when={spec().node_id === 'local' && !spec().ssh_host_id}>
            <Text style={label}>{t('editor.grantHint')}</Text>
          </If>
        </If>
      </View>
      <Segments
        items={['3-API Endpoint', 'ACP CLI Agent']}
        labels={{
          '3-API Endpoint': t('editor.backend.api'),
          'ACP CLI Agent': t('editor.backend.acp'),
        }}
        value={spec().backend === 'api' ? '3-API Endpoint' : 'ACP CLI Agent'}
        set={(v) => patch({ backend: v === '3-API Endpoint' ? 'api' : 'acp' })}
      />
      <View style={wrap}>
        <If
          when={spec().backend === 'api'}
          else={
            <Each of={machine()?.agents}>
              {(a) => (
                <Action
                  text={a()}
                  icon="terminal"
                  active={a() === spec().agent}
                  on={() => patch({ agent: a() })}
                />
              )}
            </Each>
          }
        >
          <Each of={w.choices}>
            {(c) => (
              <Action
                text={c().provider.display_name + ' · ' + c().model}
                active={c().provider.provider_id === spec().provider_id && c().model === spec().model}
                on={() => patch({ provider_id: c().provider.provider_id, model: c().model })}
              />
            )}
          </Each>
          <If when={!w.choices.length}>
            <Action
              id="Configure Providers"
              text={t('bot.configureProviders')}
              on={() => {
                close();
                w.settings.set('Providers');
              }}
            />
          </If>
        </If>
      </View>
      <View style={card}>
        <Tune spec={spec} w={w} />
      </View>
      <View style={row}>
        <If when={bot}>
          <Action
            danger
            icon="trash"
            id={confirm() ? 'Confirm delete' : 'Delete Bot'}
            text={confirm() ? t('editor.confirmDelete') : t('editor.deleteBot')}
            on={() => {
              if (!confirm()) confirm.set(true);
              else
                void w.run(async () => {
                  await w.deleteBot(bot!);
                  close();
                });
            }}
          />
        </If>
        <View style={{ flex: 1 }} />
        <Action
          primary
          id={bot ? 'Save Bot' : 'Create Bot'}
          text={bot ? t('editor.saveBot') : t('editor.createBot')}
          on={save}
        />
      </View>
    </Sheet>
  );
}
