import { cleanup, keymap, Scroll, signal, Text, View } from 'nsh';
import { Input } from 'nsh/base';
import { Icon, type Glyph } from '../components/icons';
import { appearance, colors, scheme } from '../theme';
import { appLocale, setAppLocale, t } from '../i18n';
import { textOf } from '../resident';
import { row } from '../components/kit';
import { ModalSurface } from '../design/ModalSurface';
import { Kbd } from '../design/Primitives';
import { fontScale, monoFont, radiusTokens } from '../design/tokens';
import type { SearchHit } from '../types';
import type { Workspace } from '../workspace';

export type HudMode = 'commands' | 'search' | 'models';

type HudItem = {
  id: string;
  group: string;
  label: string;
  keywords: string;
  icon: Glyph;
  shortcut?: string;
  run: () => void;
};

function buildCommandItems(w: Workspace): HudItem[] {
  const gStudio = t('palette.group.studio');
  const gTemplates = t('palette.group.templates');
  const gSsh = t('palette.group.ssh');
  const gView = t('palette.group.view');
  const gBot = t('palette.group.bot');
  const gAppear = t('palette.group.appearance');
  const focused = w.studio.focused();
  const templates = w.studio.templates();
  return [
    {
      id: 'new-terminal',
      group: gStudio,
      label: t('palette.cmd.newTerminal'),
      keywords: 'new terminal pty tab 新建 终端 标签',
      icon: 'terminal',
      shortcut: '⌘T',
      run: () => {
        w.setAppMode('ai');
        w.view.set('Studio');
        w.dispatchCommand('new-pty');
      },
    },
    {
      id: 'new-harness',
      group: gStudio,
      label: t('palette.cmd.newHarness'),
      keywords: 'new harness acp cli agent 启动 智能体',
      icon: 'harness',
      shortcut: '⌘N',
      run: () => {
        w.setAppMode('ai');
        w.view.set('Studio');
        w.dispatchCommand('new-acp');
      },
    },
    ...(focused
      ? [
          {
            id: 'split-right',
            group: gStudio,
            label: t('palette.cmd.splitRight'),
            keywords: 'split right horizontal terminal cwd 左右 分屏 终端',
            icon: 'columns' as Glyph,
            shortcut: '⌘D',
            run: () => {
              w.view.set('Studio');
              w.studio.splitWithTerminal('horizontal', focused);
            },
          },
          {
            id: 'split-down',
            group: gStudio,
            label: t('palette.cmd.splitDown'),
            keywords: 'split down vertical terminal cwd 上下 分屏 终端',
            icon: 'rows' as Glyph,
            shortcut: '⌘⏎',
            run: () => {
              w.view.set('Studio');
              w.studio.splitWithTerminal('vertical', focused);
            },
          },
          {
            id: 'split-harness',
            group: gStudio,
            label: t('palette.cmd.splitHarness'),
            keywords: 'split harness acp cli agent hybrid 分屏 智能体',
            icon: 'harness' as Glyph,
            run: () => {
              w.view.set('Studio');
              w.dispatchCommand('split-harness');
            },
          },
          {
            id: 'zoom-pane',
            group: gStudio,
            label: t('palette.cmd.zoomPane'),
            keywords: 'zoom maximize restore pane split 最大化 还原 窗格 分屏',
            icon: 'maximize' as Glyph,
            shortcut: '⌘⌥Z',
            run: () => {
              w.view.set('Studio');
              w.studio.toggleZoomPane(focused);
            },
          },
          {
            id: 'rename-pane',
            group: gStudio,
            label: t('palette.cmd.renamePane'),
            keywords: 'rename session tab title 重命名 会话 标题',
            icon: 'studio' as Glyph,
            run: () => {
              w.view.set('Studio');
              w.dispatchCommand('rename-pane');
            },
          },
          {
            id: 'subsession',
            group: gStudio,
            label: t('studio.subsession'),
            keywords: 'subsession child pane 子会话 派生',
            icon: 'plus' as Glyph,
            run: () => {
              w.view.set('Studio');
              w.dispatchCommand('subsession');
            },
          },
          ...(focused.kind === 'pty'
            ? [
                {
                  id: 'terminal-search',
                  group: gStudio,
                  label: t('palette.cmd.termSearch'),
                  keywords: 'search find terminal output 查找 搜索 终端',
                  icon: 'search' as Glyph,
                  shortcut: '⌘F',
                  run: () => {
                    w.view.set('Studio');
                    w.dispatchCommand('term-search');
                  },
                },
                {
                  id: 'terminal-copy',
                  group: gStudio,
                  label: t('palette.cmd.termCopy'),
                  keywords: 'copy selection terminal 复制 选中 终端',
                  icon: 'copy' as Glyph,
                  shortcut: '⌘C',
                  run: () => {
                    w.view.set('Studio');
                    w.dispatchCommand('term-copy');
                  },
                },
                {
                  id: 'terminal-clear',
                  group: gStudio,
                  label: t('palette.cmd.termClear'),
                  keywords: 'clear terminal buffer screen 清屏 清空 终端',
                  icon: 'trash' as Glyph,
                  shortcut: '⌘K',
                  run: () => {
                    w.view.set('Studio');
                    w.dispatchCommand('term-clear');
                  },
                },
                {
                  id: 'terminal-transcript',
                  group: gStudio,
                  label: t('palette.cmd.termTranscript'),
                  keywords: 'transcript visible text font license 文本快照 字体许可 终端',
                  icon: 'fileText' as Glyph,
                  run: () => {
                    w.view.set('Studio');
                    w.dispatchCommand('term-transcript');
                  },
                },
              ]
            : []),
          {
            id: 'close-pane',
            group: gStudio,
            label: t('palette.cmd.closePane'),
            keywords: 'close pane tab terminal 关闭 窗格',
            icon: 'close' as Glyph,
            shortcut: '⌘W',
            run: () => w.studio.closeFocusedPane(),
          },
        ]
      : []),
    {
      id: 'recent-tab',
      group: gStudio,
      label: t('palette.cmd.recentTab'),
      keywords: 'recent tab switch mru 最近 标签 切换',
      icon: 'studio',
      shortcut: '⌘⌥M',
      run: () => {
        w.view.set('Studio');
        w.studio.toggleRecentTab();
      },
    },
    {
      id: 'save-workspace-template',
      group: gStudio,
      label: t('palette.cmd.saveTemplate'),
      keywords: 'save workspace template named layout 保存 命名 工作区 模板 布局',
      icon: 'bookmark',
      shortcut: '⌘⇧S',
      run: () => {
        w.view.set('Studio');
        w.dispatchCommand('save-template');
      },
    },
    ...templates.flatMap((tpl) => [
      {
        id: 'restore-template-' + tpl.id,
        group: gTemplates,
        label: t('palette.cmd.restoreTemplate', { name: tpl.name }),
        keywords: `restore workspace template ${tpl.name} 恢复 命名 工作区 模板`,
        icon: 'studio' as Glyph,
        run: () => {
          w.view.set('Studio');
          void w.studio.restoreWorkspaceTemplate(tpl.id).catch(w.studio.fail);
        },
      },
      {
        id: 'delete-template-' + tpl.id,
        group: gTemplates,
        label: t('palette.cmd.deleteTemplate', { name: tpl.name }),
        keywords: `delete remove workspace template ${tpl.name} 删除 工作区 模板`,
        icon: 'trash' as Glyph,
        run: () => void w.studio.deleteWorkspaceTemplate(tpl.id).catch(w.studio.fail),
      },
    ]),
    {
      id: 'layout-1',
      group: gStudio,
      label: t('palette.cmd.layout1'),
      keywords: 'single layout 1 单窗 布局',
      icon: 'studio',
      shortcut: '⌘1',
      run: () => {
        w.view.set('Studio');
        w.studio.arrange(1);
      },
    },
    {
      id: 'layout-2',
      group: gStudio,
      label: t('palette.cmd.layout2'),
      keywords: 'split layout 2 分屏 布局',
      icon: 'columns',
      shortcut: '⌘2',
      run: () => {
        w.view.set('Studio');
        w.studio.arrange(2);
      },
    },
    {
      id: 'layout-4',
      group: gStudio,
      label: t('palette.cmd.layout4'),
      keywords: 'grid layout 4 四宫格 布局',
      icon: 'grid',
      shortcut: '⌘4',
      run: () => {
        w.view.set('Studio');
        w.studio.arrange(4);
      },
    },
    {
      id: 'pin-project',
      group: gSsh,
      label: t('palette.cmd.pinProject'),
      keywords: 'pin project workspace folder 添加 固定 项目 目录',
      icon: 'folderPlus',
      run: () => {
        w.view.set('Studio');
        w.dispatchCommand('new-pin');
      },
    },
    {
      id: 'add-ssh-host',
      group: gSsh,
      label: t('palette.cmd.addSshHost'),
      keywords: 'ssh host sftp remote channel 添加 主机 远端 通道',
      icon: 'server',
      run: () => {
        w.view.set('Studio');
        w.dispatchCommand('new-ssh');
      },
    },
    {
      id: 'toggle-sidebar',
      group: gView,
      label: t('palette.cmd.toggleSidebar'),
      keywords: 'toggle sidebar left 侧边栏 显示 隐藏',
      icon: 'studio',
      shortcut: '⌘B',
      run: () => w.sidebarVisible.set(!w.sidebarVisible()),
    },
    {
      id: 'toggle-inspector',
      group: gView,
      label: t('palette.cmd.toggleInspector'),
      keywords: 'toggle inspector right files git 检查器 显示 隐藏',
      icon: 'panelRight',
      shortcut: '⌘I',
      run: () => {
        w.view.set('Studio');
        w.toggleInspector();
      },
    },
    {
      id: 'open-monitor',
      group: gView,
      label: t('palette.cmd.openMonitor'),
      keywords: 'open system monitor cpu memory disk network top processes 打开 资源 监控 面板 系统',
      icon: 'activity',
      run: () => w.openInspectorTab('Monitor'),
    },
    {
      id: 'open-notifications',
      group: gView,
      label: t('palette.cmd.openNotifications'),
      keywords: 'open notifications notices alerts cross-pane 查看 跨窗格 通知 中心 告警',
      icon: 'bell',
      run: () => w.openInspectorTab('Recipes'),
    },
    {
      id: 'switch-app-mode',
      group: gView,
      label: t('palette.cmd.switchAppMode'),
      keywords: 'terminal ai workbench mode switch 终端 工作台 切换',
      icon: 'terminal',
      shortcut: '⌘⇧E',
      run: () => w.toggleAppMode(),
    },
    {
      id: 'switch-studio',
      group: gView,
      label: t('palette.cmd.switchStudio'),
      keywords: 'studio workspace 工作台 切换',
      icon: 'studio',
      run: () => {
        w.setAppMode('ai');
        w.setAiView('Studio');
      },
    },
    {
      id: 'switch-bot',
      group: gView,
      label: t('palette.cmd.switchBot'),
      keywords: 'bot assistant chat 助手 切换',
      icon: 'bot',
      run: () => {
        w.setAppMode('ai');
        w.setAiView('Bot');
      },
    },
    {
      id: 'toggle-terminal-assistant',
      group: gView,
      label: t('termAssistant.toggleCmd'),
      keywords: 'terminal assistant bot sidebar 终端 助手 侧栏',
      icon: 'panelRight',
      shortcut: '⌘J',
      run: () => {
        w.setAppMode('terminal');
        w.toggleTerminalAssistant();
      },
    },
    {
      id: 'mission-board',
      group: gStudio,
      label: t('palette.cmd.missionBoard'),
      keywords: 'mission board multi agent dag worktree parallel 任务 看板 编排 并行',
      icon: 'target',
      shortcut: '⌘⇧M',
      run: () => w.toggleMissionBoard(),
    },
    {
      id: 'global-search',
      group: gView,
      label: t('palette.cmd.globalSearch'),
      keywords: 'global search find full-text fts5 sessions bots 全局 搜索 全文',
      icon: 'search',
      shortcut: '⌘⇧F',
      run: () => w.globalSearchOpen.set(true),
    },
    {
      id: 'open-settings',
      group: gView,
      label: t('palette.cmd.openSettings'),
      keywords: 'settings preferences providers 设置 配置 供应商',
      icon: 'settings',
      shortcut: '⌘,',
      run: () => w.openSettings(),
    },
    {
      id: 'new-bot',
      group: gBot,
      label: t('palette.cmd.newBot'),
      keywords: 'new bot create assistant 新建 助手',
      icon: 'plus',
      run: () => {
        w.view.set('Bot');
        w.dispatchCommand('new-bot');
      },
    },
    {
      id: 'switch-model',
      group: gBot,
      label: t('palette.cmd.switchModel'),
      keywords: 'switch bot model provider 切换 模型',
      icon: 'sparkles',
      shortcut: '⌘K',
      run: () => {
        w.view.set('Bot');
        w.dispatchCommand('switch-model');
      },
    },
    {
      id: 'toggle-theme',
      group: gAppear,
      label: t('palette.cmd.toggleTheme'),
      keywords: 'theme dark light appearance 深色 浅色 外观 主题',
      icon: scheme() === 'light' ? 'moon' : 'sun',
      run: () => appearance(scheme() === 'light' ? 'dark' : 'light'),
    },
    {
      id: 'toggle-locale',
      group: gAppear,
      label: t('palette.cmd.toggleLocale'),
      keywords: 'language locale chinese english 语言 中文 英文',
      icon: 'globe',
      run: () => setAppLocale(appLocale() === 'zh-CN' ? 'en' : 'zh-CN'),
    },
  ];
}

function buildModelItems(w: Workspace): HudItem[] {
  const bot = w.selected();
  const botItems: HudItem[] = w.bots().map((b) => ({
    id: 'bot:' + b.spec().id,
    group: t('bot.groupBots'),
    label: b.spec().name,
    keywords: b.spec().name + ' ' + b.spec().workspace_dir,
    icon: 'bot',
    run: () => void w.run(() => w.select(b)),
  }));
  const modelItems: HudItem[] =
    bot?.spec().backend === 'acp'
      ? (bot.node()?.agents ?? []).map((agent) => ({
          id: 'agent:' + agent,
          group: t('bot.groupAgents'),
          label: agent,
          keywords: agent,
          icon: 'harness',
          run: () =>
            void w.run(async () => {
              const cur = w.selected();
              if (!cur || cur.running()) return;
              cur.resetSession();
              cur.spec.set({ ...cur.spec(), agent });
              await w.persist(cur);
            }),
        }))
      : w.choices.map((c, idx) => ({
          id: 'model:' + idx,
          group: c.provider.display_name,
          label: c.model,
          keywords: c.model + ' ' + c.provider.display_name,
          icon: 'sparkles',
          run: () =>
            void w.run(async () => {
              const cur = w.selected();
              if (!cur || cur.running()) return;
              await cur.choose(c);
            }),
        }));
  return [...botItems, ...modelItems];
}

/**
 * Raycast-style frosted glass floating HUD unifying:
 * - Command Palette (`⌘P`)
 * - Global Full-Text Search (`⌘⇧F`)
 * - Bot / Model / Agent Switcher (`⌘K`)
 */
export function CommandHud(props: { w: Workspace; mode: HudMode; close: () => void }) {
  const { w, close } = props;
  const mode = signal<HudMode>(props.mode);
  const query = signal('');
  const activeIdx = signal(0);
  const remoteHits = signal<SearchHit[]>([]);
  const searchLoading = signal(false);

  const runGlobalSearch = (q: string) => {
    const clean = q.trim();
    if (!clean) {
      remoteHits.set([]);
      return;
    }
    searchLoading.set(true);
    void w
      .requestLocal({ op: 'search.global', query: clean, limit: 25 })
      .then((r) => {
        if (r.op === 'search.results') remoteHits.set(r.hits);
      })
      .catch(() => {})
      .finally(() => searchLoading.set(false));
  };

  const localBotHits = (): SearchHit[] => {
    const q = query().trim().toLowerCase();
    if (!q) return [];
    const hits: SearchHit[] = [];
    for (const bot of w.bots()) {
      for (const m of bot.thread().messages) {
        const txt = textOf(m);
        if (txt.toLowerCase().includes(q) || bot.spec().name.toLowerCase().includes(q)) {
          hits.push({
            id: `local-bot-${bot.spec().id}-${m.id}`,
            kind: 'bot',
            title: `${bot.spec().name} · ${bot.thread().title || t('bot.newThread')}`,
            snippet: txt.slice(0, 140),
            target_id: bot.spec().id,
            updated_at_ms: m.created_at_ms,
            workspace: bot.spec().workspace_dir,
          });
          break;
        }
      }
    }
    return hits;
  };

  const combinedSearchHits = () => {
    const seen = new Set<string>();
    const out: SearchHit[] = [];
    for (const h of [...localBotHits(), ...remoteHits()]) {
      if (seen.has(h.id)) continue;
      seen.add(h.id);
      out.push(h);
    }
    return out;
  };

  const jumpToHit = (hit: SearchHit) => {
    close();
    if (hit.kind === 'bot') {
      w.setAppMode('ai');
      w.view.set('Bot');
      w.activeRoom.set(null);
      const b = w.bots().find((x) => x.spec().id === hit.target_id);
      if (b) void w.select(b);
    } else if (hit.kind === 'studio' || hit.kind === 'studio_session' || hit.kind === 'terminal') {
      w.setAppMode('ai');
      w.view.set('Studio');
      const pane = w.studio.panes().find((p) => p.id === (hit.target_id ?? hit.id));
      if (pane) w.studio.focus(pane);
    } else if (hit.kind === 'skill') {
      w.openSettings('Prompts & Skills');
    } else if (hit.kind === 'memory') {
      w.openSettings('Memory');
    }
  };

  const filteredItems = () => {
    const q = query().trim().toLowerCase();
    const list = mode() === 'models' ? buildModelItems(w) : buildCommandItems(w);
    if (!q) return list;
    return list.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q) ||
        (item.shortcut?.toLowerCase().includes(q) ?? false),
    );
  };

  const groupedItems = () => {
    const list = filteredItems();
    const groups: { name: string; items: { item: HudItem; index: number }[] }[] = [];
    const byName = new Map<string, { name: string; items: { item: HudItem; index: number }[] }>();
    list.forEach((item, index) => {
      let g = byName.get(item.group);
      if (!g) {
        g = { name: item.group, items: [] };
        byName.set(item.group, g);
        groups.push(g);
      }
      g.items.push({ item, index });
    });
    return groups;
  };

  const executeItem = (item?: HudItem) => {
    if (!item) return;
    close();
    item.run();
  };

  const submitCurrent = () => {
    if (mode() === 'search') {
      const first = combinedSearchHits()[0];
      if (first) jumpToHit(first);
    } else {
      executeItem(filteredItems()[activeIdx()] ?? filteredItems()[0]);
    }
  };

  const stops = [
    keymap.bind('escape', () => close()),
    keymap.bind('arrowdown', () => {
      const n = mode() === 'search' ? combinedSearchHits().length : filteredItems().length;
      if (n > 0) activeIdx.set((activeIdx() + 1) % n);
    }),
    keymap.bind('arrowup', () => {
      const n = mode() === 'search' ? combinedSearchHits().length : filteredItems().length;
      if (n > 0) activeIdx.set((activeIdx() - 1 + n) % n);
    }),
    keymap.bind('enter', submitCurrent),
  ];
  cleanup(() => {
    for (const stop of stops) stop();
  });

  const modalTestId = () =>
    mode() === 'search'
      ? 'global-search-modal'
      : mode() === 'models'
        ? 'model-switcher-hud'
        : 'global-command-palette';

  const inputTestId = () =>
    mode() === 'search'
      ? 'global-search-input'
      : mode() === 'models'
        ? 'model-switcher-input'
        : 'command-palette-input';

  const placeholderText = () =>
    mode() === 'search'
      ? t('globalSearch.placeholder')
      : mode() === 'models'
        ? t('bot.palettePlaceholder')
        : t('palette.placeholder');

  return (
    <ModalSurface
      variant="hud"
      testID={modalTestId()}
      maxWidth={mode() === 'search' ? 620 : 580}
      onClose={close}
    >
      {/* Top Raycast-style search input bar */}
      <View
        style={{
          ...row,
          height: 46,
          paddingHorizontal: 14,
          gap: 10,
          borderBottomWidth: 1,
          borderColor: colors().line,
        }}
      >
        <Icon
          name={mode() === 'models' ? 'sparkles' : 'search'}
          size={15}
          color={colors().secondary}
        />
        <Input
          testID={inputTestId()}
          autoFocus
          placeholder={placeholderText()}
          value={query()}
          onChange={(e) => {
            query.set(e.value);
            activeIdx.set(0);
            if (mode() === 'search') runGlobalSearch(e.value);
          }}
          onSubmit={submitCurrent}
          style={{
            flex: 1,
            height: 36,
            fontSize: fontScale().md,
            color: colors().ink,
            placeholderColor: colors().muted,
          }}
        />
        <Kbd text={mode() === 'search' ? '⌘⇧F' : mode() === 'models' ? '⌘K' : 'ESC'} />
      </View>

      {/* Results body */}
      <If
        when={mode() === 'search'}
        else={
          <Scroll style={{ maxHeight: 370 }} contentStyle={{ padding: 6, paddingBottom: 10, gap: 4 }}>
            <If
              when={filteredItems().length > 0}
              else={
                <View style={{ paddingVertical: 26, alignItems: 'center' }}>
                  <Text style={{ fontSize: fontScale().sm, color: colors().muted }}>
                    {t('palette.empty')}
                  </Text>
                </View>
              }
            >
              <Each of={groupedItems()} key={(g) => g.name}>
                {(group) => (
                  <View style={{ gap: 2 }}>
                    <Text
                      style={{
                        fontSize: 10.5,
                        fontWeight: 600,
                        color: colors().muted,
                        paddingHorizontal: 10,
                        paddingTop: 5,
                        paddingBottom: 2,
                      }}
                    >
                      {group().name}
                    </Text>
                    <Each of={group().items} key={(entry) => entry.item.id}>
                      {(entry) => {
                        const selected = () => entry().index === activeIdx();
                        return (
                          <View
                            testID={mode() === 'commands' ? 'cmd-' + entry().item.id : entry().item.id}
                            role="button"
                            accessibilityLabel={entry().item.label}
                            onPress={() => executeItem(entry().item)}
                            hoverStyle={{
                              backgroundColor: selected() ? colors().activeRow : colors().hover,
                            }}
                            style={{
                              ...row,
                              height: 32,
                              paddingHorizontal: 10,
                              borderRadius: radiusTokens().control,
                              borderCurve: 'continuous',
                              gap: 9,
                              backgroundColor: selected() ? colors().activeRow : 'transparent',
                              cursor: 'pointer',
                            }}
                          >
                            <Icon
                              name={entry().item.icon}
                              size={14}
                              color={selected() ? colors().ink : colors().secondary}
                            />
                            <Text
                              style={{
                                flex: 1,
                                fontSize: fontScale().base,
                                fontWeight: selected() ? 600 : 400,
                                color: colors().ink,
                                numberOfLines: 1,
                              }}
                            >
                              {entry().item.label}
                            </Text>
                            <If when={entry().item.shortcut}>
                              <View
                                testID={'cmd-key-' + entry().item.id}
                                style={{
                                  backgroundColor: colors().hover,
                                  borderWidth: 1,
                                  borderColor: colors().line,
                                  borderRadius: 5,
                                  paddingHorizontal: 6,
                                  paddingVertical: 1.5,
                                }}
                              >
                                <Text
                                  style={{
                                    fontFamily: monoFont(),
                                    fontSize: 10.5,
                                    color: colors().secondary,
                                  }}
                                >
                                  {entry().item.shortcut}
                                </Text>
                              </View>
                            </If>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                )}
              </Each>
            </If>
          </Scroll>
        }
      >
        <Scroll style={{ maxHeight: 400 }} contentStyle={{ padding: 8, gap: 4 }}>
          <If
            when={combinedSearchHits().length > 0}
            else={
              <View style={{ paddingVertical: 28, alignItems: 'center' }}>
                <Text style={{ fontSize: fontScale().sm, color: colors().muted }}>
                  {searchLoading() ? t('common.loading') : t('globalSearch.empty')}
                </Text>
              </View>
            }
          >
            <Each of={combinedSearchHits()} key={(h) => h.id}>
              {(hit) => (
                <View
                  role="button"
                  testID={'search-hit-' + hit().id}
                  onPress={() => jumpToHit(hit())}
                  hoverStyle={{ backgroundColor: colors().hover }}
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    borderRadius: radiusTokens().control,
                    gap: 3,
                    cursor: 'pointer',
                  }}
                >
                  <View style={{ ...row, gap: 6 }}>
                    <Text
                      style={{
                        fontSize: 10,
                        fontWeight: 600,
                        color: colors().secondary,
                        backgroundColor: colors().subtle,
                        paddingHorizontal: 5,
                        paddingVertical: 1,
                        borderRadius: 4,
                      }}
                    >
                      {hit().kind.toUpperCase()}
                    </Text>
                    <Text
                      style={{
                        flex: 1,
                        fontSize: fontScale().base,
                        fontWeight: 600,
                        color: colors().ink,
                        numberOfLines: 1,
                      }}
                    >
                      {hit().title}
                    </Text>
                  </View>
                  <Text style={{ fontSize: fontScale().sm, color: colors().secondary, numberOfLines: 2 }}>
                    {hit().snippet}
                  </Text>
                </View>
              )}
            </Each>
          </If>
        </Scroll>
      </If>
    </ModalSurface>
  );
}
