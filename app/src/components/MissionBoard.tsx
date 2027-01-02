import { Scroll, signal, Text, View } from 'nsh';
import { Input } from 'nsh/base';
import { colors } from '../theme';
import { t } from '../i18n';
import { uuid, type MissionBoard as MissionBoardData, type MissionTask } from '../types';
import type { Workspace } from '../workspace';
import { Icon, SessionIcon } from './icons';
import { Action, Segments, label, row, wrap } from './kit';

function safeId(raw: string): string {
  return raw.replace(/:/g, '-');
}

function statusDotColor(status: MissionTask['status']): string {
  if (status === 'running' || status === 'verifying') return colors().jade;
  if (status === 'review') return colors().amber;
  if (status === 'merged') return colors().jade;
  if (status === 'failed') return colors().danger;
  return colors().muted;
}

export function MissionBoard(props: { w: Workspace }) {
  const { w } = props;
  const goalInput = signal('');
  const maxParallel = signal('3');
  const busy = signal(false);
  const errorMsg = signal('');
  const addingTask = signal(false);
  const newTaskTitle = signal('');
  const newTaskPrompt = signal('');
  const newTaskAgent = signal('codex');

  const localNode = () => w.nodes.find((n) => n.node_id === 'local');
  const activeCwd = () => {
    const pane = w.studio.focused();
    const project = w.studio.filter();
    if (pane) return pane.node === 'local' && !pane.sshHostId ? pane.cwd : '';
    if (project) return project.node === 'local' && !project.sshHostId ? project.path : '';
    return localNode()?.allowed_roots[0] ?? '';
  };

  const currentMission = (): MissionBoardData | null => {
    const list = w.missions();
    if (!list.length) return null;
    const wanted = w.activeMissionId();
    return list.find((m) => m.id === wanted) ?? list[0];
  };

  const loadMissions = () => {
    void w
      .requestLocal({ op: 'missions.list' })
      .then((r) => {
        if (r.op === 'missions.entries') {
          w.missions.set(r.missions);
          const current = currentMission();
          if (current) {
            w.activeMissionId.set(current.id);
            maxParallel.set(String(current.max_parallel));
          }
        }
      })
      .catch((e) => errorMsg.set(e instanceof Error ? e.message : String(e)));
  };
  queueMicrotask(loadMissions);

  const runOp = (work: () => Promise<void>) => {
    if (busy()) return;
    busy.set(true);
    errorMsg.set('');
    void work()
      .catch((e) => errorMsg.set(e instanceof Error ? e.message : String(e)))
      .finally(() => busy.set(false));
  };

  const createEmptyMission = () => {
    const goal = goalInput().trim() || 'New Parallel Mission';
    const now = Date.now();
    const mission: MissionBoardData = {
      id: uuid(),
      title: goal.slice(0, 48),
      goal,
      workspace_dir: activeCwd(),
      max_parallel: Number(maxParallel()),
      status: 'draft',
      tasks: [],
      created_at_ms: now,
      updated_at_ms: now,
    };
    runOp(async () => {
      const r = await w.requestLocal({ op: 'missions.upsert', mission });
      if (r.op === 'missions.updated') {
        w.upsertMission(r.mission);
        w.activeMissionId.set(r.mission.id);
      } else {
        w.upsertMission(mission);
        w.activeMissionId.set(mission.id);
      }
    });
  };

  const planWithAi = () => {
    const goal = goalInput().trim() || currentMission()?.goal || '';
    if (!goal) return;
    const toolModel = w.v7Settings().general.tool_model;
    const choices = w.choices.filter((c) => c.provider.badge === 'local');
    const choice = choices.find((c) => c.provider.provider_id + ':' + c.model === toolModel) ?? choices[0];
    runOp(async () => {
      const r = await w.requestLocal({
        op: 'missions.plan_ai',
        goal,
        workspace_dir: activeCwd(),
        provider_id: choice?.provider.provider_id,
        model: choice?.model,
        preferred_agents: localNode()?.agents ?? [],
      });
      if (r.op === 'missions.updated') {
        const mission = await applyParallelism(r.mission);
        w.upsertMission(mission);
        w.activeMissionId.set(mission.id);
      }
    });
  };

  const addManualTask = () => {
    const title = newTaskTitle().trim();
    if (!title) return;
    const now = Date.now();
    const base: MissionBoardData = currentMission() ?? {
      id: uuid(),
      title: goalInput().trim().slice(0, 48) || title,
      goal: goalInput().trim() || title,
      workspace_dir: activeCwd(),
      max_parallel: Number(maxParallel()),
      status: 'draft',
      tasks: [],
      created_at_ms: now,
      updated_at_ms: now,
    };
    const task: MissionTask = {
      id: 'task-' + (base.tasks.length + 1),
      title,
      prompt: newTaskPrompt().trim() || title,
      agent: newTaskAgent(),
      depends_on: [],
      status: 'pending',
      isolate_worktree: true,
      diff_additions: 0,
      diff_deletions: 0,
      changed_files: [],
      summary_text: '',
      verify_output: '',
      duration_ms: 0,
    };
    const next: MissionBoardData = {
      ...base,
      max_parallel: Number(maxParallel()) || base.max_parallel,
      tasks: [...base.tasks, task],
      updated_at_ms: now,
    };
    runOp(async () => {
      const r = await w.requestLocal({ op: 'missions.upsert', mission: next });
      if (r.op === 'missions.updated') {
        w.upsertMission(r.mission);
        w.activeMissionId.set(r.mission.id);
      } else {
        w.upsertMission(next);
        w.activeMissionId.set(next.id);
      }
      addingTask.set(false);
      newTaskTitle.set('');
      newTaskPrompt.set('');
    });
  };

  // Only upsert accepts max_parallel. Plan and start have strict wire shapes.
  const applyParallelism = async (mission: MissionBoardData) => {
    const max_parallel = Number(maxParallel());
    if (mission.max_parallel === max_parallel) return mission;
    const reply = await w.requestLocal({ op: 'missions.upsert', mission: { ...mission, max_parallel } });
    if (reply.op !== 'missions.updated') throw Error('Mission update failed');
    return reply.mission;
  };

  const startMission = () => {
    const m = currentMission();
    if (!m) return;
    runOp(async () => {
      await applyParallelism(m);
      const r = await w.requestLocal({ op: 'missions.start', mission_id: m.id });
      if (r.op === 'missions.updated') w.upsertMission(r.mission);
    });
  };

  const pauseMission = () => {
    const m = currentMission();
    if (!m) return;
    runOp(async () => {
      const r = await w.requestLocal({ op: 'missions.pause', mission_id: m.id });
      if (r.op === 'missions.updated') w.upsertMission(r.mission);
    });
  };

  const mergeTask = (task: MissionTask) => {
    const m = currentMission();
    if (!m) return;
    runOp(async () => {
      const r = await w.requestLocal({
        op: 'missions.task_merge',
        mission_id: m.id,
        task_id: task.id,
      });
      if (r.op === 'missions.updated') w.upsertMission(r.mission);
    });
  };

  const retryTask = (task: MissionTask) => {
    const m = currentMission();
    if (!m) return;
    runOp(async () => {
      const r = await w.requestLocal({
        op: 'missions.task_retry',
        mission_id: m.id,
        task_id: task.id,
      });
      if (r.op === 'missions.updated') w.upsertMission(r.mission);
    });
  };

  const columns = () => {
    const tasks = currentMission()?.tasks ?? [];
    return [
      {
        id: 'pending',
        title: t('mission.colPending'),
        items: tasks.filter((x) => x.status === 'pending' || x.status === 'ready'),
      },
      {
        id: 'running',
        title: t('mission.colRunning'),
        items: tasks.filter((x) => x.status === 'running' || x.status === 'verifying'),
      },
      {
        id: 'review',
        title: t('mission.colReview'),
        items: tasks.filter(
          (x) => x.status === 'review' || x.status === 'failed' || x.status === 'skipped',
        ),
      },
      {
        id: 'merged',
        title: t('mission.colMerged'),
        items: tasks.filter((x) => x.status === 'merged'),
      },
    ];
  };

  const availableAgents = () =>
    localNode()?.agents ?? ['codex', 'claude', 'pi'];

  return (
    <View testID="studio-mission-board" style={{ flex: 1, minHeight: 0, backgroundColor: colors().canvas }}>
      {/* Top Flat Mission Toolbar */}
      <View
        style={{
          paddingHorizontal: 14,
          paddingVertical: 10,
          gap: 8,
          borderBottomWidth: 1,
          borderColor: colors().line,
        }}
      >
        {/* Mission selector strip */}
        <View style={{ ...wrap, gap: 6 }}>
          <Each of={w.missions()} key={(m) => m.id}>
            {(m) => (
              <Action
                size="xs"
                variant="subtle"
                id={'mission-select-' + safeId(m().id)}
                active={currentMission()?.id === m().id}
                text={`${m().title} (${m().tasks.length})`}
                on={() => {
                  w.activeMissionId.set(m().id);
                  goalInput.set(m().goal);
                  maxParallel.set(String(m().max_parallel));
                }}
              />
            )}
          </Each>
          <Action
            size="xs"
            variant="ghost"
            id="mission-new-btn"
            text={t('mission.newMission')}
            on={createEmptyMission}
          />
          <View style={{ flex: 1 }} />
          <Text style={{ fontSize: 11, color: colors().muted }}>{t('mission.maxParallel')}</Text>
          <Segments
            size="xs"
            items={['1', '2', '3', '4', '5', '6']}
            testIDs={{
              '1': 'mission-parallel-1',
              '2': 'mission-parallel-2',
              '3': 'mission-parallel-3',
              '4': 'mission-parallel-4',
              '5': 'mission-parallel-5',
              '6': 'mission-parallel-6',
            }}
            value={maxParallel()}
            set={(v) => maxParallel.set(v)}
          />
        </View>

        {/* Goal Input + Plan / Add / Start-Pause Row */}
        <View style={{ ...wrap, gap: 6 }}>
          <Input
            testID="mission-goal-input"
            value={goalInput()}
            placeholder={t('mission.goalPlaceholder')}
            onChange={(e) => goalInput.set(e.value)}
            onSubmit={planWithAi}
            style={{
              flex: 1,
              minWidth: 220,
              height: 32,
              paddingHorizontal: 10,
              borderRadius: 7,
              borderWidth: 1,
              borderColor: colors().lineStrong,
              backgroundColor: colors().subtle,
              color: colors().ink,
              placeholderColor: colors().muted,
              fontSize: 12.5,
            }}
          />
          <Action
            size="xs"
            variant="subtle"
            id="mission-plan-ai-btn"
            text={t('mission.planAi')}
            disabled={busy() || (!goalInput().trim() && !currentMission()?.goal)}
            on={planWithAi}
          />
          <Action
            size="xs"
            variant="outline"
            id="mission-add-task-btn"
            text={t('mission.addTask')}
            on={() => addingTask.set(!addingTask())}
          />
          <If
            when={currentMission()?.status === 'running'}
            else={
              <Action
                size="xs"
                primary
                id="mission-start-btn"
                text={t('mission.start')}
                disabled={busy() || !currentMission()?.tasks.length || currentMission()?.status === 'completed'}
                on={startMission}
              />
            }
          >
            <Action
              size="xs"
              danger
              id="mission-pause-btn"
              text={t('mission.pause')}
              disabled={busy()}
              on={pauseMission}
            />
          </If>
        </View>

        {/* Inline Add Task Row */}
        <If when={addingTask()}>
          <View
            style={{
              ...wrap,
              paddingTop: 8,
              borderTopWidth: 1,
              borderColor: colors().line,
              gap: 6,
            }}
          >
            <Input
              testID="mission-new-task-title"
              placeholder={t('mission.taskTitlePlaceholder')}
              value={newTaskTitle()}
              onChange={(e) => newTaskTitle.set(e.value)}
              style={{
                width: 180,
                height: 28,
                paddingHorizontal: 8,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: colors().lineStrong,
                backgroundColor: colors().subtle,
                color: colors().ink,
                fontSize: 12,
              }}
            />
            <Input
              testID="mission-new-task-prompt"
              placeholder={t('mission.taskPromptPlaceholder')}
              value={newTaskPrompt()}
              onChange={(e) => newTaskPrompt.set(e.value)}
              onSubmit={addManualTask}
              style={{
                flex: 1,
                minWidth: 160,
                height: 28,
                paddingHorizontal: 8,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: colors().lineStrong,
                backgroundColor: colors().subtle,
                color: colors().ink,
                fontSize: 12,
              }}
            />
            <Segments
              size="xs"
              items={availableAgents()}
              value={newTaskAgent()}
              set={(v) => newTaskAgent.set(v)}
            />
            <Action
              size="xs"
              primary
              id="mission-add-task-confirm"
              text={t('mission.addConfirm')}
              disabled={!newTaskTitle().trim()}
              on={addManualTask}
            />
          </View>
        </If>

        <If when={errorMsg()}>
          <Text style={{ fontSize: 11.5, color: colors().danger }}>{errorMsg()}</Text>
        </If>
      </View>

      {/* Main 4-Column Flat Linear-Style Kanban Stage */}
      <If
        when={(currentMission()?.tasks.length ?? 0) > 0}
        else={
          <View
            style={{
              flex: 1,
              alignItems: 'center',
              justifyContent: 'center',
              padding: 32,
              gap: 10,
            }}
          >
            <Icon name="target" size={24} color={colors().jade} />
            <Text
              style={{
                maxWidth: 460,
                textAlign: 'center',
                fontSize: 13,
                color: colors().secondary,
                lineHeight: 20,
              }}
            >
              {t('mission.emptyBoard')}
            </Text>
          </View>
        }
      >
        <View style={{ flex: 1, minHeight: 0, flexDirection: 'row' }}>
          <Each of={columns()} key={(c) => c.id}>
            {(col, colIdx) => (
              <View
                testID={'mission-col-' + col().id}
                style={{
                  flex: 1,
                  minWidth: 0,
                  minHeight: 0,
                  borderRightWidth: colIdx() < 3 ? 1 : 0,
                  borderColor: colors().line,
                }}
              >
                {/* Flat Column Header */}
                <View
                  style={{
                    ...row,
                    height: 34,
                    paddingHorizontal: 12,
                    borderBottomWidth: 1,
                    borderColor: colors().line,
                    backgroundColor: colors().sidebar,
                  }}
                >
                  <Text style={{ flex: 1, fontSize: 12, fontWeight: 600, color: colors().ink }}>
                    {col().title}
                  </Text>
                  <Text
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: colors().muted,
                      fontVariant: ['tabular-nums'],
                    }}
                  >
                    {String(col().items.length)}
                  </Text>
                </View>

                {/* Hairline-Divided Flat Task Rows */}
                <Scroll style={{ flex: 1, minHeight: 0 }}>
                  <Each of={col().items} key={(tk) => tk.id}>
                    {(tk) => (
                      <View
                        testID={'mission-task-' + safeId(tk().id)}
                        style={{
                          paddingHorizontal: 12,
                          paddingVertical: 10,
                          gap: 6,
                          borderBottomWidth: 1,
                          borderColor: colors().line,
                        }}
                      >
                        {/* Title + status dot */}
                        <View style={{ ...row, gap: 6 }}>
                          <View
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: 4,
                              backgroundColor: statusDotColor(tk().status),
                            }}
                          />
                          <Text
                            style={{
                              flex: 1,
                              fontSize: 12.5,
                              fontWeight: 600,
                              color: colors().ink,
                              numberOfLines: 2,
                            }}
                          >
                            {tk().title}
                          </Text>
                        </View>

                        {/* Meta Badges: CLI Agent, Branch, Diff, Verification */}
                        <View style={{ ...wrap, gap: 5 }}>
                          <View
                            style={{
                              ...row,
                              gap: 4,
                              paddingHorizontal: 6,
                              paddingVertical: 2,
                              borderRadius: 5,
                              backgroundColor: colors().subtle,
                            }}
                          >
                            <SessionIcon kind="acp" name={tk().agent} size={11} />
                            <Text style={{ fontSize: 10.5, fontWeight: 500, color: colors().secondary }}>
                              {tk().agent}
                            </Text>
                          </View>

                          <If when={tk().branch}>
                            {(br) => (
                              <View
                                style={{
                                  ...row,
                                  gap: 3,
                                  paddingHorizontal: 6,
                                  paddingVertical: 2,
                                  borderRadius: 5,
                                  backgroundColor: colors().subtle,
                                }}
                              >
                                <Icon name="gitBranch" size={10} color={colors().jade} />
                                <Text style={{ fontFamily: 'monospace', fontSize: 10.5, color: colors().secondary }}>
                                  {br()}
                                </Text>
                              </View>
                            )}
                          </If>

                          <If when={tk().diff_additions > 0 || tk().diff_deletions > 0}>
                            <Text
                              style={{
                                fontFamily: 'monospace',
                                fontSize: 10.5,
                                fontWeight: 600,
                                color: colors().jade,
                              }}
                            >
                              {`+${tk().diff_additions} / -${tk().diff_deletions}`}
                            </Text>
                          </If>

                          <If when={tk().verify_passed === true}>
                            <Text style={{ fontSize: 10.5, fontWeight: 600, color: colors().jade }}>
                              {t('mission.verifyPass')}
                            </Text>
                          </If>
                          <If when={tk().verify_passed === false}>
                            <Text style={{ fontSize: 10.5, fontWeight: 600, color: colors().danger }}>
                              {t('mission.verifyFail')}
                            </Text>
                          </If>
                        </View>

                        {/* Dependencies */}
                        <If when={tk().depends_on.length > 0}>
                          <Text style={{ ...label, fontSize: 10.5, color: colors().muted }}>
                            {t('mission.dependsOn', { deps: tk().depends_on.join(', ') })}
                          </Text>
                        </If>

                        {/* Summary or Error */}
                        <If when={tk().error || tk().summary_text}>
                          <Text
                            style={{
                              fontSize: 11,
                              color: tk().error ? colors().danger : colors().secondary,
                              numberOfLines: 2,
                            }}
                          >
                            {tk().error || tk().summary_text}
                          </Text>
                        </If>

                        {/* Actions: 1-Click Merge or Retry */}
                        <If
                          when={
                            (tk().status === 'review' && tk().worktree_path) || tk().status === 'failed'
                          }
                        >
                          <View style={{ ...row, gap: 6, paddingTop: 2 }}>
                            <If when={tk().status === 'review'}>
                              <Action
                                size="xs"
                                primary
                                id={'mission-merge-' + safeId(tk().id)}
                                text={t('mission.mergeBranch')}
                                disabled={busy() || currentMission()?.status === 'running'}
                                on={() => mergeTask(tk())}
                              />
                            </If>
                            <If when={tk().status === 'failed'}>
                              <Action
                                size="xs"
                                variant="subtle"
                                id={'mission-retry-' + safeId(tk().id)}
                                text={t('mission.retryTask')}
                                disabled={busy()}
                                on={() => retryTask(tk())}
                              />
                            </If>
                          </View>
                        </If>
                      </View>
                    )}
                  </Each>
                </Scroll>
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}
