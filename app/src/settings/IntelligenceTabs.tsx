import { signal, Text, View } from 'nsh';
import { Input } from 'nsh/base';
import { colors } from '../theme';
import { t } from '../i18n';
import {
  uuid,
  type CronJob,
  type MemoryItem,
  type PromptTemplate,
  type SkillSource,
  type SkillSummary,
  type WebSearchEngine,
} from '../types';
import type { Workspace } from '../workspace';
import { Action, Field, PillSwitch, SearchField, SectionBlock, Segments, label, row, wrap } from '../components/kit';
import { Icon } from '../components/icons';

// ═════════════════════════════════════════════════════════════════════════════
// PAGE 10: PROMPTS & SKILLS
// ═════════════════════════════════════════════════════════════════════════════

export function PromptsAndSkillsTab(props: { w: Workspace }) {
  const { w } = props;
  const view = signal('skills');
  const skills = signal<SkillSummary[]>([]);
  const prompts = signal<PromptTemplate[]>([]);
  const sourceFilter = signal<'all' | SkillSource>('all');
  const query = signal('');
  const previewSkill = signal<{ name: string; content: string } | null>(null);
  const addingSkill = signal(false);
  const newSkillName = signal('');
  const newSkillDesc = signal('');
  const newSkillContent = signal('');
  const addingPrompt = signal(false);
  const newPromptName = signal('');
  const newPromptCat = signal('General');
  const newPromptContent = signal('');

  const load = () => {
    void w
      .requestLocal({ op: 'skills.list', workspace: w.mode() === 'Local' ? w.selected()?.spec().workspace_dir || undefined : undefined })
      .then((r) => {
        if (r.op === 'skills.entries') skills.set(r.skills);
      })
      .catch(() => {});
    void w
      .requestLocal({ op: 'prompts.list' })
      .then((r) => {
        if (r.op === 'prompts.entries') prompts.set(r.templates);
      })
      .catch(() => {});
  };
  queueMicrotask(load);

  const filteredSkills = () => {
    const q = query().trim().toLowerCase();
    return skills().filter(
      (s) =>
        (sourceFilter() === 'all' || s.source === sourceFilter()) &&
        (!q || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q)),
    );
  };

  const filteredPrompts = () => {
    const q = query().trim().toLowerCase();
    return prompts().filter((p) => [p.title, p.name, p.category, p.content].join(' ').toLowerCase().includes(q));
  };

  return (
    <View testID="settings-page-skills" style={{ gap: 12 }}>
      <View style={row}>
        <Segments items={['skills', 'prompts']} value={view()}
          labels={{ skills: t('skills.title'), prompts: t('skills.promptsTitle') }}
          set={(v) => { view.set(v); query.set(''); }} />
      </View>
      <View style={wrap}>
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
        <SearchField id="skills-search" placeholder={t('skills.search')} value={query} />
        <If when={view() === 'skills'} else={
          <Action size="xs" variant="subtle" icon="plus" id="new-prompt-template" text={t('skills.newPrompt')} on={() => addingPrompt.set(!addingPrompt())} />
        }>
          <Action size="xs" variant="subtle" icon="plus" id="new-personal-skill" text={t('skills.newSkill')} on={() => addingSkill.set(!addingSkill())} />
        </If>
      </View>
      <If when={view() === 'skills'}>
        <If when={addingSkill()}>
          <View style={{ gap: 6, paddingVertical: 6 }}>
            <Field id="skill-name-input" title={t('skills.name')} value={newSkillName} placeholder="rust-reviewer" />
            <Field id="skill-desc-input" title={t('skills.description')} value={newSkillDesc} placeholder="Review Rust PRs" />
            <Input
              testID="skill-content-input"
              multiline
              placeholder="# SKILL.md instructions..."
              value={newSkillContent()}
              onChange={(e) => newSkillContent.set(e.value)}
              style={{
                height: 68,
                padding: 8,
                borderRadius: 7,
                backgroundColor: colors().subtle,
                color: colors().ink,
                fontSize: 12,
              }}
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
        </If>

        <Each of={filteredSkills()} key={(s) => s.id}>
          {(s) => (
            <View style={{ ...row, paddingVertical: 6, borderTopWidth: 1, borderColor: colors().line, gap: 8 }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <View style={{ ...row, gap: 6 }}>
                  <Text style={{ fontSize: 13, fontWeight: 600, color: colors().ink }}>{s().name}</Text>
                  <Text style={{ fontSize: 10.5, color: colors().jade, backgroundColor: colors().soft, paddingHorizontal: 5, borderRadius: 4 }}>
                    {s().source}
                  </Text>
                </View>
                <Text style={{ fontSize: 11.5, color: colors().muted, numberOfLines: 1 }}>
                  {s().description}
                </Text>
              </View>
              <Action
                size="xs"
                variant="ghost"
                text="SKILL.md"
                on={() =>
                  void w
                    .requestLocal({ op: 'skills.read', id: s().id, workspace: s().source === 'project' ? w.selected()?.spec().workspace_dir : undefined })
                    .then((r) => {
                      if (r.op === 'skills.content')
                        previewSkill.set({ name: s().name, content: r.content });
                    })
                    .catch(() => previewSkill.set({ name: s().name, content: s().content || s().description }))
                }
              />
              <PillSwitch
                id={'skill-toggle-' + s().id}
                label={s().name}
                checked={s().enabled}
                set={(enabled) =>
                  void w
                    .requestLocal({ op: 'skills.toggle', id: s().id, enabled })
                    .then((r) => {
                      if (r.op === 'skills.entries') skills.set(r.skills);
                      else load();
                    })
                    .catch(() => {})
                }
              />
            </View>
          )}
        </Each>

        <If when={previewSkill()}>
          {(pv) => (
            <View style={{ padding: 10, borderRadius: 7, backgroundColor: colors().subtle, gap: 6 }}>
              <View style={row}>
                <Text style={{ flex: 1, fontSize: 12, fontWeight: 600, color: colors().jade }}>
                  {pv().name + ' · SKILL.md'}
                </Text>
                <Action size="xs" variant="ghost" icon="close" text={t('common.close')} on={() => previewSkill.set(null)} />
              </View>
              <Text style={{ fontFamily: 'monospace', fontSize: 11.5, color: colors().ink }}>{pv().content}</Text>
            </View>
          )}
        </If>
      </If>
      <If when={view() === 'prompts'}>
        <If when={addingPrompt()}>
          <View style={{ gap: 6, paddingVertical: 6 }}>
            <View style={{ ...row, gap: 8 }}>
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
              style={{ height: 64, padding: 8, borderRadius: 7, backgroundColor: colors().subtle, color: colors().ink, fontSize: 12 }}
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
        </If>
        <Each of={filteredPrompts()} key={(pt) => pt.id}>
          {(pt) => (
            <View style={{ ...row, paddingVertical: 5, borderTopWidth: 1, borderColor: colors().line, gap: 8 }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ fontSize: 12.5, fontWeight: 600, color: colors().ink }}>
                  {`${pt().title ?? pt().name ?? 'Template'} · ${pt().category}`}
                </Text>
                <Text style={{ fontSize: 11.5, color: colors().secondary, numberOfLines: 2 }}>
                  {pt().content}
                </Text>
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
          )}
        </Each>
      </If>
    </View>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// PAGE 11: MEMORY
// ═════════════════════════════════════════════════════════════════════════════

function MemoryToggle(p: { id: string; text: string; checked: boolean; set: (v: boolean) => void }) {
  return (
    <View style={row}>
      <PillSwitch id={p.id + '-switch'} label={p.text} checked={p.checked} set={p.set} />
      <View testID={p.id} onPress={() => p.set(!p.checked)} style={{ cursor: 'pointer', paddingVertical: 5 }}>
        <Text style={{ fontSize: 12.5, fontWeight: 500, color: colors().ink }}>{p.text}</Text>
      </View>
    </View>
  );
}

export function MemoryTab(props: { w: Workspace }) {
  const { w } = props;
  const memCfg = () => w.v7Settings().memory;
  const result = signal<{ items: MemoryItem[]; total?: number }>({ items: [] });
  const query = signal('');
  const newContent = signal('');

  const load = (q = '') => {
    void w
      .requestLocal({ op: 'memory.list', query: q || undefined })
      .then((r) => {
        if (r.op === 'memory.entries' && q === query()) result.set(r);
      })
      .catch(() => {});
  };
  queueMicrotask(() => load());

  const add = () => void w.run(async () => {
    if (!newContent().trim()) return;
    const r = await w.requestLocal({
      op: 'memory.upsert', content: newContent().trim(), tags: [],
      workspace: w.selected()?.spec().workspace_dir ?? null,
    });
    if (r.op === 'memory.entries') {
      query.set('');
      result.set(r);
      newContent.set('');
    }
  });

  return (
    <View testID="settings-page-memory" style={{ gap: 12 }}>
      <View style={{ ...wrap, justifyContent: 'space-between', paddingBottom: 10, borderBottomWidth: 1, borderColor: colors().line }}>
        <View style={{ ...wrap, gap: 18 }}>
          <MemoryToggle id="memory-enable" text={t('memory.enable')} checked={memCfg().enabled}
            set={(enabled) => void w.patchV7Settings({ memory: { enabled } })} />
          <MemoryToggle id="memory-auto-inject" text={t('memory.autoInject')} checked={memCfg().auto_inject}
            set={(auto_inject) => void w.patchV7Settings({ memory: { auto_inject } })} />
        </View>
        <View style={row}>
          <Text testID="memory-count" style={{ ...label, color: colors().jade }}>{t('memory.count', { count: result().total ?? result().items.length })}</Text>
          <Action size="xs" variant="ghost" danger id="memory-clear-all" text={t('memory.clearAll')}
            on={() => void w.run(async () => {
              const r = await w.requestLocal({ op: 'memory.clear' });
              if (r.op === 'memory.entries') result.set(r);
            })} />
        </View>
      </View>
      <View style={wrap}>
        <SearchField id="memory-search-input" placeholder={t('memory.searchPlaceholder')} value={query} onChange={load} />
        <View style={{ ...row, flex: 1.3, minWidth: 230 }}>
          <Input testID="memory-add-input" placeholder={t('memory.addPlaceholder')} value={newContent()}
            onChange={(e) => newContent.set(e.value)} onSubmit={add}
            style={{ flex: 1, minWidth: 0, height: 32, paddingHorizontal: 9, borderRadius: 7,
              borderWidth: 1, borderColor: colors().lineStrong, color: colors().ink,
              placeholderColor: colors().muted, fontSize: 12.5 }} />
          <Action size="xs" variant="subtle" icon="plus" id="memory-add-btn" text={t('memory.addBtn')} on={add} />
        </View>
      </View>
      <View>
        <If
          when={result().items.length > 0}
          else={<Text style={{ textAlign: 'center', paddingVertical: 36, fontSize: 12, color: colors().muted }}>{t('memory.empty')}</Text>}
        >
          <Each of={result().items} key={(m) => m.id}>
            {(m) => (
              <View style={{ ...row, paddingVertical: 6, borderTopWidth: 1, borderColor: colors().line, gap: 8 }}>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={{ fontSize: 12.5, color: colors().ink }}>{m().content}</Text>
                  <If when={m().workspace}>
                    <Text style={{ fontSize: 10.5, color: colors().jade }}>{m().workspace!}</Text>
                  </If>
                </View>
                <Action
                  size="xs"
                  danger
                  compact
                  icon="trash"
                  text={t('common.delete')}
                  on={() =>
                    void w
                      .requestLocal({ op: 'memory.delete', id: m().id })
                      .then((r) => {
                        if (query()) load(query());
                        else if (r.op === 'memory.entries') result.set(r);
                      })
                      .catch(() => {})
                  }
                />
              </View>
            )}
          </Each>
        </If>
      </View>
    </View>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// PAGE 12: SEARCH & CRON
// ═════════════════════════════════════════════════════════════════════════════

export function SearchAndCronTab(props: { w: Workspace }) {
  const { w } = props;
  const searchCfg = () => w.v7Settings().web_search;
  const searxUrl = signal(searchCfg().endpoint ?? '');
  const keySecret = signal(searchCfg().secret_name ?? '');
  const testQuery = signal('Negiko desktop IDE');
  const testResult = signal('');
  const jobs = signal<CronJob[]>([]);
  const addingJob = signal(false);
  const jobName = signal('');
  const jobSchedule = signal('0 9 * * *');
  const jobPrompt = signal('');

  const loadJobs = () => {
    void w
      .requestLocal({ op: 'cron.list' })
      .then((r) => {
        if (r.op === 'cron.entries') jobs.set(r.jobs);
      })
      .catch(() => {});
  };
  queueMicrotask(loadJobs);

  return (
    <View testID="settings-page-search-cron" style={{ gap: 14 }}>
      <SectionBlock first title={t('search.engineCard')}>
        <Segments
          size="xs"
          items={['duckduckgo', 'brave', 'tavily', 'searxng']}
          labels={{
            duckduckgo: t('search.engine.duckduckgo'),
            brave: t('search.engine.brave'),
            tavily: t('search.engine.tavily'),
            searxng: t('search.engine.searxng'),
          }}
          value={searchCfg().engine}
          set={(v) => void w.patchV7Settings({ web_search: { engine: v as WebSearchEngine } })}
        />
        <If when={searchCfg().engine === 'brave' || searchCfg().engine === 'tavily'}>
          <Field
            id="search-api-secret"
            title="${SECRET:NAME}"
            value={keySecret}
            placeholder="${SECRET:BRAVE_API_KEY}"
            submit={() => void w.run(async () => {
              const ref = keySecret().trim();
              if (ref && !/^\$\{SECRET:[A-Z0-9_]{1,64}\}$/.test(ref)) throw Error('Use a vault reference: ${SECRET:NAME}');
              await w.patchV7Settings({ web_search: { secret_name: ref || null } });
            })}
          />
        </If>
        <If when={searchCfg().engine === 'searxng'}>
          <Field
            id="search-searxng-url"
            title="SearXNG URL"
            value={searxUrl}
            placeholder="http://127.0.0.1:8080"
            submit={() => void w.patchV7Settings({ web_search: { endpoint: searxUrl().trim() || null } })}
          />
        </If>
        <View style={{ ...row, gap: 6 }}>
          <View style={{ flex: 1 }}>
            <Field id="search-probe-query" title={t('search.testPlaceholder')} value={testQuery} />
          </View>
          <Action
            size="xs"
            primary
            icon="search"
            id="probe-web-search-btn"
            text={t('search.testRun')}
            on={() =>
              void w
                .requestLocal({
                  op: 'probe.web_search',
                  query: testQuery().trim(),
                  engine: searchCfg().engine,
                  endpoint: searchCfg().engine === 'searxng' ? searchCfg().endpoint : undefined,
                  secret_name: searchCfg().secret_name,
                })
                .then((r) => {
                  if (r.op === 'probe.result') testResult.set(`${r.summary}\n${r.details.join('\n')}`);
                  else if (r.op === 'local.web_search_results')
                    testResult.set(r.results.map((x) => `• ${x.title} (${x.url})`).join('\n'));
                })
                .catch((e) => testResult.set(String(e)))
            }
          />
        </View>
        <If when={testResult()}>
          <View selectable style={{ padding: 9, borderRadius: 8, backgroundColor: colors().canvas, borderWidth: 1, borderColor: colors().line }}>
            <Text style={{ fontFamily: 'monospace', fontSize: 11.5, color: colors().ink }}>{testResult()}</Text>
          </View>
        </If>
      </SectionBlock>

      <SectionBlock>
        <View style={{ ...row, gap: 6 }}>
          <Icon name="clock" size={14} color={colors().jade} />
          <Text style={{ ...label, fontWeight: 600, flex: 1 }}>{t('cron.cardTitle')}</Text>
          <Action size="xs" variant="subtle" icon="plus" id="new-cron-job" text={t('cron.newJob')} on={() => addingJob.set(!addingJob())} />
        </View>
        <If when={addingJob()}>
          <View style={{ gap: 6, paddingVertical: 6 }}>
            <View style={{ ...row, gap: 8 }}>
              <View style={{ flex: 1 }}>
                <Field id="cron-name-input" title={t('cron.name')} value={jobName} placeholder="Daily Repo Check" />
              </View>
              <View style={{ flex: 1 }}>
                <Field id="cron-schedule-input" title={t('cron.schedule')} value={jobSchedule} placeholder="0 9 * * *" />
              </View>
            </View>
            <View style={{ ...wrap, gap: 5 }}>
              <Each of={['0 9 * * *', '*/30 * * * *', '0 18 * * 1-5']}>
                {(preset) => (
                  <Action size="xs" variant="ghost" text={preset()} on={() => jobSchedule.set(preset())} />
                )}
              </Each>
            </View>
            <Field id="cron-prompt-input" title={t('cron.prompt')} value={jobPrompt} placeholder="git status" />
            <Action
              size="xs"
              primary
              id="save-cron-job"
              text={t('common.save')}
              on={() =>
                void w.run(async () => {
                  const r = await w.requestLocal({
                    op: 'cron.upsert',
                    job: {
                      id: uuid(),
                      name: jobName().trim() || 'Routine',
                      schedule: jobSchedule().trim() || '0 9 * * *',
                      enabled: true,
                      kind: 'command',
                      command: jobPrompt().trim(),
                      cwd: w.selected()?.spec().workspace_dir ?? '',
                    },
                  });
                  if (r.op === 'cron.entries') jobs.set(r.jobs);
                  addingJob.set(false);
                  jobName.set('');
                  jobPrompt.set('');
                })
              }
            />
          </View>
        </If>
        <If
          when={jobs().length > 0}
          else={<Text style={{ fontSize: 12, color: colors().muted }}>{t('cron.empty')}</Text>}
        >
          <Each of={jobs()} key={(j) => j.id}>
            {(j) => (
              <View style={{ ...row, paddingVertical: 6, borderTopWidth: 1, borderColor: colors().line, gap: 8 }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={{ fontSize: 12.5, fontWeight: 600, color: colors().ink }}>
                    {`${j().name} · ${j().schedule}`}
                  </Text>
                  <Text style={{ fontSize: 11.5, color: colors().muted, numberOfLines: 1 }}>
                    {j().command ?? j().recipe_id ?? ''}
                  </Text>
                </View>
                <Action
                  size="xs"
                  variant="subtle"
                  icon="play"
                  id={'cron-run-' + j().id}
                  text={t('cron.runNow')}
                  on={() =>
                    void w
                      .requestLocal({ op: 'cron.run_now', id: j().id })
                      .then(() => w.pushToast({ title: `Cron triggered: ${j().name}`, tone: 'success' }))
                      .catch((e) => w.fail(e))
                  }
                />
                <Action
                  size="xs"
                  danger
                  compact
                  icon="trash"
                  text={t('common.delete')}
                  on={() =>
                    void w
                      .requestLocal({ op: 'cron.delete', id: j().id })
                      .then((r) => {
                        if (r.op === 'cron.entries') jobs.set(r.jobs);
                      })
                      .catch(() => {})
                  }
                />
              </View>
            )}
          </Each>
        </If>
      </SectionBlock>
    </View>
  );
}
