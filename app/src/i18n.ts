import { signal, Storage } from 'nsh';
import { setLocale } from 'nsh/i18n';
import type { Policy, Provider, Scope } from './types';

export type AppLocale = 'zh-CN' | 'en';

export const appLocale = signal<AppLocale>('zh-CN');

function syncNativeLocale(next: AppLocale) {
  try {
    setLocale(next);
  } catch {
    /* nsh/i18n locale sync is best-effort in headless or older runtimes. */
  }
}

export function setAppLocale(next: AppLocale) {
  appLocale.set(next);
  syncNativeLocale(next);
  void Storage.setItem('negiko.locale', next);
}

export async function initLocale() {
  syncNativeLocale(appLocale());
  const saved = await Storage.getItem('negiko.locale');
  if (saved === 'en' || saved === 'zh-CN') {
    appLocale.set(saved);
    syncNativeLocale(saved);
  }
}

const zhCN = {
  // Common
  'common.close': '关闭',
  'common.dismiss': '关闭',
  'common.dismissToast': '关闭通知',
  'common.cancel': '取消',
  'common.save': '保存',
  'common.refresh': '刷新',
  'common.remove': '移除',
  'common.delete': '删除',
  'common.edit': '编辑',
  'common.copy': '复制',
  'common.online': '在线',
  'common.connecting': '连接中',
  'common.offline': '离线',
  'common.unlimited': '不限',
  'common.auto': '自动',
  'common.loading': '加载中…',

  // Chrome & Navigation
  'nav.bot': 'Bot',
  'nav.studio': '工作台',
  'nav.settings': '设置',
  'nav.local': '本机',
  'nav.cloud': '云端',
  'nav.disconnectRemote': '断开远控',
  'nav.machines': '设备列表',
  'nav.machinesOnline': '%{count} 台在线',

  // Theme & Language
  'settings.title': '设置',
  'settings.language': '界面语言',
  'settings.appearance': '外观主题',
  'theme.dark': '深色',
  'theme.light': '浅色',
  'theme.system': '跟随系统',

  // Settings Tabs
  'settings.tab.account': '云端账号',
  'settings.tab.providers': '模型供应商',
  'settings.tab.nodes': '节点与目录授权',
  'settings.tab.definitions': 'CLI、快捷命令与 MCP',
  'settings.tab.admin': '管理员配额',

  // Account tab
  'account.section': '多人云端网关',
  'account.hubUrl': '服务器地址 (Hub URL)',
  'account.username': '用户名',
  'account.password': '密码',
  'account.signIn': '登录',
  'account.register': '注册',
  'account.firstAdminHint': '新部署的 Hub 首个注册账号将自动成为管理员。',
  'account.dailyQuota': '每日 Token 配额：%{quota}',
  'account.refreshHub': '刷新状态',
  'account.signOut': '退出登录',

  // Providers tab
  'providers.library': '已配置模型库',
  'providers.signInHint': '登录云端账号后即可添加个人模型供应商。',
  'providers.addHeader': '新建供应商',
  'providers.editHeader': '编辑供应商',
  'providers.quickPresets': '一键预设模板',
  'providers.preset.ollama': 'Ollama 本地',
  'providers.scope.local': '本机私有',
  'providers.scope.personal': '云端个人',
  'providers.scope.shared': '全服共享',
  'providers.scopeHint.local': '仅保存在本机 providers.toml，密钥不上传',
  'providers.scopeHint.personal': '仅当前云端账号私享',
  'providers.scopeHint.shared': '当前 Hub 所有成员共享使用',
  'providers.protocol.openai_responses': 'Responses 接口',
  'providers.protocol.openai_completions': 'Completions 对话',
  'providers.protocol.anthropic_messages': 'Anthropic Messages',
  'providers.useBearer': '使用 Bearer Token 鉴权（Anthropic 兼容中转常用）',
  'providers.name': '供应商名称',
  'providers.baseUrl': '接口地址 (Base URL)',
  'providers.apiKey': 'API 密钥',
  'providers.apiKeyEdit': 'API 密钥（留空则保留原密钥）',
  'providers.apiKeyLocal': 'API 密钥（本地模型服务可留空）',
  'providers.testAndFetch': '测试连接并拉取模型',
  'providers.models': '模型 ID（多个用英文逗号分隔）',
  'providers.save': '保存供应商',
  'providers.cancelEdit': '取消编辑',
  'providers.editBtn': '编辑',
  'providers.removeBtn': '删除',

  // Admin tab
  'admin.section': '用户每日 Token 配额',
  'admin.quotaField': '每日额度（留空为不限）',
  'admin.saveQuota': '保存配额',
  'admin.sharedHint': '共享模型池请在「模型供应商 → 全服共享」中配置。',

  // Nodes tab
  'nodes.pairedSection': '当前账号已绑定设备',
  'nodes.unpair': '解除绑定',
  'nodes.generateCode': '生成 6 位配对码',
  'nodes.copyCommand': '复制配对命令',
  'nodes.expiresHint': '将于 %{time} 过期，请仅在您自己的设备上输入此配对码。',
  'nodes.nativeHint': '请在桌面端应用或运行 negikod 命令行工具认领配对码并授权工作区目录。',
  'nodes.thisMachine': '本机节点 · %{name}',
  'nodes.policy.local_only': '仅限本机（断开远控）',
  'nodes.policy.prompt_high_risk': '高危操作需确认',
  'nodes.policy.full_trust': '完全信任远控',
  'nodes.policyHint': '「仅限本机」会立即切断远程访问；「完全信任远控」允许远程指令无需本机二次确认。',
  'nodes.hubDisabled': '已在 node.toml 中禁用云端 Hub 连接',
  'nodes.pairOrigin': '配对服务器地址',
  'nodes.claimCode': '6 位数字配对码',
  'nodes.connectMachine': '连接本机到云端',
  'nodes.forgetPairing': '清除本机配对',
  'nodes.allowedSection': '已授权工作区根目录',
  'nodes.removeRoot': '移除',
  'nodes.browseFolder': '浏览本地文件夹…',
  'nodes.absDir': '目录绝对路径',
  'nodes.allowWorkspace': '添加授权目录',

  // Definitions tab
  'defs.loadConfig': '刷新配置',
  'defs.tab.agents': 'CLI 智能体',
  'defs.tab.recipes': '快捷命令',
  'defs.tab.mcp': 'MCP 服务',
  'defs.chooseOnline': '请选择一台在线设备以加载其配置。',
  'defs.editItem': '编辑 %{id}',
  'defs.removeItem': '移除 %{id}',
  'defs.probeTools': '探测工具 %{id}',
  'defs.disabledTag': '已停用',
  'defs.toolsList': '已发现工具：%{tools}',
  'defs.toolsNone': '（无）',
  'defs.addAgent': '新建 CLI 智能体',
  'defs.editAgent': '编辑 CLI 智能体',
  'defs.addRecipe': '新建快捷命令',
  'defs.editRecipe': '编辑快捷命令',
  'defs.addMcp': '新建 MCP 服务',
  'defs.editMcp': '编辑 MCP 服务',
  'defs.id': '标识 ID',
  'defs.label': '显示名称',
  'defs.driver': '驱动协议',
  'defs.driver.acp': '标准 ACP',
  'defs.driver.pi_rpc': 'Pi 原生 RPC',
  'defs.mcpEnabled': '启用此 MCP 服务',
  'defs.transport.stdio': '本地进程 Stdio',
  'defs.transport.http': '远程 HTTP',
  'defs.command': '可执行命令',
  'defs.args': '启动参数 (JSON 数组)',
  'defs.env': '环境变量 (JSON 对象)',
  'defs.runInPty': '在交互终端 (PTY) 中运行',
  'defs.mcpUrl': '服务地址 (URL)',
  'defs.mcpHeaders': '请求头 (JSON 对象)',
  'defs.saveAgent': '保存智能体',
  'defs.saveRecipe': '保存快捷命令',
  'defs.saveMcp': '保存 MCP 服务',

  // BotView
  'bot.rosterTitle': '助手列表',
  'bot.newBot': '+ 新建 Bot',
  'bot.bots': '助手',
  'bot.searchPlaceholder': '搜索 Bot…',
  'bot.chooseModel': '选择模型',
  'bot.apiChooseModel': 'API · 选择模型',
  'bot.ready': '就绪',
  'bot.working': '运行中…',
  'bot.needsApproval': '待审批',
  'bot.newThread': '新话题',
  'bot.newTopicBtn': '+ 新建话题',
  'bot.switchTopic': '切换话题',
  'bot.deleteTopic': '删除话题 %{title}',
  'bot.clearContext': '清空上下文',
  'bot.editBot': '编辑 Bot',
  'bot.heroTitle': '今天想做点什么？',
  'bot.heroSubtitle': '为每个 Bot 分配专属工作区目录，并连接大模型 API 或本地 CLI 智能体。',
  'bot.createFirst': '创建第一个 Bot',
  'bot.connectHub': '连接云端 Hub',
  'bot.configureProviders': '配置模型供应商',
  'bot.workspaceTitle': '工作区浏览',
  'bot.paletteTitle': '切换 Bot 或模型',
  'bot.palettePlaceholder': '搜索 Bot、模型或 CLI 智能体…',
  'bot.groupBots': '助手',
  'bot.groupAgents': 'CLI 智能体',
  'bot.dispatchTitle': '派发任务到工作台',
  'bot.onlineMachines': '在线设备',
  'bot.noMachineOnline': '暂无在线设备，请先在设置中配对节点。',
  'bot.cliAgent': '选择 CLI 智能体',
  'bot.dispatchNote': '补充指令（可选）',
  'bot.sendToStudio': '发送到工作台',

  // BotEditor & Tune
  'editor.newBot': '新建 Bot',
  'editor.editBot': '编辑 Bot',
  'editor.name': '名称',
  'editor.badge': '角标缩写',
  'editor.avatar': '头像颜色',
  'editor.colorLabel': '颜色 %{c}',
  'editor.targetMachine': '运行设备与工作区',
  'editor.pairFirst': '请先在设置中配对一台在线设备。',
  'editor.autoFolder': '自动创建独立专属目录',
  'editor.browseLocal': '选择本地文件夹…',
  'editor.dedicatedWorkspace': '专属工作区目录',
  'editor.createSubfolder': '新建子目录',
  'editor.grantHint': '保存后将授权本机节点访问所选目录。',
  'editor.backend.api': '三大标准 API',
  'editor.backend.acp': 'CLI 智能体',
  'editor.systemPrompt': '系统提示词 (System Prompt)',
  'editor.systemPromptPlaceholder': '描述这个 Bot 的角色与工作方式…',
  'editor.enableWorkspaceTools': '启用工作区文件与命令工具',
  'editor.enableWebTools': '启用联网搜索与网页读取',
  'editor.autoProjectRules': '自动加载项目 AGENTS.md / CLAUDE.md 规则',
  'editor.enableMcpTools': '启用 MCP 扩展工具',
  'editor.reasoningEffort': '推理思考强度',
  'editor.effort.auto': '自动',
  'editor.effort.low': '低',
  'editor.effort.med': '中',
  'editor.effort.high': '高',
  'editor.temperature': '采样温度 · %{v}',
  'editor.temperatureLabel': '采样温度',
  'editor.thinkingBudget': '思考预算',
  'editor.maxTokens': '最大输出 Token',
  'editor.parseThink': '解析 <think> 标签',
  'editor.deleteBot': '删除 Bot',
  'editor.confirmDelete': '确认删除',
  'editor.saveBot': '保存 Bot',
  'editor.createBot': '创建 Bot',

  // Composer & Browser
  'composer.placeholder': '给 %{name} 发送消息…',
  'composer.attachFile': '添加文件',
  'composer.attachImage': '添加图片',
  'composer.pasteImage': '粘贴图片',
  'composer.attachFolder': '添加文件夹',
  'composer.mentionFile': '引用工作区文件',
  'composer.tuning': '参数与工具开关',
  'composer.applyTuning': '应用修改',
  'composer.send': '发送',
  'composer.stop': '停止',
  'composer.gitStatus': 'Git 状态',
  'composer.filterFiles': '筛选文件…',

  // StreamMessage
  'msg.assistant': '助手',
  'msg.thinking': '思考中',
  'msg.reasoning': '思考过程',
  'msg.waiting': '等待回复…',
  'msg.copyCode': '复制代码',
  'msg.editResend': '编辑并重发',
  'msg.regenerate': '重新生成',
  'msg.sendToStudio': '派发到工作台',
  'msg.usageStats': '输入 %{in} / 输出 %{out} / 思考 %{think} tokens · %{sec} 秒',
  'msg.durationOnly': '%{sec} 秒',
  'msg.seconds': '%{sec} 秒',

  // Decisions
  'decision.allow_once': '允许一次',
  'decision.allow_session': '本会话允许',
  'decision.deny': '拒绝',

  // StudioView & Launch
  'studio.title': '工作台',
  'studio.sessions': '会话',
  'studio.layout.1': '单窗',
  'studio.layout.2': '分屏',
  'studio.layout.4': '四宫格',
  'studio.inspector': '检查器',
  'studio.startingSession': '正在启动会话…',
  'studio.openWorkspace': '打开一个项目会话',
  'studio.emptyHint': '在左侧选择项目启动 CLI 智能体或终端，或从 Bot 页面派发任务。',
  'studio.launchPin': '添加项目目录',
  'studio.launchAcp': '启动 CLI 智能体',
  'studio.launchPty': '新建终端',
  'studio.subsessionOf': '派生子会话 · %{title}',
  'studio.kindAcp': 'CLI 智能体',
  'studio.kindPty': '交互终端',
  'studio.localTag': '本机',
  'studio.isolateWorktree': '在独立 Git Worktree 中隔离运行',
  'studio.worktreeName': '工作树名称（可选）',
  'studio.worktreePlaceholder': '例如 feature-slug',
  'studio.shellPath': 'Shell 路径（留空使用默认）',
  'studio.subagentPrompt': '子任务指令（自动执行并向主会话汇报）',
  'studio.subagentPlaceholder': '留空则启动交互式子会话',
  'studio.starting': '启动中…',
  'studio.dispatchSubagent': '派发子智能体',
  'studio.startAgent': '启动智能体',
  'studio.pinProject': '添加项目',
  'studio.openTerminal': '打开终端',
  'studio.subsession': '+ 子会话',
  'studio.resume': '恢复',
  'studio.reopen': '重开',
  'studio.closePty': '关闭终端',
  'studio.closeAcp': '关闭智能体',
  'studio.renameSession': '重命名会话',
  'studio.saveTitle': '保存标题',
  'studio.cancelRename': '取消重命名',
  'studio.archivedHint': '已归档 · 点击重开将启动新会话',

  // SessionSidebar (P2 Project-Folder Tree)
  'sidebar.addAcp': '+ 智能体',
  'sidebar.addPty': '+ 终端',
  'sidebar.projects': '项目',
  'sidebar.backToPanes': '返回面板',
  'sidebar.pinWorkspace': '添加项目目录',
  'sidebar.unpinWorkspace': '取消固定项目',
  'sidebar.viewOptions': '视图与筛选选项',
  'sidebar.groupBy': '分组方式',
  'sidebar.groupProject': '按项目',
  'sidebar.groupTime': '按时间',
  'sidebar.statusFilter': '状态筛选',
  'sidebar.filterAll': '全部',
  'sidebar.filterActive': '仅运行中',
  'sidebar.noSessions': '暂无会话',
  'sidebar.quickApprove': '批准一次',
  'sidebar.completedCount': '%{count} 个已完成',
  'sidebar.launchInProject': '在 %{name} 中启动智能体',
  'sidebar.launchPtyInProject': '在 %{name} 中新建终端',
  'sidebar.clearFilter': '清除筛选',

  // Pane statuses
  'status.needsInput': '待确认',
  'status.running': '运行中',
  'status.idle': '空闲',
  'status.history': '历史记录',
  'status.acpClosed': '智能体已关闭',
  'status.agentExited': '智能体已退出',
  'status.closed': '已关闭',
  'status.nodeRestarted': '节点已重启',
  'status.exitCode': '已退出 (%{code})',

  // AcpAgentPane
  'acp.plan': '执行计划 · %{done}/%{total}',
  'acp.loadingTranscript': '正在加载历史对话记录…',
  'acp.openFile': '打开 %{name}',
  'acp.subagentReport': '子智能体报告 · %{agent} (%{status})',
  'acp.branch': '分支：%{branch}',
  'acp.changed': '变更文件：%{files}',
  'acp.forwardReport': '转发给主智能体',
  'acp.merging': '合并中…',
  'acp.mergeWorktree': '合并工作树',
  'acp.placeholderResume': '输入消息以恢复会话…',
  'acp.placeholderSteer': '即时引导或排队追加消息…',
  'acp.placeholderDefault': '给智能体发送消息…',
  'acp.model': '模型',
  'acp.thinking': '思考',
  'acp.mode': '模式',
  'acp.compact': '压缩',
  'acp.ctxUsage': '上下文 %{n}%',
  'acp.ctxAria': '上下文窗口占用',
  'acp.prompt': '发送',
  'acp.steer': '引导',
  'acp.queue': '排队',
  'acp.cancel': '取消',
  'acp.resuming': '恢复中…',
  'acp.worktreeMerged': '已合并工作树',

  // TerminalPane
  'term.newTab': '+ 新标签',
  'term.copySelection': '复制选中',
  'term.paste': '粘贴',
  'term.clear': '清屏',
  'term.transcript': '文本快照',
  'term.inputAria': '终端输入',
  'term.liveTail': '↓ 回到最新 (%{n} 行)',
  'term.visibleTitle': '终端可见文本',
  'term.fontLicenses': '字体许可',
  'term.search': '查找',
  'term.searchPlaceholder': '在终端输出中查找…',
  'term.searchPrev': '上一个匹配',
  'term.searchNext': '下一个匹配',
  'term.searchClose': '关闭查找',
  'term.pasteGuardTitle': '多行粘贴确认 · 共 %{lines} 行',
  'term.pasteGuardHint': '包含换行符的文本可能立即执行多条命令，请确认后再发送。',
  'term.pasteConfirm': '确认粘贴',
  'term.pasteCancel': '取消',

  // WorkspaceInspector
  'inspector.title': '工作区 · %{name}',
  'inspector.close': '关闭检查器',
  'inspector.detached': '游离提交',
  'inspector.gitSummary': '%{branch} · %{changed} 处变更 · %{untracked} 未跟踪',
  'inspector.gitUnavailable': '未检测到 Git 仓库',
  'inspector.gitStatus': 'Git 状态',
  'inspector.tab.files': '文件',
  'inspector.tab.git': 'Git 与工作树',
  'inspector.tab.recipes': '快捷命令',
  'inspector.up': '上级',
  'inspector.refreshFiles': '刷新文件',
  'inspector.newNamePlaceholder': '输入新文件或文件夹名…',
  'inspector.addFile': '+ 文件',
  'inspector.addFolder': '+ 文件夹',
  'inspector.deleteEntry': '删除 %{name}',
  'inspector.saving': '保存中…',
  'inspector.saveFile': '保存文件',
  'inspector.saved': '已保存',
  'inspector.renameFile': '重命名',
  'inspector.applyRename': '确认重命名',
  'inspector.branchHeader': '分支 · %{branch}',
  'inspector.refreshGit': '刷新 Git',
  'inspector.newBranchPlaceholder': '新分支名称…',
  'inspector.addBranch': '+ 分支',
  'inspector.stagedHeader': '已暂存 (%{n})',
  'inspector.stageAll': '全部暂存',
  'inspector.unstage': '取消暂存',
  'inspector.unstagedHeader': '变更 (%{n})',
  'inspector.stage': '暂存',
  'inspector.commitPlaceholder': '提交说明…',
  'inspector.commit': '提交',
  'inspector.committed': '已提交 %{hash}',
  'inspector.diffHeader': '差异对比 · %{path}%{trunc}',
  'inspector.truncated': '（已截断）',
  'inspector.noDiff': '（无差异）',
  'inspector.workspaceDiff': '工作区差异',
  'inspector.worktreesHeader': '并行工作树 (%{n})',
  'inspector.worktreePlaceholder': '工作树名称…',
  'inspector.addWorktree': '+ 工作树',
  'inspector.worktreeCreated': '已创建工作树',
  'inspector.worktreeMerged': '已合并并移除工作树',
  'inspector.mainTag': '（主分支）',
  'inspector.diffVsBase': '对比基线',
  'inspector.mergeRemove': '合并并移除',
  'inspector.removeWorktree': '移除工作树',
  'inspector.recipesHeader': '工作区快捷命令',
  'inspector.runRecipe': '运行 %{name}',

  // WorkspacePicker
  'picker.title': '工作区目录',
  'picker.allowRootFirst': '请先在设置中为该设备添加授权根目录。',
  'picker.selected': '当前已选：%{path}',
  'picker.browseSubfolders': '浏览子目录',
  'picker.chooseLocal': '选择本地文件夹…',
  'picker.grantHint': '选择授权目录之外的文件夹将自动授权并重启本机节点会话。',
  'picker.noSubfolders': '暂无子目录',
  'picker.newFolder': '子目录名称',
  'picker.createSubfolder': '新建子目录',

  // Toasts
  'toast.needsApproval': '%{name} 需要审批',
  'toast.review': '去查看',
  'toast.subagentDone': '子智能体 %{agent} · %{status}',
  'toast.changedFiles': '%{count} 个变更文件',
  'toast.inspect': '查看',
  'toast.open': '打开',
} as const;

export type MessageKey = keyof typeof zhCN;

const en: Record<MessageKey, string> = {
  // Common
  'common.close': 'Close',
  'common.dismiss': 'Dismiss',
  'common.dismissToast': 'Dismiss toast',
  'common.cancel': 'Cancel',
  'common.save': 'Save',
  'common.refresh': 'Refresh',
  'common.remove': 'Remove',
  'common.delete': 'Delete',
  'common.edit': 'Edit',
  'common.copy': 'Copy',
  'common.online': 'Online',
  'common.connecting': 'Connecting',
  'common.offline': 'Offline',
  'common.unlimited': 'Unlimited',
  'common.auto': 'Auto',
  'common.loading': 'Loading…',

  // Chrome & Navigation
  'nav.bot': 'Bot',
  'nav.studio': 'Studio',
  'nav.settings': 'Settings',
  'nav.local': 'Local',
  'nav.cloud': 'Cloud',
  'nav.disconnectRemote': 'Disconnect remote',
  'nav.machines': 'Machines',
  'nav.machinesOnline': '%{count} online',

  // Theme & Language
  'settings.title': 'Settings',
  'settings.language': 'Language',
  'settings.appearance': 'Appearance',
  'theme.dark': 'Dark',
  'theme.light': 'Light',
  'theme.system': 'System',

  // Settings Tabs
  'settings.tab.account': 'Account',
  'settings.tab.providers': 'Providers',
  'settings.tab.nodes': 'Nodes & Workspaces',
  'settings.tab.definitions': 'CLI, Recipes & MCP',
  'settings.tab.admin': 'Admin',

  // Account tab
  'account.section': 'CLOUD HUB',
  'account.hubUrl': 'Hub URL',
  'account.username': 'Username',
  'account.password': 'Password',
  'account.signIn': 'Sign in',
  'account.register': 'Register',
  'account.firstAdminHint': 'The first account on a new Hub becomes its administrator.',
  'account.dailyQuota': 'Daily token quota: %{quota}',
  'account.refreshHub': 'Refresh Hub',
  'account.signOut': 'Sign out',

  // Providers tab
  'providers.library': 'MODEL LIBRARY',
  'providers.signInHint': 'Sign in to add a personal provider.',
  'providers.addHeader': 'ADD PROVIDER',
  'providers.editHeader': 'EDIT PROVIDER',
  'providers.quickPresets': 'Quick Presets',
  'providers.preset.ollama': 'Ollama Local',
  'providers.scope.local': 'Local',
  'providers.scope.personal': 'Personal',
  'providers.scope.shared': 'Shared',
  'providers.scopeHint.local': 'Saved only in local providers.toml',
  'providers.scopeHint.personal': 'Private to your Hub account',
  'providers.scopeHint.shared': 'Shared with everyone on this Hub',
  'providers.protocol.openai_responses': 'Responses',
  'providers.protocol.openai_completions': 'Completions',
  'providers.protocol.anthropic_messages': 'Messages',
  'providers.useBearer': 'Use Bearer token auth (common for Anthropic proxies)',
  'providers.name': 'Display name',
  'providers.baseUrl': 'Base URL',
  'providers.apiKey': 'API key',
  'providers.apiKeyEdit': 'API key · leave blank to keep stored secret',
  'providers.apiKeyLocal': 'API key · optional for local servers',
  'providers.testAndFetch': 'Test & Fetch Models',
  'providers.models': 'Model IDs · comma separated',
  'providers.save': 'Save provider',
  'providers.cancelEdit': 'Cancel edit',
  'providers.editBtn': 'Edit provider',
  'providers.removeBtn': 'Remove provider',

  // Admin tab
  'admin.section': 'DAILY TOKEN QUOTAS',
  'admin.quotaField': 'Tokens per day · blank for unlimited',
  'admin.saveQuota': 'Save quota',
  'admin.sharedHint': 'Manage the shared pool under Providers → Shared.',

  // Nodes tab
  'nodes.pairedSection': 'PAIRED WITH THIS ACCOUNT',
  'nodes.unpair': 'Unpair',
  'nodes.generateCode': 'Generate pairing code',
  'nodes.copyCommand': 'Copy command',
  'nodes.expiresHint': 'Expires %{time}. Enter on your own computer only.',
  'nodes.nativeHint': 'Use the native app or negikod to claim a code and configure workspaces.',
  'nodes.thisMachine': 'THIS MACHINE  /  %{name}',
  'nodes.policy.local_only': 'Local only',
  'nodes.policy.prompt_high_risk': 'Prompt high risk',
  'nodes.policy.full_trust': 'Full trust',
  'nodes.policyHint':
    'Local only disconnects remote access immediately. Full trust allows remote commands without local approval.',
  'nodes.hubDisabled': 'Hub disabled in node.toml',
  'nodes.pairOrigin': 'Pair with Hub',
  'nodes.claimCode': 'Six-digit pairing code',
  'nodes.connectMachine': 'Connect this machine',
  'nodes.forgetPairing': 'Forget local pairing',
  'nodes.allowedSection': 'ALLOWED WORKSPACES',
  'nodes.removeRoot': 'Remove root',
  'nodes.browseFolder': 'Browse Folder…',
  'nodes.absDir': 'Absolute directory',
  'nodes.allowWorkspace': 'Allow workspace',

  // Definitions tab
  'defs.loadConfig': 'Load config',
  'defs.tab.agents': 'Agents',
  'defs.tab.recipes': 'Recipes',
  'defs.tab.mcp': 'MCP Servers',
  'defs.chooseOnline': 'Choose an online machine to load its configuration.',
  'defs.editItem': 'Edit %{id}',
  'defs.removeItem': 'Remove %{id}',
  'defs.probeTools': 'Probe Tools %{id}',
  'defs.disabledTag': 'disabled',
  'defs.toolsList': 'Tools: %{tools}',
  'defs.toolsNone': '(none)',
  'defs.addAgent': 'ADD CLI AGENT',
  'defs.editAgent': 'EDIT CLI AGENT',
  'defs.addRecipe': 'ADD RECIPE',
  'defs.editRecipe': 'EDIT RECIPE',
  'defs.addMcp': 'ADD MCP SERVER',
  'defs.editMcp': 'EDIT MCP SERVER',
  'defs.id': 'ID',
  'defs.label': 'Label',
  'defs.driver': 'DRIVER',
  'defs.driver.acp': 'ACP',
  'defs.driver.pi_rpc': 'Pi RPC',
  'defs.mcpEnabled': 'Enabled',
  'defs.transport.stdio': 'Stdio',
  'defs.transport.http': 'HTTP',
  'defs.command': 'Command',
  'defs.args': 'Arguments · JSON array',
  'defs.env': 'Environment · JSON key-values',
  'defs.runInPty': 'Run in PTY',
  'defs.mcpUrl': 'MCP HTTP Endpoint URL',
  'defs.mcpHeaders': 'Headers · JSON key-values',
  'defs.saveAgent': 'Save agent',
  'defs.saveRecipe': 'Save recipe',
  'defs.saveMcp': 'Save MCP server',

  // BotView
  'bot.rosterTitle': 'BOTS',
  'bot.newBot': '+ New Bot',
  'bot.bots': 'Bots',
  'bot.searchPlaceholder': 'Search Bots…',
  'bot.chooseModel': 'Choose model',
  'bot.apiChooseModel': 'API · Choose model',
  'bot.ready': 'Ready',
  'bot.working': 'Working…',
  'bot.needsApproval': 'Needs approval',
  'bot.newThread': 'New thread',
  'bot.newTopicBtn': '+ New Topic',
  'bot.switchTopic': 'Switch topic',
  'bot.deleteTopic': 'Delete topic %{title}',
  'bot.clearContext': 'Clear context',
  'bot.editBot': 'Edit Bot',
  'bot.heroTitle': 'What shall we build?',
  'bot.heroSubtitle': 'Give each Bot a workspace and a model or CLI agent.',
  'bot.createFirst': 'Create your first Bot',
  'bot.connectHub': 'Connect to Hub',
  'bot.configureProviders': 'Configure Providers',
  'bot.workspaceTitle': 'Workspace',
  'bot.paletteTitle': 'Switch Bot or model',
  'bot.palettePlaceholder': 'Search Bots, models and agents',
  'bot.groupBots': 'Bots',
  'bot.groupAgents': 'Agents',
  'bot.dispatchTitle': 'Dispatch to workspace',
  'bot.onlineMachines': 'ONLINE MACHINES',
  'bot.noMachineOnline': 'No machine online. Pair a node in Settings.',
  'bot.cliAgent': 'CLI AGENT',
  'bot.dispatchNote': 'Instructions · optional',
  'bot.sendToStudio': 'Send to Studio',

  // BotEditor & Tune
  'editor.newBot': 'New Bot',
  'editor.editBot': 'Edit Bot',
  'editor.name': 'Name',
  'editor.badge': 'Badge',
  'editor.avatar': 'Avatar',
  'editor.colorLabel': 'Color %{c}',
  'editor.targetMachine': 'Target machine',
  'editor.pairFirst': 'Pair an online machine in Settings first.',
  'editor.autoFolder': 'Auto-create dedicated folder',
  'editor.browseLocal': 'Browse local folder…',
  'editor.dedicatedWorkspace': 'Dedicated workspace',
  'editor.createSubfolder': 'Create subfolder',
  'editor.grantHint': 'Saving grants this Node access to the selected directory.',
  'editor.backend.api': '3-API Endpoint',
  'editor.backend.acp': 'ACP CLI Agent',
  'editor.systemPrompt': 'System prompt',
  'editor.systemPromptPlaceholder': 'How should this Bot work?',
  'editor.enableWorkspaceTools': 'Enable Workspace Tools',
  'editor.enableWebTools': 'Enable Web Search & Fetch',
  'editor.autoProjectRules': 'Auto-load AGENTS.md / CLAUDE.md',
  'editor.enableMcpTools': 'Enable MCP Tools',
  'editor.reasoningEffort': 'Reasoning effort',
  'editor.effort.auto': 'Auto',
  'editor.effort.low': 'Low',
  'editor.effort.med': 'Med',
  'editor.effort.high': 'High',
  'editor.temperature': 'Temperature · %{v}',
  'editor.temperatureLabel': 'Temperature',
  'editor.thinkingBudget': 'Thinking budget',
  'editor.maxTokens': 'Max tokens',
  'editor.parseThink': 'Parse <think>',
  'editor.deleteBot': 'Delete Bot',
  'editor.confirmDelete': 'Confirm delete',
  'editor.saveBot': 'Save Bot',
  'editor.createBot': 'Create Bot',

  // Composer & Browser
  'composer.placeholder': 'Message %{name}…',
  'composer.attachFile': 'Attach File',
  'composer.attachImage': 'Attach Image',
  'composer.pasteImage': 'Paste Image',
  'composer.attachFolder': 'Attach Folder',
  'composer.mentionFile': 'Mention file',
  'composer.tuning': 'Generation tuning',
  'composer.applyTuning': 'Apply tuning',
  'composer.send': 'Send',
  'composer.stop': 'Stop',
  'composer.gitStatus': 'Git status',
  'composer.filterFiles': 'Filter files…',

  // StreamMessage
  'msg.assistant': 'Assistant',
  'msg.thinking': 'Thinking',
  'msg.reasoning': 'Reasoning',
  'msg.waiting': 'Waiting for a reply…',
  'msg.copyCode': 'Copy code',
  'msg.editResend': 'Edit & Resend',
  'msg.regenerate': 'Regenerate',
  'msg.sendToStudio': 'Send to Studio',
  'msg.usageStats': '%{in} input / %{out} output / %{think} reasoning tokens · %{sec} s',
  'msg.durationOnly': '%{sec} s',
  'msg.seconds': '%{sec} s',

  // Decisions
  'decision.allow_once': 'Allow once',
  'decision.allow_session': 'Allow for session',
  'decision.deny': 'Deny',

  // StudioView & Launch
  'studio.title': 'Studio',
  'studio.sessions': 'Sessions',
  'studio.layout.1': 'Single',
  'studio.layout.2': 'Split',
  'studio.layout.4': 'Grid',
  'studio.inspector': 'Inspector',
  'studio.startingSession': 'Starting session…',
  'studio.openWorkspace': 'Open a workspace',
  'studio.emptyHint': 'Start an agent or terminal, or dispatch a reply from Bot.',
  'studio.launchPin': 'Register workspace',
  'studio.launchAcp': 'Start ACP agent',
  'studio.launchPty': 'Start terminal',
  'studio.subsessionOf': 'Sub-session of · %{title}',
  'studio.kindAcp': 'ACP Agent',
  'studio.kindPty': 'Terminal',
  'studio.localTag': 'Local',
  'studio.isolateWorktree': 'Isolate in new Git Worktree',
  'studio.worktreeName': 'Worktree name · optional',
  'studio.worktreePlaceholder': 'feature-slug',
  'studio.shellPath': 'Shell path · blank for default',
  'studio.subagentPrompt': 'Task prompt (auto-run & report to parent)',
  'studio.subagentPlaceholder': 'Optional — leave blank for interactive child session',
  'studio.starting': 'Starting…',
  'studio.dispatchSubagent': 'Dispatch sub-agent',
  'studio.startAgent': 'Start agent',
  'studio.pinProject': 'Pin project',
  'studio.openTerminal': 'Open terminal',
  'studio.subsession': '+ Sub-session',
  'studio.resume': 'Resume',
  'studio.reopen': 'Reopen',
  'studio.closePty': 'Close PTY',
  'studio.closeAcp': 'Close ACP',
  'studio.renameSession': 'Rename session',
  'studio.saveTitle': 'Save title',
  'studio.cancelRename': 'Cancel rename',
  'studio.archivedHint': 'Archived · Reopen starts a new session',

  // SessionSidebar (P2 Project-Folder Tree)
  'sidebar.addAcp': '+ CLI',
  'sidebar.addPty': '+ Terminal',
  'sidebar.projects': 'Projects',
  'sidebar.backToPanes': 'Back to panes',
  'sidebar.pinWorkspace': 'Pin workspace',
  'sidebar.unpinWorkspace': 'Unpin workspace',
  'sidebar.viewOptions': 'View & filter options',
  'sidebar.groupBy': 'Group by',
  'sidebar.groupProject': 'By project',
  'sidebar.groupTime': 'By time',
  'sidebar.statusFilter': 'Status',
  'sidebar.filterAll': 'All',
  'sidebar.filterActive': 'Active only',
  'sidebar.noSessions': 'No sessions here',
  'sidebar.quickApprove': 'Quick approve',
  'sidebar.completedCount': '%{count} completed',
  'sidebar.launchInProject': 'Launch agent in %{name}',
  'sidebar.launchPtyInProject': 'Open terminal in %{name}',
  'sidebar.clearFilter': 'Clear filter',

  // Pane statuses
  'status.needsInput': 'Needs Input',
  'status.running': 'Running',
  'status.idle': 'Idle',
  'status.history': 'History',
  'status.acpClosed': 'ACP closed',
  'status.agentExited': 'Agent exited',
  'status.closed': 'Closed',
  'status.nodeRestarted': 'Node restarted',
  'status.exitCode': 'Exit %{code}',

  // AcpAgentPane
  'acp.plan': 'Plan · %{done}/%{total}',
  'acp.loadingTranscript': 'Loading saved transcript…',
  'acp.openFile': 'Open %{name}',
  'acp.subagentReport': 'Sub-agent Report · %{agent} (%{status})',
  'acp.branch': 'Branch: %{branch}',
  'acp.changed': 'Changed: %{files}',
  'acp.forwardReport': 'Send report to parent agent',
  'acp.merging': 'Merging…',
  'acp.mergeWorktree': 'Merge worktree',
  'acp.placeholderResume': 'Message to resume session…',
  'acp.placeholderSteer': 'Steer or queue follow-up…',
  'acp.placeholderDefault': 'Message agent…',
  'acp.model': 'Model',
  'acp.thinking': 'Thinking',
  'acp.mode': 'Mode',
  'acp.compact': 'Compact',
  'acp.ctxUsage': 'Ctx %{n}%',
  'acp.ctxAria': 'Context window usage',
  'acp.prompt': 'Prompt',
  'acp.steer': 'Steer',
  'acp.queue': 'Queue',
  'acp.cancel': 'Cancel',
  'acp.resuming': 'Resuming…',
  'acp.worktreeMerged': 'Worktree merged',

  // TerminalPane
  'term.newTab': '+ Tab',
  'term.copySelection': 'Copy selection',
  'term.paste': 'Paste',
  'term.clear': 'Clear',
  'term.transcript': 'Transcript',
  'term.inputAria': 'Terminal input',
  'term.liveTail': '↓ Live (%{n} lines)',
  'term.visibleTitle': 'Visible terminal',
  'term.fontLicenses': 'Font licenses',
  'term.search': 'Search',
  'term.searchPlaceholder': 'Search terminal output…',
  'term.searchPrev': 'Previous match',
  'term.searchNext': 'Next match',
  'term.searchClose': 'Close search',
  'term.pasteGuardTitle': 'Multiline paste · %{lines} lines',
  'term.pasteGuardHint': 'Pasting text with newlines may execute multiple commands immediately.',
  'term.pasteConfirm': 'Confirm paste',
  'term.pasteCancel': 'Cancel',

  // WorkspaceInspector
  'inspector.title': 'Workspace · %{name}',
  'inspector.close': 'Close inspector',
  'inspector.detached': 'Detached',
  'inspector.gitSummary': '%{branch} · %{changed} changed · %{untracked} untracked',
  'inspector.gitUnavailable': 'Git unavailable',
  'inspector.gitStatus': 'Git status',
  'inspector.tab.files': 'Files',
  'inspector.tab.git': 'Git & Worktrees',
  'inspector.tab.recipes': 'Recipes',
  'inspector.up': 'Up',
  'inspector.refreshFiles': 'Refresh files',
  'inspector.newNamePlaceholder': 'New file or folder…',
  'inspector.addFile': '+ File',
  'inspector.addFolder': '+ Folder',
  'inspector.deleteEntry': 'Delete %{name}',
  'inspector.saving': 'Saving…',
  'inspector.saveFile': 'Save file',
  'inspector.saved': 'Saved',
  'inspector.renameFile': 'Rename file',
  'inspector.applyRename': 'Apply rename',
  'inspector.branchHeader': 'BRANCH · %{branch}',
  'inspector.refreshGit': 'Refresh Git',
  'inspector.newBranchPlaceholder': 'New branch name…',
  'inspector.addBranch': '+ Branch',
  'inspector.stagedHeader': 'STAGED (%{n})',
  'inspector.stageAll': 'Stage All',
  'inspector.unstage': 'Unstage',
  'inspector.unstagedHeader': 'UNSTAGED / UNTRACKED (%{n})',
  'inspector.stage': 'Stage',
  'inspector.commitPlaceholder': 'Commit message…',
  'inspector.commit': 'Commit',
  'inspector.committed': 'Committed %{hash}',
  'inspector.diffHeader': 'DIFF · %{path}%{trunc}',
  'inspector.truncated': ' (truncated)',
  'inspector.noDiff': '(No diff)',
  'inspector.workspaceDiff': 'Workspace diff',
  'inspector.worktreesHeader': 'WORKTREES (%{n})',
  'inspector.worktreePlaceholder': 'New worktree name…',
  'inspector.addWorktree': '+ Worktree',
  'inspector.worktreeCreated': 'Worktree created',
  'inspector.worktreeMerged': 'Merged worktree',
  'inspector.mainTag': ' (main)',
  'inspector.diffVsBase': 'Diff vs Base',
  'inspector.mergeRemove': 'Merge & Remove',
  'inspector.removeWorktree': 'Remove worktree',
  'inspector.recipesHeader': 'WORKSPACE RECIPES',
  'inspector.runRecipe': 'Run %{name}',

  // WorkspacePicker
  'picker.title': 'WORKSPACE',
  'picker.allowRootFirst': 'Allow a root on this machine first.',
  'picker.selected': 'Selected: %{path}',
  'picker.browseSubfolders': 'Browse subfolders',
  'picker.chooseLocal': 'Choose local folder…',
  'picker.grantHint':
    'Choosing a folder outside allowed roots grants access and restarts local sessions.',
  'picker.noSubfolders': 'No subfolders',
  'picker.newFolder': 'New folder',
  'picker.createSubfolder': 'Create subfolder',

  // Toasts
  'toast.needsApproval': '%{name} needs approval',
  'toast.review': 'Review',
  'toast.subagentDone': 'Sub-agent %{agent} %{status}',
  'toast.changedFiles': '%{count} changed files',
  'toast.inspect': 'Inspect',
  'toast.open': 'Open',
};

const tables: Record<AppLocale, Record<MessageKey, string>> = {
  'zh-CN': zhCN,
  en,
};

export function t(key: MessageKey, params?: Record<string, string | number>): string {
  const dict = tables[appLocale()] ?? zhCN;
  let text = dict[key] ?? en[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replaceAll('%{' + k + '}', String(v));
    }
  }
  return text;
}

export function tConnectionStatus(status: 'Online' | 'Connecting' | 'Offline'): string {
  if (status === 'Online') return t('common.online');
  if (status === 'Connecting') return t('common.connecting');
  return t('common.offline');
}

export function tScope(scope: Scope): string {
  return t(('providers.scope.' + scope) as MessageKey);
}

export function tProtocol(proto: Provider['protocol']): string {
  return t(('providers.protocol.' + proto) as MessageKey);
}

export function tPolicy(policy: Policy): string {
  return t(('nodes.policy.' + policy) as MessageKey);
}

export function tDecision(kind: 'allow_once' | 'allow_session' | 'deny'): string {
  return t(('decision.' + kind) as MessageKey);
}

export function tDecisionLabel(raw: string): string {
  if (raw === 'Allow once') return t('decision.allow_once');
  if (raw === 'Allow for session') return t('decision.allow_session');
  if (raw === 'Deny') return t('decision.deny');
  return raw;
}

export function tPaneStatus(raw: string): string {
  switch (raw) {
    case 'Needs Input':
      return t('status.needsInput');
    case 'Running':
      return t('status.running');
    case 'Idle':
      return t('status.idle');
    case 'Offline':
      return t('common.offline');
    case 'History':
      return t('status.history');
    case 'ACP closed':
      return t('status.acpClosed');
    case 'Agent exited':
      return t('status.agentExited');
    case 'Closed':
      return t('status.closed');
    case 'Node restarted':
      return t('status.nodeRestarted');
    default:
      if (raw.startsWith('Exit ')) {
        return t('status.exitCode', { code: raw.slice(5) });
      }
      return raw;
  }
}
