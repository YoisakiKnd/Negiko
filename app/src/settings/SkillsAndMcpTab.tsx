import { Clipboard, signal, Text, View } from 'nsh';
import { Input } from 'nsh/base';
import { colors } from '../theme';
import { monoFont } from '../design/tokens';
import { t } from '../i18n';
import {
  uuid,
  type McpServerDefinition,
  type McpToolSpec,
  type NodeConfig,
  type PromptTemplate,
  type SkillSource,
  type SkillSummary,
} from '../types';
import type { Workspace } from '../workspace';
import { Action, Field, PillSwitch, SearchField, Segments, row, wrap } from '../components/kit';
import { Icon } from '../components/icons';
import { FluidReveal } from '../design/Primitives';
import { SPRING_TACTILE } from '../design/motion';
import { FilledField } from './MasterDetailKit';
import { CURATED_MCP_PRESETS, type McpPreset } from './NodesAndCliMasterDetail';

export function SkillsAndMcpTab(props: { w: Workspace }) {
  const { w } = props;
  const view = signal<'skills' | 'mcp' | 'prompts'>('skills');
  const query = signal('');

  // Skills state
  const skills = signal<SkillSummary[]>([]);
  const sourceFilter = signal<'all' | SkillSource>('all');
  const expandedSkillId = signal<string | null>(null);
  const skillContentMap = signal<Record<string, string>>({});
  const addingSkill = signal(false);
  const newSkillName = signal('');
  const newSkillDesc = signal('');
  const newSkillContent = signal('');

  // MCP state
  const targetNodeId = () => w.nodes[0]?.node_id ?? w.info()?.node.node_id ?? 'local';
  const configState = signal<NodeConfig | null>(null);
  const expandedMcpId = signal<string | null>(null);
  const mcpProbeBusy = signal<string | null>(null);
  const mcpToolsByServer = signal<Record<string, { ok: boolean; tools: McpToolSpec[]; error?: string }>>({});
  const addingMcp = signal(false);
  const mcpEditId = signal('');
  const mcpLabel = signal('');
  const mcpEnabled = signal(true);
  const mcpTransport = signal<'stdio' | 'http'>('stdio');
  const mcpCmd = signal('');
  const mcpArgs = signal('[]');
  const mcpEnv = signal('{}');
  const mcpUrl = signal('');
  const mcpHeaders = signal('{}');

  // Prompt templates state
  const prompts = signal<PromptTemplate[]>([]);
  const expandedPromptId = signal<string | null>(null);
  const addingPrompt = signal(false);
  const newPromptName = signal('');
  const newPromptCat = signal('General');
  const newPromptContent = signal('');

  const loadSkills = () => {
    void w
      .requestLocal({
        op: 'skills.list',
        workspace: w.mode() === 'Local' ? w.selected()?.spec().workspace_dir || undefined : undefined,
      })
      .then((r) => {
        if (r.op === 'skills.entries') skills.set(r.skills);
      })
      .catch(() => {});
  };

  const loadPrompts = () => {
    void w
      .requestLocal({ op: 'prompts.list' })
      .then((r) => {
        if (r.op === 'prompts.entries') prompts.set(r.templates);
      })
      .catch(() => {});
  };

  const loadMcp = () => {
    const nid = targetNodeId();
    if (!nid) return;
    void w.studio
      .request(nid, { op: 'local.config_get' })
      .then((r) => {
        if (r.op === 'local.config_state') configState.set(r);
      })
      .catch(() => {});
  };

  queueMicrotask(() => {
    loadSkills();
    loadMcp();
    loadPrompts();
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

  const toggleExpandSkill = (s: SkillSummary) => {
    if (expandedSkillId() === s.id) {
      expandedSkillId.set(null);
      return;
    }
    expandedSkillId.set(s.id);
    if (skillContentMap()[s.id] !== undefined) return;
    void w
      .requestLocal({
        op: 'skills.read',
        id: s.id,
        workspace: s.source === 'project' ? w.selected()?.spec().workspace_dir : undefined,
      })
      .then((r) => {
        if (r.op === 'skills.content') {
          skillContentMap.update((m) => ({ ...m, [s.id]: r.content }));
        }
      })
      .catch(() => {
        skillContentMap.update((m) => ({ ...m, [s.id]: s.content || s.description }));
      });
  };

  const editSkill = (s: SkillSummary) => {
    addingSkill.set(true);
    newSkillName.set(s.name);
    newSkillDesc.set(s.description);
    newSkillContent.set(skillContentMap()[s.id] ?? s.content ?? '');
  };

  const resetMcpForm = () => {
    mcpEditId.set('');
    mcpLabel.set('');
    mcpEnabled.set(true);
    mcpTransport.set('stdio');
    mcpCmd.set('');
    mcpArgs.set('[]');
    mcpEnv.set('{}');
    mcpUrl.set('');
    mcpHeaders.set('{}');
  };

  const editMcpServer = (m: McpServerDefinition) => {
    addingMcp.set(true);
    mcpEditId.set(m.id);
    mcpLabel.set(m.label);
    mcpEnabled.set(m.enabled);
    if (m.transport.type === 'stdio') {
      mcpTransport.set('stdio');
      mcpCmd.set(m.transport.command);
      mcpArgs.set(JSON.stringify(m.transport.args ?? []));
      mcpEnv.set(JSON.stringify(m.transport.env ?? {}));
    } else {
      mcpTransport.set('http');
      mcpUrl.set(m.transport.url);
      mcpHeaders.set(JSON.stringify(m.transport.headers ?? {}));
    }
  };

  const saveMcpServer = () =>
    w.run(async () => {
      const nid = targetNodeId();
      const sid = mcpEditId().trim();
      const labelText = mcpLabel().trim();
      if (!sid || !labelText) throw Error('Enter ID and label');
      const transport: McpServerDefinition['transport'] =
        mcpTransport() === 'stdio'
          ? {
              type: 'stdio',
              command: mcpCmd().trim(),
              args: parseJsonArray(mcpArgs()),
              env: parseJsonObj(mcpEnv(), 'Environment'),
            }
          : {
              type: 'http',
              url: mcpUrl().trim(),
              headers: parseJsonObj(mcpHeaders(), 'Headers'),
            };
      if (transport.type === 'stdio' && !transport.command) throw Error('Enter MCP command');
      if (transport.type === 'http' && !transport.url) throw Error('Enter MCP URL');
      const r = await w.studio.request(nid, {
        op: 'local.mcp_upsert',
        server: { id: sid, label: labelText, enabled: mcpEnabled(), transport },
      });
      if (r.op === 'local.config_state') configState.set(r);
      addingMcp.set(false);
      resetMcpForm();
    });

  const toggleMcpEnabled = (m: McpServerDefinition, enabled: boolean) =>
    w.run(async () => {
      const nid = targetNodeId();
      const r = await w.studio.request(nid, {
        op: 'local.mcp_upsert',
        server: { ...m, enabled },
      });
      if (r.op === 'local.config_state') configState.set(r);
    });

  const removeMcpServer = (serverId: string) =>
    w.run(async () => {
      const nid = targetNodeId();
      const r = await w.studio.request(nid, { op: 'local.mcp_remove', server_id: serverId });
      if (r.op === 'local.config_state') configState.set(r);
      if (expandedMcpId() === serverId) expandedMcpId.set(null);
    });

  const enableCuratedMcp = (preset: McpPreset) =>
    w.run(async () => {
      const nid = targetNodeId();
      const r = await w.studio.request(nid, {
        op: 'local.mcp_upsert',
        server: {
          id: preset.id,
          label: preset.label,
          enabled: true,
          transport: preset.transport,
        },
      });
      if (r.op === 'local.config_state') configState.set(r);
    });

  const probeMcpServer = (serverId: string) => {
    const nid = targetNodeId();
    mcpProbeBusy.set(serverId);
    void w.studio
      .request(nid, { op: 'local.mcp_tools_list', server_id: serverId })
      .then((r) => {
        if (r.op === 'local.mcp_tools') {
          mcpToolsByServer.update((cur) => ({
            ...cur,
            [serverId]: { ok: true, tools: r.tools },
          }));
        }
      })
      .catch((e) => {
        mcpToolsByServer.update((cur) => ({
          ...cur,
          [serverId]: { ok: false, tools: [], error: e instanceof Error ? e.message : String(e) },
        }));
      })
      .finally(() => mcpProbeBusy.set(null));
  };

  const filteredSkills = () => {
    const q = query().trim().toLowerCase();
    return skills().filter(
      (s) =>
        (sourceFilter() === 'all' || s.source === sourceFilter()) &&
        (!q || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q)),
    );
  };

  const configuredMcps = () => {
    const q = query().trim().toLowerCase();
    return (configState()?.mcp_servers ?? []).filter(
      (m) =>
        !q ||
        m.label.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        (m.transport.type === 'stdio' ? m.transport.command : m.transport.url)
          .toLowerCase()
          .includes(q),
    );
  };

  const curatedMcps = () => {
    const q = query().trim().toLowerCase();
    return CURATED_MCP_PRESETS.filter(
      (p) =>
        !q ||
        p.label.toLowerCase().includes(q) ||
        p.subtitle.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q),
    );
  };

  const filteredPrompts = () => {
    const q = query().trim().toLowerCase();
    return prompts().filter((p) =>
      [p.title, p.name, p.category, p.content].join(' ').toLowerCase().includes(q),
    );
  };

  const mcpSummaryLine = (m: McpServerDefinition) =>
    m.transport.type === 'stdio'
      ? [m.transport.command, ...(m.transport.args ?? [])].join(' ')
      : m.transport.url;

  return (
    <View testID="settings-page-skills" style={{ gap: 16 }}>
      {/* Top Toolbar */}
      <View style={{ ...wrap, justifyContent: 'space-between', gap: 10 }}>
        <Segments
          items={['skills', 'mcp', 'prompts']}
          labels={{
            skills: t('skillsMcp.tabSkills'),
            mcp: t('skillsMcp.tabMcp'),
            prompts: t('skillsMcp.tabPrompts'),
          }}
          testIDs={{
            skills: 'skills-tab-skills',
            mcp: 'skills-tab-mcp',
            prompts: 'prompts',
          }}
          value={view()}
          set={(v) => {
            view.set(v as 'skills' | 'mcp' | 'prompts');
            query.set('');
          }}
        />
        <View style={{ ...row, gap: 8 }}>
          <If when={view() === 'skills'}>
            <Action
              size="xs"
              primary
              icon="plus"
              id="new-personal-skill"
              text={t('skills.newSkill')}
              on={() => {
                newSkillName.set('');
                newSkillDesc.set('');
                newSkillContent.set('');
                addingSkill.set(!addingSkill());
              }}
            />
          </If>
          <If when={view() === 'mcp'}>
            <Action
              size="xs"
              primary
              icon="plus"
              id="new-mcp-server-btn"
              text={t('skillsMcp.addMcp')}
              on={() => {
                resetMcpForm();
                addingMcp.set(!addingMcp());
              }}
            />
          </If>
          <If when={view() === 'prompts'}>
            <Action
              size="xs"
              primary
              icon="plus"
              id="new-prompt-template"
              text={t('skills.newPrompt')}
              on={() => addingPrompt.set(!addingPrompt())}
            />
          </If>
        </View>
      </View>

      {/* Search + Source Filter Bar */}
      <View style={{ ...wrap, gap: 10 }}>
        <SearchField id="skills-search" placeholder={t('skills.search')} value={query} />
        <If when={view() === 'skills'}>
          <Segments
            size="xs"
            items={['all', 'personal', 'claude', 'codex', 'project']}
            labels={{
              all: t('skills.filterAll'),
              personal: t('skills.filterPersonal'),
              claude: t('skills.filterClaude'),
              codex: t('skills.filterCodex'),
              project: t('skills.filterProject'),
            }}
            value={sourceFilter()}
            set={(v) => sourceFilter.set(v as 'all' | SkillSource)}
          />
        </If>
      </View>

      {/* ═══════════════ VIEW 1: SKILLS LARGE CARDS ═══════════════ */}
      <If when={view() === 'skills'}>
        <If when={addingSkill()}>
          <View
            style={{
              padding: 16,
              borderRadius: 14,
              borderCurve: 'continuous',
              borderWidth: 1,
              borderColor: colors().lineStrong,
              backgroundColor: colors().card,
              gap: 10,
            }}
          >
            <View style={{ ...row, gap: 10 }}>
              <View style={{ flex: 1 }}>
                <Field
                  id="skill-name-input"
                  title={t('skills.name')}
                  value={newSkillName}
                  placeholder="rust-reviewer"
                />
              </View>
              <View style={{ flex: 1.5 }}>
                <Field
                  id="skill-desc-input"
                  title={t('skills.description')}
                  value={newSkillDesc}
                  placeholder="Review Rust PRs & invariants"
                />
              </View>
            </View>
            <Input
              testID="skill-content-input"
              multiline
              placeholder="# SKILL.md instructions..."
              value={newSkillContent()}
              onChange={(e) => newSkillContent.set(e.value)}
              style={{
                height: 88,
                padding: 10,
                borderRadius: 9,
                borderWidth: 1,
                borderColor: colors().line,
                backgroundColor: colors().subtle,
                color: colors().ink,
                fontFamily: monoFont(),
                fontSize: 12,
              }}
            />
            <View style={{ ...row, justifyContent: 'flex-end', gap: 8 }}>
              <Action
                size="xs"
                variant="ghost"
                text={t('common.cancel')}
                on={() => addingSkill.set(false)}
              />
              <Action
                size="xs"
                primary
                id="save-personal-skill"
                text={t('common.save')}
                on={() =>
                  void w.run(async () => {
                    const r = await w.requestLocal({
                      op: 'skills.upsert',
                      name: newSkillName().trim(),
                      description: newSkillDesc().trim(),
                      body: newSkillContent(),
                    });
                    if (r.op === 'skills.entries') skills.set(r.skills);
                    addingSkill.set(false);
                    newSkillName.set('');
                    newSkillDesc.set('');
                    newSkillContent.set('');
                  })
                }
              />
            </View>
          </View>
        </If>

        <If
          when={filteredSkills().length > 0}
          else={
            <View
              style={{
                paddingVertical: 36,
                borderRadius: 14,
                borderWidth: 1,
                borderColor: colors().line,
                backgroundColor: colors().card,
                alignItems: 'center',
              }}
            >
              <Text style={{ fontSize: 13, color: colors().muted }}>{t('skillsMcp.emptySkills')}</Text>
            </View>
          }
        >
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
            <Each of={filteredSkills()} key={(s) => s.id}>
              {(s) => {
                const expanded = () => expandedSkillId() === s().id;
                return (
                  <View
                    testID={'skill-card-' + s().id}
                    style={{
                      flexGrow: 1,
                      flexBasis: expanded() ? '100%' : 320,
                      minWidth: 280,
                      padding: 16,
                      borderRadius: 14,
                      borderCurve: 'continuous',
                      backgroundColor: colors().card,
                      borderWidth: 1,
                      borderColor: expanded() ? colors().lineStrong : colors().line,
                      gap: 10,
                    }}
                  >
                    {/* Card Row 1: Title + expand arrow + subtle tag + large PillSwitch */}
                    <View style={{ ...row, gap: 10 }}>
                      <View
                        role="button"
                        testID={'skill-expand-' + s().id}
                        onPress={() => toggleExpandSkill(s())}
                        style={{ ...row, flex: 1, minWidth: 0, gap: 7, cursor: 'pointer' }}
                      >
                        <Text
                          style={{
                            fontSize: 14.5,
                            fontWeight: 650,
                            color: colors().ink,
                            numberOfLines: 1,
                            fontSmoothing: 'antialiased',
                          }}
                        >
                          {s().name}
                        </Text>
                        <View
                          style={{
                            transform: [{ rotate: expanded() ? '90deg' : '0deg' }],
                            transitionProperty: 'transform',
                            transitionTimingFunction: SPRING_TACTILE,
                          }}
                        >
                          <Icon name="chevronRight" size={12.5} color={colors().muted} />
                        </View>
                        <View
                          style={{
                            paddingHorizontal: 6,
                            paddingVertical: 1.5,
                            borderRadius: 5,
                            backgroundColor: colors().subtle,
                          }}
                        >
                          <Text style={{ fontSize: 10.5, color: colors().muted }}>{s().source}</Text>
                        </View>
                      </View>
                      <PillSwitch
                        id={'skill-toggle-' + s().id}
                        label={s().name}
                        checked={s().enabled}
                        set={(enabled) =>
                          void w
                            .requestLocal({ op: 'skills.toggle', id: s().id, enabled })
                            .then((r) => {
                              if (r.op === 'skills.entries') skills.set(r.skills);
                              else loadSkills();
                            })
                            .catch(() => {})
                        }
                      />
                    </View>

                    {/* Card Row 2: Comfortable 2-line description */}
                    <Text
                      style={{
                        fontSize: 12.5,
                        lineHeight: 19,
                        color: colors().secondary,
                        numberOfLines: expanded() ? undefined : 2,
                      }}
                    >
                      {s().description || s().path}
                    </Text>

                    {/* Inline Expandable Drawer */}
                    <If when={expanded()}>
                      <FluidReveal
                        testID={'skill-detail-' + s().id}
                        offsetY={-5}
                        style={{
                          padding: 12,
                          borderRadius: 10,
                          borderCurve: 'continuous',
                          backgroundColor: colors().codeBg,
                          borderWidth: 1,
                          borderColor: colors().line,
                          gap: 10,
                        }}
                      >
                        <View style={{ ...row, gap: 8 }}>
                          <Text
                            style={{
                              flex: 1,
                              fontFamily: monoFont(),
                              fontSize: 11,
                              color: colors().muted,
                              numberOfLines: 1,
                            }}
                          >
                            {s().path || `${s().name}/SKILL.md`}
                          </Text>
                          <Action
                            size="xs"
                            variant="ghost"
                            icon="copy"
                            text={t('common.copy')}
                            on={() =>
                              void Clipboard.writeText(
                                skillContentMap()[s().id] ?? s().content ?? s().description,
                              )
                            }
                          />
                          <If when={s().source === 'personal'}>
                            <Action
                              size="xs"
                              variant="subtle"
                              icon="edit"
                              text={t('skillsMcp.editSkill')}
                              on={() => editSkill(s())}
                            />
                          </If>
                        </View>
                        <Text
                          style={{
                            fontFamily: monoFont(),
                            fontSize: 12,
                            lineHeight: 18,
                            color: colors().ink,
                          }}
                        >
                          {skillContentMap()[s().id] ?? s().content ?? s().description}
                        </Text>
                      </FluidReveal>
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
      </If>

      {/* ═══════════════ VIEW 2: MCP SERVERS LARGE CARDS ═══════════════ */}
      <If when={view() === 'mcp'}>
        {/* Inline Add/Edit MCP Form */}
        <If when={addingMcp()}>
          <View
            testID="mcp-editor-card"
            style={{
              padding: 16,
              borderRadius: 14,
              borderCurve: 'continuous',
              borderWidth: 1,
              borderColor: colors().lineStrong,
              backgroundColor: colors().card,
              gap: 12,
            }}
          >
            <View style={{ ...row, justifyContent: 'space-between' }}>
              <Text style={{ fontSize: 14, fontWeight: 700, color: colors().ink }}>
                {mcpEditId() ? t('skillsMcp.editMcp') : t('skillsMcp.newMcp')}
              </Text>
              <Segments
                size="xs"
                items={['Stdio', 'HTTP']}
                labels={{ Stdio: t('defs.transport.stdio'), HTTP: t('defs.transport.http') }}
                value={mcpTransport() === 'http' ? 'HTTP' : 'Stdio'}
                set={(v) => mcpTransport.set(v === 'HTTP' ? 'http' : 'stdio')}
              />
            </View>
            <View style={{ ...row, gap: 10 }}>
              <View style={{ flex: 1 }}>
                <FilledField
                  id="config-id"
                  label={t('defs.id')}
                  value={mcpEditId()}
                  placeholder="context7"
                  onChange={(v) => mcpEditId.set(v)}
                />
              </View>
              <View style={{ flex: 1.4 }}>
                <FilledField
                  id="config-label"
                  label={t('defs.label')}
                  value={mcpLabel()}
                  placeholder="Context7"
                  onChange={(v) => mcpLabel.set(v)}
                />
              </View>
            </View>
            <If when={mcpTransport() === 'stdio'}>
              <FilledField
                id="config-command"
                label={t('defs.command')}
                value={mcpCmd()}
                placeholder="npx"
                onChange={(v) => mcpCmd.set(v)}
              />
              <FilledField
                id="config-args"
                label={t('defs.args')}
                value={mcpArgs()}
                placeholder='["-y","@upstash/context7-mcp"]'
                onChange={(v) => mcpArgs.set(v)}
              />
              <FilledField
                id="config-env"
                label={t('defs.env') + ' (${SECRET:NAME})'}
                value={mcpEnv()}
                placeholder='{"TOKEN":"${SECRET:MY_KEY}"}'
                onChange={(v) => mcpEnv.set(v)}
              />
            </If>
            <If when={mcpTransport() === 'http'}>
              <FilledField
                id="mcp-url"
                label={t('defs.mcpUrl')}
                value={mcpUrl()}
                placeholder="https://mcp.example.org/mcp"
                onChange={(v) => mcpUrl.set(v)}
              />
              <FilledField
                id="mcp-headers"
                label={t('defs.mcpHeaders') + ' (${SECRET:NAME})'}
                value={mcpHeaders()}
                placeholder='{"Authorization":"Bearer ${SECRET:API_KEY}"}'
                onChange={(v) => mcpHeaders.set(v)}
              />
            </If>
            <View style={{ ...row, justifyContent: 'flex-end', gap: 8 }}>
              <Action
                size="xs"
                variant="ghost"
                text={t('common.cancel')}
                on={() => {
                  addingMcp.set(false);
                  resetMcpForm();
                }}
              />
              <Action
                size="sm"
                primary
                id="Save MCP server"
                text={t('defs.saveMcp')}
                on={saveMcpServer}
              />
            </View>
          </View>
        </If>

        {/* Configured MCP Server Cards */}
        <If
          when={configuredMcps().length > 0}
          else={
            <View
              style={{
                paddingVertical: 24,
                paddingHorizontal: 16,
                borderRadius: 14,
                borderWidth: 1,
                borderColor: colors().line,
                backgroundColor: colors().card,
                alignItems: 'center',
              }}
            >
              <Text style={{ fontSize: 12.5, color: colors().muted }}>{t('skillsMcp.emptyMcp')}</Text>
            </View>
          }
        >
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
            <Each of={configuredMcps()} key={(m) => m.id}>
              {(m) => {
                const expanded = () => expandedMcpId() === m().id;
                const probeRes = () => mcpToolsByServer()[m().id] ?? null;
                return (
                  <View
                    testID={'mcp-card-' + m().id}
                    style={{
                      flexGrow: 1,
                      flexBasis: expanded() ? '100%' : 320,
                      minWidth: 280,
                      padding: 16,
                      borderRadius: 14,
                      borderCurve: 'continuous',
                      backgroundColor: colors().card,
                      borderWidth: 1,
                      borderColor: expanded() ? colors().lineStrong : colors().line,
                      gap: 10,
                    }}
                  >
                    {/* Card Row 1 */}
                    <View style={{ ...row, gap: 10 }}>
                      <View
                        role="button"
                        testID={'mcp-expand-' + m().id}
                        onPress={() => expandedMcpId.set(expanded() ? null : m().id)}
                        style={{ ...row, flex: 1, minWidth: 0, gap: 7, cursor: 'pointer' }}
                      >
                        <Text
                          style={{
                            fontSize: 14.5,
                            fontWeight: 650,
                            color: colors().ink,
                            numberOfLines: 1,
                          }}
                        >
                          {m().label}
                        </Text>
                        <View
                          style={{
                            transform: [{ rotate: expanded() ? '90deg' : '0deg' }],
                            transitionProperty: 'transform',
                            transitionTimingFunction: SPRING_TACTILE,
                          }}
                        >
                          <Icon name="chevronRight" size={12.5} color={colors().muted} />
                        </View>
                        <View
                          style={{
                            paddingHorizontal: 6,
                            paddingVertical: 1.5,
                            borderRadius: 5,
                            backgroundColor: colors().subtle,
                          }}
                        >
                          <Text style={{ fontSize: 10.5, color: colors().muted }}>
                            {m().transport.type === 'http' ? 'HTTP' : 'stdio'}
                          </Text>
                        </View>
                      </View>
                      <PillSwitch
                        id={'mcp-toggle-' + m().id}
                        label={m().label}
                        checked={m().enabled}
                        set={(next) => void toggleMcpEnabled(m(), next)}
                      />
                    </View>

                    {/* Card Row 2 */}
                    <Text
                      style={{
                        fontFamily: monoFont(),
                        fontSize: 12,
                        lineHeight: 18,
                        color: colors().secondary,
                        numberOfLines: expanded() ? undefined : 2,
                      }}
                    >
                      {mcpSummaryLine(m())}
                    </Text>

                    {/* Expanded MCP Drawer */}
                    <If when={expanded()}>
                      <FluidReveal
                        testID={'mcp-detail-' + m().id}
                        offsetY={-5}
                        style={{
                          padding: 12,
                          borderRadius: 10,
                          borderCurve: 'continuous',
                          backgroundColor: colors().subtle,
                          borderWidth: 1,
                          borderColor: colors().line,
                          gap: 10,
                        }}
                      >
                        <View style={{ ...wrap, gap: 8 }}>
                          <Action
                            size="xs"
                            primary
                            icon="zap"
                            id="ProbeMcpServer"
                            disabled={mcpProbeBusy() === m().id}
                            text={t('skillsMcp.probeTools')}
                            on={() => probeMcpServer(m().id)}
                          />
                          <Action
                            size="xs"
                            variant="subtle"
                            icon="edit"
                            id={'mcp-edit-' + m().id}
                            text={t('common.edit')}
                            on={() => editMcpServer(m())}
                          />
                          <Action
                            size="xs"
                            danger
                            icon="trash"
                            id={'mcp-delete-' + m().id}
                            text={t('common.delete')}
                            on={() => void removeMcpServer(m().id)}
                          />
                        </View>

                        <If when={probeRes()}>
                          {(res) => (
                            <View
                              testID={'mcp-probe-result-' + m().id}
                              style={{
                                padding: 10,
                                borderRadius: 8,
                                backgroundColor: colors().codeBg,
                                borderWidth: 1,
                                borderColor: res().ok ? colors().line : colors().danger,
                                gap: 5,
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: 12,
                                  fontWeight: 600,
                                  color: res().ok ? colors().jade : colors().danger,
                                }}
                              >
                                {res().ok
                                  ? res().tools.length > 0
                                    ? t('defs.toolsList', {
                                        tools: res().tools.map((x) => x.name).join(', '),
                                      })
                                    : t('skillsMcp.noTools')
                                  : res().error || 'Probe failed'}
                              </Text>
                              <Each of={res().tools} key={(tl) => tl.name}>
                                {(tl) => (
                                  <Text
                                    style={{
                                      fontFamily: monoFont(),
                                      fontSize: 11.5,
                                      color: colors().ink,
                                    }}
                                  >
                                    {`• ${tl().name}: ${tl().description || ''}`}
                                  </Text>
                                )}
                              </Each>
                            </View>
                          )}
                        </If>
                      </FluidReveal>
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>

        {/* Curated MCP Presets Large Card Grid */}
        <View testID="curated-mcp-section" style={{ gap: 10, paddingTop: 6 }}>
          <Text style={{ fontSize: 13.5, fontWeight: 700, color: colors().ink }}>
            {t('skillsMcp.curatedMcp')}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
            <Each of={curatedMcps()} key={(p) => p.id}>
              {(preset) => {
                const installed = () =>
                  (configState()?.mcp_servers ?? []).some((m) => m.id === preset().id);
                return (
                  <View
                    testID={'curated-mcp-card-' + preset().id}
                    style={{
                      flexGrow: 1,
                      flexBasis: 310,
                      minWidth: 260,
                      padding: 15,
                      borderRadius: 14,
                      borderCurve: 'continuous',
                      backgroundColor: colors().card,
                      borderWidth: 1,
                      borderColor: colors().line,
                      gap: 8,
                    }}
                  >
                    <View style={{ ...row, gap: 8 }}>
                      <Text
                        style={{
                          flex: 1,
                          fontSize: 14,
                          fontWeight: 650,
                          color: colors().ink,
                          numberOfLines: 1,
                        }}
                      >
                        {preset().label}
                      </Text>
                      <If
                        when={installed()}
                        else={
                          <Action
                            size="xs"
                            variant="subtle"
                            icon="plus"
                            id={'mcp-preset-enable-' + preset().id}
                            text={t('skillsMcp.enableNow')}
                            on={() => void enableCuratedMcp(preset())}
                          />
                        }
                      >
                        <View
                          style={{
                            ...row,
                            gap: 4,
                            paddingHorizontal: 7,
                            paddingVertical: 2.5,
                            borderRadius: 999,
                            backgroundColor: colors().soft,
                          }}
                        >
                          <Icon name="check" size={11} color={colors().jade} />
                          <Text style={{ fontSize: 11, fontWeight: 600, color: colors().jade }}>
                            {t('skillsMcp.installed')}
                          </Text>
                        </View>
                      </If>
                    </View>
                    <Text
                      style={{
                        fontSize: 12.5,
                        lineHeight: 18.5,
                        color: colors().secondary,
                        numberOfLines: 2,
                      }}
                    >
                      {preset().subtitle}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
        </View>
      </If>

      {/* ═══════════════ VIEW 3: PROMPT TEMPLATES LARGE CARDS ═══════════════ */}
      <If when={view() === 'prompts'}>
        <If when={addingPrompt()}>
          <View
            style={{
              padding: 16,
              borderRadius: 14,
              borderCurve: 'continuous',
              borderWidth: 1,
              borderColor: colors().lineStrong,
              backgroundColor: colors().card,
              gap: 10,
            }}
          >
            <View style={{ ...row, gap: 10 }}>
              <View style={{ flex: 1 }}>
                <Field id="prompt-tpl-name" title={t('skills.promptName')} value={newPromptName} />
              </View>
              <View style={{ flex: 1 }}>
                <Field id="prompt-tpl-cat" title={t('skills.promptCategory')} value={newPromptCat} />
              </View>
            </View>
            <Input
              testID="prompt-tpl-content"
              multiline
              placeholder={t('skills.promptContent')}
              value={newPromptContent()}
              onChange={(e) => newPromptContent.set(e.value)}
              style={{
                height: 76,
                padding: 10,
                borderRadius: 9,
                borderWidth: 1,
                borderColor: colors().line,
                backgroundColor: colors().subtle,
                color: colors().ink,
                fontSize: 12.5,
              }}
            />
            <View style={{ ...row, justifyContent: 'flex-end', gap: 8 }}>
              <Action
                size="xs"
                variant="ghost"
                text={t('common.cancel')}
                on={() => addingPrompt.set(false)}
              />
              <Action
                size="xs"
                primary
                id="save-prompt-template"
                text={t('common.save')}
                on={() =>
                  void w.run(async () => {
                    const r = await w.requestLocal({
                      op: 'prompts.upsert',
                      template: {
                        id: uuid(),
                        title: newPromptName().trim(),
                        category: newPromptCat().trim() || 'General',
                        content: newPromptContent().trim(),
                      },
                    });
                    if (r.op === 'prompts.entries') prompts.set(r.templates);
                    addingPrompt.set(false);
                    newPromptName.set('');
                    newPromptContent.set('');
                  })
                }
              />
            </View>
          </View>
        </If>

        <If
          when={filteredPrompts().length > 0}
          else={
            <View
              style={{
                paddingVertical: 32,
                borderRadius: 14,
                borderWidth: 1,
                borderColor: colors().line,
                backgroundColor: colors().card,
                alignItems: 'center',
              }}
            >
              <Text style={{ fontSize: 13, color: colors().muted }}>{t('skillsMcp.emptyPrompts')}</Text>
            </View>
          }
        >
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
            <Each of={filteredPrompts()} key={(pt) => pt.id}>
              {(pt) => {
                const expanded = () => expandedPromptId() === pt().id;
                return (
                  <View
                    style={{
                      flexGrow: 1,
                      flexBasis: expanded() ? '100%' : 320,
                      minWidth: 280,
                      padding: 16,
                      borderRadius: 14,
                      borderCurve: 'continuous',
                      backgroundColor: colors().card,
                      borderWidth: 1,
                      borderColor: colors().line,
                      gap: 8,
                    }}
                  >
                    <View style={{ ...row, gap: 8 }}>
                      <View
                        role="button"
                        onPress={() => expandedPromptId.set(expanded() ? null : pt().id)}
                        style={{ ...row, flex: 1, minWidth: 0, gap: 6, cursor: 'pointer' }}
                      >
                        <Text
                          style={{
                            fontSize: 14,
                            fontWeight: 650,
                            color: colors().ink,
                            numberOfLines: 1,
                          }}
                        >
                          {pt().title ?? pt().name ?? 'Template'}
                        </Text>
                        <View
                          style={{
                            paddingHorizontal: 6,
                            paddingVertical: 1.5,
                            borderRadius: 5,
                            backgroundColor: colors().subtle,
                          }}
                        >
                          <Text style={{ fontSize: 10.5, color: colors().muted }}>{pt().category}</Text>
                        </View>
                      </View>
                      <Action
                        size="xs"
                        danger
                        icon="trash"
                        compact
                        text={t('common.delete')}
                        on={() =>
                          void w
                            .requestLocal({ op: 'prompts.delete', id: pt().id })
                            .then((r) => {
                              if (r.op === 'prompts.entries') prompts.set(r.templates);
                            })
                            .catch(() => {})
                        }
                      />
                    </View>
                    <Text
                      style={{
                        fontSize: 12.5,
                        lineHeight: 19,
                        color: colors().secondary,
                        numberOfLines: expanded() ? undefined : 2,
                      }}
                    >
                      {pt().content}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
      </If>
    </View>
  );
}
