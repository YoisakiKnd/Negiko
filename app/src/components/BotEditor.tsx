import { Text, View, signal, type Signal } from 'nsh';
import { Input, Slider } from 'nsh/base';
import { Action, Field, Flag, Segments, Sheet, row, wrap, label, card } from './kit';
import { colors } from '../theme';
import type { Workspace } from '../workspace';
import { newBot, type BotSpec, type Resident } from '../resident';
import { joinPath } from '../studio';
import type { FileEntry } from '../types';
export function Tune(props: { spec: Signal<BotSpec> }) {
  const { spec } = props;
  const set = (patch: Partial<BotSpec>) => spec.update((b) => ({ ...b, ...patch }));
  const effort = ['Auto', 'Low', 'Med', 'High'];
  const values = ['', 'low', 'medium', 'high'];
  return (
    <View style={{ gap: 10 }}>
      <Text style={label}>System prompt</Text>
      <Input
        testID="system-prompt"
        multiline
        style={{
          height: 66,
          padding: 9,
          borderRadius: 8,
          color: colors().ink,
          backgroundColor: colors().canvas,
        }}
        value={spec().system_prompt}
        onChange={(e) => set({ system_prompt: e.value })}
        placeholder="How should this Bot work?"
      />
      <If when={spec().backend === 'api'}>
        <Flag text="Enable Workspace Tools" checked={spec().tools} set={(tools) => set({ tools })} />
        <Flag
          text="Enable Web Search & Fetch"
          checked={!!spec().web_tools}
          set={(web_tools) => set({ web_tools })}
        />
        <Flag
          text="Auto-load AGENTS.md / CLAUDE.md"
          checked={spec().project_rules !== false}
          set={(project_rules) => set({ project_rules })}
        />
        <Flag
          text="Enable MCP Tools"
          checked={!!spec().mcp_tools}
          set={(mcp_tools) => set({ mcp_tools })}
        />
        <Text style={label}>Reasoning effort</Text>
        <Segments
          items={effort}
          value={effort[values.indexOf(spec().effort)]}
          set={(v) => set({ effort: values[effort.indexOf(v)] })}
        />
        <Text style={label}>{'Temperature · ' + spec().temperature.toFixed(2)}</Text>
        <Slider
          accessibilityLabel="Temperature"
          min={0}
          max={2}
          step={0.05}
          value={spec().temperature}
          onChange={(e) => set({ temperature: Number(e.value) })}
        />
        <View style={row}>
          <Each of={['budget', 'max'] as const}>
            {(key) => (
              <View style={{ gap: 5, flex: 1 }}>
                <Text style={label}>{key() === 'budget' ? 'Thinking budget' : 'Max tokens'}</Text>
                <Input
                  testID={key()}
                  placeholder="Auto"
                  value={spec()[key()]}
                  onChange={(e) => set({ [key()]: e.value.replace(/[^0-9]/g, '') })}
                  style={{
                    padding: 8,
                    backgroundColor: colors().canvas,
                    color: colors().ink,
                    borderRadius: 7,
                  }}
                />
              </View>
            )}
          </Each>
        </View>
        <Flag text="Parse <think>" checked={spec().parse} set={(parse) => set({ parse })} />
      </If>
    </View>
  );
}
export function BotEditor(props: { w: Workspace; bot?: Resident; close: () => void }) {
  const { w, bot, close } = props;
  const nodes = () => w.link.nodes().filter((n) => n.online);
  const first = nodes()[0];
  const choice = w.choices[0];
  const start = bot?.spec() ?? {
    ...newBot('', first?.node_id ?? ''),
    workspace_dir: first?.allowed_roots[0] ?? '',
    agent: first?.agents[0] ?? '',
    model: choice?.model ?? '',
    provider_id: choice?.provider.provider_id ?? '',
  };
  const spec = signal(start),
    name = signal(start.name),
    badge = signal(start.badge),
    folder = signal(start.workspace_dir),
    auto = signal(!bot && start.node_id === 'local'),
    dirs = signal<FileEntry[]>([]),
    confirm = signal(false);
  const machine = () => nodes().find((n) => n.node_id === spec().node_id);
  const patch = (p: Partial<BotSpec>) => spec.update((s) => ({ ...s, ...p }));
  const browse = (path: string) =>
    w.run(async () => {
      const r = await w.studio.request(spec().node_id, { op: 'local.fs_tree', path });
      if (r.op === 'local.fs_entries') {
        folder.set(path);
        auto.set(false);
        dirs.set(r.entries.filter((e) => e.is_dir));
      }
    });
  const save = () =>
    w.run(async () => {
      await w.saveBot(
        { ...spec(), name: name().trim(), badge: badge().slice(0, 2), workspace_dir: folder().trim() },
        bot,
        auto(),
      );
      close();
    });
  return (
    <Sheet title={bot ? 'Edit Bot' : 'New Bot'} close={close} notice={w.notice()}>
      <View style={row}>
        <View style={{ flex: 1 }}>
          <Field title="Name" id="bot-name" value={name} submit={save} />
        </View>
        <View style={{ width: 94 }}>
          <Field title="Badge" id="bot-badge" value={badge} placeholder="AB" />
        </View>
      </View>
      <View style={row}>
        <Text style={label}>Avatar</Text>
        <Each of={['#2563EB', '#0D9488', '#7C3AED', '#BE466E', '#C26328', '#475569']}>
          {(c) => (
            <View
              role="button"
              accessibilityLabel={'Color ' + c()}
              onPress={() => patch({ color: c() })}
              style={{
                height: 27,
                width: 27,
                borderRadius: 14,
                backgroundColor: c(),
                borderWidth: spec().color === c() ? 2 : 0,
                borderColor: colors().ink,
              }}
            />
          )}
        </Each>
      </View>
      <View style={card}>
        <Text style={label}>Target machine</Text>
        <View style={wrap}>
          <Each of={nodes()}>
            {(n) => (
              <Action
                icon="cpu"
                text={n().display_name}
                active={n().node_id === spec().node_id}
                on={() => {
                  patch({ node_id: n().node_id, agent: n().agents[0] ?? '' });
                  folder.set(n().allowed_roots[0] ?? '');
                  auto.set(n().node_id === 'local');
                  dirs.set([]);
                }}
              />
            )}
          </Each>
        </View>
        <If when={!machine()}>
          <Text style={label}>Pair an online machine in Settings first.</Text>
        </If>
        <If when={spec().node_id === 'local'}>
          <Flag text="Auto-create dedicated folder" checked={auto()} set={(v) => auto.set(v)} />
          <Action
            icon="folderOpen"
            text="Browse local folder…"
            on={() =>
              w.run(async () => {
                const path = await w.host!.chooseDirectory();
                if (path) {
                  auto.set(false);
                  folder.set(path);
                }
              })
            }
          />
        </If>
        <If when={!auto()}>
          <Field title="Dedicated workspace" value={folder} id="bot-workspace" />
          <View style={wrap}>
            <Each of={machine()?.allowed_roots}>
              {(r) => <Action icon="folder" text={r()} on={() => browse(r())} />}
            </Each>
          </View>
          <View style={wrap}>
            <Each of={dirs()}>
              {(d) => (
                <Action icon="folder" text={d().name} on={() => browse(joinPath(folder(), d().name))} />
              )}
            </Each>
          </View>
          <Action
            text="Create subfolder"
            icon="plus"
            on={() =>
              w.run(async () => {
                await w.studio.request(spec().node_id, { op: 'local.mkdir', path: folder() });
                dirs.set([]);
              })
            }
          />
          <If when={spec().node_id === 'local'}>
            <Text style={label}>Saving grants this Node access to the selected directory.</Text>
          </If>
        </If>
      </View>
      <Segments
        items={['3-API Endpoint', 'ACP CLI Agent']}
        value={spec().backend === 'api' ? '3-API Endpoint' : 'ACP CLI Agent'}
        set={(v) => patch({ backend: v === '3-API Endpoint' ? 'api' : 'acp' })}
      />
      <View style={wrap}>
        <If
          when={spec().backend === 'api'}
          else={
            <Each of={machine()?.agents}>
              {(a) => (
                <Action
                  text={a()}
                  icon="terminal"
                  active={a() === spec().agent}
                  on={() => patch({ agent: a() })}
                />
              )}
            </Each>
          }
        >
          <Each of={w.choices}>
            {(c) => (
              <Action
                text={c().provider.display_name + ' · ' + c().model}
                active={c().provider.provider_id === spec().provider_id && c().model === spec().model}
                on={() => patch({ provider_id: c().provider.provider_id, model: c().model })}
              />
            )}
          </Each>
          <If when={!w.choices.length}>
            <Action
              text="Configure Providers"
              on={() => {
                close();
                w.settings.set('Providers');
              }}
            />
          </If>
        </If>
      </View>
      <View style={card}>
        <Tune spec={spec} />
      </View>
      <View style={row}>
        <If when={bot}>
          <Action
            danger
            icon="trash"
            text={confirm() ? 'Confirm delete' : 'Delete Bot'}
            on={() => {
              if (!confirm()) confirm.set(true);
              else
                void w.run(async () => {
                  await w.deleteBot(bot!);
                  close();
                });
            }}
          />
        </If>
        <View style={{ flex: 1 }} />
        <Action primary text={bot ? 'Save Bot' : 'Create Bot'} on={save} />
      </View>
    </Sheet>
  );
}
