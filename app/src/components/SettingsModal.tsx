import { Overlay, Scroll, signal, Text, View } from 'nsh';
import { Input } from 'nsh/base';
import { colors } from '../theme';
import { t, type MessageKey } from '../i18n';
import {
  normalizeSettingsCategory,
  type SettingsCategory,
  type Workspace,
} from '../workspace';
import { Icon, type Glyph } from './icons';
import { Action, row } from './kit';
import { ChatAndStudioTab, GeneralTab } from '../settings/GeneralAndChatTab';
import { TerminalSettingsTab } from '../settings/TerminalSettingsTab';
import { AppearanceTab, KeybindingsTab } from '../settings/AppearanceAndKeysTab';
import { ProvidersMasterDetail } from '../settings/ProvidersMasterDetail';
import { NodesAndCliMasterDetail } from '../settings/NodesAndCliMasterDetail';
import { BrowserUseTab, ComputerUseTab, TokenSaverTab } from '../settings/EnginesTabs';
import {
  MemoryTab,
  PromptsAndSkillsTab,
  SearchAndCronTab,
} from '../settings/IntelligenceTabs';
import { ChannelsTab, VoiceTab } from '../settings/ChannelsAndVoiceTabs';
import { SecretsTab, NetworkTab, AccountTab, DataTab, AboutTab } from '../settings/SystemTabs';

type PageMeta = {
  id: SettingsCategory;
  group: 'core' | 'models' | 'engines' | 'intelligence' | 'system';
  icon: Glyph;
  labelKey: MessageKey;
  subKey: MessageKey;
  keywords: string;
  fullBleed?: boolean;
};

const PAGES: PageMeta[] = [
  // Group 1 · Core & Interface
  {
    id: 'General',
    group: 'core',
    icon: 'sliders',
    labelKey: 'settings.tab.general',
    subKey: 'settings.sub.general',
    keywords: 'general language chinese english tool model vision fallback keep awake monitor alert 通用 语言 辅助模型 视觉 防休眠 告警',
  },
  {
    id: 'Terminal',
    group: 'core',
    icon: 'terminal',
    labelKey: 'settings.tab.terminal',
    subKey: 'settings.sub.terminal',
    keywords: 'terminal congminal font ligatures cursor blink scrollback shell integration osc133 startup switcher 终端 字体 连字 光标 闪烁 回滚 命令块 启动 切换',
  },
  {
    id: 'Chat & Studio',
    group: 'core',
    icon: 'terminal',
    labelKey: 'settings.tab.chatStudio',
    subKey: 'settings.sub.chatStudio',
    keywords: 'chat studio send enter fold thinking tool expand copy select compact inflight steer follow-up shell cursor 对话 工作台 折叠思考 压缩 排队 插队 终端',
  },
  {
    id: 'Appearance',
    group: 'core',
    icon: 'palette',
    labelKey: 'settings.tab.appearance',
    subKey: 'settings.sub.appearance',
    keywords: 'appearance theme dark soft light tokyo night catppuccin nord gruvbox accent font size density width radius 外观 主题 配色 字体 密度 圆角 宽屏',
  },
  {
    id: 'Keybindings',
    group: 'core',
    icon: 'keyboard',
    labelKey: 'settings.tab.keybindings',
    subKey: 'settings.sub.keybindings',
    keywords: 'keybindings shortcuts hotkey record reset 快捷键 录制 绑定',
  },
  // Group 2 · Models & Node Extensions
  {
    id: 'Providers',
    group: 'models',
    icon: 'sparkles',
    labelKey: 'settings.tab.providers',
    subKey: 'settings.sub.providers',
    keywords: 'providers openai anthropic gemini grok deepseek openrouter ollama api key base url fallback probe ttft 模型 供应商 接口 密钥 回退 能力测试',
    fullBleed: true,
  },
  {
    id: 'Nodes & CLI',
    group: 'models',
    icon: 'cpu',
    labelKey: 'settings.tab.nodesCli',
    subKey: 'settings.sub.nodesCli',
    keywords: 'nodes ssh cli agent acp pi rpc mcp presets context7 github filesystem recipes pair allowed roots 节点 远程 主机 智能体 扩展 快捷指令 配对 目录',
    fullBleed: true,
  },
  // Group 3 · Token & Automation Engines
  {
    id: 'Token Saver',
    group: 'engines',
    icon: 'zap',
    labelKey: 'settings.tab.toksave',
    subKey: 'settings.sub.toksave',
    keywords: 'token saver toksave compress ansi dedup skeleton lockfile lazy schema prompt cache mcp-proxy preview lab 省流 压缩 去重 缓存 账本 实验室',
  },
  {
    id: 'BrowserUse',
    group: 'engines',
    icon: 'globe',
    labelKey: 'settings.tab.browser',
    subKey: 'settings.sub.browser',
    keywords: 'browseruse browser extension relay mv3 cdp headless localhost port 3000 5173 webp snapshot 浏览器 自动化 扩展 桥接 端口 快照',
  },
  {
    id: 'ComputerUse',
    group: 'engines',
    icon: 'shield',
    labelKey: 'settings.tab.computer',
    subKey: 'settings.sub.computer',
    keywords: 'computeruse desktop accessibility ax screen recording privacy doctor approved apps allowlist audit log 桌面 控制 辅助功能 录屏 权限 白名单 审计',
  },
  // Group 4 · Intelligence
  {
    id: 'Prompts & Skills',
    group: 'intelligence',
    icon: 'layers',
    labelKey: 'settings.tab.skills',
    subKey: 'settings.sub.skills',
    keywords: 'prompts skills skill.md claude codex project personal template 提示词 技能 模板',
  },
  {
    id: 'Memory',
    group: 'intelligence',
    icon: 'database',
    labelKey: 'settings.tab.memory',
    subKey: 'settings.sub.memory',
    keywords: 'memory fts5 sqlite long-term auto inject 长期记忆 记忆 检索',
  },
  {
    id: 'Search & Cron',
    group: 'intelligence',
    icon: 'clock',
    labelKey: 'settings.tab.searchCron',
    subKey: 'settings.sub.searchCron',
    keywords: 'search duckduckgo brave tavily searxng cron schedule routine 联网搜索 定时任务 调度',
  },
  {
    id: 'Channels',
    group: 'intelligence',
    icon: 'radio',
    labelKey: 'settings.tab.channels',
    subKey: 'settings.sub.channels',
    keywords: 'channels telegram discord feishu webhook im bot notify 外部 消息 通道 飞书',
  },
  {
    id: 'Voice',
    group: 'intelligence',
    icon: 'volume2',
    labelKey: 'settings.tab.voice',
    subKey: 'settings.sub.voice',
    keywords: 'voice stt tts whisper speech audio dictate read aloud 语音 听写 朗读',
  },
  // Group 5 · System & Account
  {
    id: 'Secrets',
    group: 'system',
    icon: 'lock',
    labelKey: 'settings.tab.secrets',
    subKey: 'settings.sub.secrets',
    keywords: 'vault key github brave tavily openai 密钥 保险箱',
  },
  {
    id: 'Network',
    group: 'system',
    icon: 'globe',
    labelKey: 'settings.tab.network',
    subKey: 'settings.sub.network',
    keywords: 'proxy http socks5 no_proxy ping latency 代理 网络 诊断',
  },
  {
    id: 'Account',
    group: 'system',
    icon: 'users',
    labelKey: 'settings.tab.account',
    subKey: 'settings.sub.account',
    keywords: 'team hub login register admin quota 账户 账号 登录 注册 云端 团队 配额',
  },
  {
    id: 'Data & Backup',
    group: 'system',
    icon: 'archive',
    labelKey: 'settings.tab.data',
    subKey: 'settings.sub.data',
    keywords: 'export import backup reset json 导出 导入 备份 数据 重置',
  },
  {
    id: 'About',
    group: 'system',
    icon: 'negiko',
    labelKey: 'settings.tab.about',
    subKey: 'settings.sub.about',
    keywords: 'version diagnostics license gpl 关于 版本 诊断',
  },
];

const GROUPS: { id: PageMeta['group']; titleKey: MessageKey }[] = [
  { id: 'core', titleKey: 'settings.group.core' },
  { id: 'models', titleKey: 'settings.group.models' },
  { id: 'engines', titleKey: 'settings.group.engines' },
  { id: 'intelligence', titleKey: 'settings.group.intelligence' },
  { id: 'system', titleKey: 'settings.group.system' },
];

export function SettingsModal(props: { w: Workspace }) {
  const { w } = props;
  const initialTab = normalizeSettingsCategory(w.settings() ?? 'General');
  const tab = signal<SettingsCategory>(initialTab);
  const search = signal('');
  const compact = signal(false);

  queueMicrotask(() => {
    void w.refreshTokenSavings();
    void w.loadV7Settings();
  });

  const close = () => {
    w.notice.set('');
    w.settings.set(null);
  };

  const selectPage = (id: SettingsCategory) => {
    tab.set(id);
    w.notice.set('');
  };

  const filteredPages = () => {
    const q = search().trim().toLowerCase();
    if (!q) return PAGES;
    return PAGES.filter(
      (p) =>
        t(p.labelKey).toLowerCase().includes(q) ||
        t(p.subKey).toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        p.keywords.toLowerCase().includes(q),
    );
  };

  const activeMeta = () => PAGES.find((p) => p.id === tab()) ?? PAGES[0];

  return (
    <Overlay
      onCancel={close}
      style={{
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        backgroundColor: '#00000088',
        backdropFilter: 'blur(8px)',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <View
        testID="settings-modal"
        onLayout={(e) => compact.set(e.bounds.size.width < 680)}
        style={{
          width: '96%',
          maxWidth: 1020,
          height: '92%',
          maxHeight: 820,
          borderRadius: 14,
          borderCurve: 'continuous',
          backgroundColor: colors().canvas,
          borderWidth: 1,
          borderColor: colors().lineStrong,
          boxShadow: colors().shadowLg,
          overflow: 'hidden',
          flexDirection: compact() ? 'column' : 'row',
        }}
      >
        {/* Left Navigation Rail (width: 228) */}
        <If
          when={!compact()}
          else={
            <Scroll
              horizontal
              style={{
                flexShrink: 0,
                height: 46,
                backgroundColor: colors().sidebar,
                borderBottomWidth: 1,
                borderColor: colors().line,
              }}
              contentStyle={{ ...row, paddingHorizontal: 10, gap: 4, height: 46 }}
            >
              <Each of={filteredPages()} key={(p) => p.id}>
                {(page) => {
                  const active = () => tab() === page().id;
                  return (
                    <View
                      role="button"
                      testID={page().id}
                      accessibilityLabel={t(page().labelKey)}
                      onPress={() => selectPage(page().id)}
                      style={{
                        ...row,
                        height: 30,
                        paddingHorizontal: 10,
                        gap: 6,
                        borderRadius: 7,
                        backgroundColor: active() ? colors().activeRow : 'transparent',
                        cursor: 'pointer',
                      }}
                    >
                      <Icon
                        name={page().icon}
                        size={13}
                        color={active() ? colors().jade : colors().secondary}
                      />
                      <Text
                        style={{
                          fontSize: 12,
                          fontWeight: active() ? 600 : 500,
                          color: active() ? colors().ink : colors().secondary,
                        }}
                      >
                        {t(page().labelKey)}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </Scroll>
          }
        >
          <View
            testID="settings-sidebar"
            style={{
              width: 228,
              backgroundColor: colors().sidebar,
              borderRightWidth: 1,
              borderColor: colors().line,
              padding: 8,
              gap: 6,
            }}
          >
            <View style={{ ...row, paddingHorizontal: 6, paddingTop: 2 }}>
              <Text
                style={{
                  fontSize: 14,
                  fontWeight: 700,
                  color: colors().ink,
                  flex: 1,
                  fontSmoothing: 'antialiased',
                }}
              >
                {t('settings.title')}
              </Text>
            </View>

            {/* Top Search Input across settings */}
            <View
              focusWithinStyle={{ borderColor: colors().focusRing }}
              style={{
                ...row,
                height: 32,
                paddingHorizontal: 9,
                gap: 6,
                borderRadius: 8,
                borderCurve: 'continuous',
                backgroundColor: colors().subtle,
                borderWidth: 1,
                borderColor: colors().line,
              }}
            >
              <Icon name="search" size={13} color={colors().muted} />
              <Input
                testID="settings-search-input"
                placeholder={t('settings.searchPlaceholder')}
                value={search()}
                onChange={(e) => search.set(e.value)}
                onSubmit={() => {
                  const first = filteredPages()[0];
                  if (first) selectPage(first.id);
                }}
                style={{
                  flex: 1,
                  height: 28,
                  fontSize: 12,
                  color: colors().ink,
                  placeholderColor: colors().muted,
                }}
              />
              <If when={search()}>
                <View
                  role="button"
                  onPress={() => search.set('')}
                  style={{ cursor: 'pointer', padding: 2 }}
                >
                  <Icon name="close" size={11} color={colors().muted} />
                </View>
              </If>
            </View>

            {/* Settings groups */}
            <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ gap: 4, paddingBottom: 4 }}>
              <If
                when={filteredPages().length > 0}
                else={
                  <Text style={{ fontSize: 12, color: colors().muted, padding: 8 }}>
                    {t('settings.searchEmpty')}
                  </Text>
                }
              >
                <Each of={GROUPS} key={(g) => g.id}>
                  {(grp) => {
                    const groupPages = () =>
                      filteredPages().filter((p) => p.group === grp().id);
                    return (
                      <If when={groupPages().length > 0}>
                        <View style={{ gap: 1 }}>
                          <Text
                            style={{
                              fontSize: 10.5,
                              fontWeight: 700,
                              color: colors().muted,
                              letterSpacing: 0.3,
                              paddingHorizontal: 8,
                              paddingVertical: 1,
                            }}
                          >
                            {t(grp().titleKey)}
                          </Text>
                          <Each of={groupPages()} key={(p) => p.id}>
                            {(page) => {
                              const active = () => tab() === page().id;
                              return (
                                <View
                                  role="button"
                                  testID={page().id}
                                  accessibilityLabel={t(page().labelKey)}
                                  onPress={() => selectPage(page().id)}
                                  hoverStyle={{
                                    backgroundColor: active()
                                      ? colors().activeRow
                                      : colors().hover,
                                  }}
                                  style={{
                                    ...row,
                                    height: 26,
                                    paddingHorizontal: 8,
                                    gap: 7,
                                    borderRadius: 6,
                                    borderCurve: 'continuous',
                                    backgroundColor: active()
                                      ? colors().activeRow
                                      : 'transparent',
                                    cursor: 'pointer',
                                    transitionProperty: 'colors',
                                    transitionDuration: 120,
                                  }}
                                >
                                  <Icon
                                    name={page().icon}
                                    size={13.5}
                                    color={active() ? colors().jade : colors().secondary}
                                  />
                                  <Text
                                    style={{
                                      flex: 1,
                                      fontSize: 12.5,
                                      fontWeight: active() ? 600 : 500,
                                      color: active() ? colors().ink : colors().secondary,
                                      numberOfLines: 1,
                                      fontSmoothing: 'antialiased',
                                    }}
                                  >
                                    {t(page().labelKey)}
                                  </Text>
                                </View>
                              );
                            }}
                          </Each>
                        </View>
                      </If>
                    );
                  }}
                </Each>
              </If>
            </Scroll>
          </View>
        </If>

        {/* Right Content Stage */}
        <View style={{ flex: 1, minWidth: 0, minHeight: 0, backgroundColor: colors().canvas }}>
          <View
            style={{
              ...row,
              minHeight: 48,
              paddingHorizontal: 20,
              paddingVertical: 10,
              borderBottomWidth: 1,
              borderColor: colors().line,
              gap: 10,
            }}
          >
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text
                style={{
                  fontSize: 15,
                  fontWeight: 700,
                  color: colors().ink,
                  fontSmoothing: 'antialiased',
                }}
              >
                {t(activeMeta().labelKey)}
              </Text>
              <Text style={{ fontSize: 11.5, color: colors().muted, numberOfLines: 1 }}>
                {t(activeMeta().subKey)}
              </Text>
            </View>
            <Action
              size="xs"
              compact
              icon="close"
              id="Close"
              text={t('common.close')}
              on={close}
            />
          </View>

          <If when={w.notice()}>
            <View
              style={{
                ...row,
                marginHorizontal: 20,
                marginTop: 10,
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderRadius: 9,
                backgroundColor: colors().dangerSoft,
                borderWidth: 1,
                borderColor: colors().danger,
                gap: 8,
              }}
            >
              <Text style={{ flex: 1, fontSize: 12.5, color: colors().danger }}>{w.notice()}</Text>
              <Action
                size="xs"
                id="Dismiss"
                text={t('common.dismiss')}
                on={() => w.notice.set('')}
              />
            </View>
          </If>

          <If
            when={activeMeta().fullBleed}
            else={
              <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ padding: 18, gap: 14 }}>
                <If when={tab() === 'General'}>
                  <GeneralTab w={w} />
                </If>
                <If when={tab() === 'Terminal'}>
                  <TerminalSettingsTab w={w} />
                </If>
                <If when={tab() === 'Chat & Studio'}>
                  <ChatAndStudioTab w={w} />
                </If>
                <If when={tab() === 'Appearance'}>
                  <AppearanceTab w={w} />
                </If>
                <If when={tab() === 'Keybindings'}>
                  <KeybindingsTab w={w} />
                </If>
                <If when={tab() === 'Token Saver'}>
                  <TokenSaverTab w={w} />
                </If>
                <If when={tab() === 'BrowserUse'}>
                  <BrowserUseTab w={w} />
                </If>
                <If when={tab() === 'ComputerUse'}>
                  <ComputerUseTab w={w} />
                </If>
                <If when={tab() === 'Prompts & Skills'}>
                  <PromptsAndSkillsTab w={w} />
                </If>
                <If when={tab() === 'Memory'}>
                  <MemoryTab w={w} />
                </If>
                <If when={tab() === 'Search & Cron'}>
                  <SearchAndCronTab w={w} />
                </If>
                <If when={tab() === 'Channels'}>
                  <ChannelsTab w={w} />
                </If>
                <If when={tab() === 'Voice'}>
                  <VoiceTab w={w} />
                </If>
                <If when={tab() === 'Secrets'}>
                  <SecretsTab w={w} />
                </If>
                <If when={tab() === 'Network'}>
                  <NetworkTab w={w} />
                </If>
                <If when={tab() === 'Account'}>
                  <AccountTab w={w} />
                </If>
                <If when={tab() === 'Data & Backup'}>
                  <DataTab w={w} />
                </If>
                <If when={tab() === 'About'}>
                  <AboutTab w={w} />
                </If>
              </Scroll>
            }
          >
            <View style={{ flex: 1, minHeight: 0, padding: 16 }}>
              <If when={tab() === 'Providers'}>
                <ProvidersMasterDetail w={w} />
              </If>
              <If when={tab() === 'Nodes & CLI'}>
                <NodesAndCliMasterDetail w={w} />
              </If>
            </View>
          </If>
        </View>
      </View>
    </Overlay>
  );
}
