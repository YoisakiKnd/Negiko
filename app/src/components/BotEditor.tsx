import { Text, View, signal, type Signal } from 'nsh';
import { Input } from 'nsh/base';
import { Action, Field, Flag, Segments, Sheet, StyledSlider, row, wrap, label, card } from './kit';
import { colors } from '../theme';
import { appLocale, t } from '../i18n';
import type { Workspace } from '../workspace';
import { newBot, type BotSpec, type Resident } from '../resident';
import {
  BOT_AVATAR_COLORS,
  BOT_AVATAR_ICONS,
  BOT_BACKDROP_PRESETS,
  EXPERT_TEMPLATES,
  defaultMemoryMd,
  defaultSoulMd,
  defaultUserMd,
  isValidHexColor,
  type ExpertBotTemplate,
} from '../botTemplates';
import { BotAvatar, pickAvatarDataUrl } from './BotAvatar';
import { MillerColumnExplorer } from './MillerColumnExplorer';
import { Icon } from './icons';
import { monoFont } from '../design/tokens';

export { EXPERT_TEMPLATES };

function parseStartersInput(raw: string): string[] {
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 4);
}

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
  const spec = signal<BotSpec>(start),
    name = signal(start.name),
    badge = signal(start.badge),
    tagline = signal(start.tagline ?? ''),
    greeting = signal(start.greeting ?? ''),
    startersText = signal((start.starters ?? []).join('\n')),
    backdropHex = signal(start.backdrop ?? ''),
    folder = signal(start.workspace_dir),
    auto = signal(!bot && start.node_id === 'local'),
    selectedTemplate = signal<ExpertBotTemplate | null>(null),
    confirm = signal(false);

  const machine = () => nodes().find((n) => n.node_id === spec().node_id);
  const sshHosts = () => w.studio.allSshHosts(spec().node_id);
  const patch = (p: Partial<BotSpec>) => spec.update((s) => ({ ...s, ...p }));

  const applyTemplate = (tpl: ExpertBotTemplate) => {
    const isZh = appLocale() === 'zh-CN';
    const nextName = isZh ? tpl.nameZh : tpl.nameEn;
    const nextTagline = isZh ? tpl.taglineZh : tpl.taglineEn;
    const nextGreeting = isZh ? tpl.greetingZh : tpl.greetingEn;
    const nextStarters = isZh ? tpl.startersZh : tpl.startersEn;
    selectedTemplate.set(tpl);
    name.set(nextName);
    badge.set(tpl.badge);
    tagline.set(nextTagline);
    greeting.set(nextGreeting);
    startersText.set(nextStarters.join('\n'));
    backdropHex.set(tpl.backdrop);
    patch({
      color: tpl.color,
      backdrop: tpl.backdrop,
      avatar_icon: tpl.avatar_icon,
      system_prompt: tpl.prompt,
      tagline: nextTagline,
      greeting: nextGreeting,
      starters: nextStarters,
      tools: true,
      memory_tools: true,
      web_tools: true,
    });
  };

  const uploadAvatar = () =>
    void w.run(async () => {
      const dataUrl = await pickAvatarDataUrl(w);
      if (dataUrl) patch({ avatar_image: dataUrl });
    });

  const save = () =>
    w.run(async () => {
      const cleanHex = backdropHex().trim();
      const nextSpec: BotSpec = {
        ...spec(),
        name: name().trim(),
        badge: badge().slice(0, 2),
        tagline: tagline().trim(),
        greeting: greeting().trim(),
        starters: parseStartersInput(startersText()),
        backdrop: isValidHexColor(cleanHex) ? cleanHex : '',
        workspace_dir: folder().trim(),
      };
      const loc = appLocale();
      const tpl = selectedTemplate();
      const seedSoul = auto()
        ? {
            soul: tpl
              ? loc === 'zh-CN'
                ? tpl.soulMarkdownZh
                : tpl.soulMarkdownEn
              : defaultSoulMd(nextSpec, loc),
            user: defaultUserMd(loc),
            memory: defaultMemoryMd(nextSpec, loc),
          }
        : undefined;
      await w.saveBot(nextSpec, bot, auto(), seedSoul);
      close();
    });

  const previewSpec = () => ({
    name: name() || 'Bot',
    badge: badge(),
    color: spec().color,
    avatar_image: spec().avatar_image,
    avatar_icon: spec().avatar_icon,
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
                  icon={tpl().avatar_icon}
                  id={'expert-tpl-' + tpl().id}
                  active={selectedTemplate()?.id === tpl().id}
                  text={appLocale() === 'zh-CN' ? tpl().nameZh : tpl().nameEn}
                  on={() => applyTemplate(tpl())}
                />
              )}
            </Each>
          </View>
        </View>
      </If>

      {/* Avatar Live Preview + Name / Badge */}
      <View style={{ ...row, gap: 12, alignItems: 'flex-end' }}>
        <BotAvatar spec={previewSpec()} size={48} radius={13} />
        <View style={{ flex: 1 }}>
          <Field title={t('editor.name')} id="bot-name" value={name} submit={save} />
        </View>
        <View style={{ width: 88 }}>
          <Field title={t('editor.badge')} id="bot-badge" value={badge} placeholder="AB" />
        </View>
      </View>

      {/* Visual Identity: Custom Avatar Image, Vector Icon, Accent & Atmospheric Backdrop */}
      <View style={{ ...card, gap: 10 }}>
        <View style={{ ...row, gap: 8, flexWrap: 'wrap' }}>
          <Text style={label}>{t('editor.avatarImage')}</Text>
          <Action
            size="xs"
            variant="subtle"
            icon="image"
            id="bot-avatar-upload-btn"
            text={t('editor.uploadAvatar')}
            on={uploadAvatar}
          />
          <If when={spec().avatar_image}>
            <Action
              size="xs"
              variant="ghost"
              icon="close"
              id="bot-avatar-clear-btn"
              text={t('editor.clearAvatar')}
              on={() => patch({ avatar_image: '' })}
            />
          </If>
        </View>

        <View style={{ gap: 5 }}>
          <Text style={label}>{t('editor.avatarIcon')}</Text>
          <View style={{ ...wrap, gap: 5 }}>
            <Action
              size="xs"
              variant="subtle"
              id="bot-icon-none"
              active={!spec().avatar_icon}
              text={t('editor.iconBadgeMode')}
              on={() => patch({ avatar_icon: '' })}
            />
            <Each of={BOT_AVATAR_ICONS} key={(g) => g}>
              {(g) => (
                <View
                  role="button"
                  testID={'bot-icon-' + g()}
                  accessibilityLabel={g()}
                  onPress={() => patch({ avatar_icon: g() })}
                  hoverStyle={{ backgroundColor: colors().hover }}
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 7,
                    borderWidth: spec().avatar_icon === g() ? 1.5 : 1,
                    borderColor: spec().avatar_icon === g() ? colors().ink : colors().line,
                    backgroundColor:
                      spec().avatar_icon === g() ? colors().activeRow : colors().subtle,
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <Icon name={g()} size={14} color={colors().ink} />
                </View>
              )}
            </Each>
          </View>
        </View>

        <View style={{ ...row, gap: 8, flexWrap: 'wrap' }}>
          <Text style={label}>{t('editor.avatar')}</Text>
          <Each of={BOT_AVATAR_COLORS}>
            {(c) => (
              <View
                role="button"
                accessibilityLabel={t('editor.colorLabel', { c: c() })}
                onPress={() => patch({ color: c() })}
                style={{
                  height: 24,
                  width: 24,
                  borderRadius: 12,
                  backgroundColor: c(),
                  borderWidth: spec().color === c() ? 2 : 0,
                  borderColor: colors().ink,
                  cursor: 'pointer',
                }}
              />
            )}
          </Each>
        </View>

        <View style={{ gap: 6 }}>
          <View style={{ ...row, gap: 8 }}>
            <Text style={label}>{t('editor.backdrop')}</Text>
            <Input
              testID="bot-backdrop-hex"
              placeholder="#8B5CF6"
              value={backdropHex()}
              onChange={(e) => {
                backdropHex.set(e.value);
                const raw = e.value.trim();
                if (!raw || isValidHexColor(raw)) {
                  patch({ backdrop: raw });
                }
              }}
              style={{
                width: 92,
                height: 24,
                paddingHorizontal: 7,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: colors().line,
                backgroundColor: colors().canvas,
                color: colors().ink,
                placeholderColor: colors().muted,
                fontFamily: monoFont(),
                fontSize: 11,
              }}
            />
          </View>
          <View style={{ ...wrap, gap: 6 }}>
            <Each of={BOT_BACKDROP_PRESETS} key={(p) => p.hex || 'none'}>
              {(preset, idx) => {
                const active = () => (backdropHex().trim() || '') === preset().hex;
                return (
                  <View
                    role="button"
                    testID={'bot-backdrop-' + idx()}
                    accessibilityLabel={appLocale() === 'zh-CN' ? preset().nameZh : preset().nameEn}
                    onPress={() => {
                      backdropHex.set(preset().hex);
                      patch({ backdrop: preset().hex });
                    }}
                    hoverStyle={{ borderColor: colors().ink }}
                    style={{
                      ...row,
                      height: 24,
                      paddingHorizontal: 8,
                      gap: 5,
                      borderRadius: 7,
                      borderWidth: active() ? 1.5 : 1,
                      borderColor: active() ? colors().ink : colors().line,
                      backgroundColor: preset().hex ? preset().hex + '22' : colors().subtle,
                      cursor: 'pointer',
                    }}
                  >
                    <View
                      style={{
                        width: 10,
                        height: 10,
                        borderRadius: 5,
                        backgroundColor: preset().hex || colors().muted,
                      }}
                    />
                    <Text style={{ fontSize: 11, color: colors().ink }}>
                      {appLocale() === 'zh-CN' ? preset().nameZh : preset().nameEn}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
        </View>
      </View>

      {/* Companion Persona: Tagline, Greeting, Starters */}
      <View style={{ ...card, gap: 8 }}>
        <Field
          title={t('editor.tagline')}
          id="bot-tagline"
          value={tagline}
          placeholder={t('editor.taglinePlaceholder')}
        />
        <View style={{ gap: 4 }}>
          <Text style={label}>{t('editor.greeting')}</Text>
          <Input
            testID="bot-greeting"
            multiline
            placeholder={t('editor.greetingPlaceholder')}
            value={greeting()}
            onChange={(e) => greeting.set(e.value)}
            style={{
              height: 52,
              padding: 8,
              borderRadius: 8,
              backgroundColor: colors().canvas,
              color: colors().ink,
              placeholderColor: colors().muted,
              fontSize: 12.5,
            }}
          />
        </View>
        <View style={{ gap: 4 }}>
          <Text style={label}>{t('editor.starters')}</Text>
          <Input
            testID="bot-starters"
            multiline
            placeholder={t('editor.startersPlaceholder')}
            value={startersText()}
            onChange={(e) => startersText.set(e.value)}
            style={{
              height: 62,
              padding: 8,
              borderRadius: 8,
              backgroundColor: colors().canvas,
              color: colors().ink,
              placeholderColor: colors().muted,
              fontSize: 12,
            }}
          />
        </View>
      </View>

      {/* Machine & Miller Column Workspace Selector */}
      <View style={{ ...card, gap: 8 }}>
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
                  auto.set(!bot && n().node_id === 'local');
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
                  }}
                />
              )}
            </Each>
          </View>
        </If>
        <If when={spec().node_id === 'local' && !spec().ssh_host_id}>
          <View style={{ ...row, gap: 10, flexWrap: 'wrap' }}>
            <Flag
              id="Auto-create dedicated folder"
              text={t('editor.autoFolder')}
              checked={auto()}
              set={(v) => auto.set(v)}
            />
            <Action
              size="xs"
              variant="subtle"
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
          </View>
        </If>
        <If when={!auto() || !!spec().ssh_host_id}>
          <Text style={label}>{t('editor.dedicatedWorkspace')}</Text>
          <MillerColumnExplorer
            w={w}
            nodeId={() => spec().node_id}
            sshHostId={() => spec().ssh_host_id ?? null}
            cwd={folder}
            height={230}
            pathInputId="bot-workspace"
            newFolderConfirmId="Create subfolder"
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
