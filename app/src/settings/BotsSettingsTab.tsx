import { Scroll, signal, Text, View } from 'nsh';
import { Input } from 'nsh/base';
import { colors } from '../theme';
import { appLocale, t } from '../i18n';
import { newBot, type BotSpec, type Resident } from '../resident';
import { joinPath } from '../studio';
import type { FileEntry } from '../types';
import type { SettingsCategory, Workspace } from '../workspace';
import {
  Action,
  Field,
  Flag,
  Segments,
  StyledSlider,
  label,
  row,
  wrap,
} from '../components/kit';
import { EXPERT_TEMPLATES } from '../components/BotEditor';
import { Icon } from '../components/icons';
import { EASE_FLUID, MOTION_FAST, PRESS_SCALE, SPRING_TACTILE } from '../design/motion';

const AVATAR_COLORS = ['#2563EB', '#0D9488', '#7C3AED', '#BE466E', '#C26328', '#475569'];

function SectionCard(props: { title: string; right?: any; children?: any }) {
  return (
    <View
      style={{
        backgroundColor: colors().card,
        borderWidth: 1,
        borderColor: colors().line,
        borderRadius: 12,
        borderCurve: 'continuous',
        padding: 16,
        gap: 12,
      }}
    >
      <View style={{ ...row, gap: 8 }}>
        <Text
          style={{
            flex: 1,
            fontSize: 12.5,
            fontWeight: 600,
            color: colors().ink,
            fontSmoothing: 'antialiased',
          }}
        >
          {props.title}
        </Text>
        {props.right}
      </View>
      {props.children}
    </View>
  );
}

/**
 * Full-bleed Master-Detail Assistant management page inside Settings -> Bots.
 * Uses the exact same visual language as ProvidersMasterDetail (248px rounded left rail + spacious right stage).
 */
export function BotsSettingsTab(props: {
  w: Workspace;
  onNavigate?: (page: SettingsCategory) => void;
}) {
  const { w } = props;

  const nodes = () => w.link.nodes().filter((n) => n.online);

  const blankSpec = (): BotSpec => {
    const first = nodes()[0];
    const choice = w.choices[0];
    return {
      ...newBot('', first?.node_id ?? ''),
      workspace_dir: first?.allowed_roots[0] ?? '',
      agent: first?.agents[0] ?? '',
      model: choice?.model ?? '',
      provider_id: choice?.provider.provider_id ?? '',
    };
  };

  const initialBot = w.selected() ?? w.bots()[0] ?? null;
  const initialSpec = initialBot ? { ...initialBot.spec() } : blankSpec();

  const search = signal('');
  const selectedId = signal<string | null>(initialBot ? initialBot.spec().id : null);
  const creating = signal(!initialBot);
  const spec = signal<BotSpec>(initialSpec);
  const name = signal(initialSpec.name);
  const badge = signal(initialSpec.badge);
  const folder = signal(initialSpec.workspace_dir);
  const auto = signal(!initialBot && initialSpec.node_id === 'local');
  const dirs = signal<FileEntry[]>([]);
  const advancedOpen = signal(false);
  const confirmDelete = signal(false);
  const saving = signal(false);
  const err = signal('');

  const currentBot = (): Resident | null => {
    if (creating()) return null;
    const id = selectedId();
    return (id ? w.bots().find((b) => b.spec().id === id) : null) ?? w.bots()[0] ?? null;
  };

  const loadIntoForm = (s: BotSpec, isNew: boolean) => {
    spec.set({ ...s });
    name.set(s.name);
    badge.set(s.badge);
    folder.set(s.workspace_dir);
    auto.set(isNew && s.node_id === 'local');
    dirs.set([]);
    confirmDelete.set(false);
    err.set('');
  };

  const selectBot = (bot: Resident) => {
    creating.set(false);
    selectedId.set(bot.spec().id);
    loadIntoForm(bot.spec(), false);
  };

  const startNew = (tpl?: (typeof EXPERT_TEMPLATES)[number]) => {
    creating.set(true);
    selectedId.set(null);
    const base = blankSpec();
    if (tpl) {
      const tplName = appLocale() === 'zh-CN' ? tpl.nameZh : tpl.nameEn;
      loadIntoForm(
        {
          ...base,
          name: tplName,
          badge: tpl.badge,
          color: tpl.color,
          system_prompt: tpl.prompt,
          tools: true,
        },
        true,
      );
    } else {
      loadIntoForm(base, true);
    }
  };

  const duplicateBot = (bot: Resident) => {
    const src = bot.spec();
    const fresh = newBot(`${src.name} ${t('botsSettings.copySuffix')}`, src.node_id);
    creating.set(true);
    selectedId.set(null);
    loadIntoForm(
      {
        ...src,
        id: fresh.id,
        name: fresh.name,
        workspace_dir: src.node_id === 'local' ? '' : src.workspace_dir,
      },
      true,
    );
  };

  const patch = (p: Partial<BotSpec>) => spec.update((prev) => ({ ...prev, ...p }));
  const machine = () => nodes().find((n) => n.node_id === spec().node_id);
  const sshHosts = () => w.studio.allSshHosts(spec().node_id);

  const browse = (path: string) =>
    void w.run(async () => {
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

  const save = async () => {
    const existing = currentBot() ?? undefined;
    if (existing?.running()) {
      err.set(t('botsSettings.runningWarn'));
      return;
    }
    saving.set(true);
    err.set('');
    try {
      const next: BotSpec = {
        ...spec(),
        name: name().trim(),
        badge: badge().slice(0, 2),
        workspace_dir: folder().trim(),
      };
      await w.saveBot(next, existing, auto());
      if (!existing) {
        const created = w.selected() ?? w.bots()[0] ?? null;
        if (created) {
          creating.set(false);
          selectedId.set(created.spec().id);
          loadIntoForm(created.spec(), false);
        }
        w.pushToast({ title: t('botsSettings.createdToast'), tone: 'success' });
      } else {
        loadIntoForm(existing.spec(), false);
        w.pushToast({ title: t('botsSettings.savedToast'), tone: 'success' });
      }
    } catch (e) {
      err.set(e instanceof Error ? e.message : String(e));
    } finally {
      saving.set(false);
    }
  };

  const removeCurrent = async () => {
    const bot = currentBot();
    if (!bot) return;
    if (!confirmDelete()) {
      confirmDelete.set(true);
      return;
    }
    err.set('');
    try {
      await w.deleteBot(bot);
      w.pushToast({ title: t('botsSettings.deletedToast'), tone: 'info' });
      const nextBot = w.selected() ?? w.bots()[0] ?? null;
      if (nextBot) selectBot(nextBot);
      else startNew();
    } catch (e) {
      err.set(e instanceof Error ? e.message : String(e));
    }
  };

  const filteredBots = () => {
    const q = search().trim().toLowerCase();
    const pinned = w.pinnedBotIds();
    const list = w.bots().filter((b) => {
      if (!q) return true;
      return `${b.spec().name} ${b.spec().model} ${b.spec().agent} ${b.spec().workspace_dir}`
        .toLowerCase()
        .includes(q);
    });
    return [...list].sort((a, b) => {
      const ap = pinned.includes(a.spec().id) ? 1 : 0;
      const bp = pinned.includes(b.spec().id) ? 1 : 0;
      return bp - ap;
    });
  };

  const effortItems = ['Auto', 'Low', 'Med', 'High'];
  const effortValues = ['', 'low', 'medium', 'high'];

  const avatarBg = () => {
    const c = spec().color?.trim() || '';
    return /^#[0-9a-fA-F]{6}$/.test(c) ? c + '26' : colors().subtle;
  };
  const avatarText = () =>
    (badge().trim() || name().trim().slice(0, 1) || 'B').toUpperCase().slice(0, 2);
  const headerSubtitle = () => {
    if (spec().backend === 'acp') {
      return `${t('botsSettings.tagCli')} · ${spec().agent || 'ACP'}`;
    }
    const providerName =
      w.choices.find((c) => c.provider.provider_id === spec().provider_id)?.provider.display_name ||
      '';
    const model = spec().model || '';
    return [t('botsSettings.tagApi'), providerName, model].filter(Boolean).join(' · ');
  };

  return (
    <View
      testID="settings-page-bots"
      style={{ flex: 1, flexDirection: 'row', minHeight: 0, minWidth: 0 }}
    >
      {/* Left 248px Self-Contained Rounded Card Rail */}
      <View
        style={{
          width: 268,
          flexShrink: 0,
          paddingLeft: 20,
          paddingTop: 4,
          paddingBottom: 18,
          minHeight: 0,
        }}
      >
        <View
          style={{
            flex: 1,
            minHeight: 0,
            backgroundColor: colors().card,
            borderWidth: 1,
            borderColor: colors().line,
            borderRadius: 12,
            borderCurve: 'continuous',
            padding: 10,
            gap: 10,
          }}
        >
          {/* Search + New Bot button */}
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
                testID="bots-settings-search"
                placeholder={t('botsSettings.searchPlaceholder')}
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
            </View>
            <View
              role="button"
              testID="bots-settings-add-btn"
              accessibilityLabel={t('botsSettings.newBlank')}
              onPress={() => startNew()}
              hoverStyle={{ backgroundColor: colors().activeRow }}
              activeStyle={PRESS_SCALE}
              style={{
                width: 30,
                height: 30,
                borderRadius: 8,
                borderCurve: 'continuous',
                backgroundColor: creating() ? colors().activeRow : colors().subtle,
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <Icon name="plus" size={14} color={colors().ink} />
            </View>
          </View>

          {/* Resident Bots list */}
          <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ gap: 3 }}>
            <If
              when={filteredBots().length > 0}
              else={
                <Text
                  style={{
                    fontSize: 12,
                    color: colors().muted,
                    paddingHorizontal: 8,
                    paddingVertical: 14,
                    textAlign: 'center',
                  }}
                >
                  {t('botsSettings.emptyList')}
                </Text>
              }
            >
              <Each of={filteredBots()} key={(b) => b.spec().id}>
                {(b) => {
                  const id = () => b().spec().id;
                  const active = () => !creating() && currentBot()?.spec().id === id();
                  const isPinned = () => w.pinnedBotIds().includes(id());
                  const rawColor = () => b().spec().color?.trim() || '';
                  const tileBg = () =>
                    /^#[0-9a-fA-F]{6}$/.test(rawColor()) ? rawColor() + '24' : colors().subtle;
                  return (
                    <View
                      role="button"
                      testID={'bots-settings-row-' + id()}
                      onPress={() => selectBot(b())}
                      hoverStyle={{
                        backgroundColor: active() ? colors().activeRow : colors().hover,
                      }}
                      style={{
                        ...row,
                        paddingHorizontal: 8,
                        paddingVertical: 7,
                        gap: 9,
                        borderRadius: 8,
                        borderCurve: 'continuous',
                        backgroundColor: active() ? colors().activeRow : 'transparent',
                        cursor: 'pointer',
                        transitionProperty: 'colors',
                        transitionDuration: MOTION_FAST,
                        transitionTimingFunction: EASE_FLUID,
                      }}
                    >
                      <View
                        style={{
                          width: 28,
                          height: 28,
                          borderRadius: 8,
                          borderCurve: 'continuous',
                          backgroundColor: tileBg(),
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0,
                        }}
                      >
                        <Text
                          style={{
                            fontSize: 11.5,
                            fontWeight: 600,
                            color: colors().ink,
                          }}
                        >
                          {(b().spec().badge || b().spec().name.slice(0, 1)).toUpperCase()}
                        </Text>
                      </View>
                      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                        <View style={{ ...row, gap: 4 }}>
                          <Text
                            style={{
                              flex: 1,
                              fontSize: 12.5,
                              fontWeight: active() ? 600 : 500,
                              color: colors().ink,
                              numberOfLines: 1,
                            }}
                          >
                            {b().spec().name}
                          </Text>
                          <If when={isPinned()}>
                            <Icon name="star" size={10} color={colors().amber} />
                          </If>
                        </View>
                        <Text
                          style={{
                            fontSize: 11,
                            color: colors().muted,
                            numberOfLines: 1,
                          }}
                        >
                          {b().spec().backend === 'acp'
                            ? `${t('botsSettings.tagCli')} · ${b().spec().agent || 'ACP'}`
                            : `${t('botsSettings.tagApi')} · ${b().spec().model || 'Default'}`}
                        </Text>
                      </View>
                    </View>
                  );
                }}
              </Each>
            </If>
          </Scroll>

          {/* Bottom Expert Templates */}
          <View
            style={{
              borderTopWidth: 1,
              borderColor: colors().line,
              paddingTop: 8,
              gap: 6,
            }}
          >
            <Text
              style={{
                fontSize: 10.5,
                fontWeight: 600,
                color: colors().muted,
                paddingHorizontal: 4,
              }}
            >
              {t('botsSettings.templatesTitle')}
            </Text>
            <View style={{ ...wrap, gap: 4 }}>
              <Each of={EXPERT_TEMPLATES} key={(tpl) => tpl.id}>
                {(tpl) => (
                  <Action
                    size="xs"
                    variant="subtle"
                    id={'bots-settings-tpl-' + tpl().id}
                    text={appLocale() === 'zh-CN' ? tpl().nameZh : tpl().nameEn}
                    on={() => startNew(tpl())}
                  />
                )}
              </Each>
            </View>
          </View>
        </View>
      </View>

      {/* Right Spacious Detail Stage */}
      <Scroll
        style={{ flex: 1, minWidth: 0, minHeight: 0 }}
        contentStyle={{
          paddingHorizontal: 24,
          paddingTop: 4,
          paddingBottom: 36,
          gap: 14,
        }}
      >
        <View style={{ width: '100%', maxWidth: 740, gap: 14 }}>
          {/* Detail Header: Avatar + Name + Action Toolbar */}
          <View
            style={{
              ...row,
              gap: 12,
              paddingHorizontal: 16,
              paddingVertical: 14,
              borderRadius: 12,
              borderCurve: 'continuous',
              backgroundColor: colors().card,
              borderWidth: 1,
              borderColor: colors().line,
              flexWrap: 'wrap',
            }}
          >
            <View
              style={{
                width: 40,
                height: 40,
                borderRadius: 11,
                borderCurve: 'continuous',
                backgroundColor: avatarBg(),
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <Text style={{ fontSize: 15, fontWeight: 700, color: colors().ink }}>
                {avatarText()}
              </Text>
            </View>
            <View style={{ flex: 1, minWidth: 140, gap: 2 }}>
              <Text
                style={{
                  fontSize: 15,
                  fontWeight: 600,
                  color: colors().ink,
                  numberOfLines: 1,
                }}
              >
                {name().trim() || t('botsSettings.newBlank')}
              </Text>
              <Text style={{ fontSize: 12, color: colors().muted, numberOfLines: 1 }}>
                {headerSubtitle()}
              </Text>
            </View>
            <View style={{ ...row, gap: 6, flexWrap: 'wrap' }}>
              <If when={creating() ? null : currentBot()}>
                {(bot) => {
                  const pinned = () => w.pinnedBotIds().includes(bot().spec().id);
                  return (
                    <>
                      <Action
                        size="xs"
                        variant="subtle"
                        icon="star"
                        id="bots-settings-pin-btn"
                        active={pinned()}
                        text={pinned() ? t('botsSettings.unpin') : t('botsSettings.pin')}
                        on={() => w.togglePinBot(bot().spec().id)}
                      />
                      <Action
                        size="xs"
                        variant="subtle"
                        icon="copy"
                        id="bots-settings-duplicate-btn"
                        text={t('botsSettings.duplicate')}
                        on={() => duplicateBot(bot())}
                      />
                      <Action
                        size="xs"
                        danger
                        icon="trash"
                        id="bots-settings-delete-btn"
                        text={
                          confirmDelete()
                            ? t('botsSettings.confirmDelete')
                            : t('botsSettings.delete')
                        }
                        on={() => void removeCurrent()}
                      />
                    </>
                  );
                }}
              </If>
              <Action
                size="xs"
                primary
                id="bots-settings-save-btn"
                disabled={saving()}
                text={creating() ? t('botsSettings.create') : t('botsSettings.save')}
                on={() => void save()}
              />
            </View>
          </View>

          <If when={err()}>
            <View
              style={{
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderRadius: 9,
                backgroundColor: colors().dangerSoft,
                borderWidth: 1,
                borderColor: colors().danger,
              }}
            >
              <Text style={{ fontSize: 12, color: colors().danger }}>{err()}</Text>
            </View>
          </If>

          {/* Identity Card */}
          <SectionCard title={t('botsSettings.sectionIdentity')}>
            <View style={{ ...row, gap: 10 }}>
              <View style={{ flex: 1 }}>
                <Field
                  title={t('editor.name')}
                  id="bots-settings-name"
                  value={name}
                  submit={() => void save()}
                />
              </View>
              <View style={{ width: 96 }}>
                <Field
                  title={t('editor.badge')}
                  id="bots-settings-badge"
                  value={badge}
                  placeholder="AB"
                />
              </View>
            </View>
            <View style={{ ...row, gap: 8 }}>
              <Text style={label}>{t('editor.avatar')}</Text>
              <Each of={AVATAR_COLORS}>
                {(c) => (
                  <View
                    role="button"
                    accessibilityLabel={t('editor.colorLabel', { c: c() })}
                    onPress={() => patch({ color: c() })}
                    style={{
                      width: 24,
                      height: 24,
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
          </SectionCard>

          {/* Backend & Model / CLI Card */}
          <SectionCard title={t('botsSettings.sectionBackend')}>
            <Segments
              items={['api', 'acp']}
              labels={{
                api: t('botsSettings.backendApi'),
                acp: t('botsSettings.backendCli'),
              }}
              value={spec().backend}
              set={(v) => patch({ backend: v === 'acp' ? 'acp' : 'api' })}
            />
            <View style={{ ...wrap, gap: 6 }}>
              <If
                when={spec().backend === 'api'}
                else={
                  <Each of={machine()?.agents}>
                    {(a) => (
                      <Action
                        size="xs"
                        variant="subtle"
                        icon="terminal"
                        text={a()}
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
                      size="xs"
                      variant="subtle"
                      text={`${c().provider.display_name} · ${c().model}`}
                      active={
                        c().provider.provider_id === spec().provider_id &&
                        c().model === spec().model
                      }
                      on={() =>
                        patch({
                          provider_id: c().provider.provider_id,
                          model: c().model,
                        })
                      }
                    />
                  )}
                </Each>
                <If when={!w.choices.length && props.onNavigate}>
                  <Action
                    size="xs"
                    variant="outline"
                    id="bots-settings-open-providers"
                    text={t('bot.configureProviders')}
                    on={() => props.onNavigate?.('Providers')}
                  />
                </If>
              </If>
            </View>
          </SectionCard>

          {/* Workspace & Node Card */}
          <SectionCard title={t('botsSettings.sectionWorkspace')}>
            <View style={{ ...wrap, gap: 6 }}>
              <Each of={nodes()}>
                {(n) => (
                  <Action
                    size="xs"
                    variant="subtle"
                    icon="cpu"
                    text={n().display_name}
                    active={n().node_id === spec().node_id}
                    on={() => {
                      patch({ node_id: n().node_id, agent: n().agents[0] ?? '' });
                      folder.set(n().allowed_roots[0] ?? '');
                      auto.set(creating() && n().node_id === 'local');
                      dirs.set([]);
                    }}
                  />
                )}
              </Each>
            </View>

            <If when={sshHosts().length > 0}>
              <View style={{ gap: 6 }}>
                <Text style={label}>{t('ssh.borrowChannel')}</Text>
                <View style={{ ...wrap, gap: 6 }}>
                  <Action
                    size="xs"
                    variant="subtle"
                    icon="cpu"
                    text={t('ssh.localChannel')}
                    active={!spec().ssh_host_id}
                    on={() => {
                      patch({ ssh_host_id: null });
                      folder.set(machine()?.allowed_roots[0] ?? '');
                      auto.set(creating() && spec().node_id === 'local');
                      dirs.set([]);
                    }}
                  />
                  <Each of={sshHosts()} key={(item) => item.host.id}>
                    {(item) => (
                      <Action
                        size="xs"
                        variant="subtle"
                        icon="server"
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
              </View>
            </If>

            <If when={spec().node_id === 'local' && !spec().ssh_host_id}>
              <View style={{ ...row, gap: 10, flexWrap: 'wrap' }}>
                <Flag
                  id="bots-settings-auto-folder"
                  text={t('editor.autoFolder')}
                  checked={auto()}
                  set={(v) => auto.set(v)}
                />
                <Action
                  size="xs"
                  variant="subtle"
                  icon="folderOpen"
                  text={t('editor.browseLocal')}
                  on={() =>
                    void w.run(async () => {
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
              <Field
                title={t('editor.dedicatedWorkspace')}
                id="bots-settings-workspace"
                value={folder}
              />
              <If when={!spec().ssh_host_id && (machine()?.allowed_roots.length ?? 0) > 0}>
                <View style={{ ...wrap, gap: 5 }}>
                  <Each of={machine()?.allowed_roots}>
                    {(r) => (
                      <Action size="xs" variant="subtle" icon="folder" text={r()} on={() => browse(r())} />
                    )}
                  </Each>
                </View>
              </If>
              <If when={dirs().length > 0}>
                <View style={{ ...wrap, gap: 5 }}>
                  <Each of={dirs()}>
                    {(d) => (
                      <Action
                        size="xs"
                        variant="subtle"
                        icon="folder"
                        text={d().name}
                        on={() => browse(joinPath(folder(), d().name))}
                      />
                    )}
                  </Each>
                </View>
              </If>
            </If>
          </SectionCard>

          {/* System Prompt Card */}
          <SectionCard title={t('botsSettings.sectionPrompt')}>
            <Input
              testID="bots-settings-prompt"
              multiline
              value={spec().system_prompt}
              onChange={(e) => patch({ system_prompt: e.value })}
              placeholder={t('editor.systemPromptPlaceholder')}
              style={{
                height: 96,
                padding: 10,
                borderRadius: 8,
                borderCurve: 'continuous',
                borderWidth: 1,
                borderColor: colors().line,
                backgroundColor: colors().canvas,
                color: colors().ink,
                placeholderColor: colors().muted,
                fontSize: 12.5,
              }}
            />
          </SectionCard>

          {/* API Backend Tools & Capabilities + Collapsible Advanced */}
          <If when={spec().backend === 'api'}>
            <SectionCard title={t('botsSettings.sectionTools')}>
              <View style={{ gap: 9 }}>
                <Flag
                  id="bots-settings-tools-workspace"
                  text={t('editor.enableWorkspaceTools')}
                  checked={spec().tools}
                  set={(tools) => patch({ tools })}
                />
                <Flag
                  id="bots-settings-tools-web"
                  text={t('editor.enableWebTools')}
                  checked={!!spec().web_tools}
                  set={(web_tools) => patch({ web_tools })}
                />
                <Flag
                  id="bots-settings-tools-rules"
                  text={t('editor.autoProjectRules')}
                  checked={spec().project_rules !== false}
                  set={(project_rules) => patch({ project_rules })}
                />
                <Flag
                  id="bots-settings-tools-mcp"
                  text={t('editor.enableMcpTools')}
                  checked={!!spec().mcp_tools}
                  set={(mcp_tools) => patch({ mcp_tools })}
                />
                <Flag
                  id="bots-settings-tools-browser"
                  text={t('editor.enableBrowserTools')}
                  checked={!!spec().browser_tools}
                  set={(browser_tools) => patch({ browser_tools })}
                />
                <Flag
                  id="bots-settings-tools-computer"
                  text={t('editor.enableComputerTools')}
                  checked={!!spec().computer_tools}
                  set={(computer_tools) => patch({ computer_tools })}
                />
                <Flag
                  id="bots-settings-tools-memory"
                  text={t('editor.enableMemoryTools')}
                  checked={!!spec().memory_tools}
                  set={(memory_tools) => patch({ memory_tools })}
                />
              </View>
            </SectionCard>

            <View
              style={{
                backgroundColor: colors().card,
                borderWidth: 1,
                borderColor: colors().line,
                borderRadius: 12,
                borderCurve: 'continuous',
                padding: 14,
                gap: 12,
              }}
            >
              <View
                role="button"
                testID="bots-settings-advanced-toggle"
                onPress={() => advancedOpen.update((v) => !v)}
                style={{ ...row, gap: 8, cursor: 'pointer' }}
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
                <Text style={{ flex: 1, fontSize: 12.5, fontWeight: 600, color: colors().ink }}>
                  {t('botsSettings.sectionAdvanced')}
                </Text>
              </View>

              <If when={advancedOpen()}>
                <View style={{ gap: 12, paddingTop: 4 }}>
                  <View style={{ gap: 6 }}>
                    <Text style={label}>{t('editor.reasoningEffort')}</Text>
                    <Segments
                      items={effortItems}
                      labels={{
                        Auto: t('editor.effort.auto'),
                        Low: t('editor.effort.low'),
                        Med: t('editor.effort.med'),
                        High: t('editor.effort.high'),
                      }}
                      value={effortItems[Math.max(0, effortValues.indexOf(spec().effort))]}
                      set={(v) => patch({ effort: effortValues[effortItems.indexOf(v)] })}
                    />
                  </View>

                  <View style={{ gap: 6 }}>
                    <Text style={label}>
                      {t('editor.temperature', { v: spec().temperature.toFixed(2) })}
                    </Text>
                    <StyledSlider
                      testID="bots-settings-temp-slider"
                      accessibilityLabel={t('editor.temperatureLabel')}
                      min={0}
                      max={2}
                      step={0.05}
                      value={spec().temperature}
                      onChange={(e) => patch({ temperature: Number(e.value) })}
                    />
                  </View>

                  <If when={w.choices.length > 1}>
                    <View style={{ gap: 6 }}>
                      <Text style={label}>{t('editor.fallbackTargets')}</Text>
                      <View style={{ ...wrap, gap: 5 }}>
                        <Each of={w.choices}>
                          {(c) => {
                            const active = () =>
                              (spec().fallback_targets ?? []).some(
                                (ft) =>
                                  ft.provider_id === c().provider.provider_id &&
                                  ft.model === c().model,
                              );
                            return (
                              <Action
                                size="xs"
                                variant="subtle"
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
                                    : [
                                        ...cur,
                                        {
                                          provider_id: c().provider.provider_id,
                                          model: c().model,
                                        },
                                      ];
                                  patch({ fallback_targets: next });
                                }}
                              />
                            );
                          }}
                        </Each>
                      </View>
                    </View>
                  </If>

                  <View style={{ ...row, gap: 10 }}>
                    <Each of={['budget', 'max'] as const}>
                      {(key) => (
                        <View style={{ gap: 5, flex: 1 }}>
                          <Text style={label}>
                            {key() === 'budget'
                              ? t('editor.thinkingBudget')
                              : t('editor.maxTokens')}
                          </Text>
                          <Input
                            testID={'bots-settings-' + key()}
                            placeholder={t('common.auto')}
                            value={spec()[key()]}
                            onChange={(e) =>
                              patch({ [key()]: e.value.replace(/[^0-9]/g, '') })
                            }
                            style={{
                              padding: 8,
                              backgroundColor: colors().canvas,
                              color: colors().ink,
                              borderWidth: 1,
                              borderColor: colors().line,
                              borderRadius: 7,
                            }}
                          />
                        </View>
                      )}
                    </Each>
                  </View>

                  <Flag
                    id="bots-settings-parse-think"
                    text={t('editor.parseThink')}
                    checked={spec().parse}
                    set={(parse) => patch({ parse })}
                  />
                </View>
              </If>
            </View>
          </If>
        </View>
      </Scroll>
    </View>
  );
}
