import { View, Text, signal } from 'nsh';
import { Field, Action, Flag, Segments, card, row, wrap, label } from './kit';
import type {
  AgentDefinition,
  AgentDriver,
  McpServerDefinition,
  McpToolSpec,
  NodeConfig,
  RecipeDefinition,
} from '../types';
import type { Workspace } from '../workspace';

export function Definitions(props: { w: Workspace }) {
  const { w } = props;
  const node = signal(w.nodes[0]?.node_id ?? ''),
    state = signal<NodeConfig | null>(null),
    kind = signal<'Agents' | 'Recipes' | 'MCP Servers'>('Agents'),
    id = signal(''),
    name = signal(''),
    driver = signal<AgentDriver>('acp'),
    command = signal(''),
    args = signal(''),
    env = signal(''),
    pty = signal(false),
    mcpTransport = signal<'stdio' | 'http'>('stdio'),
    mcpUrl = signal(''),
    mcpHeaders = signal(''),
    mcpEnabled = signal(true),
    probed = signal<Record<string, McpToolSpec[]>>({}),
    editing = signal(false);

  const isAgent = () => kind() === 'Agents';
  const isRecipe = () => kind() === 'Recipes';
  const isMcp = () => kind() === 'MCP Servers';

  const reset = () => {
    editing.set(false);
    id.set('');
    name.set('');
    driver.set('acp');
    command.set('');
    args.set('');
    env.set('');
    pty.set(false);
    mcpTransport.set('stdio');
    mcpUrl.set('');
    mcpHeaders.set('');
    mcpEnabled.set(true);
  };

  const request = (payload: object) =>
    w.run(async () => {
      const current = node();
      const r = await w.studio.request(current, payload);
      if (r.op !== 'local.config_state') throw Error('Expected live configuration');
      if (node() === current) {
        state.set(r);
        reset();
      }
    });

  const load = () => request({ op: 'local.config_get' });
  queueMicrotask(() => {
    if (node()) void load();
  });

  const editAgentOrRecipe = (d: AgentDefinition | RecipeDefinition) => {
    editing.set(true);
    id.set(d.id);
    name.set(d.label);
    command.set(d.command);
    args.set(JSON.stringify(d.args));
    if ('env' in d) {
      env.set(JSON.stringify(d.env));
      driver.set(d.driver ?? 'acp');
    } else {
      pty.set(d.run_in_pty);
    }
  };

  const editMcp = (m: McpServerDefinition) => {
    editing.set(true);
    id.set(m.id);
    name.set(m.label);
    mcpEnabled.set(m.enabled);
    if (m.transport.type === 'stdio') {
      mcpTransport.set('stdio');
      command.set(m.transport.command);
      args.set(JSON.stringify(m.transport.args ?? []));
      env.set(JSON.stringify(m.transport.env ?? {}));
    } else {
      mcpTransport.set('http');
      mcpUrl.set(m.transport.url);
      mcpHeaders.set(JSON.stringify(m.transport.headers ?? {}));
    }
  };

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

  const save = () => {
    try {
      if (isMcp()) {
        const sid = id().trim(),
          labelText = name().trim();
        if (!sid || !labelText) throw Error('Enter ID and label');
        const transport =
          mcpTransport() === 'stdio'
            ? {
                type: 'stdio' as const,
                command: command().trim(),
                args: parseJsonArray(args()),
                env: parseJsonObj(env(), 'Environment'),
              }
            : {
                type: 'http' as const,
                url: mcpUrl().trim(),
                headers: parseJsonObj(mcpHeaders(), 'Headers'),
              };
        if (transport.type === 'stdio' && !transport.command) throw Error('Enter MCP command');
        if (transport.type === 'http' && !transport.url) throw Error('Enter MCP URL');
        void request({
          op: 'local.mcp_upsert',
          server: { id: sid, label: labelText, enabled: mcpEnabled(), transport },
        });
        return;
      }

      const argv = parseJsonArray(args());
      const variables = parseJsonObj(env(), 'Environment');
      const item = { id: id().trim(), label: name().trim(), command: command().trim(), args: argv };
      if (!item.id || !item.label || !item.command) throw Error('Enter ID, label and command');
      void request(
        isAgent()
          ? { op: 'local.agent_upsert', agent: { ...item, driver: driver(), env: variables } }
          : { op: 'local.recipe_upsert', recipe: { ...item, run_in_pty: pty() } },
      );
    } catch (e) {
      w.fail(e);
    }
  };

  const probeMcp = (serverId: string) =>
    w.run(async () => {
      const r = await w.studio.request(node(), { op: 'local.mcp_tools_list', server_id: serverId });
      if (r.op !== 'local.mcp_tools') throw Error('Unexpected MCP probe response');
      probed.update((prev) => ({ ...prev, [serverId]: r.tools }));
    });

  return (
    <View style={{ gap: 12 }}>
      <View style={wrap}>
        <Each of={w.nodes}>
          {(n) => (
            <Action
              icon="cpu"
              text={n().display_name}
              active={node() === n().node_id}
              on={() => {
                node.set(n().node_id);
                state.set(null);
                probed.set({});
                reset();
                void load();
              }}
            />
          )}
        </Each>
        <Action icon="refresh" text="Load config" on={load} />
      </View>
      <Segments
        items={['Agents', 'Recipes', 'MCP Servers']}
        value={kind()}
        set={(v) => {
          kind.set(v as 'Agents' | 'Recipes' | 'MCP Servers');
          reset();
        }}
      />
      <If
        when={state()}
        else={<Text style={label}>Choose an online machine to load its configuration.</Text>}
      >
        <If when={!isMcp()}>
          <Each
            of={
              (isAgent() ? state()?.agents : state()?.recipes) as
                | (AgentDefinition | RecipeDefinition)[]
                | undefined
            }
          >
            {(d) => (
              <View style={row}>
                <Text style={{ ...label, flex: 1 }}>
                  {d().label +
                    ' · ' +
                    d().id +
                    ('driver' in d() && (d() as AgentDefinition).driver === 'pi_rpc' ? ' (Pi RPC)' : '')}
                </Text>
                <Action icon="edit" text={'Edit ' + d().id} on={() => editAgentOrRecipe(d())} />
                <Action
                  icon="trash"
                  danger
                  text={'Remove ' + d().id}
                  on={() =>
                    request(
                      isAgent()
                        ? { op: 'local.agent_remove', agent_id: d().id }
                        : { op: 'local.recipe_remove', recipe_id: d().id },
                    )
                  }
                />
              </View>
            )}
          </Each>
        </If>

        <If when={isMcp()}>
          <Each of={state()?.mcp_servers ?? []} key={(m) => m.id}>
            {(m) => (
              <View style={{ gap: 4 }}>
                <View style={wrap}>
                  <Text style={{ ...label, flex: 1 }}>
                    {m().label +
                      ' · ' +
                      m().id +
                      ' (' +
                      m().transport.type +
                      (m().enabled ? '' : ', disabled') +
                      ')'}
                  </Text>
                  <Action
                    icon="refresh"
                    text={'Probe Tools ' + m().id}
                    on={() => void probeMcp(m().id)}
                  />
                  <Action icon="edit" text={'Edit ' + m().id} on={() => editMcp(m())} />
                  <Action
                    icon="trash"
                    danger
                    text={'Remove ' + m().id}
                    on={() => request({ op: 'local.mcp_remove', server_id: m().id })}
                  />
                </View>
                <If when={probed()[m().id]}>
                  {(tools) => (
                    <Text style={{ ...label, paddingLeft: 8 }}>
                      {'Tools: ' +
                        (tools().length ? tools().map((t) => t.name).join(', ') : '(none)')}
                    </Text>
                  )}
                </If>
              </View>
            )}
          </Each>
        </If>

        <View style={card}>
          <Text style={label}>
            {(editing() ? 'EDIT ' : 'ADD ') +
              (isAgent() ? 'CLI AGENT' : isRecipe() ? 'RECIPE' : 'MCP SERVER')}
          </Text>
          <If when={!editing()} else={<Text style={label}>{id()}</Text>}>
            <Field id="config-id" title="ID" value={id} />
          </If>
          <Field id="config-label" title="Label" value={name} />

          <If when={isAgent()}>
            <Text style={label}>DRIVER</Text>
            <Segments
              items={['ACP', 'Pi RPC']}
              value={driver() === 'pi_rpc' ? 'Pi RPC' : 'ACP'}
              set={(v) => driver.set(v === 'Pi RPC' ? 'pi_rpc' : 'acp')}
            />
          </If>

          <If when={isMcp()}>
            <Flag text="Enabled" checked={mcpEnabled()} set={(v) => mcpEnabled.set(v)} />
            <Segments
              items={['Stdio', 'HTTP']}
              value={mcpTransport() === 'http' ? 'HTTP' : 'Stdio'}
              set={(v) => mcpTransport.set(v === 'HTTP' ? 'http' : 'stdio')}
            />
          </If>

          <If when={!isMcp() || mcpTransport() === 'stdio'}>
            <Field id="config-command" title="Command" value={command} />
            <Field
              id="config-args"
              title="Arguments · JSON array"
              value={args}
              placeholder={driver() === 'pi_rpc' ? '["--mode","rpc"]' : '["--acp"]'}
            />
          </If>

          <If when={isAgent() || (isMcp() && mcpTransport() === 'stdio')}>
            <Field
              id="config-env"
              title="Environment · JSON key-values"
              value={env}
              placeholder='{"MODE":"dev"}'
            />
          </If>

          <If when={isRecipe()}>
            <Flag text="Run in PTY" checked={pty()} set={(v) => pty.set(v)} />
          </If>

          <If when={isMcp() && mcpTransport() === 'http'}>
            <Field
              id="mcp-url"
              title="MCP HTTP Endpoint URL"
              value={mcpUrl}
              placeholder="https://mcp.example.org/mcp"
            />
            <Field
              id="mcp-headers"
              title="Headers · JSON key-values"
              value={mcpHeaders}
              placeholder='{"Authorization":"Bearer ..."}'
            />
          </If>

          <View style={row}>
            <Action
              primary
              text={isAgent() ? 'Save agent' : isRecipe() ? 'Save recipe' : 'Save MCP server'}
              on={save}
            />
            <If when={editing()}>
              <Action text="Cancel edit" on={reset} />
            </If>
          </View>
        </View>
      </If>
    </View>
  );
}
