import { View, Text, signal } from 'nsh';
import { Field, Action, Flag, Segments, card, row, wrap, label } from './kit';
import type { AgentDefinition, RecipeDefinition, NodeConfig } from '../types';
import type { Workspace } from '../workspace';
export function Definitions(props: { w: Workspace }) {
  const { w } = props;
  const node = signal(w.nodes[0]?.node_id ?? ''),
    state = signal<NodeConfig | null>(null),
    kind = signal('Agents'),
    id = signal(''),
    name = signal(''),
    command = signal(''),
    args = signal(''),
    env = signal(''),
    pty = signal(false),
    editing = signal(false);
  const agent = () => kind() === 'Agents';
  const reset = () => {
    editing.set(false);
    id.set('');
    name.set('');
    command.set('');
    args.set('');
    env.set('');
    pty.set(false);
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
  const edit = (d: AgentDefinition | RecipeDefinition) => {
    editing.set(true);
    id.set(d.id);
    name.set(d.label);
    command.set(d.command);
    args.set(JSON.stringify(d.args));
    if ('env' in d) env.set(JSON.stringify(d.env));
    else pty.set(d.run_in_pty);
  };
  const save = () => {
    try {
      const argv = args().trim() ? JSON.parse(args()) : [];
      if (!Array.isArray(argv) || argv.some((s) => typeof s !== 'string'))
        throw Error('Args must be a JSON array of strings');
      const variables = env().trim() ? JSON.parse(env()) : {};
      if (
        !variables ||
        Array.isArray(variables) ||
        typeof variables !== 'object' ||
        Object.values(variables).some((s) => typeof s !== 'string')
      )
        throw Error('Environment must be a JSON object of strings');
      const item = { id: id().trim(), label: name().trim(), command: command().trim(), args: argv };
      if (!item.id || !item.label || !item.command) throw Error('Enter ID, label and command');
      void request(
        agent()
          ? { op: 'local.agent_upsert', agent: { ...item, env: variables } }
          : { op: 'local.recipe_upsert', recipe: { ...item, run_in_pty: pty() } },
      );
    } catch (e) {
      w.fail(e);
    }
  };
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
                reset();
                void load();
              }}
            />
          )}
        </Each>
        <Action icon="refresh" text="Load config" on={load} />
      </View>
      <Segments
        items={['Agents', 'Recipes']}
        value={kind()}
        set={(v) => {
          kind.set(v);
          reset();
        }}
      />
      <If
        when={state()}
        else={<Text style={label}>Choose an online machine to load its configuration.</Text>}
      >
        <Each
          of={
            (agent() ? state()?.agents : state()?.recipes) as
              (AgentDefinition | RecipeDefinition)[] | undefined
          }
        >
          {(d) => (
            <View style={row}>
              <Text style={{ ...label, flex: 1 }}>{d().label + ' · ' + d().id}</Text>
              <Action icon="edit" text={'Edit ' + d().id} on={() => edit(d())} />
              <Action
                icon="trash"
                danger
                text={'Remove ' + d().id}
                on={() =>
                  request(
                    agent()
                      ? { op: 'local.agent_remove', agent_id: d().id }
                      : { op: 'local.recipe_remove', recipe_id: d().id },
                  )
                }
              />
            </View>
          )}
        </Each>
        <View style={card}>
          <Text style={label}>
            {(editing() ? 'EDIT ' : 'ADD ') + (agent() ? 'ACP AGENT' : 'RECIPE')}
          </Text>
          <If when={!editing()} else={<Text style={label}>{id()}</Text>}>
            <Field id="config-id" title="ID" value={id} />
          </If>
          <Field id="config-label" title="Label" value={name} />
          <Field id="config-command" title="Command" value={command} />
          <Field id="config-args" title="Arguments · JSON array" value={args} placeholder='["--acp"]' />
          <If when={agent()} else={<Flag text="Run in PTY" checked={pty()} set={(v) => pty.set(v)} />}>
            <Field
              id="config-env"
              title="Environment · JSON key-values"
              value={env}
              placeholder='{"MODE":"dev"}'
            />
          </If>
          <View style={row}>
            <Action primary text={agent() ? 'Save agent' : 'Save recipe'} on={save} />
            <If when={editing()}>
              <Action text="Cancel edit" on={reset} />
            </If>
          </View>
        </View>
      </If>
    </View>
  );
}
