import { cleanup, keymap, Overlay, signal, Scroll, Text, View } from 'nsh';
import { Input } from 'nsh/base';
import { Icon, type Glyph } from './icons';
import { appearance, colors, scheme } from '../theme';
import { appLocale, setAppLocale, t } from '../i18n';
import { row } from './kit';
import type { Workspace } from '../workspace';

type PaletteItem = {
  id: string;
  group: string;
  label: string;
  keywords: string;
  icon: Glyph;
  shortcut?: string;
  run: () => void;
};

export function CommandPalette(props: { w: Workspace; close: () => void }) {
  const { w, close } = props;
  const query = signal('');
  const activeIdx = signal(0);

  const allItems = (): PaletteItem[] => {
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
              run: () => {
                w.studio.closeFocusedPane();
              },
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
          run: () => {
            void w.studio.deleteWorkspaceTemplate(tpl.id).catch(w.studio.fail);
          },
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
        id: 'quick-chat',
        group: gView,
        label: t('palette.cmd.quickChat'),
        keywords: 'quick chat spotlight alt space 快捷 提问 浮窗',
        icon: 'sparkles',
        shortcut: '⌥Space',
        run: () => w.quickChatOpen.set(true),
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
  };

  const filtered = () => {
    const q = query().trim().toLowerCase();
    const list = allItems();
    if (!q) return list;
    return list.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q) ||
        (item.shortcut?.toLowerCase().includes(q) ?? false),
    );
  };

  const grouped = () => {
    const list = filtered();
    const groups: { name: string; items: { item: PaletteItem; index: number }[] }[] = [];
    const byName = new Map<string, { name: string; items: { item: PaletteItem; index: number }[] }>();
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

  const execute = (item?: PaletteItem) => {
    if (!item) return;
    close();
    item.run();
  };

  const stops = [
    keymap.bind('escape', () => close()),
    keymap.bind('arrowdown', () => {
      const n = filtered().length;
      if (n > 0) activeIdx.set((activeIdx() + 1) % n);
    }),
    keymap.bind('arrowup', () => {
      const n = filtered().length;
      if (n > 0) activeIdx.set((activeIdx() - 1 + n) % n);
    }),
    keymap.bind('enter', () => execute(filtered()[activeIdx()] ?? filtered()[0])),
  ];
  cleanup(() => {
    for (const stop of stops) stop();
  });

  return (
    <Overlay
      onCancel={close}
      style={{
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        backgroundColor: '#00000072',
        backdropFilter: 'blur(6px)',
        alignItems: 'center',
        justifyContent: 'flex-start',
        paddingTop: 68,
        paddingHorizontal: 20,
      }}
    >
      <View
        onPress={close}
        style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 }}
      />
      <View
        testID="global-command-palette"
        style={{
          width: 560,
          maxWidth: '100%',
          maxHeight: '72%',
          backgroundColor: colors().card,
          borderWidth: 1,
          borderColor: colors().lineStrong,
          borderRadius: 12,
          borderCurve: 'continuous',
          boxShadow: colors().shadowLg,
          overflow: 'hidden',
        }}
      >
        <View
          style={{
            ...row,
            height: 44,
            paddingHorizontal: 14,
            gap: 10,
            borderBottomWidth: 1,
            borderColor: colors().line,
          }}
        >
          <Icon name="search" size={15} color={colors().secondary} />
          <Input
            testID="command-palette-input"
            autoFocus
            placeholder={t('palette.placeholder')}
            value={query()}
            onChange={(e) => {
              query.set(e.value);
              activeIdx.set(0);
            }}
            onSubmit={() => execute(filtered()[activeIdx()] ?? filtered()[0])}
            style={{
              flex: 1,
              height: 36,
              fontSize: 13.5,
              color: colors().ink,
              placeholderColor: colors().muted,
            }}
          />
          <View
            style={{
              backgroundColor: colors().subtle,
              borderWidth: 1,
              borderColor: colors().line,
              borderRadius: 5,
              paddingHorizontal: 6,
              paddingVertical: 2,
            }}
          >
            <Text style={{ fontFamily: 'monospace', fontSize: 10.5, color: colors().muted }}>
              ESC
            </Text>
          </View>
        </View>

        <Scroll style={{ maxHeight: 360 }} contentStyle={{ padding: 6, paddingBottom: 10, gap: 4 }}>
          <If
            when={filtered().length > 0}
            else={
              <View style={{ paddingVertical: 24, alignItems: 'center' }}>
                <Text style={{ fontSize: 12.5, color: colors().muted }}>{t('palette.empty')}</Text>
              </View>
            }
          >
            <Each of={grouped()} key={(g) => g.name}>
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
                          testID={'cmd-' + entry().item.id}
                          role="button"
                          accessibilityLabel={entry().item.label}
                          onPress={() => execute(entry().item)}
                          hoverStyle={{
                            backgroundColor: selected() ? colors().activeRow : colors().hover,
                          }}
                          style={{
                            ...row,
                            height: 32,
                            paddingHorizontal: 10,
                            borderRadius: 7,
                            borderCurve: 'continuous',
                            gap: 9,
                            backgroundColor: selected() ? colors().activeRow : 'transparent',
                            cursor: 'pointer',
                          }}
                        >
                          <Icon
                            name={entry().item.icon}
                            size={14}
                            color={selected() ? colors().jade : colors().secondary}
                          />
                          <Text
                            style={{
                              flex: 1,
                              fontSize: 13,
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
                                backgroundColor: '#FFFFFF0A',
                                borderWidth: 1,
                                borderColor: colors().line,
                                borderRadius: 5,
                                paddingHorizontal: 6,
                                paddingVertical: 1.5,
                              }}
                            >
                              <Text
                                style={{
                                  fontFamily: 'monospace',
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
      </View>
    </Overlay>
  );
}
