import { Clipboard, signal, Text, View } from 'nsh';
import { Input } from 'nsh/base';
import { colors } from '../theme';
import { t } from '../i18n';
import {
  uuid,
  type CronJob,
  type MemoryItem,
  type PromptTemplate,
  type SecretEntry,
  type SkillSource,
  type SkillSummary,
  type User,
  type WebSearchEngine,
} from '../types';
import type { Workspace } from '../workspace';
import { Action, Field, Flag, Segments, card, label, row, wrap } from '../components/kit';
import { Icon } from '../components/icons';

// ═════════════════════════════════════════════════════════════════════════════
// PAGE 10: PROMPTS & SKILLS
// ═════════════════════════════════════════════════════════════════════════════

export function PromptsAndSkillsTab(props: { w: Workspace }) {
  const { w } = props;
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
      .requestNode({ op: 'skills.list' })
      .then((r) => {
        if (r.op === 'skills.state' || r.op === 'skills.entries') skills.set(r.skills);
      })
      .catch(() => {});
    void w
      .requestNode({ op: 'prompts.list' })
      .then((r) => {
        if (r.op === 'prompts.state') prompts.set(r.prompts);
        else if (r.op === 'prompts.entries') prompts.set(r.templates);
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

  return (
    <View testID="settings-page-skills" style={{ gap: 14 }}>
      <View style={card}>
        <View style={{ ...row, gap: 6 }}>
          <Text style={{ ...label, flex: 1 }}>{t('skills.title')}</Text>
          <Action size="xs" variant="subtle" icon="plus" id="new-personal-skill" text={t('skills.newSkill')} on={() => addingSkill.set(!addingSkill())} />
        </View>
        <View style={{ ...wrap, gap: 6 }}>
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
          <Input
            placeholder={t('composer.filterFiles')}
            value={query()}
            onChange={(e) => query.set(e.value)}
            style={{
              flex: 1,
              minWidth: 140,
              height: 28,
              paddingHorizontal: 8,
              borderRadius: 7,
              borderWidth: 1,
              borderColor: colors().lineStrong,
              backgroundColor: colors().subtle,
              color: colors().ink,
              fontSize: 12,
            }}
          />
        </View>

        <If when={addingSkill()}>
          <View style={{ gap: 6, padding: 10, borderRadius: 9, backgroundColor: colors().subtle }}>
            <Field id="skill-name-input" title="Skill Name" value={newSkillName} placeholder="rust-reviewer" />
            <Field id="skill-desc-input" title="Description" value={newSkillDesc} placeholder="Review Rust PRs" />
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
                backgroundColor: colors().canvas,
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
                  const r = await w.requestNode({
                    op: 'skills.upsert',
                    skill: {
                      id: newSkillName().trim().toLowerCase().replace(/\s+/g, '-') || uuid(),
                      name: newSkillName().trim(),
                      description: newSkillDesc().trim(),
                      source: 'personal',
                      enabled: true,
                      content: newSkillContent(),
                    },
                  });
                  if (r.op === 'skills.state' || r.op === 'skills.entries') skills.set(r.skills);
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
                    .requestNode({ op: 'skills.read', id: s().id })
                    .then((r) => {
                      if (r.op === 'skills.content')
                        previewSkill.set({ name: s().name, content: r.content });
                    })
                    .catch(() => previewSkill.set({ name: s().name, content: s().content || s().description }))
                }
              />
              <Flag
                id={'skill-toggle-' + s().id}
                text=""
                checked={s().enabled}
                set={(enabled) =>
                  void w
                    .requestNode({ op: 'skills.toggle', id: s().id, enabled })
                    .then((r) => {
                      if (r.op === 'skills.state' || r.op === 'skills.entries') skills.set(r.skills);
                    })
                    .catch(() => {})
                }
              />
            </View>
          )}
        </Each>

        <If when={previewSkill()}>
          {(pv) => (
            <View style={{ padding: 10, borderRadius: 9, backgroundColor: colors().canvas, borderWidth: 1, borderColor: colors().line, gap: 6 }}>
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
      </View>

      {/* Prompt Templates */}
      <View style={card}>
        <View style={{ ...row, gap: 6 }}>
          <Text style={{ ...label, flex: 1 }}>{t('skills.promptsTitle')}</Text>
          <Action size="xs" variant="subtle" icon="plus" id="new-prompt-template" text={t('skills.newPrompt')} on={() => addingPrompt.set(!addingPrompt())} />
        </View>
        <If when={addingPrompt()}>
          <View style={{ gap: 6, padding: 10, borderRadius: 9, backgroundColor: colors().subtle }}>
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
              style={{ height: 64, padding: 8, borderRadius: 7, backgroundColor: colors().canvas, color: colors().ink, fontSize: 12 }}
            />
            <Action
              size="xs"
              primary
              id="save-prompt-template"
              text={t('common.save')}
              on={() =>
                void w.run(async () => {
                  const r = await w.requestNode({
                    op: 'prompts.upsert',
                    prompt: {
                      id: uuid(),
                      name: newPromptName().trim(),
                      title: newPromptName().trim(),
                      category: newPromptCat().trim() || 'General',
                      content: newPromptContent().trim(),
                    },
                  });
                  if (r.op === 'prompts.state') prompts.set(r.prompts);
        else if (r.op === 'prompts.entries') prompts.set(r.templates);
                  addingPrompt.set(false);
                  newPromptName.set('');
                  newPromptContent.set('');
                })
              }
            />
          </View>
        </If>
        <Each of={prompts()} key={(pt) => pt.id}>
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
                    .requestNode({ op: 'prompts.delete', id: pt().id })
                    .then((r) => {
                      if (r.op === 'prompts.state') prompts.set(r.prompts);
        else if (r.op === 'prompts.entries') prompts.set(r.templates);
                    })
                    .catch(() => {})
                }
              />
            </View>
          )}
        </Each>
      </View>
    </View>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// PAGE 11: MEMORY
// ═════════════════════════════════════════════════════════════════════════════

export function MemoryTab(props: { w: Workspace }) {
  const { w } = props;
  const memCfg = () => w.v7Settings().memory;
  const items = signal<MemoryItem[]>([]);
  const query = signal('');
  const newContent = signal('');

  const load = (q = '') => {
    void w
      .requestNode({ op: 'memory.list', query: q || undefined })
      .then((r) => {
        if (r.op === 'memory.state' || r.op === 'memory.entries') items.set(r.items);
      })
      .catch(() => {});
  };
  queueMicrotask(() => load());

  return (
    <View testID="settings-page-memory" style={{ gap: 14 }}>
      <View style={card}>
        <Text style={label}>{t('memory.title')}</Text>
        <Flag
          id="memory-enable"
          text={t('memory.enable')}
          checked={memCfg().enabled}
          set={(enabled) => void w.patchV7Settings({ memory: { enabled } })}
        />
        <Flag
          id="memory-auto-inject"
          text={t('memory.autoInject')}
          checked={memCfg().auto_inject}
          set={(auto_inject) => void w.patchV7Settings({ memory: { auto_inject } })}
        />
      </View>

      <View style={card}>
        <View style={{ ...row, gap: 6 }}>
          <Input
            testID="memory-search-input"
            placeholder={t('memory.searchPlaceholder')}
            value={query()}
            onChange={(e) => {
              query.set(e.value);
              load(e.value);
            }}
            style={{
              flex: 1,
              height: 32,
              paddingHorizontal: 9,
              borderRadius: 7,
              borderWidth: 1,
              borderColor: colors().lineStrong,
              backgroundColor: colors().subtle,
              color: colors().ink,
              fontSize: 12.5,
            }}
          />
          <Action
            size="xs"
            danger
            id="memory-clear-all"
            text={t('memory.clearAll')}
            on={() =>
              void w
                .requestNode({ op: 'memory.clear' })
                .then((r) => {
                  if (r.op === 'memory.state' || r.op === 'memory.entries') items.set(r.items);
                })
                .catch(() => {})
            }
          />
        </View>

        <View style={{ ...row, gap: 6 }}>
          <Input
            testID="memory-add-input"
            placeholder={t('memory.addPlaceholder')}
            value={newContent()}
            onChange={(e) => newContent.set(e.value)}
            style={{
              flex: 1,
              height: 32,
              paddingHorizontal: 9,
              borderRadius: 7,
              borderWidth: 1,
              borderColor: colors().lineStrong,
              backgroundColor: colors().subtle,
              color: colors().ink,
              fontSize: 12.5,
            }}
          />
          <Action
            size="xs"
            primary
            id="memory-add-btn"
            text={t('memory.addBtn')}
            on={() =>
              void w.run(async () => {
                if (!newContent().trim()) return;
                const r = await w.requestNode({
                  op: 'memory.upsert',
                  item: {
                    id: uuid(),
                    content: newContent().trim(),
                    tags: [],
                    workspace: w.selected()?.spec().workspace_dir ?? null,
                  },
                });
                if (r.op === 'memory.state' || r.op === 'memory.entries') items.set(r.items);
                newContent.set('');
              })
            }
          />
        </View>

        <If
          when={items().length > 0}
          else={<Text style={{ fontSize: 12, color: colors().muted }}>{t('memory.empty')}</Text>}
        >
          <Each of={items()} key={(m) => m.id}>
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
                      .requestNode({ op: 'memory.delete', id: m().id })
                      .then((r) => {
                        if (r.op === 'memory.state' || r.op === 'memory.entries') items.set(r.items);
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
  const searchCfg = () => w.v7Settings().search;
  const searxUrl = signal(searchCfg().searxng_url);
  const keySecret = signal(searchCfg().api_key_secret);
  const testQuery = signal('Negiko desktop IDE');
  const testResult = signal('');
  const jobs = signal<CronJob[]>([]);
  const addingJob = signal(false);
  const jobName = signal('');
  const jobSchedule = signal('0 9 * * *');
  const jobPrompt = signal('');

  const loadJobs = () => {
    void w
      .requestNode({ op: 'cron.list' })
      .then((r) => {
        if (r.op === 'cron.state' || r.op === 'cron.entries') jobs.set(r.jobs);
      })
      .catch(() => {});
  };
  queueMicrotask(loadJobs);

  return (
    <View testID="settings-page-search-cron" style={{ gap: 14 }}>
      <View style={card}>
        <Text style={label}>{t('search.engineCard')}</Text>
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
          set={(v) => void w.patchV7Settings({ search: { engine: v as WebSearchEngine } })}
        />
        <If when={searchCfg().engine === 'brave' || searchCfg().engine === 'tavily'}>
          <Field
            id="search-api-secret"
            title="API Key / ${SECRET:NAME}"
            value={keySecret}
            placeholder="${SECRET:BRAVE_API_KEY}"
            submit={() => void w.patchV7Settings({ search: { api_key_secret: keySecret().trim() } })}
          />
        </If>
        <If when={searchCfg().engine === 'searxng'}>
          <Field
            id="search-searxng-url"
            title="SearXNG URL"
            value={searxUrl}
            placeholder="http://127.0.0.1:8080"
            submit={() => void w.patchV7Settings({ search: { searxng_url: searxUrl().trim() } })}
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
                .requestNode({
                  op: 'probe.web_search',
                  query: testQuery().trim(),
                  engine: searchCfg().engine,
                })
                .then((r) => {
                  if (r.op === 'probe.result') testResult.set(`${r.summary}\n${r.detail || ''}`);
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
      </View>

      <View style={card}>
        <View style={{ ...row, gap: 6 }}>
          <Icon name="clock" size={14} color={colors().jade} />
          <Text style={{ ...label, flex: 1 }}>{t('cron.cardTitle')}</Text>
          <Action size="xs" variant="subtle" icon="plus" id="new-cron-job" text={t('cron.newJob')} on={() => addingJob.set(!addingJob())} />
        </View>
        <If when={addingJob()}>
          <View style={{ gap: 6, padding: 10, borderRadius: 9, backgroundColor: colors().subtle }}>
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
            <Field id="cron-prompt-input" title={t('cron.prompt')} value={jobPrompt} placeholder="Run git status & summarize changes" />
            <Action
              size="xs"
              primary
              id="save-cron-job"
              text={t('common.save')}
              on={() =>
                void w.run(async () => {
                  const r = await w.requestNode({
                    op: 'cron.upsert',
                    job: {
                      id: uuid(),
                      name: jobName().trim() || 'Routine',
                      schedule: jobSchedule().trim() || '0 9 * * *',
                      enabled: true,
                      target_kind: 'bot',
                      target_id: w.selected()?.spec().id ?? 'default',
                      prompt: jobPrompt().trim(),
                      prompt_or_cmd: jobPrompt().trim(),
                      cwd: w.selected()?.spec().workspace_dir ?? null,
                    },
                  });
                  if (r.op === 'cron.state' || r.op === 'cron.entries') jobs.set(r.jobs);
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
                    {j().prompt_or_cmd ?? j().prompt ?? ''}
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
                      .requestNode({ op: 'cron.run_now', id: j().id })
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
                      .requestNode({ op: 'cron.delete', id: j().id })
                      .then((r) => {
                        if (r.op === 'cron.state' || r.op === 'cron.entries') jobs.set(r.jobs);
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
// PAGE 13: SECRETS, ACCOUNT, ADMIN & DATA
// ═════════════════════════════════════════════════════════════════════════════

export function SecretsAndDataTab(props: { w: Workspace }) {
  const { w } = props;
  const secrets = signal<SecretEntry[]>([]);
  const secName = signal('');
  const secValue = signal('');
  const httpProxy = signal(w.v7Settings().proxy.http_proxy);
  const socksProxy = signal(w.v7Settings().proxy.socks5_proxy);

  // Account state
  const origin = signal(w.origin());
  const username = signal('');
  const password = signal('');

  // Admin state
  const users = signal<User[]>([]);
  const selectedUser = signal<User | null>(null);
  const quotaAmount = signal('');

  const loadSecrets = () => {
    void w
      .requestNode({ op: 'secrets.list' })
      .then((r) => {
        if (r.op === 'secrets.state' || r.op === 'secrets.entries') secrets.set(r.secrets);
      })
      .catch(() => {});
  };
  const loadAdminUsers = () => {
    if (w.account()?.role !== 'admin') return;
    void w.hub
      .api<User[]>('admin/users')
      .then((list) => users.set(list))
      .catch(() => {});
  };
  queueMicrotask(() => {
    loadSecrets();
    loadAdminUsers();
  });

  const auth = (action: 'login' | 'register') =>
    void w.run(async () => {
      await w.login(origin(), action, username().trim(), password());
      password.set('');
      loadAdminUsers();
    });

  const saveQuota = () =>
    void w.run(async () => {
      const id = selectedUser()!.id;
      const quota = quotaAmount().trim() ? Number(quotaAmount()) : null;
      if (quota !== null && (!Number.isSafeInteger(quota) || quota < 0))
        throw Error('Quota must be a nonnegative integer');
      const changed = await w.hub.api<User>(
        'admin/users/' + encodeURIComponent(id) + '/quota',
        'PATCH',
        { daily_token_quota: quota },
      );
      if (id === w.account()?.id) w.account.set(changed);
      selectedUser.set(null);
      loadAdminUsers();
    });

  return (
    <View testID="settings-page-secrets-data" style={{ gap: 14 }}>
      {/* Cloud Hub Account */}
      <View testID="settings-account-card" style={card}>
        <If
          when={w.account()}
          else={
            <View style={{ gap: 10 }}>
              <Text style={label}>{t('account.section')}</Text>
              <Field title={t('account.hubUrl')} id="hub-url" value={origin} />
              <Field title={t('account.username')} id="username" value={username} />
              <Field title={t('account.password')} id="password" value={password} secret submit={() => auth('login')} />
              <View style={row}>
                <Action primary id="Sign in" text={t('account.signIn')} on={() => auth('login')} />
                <Action id="Register" text={t('account.register')} on={() => auth('register')} />
              </View>
              <Text style={{ fontSize: 12.5, color: colors().secondary }}>{t('account.firstAdminHint')}</Text>
            </View>
          }
        >
          {(account) => (
            <View style={{ gap: 8 }}>
              <Text style={{ fontWeight: 700, color: colors().ink }}>
                {account().username + ' · ' + account().role}
              </Text>
              <Text style={label}>{w.origin()}</Text>
              <Text style={label}>
                {t('account.dailyQuota', {
                  quota: account().daily_token_quota ?? t('common.unlimited'),
                })}
              </Text>
              <View style={wrap}>
                <Action id="Refresh Hub" text={t('account.refreshHub')} on={() => void w.run(() => w.refreshAccount())} />
                <Action id="Sign out" text={t('account.signOut')} on={() => void w.run(() => w.logout())} />
              </View>
            </View>
          )}
        </If>
      </View>

      {/* Admin User Quotas (when admin) */}
      <If when={w.account()?.role === 'admin'}>
        <View testID="settings-admin-card" style={card}>
          <Text style={label}>{t('admin.section')}</Text>
          <Each of={users()}>
            {(u) => (
              <View style={row}>
                <Action
                  text={u().username}
                  active={selectedUser()?.id === u().id}
                  on={() => {
                    selectedUser.set(u());
                    quotaAmount.set(u().daily_token_quota?.toString() ?? '');
                  }}
                />
                <Text style={label}>{String(u().daily_token_quota ?? t('common.unlimited'))}</Text>
              </View>
            )}
          </Each>
          <If when={selectedUser()}>
            <Field id="quota" value={quotaAmount} title={t('admin.quotaField')} />
            <Action id="Save quota" text={t('admin.saveQuota')} on={saveQuota} primary />
          </If>
          <Text style={label}>{t('admin.sharedHint')}</Text>
        </View>
      </If>

      {/* Secrets Vault */}
      <View testID="settings-secrets-vault" style={card}>
        <View style={{ ...row, gap: 6 }}>
          <Icon name="lock" size={14} color={colors().jade} />
          <Text style={label}>{t('secrets.vaultCard')}</Text>
        </View>
        <Text style={{ fontSize: 11.5, color: colors().muted }}>{t('secrets.vaultHint')}</Text>
        <View style={{ ...row, gap: 8 }}>
          <View style={{ flex: 1 }}>
            <Field id="secret-name-input" title={t('secrets.name')} value={secName} placeholder="GITHUB_TOKEN" />
          </View>
          <View style={{ flex: 1 }}>
            <Field id="secret-value-input" title={t('secrets.value')} value={secValue} secret placeholder="••••••••" />
          </View>
          <Action
            size="xs"
            primary
            id="save-secret-btn"
            text={t('secrets.save')}
            on={() =>
              void w.run(async () => {
                const nm = secName().trim().toUpperCase();
                if (!nm || !secValue()) return;
                const r = await w.requestNode({
                  op: 'secrets.set',
                  name: nm,
                  value: secValue(),
                });
                if (r.op === 'secrets.state' || r.op === 'secrets.entries') secrets.set(r.secrets);
                secName.set('');
                secValue.set('');
              })
            }
          />
        </View>
        <Each of={secrets()} key={(s) => s.name}>
          {(s) => (
            <View style={{ ...row, paddingVertical: 5, borderTopWidth: 1, borderColor: colors().line, gap: 8 }}>
              <Text style={{ fontFamily: 'monospace', fontSize: 12, fontWeight: 600, color: colors().ink, flex: 1 }}>
                {`\${SECRET:${s().name}}`}
              </Text>
              <Text style={{ fontFamily: 'monospace', fontSize: 11.5, color: colors().muted }}>••••••••</Text>
              <Action
                size="xs"
                danger
                compact
                icon="trash"
                text={t('common.delete')}
                on={() =>
                  void w
                    .requestNode({ op: 'secrets.delete', name: s().name })
                    .then((r) => {
                      if (r.op === 'secrets.state' || r.op === 'secrets.entries') secrets.set(r.secrets);
                    })
                    .catch(() => {})
                }
              />
            </View>
          )}
        </Each>
      </View>

      {/* Network Proxy */}
      <View style={card}>
        <Text style={label}>{t('secrets.proxyCard')}</Text>
        <View style={{ ...row, gap: 8 }}>
          <View style={{ flex: 1 }}>
            <Field id="proxy-http" title={t('secrets.httpProxy')} value={httpProxy} placeholder="http://127.0.0.1:7890" />
          </View>
          <View style={{ flex: 1 }}>
            <Field id="proxy-socks5" title={t('secrets.socks5Proxy')} value={socksProxy} placeholder="socks5://127.0.0.1:7891" />
          </View>
        </View>
        <Action
          size="xs"
          primary
          id="save-proxy-btn"
          text={t('common.save')}
          on={() =>
            void w.patchV7Settings({
              proxy: { http_proxy: httpProxy().trim(), socks5_proxy: socksProxy().trim() },
            })
          }
        />
      </View>

      {/* Export & About */}
      <View style={card}>
        <Text style={label}>{t('secrets.dataCard')}</Text>
        <View style={row}>
          <Action
            size="xs"
            variant="subtle"
            icon="download"
            id="export-config-json"
            text={t('secrets.exportCfg')}
            on={() => {
              void Clipboard.writeText(JSON.stringify(w.v7Settings(), null, 2));
              w.pushToast({ title: t('secrets.exportCfg'), tone: 'success' });
            }}
          />
        </View>
        <Text style={{ fontSize: 11.5, color: colors().muted }}>{t('secrets.license')}</Text>
      </View>
    </View>
  );
}
