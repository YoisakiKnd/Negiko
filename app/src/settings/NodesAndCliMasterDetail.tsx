import { Clipboard, signal, Text, View } from 'nsh';
import { colors } from '../theme';
import { t, tPolicy } from '../i18n';
import { hubOrigin } from '../Transport';
import {
  policies,
  type AgentDefinition,
  type AgentDriver,
  type McpServerDefinition,
  type McpToolSpec,
  type NodeConfig,
  type Policy,
  type RecipeDefinition,
  type SshDaemonStatus,
  type SshHostProfile,
} from '../types';
import type { SettingsCategory, Workspace } from '../workspace';
import { Action, Field, Flag, SectionBlock, Segments, label, row, wrap } from '../components/kit';
import { Icon } from '../components/icons';
import { FluidReveal, StatusDot } from '../design/Primitives';
import {
  CapabilityTestCard,
  ChipField,
  FilledField,
  MasterDetailLayout,
  type AddMenuOption,
  type CapabilityTestResult,
  type MasterListItem,
} from './MasterDetailKit';

type UnifiedKind = 'node' | 'ssh' | 'cli' | 'mcp' | 'recipe';

export type McpPreset = {
  id: string;
  label: string;
  subtitle: string;
  transport: McpServerDefinition['transport'];
};

export const CURATED_MCP_PRESETS: McpPreset[] = [
  {
    id: 'negiko-toksave',
    label: 'negiko-toksave',
    subtitle: 'Negiko built-in compressed MCP proxy',
    transport: { type: 'stdio', command: 'negikod', args: ['mcp-proxy'], env: {} },
  },
  {
    id: 'context7',
    label: 'Context7',
    subtitle: 'Up-to-date library docs & code examples',
    transport: { type: 'stdio', command: 'npx', args: ['-y', '@upstash/context7-mcp'], env: {} },
  },
  {
    id: 'filesystem',
    label: 'Filesystem',
    subtitle: 'Scoped file read/write/search tools',
    transport: {
      type: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
      env: {},
    },
  },
  {
    id: 'github',
    label: 'GitHub',
    subtitle: 'Issues, PRs, repos & code search',
    transport: {
      type: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-github'],
      env: { GITHUB_PERSONAL_ACCESS_TOKEN: '${SECRET:GITHUB_TOKEN}' },
    },
  },
  {
    id: 'fetch',
    label: 'Fetch',
    subtitle: 'HTTP web content & Markdown extraction',
    transport: { type: 'stdio', command: 'uvx', args: ['mcp-server-fetch'], env: {} },
  },
  {
    id: 'sqlite',
    label: 'SQLite',
    subtitle: 'Query & inspect local SQLite databases',
    transport: {
      type: 'stdio',
      command: 'uvx',
      args: ['mcp-server-sqlite', '--db-path', './data.db'],
      env: {},
    },
  },
  {
    id: 'postgres',
    label: 'Postgres',
    subtitle: 'Read-only PostgreSQL schema & SQL queries',
    transport: {
      type: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-postgres', '${SECRET:DATABASE_URL}'],
      env: {},
    },
  },
  {
    id: 'sequential-thinking',
    label: 'Sequential Thinking',
    subtitle: 'Structured multi-step reasoning scratchpad',
    transport: {
      type: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-sequential-thinking'],
      env: {},
    },
  },
  {
    id: 'brave-search',
    label: 'Brave Search',
    subtitle: 'Web & local search via Brave API',
    transport: {
      type: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-brave-search'],
      env: { BRAVE_API_KEY: '${SECRET:BRAVE_API_KEY}' },
    },
  },
  {
    id: 'memory',
    label: 'Memory',
    subtitle: 'Persistent knowledge graph MCP server',
    transport: {
      type: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-memory'],
      env: {},
    },
  },
];

export function NodesAndCliMasterDetail(props: {
  w: Workspace;
  onNavigate?: (cat: SettingsCategory) => void;
}) {
  const { w } = props;
  const targetNodeId = signal(w.nodes[0]?.node_id ?? w.info()?.node.node_id ?? '');
  const configState = signal<NodeConfig | null>(null);
  const filter = signal('all');
  const sortMode = signal<'pinned' | 'name'>('pinned');
  const pinnedIds = signal<string[]>([]);
  const disabledIds = signal<string[]>([]);
  const moreOpen = signal(false);

  const selectedKey = signal<string | null>(
    w.nodes[0] ? 'node:' + w.nodes[0].node_id : null,
  );
  const activeKind = signal<UnifiedKind>('node');
  const editingExisting = signal(false);

  // Node pairing / allowed roots state
  const pairCode = signal('');
  const pairOrigin = signal(w.origin());
  const pairing = signal<{ code: string; expires_at_ms: number } | null>(null);
  const newRoot = signal('');

  // SSH Host form state
  const sshId = signal('');
  const sshLabel = signal('');
  const sshHost = signal('');
  const sshUser = signal('');
  const sshPort = signal('22');
  const sshKey = signal('');
  const sshJump = signal('');
  const sshForwards = signal('');
  const sshDefaultDir = signal('');
  const sshDaemonStatus = signal<SshDaemonStatus | null>(null);
  const sshDaemonBusy = signal(false);
  const sshDaemonError = signal('');
  const installMethod = signal('start_existing');

  // CLI / Recipe / MCP form state
  const defId = signal('');
  const defLabel = signal('');
  const defDriver = signal<AgentDriver>('acp');
  const defCmd = signal('');
  const defArgs = signal('[]');
  const defEnv = signal('{}');
  const defTimeout = signal('120');
  const defPty = signal(false);
  const mcpTransport = signal<'stdio' | 'http'>('stdio');
  const mcpUrl = signal('');
  const mcpHeaders = signal('{}');
  const mcpEnabled = signal(true);
  const mcpCaps = signal<string[]>(['tools', 'resources', 'prompts']);
  const probedTools = signal<McpToolSpec[]>([]);

  // Capability test state
  const testCap = signal('probe');
  const testInput = signal('{}');
  const testRunning = signal(false);
  const testResult = signal<CapabilityTestResult | null>(null);

  const loadConfig = () => {
    const nid = targetNodeId() || w.nodes[0]?.node_id;
    if (!nid) return;
    targetNodeId.set(nid);
    void w.studio
      .request(nid, { op: 'local.config_get' })
      .then((r) => {
        if (r.op === 'local.config_state') configState.set(r);
      })
      .catch(() => {});
    void w.studio.refreshSshHosts(nid);
  };
  queueMicrotask(loadConfig);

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

  const resetForm = (kind: UnifiedKind) => {
    activeKind.set(kind);
    editingExisting.set(false);
    selectedKey.set(null);
    testResult.set(null);
    probedTools.set([]);
    defId.set('');
    defLabel.set('');
    defDriver.set('acp');
    defCmd.set('');
    defArgs.set('[]');
    defEnv.set('{}');
    defTimeout.set('120');
    defPty.set(false);
    mcpTransport.set('stdio');
    mcpUrl.set('');
    mcpHeaders.set('{}');
    mcpEnabled.set(true);
    sshId.set('');
    sshLabel.set('');
    sshHost.set('');
    sshUser.set('');
    sshPort.set('22');
    sshKey.set('');
    sshJump.set('');
    sshForwards.set('');
    sshDefaultDir.set('');
    sshDaemonStatus.set(null);
    sshDaemonError.set('');
    installMethod.set('start_existing');
  };

  const applyMcpPreset = (preset: McpPreset) => {
    resetForm('mcp');
    defId.set(preset.id);
    defLabel.set(preset.label);
    mcpEnabled.set(true);
    if (preset.transport.type === 'stdio') {
      mcpTransport.set('stdio');
      defCmd.set(preset.transport.command);
      defArgs.set(JSON.stringify(preset.transport.args ?? []));
      defEnv.set(JSON.stringify(preset.transport.env ?? {}));
    } else {
      mcpTransport.set('http');
      mcpUrl.set(preset.transport.url);
      mcpHeaders.set(JSON.stringify(preset.transport.headers ?? {}));
    }
  };

  const sshHosts = () => {
    const nid = targetNodeId() || w.nodes[0]?.node_id || '';
    return nid ? w.studio.allSshHosts(nid) : [];
  };

  const allItems = (): MasterListItem[] => {
    const out: MasterListItem[] = [];
    const seenNodes = new Set<string>();
    const pushNode = (id: string, name: string, subtitle: string) => {
      if (seenNodes.has(id)) return;
      seenNodes.add(id);
      out.push({
        id: 'node:' + id,
        title: name,
        subtitle,
        icon: 'cpu',
        badgeColor: '#2DD4BF',
        kindTag: 'node',
        pinned: pinnedIds().includes('node:' + id),
        disabled: disabledIds().includes('node:' + id),
      });
    };
    if (w.info()) {
      pushNode(
        w.info()!.node.node_id,
        w.info()!.node.display_name,
        `${t('studio.localTag')} · ${tPolicy(w.info()!.node.security_mode)}`,
      );
    }
    const pairedId = w.hasLocalHost() ? w.info()?.paired_id : null;
    for (const n of w.cloud.nodes()) {
      if (pairedId && n.node_id === pairedId) continue;
      pushNode(
        n.node_id,
        n.display_name,
        `${n.online ? t('common.online') : t('common.offline')} · ${tPolicy(n.security_mode)}`,
      );
    }
    for (const n of w.local.nodes()) {
      pushNode(
        n.node_id,
        n.display_name,
        `${t('studio.localTag')} · ${tPolicy(n.security_mode)}`,
      );
    }
    for (const h of sshHosts()) {
      out.push({
        id: 'ssh:' + h.host.id,
        title: h.host.label || h.host.host,
        subtitle: `SSH · ${h.host.user ? h.host.user + '@' : ''}${h.host.host}`,
        icon: 'server',
        badgeColor: '#60A5FA',
        kindTag: 'ssh',
        pinned: pinnedIds().includes('ssh:' + h.host.id),
        disabled: disabledIds().includes('ssh:' + h.host.id),
      });
    }
    for (const a of configState()?.agents ?? []) {
      out.push({
        id: 'cli:' + a.id,
        title: a.label,
        subtitle: `CLI · ${a.driver === 'pi_rpc' ? 'Pi RPC' : 'ACP'} · ${a.id}`,
        icon: 'harness',
        badgeColor: colors().agentGlow,
        kindTag: 'cli',
        pinned: pinnedIds().includes('cli:' + a.id),
        disabled: disabledIds().includes('cli:' + a.id),
      });
    }
    for (const m of configState()?.mcp_servers ?? []) {
      out.push({
        id: 'mcp:' + m.id,
        title: m.label,
        subtitle: `MCP · ${m.transport.type} · ${m.id}`,
        badgeText: '{}',
        badgeColor: '#F3F4F6',
        kindTag: 'mcp',
        pinned: pinnedIds().includes('mcp:' + m.id),
        disabled: !m.enabled || disabledIds().includes('mcp:' + m.id),
      });
    }
    for (const r of configState()?.recipes ?? []) {
      out.push({
        id: 'recipe:' + r.id,
        title: r.label,
        subtitle: `Recipe · ${r.run_in_pty ? 'PTY' : 'Exec'} · ${r.id}`,
        icon: 'zap',
        badgeColor: '#F59E0B',
        kindTag: 'recipe',
        pinned: pinnedIds().includes('recipe:' + r.id),
        disabled: disabledIds().includes('recipe:' + r.id),
      });
    }
    const filtered =
      filter() === 'all' ? out : out.filter((item) => item.kindTag === filter());
    if (sortMode() === 'name') {
      filtered.sort((a, b) => a.title.localeCompare(b.title));
    } else {
      filtered.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
    }
    return filtered;
  };

  const selectItem = (key: string) => {
    selectedKey.set(key);
    testResult.set(null);
    probedTools.set([]);
    if (key.startsWith('node:')) {
      activeKind.set('node');
      editingExisting.set(true);
      const nid = key.slice(5);
      if (w.nodes.some((n) => n.node_id === nid)) {
        targetNodeId.set(nid);
        loadConfig();
      }
      return;
    }
    if (key.startsWith('ssh:')) {
      activeKind.set('ssh');
      editingExisting.set(true);
      const id = key.slice(4);
      const found = sshHosts().find((h) => h.host.id === id)?.host;
      if (found) {
        sshId.set(found.id);
        sshLabel.set(found.label);
        sshHost.set(found.host);
        sshUser.set(found.user ?? '');
        sshPort.set(String(found.port ?? 22));
        sshKey.set(found.identity_file ?? '');
        sshJump.set(found.jump_host ?? '');
        sshForwards.set((found.local_forwards ?? []).join(', '));
        sshDefaultDir.set(found.default_dir ?? '');
        sshDaemonStatus.set(null);
        sshDaemonError.set('');
        installMethod.set('start_existing');
      }
      return;
    }
    if (key.startsWith('cli:')) {
      activeKind.set('cli');
      editingExisting.set(true);
      const a = (configState()?.agents ?? []).find((x) => x.id === key.slice(4));
      if (a) {
        defId.set(a.id);
        defLabel.set(a.label);
        defDriver.set(a.driver ?? 'acp');
        defCmd.set(a.command);
        defArgs.set(JSON.stringify(a.args));
        defEnv.set(JSON.stringify(a.env));
      }
      return;
    }
    if (key.startsWith('mcp:')) {
      activeKind.set('mcp');
      editingExisting.set(true);
      const m = (configState()?.mcp_servers ?? []).find((x) => x.id === key.slice(4));
      if (m) {
        defId.set(m.id);
        defLabel.set(m.label);
        mcpEnabled.set(m.enabled);
        if (m.transport.type === 'stdio') {
          mcpTransport.set('stdio');
          defCmd.set(m.transport.command);
          defArgs.set(JSON.stringify(m.transport.args ?? []));
          defEnv.set(JSON.stringify(m.transport.env ?? {}));
        } else {
          mcpTransport.set('http');
          mcpUrl.set(m.transport.url);
          mcpHeaders.set(JSON.stringify(m.transport.headers ?? {}));
        }
      }
      return;
    }
    if (key.startsWith('recipe:')) {
      activeKind.set('recipe');
      editingExisting.set(true);
      const r = (configState()?.recipes ?? []).find((x) => x.id === key.slice(7));
      if (r) {
        defId.set(r.id);
        defLabel.set(r.label);
        defCmd.set(r.command);
        defArgs.set(JSON.stringify(r.args));
        defPty.set(r.run_in_pty);
      }
    }
  };

  const saveActive = () =>
    w.run(async () => {
      const nid = targetNodeId() || w.nodes[0]?.node_id;
      if (!nid) throw Error('Choose an online machine first');
      const kind = activeKind();
      if (kind === 'ssh') {
        const host = sshHost().trim();
        const labelText = sshLabel().trim() || host;
        if (!host) throw Error('Enter SSH host');
        const profile: SshHostProfile = {
          id: sshId().trim() || host,
          label: labelText,
          host,
          user: sshUser().trim() || null,
          port: Number(sshPort()) || 22,
          identity_file: sshKey().trim() || null,
          jump_host: sshJump().trim() || null,
          local_forwards: sshForwards()
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean),
          default_dir: sshDefaultDir().trim() || null,
        };
        await w.studio.upsertSshHost(nid, profile);
        selectedKey.set('ssh:' + profile.id);
        editingExisting.set(true);
        return;
      }
      if (kind === 'cli') {
        const item: AgentDefinition = {
          id: defId().trim(),
          label: defLabel().trim(),
          driver: defDriver(),
          command: defCmd().trim(),
          args: parseJsonArray(defArgs()),
          env: parseJsonObj(defEnv(), 'Environment'),
        };
        if (!item.id || !item.label || !item.command) throw Error('Enter ID, label and command');
        const r = await w.studio.request(nid, { op: 'local.agent_upsert', agent: item });
        if (r.op === 'local.config_state') configState.set(r);
        selectedKey.set('cli:' + item.id);
        editingExisting.set(true);
        return;
      }
      if (kind === 'recipe') {
        const item: RecipeDefinition = {
          id: defId().trim(),
          label: defLabel().trim(),
          command: defCmd().trim(),
          args: parseJsonArray(defArgs()),
          run_in_pty: defPty(),
        };
        if (!item.id || !item.label || !item.command) throw Error('Enter ID, label and command');
        const r = await w.studio.request(nid, { op: 'local.recipe_upsert', recipe: item });
        if (r.op === 'local.config_state') configState.set(r);
        selectedKey.set('recipe:' + item.id);
        editingExisting.set(true);
        return;
      }
      if (kind === 'mcp') {
        const sid = defId().trim();
        const labelText = defLabel().trim();
        if (!sid || !labelText) throw Error('Enter ID and label');
        const transport: McpServerDefinition['transport'] =
          mcpTransport() === 'stdio'
            ? {
                type: 'stdio',
                command: defCmd().trim(),
                args: parseJsonArray(defArgs()),
                env: parseJsonObj(defEnv(), 'Environment'),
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
        selectedKey.set('mcp:' + sid);
        editingExisting.set(true);
      }
    });

  const deleteActive = () =>
    w.run(async () => {
      const nid = targetNodeId() || w.nodes[0]?.node_id;
      const key = selectedKey();
      if (!nid || !key) return;
      if (key.startsWith('ssh:')) {
        await w.studio.removeSshHost(nid, key.slice(4));
        resetForm('node');
      } else if (key.startsWith('cli:')) {
        const r = await w.studio.request(nid, {
          op: 'local.agent_remove',
          agent_id: key.slice(4),
        });
        if (r.op === 'local.config_state') configState.set(r);
        resetForm('cli');
      } else if (key.startsWith('mcp:')) {
        const r = await w.studio.request(nid, {
          op: 'local.mcp_remove',
          server_id: key.slice(4),
        });
        if (r.op === 'local.config_state') configState.set(r);
        resetForm('mcp');
      } else if (key.startsWith('recipe:')) {
        const r = await w.studio.request(nid, {
          op: 'local.recipe_remove',
          recipe_id: key.slice(7),
        });
        if (r.op === 'local.config_state') configState.set(r);
        resetForm('recipe');
      }
    });

  const runCapabilityTest = () => {
    const nid = targetNodeId() || w.nodes[0]?.node_id;
    if (!nid) return;
    testRunning.set(true);
    const started = Date.now();
    void (async () => {
      try {
        const kind = activeKind();
        if (kind === 'cli') {
          const r = await w.requestLocal({
            op: 'probe.cli_agent',
            agent_id: defId().trim(),
          });
          if (r.op === 'probe.result') {
            testResult.set({
              ok: r.ok,
              latencyMs: r.latency_ms,
              summary: r.summary,
              output: r.details.join('\n'),
            });
          }
        } else if (kind === 'ssh') {
          const r = await w.requestLocal({
            op: 'probe.ssh_host',
            ssh_host_id: sshId().trim() || sshHost().trim(),
          });
          if (r.op === 'probe.result') {
            testResult.set({
              ok: r.ok,
              latencyMs: r.latency_ms,
              summary: r.summary,
              output: r.details.join('\n'),
            });
          }
        } else if (kind === 'mcp') {
          const sid = defId().trim();
          if (testCap() === 'call_tool' && probedTools().length > 0) {
            const firstTool = probedTools()[0];
            const parsedArgs = testInput().trim() ? JSON.parse(testInput()) : {};
            const r = await w.studio.request(nid, {
              op: 'local.mcp_tool_call',
              server_id: sid,
              tool_name: firstTool.name,
              arguments: parsedArgs,
            });
            if (r.op === 'local.mcp_tool_result') {
              testResult.set({
                ok: !r.is_error,
                latencyMs: Date.now() - started,
                summary: `${firstTool.name} (${r.is_error ? 'error' : 'ok'})`,
                output: r.content,
              });
            }
          } else {
            const r = await w.studio.request(nid, {
              op: 'local.mcp_tools_list',
              server_id: sid || null,
            });
            if (r.op === 'local.mcp_tools') {
              probedTools.set(r.tools);
              testResult.set({
                ok: true,
                latencyMs: Date.now() - started,
                summary: t('defs.toolsList', {
                  tools: r.tools.length
                    ? r.tools.map((x) => x.name).join(', ')
                    : t('defs.toolsNone'),
                }),
                output: r.tools.map((x) => `• ${x.name}: ${x.description || ''}`).join('\n'),
              });
            }
          }
        } else {
          const r = await w.studio.request(nid, { op: 'local.config_get' });
          if (r.op === 'local.config_state') {
            configState.set(r);
            testResult.set({
              ok: true,
              latencyMs: Date.now() - started,
              summary: `Online · ${r.agents.length} CLI / ${r.mcp_servers?.length ?? 0} MCP`,
              output: `Allowed roots:\n${r.allowed_roots.join('\n')}`,
            });
          }
        }
      } catch (e) {
        testResult.set({
          ok: false,
          latencyMs: Date.now() - started,
          summary: e instanceof Error ? e.message : String(e),
        });
      } finally {
        testRunning.set(false);
      }
    })();
  };

  // Pairing helpers
  const pairCommand = (ticket: string) =>
    'negikod pair ' +
    ticket +
    ' --hub ' +
    (w.origin().includes('[') ? "'" + w.origin() + "'" : w.origin());
  const createPairCode = () =>
    w.run(async () => {
      const ticket = await w.hub.api<{ code: string; expires_at_ms: number }>(
        'nodes/pair/create',
        'POST',
      );
      if (typeof ticket.code !== 'string' || !/^\d{6}$/.test(ticket.code))
        throw Error('Invalid pairing code from Hub');
      pairing.set(ticket);
    });
  const unpairNode = (id: string) =>
    w.run(async () => {
      await w.hub.api('nodes/' + encodeURIComponent(id), 'DELETE');
      if (w.info()?.paired_id === id) {
        w.host?.unpair();
        w.refreshLocal();
      }
      await w.cloud.send({ op: 'node.list' });
    });
  const claimPair = () =>
    w.run(async () => {
      if (!/^\d{6}$/.test(pairCode())) throw Error('Enter a six-digit code');
      await w.host!.pair(hubOrigin(pairOrigin()), pairCode());
      w.refreshLocal();
      pairCode.set('');
    });

  const addOptions = (): AddMenuOption[] => [
    { id: 'cli', label: t('p1.addCli'), icon: 'harness', onSelect: () => resetForm('cli') },
    { id: 'ssh', label: t('p1.addSsh'), icon: 'server', onSelect: () => resetForm('ssh') },
    { id: 'mcp-custom', label: t('p1.addMcp'), icon: 'code', onSelect: () => resetForm('mcp') },
    { id: 'recipe', label: t('p1.addRecipe'), icon: 'zap', onSelect: () => resetForm('recipe') },
    { id: 'pair', label: t('p1.addNodePair'), icon: 'cpu', onSelect: () => resetForm('node') },
    ...CURATED_MCP_PRESETS.map((preset) => ({
      id: 'mcp-preset-' + preset.id,
      label: `MCP · ${preset.label}`,
      subtitle: preset.subtitle,
      icon: 'sparkles' as const,
      onSelect: () => applyMcpPreset(preset),
    })),
  ];

  const roots = () => w.info()?.node.allowed_roots ?? [];
  const manualPanelOpen = signal(false);
  const chooseLocalRoot = () =>
    void w.run(async () => {
      if (!w.host) return;
      const picked = await w.host.chooseDirectory();
      if (picked) w.roots([...new Set([...roots(), picked])]);
    });

  return (
    <MasterDetailLayout
      idPrefix="nodes-cli"
      items={allItems()}
      selectedId={selectedKey()}
      onSelect={selectItem}
      addOptions={addOptions()}
      filterOptions={[
        { id: 'all', label: t('p1.filterAll') },
        { id: 'node', label: t('p1.filterNodes') },
        { id: 'ssh', label: t('p1.filterSsh') },
        { id: 'cli', label: t('p1.filterCli') },
        { id: 'mcp', label: t('p1.filterMcp') },
        { id: 'recipe', label: t('p1.filterRecipes') },
      ]}
      activeFilter={filter}
      sortMode={sortMode}
      onBatchAction={(action, ids) => {
        if (action === 'disable') disabledIds.update((c) => [...new Set([...c, ...ids])]);
        else if (action === 'enable') disabledIds.update((c) => c.filter((x) => !ids.includes(x)));
      }}
      detailHeader={{
        title:
          activeKind() === 'node'
            ? w.info()?.node.display_name ?? w.nodes[0]?.display_name ?? t('settings.tab.nodesCli')
            : defLabel() || sshLabel() || activeKind().toUpperCase(),
        subtitle:
          activeKind() === 'node'
            ? t('nodes.pairedSection')
            : activeKind() === 'ssh'
              ? 'SSH · SFTP'
              : activeKind() === 'cli'
                ? `CLI · ${defDriver() === 'pi_rpc' ? 'Pi RPC' : 'ACP'}`
                : activeKind() === 'mcp'
                  ? `MCP · ${mcpTransport()}`
                  : 'Workspace Recipe',
        disabled: selectedKey() ? disabledIds().includes(selectedKey()!) : false,
        pinned: selectedKey() ? pinnedIds().includes(selectedKey()!) : false,
        onToggleDisabled: selectedKey()
          ? (next) =>
              disabledIds.update((cur) =>
                next
                  ? [...new Set([...cur, selectedKey()!])]
                  : cur.filter((x) => x !== selectedKey()),
              )
          : undefined,
        onTogglePinned: selectedKey()
          ? (next) =>
              pinnedIds.update((cur) =>
                next
                  ? [...new Set([...cur, selectedKey()!])]
                  : cur.filter((x) => x !== selectedKey()),
              )
          : undefined,
      }}
      detailBody={
        <View style={{ gap: 10 }}>
          <If when={props.onNavigate}>
            <View
              testID="nodes-cli-quick-links"
              style={{
                ...wrap,
                paddingHorizontal: 11,
                paddingVertical: 8,
                borderRadius: 9,
                borderWidth: 1,
                borderColor: colors().line,
                backgroundColor: colors().subtle,
                gap: 8,
              }}
            >
              <Text style={{ fontSize: 11.5, color: colors().muted }}>
                {t('nodesCli.quickLinksHint')}
              </Text>
              <Action
                size="xs"
                variant="ghost"
                icon="terminal"
                id="nodes-cli-go-providers"
                text={t('nodesCli.goProvidersCli')}
                on={() => props.onNavigate?.('Providers')}
              />
              <Action
                size="xs"
                variant="ghost"
                icon="layers"
                id="nodes-cli-go-skills-mcp"
                text={t('nodesCli.goSkillsMcp')}
                on={() => props.onNavigate?.('Skills & MCP')}
              />
            </View>
          </If>
          {/* Quick Mode Bar for fast switching & backward compatibility */}
          <View style={{ ...wrap, gap: 5 }}>
            <Action
              size="xs"
              variant="subtle"
              id="kind-node"
              active={activeKind() === 'node'}
              text={t('p1.filterNodes')}
              on={() => activeKind.set('node')}
            />
            <Action
              size="xs"
              variant="subtle"
              id="kind-cli"
              active={activeKind() === 'cli'}
              text={t('defs.tab.agents')}
              on={() => resetForm('cli')}
            />
            <Action
              size="xs"
              variant="subtle"
              id="MCP Servers"
              active={activeKind() === 'mcp'}
              text={t('defs.tab.mcp')}
              on={() => resetForm('mcp')}
            />
            <Action
              size="xs"
              variant="subtle"
              id="kind-recipe"
              active={activeKind() === 'recipe'}
              text={t('defs.tab.recipes')}
              on={() => resetForm('recipe')}
            />
            <Action
              size="xs"
              variant="subtle"
              id="kind-ssh"
              active={activeKind() === 'ssh'}
              text={t('p1.filterSsh')}
              on={() => resetForm('ssh')}
            />
            <Action size="xs" variant="ghost" icon="refresh" id="Load config" text={t('defs.loadConfig')} on={loadConfig} />
          </View>

          {/* NODE CONFIGURATION */}
          <If when={activeKind() === 'node'}>
            <View style={{ gap: 12 }}>
              {/* Paired Cloud Nodes */}
              <If when={w.account() && w.cloud.nodes().length > 0}>
                <View style={{ gap: 6 }}>
                  <Text style={label}>{t('nodes.pairedSection')}</Text>
                  <Each of={w.cloud.nodes()}>
                    {(node) => (
                      <View
                        style={{
                          ...row,
                          paddingHorizontal: 10,
                          paddingVertical: 7,
                          borderRadius: 8,
                          backgroundColor: colors().subtle,
                          gap: 8,
                        }}
                      >
                        <StatusDot tone={node().online ? 'online' : 'idle'} size={5.5} />
                        <Text style={{ flex: 1, color: colors().ink, fontSize: 12.5, numberOfLines: 1 }}>
                          {node().display_name +
                            ' · ' +
                            (node().online ? t('common.online') : t('common.offline')) +
                            ' · ' +
                            tPolicy(node().security_mode)}
                        </Text>
                        <If when={!node().is_cloud_workspace}>
                          <Action
                            size="xs"
                            id="Unpair"
                            text={t('nodes.unpair')}
                            danger
                            on={() => void unpairNode(node().node_id)}
                          />
                        </If>
                      </View>
                    )}
                  </Each>
                </View>
              </If>

              {/* This Machine: Security Mode, 1-click Cloud Access, Allowed Folders */}
              <If when={w.info()} else={<Text style={label}>{t('nodes.nativeHint')}</Text>}>
                {(info) => (
                  <View style={{ gap: 12 }}>
                    <View style={{ gap: 6 }}>
                      <Text style={label}>
                        {t('nodes.thisMachine', { name: info().node.display_name })}
                      </Text>
                      <View style={wrap}>
                        <Each of={Object.keys(policies) as Policy[]}>
                          {(mode) => (
                            <Action
                              size="xs"
                              id={policies[mode()]}
                              text={tPolicy(mode())}
                              active={mode() === info().node.security_mode}
                              on={() => void w.run(() => w.policy(mode()))}
                            />
                          )}
                        </Each>
                      </View>
                      <Text style={{ fontSize: 11.5, color: colors().muted }}>
                        {t('nodes.policyHint')}
                      </Text>
                    </View>

                    {/* 1-click Cloud connection card */}
                    <View
                      style={{
                        ...row,
                        flexWrap: 'wrap',
                        paddingHorizontal: 12,
                        paddingVertical: 10,
                        borderRadius: 10,
                        backgroundColor: colors().subtle,
                        borderWidth: 1,
                        borderColor: colors().line,
                        gap: 10,
                      }}
                    >
                      <View style={{ flex: 1, minWidth: 180, gap: 2 }}>
                        <Text style={{ fontSize: 12.5, fontWeight: 600, color: colors().ink }}>
                          {w.isThisMachineConnectedToCloud()
                            ? t('account.thisMacConnected')
                            : w.account()
                              ? t('account.thisMacLocalOnly')
                              : t('nodes.signInToConnectHint')}
                        </Text>
                      </View>
                      <If
                        when={w.account()}
                        else={
                          <If when={props.onNavigate}>
                            <Action
                              size="xs"
                              primary
                              id="nodes-go-account-btn"
                              text={t('nodes.goAccountSettings')}
                              on={() => props.onNavigate?.('Account')}
                            />
                          </If>
                        }
                      >
                        <If
                          when={w.isThisMachineConnectedToCloud()}
                          else={
                            <Action
                              size="xs"
                              primary
                              id="nodes-connect-cloud-btn"
                              text={t('nodes.connectCurrentCloud')}
                              on={() => void w.run(() => w.connectThisMachineToCloud())}
                            />
                          }
                        >
                          <Action
                            size="xs"
                            id="Forget local pairing"
                            text={t('nodes.unpair')}
                            danger
                            on={() => void w.run(() => w.unpairThisMachineFromCloud())}
                          />
                        </If>
                      </If>
                    </View>

                    {/* Allowed workspace directories + native directory picker */}
                    <View style={{ gap: 6 }}>
                      <View style={{ ...row, justifyContent: 'space-between', gap: 8 }}>
                        <Text style={label}>{t('nodes.allowedSection')}</Text>
                        <Action
                          size="xs"
                          variant="subtle"
                          icon="folderOpen"
                          id="nodes-choose-root-btn"
                          text={t('nodes.chooseFolder')}
                          on={chooseLocalRoot}
                        />
                      </View>
                      <Each of={roots()}>
                        {(path) => (
                          <View
                            style={{
                              ...row,
                              paddingHorizontal: 10,
                              paddingVertical: 6,
                              borderRadius: 8,
                              backgroundColor: colors().subtle,
                              gap: 8,
                            }}
                          >
                            <Icon name="folder" size={12.5} color={colors().muted} />
                            <Text style={{ flex: 1, color: colors().ink, fontSize: 12.5, numberOfLines: 1 }}>
                              {path()}
                            </Text>
                            <Action
                              size="xs"
                              danger
                              id="Remove root"
                              text={t('nodes.removeRoot')}
                              on={() =>
                                void w.run(() => w.roots(roots().filter((r) => r !== path())))
                              }
                            />
                          </View>
                        )}
                      </Each>
                    </View>
                  </View>
                )}
              </If>

              {/* Consolidated Manual & CLI Pairing Menu */}
              <View style={{ gap: 8, borderTopWidth: 1, borderColor: colors().line, paddingTop: 8 }}>
                <View style={row}>
                  <Action
                    size="xs"
                    variant="subtle"
                    icon="chevronDown"
                    id="nodes-manual-menu-btn"
                    active={manualPanelOpen()}
                    text={t('nodes.manualMenuBtn')}
                    on={() => manualPanelOpen.update((v) => !v)}
                  />
                </View>

                <If when={manualPanelOpen()}>
                  <FluidReveal
                    testID="nodes-manual-panel"
                    offsetY={-4}
                    style={{
                      backgroundColor: colors().subtle,
                      borderWidth: 1,
                      borderColor: colors().line,
                      borderRadius: 10,
                      padding: 12,
                      gap: 12,
                    }}
                  >
                    <If when={w.account()}>
                      <View style={{ gap: 8 }}>
                        <View style={row}>
                          <Action
                            size="xs"
                            variant="subtle"
                            id="Generate pairing code"
                            text={t('nodes.generateCode')}
                            on={createPairCode}
                          />
                        </View>
                        <If when={pairing()}>
                          {(ticket) => (
                            <View style={{ gap: 6 }}>
                              <View selectable>
                                <Text style={{ fontSize: 22, fontWeight: 700, fontFamily: 'monospace', color: colors().ink }}>
                                  {ticket().code}
                                </Text>
                                <Text style={label}>{pairCommand(ticket().code)}</Text>
                              </View>
                              <Action
                                size="xs"
                                id="Copy command"
                                text={t('nodes.copyCommand')}
                                on={() =>
                                  void w.run(async () => {
                                    await Clipboard.writeText(pairCommand(ticket().code));
                                  })
                                }
                              />
                            </View>
                          )}
                        </If>
                      </View>
                    </If>

                    <If when={w.info()}>
                      {(info) => (
                        <View style={{ gap: 10 }}>
                          <If when={!info().paired_id && info().hub_enabled}>
                            <View style={{ gap: 6 }}>
                              <Field value={pairOrigin} id="pair-origin" title={t('nodes.pairOrigin')} />
                              <Field value={pairCode} id="claim-code" title={t('nodes.claimCode')} />
                              <View style={row}>
                                <Action
                                  size="xs"
                                  id="Connect this machine"
                                  text={t('nodes.connectMachine')}
                                  on={claimPair}
                                />
                              </View>
                            </View>
                          </If>
                          <View style={{ ...row, gap: 6, alignItems: 'flex-end' }}>
                            <View style={{ flex: 1 }}>
                              <Field title={t('nodes.absDir')} id="workspace-root" value={newRoot} />
                            </View>
                            <Action
                              size="xs"
                              primary
                              id="Allow workspace"
                              text={t('nodes.allowWorkspace')}
                              on={() =>
                                void w.run(() => {
                                  w.roots([...new Set([...roots(), newRoot().trim()])]);
                                  newRoot.set('');
                                })
                              }
                            />
                          </View>
                        </View>
                      )}
                    </If>
                  </FluidReveal>
                </If>
              </View>
            </View>
          </If>

          {/* SSH HOST CONFIGURATION */}
          <If when={activeKind() === 'ssh'}>
            <View style={{ gap: 8 }}>
              <FilledField id="p1-ssh-label" label={t('ssh.label')} value={sshLabel()} onChange={(v) => sshLabel.set(v)} />
              <View style={{ ...row, gap: 8 }}>
                <View style={{ flex: 2 }}>
                  <FilledField id="p1-ssh-host" label={t('ssh.host')} value={sshHost()} onChange={(v) => sshHost.set(v)} />
                </View>
                <View style={{ flex: 1 }}>
                  <FilledField id="p1-ssh-port" label={t('ssh.port')} value={sshPort()} onChange={(v) => sshPort.set(v)} />
                </View>
              </View>
              <FilledField id="p1-ssh-user" label={t('ssh.user')} value={sshUser()} onChange={(v) => sshUser.set(v)} />
              <FilledField id="p1-ssh-dir" label={t('ssh.defaultDir')} value={sshDefaultDir()} onChange={(v) => sshDefaultDir.set(v)} />
              <If when={moreOpen()}>
                <FilledField id="p1-ssh-key" label={t('ssh.identityFile')} value={sshKey()} onChange={(v) => sshKey.set(v)} />
                <FilledField id="p1-ssh-jump" label={t('ssh.jumpHost')} value={sshJump()} onChange={(v) => sshJump.set(v)} />
                <FilledField id="p1-ssh-fwd" label={t('ssh.localForwards')} value={sshForwards()} onChange={(v) => sshForwards.set(v)} />
              </If>

              <SectionBlock title={t('sshDaemon.section')} id="ssh-daemon-upgrade-section">
                <View style={{ ...wrap, gap: 6 }}>
                  <Action
                    size="xs"
                    variant="subtle"
                    id="ssh-probe-daemon-btn"
                    text={t('sshDaemon.probeBtn')}
                    disabled={sshDaemonBusy() || targetNodeId() !== 'local' || !(sshId().trim() || sshHost().trim())}
                    on={() => {
                      const hid = sshId().trim() || sshHost().trim();
                      if (!hid) return;
                      sshDaemonBusy.set(true);
                      sshDaemonError.set('');
                      void w
                        .requestLocal({ op: 'ssh.daemon_probe', ssh_host_id: hid })
                        .then((r) => {
                          if (r.op === 'ssh.daemon_status') sshDaemonStatus.set(r.status);
                        })
                        .catch((e) => sshDaemonError.set(e instanceof Error ? e.message : String(e)))
                        .finally(() => sshDaemonBusy.set(false));
                    }}
                  />
                  <Action
                    size="xs"
                    primary
                    id="ssh-deploy-daemon-btn"
                    text={t('sshDaemon.deployBtn')}
                    disabled={sshDaemonBusy() || targetNodeId() !== 'local' || !(sshId().trim() || sshHost().trim())}
                    on={() => {
                      const hid = sshId().trim() || sshHost().trim();
                      if (!hid) return;
                      sshDaemonBusy.set(true);
                      sshDaemonError.set('');
                      void w
                        .requestLocal({
                          op: 'ssh.daemon_deploy',
                          ssh_host_id: hid,
                          install_method: sshDaemonStatus()?.ssh_host_id === hid ? installMethod() : 'start_existing',
                        })
                        .then((r) => {
                          if (r.op === 'ssh.daemon_status') sshDaemonStatus.set(r.status);
                        })
                        .catch((e) => sshDaemonError.set(e instanceof Error ? e.message : String(e)))
                        .finally(() => sshDaemonBusy.set(false));
                    }}
                  />
                </View>
                <If when={sshDaemonError()}>
                  <Text style={{ fontSize: 11.5, color: colors().danger }}>{sshDaemonError()}</Text>
                </If>
                <If when={sshDaemonStatus()}>
                  {(st) => (
                    <View
                      testID="ssh-daemon-status"
                      style={{
                        gap: 4,
                        paddingTop: 6,
                        borderTopWidth: 1,
                        borderColor: colors().line,
                      }}
                    >
                      <View style={{ ...wrap, gap: 8 }}>
                        <Text
                          style={{
                            fontFamily: 'monospace',
                            fontSize: 11.5,
                            fontWeight: 600,
                            color: colors().ink,
                          }}
                        >
                          {`${st().os}/${st().arch}`}
                        </Text>
                        <Text
                          style={{
                            fontFamily: 'monospace',
                            fontSize: 11.5,
                            color: colors().secondary,
                          }}
                        >
                          {st().negikod_installed
                            ? 'negikod ' + (st().negikod_version?.replace(/^negikod /, '') || st().negikod_path || '')
                            : t('sshDaemon.notInstalled')}
                        </Text>
                        <Text
                          style={{
                            fontSize: 11,
                            fontWeight: 600,
                            color: st().daemon_running ? colors().jade : colors().amber,
                          }}
                        >
                          {st().daemon_running ? t('sshDaemon.running') : t('sshDaemon.stopped')}
                        </Text>
                      </View>
                      <Text style={{ fontSize: 11.5, color: colors().secondary }}>{st().detail}</Text>
                      <If when={!st().negikod_installed}>
                        <Segments
                          size="xs"
                          items={['start_existing', 'cargo_install', 'release_script']}
                          labels={{ start_existing: 'negikod start', cargo_install: 'cargo install', release_script: 'install-negikod.sh' }}
                          testIDs={{ cargo_install: 'ssh-install-cargo', release_script: 'ssh-install-release' }}
                          value={installMethod()}
                          set={(method) => installMethod.set(method)}
                        />
                      </If>
                    </View>
                  )}
                </If>
              </SectionBlock>
            </View>
          </If>

          {/* CLI AGENT / MCP / RECIPE CONFIGURATION */}
          <If when={activeKind() === 'cli' || activeKind() === 'mcp' || activeKind() === 'recipe'}>
            <View style={{ gap: 8 }}>
              <View style={{ ...row, gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <FilledField id="config-id" label={t('defs.id')} value={defId()} onChange={(v) => defId.set(v)} />
                </View>
                <View style={{ flex: 1 }}>
                  <FilledField id="config-label" label={t('defs.label')} value={defLabel()} onChange={(v) => defLabel.set(v)} />
                </View>
              </View>

              <If when={activeKind() === 'cli'}>
                <Segments
                  items={['ACP', 'Pi RPC']}
                  labels={{ ACP: t('defs.driver.acp'), 'Pi RPC': t('defs.driver.pi_rpc') }}
                  value={defDriver() === 'pi_rpc' ? 'Pi RPC' : 'ACP'}
                  set={(v) => defDriver.set(v === 'Pi RPC' ? 'pi_rpc' : 'acp')}
                />
              </If>

              <If when={activeKind() === 'mcp'}>
                <View style={{ ...wrap, gap: 6 }}>
                  <Flag id="Enabled" text={t('defs.mcpEnabled')} checked={mcpEnabled()} set={(v) => mcpEnabled.set(v)} />
                  <Segments
                    items={['Stdio', 'HTTP']}
                    labels={{ Stdio: t('defs.transport.stdio'), HTTP: t('defs.transport.http') }}
                    value={mcpTransport() === 'http' ? 'HTTP' : 'Stdio'}
                    set={(v) => mcpTransport.set(v === 'HTTP' ? 'http' : 'stdio')}
                  />
                </View>
                <ChipField
                  label={t('p1.enabledCaps')}
                  options={[
                    { id: 'tools', label: 'Tools' },
                    { id: 'resources', label: 'Resources' },
                    { id: 'prompts', label: 'Prompts' },
                  ]}
                  selected={mcpCaps()}
                  onToggle={(id) =>
                    mcpCaps.update((cur) =>
                      cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id],
                    )
                  }
                />
              </If>

              <If when={activeKind() !== 'mcp' || mcpTransport() === 'stdio'}>
                <FilledField id="config-command" label={t('defs.command')} value={defCmd()} onChange={(v) => defCmd.set(v)} />
                <FilledField
                  id="config-args"
                  label={t('defs.args')}
                  value={defArgs()}
                  placeholder='["--acp"]'
                  onChange={(v) => defArgs.set(v)}
                />
              </If>

              <If when={activeKind() === 'mcp' && mcpTransport() === 'http'}>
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

              <If when={activeKind() === 'recipe'}>
                <Flag id="Run in PTY" text={t('defs.runInPty')} checked={defPty()} set={(v) => defPty.set(v)} />
              </If>

              <If when={moreOpen() || activeKind() === 'cli'}>
                <View style={{ ...row, gap: 8 }}>
                  <View style={{ flex: 2 }}>
                    <FilledField
                      id="config-env"
                      label={t('defs.env') + ' (${SECRET:NAME})'}
                      value={defEnv()}
                      placeholder='{"TOKEN":"${SECRET:MY_KEY}"}'
                      onChange={(v) => defEnv.set(v)}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <FilledField
                      id="config-timeout"
                      label={t('p1.timeoutLabel')}
                      value={defTimeout()}
                      onChange={(v) => defTimeout.set(v.replace(/[^0-9]/g, ''))}
                    />
                  </View>
                </View>
              </If>
            </View>
          </If>
        </View>
      }
      detailFooter={
        activeKind() !== 'node'
          ? {
              saveId:
                activeKind() === 'cli'
                  ? 'Save agent'
                  : activeKind() === 'mcp'
                    ? 'Save MCP server'
                    : activeKind() === 'recipe'
                      ? 'Save recipe'
                      : 'save-ssh-p1',
              saveLabel:
                activeKind() === 'cli'
                  ? t('defs.saveAgent')
                  : activeKind() === 'mcp'
                    ? t('defs.saveMcp')
                    : activeKind() === 'recipe'
                      ? t('defs.saveRecipe')
                      : t('ssh.saveHost'),
              onSave: saveActive,
              hasMore: true,
              moreOpen,
              onClone: editingExisting()
                ? () => {
                    editingExisting.set(false);
                    selectedKey.set(null);
                    defId.set(defId() + '-copy');
                    defLabel.set(defLabel() + ' Copy');
                  }
                : undefined,
              onExportJson: () => {
                void Clipboard.writeText(
                  JSON.stringify(
                    { kind: activeKind(), id: defId() || sshId(), label: defLabel() || sshLabel() },
                    null,
                    2,
                  ),
                );
              },
              onDelete: editingExisting() ? deleteActive : undefined,
            }
          : undefined
      }
      capabilityCard={
        <CapabilityTestCard
          idPrefix="nodes-cli"
          capabilities={
            activeKind() === 'mcp'
              ? [
                  { id: 'probe', label: 'Enumerate Tools / Resources / Prompts', placeholder: '{}' },
                  { id: 'call_tool', label: 'Call First Tool', placeholder: '{"query":"ping"}' },
                ]
              : activeKind() === 'cli'
                ? [{ id: 'probe', label: 'CLI Version & Handshake Probe', placeholder: '--version' }]
                : activeKind() === 'ssh'
                  ? [{ id: 'probe', label: 'SSH Handshake & Latency Probe', placeholder: 'uname -a' }]
                  : [{ id: 'probe', label: 'Node Health & Roots Probe', placeholder: 'status' }]
          }
          selectedCap={testCap}
          testInput={testInput}
          running={testRunning}
          result={testResult}
          onRun={runCapabilityTest}
        />
      }
    />
  );
}
