import { expect, open, test, type StubRequest } from 'nsh/test';
import { formatDroppedFileUris } from './src/components/TerminalPane';
import { hubOrigin } from './src/Transport';
import type { Provider } from './src/types';

const base = 'http://127.0.0.1:8787/api/v1/';
const waitingNativeId = '09913c6e-f026-4921-be88-63f459ea6244';
const user = { id: 'u', username: 'operator', role: 'admin', daily_token_quota: null };
async function signedIn(
  platform: 'macos' | 'ios' = 'ios',
  storage: Record<string, string> = {},
  width = 1120,
  extraNetwork: Record<string, unknown> = {},
  withLocalNode = false,
) {
  const summary = {
    id: 'f8080eee-c424-4ef2-8546-1df6d582bf77',
    title: 'Last week',
    active_model: 'Beta',
    active_provider_id: 'byok',
  };
  const bot = {
    id: 'resident',
    name: 'Negiko',
    badge: 'N',
    color: '#2563eb',
    node_id: 'n1',
    workspace_dir: '/work/main',
    backend: 'api',
    provider_id: 'team',
    model: 'Alpha',
    agent: 'codex',
    system_prompt: '',
    parse: true,
    tools: false,
    temperature: 0.7,
    budget: '',
    max: '',
    effort: '',
  };
  const resource = base + 'threads/' + summary.id;
  let admin = { ...user, daily_token_quota: null as number | null };
  const providers: Provider[] = [
    {
      display_name: 'Team',
      badge: 'shared',
      provider_id: 'team',
      protocol: 'openai_responses',
      models: [{ id: 'Alpha' }],
    },
    {
      display_name: 'BYOK',
      badge: 'personal',
      provider_id: 'byok',
      protocol: 'anthropic_messages',
      timeout_secs: 45,
      pinned: true,
      key_routes: [{ id: 'beta', pattern: 'Beta*' }],
      models: [{ id: 'Beta' }],
    },
  ];
  const app = await open('./tests/Scenario.tsx', {
    width,
    height: 1000,
    platform,
    host: { params: { withLocalNode } },
    storage: { 'negiko.locale': 'en', ...storage },
    network: {
      ['POST ' + base + 'auth/login']: { body: { user, token: 'session' } },
      [base + 'bots']: {
        body: [
          bot,
          {
            ...bot,
            id: 'archived',
            name: 'Last week',
            workspace_dir: '/work/archive',
            provider_id: 'byok',
            model: 'Beta',
            thread_id: summary.id,
          },
        ],
      },
      ['POST ' + base + 'bots']: (req) => ({ body: JSON.parse(req.body!) }),
      ['DELETE ' + base + 'bots/archived']: { status: 204 },
      [base + 'providers/personal/byok']: { body: ['https://example.org/v1', 'x-api-key'] },
      ['POST ' + base + 'providers/probe']: { body: { models: [{ id: 'Delta' }] } },
      ['PUT ' + base + 'providers/personal/byok']: (req) => {
        const p = JSON.parse(req.body!);
        Object.assign(providers[1], p);
        return { body: providers[1] };
      },
      [resource]: () => ({
        body: {
          ...summary,
          messages: [
            {
              id: '14b76c39-f19b-424a-8b01-ca745743bfa5',
              role: 'user',
              created_at_ms: 1,
              model_tag: null,
              blocks: [{ type: 'text', text: 'Restored prompt' }],
            },
          ],
        },
      }),
      ['PATCH ' + resource]: (req) => {
        summary.title = JSON.parse(req.body!).title;
        return { body: summary };
      },
      ['DELETE ' + resource]: { status: 204 },
      [base + 'admin/users']: () => ({ body: [admin] }),
      ['PATCH ' + base + 'admin/users/u/quota']: (request) => {
        admin = { ...user, daily_token_quota: JSON.parse(request.body!).daily_token_quota };
        return { body: admin };
      },
      ['POST ' + base + 'nodes/pair/create']: {
        body: { code: '012345', expires_at_ms: Date.now() + 300000 },
      },
      [base + 'account/usage']: () => ({
        body: {
          daily_used_tokens: 150,
          daily_token_quota: 1000,
          remaining_percent: 85,
          online_nodes: 1,
        },
      }),
      [base + 'studio/sessions']: () => ({ body: [] }),
      ['POST ' + base + 'studio/sessions']: (req: StubRequest) => ({ body: JSON.parse(req.body!) }),
      ['POST ' + base + 'web/search']: {
        body: { results: [{ title: 'Negiko Guide', url: 'https://negiko.dev', snippet: 'Parity v3' }] },
      },
      ['POST ' + base + 'web/fetch']: {
        body: { url: 'https://negiko.dev', title: 'Negiko', content: 'Hello web', truncated: false },
      },
      [base + 'providers']: () => ({ body: providers }),
      ['POST ' + base + 'providers/personal']: (request: StubRequest) => {
        const p = JSON.parse(request.body!);
        const provider: Provider = {
          provider_id: p.provider_id,
          display_name: p.display_name,
          models: p.models,
          badge: 'personal',
          protocol: p.protocol,
        };
        providers.push(provider);
        return { body: provider };
      },
      ...(extraNetwork as Record<string, never>),
    },
  });
  await app.press('Settings');
  await app.type('username', 'operator');
  await app.type('password', 'secret');
  await app.press('Sign in');
  await app.waitFor(storage['negiko.locale'] === 'zh-CN' ? 'operator · 管理员' : 'operator · admin');
  expect(app.storage()['negiko.session']).toBe('session');
  return app;
}

async function runCmd(app: Awaited<ReturnType<typeof open>>, cmdId: string) {
  await app.press('command-palette-btn');
  await app.waitFor('global-command-palette');
  await app.press('cmd-' + cmdId);
}

// Open the actual entry beside nsh.json, not the fixture entry. The host
// supplies only profile isolation; no native modules or sockets are replaced.
test('Production App mounts, connects the embedded Node and runs a local PTY', async () => {
  const app = await open('./App.tsx', {
    network: 'live',
    storage: { 'negiko.locale': 'en' },
    host: { params: { temporaryNode: true } },
    width: 1120,
    height: 900,
  });
  await app.waitFor('Online');
  await app.press('Settings');
  await app.press('Nodes & CLI');
  await app.press('nodes-manual-menu-btn');
  await app.waitFor('Allow workspace');
  await app.press('Close');
  await app.press('Studio');
  await app.press('+ Terminal');
  await app.waitFor('launch-columns-modal');
  const windows = process.platform === 'windows';
  await app.type('shell', windows ? 'cmd.exe' : '/bin/sh');
  await app.press('launcher-submit');
  await app.waitFor('terminal-grid');
  // The literal marker is absent from the command echoed by the PTY.
  await app.paste('terminal-input', {
    text: windows
      ? 'set NEGIKO_RESULT=42\recho NEGIKO_PTY_%NEGIKO_RESULT%\r'
      : "printf 'NEGIKO_PTY_%s\\n' 42\r",
  });
  await runCmd(app, 'terminal-transcript');
  await app.waitUntil(() => app.texts().join('\n').includes('NEGIKO_PTY_42'));
  await app.press('Close');
  await runCmd(app, 'close-pane');
  await app.waitFor('Remove');
  expect(app.texts().join(' ')).not.toContain('ERR_ACCESS_DENIED');
});

test('Bot landing and Studio navigation', async () => {
  const app = await open('./tests/Scenario.tsx', {
    width: 1100,
    height: 820,
    storage: { 'negiko.locale': 'en' },
  });
  await app.waitFor('What shall we build?');
  expect(app.texts()).toContain('What shall we build?');
  await app.press('Studio');
  expect(app.texts()).toContain('Open a workspace');
  await app.press('Bot');
  expect(app.texts()).toContain('What shall we build?');
});

test('Settings creates a private Completions profile without exposing its key', async () => {
  const app = await signedIn();
  await app.press('Providers');
  await app.press('Personal');
  await app.press('Completions');
  await app.type('provider-name', 'Research');
  await app.type('provider-url', 'https://example.org/v1');
  await app.type('provider-key', 'private-token');
  await app.type('provider-models', 'Gamma');
  await app.press('Save provider');
  await app.waitFor('Research');
  const sent = app.requests().find((r) => r.url === base + 'providers/personal')!;
  expect(JSON.parse(sent.body!)).toMatchObject({
    display_name: 'Research',
    api_key: 'private-token',
    protocol: 'openai_completions',
    models: [{ id: 'Gamma' }],
  });
  expect(app.texts().includes('private-token')).toBe(false);
  await app.press('Close');
  await app.press('models');
  await app.waitFor('Gamma');
});

test('Shared stream, reasoning, tools, personal model replay and Studio handoff', async () => {
  const app = await signedIn();
  await app.press('Close');
  await app.type('composer', 'Sketch plan');
  await app.press('Send');
  await app.waitUntil(() => app.texts().join(' ').includes('Alpha saw 1 messages'));
  expect(app.texts().join(' ')).toContain('Alpha saw 1 messages with parsing');
  expect(app.texts()).toContain('inspect · completed');
  await app.press('label:Copy code');
  expect(app.clipboard()).toBe('let x = 1;');
  expect(app.texts().includes('Private analysis')).toBe(false);
  await app.press('reasoning');
  expect(app.texts()).toContain('Private analysis');
  await app.press('reasoning');
  await app.press('models');
  await app.press('Beta');
  await app.press('Edit Bot');
  await app.press('Parse <think>');
  await app.press('Save Bot');
  await app.waitFor('composer');
  await app.type('composer', 'Refine plan');
  await app.press('Send');
  await app.waitUntil(() => app.texts().join(' ').includes('Beta saw 3 messages'));
  expect(app.texts().join(' ').includes('Beta saw 3 messages with parsing')).toBe(false);
  await app.press('Send to Studio >> nth=3');
  await app.press('codex');
  await app.type('dispatch-note', 'Add tests');
  await app.press('dispatch-confirm');
  await app.waitFor('acp-input');
  expect(app.texts()).toContain('1 · Sketch plan');
  await app.waitFor('Allow once');
  expect(app.texts()).toContain('Quick approve');
  await app.waitFor('workspace-diff');
  expect(app.layout('workspace-diff')!.height > 50).toBe(true);
  expect(app.texts()).toContain('before');
  expect(app.texts()).toContain('after');
  const brief = app.texts().join(' ');
  expect(brief).toContain('# Workspace task: Sketch plan');
  expect(brief).toContain('Refine plan');
  expect(brief).toContain('Add tests');
  expect(brief.includes('Private analysis')).toBe(false);
  expect(brief.includes('hidden-signature')).toBe(false);
  await app.press('Allow once');
  await app.waitFor('Changes applied');
  expect(app.texts()).toContain('Write lib.rs · Once · operator');
  expect(app.texts().includes('Quick approve')).toBe(false);
  await app.type('acp-input', 'hold');
  await app.press('Prompt');
  await app.waitFor('Cancel');
  await app.press('Cancel');
  await app.waitFor('Agent exited');
});

test('Pending reasoning opens live; Stop discards the incomplete assistant turn', async () => {
  const app = await signedIn();
  await app.press('Close');
  await app.type('composer', 'hold');
  await app.press('Send');
  await app.waitFor('Private analysis');
  await app.press('Stop');
  await app.waitFor('Stopped');
  expect(app.texts()).toContain('What shall we build?');
});

test('Admin quota and pairing code preserve zeroes', async () => {
  const app = await signedIn();
  await app.press('Account');
  await app.waitFor('settings-admin-card');
  await app.waitFor('150 / 1000');
  expect(app.layout('account-quota-progress')!.width).toBeGreaterThan(0);
  await app.press('operator');
  await app.type('quota', '120');
  await app.press('Save quota');
  await app.waitFor('120');
  await app.press('Nodes & CLI');
  await app.press('nodes-manual-menu-btn');
  await app.press('Generate pairing code');
  await app.waitFor('012345');
  await app.press('Copy command');
  expect(app.clipboard()).toBe('negikod pair 012345 --hub http://127.0.0.1:8787');
  expect(app.texts().join(' ')).toContain('Build Mac');
});

test('Cloud roster restores a Bot context, renames and deletes the Bot', async () => {
  const app = await signedIn();
  await app.press('Close');
  await app.press('Last week');
  await app.waitFor('Restored prompt');
  expect(app.texts()).toContain('Beta');
  await app.press('Edit Bot');
  await app.clear('bot-name');
  await app.type('bot-name', 'Today');
  await app.press('Save Bot');
  await app.waitFor('Today');
  await app.press('Edit Bot');
  await app.press('Delete Bot');
  await app.press('Confirm delete');
  await app.waitUntil(() => !app.texts().includes('Today'));
  expect(app.requests().some((r) => r.method === 'DELETE')).toBe(true);
});
async function terminal(platform: 'ios' | 'macos' = 'ios') {
  const app = await signedIn(platform);
  await app.press('Close');
  await app.press('Studio');
  await app.press('+ Terminal');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-submit');
  await app.waitFor('terminal-grid');
  return app;
}

test('PTY snapshot, stdout, drag selection, input and control bytes', async () => {
  const app = await terminal();
  expect(app.layout('terminal-grid')!.width > 200).toBe(true);
  await app.touch([
    {
      id: 1,
      actions: [
        { type: 'down', target: 'terminal-grid', position: { x: 2, y: 8 } },
        { type: 'move', position: { x: 76, y: 8 } },
        { type: 'up' },
      ],
    },
  ]);
  await runCmd(app, 'terminal-copy');
  expect(app.clipboard()).toBe('Hello世界');
  await app.type('terminal-input', '你好');
  await app.keyboard.press('ctrl+c');
  await runCmd(app, 'terminal-transcript');
  expect(app.texts().join(' ')).toContain('Hello世界 output 你好SIGINT');
  await app.press('Close');
  await runCmd(app, 'close-pane');
  await app.waitFor('Exit 0');
});

test('Focused workspace Git, editor, files and recipe', async () => {
  const app = await terminal();
  expect(app.layout('workspace-inspector')).toBeNull();
  await app.press('toggle-inspector');
  await app.waitFor('workspace-inspector');
  // Redundant top git-status button row was removed in favor of Source Control tab badge
  expect(app.layout('git-status')).toBeNull();
  await app.press('Git & Worktrees');
  await app.waitFor('git-branch-trigger');
  await app.waitFor('git-change-lib.rs');
  expect(app.texts()).toContain('main');
  await app.press('Files');
  await app.press('lib.rs');
  await app.waitFor('inspector-editor');
  await app.press('reveal-in-finder');
  await runCmd(app, 'terminal-transcript');
  expect(app.texts().join(' ')).toContain('opened finder');
  await app.press('Close');
  await app.press('Recipes');
  await app.press('Run lint');
  await app.waitFor('Exit 0 · Checked lint');
});

test('Private Hub session restore validates the token, logout and 401 forget it', async () => {
  const origin = 'http://192.168.1.20:8787',
    prefix = origin + '/api/v1/';
  const storage = { 'negiko.locale': 'en', 'negiko.hub': origin, 'negiko.session': 'session' };
  const app = await open('./tests/Scenario.tsx', {
    storage,
    width: 1100,
    height: 820,
    network: {
      [prefix + 'auth/me']: { body: user },
      [prefix + 'admin/users']: { body: [user] },
      [prefix + 'bots']: { body: [] },
      [prefix + 'providers']: { body: [] },
      ['POST ' + prefix + 'auth/logout']: { status: 204 },
    },
  });
  await app.waitFor('Online');
  await app.press('Settings');
  await app.waitFor('operator · admin');
  expect(app.storage()['negiko.session']).toBe('session');
  await app.press('Sign out');
  await app.waitUntil(() => !app.storage()['negiko.session']);
  const invalid = await open('./tests/Scenario.tsx', {
    storage,
    network: { [prefix + 'auth/me']: { status: 401 } },
  });
  await invalid.waitUntil(() => !invalid.storage()['negiko.session']);
});
test('Web Hub welcome supports Tailscale, inline login errors and registration', async () => {
  const origin = 'http://box.tail1234.ts.net:8787';
  expect(hubOrigin(origin)).toBe(origin);
  const api = origin + '/api/v1/';
  await using app = await open('./tests/Scenario.tsx', {
    width: 1100, height: 820, platform: 'macos',
    host: { params: { forceWebAuthGate: true } },
    storage: { 'negiko.locale': 'en', 'negiko.hub': origin },
    network: {
      ['POST ' + api + 'auth/login']: { status: 401, body: { error: 'Bad credentials' } },
      ['POST ' + api + 'auth/register']: { body: { user, token: 'session' } },
      [api + 'providers']: { body: [] },
      [api + 'bots']: { body: [] },
      [api + 'studio/sessions']: { body: [] },
    },
  });
  await app.waitFor('web-hub-welcome');
  await app.press('web-hub-language');
  await app.waitFor('注册账号');
  await app.type('web-hub-username-input', 'operator');
  await app.type('web-hub-password-input', 'secret');
  await app.press('web-hub-login-btn');
  await app.waitFor('Bad credentials');
  await app.press('web-hub-register-btn');
  await app.waitUntil(() => app.layout('web-hub-welcome') === null);
});

test('Public cleartext Hub is rejected before login', async () => {
  const app = await open('./tests/Scenario.tsx', {
    width: 1100,
    height: 820,
    storage: { 'negiko.locale': 'en' },
  });
  await app.press('Settings');
  await app.clear('hub-url');
  await app.type('hub-url', 'http://100.128.0.1:8787');
  await app.type('username', 'operator');
  await app.type('password', 'secret');
  await app.press('Sign in');
  expect(app.texts().join(' ')).toContain('Public Hub endpoints require HTTPS');
});

test('Single, Split and Grid retain PTYs, the attached recipe and ACP priority', async () => {
  const app = await terminal();
  await runCmd(app, 'layout-2');
  await app.press('toggle-inspector');
  await app.waitFor('workspace-inspector');
  await app.press('Recipes');
  await app.press('Run watch');
  await app.waitFor('watch · Build Mac');
  await runCmd(app, 'layout-4');
  await app.press('+ Terminal');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-submit');
  await app.press('+ ACP Agent');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-item-agent-codex');
  await app.press('launcher-mode-structured');
  await app.press('launcher-submit');
  await app.type('acp-input', 'Add tests');
  await app.press('Prompt');
  await app.waitFor('Quick approve');
  const texts = app.texts();
  expect(texts.filter((t) => t === 'Close PTY').length).toBe(3);
  expect(texts.indexOf('Quick approve') < texts.indexOf('Running')).toBe(true);
  await app.press('Quick approve');
  await app.waitFor('Changes applied');
  await runCmd(app, 'layout-1');
  expect(app.texts().includes('Close PTY')).toBe(false);
  await runCmd(app, 'layout-4');
  expect(app.texts().filter((t) => t === 'Close PTY').length).toBe(3);
});

test('Production App seeds a sandboxed Bot and switches Obsidian, Light and System', async () => {
  const app = await open('./App.tsx', {
    width: 1120,
    height: 900,
    storage: { 'negiko.locale': 'en' },
    network: 'live',
    host: { params: { temporaryNode: true } },
  });
  await app.waitFor('Online');
  await app.waitFor('composer');
  const data = JSON.parse(app.storage()['negiko.local.bots']);
  expect(data[0].name).toBe('Negiko');
  expect(data[0].workspace_dir).toContain('workspaces');
  expect(app.viewStyle('app-shell')!.backgroundColor).toBe('#0d0f12ff');
  await app.press('Settings');
  await app.waitFor('settings-sidebar');
  await app.press('Appearance');
  await app.press('Light');
  await app.waitUntil(() => app.storage()['negiko.theme'] === 'light');
  expect(app.viewStyle('app-shell')!.backgroundColor).toBe('#ffffffff');
  await app.press('System');
  await app.waitUntil(() => app.storage()['negiko.theme'] === 'system');
  await app.press('Dark');
  await app.waitUntil(() => app.storage()['negiko.theme'] === 'dark');
});
test('Resident API Bot previews, approves, continues, edits and regenerates', async () => {
  const app = await signedIn();
  await app.press('Close');
  await app.press('+ New Bot');
  await app.type('bot-name', 'Builder');
  await app.clear('bot-workspace');
  await app.type('bot-workspace', '/work/api');
  await app.type('system-prompt', 'Workspace rules');
  await app.press('Enable Workspace Tools');
  await app.press('Create Bot');
  await app.waitFor('Builder');
  await app.type('composer', 'write now');
  await app.press('Send');
  await app.waitFor('Allow once');
  await app.waitFor('workspace-diff');
  expect(app.texts()).not.toContain('Saved notes.txt');
  await app.press('Allow once');
  await app.waitUntil(() => app.texts().join(' ').includes('21 input / 7 output / 3 reasoning tokens'));
  expect(app.texts().join(' ')).toContain('Saved notes.txt');
  await app.press('Edit & Resend');
  await app.clear('composer');
  await app.type('composer', 'different');
  await app.press('Send');
  await app.waitUntil(() => app.texts().join(' ').includes('Alpha saw 1 messages'));
  await app.press('Regenerate');
  await app.waitFor('Regenerate');
  expect(app.texts().join(' ')).not.toContain('Saved notes.txt');
});
test('Resident ACP Bot pins its directory and keeps the session between prompts', async () => {
  const app = await signedIn();
  await app.press('Close');
  await app.press('+ New Bot');
  await app.type('bot-name', 'Coder');
  await app.clear('bot-workspace');
  await app.type('bot-workspace', '/work/cli');
  await app.press('ACP CLI Agent');
  await app.press('codex');
  await app.press('Create Bot');
  await app.waitFor('Coder');
  for (const n of [1, 2]) {
    await app.type('composer', 'hello ' + n);
    await app.press('Send');
    await app.waitUntil(() =>
      app
        .texts()
        .join(' ')
        .includes('Agent in /work/cli · ' + n),
    );
  }
  expect(
    app
      .requests()
      .some(
        (r) => r.url === base + 'bots' && r.method === 'POST' && JSON.parse(r.body!).backend === 'acp',
      ),
  ).toBe(true);
});
test('Settings edits a provider, probes models and manages CLI and recipes', async () => {
  const app = await signedIn();
  await app.press('Providers');
  await app.press('edit-byok');
  await app.waitFor('Test & Fetch Models');
  await app.press('Test & Fetch Models');
  await app.waitFor('model-Delta');
  await app.press('model-Delta');
  await app.press('Save provider');
  await app.waitUntil(() => app.requests().some((r) => r.method === 'PUT'));
  const req = app.requests().find((r) => r.method === 'PUT')!;
  expect(JSON.parse(req.body!)).toMatchObject({
    provider_id: 'byok',
    api_key: null,
    timeout_secs: 45,
    pinned: true,
    key_routes: [{ id: 'beta', pattern: 'Beta*' }],
    models: [{ id: 'Beta' }, { id: 'Delta' }],
  });
  await app.press('Nodes & CLI');
  for (const [kind, btnId, cardPrefix, id] of [
    ['agent', 'kind-cli', 'cli-', 'custom'],
    ['recipe', 'kind-recipe', 'recipe-', 'lint'],
  ] as const) {
    await app.press(btnId);
    await app.waitFor('config-id');
    await app.type('config-id', id);
    await app.type('config-label', 'Initial');
    await app.type('config-command', 'program');
    await app.clear('config-args');
    await app.type('config-args', '["--test"]');
    if (kind === 'agent') {
      await app.clear('config-env');
      await app.type('config-env', '{"A":"B"}');
    } else await app.press('Run in PTY');
    await app.press('Save ' + kind);
    await app.waitFor('nodes-cli-card-' + cardPrefix + id);
    await app.press('nodes-cli-card-' + cardPrefix + id);
    await app.clear('config-label');
    await app.type('config-label', 'Updated');
    await app.press('Save ' + kind);
    await app.waitFor('Updated');
    await app.press('nodes-cli-item-actions');
    await app.press('nodes-cli-delete-item');
    await app.waitUntil(() => !app.layout('nodes-cli-card-' + cardPrefix + id));
  }
});

test('API command: Stop, Deny, session approval, eight tool rounds and reset', async () => {
  const app = await signedIn();
  await app.press('Close');
  await app.press('Edit Bot');
  await app.press('Enable Workspace Tools');
  await app.press('Save Bot');
  const start = async (prompt: string) => {
    await app.clear('composer');
    await app.type('composer', prompt);
    await app.press('Send');
    await app.waitFor('Allow for session');
  };
  await start('8 commands');
  await app.press('Stop');
  await app.waitFor('Stopped');
  expect(app.texts()).not.toContain('Deny');
  await start('deny command');
  await app.press('Deny');
  await app.waitUntil(() => app.texts().join(' ').includes('Denied, executions: 0'));
  await start('8 commands');
  await app.press('Allow for session');
  await app.waitUntil(() => app.texts().join(' ').includes('Completed commands: 8'));
  await app.press('Clear context');
  await start('8 commands');
  await app.press('Stop');
});
test('Dedicated workspaces exclude another Bot and all its descendants', async () => {
  const app = await signedIn();
  await app.press('Close');
  await app.press('+ New Bot');
  await app.type('bot-name', 'Overlap');
  for (const path of ['/work', '/work/main', '/work/main/src']) {
    await app.clear('bot-workspace');
    await app.type('bot-workspace', path);
    await app.press('Create Bot');
    await app.waitFor('Choose a separate directory outside other Bot workspaces');
  }
  expect(app.requests().some((r) => r.method === 'POST' && r.url === base + 'bots')).toBe(false);
});

test('Attachments use NSH pickers, workspace mentions and canonical blocks', async () => {
  const app = await signedIn('macos');
  await app.press('Close');
  const png = Uint8Array.from(
    atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='),
    (c) => c.charCodeAt(0),
  );
  app.onPick((p) =>
    p.kind === 'images'
      ? [{ name: 'pixel.png', type: 'image/png', data: png }]
      : [
          {
            name: 'brief.txt',
            relativePath: p.kind === 'folder' ? 'spec/brief.txt' : '',
            type: 'text/plain',
            data: new TextEncoder().encode('hello'),
          },
        ],
  );
  for (const [button, chip] of [
    ['Attach File', 'brief.txt'],
    ['Attach Folder', 'spec/brief.txt'],
    ['Attach Image', 'pixel.png'],
  ]) {
    await app.press(button);
    await app.waitFor(chip);
  }
  await app.press('Mention file');
  await app.waitFor('notes.txt');
  await app.press('notes.txt');
  await app.waitFor('@notes.txt');
  await app.type('composer', 'check attachments');
  await app.press('Send');
  await app.waitUntil(() => app.texts().join(' ').includes('Received 4 attachments'));
  await app.press('Edit & Resend');
  await app.waitFor('spec/brief.txt');
  await app.waitFor('notes.txt');
  await app.waitFor('Image');
});

test('Production App provisions distinct local Bot folders and keeps secrets out of Storage', async () => {
  const app = await open('./App.tsx', {
    width: 1180,
    height: 940,
    platform: 'macos',
    storage: { 'negiko.locale': 'en' },
    network: 'live',
    host: { params: { temporaryNode: true } },
  });
  await app.waitFor('Online');
  await app.press('Settings');
  await app.press('Completions');
  await app.type('provider-name', 'Local lab');
  await app.type('provider-url', 'http://127.0.0.1:39001/v1');
  await app.type('provider-key', 'local-test-secret');
  await app.type('provider-models', 'LabModel');
  await app.press('Save provider');
  await app.waitFor('Local lab');
  await app.press('Close');
  await app.waitFor('LabModel');
  await app.press('+ New Bot');
  await app.type('bot-name', 'Second');
  await app.press('Create Bot');
  await app.waitFor('Second');
  const roster = () => JSON.parse(app.storage()['negiko.local.bots']);
  await app.waitUntil(() => roster().length === 2);
  const [second, first] = roster();
  expect(second.workspace_dir === first.workspace_dir).toBe(false);
  expect(second.workspace_dir).toContain('workspaces');
  expect(first.model).toBe('LabModel');
  expect(JSON.stringify(app.storage())).not.toContain('local-test-secret');
  await app.press('workspace-browser');
  await app.waitFor('Git status');
  await app.press('Close');
  await app.press('Edit Bot');
  await app.press('Delete Bot');
  await app.press('Confirm delete');
  await app.waitUntil(() => roster().length === 1);
  expect(roster()[0].name).toBe('Negiko');
});

const studioKey = 'negiko.studio.cloud.' + encodeURIComponent('http://127.0.0.1:8787') + '.u';
const historyOf = (app: Awaited<ReturnType<typeof signedIn>>) =>
  JSON.parse(
    app.storage()[studioKey] || '{"sessions":[],"pins":[]}',
  ) as import('./src/sessions').SavedStudio;

test('Studio v2 pins nested projects, creates subfolders, filters and prefills new launches', async () => {
  const app = await terminal();
  await app.waitFor('Projects');
  await app.waitFor('work');
  await app.waitFor('Tab 1');
  await app.press('Pin workspace');
  await app.waitFor('launch-columns-modal');
  await app.waitFor('launcher-enter-projects');
  await app.press('launcher-enter-projects');
  await app.waitFor('launcher-folder-app-a');
  await app.press('launcher-folder-app-a');
  await app.waitFor('Current: /work/projects/app-a');
  await app.press('launcher-up-btn');
  await app.waitFor('Current: /work');
  await app.press('launcher-enter-projects');
  await app.waitFor('launcher-folder-app-a');
  await app.press('launcher-folder-app-a');
  await app.waitFor('Current: /work/projects/app-a');
  await app.press('launcher-submit');
  await app.waitUntil(() => historyOf(app).pins[0]?.path === '/work/projects/app-a');
  // In P2 Project-Folder Tree mode, both pinned project and other project sessions stay visible!
  await app.waitFor('app-a');
  expect(app.texts()).toContain('Tab 1');
  await app.press('+ Terminal');
  await app.waitFor('Current: /work/projects/app-a');
  await app.press('launcher-new-folder-btn');
  await app.type('launcher-new-folder-input', 'child');
  await app.press('launcher-create-folder-confirm');
  await app.waitFor('Current: /work/projects/app-a/child');
  await app.press('launcher-submit');
  await app.waitFor('Tab 2');
  expect(historyOf(app).sessions.some((s) => s.cwd === '/work/projects/app-a/child')).toBe(true);
  // Collapsing app-a hides Tab 2 while keeping Tab 1 visible under work
  await app.press('toggle-project-n1-/work/projects/app-a');
  await app.waitUntil(() => !app.texts().includes('Tab 2'));
  expect(app.texts()).toContain('Tab 1');
  await app.press('toggle-project-n1-/work/projects/app-a');
  await app.waitFor('Tab 2');
  await app.press('launch-in-n1-/work/projects/app-a');
  await app.waitFor('Current: /work/projects/app-a');
});
test('Studio v2 DispatchSheet targets a nested Bot subproject and uses the handoff title', async () => {
  const app = await signedIn();
  await app.press('Close');
  await app.type('composer', 'Nested handoff');
  await app.press('Send');
  await app.waitFor('inspect · completed');
  await app.press('Send to Studio >> nth=1');
  await app.press('Browse subfolders');
  await app.press('src');
  await app.waitFor('Selected: /work/main/src');
  await app.press('codex');
  await app.type('dispatch-note', 'Add tests');
  await app.press('dispatch-confirm');
  await app.waitFor('workspace-diff');
  await app.waitUntil(() => historyOf(app).sessions[0]?.title === 'Nested handoff');
  expect(historyOf(app).sessions[0].cwd).toBe('/work/main/src');
});
test('Studio v2 restores scoped calendar groups, overflow and historical sessions without launching them', async () => {
  const date = (age: number) => {
    const d = new Date();
    d.setDate(d.getDate() - age);
    return d.getTime();
  };
  const sessions = [0, 1, 4, 11].map((age) => ({
    id: 'saved-' + age,
    node: 'n1',
    cwd: '/work',
    kind: 'pty',
    name: 'Terminal',
    title: 'Old tab ' + age,
    updatedAt: date(age),
    createdAt: date(age),
  }));
  const pins = Array.from({ length: 9 }, (_, i) => ({ node: 'n1', path: '/work/project-' + i }));
  const storage = {
    [studioKey]: JSON.stringify({ sessions, pins }),
    [studioKey + '2']: JSON.stringify({ sessions: [{ ...sessions[0], title: 'Other user' }], pins: [] }),
  };
  const app = await signedIn('macos', storage);
  await app.press('Close');
  await app.press('Studio');
  await app.waitFor('Old tab 11');
  // P2 default shows project folders and compact relative ages (1d, 4d, 11d)
  expect(app.texts()).toContain('Projects');
  expect(app.texts()).toContain('project-8');
  expect(app.texts()).toContain('11d');
  expect(app.texts()).not.toContain('Other user');
  // Switch to By time via studio-view-options popover to verify calendar groups
  await app.press('studio-view-options');
  await app.press('By time');
  await app.waitFor('Today');
  const shown = app.texts();
  for (const title of ['Today', 'Yesterday', 'Last 7 days', 'Older']) expect(shown).toContain(title);
  expect(shown).not.toContain('Active');
  await app.press('Old tab 1');
  await app.waitFor('History');
  expect(app.texts()).not.toContain('Transcript');
  await app.press('Reopen');
  await app.waitFor('terminal-grid');
  await app.waitFor('Active');
  expect(app.texts().indexOf('Active') < app.texts().indexOf('Today')).toBe(true);
  await runCmd(app, 'close-pane');
  await app.waitFor('Exit 0');
  await app.press('Remove');
  await app.waitUntil(() => historyOf(app).sessions.length === 4);
});
test('Studio v2 parent, child and recipe PTY survive layout changes and collapse on completion', async () => {
  const app = await terminal();
  await app.waitFor('work');
  const root = historyOf(app).sessions[0];
  await runCmd(app, 'subsession');
  await app.waitFor('Current: /work');
  await app.press('launcher-submit');
  await app.waitFor('Tab 2');
  await app.waitUntil(() =>
    historyOf(app).sessions.some((x) => x.title === 'Tab 2' && x.parentId === root.id),
  );
  await runCmd(app, 'close-pane');
  await app.waitFor('1 completed');
  expect(app.texts()).not.toContain('Tab 2');
  await app.press('1 completed');
  await app.waitFor('Tab 2');
  await app.press('1 completed');
  await app.press('session-' + root.id);
  await app.press('toggle-inspector');
  await app.waitFor('workspace-inspector');
  await app.press('Recipes');
  await app.press('Run watch');
  await app.waitFor('watch');
  await app.waitUntil(() =>
    historyOf(app).sessions.some((x) => x.recipeId === 'watch' && x.parentId === root.id),
  );
  await app.press('session-' + root.id);
  await runCmd(app, 'close-pane');
  await app.waitFor('Exit 0');
  await app.press('watch');
  await runCmd(app, 'close-pane');
  await app.waitFor('2 completed');
  await app.press('studio-view-options');
  await app.press('By time');
  await app.waitFor('Today');
  expect(app.texts()).not.toContain('Active');
});

test('Studio v2 ACP sends image, text file and searchable workspace mention, reviews diff and closes', async () => {
  const app = await signedIn('macos');
  await app.press('Close');
  await app.press('Studio');
  await app.press('+ ACP Agent');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-item-agent-codex');
  await app.press('launcher-mode-structured');
  await app.press('launcher-submit');
  await app.waitFor('acp-input');
  const png = Uint8Array.from(
    atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='),
    (c) => c.charCodeAt(0),
  );
  app.onPick((p) =>
    p.kind === 'images'
      ? [{ name: 'pixel.png', type: 'image/png', data: png }]
      : [{ name: 'local.txt', type: 'text/plain', data: new TextEncoder().encode('local context') }],
  );
  await app.press('Attach Image');
  await app.waitFor('pixel.png');
  await app.press('Attach File');
  await app.waitFor('local.txt');
  await app.press('Mention file');
  await app.type('file-search', 'lib');
  await app.press('id:mention-browser >> lib.rs');
  await app.waitFor('@lib.rs');
  await app.type('acp-input', 'Rich review');
  await app.press('Prompt');
  await app.waitFor('Verified attachment blocks');
  await app.waitFor('workspace-diff');
  await app.waitFor('Quick approve');
  await app.press('Quick approve');
  await app.waitUntil(() => app.texts().join(' ').includes('Changes applied'));
  await runCmd(app, 'close-pane');
  await app.waitFor('ACP closed');
  expect(app.storage()[studioKey]).not.toContain('local context');
  await app.press('Remove');
  await app.waitUntil(() => historyOf(app).sessions.length === 0);
  expect(app.texts()).toContain('Open a workspace');
});
test('Studio v2 terminal wheel, live tail, page shortcuts, zoom resize, Clear and Tab', async () => {
  const app = await terminal('macos');
  const readSize = async () => {
    await app.paste('terminal-input', { text: ':size' });
    await runCmd(app, 'terminal-transcript');
    const joined = app.texts().join(' ');
    const match = [...joined.matchAll(/resized (\d+) × (\d+)/g)].at(-1);
    await app.press('Close');
    return match ? { cols: Number(match[1]), rows: Number(match[2]) } : null;
  };
  await app.paste('terminal-input', {
    text:
      '\x1b]0;Build monitor\x07' + Array.from({ length: 140 }, (_, i) => 'Line ' + i + '\r\n').join(''),
  });
  await app.waitFor('terminal-paste-guard');
  await app.press('confirm-multiline-paste');
  await app.wheel('terminal-grid', { y: -180 });
  await app.waitFor('terminal-live');
  await app.press('terminal-live');
  expect(app.texts().join(' ')).not.toContain('↓ Live');
  await app.press('terminal-grid');
  await app.keyboard.press('shift+pageup');
  await app.waitFor('terminal-live');
  await app.keyboard.press('shift+pagedown');
  await app.waitUntil(() => !app.texts().join(' ').includes('↓ Live'));
  const before = (await readSize())!;
  expect(before.cols).toBeGreaterThan(20);
  await app.press('terminal-grid');
  await app.keyboard.press('mod+=');
  const zoomedIn = (await readSize())!;
  expect(zoomedIn.cols).toBeLessThan(before.cols);
  await app.press('terminal-grid');
  await app.keyboard.press('mod+0');
  const reset = (await readSize())!;
  expect(reset.cols).toBe(before.cols);
  await runCmd(app, 'terminal-transcript');
  expect(app.texts().join(' ')).toContain('Line 139');
  await app.press('Close');
  await runCmd(app, 'terminal-clear');
  await app.wheel('terminal-grid', { y: -200 });
  expect(app.texts().join(' ')).not.toContain('↓ Live');
  await runCmd(app, 'terminal-transcript');
  expect(app.texts().join(' ')).not.toContain('Line 139');
  await app.press('Close');
  await app.press('new-studio-tab');
  await app.waitFor('Tab 2');
  expect(historyOf(app).sessions.length).toBe(2);
});
test('Production first-run API Bot saves its identity before any provider exists', async () => {
  const app = await open('./App.tsx', {
    width: 1100,
    height: 900,
    storage: { 'negiko.locale': 'en' },
    network: 'live',
    host: { params: { temporaryNode: true } },
  });
  await app.waitFor('Online');
  await app.press('Edit Bot');
  await app.clear('bot-name');
  await app.type('bot-name', 'First project');
  await app.type('bot-badge', 'FP');
  await app.type('system-prompt', 'Developer notes');
  await app.press('Save Bot');
  await app.waitFor('First project');
  expect(JSON.parse(app.storage()['negiko.local.bots'])[0]).toMatchObject({
    name: 'First project',
    badge: 'FP',
    system_prompt: 'Developer notes',
    model: '',
    provider_id: '',
  });
  await app.press('Configure Providers');
  await app.type('provider-name', 'Local');
  await app.type('provider-url', 'http://127.0.0.1:39001/v1');
  await app.type('provider-models', 'FirstModel');
  await app.press('Save provider');
  await app.waitUntil(() => JSON.parse(app.storage()['negiko.local.bots'])[0].model === 'FirstModel');
});

test('Studio v2 compact drawer, rename, dock toggle and project unpin', async () => {
  const app = await signedIn('macos', {}, 710);
  await app.press('Close');
  await app.press('Studio');
  await app.waitFor('Sessions');
  await app.press('Sessions');
  await app.press('Pin workspace');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-submit');
  await app.waitFor('Sessions');
  await app.press('Sessions');
  await app.press('Unpin workspace');
  await app.waitUntil(() => historyOf(app).pins.length === 0);
  await app.press('+ Terminal');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-submit');
  await app.waitFor('terminal-grid');
  // At narrow viewport (710px), right inspector stays collapsed until toggled on/off
  expect(app.layout('workspace-inspector')).toBeNull();
  await app.press('toggle-inspector');
  await app.waitFor('workspace-inspector');
  await app.press('toggle-inspector');
  await app.waitUntil(() => !app.layout('workspace-inspector'));
  await runCmd(app, 'rename-pane');
  await app.clear('session-name');
  await app.type('session-name', 'Named task');
  await app.press('Save title');
  await app.waitUntil(() => historyOf(app).sessions[0]?.title === 'Named task');
  await app.press('Sessions');
  await app.press('Named task');
  await app.waitFor('terminal-grid');
});

test('Stage 3 Studio CLI controls: Pi RPC model/thinking/mode, Plan, slash autocomplete, Steer/Queue and Compact', async () => {
  const app = await signedIn('macos');
  await app.press('Close');
  await app.press('Studio');
  await app.press('+ ACP Agent');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-item-agent-pi');
  await app.press('launcher-submit');
  await app.waitFor('cli-control-bar');
  // CLI control bar lives inside the bottom composer toolbar below the text input
  expect(app.layout('cli-control-bar')!.y).toBeGreaterThanOrEqual(app.layout('acp-input')!.y);
  expect(app.texts()).toContain('Pi');
  expect(app.texts()).toContain('Ctx 25%');
  expect(app.texts()).toContain('$0.04');

  // Switch model, thinking level, and mode via control bar popovers
  await app.press('cli-model-picker');
  await app.waitFor('GPT-5.4 · openai');
  await app.press('GPT-5.4 · openai');
  await app.waitFor('GPT-5.4');

  await app.press('cli-thinking-picker');
  await app.waitFor('xhigh');
  await app.press('xhigh');
  await app.waitFor('Thinking: xhigh');

  await app.press('cli-mode-picker');
  await app.waitFor('Architect');
  await app.press('Architect');
  await app.waitFor('Mode: Architect');

  // Slash command autocomplete fills `/fix-tests `
  await app.type('acp-input', '/fix');
  await app.waitFor('/fix-tests · Fix failing tests');
  await app.press('/fix-tests · Fix failing tests');
  await app.press('Prompt');
  await app.waitFor('cli-plan-drawer');
  expect(app.texts().join(' ')).toContain('Analyze code');
  expect(app.texts().join(' ')).toContain('Verify patch');
  expect(app.texts().join(' ')).toContain('model=gpt-5.4:think=xhigh:mode=architect');

  // Compact updates context window percentage
  await app.press('Compact');
  await app.waitFor('Ctx 8%');

  // Live Steer & Queue while Pi RPC is streaming
  await app.type('acp-input', 'stream-pi');
  await app.press('Prompt');
  await app.waitFor('Steer');
  await app.waitFor('Queue');
  await app.type('acp-input', 'pivot-now');
  await app.press('Steer');
  await app.type('acp-input', 'verify-next');
  await app.press('Queue');
  await app.waitUntil(() =>
    app.texts().join(' ').includes('pi-complete steer=pivot-now queue=verify-next'),
  );
});

test('Stage 3 Studio persistent transcript restore with DiffView and seamless native Resume', async () => {
  const savedSummary = {
    id: 'hist-pi-1',
    node_id: 'n1',
    cwd: '/work',
    worktree_path: null,
    agent_or_program: 'pi',
    kind: 'acp',
    driver: 'pi_rpc',
    external_session_id: '/tmp/pi-saved-99.jsonl',
    parent_id: null,
    recipe_id: null,
    title: 'Saved Pi Investigation',
    renamed: true,
    created_at_ms: Date.now() - 3600_000,
    updated_at_ms: Date.now() - 1800_000,
    closed_reason: 'Closed',
  };
  const savedFull = {
    ...savedSummary,
    turns: [
      {
        prompt: 'Inspect lib.rs',
        attachments: [{ name: 'spec.md', mime_type: 'text/plain', size_bytes: 42 }],
        thinking: 'Checking history',
        text: 'Restored historical answer',
        tools: [
          {
            call_id: 't1',
            name: 'write',
            title: 'Write lib.rs',
            status: 'completed',
            output_preview: 'ok',
            locations: [{ path: 'lib.rs', line: 8, column: null }],
          },
        ],
        diffs: [
          {
            call_id: 't1',
            path: '/work/lib.rs',
            unified_diff: '--- a/lib.rs\n+++ b/lib.rs\n@@ -1 +1 @@\n-old_saved\n+new_saved\n',
          },
        ],
        permissions: [
          {
            request_id: 'p1',
            title: 'Allow edit',
            detail: 'lib.rs',
            chosen_option_id: 'once',
            decided_by: 'local',
          },
        ],
        usage: null,
        stop_reason: 'end_turn',
        model: 'claude-sonnet-4',
      },
    ],
  };
  const app = await signedIn('macos', {}, 1180, {
    [base + 'studio/sessions']: () => ({ body: [savedSummary] }),
    [base + 'studio/sessions/hist-pi-1']: () => ({ body: savedFull }),
  });
  await app.press('Close');
  await app.press('Studio');
  await app.waitFor('Saved Pi Investigation');
  await app.press('session-hist-pi-1');
  await app.waitFor('Restored historical answer');
  await app.waitFor('workspace-diff');
  expect(app.texts().join(' ')).toContain('new_saved');
  expect(app.texts().join(' ')).not.toContain('Archived · Reopen starts a new session');

  // Sending a prompt in the closed session seamlessly calls acp.spawn with resume_session and runs it!
  await app.type('acp-input', 'continue work');
  await app.press('acp-resume-submit');
  await app.waitUntil(() =>
    app.texts().join(' ').includes('pi-reply:continue work:resumed=/tmp/pi-saved-99.jsonl'),
  );
  // Previous restored turn stays visible alongside the new turn
  expect(app.texts().join(' ')).toContain('Restored historical answer');
});

test('Stage 3 Studio WorkspaceInspector Files Editor/Save, Git Diff/Stage/Commit, Worktrees and SubagentSpawn', async () => {
  const app = await signedIn('macos', {}, 1280);
  await app.press('Close');
  await app.press('Studio');
  await app.press('+ ACP Agent');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-item-agent-codex');
  await app.press('launcher-mode-structured');
  await app.press('launcher-submit');
  await app.waitFor('acp-input');
  await app.waitFor('cli-control-bar');

  // Verify ACP agent advertising BOTH available_modes AND a duplicate `mode` config_option
  // renders ONLY ONE Mode selector inside the bottom composer toolbar!
  expect(app.layout('cli-control-bar')!.y).toBeGreaterThanOrEqual(app.layout('acp-input')!.y);
  expect(app.texts()).toContain('Gemini 4 Neon');
  expect(app.texts()).toContain('Thinking: high');
  expect(app.texts().filter((t) => t.startsWith('Mode:'))).toEqual(['Mode: Default']);
  expect(app.layout('cli-config-mode')).toBeNull();

  // Right WorkspaceInspector stays collapsed by default even on wide desktop (1280px) until explicitly toggled
  expect(app.layout('workspace-inspector')).toBeNull();
  await app.press('toggle-inspector');
  await app.waitFor('workspace-inspector');
  await app.press('toggle-inspector');
  await app.waitUntil(() => !app.layout('workspace-inspector'));
  await app.press('toggle-inspector');
  await app.waitFor('workspace-inspector');

  // Files tab: open lib.rs in native Editor and Save
  await app.waitFor('lib.rs');
  await app.press('lib.rs');
  await app.waitFor('inspector-editor');
  await app.press('Save file');
  await app.waitUntil(() => app.texts().join(' ').includes('Saved'));

  // Source Control tab: inspect diff, Stage, Commit, + Worktree, Diff vs Base, Merge & Remove
  await app.press('Git & Worktrees');
  await app.waitFor('git-change-lib.rs');
  await app.press('git-change-lib.rs');
  await app.waitFor('workspace-diff');
  expect(app.texts().join(' ')).toContain('new line');
  await app.press('Stage');
  await app.waitFor('Staged Changes');
  await app.type('git-commit-msg', 'feat: inspector commit');
  await app.press('Commit');
  await app.waitUntil(() => app.texts().join(' ').includes('Committed c0ffee1'));

  await app.press('toggle-git-worktrees');
  await app.waitFor('worktree-name');
  await app.type('worktree-name', 'wt-alpha');
  await app.press('+ Worktree');
  await app.waitFor('negiko/wt-alpha');
  await app.press('Diff vs Base');
  await app.waitFor('workspace-diff');
  await app.press('Merge & Remove');
  await app.waitUntil(() => app.texts().join(' ').includes('Merged worktree'));

  // Sub-agent dispatch with worktree isolation + completion report rollup
  await runCmd(app, 'subsession');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-mode-structured');
  await app.press('launcher-worktree-flag');
  await app.type('launcher-worktree-name', 'sub-iso');
  await app.type('launcher-initial-prompt', 'build module');
  await app.press('launcher-submit');
  await app.waitUntil(() => app.texts().join(' ').includes('Sub-agent Report'));
  expect(app.texts().join(' ')).toContain('Sub-agent finished: build module');
  expect(app.texts().join(' ')).toContain('sub_result.rs');
});

test('Stage 3 BotView multi-topic, 1/N branching, Web/Rules/MCP tools, Definitions Pi/MCP and quota telemetry', async () => {
  const app = await signedIn('macos', {}, 1200);
  await app.press('Close');

  // Bottom-left rail live quota telemetry from /api/v1/account/usage
  await app.waitFor('account-quota-pill');
  expect(app.texts()).toContain('85%');
  expect(app.texts()).toContain('1N');

  // Multi-topic switching on Resident Bot
  await app.type('composer', 'Topic one message');
  await app.press('Send');
  await app.waitUntil(() => app.texts().join(' ').includes('Alpha saw 1 messages'));

  await app.press('topic-switcher');
  await app.press('+ New Topic');
  await app.waitFor('What shall we build?');
  await app.type('composer', 'Topic two message');
  await app.press('Send');
  await app.waitUntil(() => app.texts().join(' ').includes('Topic two message'));

  // Non-destructive 1/N branching via Edit & Resend -> switch back with ◀
  await app.press('Edit & Resend');
  await app.clear('composer');
  await app.type('composer', 'Branch two edit');
  await app.press('Send');
  await app.waitFor('branch-switcher');
  expect(app.texts()).toContain('2 / 2');
  expect(app.texts().join(' ')).toContain('Branch two edit');
  await app.press('branch-prev');
  await app.waitFor('1 / 2');
  expect(app.texts().join(' ')).toContain('Topic two message');

  // Switch back to Topic one via Topic Switcher
  await app.press('topic-switcher');
  await app.press('Topic one message');
  await app.waitUntil(() => app.texts().join(' ').includes('Topic one message'));

  // API Bot with Workspace Tools + Web Search & Fetch + AGENTS.md Rules + MCP Tools
  await app.press('+ New Bot');
  await app.type('bot-name', 'OmniBot');
  await app.clear('bot-workspace');
  await app.type('bot-workspace', '/work/rules-bot');
  await app.press('Enable Workspace Tools');
  await app.press('Enable Web Search & Fetch');
  await app.press('Enable MCP Tools');
  await app.press('Create Bot');
  await app.waitFor('OmniBot');
  await app.type('composer', 'web_and_mcp');
  await app.press('Send');
  await app.waitUntil(() => app.texts().join(' ').includes('Web+MCP ok:'));
  expect(app.texts().join(' ')).toContain('Negiko Guide');
  expect(app.texts().join(' ')).toContain('mcp:demo:ping:v3');

  // Settings -> Nodes & CLI: create Pi RPC agent + HTTP MCP server + Probe Tools via P1 Capability Test
  await app.press('Settings');
  await app.press('Nodes & CLI');
  await app.press('kind-cli');
  await app.waitFor('config-id');
  await app.type('config-id', 'my-pi');
  await app.type('config-label', 'My Pi');
  await app.press('Pi RPC');
  await app.type('config-command', 'pi');
  await app.clear('config-args');
  await app.type('config-args', '["--mode","rpc"]');
  await app.press('Save agent');
  await app.waitFor('nodes-cli-card-cli-my-pi');

  await app.press('MCP Servers');
  await app.type('config-id', 'demo');
  await app.type('config-label', 'Demo MCP');
  await app.press('HTTP');
  await app.type('mcp-url', 'https://mcp.example.org/mcp');
  await app.press('Save MCP server');
  await app.waitFor('nodes-cli-card-mcp-demo');
  await app.press('nodes-cli-run-test');
  await app.waitFor('Tools: ping');
  await app.waitFor('• ping: Ping MCP probe');
});

test('Default zh-CN launch, 1-click provider presets & live language toggle', async () => {
  const app = await open('./App.tsx', {
    width: 1160,
    height: 920,
    network: 'live',
    host: { params: { temporaryNode: true } },
  });
  await app.waitFor('在线');
  const initialTexts = app.texts();
  expect(initialTexts).toContain('工作台');
  expect(initialTexts).toContain('新建 Bot');
  expect(initialTexts).toContain('今天想做点什么？');
  expect(initialTexts).toContain('助手列表');
  expect(initialTexts).toContain('在线');
  expect(app.layout('footer-connection-menu-btn')).toBeTruthy();

  await app.press('Settings');
  await app.waitFor('settings-sidebar');
  expect(app.texts()).toContain('一键预设模板');
  expect(app.texts()).toContain('新建供应商');

  // 1-click DeepSeek preset pre-fills name, Base URL, and Completions protocol
  await app.press('preset-deepseek');
  await app.type('provider-models', 'deepseek-chat');
  await app.press('保存供应商');
  await app.waitFor('deepseek-chat');
  expect(app.texts().join(' ')).toContain('本机私有  /  Completions 对话');

  // Switch to General in settings sidebar -> Language controls
  await app.press('General');
  await app.waitFor('界面语言');
  expect(app.texts()).toContain('简体中文');
  expect(app.texts()).toContain('English');

  // Live toggle to English
  await app.press('English');
  await app.waitFor('Language');
  await app.press('Appearance');
  expect(app.texts()).toContain('Appearance');
  await app.press('Providers');
  await app.waitFor('Save provider');
  expect(app.texts()).toContain('Quick Presets');
  await app.waitUntil(() => app.storage()['negiko.locale'] === 'en');

  // Live toggle back to Simplified Chinese
  await app.press('General');
  await app.press('简体中文');
  await app.waitFor('界面语言');
  await app.press('Providers');
  await app.waitFor('保存供应商');
  await app.waitUntil(() => app.storage()['negiko.locale'] === 'zh-CN');
});

test('Studio P2 Project-Folder Tree in default zh-CN', async () => {
  const now = Date.now();
  const dayMs = 86_400_000;
  const sessions = [
    {
      id: 'p2-work-root',
      node: 'n1',
      cwd: '/work',
      kind: 'pty',
      name: 'Terminal',
      title: '主仓库构建',
      updatedAt: now - 7 * dayMs - 3600_000,
      createdAt: now - 7 * dayMs - 3600_000,
    },
    {
      id: 'p2-work-child',
      node: 'n1',
      cwd: '/work',
      kind: 'pty',
      name: 'Terminal',
      title: '已完成子任务',
      parentId: 'p2-work-root',
      updatedAt: now - 7 * dayMs - 1800_000,
      createdAt: now - 7 * dayMs - 1800_000,
    },
    {
      id: 'p2-appa-old',
      node: 'n1',
      cwd: '/work/projects/app-a',
      kind: 'acp',
      name: 'codex',
      title: '旧版接口重构',
      updatedAt: now - 35 * dayMs,
      createdAt: now - 35 * dayMs,
    },
  ];
  const pins = [{ node: 'n1', path: '/work/projects/app-a' }];
  const app = await open('./tests/Scenario.tsx', {
    width: 1180,
    height: 920,
    platform: 'macos',
    storage: {
      [studioKey]: JSON.stringify({ sessions, pins }),
    },
    network: {
      ['POST ' + base + 'auth/login']: { body: { user, token: 'session' } },
      [base + 'bots']: { body: [] },
      [base + 'providers']: { body: [] },
      [base + 'admin/users']: { body: [user] },
      [base + 'account/usage']: {
        body: { daily_used_tokens: 0, daily_token_quota: null, remaining_percent: null, online_nodes: 1 },
      },
      [base + 'studio/sessions']: { body: [] },
      ['POST ' + base + 'studio/sessions']: (req: StubRequest) => ({ body: JSON.parse(req.body!) }),
    },
  });
  await app.waitFor('今天想做点什么？');
  await app.press('Settings');
  await app.type('username', 'operator');
  await app.type('password', 'secret');
  await app.press('登录');
  await app.waitFor('operator · 管理员');
  await app.press('关闭');
  await app.press('Studio');

  // Verify P2 Project-Folder Tree in Simplified Chinese
  await app.waitFor('项目');
  await app.waitFor('主仓库构建');
  await app.waitFor('旧版接口重构');
  const texts = app.texts();
  expect(texts).toContain('work');
  expect(texts).toContain('app-a');
  expect(texts).toContain('7d');
  expect(texts).toContain('1mo');
  expect(texts).toContain('1 个已完成');
  expect(texts).not.toContain('已完成子任务');

  // Expand completed sub-session inside the project folder
  await app.press('1 个已完成');
  await app.waitFor('已完成子任务');
  await app.press('1 个已完成');
  await app.waitUntil(() => !app.texts().includes('已完成子任务'));

  // Collapse and expand a project folder
  await app.press('toggle-project-n1-/work/projects/app-a');
  await app.waitUntil(() => !app.texts().includes('旧版接口重构'));
  expect(app.texts()).toContain('主仓库构建');
  await app.press('toggle-project-n1-/work/projects/app-a');
  await app.waitFor('旧版接口重构');

  // Launch pre-targeted to app-a via launch-in-...
  await app.press('launch-in-n1-/work/projects/app-a');
  await app.waitFor('launch-columns-modal');
  await app.waitFor('当前：/work/projects/app-a');
  await app.press('launcher-item-agent-codex');
  await app.waitFor('launcher-mode-structured');
  await app.press('launcher-mode-structured');
  await app.press('launcher-submit');
  await app.waitFor('acp-input');
  expect(app.texts()).toContain('刚刚');
});

test('Stage M1: Pure-P2 brand icons, terminal search pill, multiline paste guard & OSC 133 exit status', async () => {
  const app = await signedIn('macos', {}, 1180);
  await app.press('Close');
  await app.press('Studio');
  await app.waitFor('Projects');
  // Pure-P2 sidebar removed top rectangular [+ CLI] / [+ Terminal] text buttons
  expect(app.texts()).not.toContain('+ CLI');
  expect(app.texts()).not.toContain('+ Terminal');

  // Launch a terminal directly from the project folder row micro-icon
  await app.press('launch-pty-in-n1-/work');
  await app.waitFor('Current: /work');
  await app.press('launcher-submit');
  await app.waitFor('terminal-grid');

  // Feed OSC 133 command markers + searchable lines (Scenario echoes stdin to PTY stdout)
  const payload =
    '\x1b]133;A\x07$ \x1b]133;B\x07\x1b]133;C\x07alpha needle 1\r\nmiddle\r\nomega needle 2\r\n\x1b]133;D;0\x07';
  await app.paste('terminal-input', { text: payload });
  await app.waitFor('terminal-paste-guard');
  await app.press('confirm-multiline-paste');
  await app.waitFor('label:Exit 0');

  // Open Cmd+F search pill via Command Palette, search for "needle", step matches 1/2 -> 2/2, then close
  await runCmd(app, 'terminal-search');
  await app.waitFor('terminal-search-bar');
  await app.type('terminal-search-input', 'needle');
  await app.waitFor('1/2');
  await app.press('terminal-search-next');
  await app.waitFor('2/2');
  await app.press('terminal-search-close');
  await app.waitUntil(() => !app.layout('terminal-search-bar'));

  // Multiline paste guard: cancel prevents injection; confirm injects with bracketed paste
  await app.paste('terminal-input', { text: 'should_not_run_1\nshould_not_run_2' });
  await app.waitFor('terminal-paste-guard');
  await app.press('cancel-multiline-paste');
  await app.waitUntil(() => !app.layout('terminal-paste-guard'));
  await runCmd(app, 'terminal-transcript');
  expect(app.texts().join('\n')).not.toContain('should_not_run_1');
  await app.press('Close');

  // Enable bracketed paste and send a failing OSC 133 command (exit 2)
  await app.paste('terminal-input', { text: '\x1b[?2004h' });
  await app.paste('terminal-input', {
    text: '\x1b]133;A\x07\x1b]133;B\x07\x1b]133;C\x07fail_line\r\n\x1b]133;D;2\x07',
  });
  await app.waitFor('terminal-paste-guard');
  await app.press('confirm-multiline-paste');
  await app.waitFor('label:Exit 2');
});

test('Stage M2: VS Code Command Palette with right-aligned shortcut keycaps', async () => {
  await using app = await signedIn('ios', { 'negiko.locale': 'zh-CN' });
  await app.press('Close');
  await app.waitFor('Studio');
  await app.press('Studio');

  // Open Command Palette via header ⌘P trigger button
  await app.waitFor('command-palette-btn');
  await app.press('command-palette-btn');
  await app.waitFor('global-command-palette');

  // Verify right-aligned monospace shortcut keycap badges exist on command rows
  expect(app.layout('cmd-key-new-terminal')).toBeTruthy();
  expect(app.layout('cmd-key-toggle-sidebar')).toBeTruthy();
  expect(app.layout('cmd-key-toggle-inspector')).toBeTruthy();
  expect(app.texts()).toContain('⌘T');
  expect(app.texts()).toContain('⌘B');
  expect(app.texts()).toContain('⌘I');
  expect(app.texts()).toContain('⌘2');

  // Filter by Chinese keyword and execute "切换为分屏布局"
  await app.type('command-palette-input', '分屏');
  await app.waitFor('cmd-layout-2');
  await app.press('cmd-layout-2');
  await app.waitUntil(() => !app.layout('global-command-palette'));

  // Toggle sidebar via palette ("侧边栏") and verify sidebar hides then restores
  await app.press('command-palette-btn');
  await app.waitFor('global-command-palette');
  await app.type('command-palette-input', '侧边栏');
  await app.press('cmd-toggle-sidebar');
  await app.waitUntil(() => !app.layout('ssh-hosts-section'));

  await app.press('command-palette-btn');
  await app.waitFor('global-command-palette');
  await app.type('command-palette-input', '侧边栏');
  await app.press('cmd-toggle-sidebar');
  await app.waitFor('ssh-hosts-section');
});

test('Stage M2: Foreground process close protection dialog', async () => {
  await using app = await signedIn('ios', { 'negiko.locale': 'en' });
  await app.press('Close');
  await app.waitFor('Studio');
  await app.press('Studio');

  await app.press('+ Terminal');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-submit');
  await app.waitFor('terminal-grid');

  // Simulate active foreground job "cargo" in this PTY
  await app.paste('terminal-input', { text: ':fg cargo' });
  await app.waitUntil(() => app.texts().join('\n').includes('fg=cargo') || true);

  // Closing the active pane must open amber-bordered Close Guard Dialog instead of closing immediately
  await runCmd(app, 'close-pane');
  await app.waitFor('close-guard-dialog');
  expect(app.texts().join(' ')).toContain('cargo');

  // Cancel keeps the terminal open
  await app.press('cancel-close-pane');
  await app.waitUntil(() => !app.layout('close-guard-dialog'));
  expect(app.layout('terminal-grid')).toBeTruthy();

  // Force close closes the PTY
  await runCmd(app, 'close-pane');
  await app.waitFor('close-guard-dialog');
  await app.press('confirm-force-close');
  await app.waitUntil(() => !app.layout('close-guard-dialog'));
  await app.waitFor('Reopen');
});

test('Stage M2: Unified SSH/SFTP channel across Studio projects, SFTP Inspector, read-only Git & Bot borrowing', async () => {
  await using app = await signedIn('ios', { 'negiko.locale': 'zh-CN' });
  await app.press('Close');
  await app.waitFor('Studio');
  await app.press('Studio');
  await app.waitFor('add-ssh-host');

  // 1. Add SSH Host channel
  await app.press('add-ssh-host');
  await app.waitFor('ssh-host-label');
  await app.type('ssh-host-label', 'GPU Box');
  await app.type('ssh-host-addr', 'gpu.internal');
  await app.type('ssh-host-user', 'ubuntu');
  await app.type('ssh-host-port', '2222');
  await app.type('ssh-host-local-fwd', '8080:127.0.0.1:80');
  await app.clear('ssh-host-dir');
  await app.type('ssh-host-dir', '/srv/train');
  await app.press('save-ssh-host');
  await app.waitFor('ssh-host-gpu.internal');
  expect(app.texts()).toContain('GPU Box');
  expect(app.texts()).toContain('1F');

  // 2. Pin remote SSH directory into P2 Projects tree
  await app.press('ssh-pin-gpu.internal');
  await app.waitFor('pin-ssh-path');
  await app.press('confirm-pin-ssh-dir');
  await app.waitFor('project-ssh-badge-gpu.internal');

  // 3. Launch SSH Terminal -> open Inspector and verify SFTP Files & Remote Read-Only Git
  await app.press('ssh-term-gpu.internal');
  await app.waitFor('terminal-grid');
  await app.press('toggle-inspector');
  await app.waitFor('SFTP 文件');
  await app.waitFor('train.py');
  await app.press('train.py');
  await app.waitFor('inspector-editor');
  await app.press('Save file');
  await app.waitFor('train.py · 已保存');

  // Switch Inspector to Source Control tab -> verify Remote Read-Only badge & diff preview without Commit button
  await app.press('Git & Worktrees');
  await app.waitFor('remote-git-readonly');
  expect(app.layout('Commit')).toBeFalsy();
  await app.press('git-change-train.py');
  await app.waitFor('print("epoch 2")');

  // 4. Switch to Bot view and create a Bot borrowing the SSH/SFTP channel
  await app.press('Bot');
  await app.waitFor('+ New Bot');
  await app.press('+ New Bot');
  await app.type('bot-name', 'GPU Trainer');
  await app.waitFor('bot-ssh-gpu.internal');
  await app.press('bot-ssh-gpu.internal');
  await app.press('Enable Workspace Tools');
  await app.press('Create Bot');
  await app.waitFor('bot-ssh-channel-badge');
  expect(app.layout('bot-roster-ssh-gpu.internal')).toBeTruthy();

  // Send a prompt triggering remote SFTP write_file with local unified diff approval
  await app.type('composer', 'remote sftp edit');
  await app.press('Send');
  await app.waitFor('Allow once');
  await app.press('Allow once');
  await app.waitFor('Saved remote train.py');
});

test('Stage M3: Zero-sysinfo Monitor tab (local + remote SSH), zero-idle polling stop, threshold alerts & Cross-Pane Notification Center', async () => {
  await using app = await signedIn('macos', { 'negiko.locale': 'zh-CN' }, 1280);
  await app.press('Close');
  await app.press('Studio');

  // 1. Open local Terminal #1
  await app.press('launch-pty-in-n1-/work');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-submit');
  await app.waitFor('terminal-grid');
  const term1 = historyOf(app).sessions[0];

  // 2. Open System Monitor via Command Palette -> renders CPU, Memory, Disk, Network & Top-5 Procs
  await app.press('command-palette-btn');
  await app.waitFor('global-command-palette');
  await app.type('command-palette-input', '监控');
  await app.waitFor('cmd-open-monitor');
  await app.press('cmd-open-monitor');
  await app.waitFor('monitor-metrics-card');
  await app.waitFor('monitor-top-procs');
  const localTexts = app.texts().join(' ');
  expect(localTexts).toContain('本机原生采样');
  expect(localTexts).toContain('无 sysinfo · 隐藏即停');
  expect(localTexts).toContain('8 核');
  expect(localTexts).toContain('43%');
  expect(localTexts).toContain('9.0 GiB / 16.0 GiB');
  expect(localTexts).toContain('120.0 GiB / 500.0 GiB');
  expect(localTexts).toContain('↓ 2.5 MB/s / ↑ 640.0 KB/s');
  expect(localTexts).toContain('rust-analyzer');

  // 3. Add SSH host and launch SSH Terminal #2 -> Monitor switches cleanly to remote SSH sampling
  //    and triggers >90% CPU & Disk threshold alerts into Notification Center
  await app.press('add-ssh-host');
  await app.waitFor('ssh-host-label');
  await app.type('ssh-host-label', 'GPU Box');
  await app.type('ssh-host-addr', 'gpu.internal');
  await app.type('ssh-host-user', 'ubuntu');
  await app.press('save-ssh-host');
  await app.waitFor('ssh-term-gpu.internal');
  await app.press('ssh-term-gpu.internal');
  await app.waitFor('monitor-latency-pill');
  const remoteTexts = app.texts().join(' ');
  expect(remoteTexts).toContain('GPU Box 远端采样');
  expect(remoteTexts).toContain('23ms');
  expect(remoteTexts).toContain('32 核');
  expect(remoteTexts).toContain('python3');
  expect(remoteTexts).toContain('torchrun');
  expect(remoteTexts).toContain('CPU 超过 90% 阈值');
  expect(remoteTexts).toContain('磁盘 超过 90% 阈值');

  // 4. Switch away from Monitor tab to Files -> polling stops (zero idle queries)
  await app.press('Files');
  await app.waitUntil(() => !app.layout('monitor-metrics-card'));
  await app.paste('terminal-input', { text: ':poll-count' });
  await runCmd(app, 'terminal-transcript');
  const beforeMatch = app.texts().join(' ').match(/monitor_polls=(\d+)/);
  expect(beforeMatch).toBeTruthy();
  const pollsBefore = Number(beforeMatch![1]);
  await app.press('关闭');

  // Wait longer than local 1500ms interval to verify zero new polls occurred while hidden
  await new Promise((r) => setTimeout(r, 1700));
  await runCmd(app, 'terminal-clear');
  await app.paste('terminal-input', { text: ':poll-count' });
  await runCmd(app, 'terminal-transcript');
  const afterMatch = app.texts().join(' ').match(/monitor_polls=(\d+)/);
  expect(Number(afterMatch![1])).toBe(pollsBefore);
  await app.press('关闭');

  // 5. Trigger background output + OSC 133 completion on unfocused Terminal #1
  //    -> lights up amber `•` badge (`unread-<id>`) and logs clickable notice in Notification Center
  await app.paste('terminal-input', { text: `:bg ${term1.id} 0` });
  await app.waitFor('unread-' + term1.id);

  // Open Notification Center via Command Palette ("通知")
  await app.press('command-palette-btn');
  await app.waitFor('global-command-palette');
  await app.type('command-palette-input', '通知');
  await app.waitFor('cmd-open-notifications');
  await app.press('cmd-open-notifications');
  await app.waitFor('notification-center');

  const noticeTexts = app.texts().join(' ');
  expect(noticeTexts).toContain('超过 90% 阈值');
  expect(noticeTexts).toContain('退出码 0');

  // 6. Click the command notification -> jumps focus back to Terminal #1 and clears unread dot!
  await app.press('Tab 1 · 退出码 0');
  await app.waitUntil(() => !app.layout('unread-' + term1.id));

  // 7. Clear notifications
  await app.waitFor('clear-notifications');
  await app.press('clear-notifications');
  await app.waitFor('暂无跨窗格事件通知');
});

test('Stage M4: Multi-Tab Bar, MRU toggle (⌘⌥M) & pinned-tab close protection', async () => {
  await using app = await signedIn('macos', { 'negiko.locale': 'zh-CN' }, 1280);
  await app.press('Close');
  await app.press('Studio');

  // Launch first terminal -> creates Tab 1 in studio-tab-bar
  await app.press('launch-pty-in-n1-/work');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-submit');
  await app.waitFor('studio-tab-bar');
  await app.waitFor('new-studio-tab');
  const firstId = historyOf(app).sessions[0].id;
  await app.waitFor('1 · Tab 1');

  // Click `+` new-studio-tab -> creates second distinct tab
  await app.press('new-studio-tab');
  await app.waitFor('2 · Tab 2');
  const secondId = historyOf(app).sessions.find((s) => s.id !== firstId)!.id;
  expect(app.layout('tile-' + secondId)).toBeTruthy();
  expect(app.layout('tile-' + firstId)).toBeNull();

  // Toggle back to most-recently-used tab via Command Palette (`cmd-recent-tab`)
  await app.press('command-palette-btn');
  await app.waitFor('global-command-palette');
  await app.type('command-palette-input', '最近');
  await app.waitFor('cmd-recent-tab');
  await app.press('cmd-recent-tab');
  await app.waitFor('tile-' + firstId);

  // Pin Tab 1 -> renders pinned badge, hides close button, blocks ⌘W with protection toast
  await app.press('1 · Tab 1');
  await app.press('固定标签页 >> nth=0');
  await app.waitFor('label:已固定');

  await app.press('command-palette-btn');
  await app.waitFor('global-command-palette');
  await app.type('command-palette-input', '关闭当前窗格');
  await app.waitFor('cmd-close-pane');
  await app.press('cmd-close-pane');
  await app.waitFor('标签已固定，请先取消固定后再关闭');
  // Pinned Tab 1 stays alive!
  expect(app.layout('tile-' + firstId)).toBeTruthy();

  // Unpin Tab 1 -> now closing succeeds
  await app.press('取消固定标签页');
  await app.waitUntil(() => app.layout('label:已固定') === null);
  await app.press('关闭标签页 >> nth=0');
  await app.waitUntil(() => !app.texts().includes('1 · Tab 1'));
  await app.waitFor('tile-' + secondId);
});

test('Stage M4: Arbitrary nested hybrid split tree (2 PTY + 1 Harness), OSC 7 CWD inheritance, temporary zoom & file drop escaping', async () => {
  // Unit assertion for Negiko-style POSIX shell quoting of dropped file:// URIs & links
  expect(formatDroppedFileUris(['file:///tmp/my%20file.rs', "file:///tmp/it's.txt"])).toBe(
    "'/tmp/my file.rs' '/tmp/it'\\''s.txt'",
  );
  expect(formatDroppedFileUris(['file:///C:/Users/dev/a%20b.ts'], ['https://example.com/x'])).toBe(
    "'C:/Users/dev/a b.ts' 'https://example.com/x'",
  );

  await using app = await signedIn('macos', { 'negiko.locale': 'zh-CN' }, 1280);
  await app.press('Close');
  await app.press('Studio');

  // 1. Open Terminal #1 in /work and emit OSC 7 shell_cwd -> /work/projects/app-a
  await app.press('launch-pty-in-n1-/work');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-submit');
  await app.waitFor('terminal-grid');
  const p1 = historyOf(app).sessions[0];
  await app.paste('terminal-input', {
    text: '\x1b]7;file://localhost/work/projects/app-a\x07ready',
  });
  await app.waitFor('terminal-grid');

  // 2. Split horizontally right -> new Terminal #2 inherits live OSC 7 cwd (/work/projects/app-a)!
  await runCmd(app, 'split-right');
  await app.waitUntil(() => historyOf(app).sessions.length === 2);
  const p2 = historyOf(app).sessions.find((s) => s.id !== p1.id)!;
  expect(p2.cwd).toBe('/work/projects/app-a');
  await app.waitFor('tile-' + p1.id);
  await app.waitFor('tile-' + p2.id);

  // 3. Split Terminal #2 vertically with a Harness CLI agent (`codex`) -> 3-pane hybrid nested binary split tree!
  await app.press('split-harness-' + p2.id);
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-item-agent-codex');
  await app.waitFor('launcher-mode-structured');
  await app.press('launcher-mode-structured');
  await app.press('launcher-submit');
  await app.waitFor('acp-input');
  const p3 = historyOf(app).sessions.find((s) => s.kind === 'acp')!;
  expect(p3.cwd).toBe('/work/projects/app-a');

  // All 3 panes (2 Terminals + 1 Harness) coexist simultaneously in a single tab (×3 badge)!
  expect(app.layout('tile-' + p1.id)).toBeTruthy();
  expect(app.layout('tile-' + p2.id)).toBeTruthy();
  expect(app.layout('tile-' + p3.id)).toBeTruthy();
  expect(app.texts()).toContain('×3');

  // 4. Temporary Zoom (⌘⌥Z) hides sibling panes and renders zoomed-pane-badge; clicking badge restores all 3 panes
  await app.press('zoom-pane-' + p3.id);
  await app.waitFor('zoomed-pane-badge');
  expect(app.layout('tile-' + p3.id)).toBeTruthy();
  expect(app.layout('tile-' + p1.id)).toBeNull();
  expect(app.layout('tile-' + p2.id)).toBeNull();

  await app.press('zoomed-pane-badge');
  await app.waitUntil(() => !app.layout('zoomed-pane-badge'));
  expect(app.layout('tile-' + p1.id)).toBeTruthy();
  expect(app.layout('tile-' + p2.id)).toBeTruthy();
  expect(app.layout('tile-' + p3.id)).toBeTruthy();
});

test('Stage M4: Save & 1-click restore Named Workspace Template (multi-tab + hybrid split)', async () => {
  await using app = await signedIn('macos', { 'negiko.locale': 'zh-CN' }, 1280);
  await app.press('Close');
  await app.press('Studio');

  // Build a 2-tab workspace: Tab 1 (pinned, hybrid Terminal + codex split) + Tab 2 (Terminal)
  await app.press('launch-pty-in-n1-/work');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-submit');
  await app.waitFor('terminal-grid');

  await runCmd(app, 'split-harness');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-item-agent-codex');
  await app.waitFor('launcher-mode-structured');
  await app.press('launcher-mode-structured');
  await app.press('launcher-submit');
  await app.waitFor('acp-input');
  await app.waitFor('×2');

  // Pin Tab 1
  await app.press('固定标签页');
  await app.waitFor('label:已固定');

  // Add Tab 2
  await app.press('new-studio-tab');
  await app.waitFor('2 · Tab 2');

  // Save layout as Named Workspace Template via Command Palette
  await app.press('command-palette-btn');
  await app.waitFor('global-command-palette');
  await app.type('command-palette-input', '命名工作区');
  await app.waitFor('cmd-save-workspace-template');
  await app.press('cmd-save-workspace-template');
  await app.waitFor('save-workspace-template-sheet');
  await app.type('workspace-template-name', '全栈联调工作区');
  await app.press('confirm-save-workspace-template');
  await app.waitFor('已保存工作区模板「全栈联调工作区」');

  // Close all existing tabs (unpin Tab 1 first)
  await app.press('关闭标签页');
  await app.press('取消固定标签页');
  await app.press('关闭标签页');
  await app.waitUntil(() => !app.layout('studio-tab-bar'));

  // Restore "全栈联调工作区" from Command Palette in 1 click!
  await app.press('command-palette-btn');
  await app.waitFor('global-command-palette');
  await app.type('command-palette-input', '全栈联调工作区');
  await app.waitFor('恢复工作区：全栈联调工作区');
  await app.press('恢复工作区：全栈联调工作区');

  // Verify pinned Tab 1 with ×2 hybrid split (Terminal + Harness) and Tab 2 are reconstructed!
  await app.waitFor('已恢复工作区「全栈联调工作区」');
  await app.waitFor('studio-tab-bar');
  await app.waitFor('label:已固定');
  await app.waitFor('×2');
  await app.waitFor('terminal-grid');
  await app.waitFor('acp-input');
});

test('Negiko UI polish: zero legacy terminal toolbar, collapsed clean Inspector & uncrushed multi-tabs', async () => {
  await using app = await signedIn('macos', { 'negiko.locale': 'zh-CN' }, 1280);
  await app.press('Close');
  await app.press('Studio');

  // Launch single-pane terminal -> clean Negiko chrome without triple-stacked toolbars
  await app.press('launch-pty-in-n1-/work');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-submit');
  await app.waitFor('terminal-grid');

  const texts = app.texts();
  // Zero old Negiko v1 debug toolbar buttons or single-pane Tile sub-header
  expect(app.layout('terminal-size')).toBeNull();
  expect(texts).not.toContain('A-');
  expect(texts).not.toContain('A+');
  expect(texts).not.toContain('100%');
  expect(texts).not.toContain('单窗');
  expect(texts).not.toContain('分屏');
  expect(texts).not.toContain('四宫格');
  expect(texts).not.toContain('Terminal · Build Mac');

  // Right WorkspaceInspector is collapsed by default on launch
  expect(app.layout('workspace-inspector')).toBeNull();

  // Opening WorkspaceInspector via toggle-inspector shows NO Cursor / VS Code / Zed buttons
  await app.press('toggle-inspector');
  await app.waitFor('workspace-inspector');
  const inspectorTexts = app.texts();
  expect(inspectorTexts).not.toContain('Cursor');
  expect(inspectorTexts).not.toContain('VS Code');
  expect(inspectorTexts).not.toContain('Zed');
  expect(app.layout('reveal-in-finder')).toBeTruthy();

  // Close inspector and open 4 tabs -> every tab keeps width >= 100 (never crushed to a sliver)
  await app.press('toggle-inspector');
  await app.waitUntil(() => !app.layout('workspace-inspector'));
  await app.press('new-studio-tab');
  await app.waitFor('2 · Tab 2');
  await app.press('new-studio-tab');
  await app.waitFor('3 · Tab 3');
  await app.press('new-studio-tab');
  await app.waitFor('4 · Tab 4');

  for (let i = 0; i < 4; i++) {
    const box = app.layout('studio-tab-pill-' + i);
    expect(box).toBeTruthy();
    expect(box!.width).toBeGreaterThanOrEqual(100);
  }
});

test('VS Code Source Control (empty repo init, branch popover, commits, stash, discard) & 2-column Sidebar Settings', async () => {
  await using app = await signedIn('macos', { 'negiko.locale': 'zh-CN' }, 1280);
  // 1. Verify 5-group 17-page Settings window switches cleanly across categories
  await app.waitFor('settings-sidebar');
  await app.press('General');
  await app.waitFor('系统资源监控告警');
  await app.press('85%');
  await app.press('Providers');
  await app.waitFor('providers-master-detail');
  expect(app.texts()).toContain('已启用');
  expect(app.texts()).toContain('提供商');
  await app.press('Nodes & CLI');
  await app.waitFor('当前账号已绑定设备');
  await app.press('Account');
  await app.waitFor('operator · 管理员');
  await app.press('Close');

  await app.press('Studio');

  // 2. Open terminal in non-git folder /work/projects/norepo -> clean empty-repo state + Initialize Repository
  await app.press('+ Terminal');
  await app.waitFor('launch-columns-modal');
  await app.waitFor('launcher-enter-projects');
  await app.press('launcher-enter-projects');
  await app.waitFor('launcher-folder-norepo');
  await app.press('launcher-folder-norepo');
  await app.waitFor('当前：/work/projects/norepo');
  await app.press('launcher-submit');
  await app.waitFor('terminal-grid');

  await app.press('toggle-inspector');
  await app.waitFor('workspace-inspector');
  await app.press('Git & Worktrees');
  await app.waitFor('git-empty-repo');
  expect(app.texts()).toContain('当前目录尚无 Git 仓库');
  expect(app.layout('git-commit-msg')).toBeNull();
  await app.press('Initialize Repository');
  await app.waitFor('git-branch-trigger');
  await app.waitFor('git-commit-msg');

  // 3. Open terminal in /work repo -> verify Branch Popover, Commits accordion + diff, Stash, and 2-step Discard
  await app.press('launch-pty-in-n1-/work');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-submit');
  await app.waitFor('git-branch-trigger');
  expect(app.texts()).toContain('源代码管理 (1)');

  // Branch Switcher Popover: create & switch to feat-sc
  await app.press('git-branch-trigger');
  await app.waitFor('git-branch-popover');
  await app.type('git-new-branch', 'feat-sc');
  await app.press('+ Branch');
  await app.waitUntil(() => app.texts().includes('feat-sc'));

  // Commits accordion: expand, click commit -> previews commit diff, then close diff
  await app.press('toggle-git-commits');
  await app.waitFor('git-commit-abc1234');
  await app.press('git-commit-abc1234');
  await app.waitFor('workspace-diff');
  expect(app.texts().join(' ')).toContain('commit diff abc1234');
  await app.press('close-git-diff');
  await app.waitUntil(() => !app.layout('workspace-diff'));

  // Stash popover: push & pop
  await app.press('git-stash-trigger');
  await app.waitFor('git-stash-popover');
  await app.type('git-stash-msg', 'wip stash');
  await app.press('git-stash-push');
  await app.waitFor('stash-pop-0');
  await app.press('stash-pop-0');
  await app.waitFor('暂无贮藏记录');
  await app.press('git-stash-trigger');

  // 2-step Discard clears lib.rs change
  await app.waitFor('Discard lib.rs');
  await app.press('Discard lib.rs');
  await app.waitFor('Confirm discard lib.rs');
  await app.press('Confirm discard lib.rs');
  await app.waitFor('工作区干净，暂无未提交更改');
});

test('UI craft polish: centered CommandPalette overlay, quiet file-read vs expandable command tools, and hierarchical File Explorer tree', async () => {
  await using app = await signedIn('macos', { 'negiko.locale': 'zh-CN' }, 1280);
  await app.press('Close');
  await app.press('Studio');

  // 1. CommandPalette renders centered on 1280px desktop (never shrunk at top-left)
  await app.press('command-palette-btn');
  await app.waitFor('global-command-palette');
  const palRect = app.layout('global-command-palette')!;
  expect(palRect.width).toBeGreaterThanOrEqual(500);
  expect(palRect.x).toBeGreaterThan(200);
  await app.keyboard.press('escape');
  await app.waitUntil(() => !app.layout('global-command-palette'));

  // 2. Start codex in zh-CN -> verify quiet file-read trace vs expandable shell command card,
  // localized composer ghost dropdowns, and zero IDE: VS Code row or teal ACP badge
  await app.press('+ ACP Agent');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-item-agent-codex');
  await app.press('launcher-mode-structured');
  await app.press('launcher-submit');
  await app.waitFor('acp-input');
  expect(app.texts()).toContain('思考 · 高');
  expect(app.texts()).toContain('模式 · 默认');
  expect(app.texts()).not.toContain('ACP');

  await app.type('acp-input', 'tool-trace-demo');
  await app.press('Prompt');
  await app.waitUntil(() => app.texts().join(' ').includes('全部检查已完成'));

  // File read renders as quiet 1-line trace without dumping raw file body or IDE: VS Code row
  await app.waitFor('tool-trace-row');
  expect(app.texts().join(' ')).toContain('读取 README.md');
  expect(app.texts().join(' ')).not.toContain('SECRET_RAW_FILE_BODY_SHOULD_NOT_EXPAND');
  expect(app.texts().join(' ')).not.toContain('IDE: VS Code');

  // Shell execution renders dark command card and expands stdout only when clicked
  await app.waitFor('tool-command-card');
  expect(app.texts().join(' ')).toContain('$ cargo test --workspace');
  expect(app.texts().join(' ')).toContain('完成');
  expect(app.layout('tool-command-output')).toBeNull();
  await app.press('tool-command-header');
  await app.waitFor('tool-command-output');
  expect(app.texts().join(' ')).toContain('test result: ok. 42 passed');

  // 3. Hierarchical File Explorer Tree + Full-Height Editor (zero per-row red trash icons)
  await app.press('toggle-inspector');
  await app.waitFor('inspector-file-tree');
  await app.waitFor('tree-row-projects');
  await app.waitFor('tree-row-lib.rs');
  expect(app.layout('Delete lib.rs')).toBeNull();
  expect(app.layout('Delete projects')).toBeNull();

  // Expanding 'projects' keeps root 'lib.rs' visible alongside nested 'app-a'
  await app.press('tree-row-projects');
  await app.waitFor('tree-row-app-a');
  expect(app.layout('tree-row-lib.rs')).not.toBeNull();
  expect(app.layout('tree-row-app-a')).not.toBeNull();

  // Collapse all hides nested children
  await app.press('collapse-all-files');
  await app.waitUntil(() => !app.layout('tree-row-app-a'));

  // Opening a file switches to full-height editor view, saves, and returns via back-to-file-tree
  await app.press('tree-row-lib.rs');
  await app.waitFor('inspector-file-viewer');
  await app.waitFor('inspector-editor');
  expect(app.layout('inspector-editor')!.height).toBeGreaterThanOrEqual(160);
  await app.press('Save file');
  await app.waitUntil(() => app.texts().join(' ').includes('已保存'));
  await app.press('back-to-file-tree');
  await app.waitFor('inspector-file-tree');
  await app.waitFor('tree-row-lib.rs');
});

test('v6: Token Savings Ledger, ComputerUse Doctor, External CLI MCP Proxy, Lazy BrowserUse/ComputerUse approvals & SSH Askpass dialog', async () => {
  // 1. Local mode: verify Token Saver pill + Settings cards + ComputerUse Doctor + MCP Proxy copy
  await using local = await open('./tests/Scenario.tsx', {
    width: 1280,
    height: 1000,
    platform: 'macos',
    host: { params: { localScenario: true } },
    storage: { 'negiko.locale': 'zh-CN' },
  });
  await local.waitFor('sidebar-toksave-pill');
  expect(local.texts()).toContain('已省 5.0k');

  // Clicking sidebar-toksave-pill opens Settings -> Token Saver with settings-toksave-card & MCP Proxy card
  await local.press('sidebar-toksave-pill');
  await local.waitFor('settings-page-toksave');
  await local.waitFor('settings-toksave-card');
  expect(local.texts().join(' ')).toContain('Token 节省账本');
  expect(local.texts().join(' ')).toContain('5.0k');
  expect(local.texts().join(' ')).toContain('4.8k → 1.2k');
  expect(local.texts().join(' ')).toContain('75%');
  await local.waitFor('settings-mcp-proxy-card');
  await local.press('copy-mcp-proxy-config');
  expect(local.clipboard()).toContain('"negikod"');
  expect(local.clipboard()).toContain('"mcp-proxy"');

  // ComputerUse tab: ComputerUse Doctor queries computer.doctor and rechecks
  await local.press('ComputerUse');
  await local.waitFor('settings-computer-doctor');
  await local.waitFor('已就绪');
  expect(local.texts().join(' ')).toContain('无障碍控制 (AX)');
  expect(local.texts().join(' ')).toContain('后台窗口截图');
  expect(local.texts().join(' ')).toContain('请在系统设置中启用屏幕录制权限。');
  await local.press('refresh-computer-doctor');
  await local.waitUntil(() => !local.texts().join(' ').includes('请在系统设置中启用屏幕录制权限。'));
  await local.press('Close');

  // 2. Resident Bot: enable BrowserUse & ComputerUse switches, run lazy activation + approval gates
  await local.press('Edit Bot');
  await local.waitFor('bot-browser-tools-switch');
  await local.press('bot-browser-tools-switch');
  await local.press('bot-computer-tools-switch');
  await local.press('Save Bot');
  await local.waitFor('composer');

  await local.type('composer', 'v6-browser-and-computer');
  await local.press('Send');

  // First approval gate: Browser @b1: Checkout -> Allow once -> browser.decide -> seamless retry
  await local.waitFor('Browser @b1: Checkout');
  await local.press('Allow once');

  // Second approval gate: Computer @c1: Delete Note -> Allow once -> computer.decide -> seamless retry
  await local.waitFor('Computer @c1: Delete Note');
  await local.press('Allow once');

  await local.waitUntil(() => local.texts().join(' ').includes('v6 自动化全部完成'));
  // Quiet 1-line tool traces (no dark command card, no raw snapshot body dumped)
  await local.waitFor('tool-trace-row');
  expect(local.layout('tool-command-card')).toBeNull();
  expect(local.texts().join(' ')).not.toContain('SNAPSHOT_SECRET_BODY_DO_NOT_DUMP');
  expect(local.texts().join(' ')).toContain('启用工具组 · browser');
  expect(local.texts().join(' ')).toContain('打开网页 · https://example.com');
  expect(local.texts().join(' ')).toContain('页面操作 · @b1');
  expect(local.texts().join(' ')).toContain('桌面操作 · @c1');

  // 3. SSH Askpass modal: centered dialog handling ssh.auth_prompt -> ssh.auth_reply
  await local.press('Studio');
  await local.press('+ Terminal');
  await local.waitFor('launch-columns-modal');
  await local.press('launcher-submit');
  await local.waitFor('terminal-grid');
  await local.paste('terminal-input', { text: ':askpass' });
  await local.waitFor('ssh-auth-dialog');
  const dlg = local.layout('ssh-auth-dialog')!;
  expect(dlg.width).toBeGreaterThanOrEqual(380);
  expect(dlg.x).toBeGreaterThan(200);
  expect(local.texts().join(' ')).toContain('SSH 身份验证');
  expect(local.texts().join(' ')).toContain('gpu-box');
  await local.type('ssh-auth-input', 's3cr3t-pass');
  await local.press('ssh-auth-submit');
  await local.waitUntil(() => !local.layout('ssh-auth-dialog'));
  await runCmd(local, 'terminal-transcript');
  expect(local.texts().join(' ')).toContain('askpass_reply=s3cr3t-pass');
  await local.press('Close');
});

test('v7 Settings Center: 5-group 17-page search, 10-theme live switch, P1 Master-Detail + Live Test & 3 Engine pages', async () => {
  await using app = await open('./tests/Scenario.tsx', {
    width: 1280,
    height: 1000,
    platform: 'macos',
    host: { params: { localScenario: true } },
    storage: { 'negiko.locale': 'zh-CN' },
  });

  await app.press('Settings');
  await app.waitFor('settings-modal');
  await app.waitFor('settings-search-input');

  // 1. Live search across all 17 pages -> jump to Appearance -> live switch Tokyo Night theme
  await app.type('settings-search-input', 'tokyo');
  await app.waitFor('Appearance');
  await app.press('Appearance');
  await app.waitFor('settings-page-appearance');
  await app.waitFor('theme-card-tokyo-night');
  await app.press('theme-card-tokyo-night');
  await app.waitUntil(() => app.storage()['negiko.theme.preset'] === 'tokyo-night');
  expect(app.viewStyle('app-shell')!.backgroundColor).toBe('#1a1b26ff');
  await app.clear('settings-search-input');

  // 2. Providers P1 Master-Detail + Capability Test (Streaming Chat & TTFT Probe)
  await app.press('Providers');
  await app.waitFor('providers-master-detail');
  await app.press('providers-card-local-p');
  const disabledSwitch = app.layout('providers-disabled-switch')!;
  expect(disabledSwitch.width).toBeGreaterThanOrEqual(36);
  expect(disabledSwitch.height).toBeGreaterThanOrEqual(20);
  await app.press('providers-batch-btn');
  const batchCheck = app.layout('providers-batch-check-local-p')!;
  expect(batchCheck.width).toBeGreaterThanOrEqual(17);
  expect(batchCheck.height).toBeGreaterThanOrEqual(17);
  await app.press('providers-batch-check-local-p');
  expect(app.accessibility('providers-batch-check-local-p')?.checked).toBe('true');
  await app.press('providers-batch-btn');
  await app.press('providers-advanced-toggle');
  await app.waitFor('providers-test-cap-probe_chat');
  await app.press('providers-test-cap-probe_chat');
  await app.press('providers-run-test');
  await app.waitFor('providers-test-output');
  expect(app.texts().join(' ')).toContain('Pong from provider capability probe!');

  // 3. Nodes & CLI P1 Master-Detail + 1-click Curated MCP Preset (Context7) + CLI Probe
  await app.press('Nodes & CLI');
  await app.waitFor('nodes-cli-master-detail');
  await app.press('nodes-cli-add-btn');
  await app.waitFor('nodes-cli-add-mcp-preset-context7');
  await app.press('nodes-cli-add-mcp-preset-context7');
  await app.waitFor('Save MCP server');
  await app.press('Save MCP server');
  await app.waitFor('nodes-cli-card-mcp-context7');

  // 4. Token Saver page + Compression Preview Lab
  await app.press('Token Saver');
  await app.waitFor('settings-page-toksave');
  await app.waitFor('toksave-preview-lab');
  const tokenSwitch = app.layout('toksave-enabled-switch')!;
  expect(tokenSwitch.width).toBeGreaterThanOrEqual(36);
  expect(tokenSwitch.height).toBeGreaterThanOrEqual(20);
  await app.press('toksave-enabled-switch');
  await app.waitUntil(() => app.accessibility('toksave-enabled-switch')?.checked === 'false');
  await app.press('toksave-enabled');
  await app.waitUntil(() => app.accessibility('toksave-enabled-switch')?.checked === 'true');
  await app.press('run-toksave-preview');
  await app.waitFor('toksave-lab-result');
  expect(app.texts().join(' ')).toContain('[toksave folded]');

  // 5. BrowserUse page: MV3 Extension Relay export + copy chrome://extensions
  await app.press('BrowserUse');
  await app.waitFor('settings-page-browser');
  await app.waitFor('browser-relay-panel');
  const webpSlider = app.layout('browser-webp-slider')!;
  expect(webpSlider.width).toBeGreaterThanOrEqual(100);
  expect(webpSlider.height).toBeGreaterThanOrEqual(20);
  await app.press('browser-relay-export');
  await app.waitUntil(() => app.texts().join(' ').includes('~/Negiko/browser-extension'));
  await app.press('browser-run-snapshot');
  await app.waitUntil(() => app.texts().join(' ').includes('600 → 80 tokens'));
  await app.press('browser-copy-ext-url');
  expect(app.clipboard()).toBe('chrome://extensions');

  // 6. ComputerUse page: privacy opener + Approved Apps allowlist grant/revoke
  await app.press('ComputerUse');
  await app.waitFor('settings-page-computer');
  await app.waitFor('computer-approved-apps');
  await app.press('open-ax-privacy');
  await app.type('grant-app-name', 'Music');
  await app.type('grant-app-bundle', 'com.apple.Music');
  await app.press('grant-app-btn');
  await app.waitFor('revoke-app-com.apple.Music');
  await app.press('revoke-app-com.apple.Music');
  await app.waitUntil(() => !app.layout('revoke-app-com.apple.Music'));

  // 7. Intelligence and secrets
  await app.press('Skills & MCP');
  await app.waitFor('settings-page-skills');
  expect(app.texts().join(' ')).toContain('rust-review');
  await app.press('prompts');
  await app.waitFor('new-prompt-template');
  expect(app.layout('new-personal-skill')).toBeNull();
  await app.press('Memory');
  await app.waitFor('settings-page-memory');
  await app.type('memory-add-input', 'Prefer pure Rust SQLite FTS5');
  await app.press('memory-add-btn');
  await app.waitUntil(() => app.texts().join(' ').includes('Prefer pure Rust SQLite FTS5'));
  await app.press('Search & Cron');
  await app.waitFor('settings-page-search-cron');
  await app.press('probe-web-search-btn');
  await app.waitUntil(() => app.texts().join(' ').includes('Negiko v7 Architecture'));
  await app.press('Secrets');
  await app.waitFor('settings-secrets-vault');
  await app.type('secret-name-input', 'GITHUB_TOKEN');
  await app.type('secret-value-input', 'ghp_super_secret');
  await app.press('save-secret-btn');
  await app.waitUntil(() => app.texts().join(' ').includes('${SECRET:GITHUB_TOKEN}'));
  expect(app.texts().join(' ')).not.toContain('ghp_super_secret');
  await app.press('Close');
});

test('v7 Productivity Suite: Artifacts, Window Capture, Universal @Mention, In-flight Queue + Goal Loop, AI Commit, Active Ports, Global Search & Bot Rooms', async () => {
  await using app = await signedIn('macos', { 'negiko.locale': 'zh-CN' }, 1280, {}, true);
  await app.press('Close');

  // 1. Artifacts live preview + Quote chip + Telemetry Popover in BotView
  await app.type('composer', 'artifact-demo');
  await app.press('Send');
  await app.waitFor('bot-artifacts-toggle');
  await app.press('bot-artifacts-toggle');
  await app.waitFor('artifacts-pane');
  await app.waitFor('artifact-mermaid-preview');

  // 2. Window capture quick attachment (🪟 截取窗口)
  await app.press('capture-window-btn');
  await app.waitFor('capture-window-popover');
  await app.press('capture-win-7001');
  await app.waitUntil(() => app.texts().join(' ').includes('Notes'));

  // 3. Universal @ mention (@git-diff)
  await app.press('Mention file');
  await app.waitFor('mention-browser');
  await app.press('git');
  await app.press('mention-insert-git-diff');
  await app.waitUntil(() => app.texts().join(' ').includes('@git-diff'));

  // 4. Goal Loop trigger + In-Flight Queue bar while streaming
  await app.press('goal-loop-trigger');
  await app.waitFor('goal-loop-popover');
  await app.type('goal-loop-condition-input', '直到测试全部通过');
  await app.press('start-goal-loop-btn');
  await app.waitFor('goal-loop-active-banner');
  await app.press('stop-goal-loop');

  await app.type('composer', 'hold');
  await app.press('Send');
  await app.waitFor('Stop');
  await app.type('composer', 'queued follow up task');
  await app.press('enqueue-inflight-btn');
  await app.waitFor('inflight-queue-bar');
  expect(app.texts().join(' ')).toContain('queued follow up task');
  await app.press('Stop');

  // 5. Multi-Bot Collaborative Room (+ 协作室)
  await app.press('new-bot-room-btn');
  await app.waitFor('room-name-input');
  await app.type('room-name-input', '架构评审室');
  await app.type('room-goal-input', '核对 v7 接口契约');
  await app.press('confirm-create-room');
  await app.waitFor('bot-room-view');
  await app.type('bot-room-input', '检查前后端协议是否一致');
  await app.press('bot-room-send');
  await app.waitUntil(() => app.texts().join(' ').includes('Concurred on'));
  await app.press('leave-bot-room');

  // 6. Global Cross-Session Search (⌘⇧F via Command Palette)
  await runCmd(app, 'global-search');
  await app.waitFor('global-search-modal');
  await app.type('global-search-input', 'v7');
  await app.waitFor('search-hit-hit-studio-1');
  await app.keyboard.press('escape');
  await app.waitUntil(() => !app.layout('global-search-modal'));

  // 7. Studio: Active Local Port pill (:5173) + Git AI Commit Message + Inspector Artifacts tab
  await app.press('Studio');
  await app.press('launch-pty-in-n1-/work');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-submit');
  await app.waitFor('terminal-grid');
  await app.waitFor('active-port-pill');
  expect(app.texts().join(' ')).toContain(':5173');

  await app.press('toggle-inspector');
  await app.waitFor('workspace-inspector');
  await app.press('inspector-tab-artifacts');
  await app.waitFor('artifacts-pane');

  await app.press('Git & Worktrees');
  await app.waitFor('git-ai-commit-btn');
  await app.press('git-ai-commit-btn');
  await app.waitUntil(() =>
    app.value('git-commit-msg') === 'feat(v7): update lib.rs with clean commit summary',
  );
});

for (const locale of ['zh-CN', 'en']) {
  test('Settings: flat switches and five System pages in ' + locale, async () => {
    await using app = await open('./tests/Scenario.tsx', {
      width: 1280, height: 1000, platform: 'macos', host: { params: { localScenario: true } },
      storage: { 'negiko.locale': locale },
    });
    const zh = locale === 'zh-CN';
    await app.press('Settings');
    const sidebar = app.layout('settings-sidebar')!;
    const lastItem = app.layout('About')!;
    expect(lastItem.y + lastItem.height).toBeLessThanOrEqual(sidebar.y + sidebar.height);
    await app.press('Memory');
    await app.waitFor('settings-page-memory');
    expect(app.layout('memory-search-input')!.width).toBeGreaterThanOrEqual(100);
    expect(app.layout('memory-add-input')!.width).toBeGreaterThanOrEqual(100);
    expect(app.layout('memory-clear-all')!.width).toBeGreaterThan(0);
    for (const id of ['memory-enable', 'memory-auto-inject']) {
      const toggle = id + '-switch';
      expect(app.layout(toggle)!.width).toBeGreaterThanOrEqual(36);
      expect(app.layout(toggle)!.height).toBeGreaterThanOrEqual(20);
      await app.press(id);
      await app.waitUntil(() => app.accessibility(toggle)?.checked === 'false');
      await app.press(toggle);
      await app.waitUntil(() => app.accessibility(toggle)?.checked === 'true');
    }
    await app.press('Secrets');
    await app.waitFor('settings-page-secrets');
    await app.waitFor(zh ? '密钥库' : 'Secrets');
    expect(app.layout('settings-account-card')).toBeNull();
    await app.press('secret-template-BRAVE_API_KEY');
    await app.type('secret-value-input', 'not-a-real-key');
    await app.press('save-secret-btn');
    await app.waitFor('copy-secret-BRAVE_API_KEY');
    await app.press('copy-secret-BRAVE_API_KEY');
    expect(app.clipboard()).toBe('${SECRET:BRAVE_API_KEY}');
    await app.waitFor(zh ? '已复制' : 'Copied');
    await app.type('secret-search-input', 'nomatch');
    expect(app.layout('copy-secret-BRAVE_API_KEY')).toBeNull();
    await app.clear('secret-search-input');
    await app.waitFor('update-secret-BRAVE_API_KEY');
    await app.press('Network');
    await app.waitFor('settings-page-network');
    await app.waitFor(zh ? '网络与代理' : 'Network & Proxy');
    expect(app.layout('settings-secrets-vault')).toBeNull();
    await app.type('proxy-http', 'http://127.0.0.1:7890');
    await app.press('save-proxy-btn');
    const prefs = () => JSON.parse(app.storage()['negiko.v7.settings']);
    await app.waitUntil(() => prefs().proxy.http_proxy === 'http://127.0.0.1:7890');
    expect(prefs().proxy.no_proxy).toBe('127.0.0.1, localhost, ::1, *.local');
    const flag = app.layout('proxy-scope-llm-switch')!;
    expect(flag.width).toBeGreaterThanOrEqual(36);
    expect(flag.height).toBeGreaterThanOrEqual(20);
    await app.press('proxy-scope-llm');
    await app.waitUntil(() => prefs().proxy.scope_llm === false);
    await app.press('proxy-scope-llm-switch');
    await app.waitUntil(() => prefs().proxy.scope_llm === true);
    await app.press('clear-proxy-btn');
    await app.waitUntil(() => prefs().proxy.http_proxy === '');
    await app.press('network-ping-btn');
    await app.waitUntil(() => app.texts().some((text) => /^\d+ ms$/.test(text)));
    await app.press('Account');
    await app.waitFor('settings-page-account');
    await app.waitFor(zh ? '账号与云端' : 'Account & Cloud');
    await app.waitFor('settings-account-card');
    expect(app.viewStyle('settings-account-card')!.cornerRadii ?? null).toBeNull();
    expect(app.viewStyle('settings-account-card')!.backgroundColor ?? null).toBeNull();
    expect(app.layout('settings-admin-card')).toBeNull();
    expect(app.layout('hub-url')).toBeTruthy();
    await app.press('Data & Backup');
    await app.waitFor('settings-page-data');
    await app.waitFor(zh ? '数据与备份' : 'Data & Backup');
    await app.press('export-config-json');
    await app.waitFor(zh ? '已复制' : 'Copied');
    const backup = JSON.parse(app.clipboard()!);
    expect(backup.v7Settings.proxy.scope_llm).toBe(true);
    expect(Array.isArray(backup.promptTemplates)).toBe(true);
    expect(Array.isArray(backup.cronJobs)).toBe(true);
    expect(app.clipboard()).not.toContain('not-a-real-key');
    await app.press('About');
    await app.waitFor('settings-page-about');
    await app.waitFor(zh ? '关于' : 'About');
    expect(app.layout('about-icon')!.width).toBe(64);
    await app.waitFor('negiko-browser');
    await app.press('copy-diagnostics-btn');
    const info = JSON.parse(app.clipboard()!);
    expect(info.locale).toBe(locale);
    expect(info.policy).toBe('full_trust');
    expect(info.version).toBe('v0.1.0-alpha.4');
  });
}

test('Settings: validate the whole backup before applying preferences and theme, then confirm reset', async () => {
  await using app = await open('./tests/Scenario.tsx', {
    width: 1280, height: 1000, platform: 'macos', host: { params: { localScenario: true } },
    storage: { 'negiko.locale': 'en' },
  });
  await app.press('Settings');
  await app.press('Data & Backup');
  await app.waitFor('export-config-json');
  await app.press('export-config-json');
  await app.waitFor('Copied');
  const backup = JSON.parse(app.clipboard()!);
  const prefs = () => JSON.parse(app.storage()['negiko.v7.settings']);
  backup.v7Settings.memory.enabled = false;
  backup.customTheme = { accent: 'invalid' };
  await app.paste('import-config-input', { text: JSON.stringify(backup) });
  await app.press('import-config-json');
  await app.waitFor('Invalid backup format or values. Nothing was imported.');
  expect(prefs().memory.enabled).toBe(true);
  await app.clear('import-config-input');
  backup.customTheme = { accent: '#abcdef' };
  await app.paste('import-config-input', { text: JSON.stringify(backup) });
  await app.press('import-config-json');
  await app.waitFor('Settings imported');
  expect(prefs().memory.enabled).toBe(false);
  expect(JSON.parse(app.storage()['negiko.theme.custom']).accent).toBe('#abcdef');
  await app.press('reset-all-settings');
  expect(prefs().memory.enabled).toBe(false);
  await app.press('confirm-reset-settings');
  await app.waitUntil(() => prefs().memory.enabled === true);
  await app.waitUntil(() => !app.storage()['negiko.theme.custom']);
});

test('Desktop: Mobile QR pairing center, LAN gateway, device trust/revoke & About', async () => {
  await using app = await open('./tests/Scenario.tsx', {
    width: 1280,
    height: 1000,
    platform: 'macos',
    host: { params: { localScenario: true } },
    storage: { 'negiko.locale': 'zh-CN' },
  });
  await app.press('Settings');
  await app.press('Account');
  // Manual & LAN pairing panel is cleanly hidden inside the Manual & LAN Pairing menu by default
  expect(app.layout('settings-mobile-pairing')).toBeNull();
  await app.press('account-manual-menu-btn');
  await app.waitFor('account-menu-lan-pair');
  await app.press('account-menu-lan-pair');
  await app.waitFor('settings-mobile-pairing');
  await app.waitFor('mobile-device-ios-iphone-16');

  // Enable LAN mobile direct gateway & verify active LAN URL
  await app.press('mobile-lan-gateway-switch');
  await app.waitFor('mobile-lan-urls');
  expect(app.texts().join(' ')).toContain('http://192.168.1.42:18420');

  // Generate QR pairing ticket, verify PIN + QR + URI clipboard copy
  await app.press('mobile-generate-qr-btn');
  await app.waitFor('mobile-qr-code');
  await app.waitFor('mobile-pair-pin');
  expect(app.texts().join(' ')).toContain('482910');
  await app.press('mobile-copy-uri-btn');
  expect(app.clipboard()).toContain('negiko://pair?');
  expect(app.clipboard()).toContain('pin=482910');

  // Toggle paired device high-risk approval trust, then revoke it
  await app.press('mobile-trust-ios-iphone-16');
  await app.waitUntil(() => app.accessibility('mobile-trust-ios-iphone-16')?.checked === 'true');
  await app.press('mobile-revoke-ios-iphone-16');
  await app.waitUntil(() => app.layout('mobile-device-ios-iphone-16') === null);

  // Verify the release version in About and diagnostics JSON.
  await app.press('About');
  await app.waitFor('settings-page-about');
  expect(app.texts()).toContain('v0.1.0-alpha.4');
  await app.press('copy-diagnostics-btn');
  expect(JSON.parse(app.clipboard()!).version).toBe('v0.1.0-alpha.4');
});

test('v0.2.0 fresh mobile install can sign into a Hub and work without a desktop', async () => {
  await using app = await open('./tests/Scenario.tsx', {
    width: 390, height: 844, platform: 'ios',
    host: { params: { withCloudServer: true, cloudOnly: true } },
    storage: { 'negiko.locale': 'en' },
    network: {
      ['POST ' + base + 'auth/login']: { body: { user, token: 'session' } },
      [base + 'admin/users']: { body: [user] },
      [base + 'bots']: { body: [] },
      [base + 'providers']: { body: [] },
      [base + 'studio/sessions']: { body: [] },
    },
  });
  await app.waitFor('mobile-connect-guide-card');
  await app.press('mobile-go-connect-btn');
  await app.waitFor('mobile-inline-login-card');
  await app.type('username', 'operator');
  await app.type('password', 'secret');
  await app.press('Sign in');
  await app.waitUntil(() => app.layout('mobile-inline-login-card') === null);
  expect(app.layout('settings-modal')).toBeNull();
  await app.press('mobile-hub-account');
  await app.waitFor('mobile-account-sheet');
  await app.waitFor('operator · admin');
  await app.press('mobile-account-sheet-close');
  await app.waitUntil(() => app.layout('mobile-account-sheet') === null);
  await app.waitFor('mobile-host-cloud-server');
  expect(app.layout('mobile-host-local')).toBeNull();
  await app.press('mobile-cloud-mkdir-btn');
  await app.type('mobile-cloud-mkdir-input', 'scratch');
  await app.press('mobile-cloud-mkdir-confirm');
  await app.waitFor('mobile-cloud-cloned-list');
  expect(app.texts().join(' ')).toContain('/work/scratch');
  await app.press('mobile-cloud-open-studio-btn');
  await app.press('mobile-new-session-btn');
  expect(app.layout('mobile-launch-kind-acp')).toBeNull();
  await app.press('mobile-launch-session-confirm');
  await app.waitFor('terminal-grid');
});

test('v0.2.0 iOS Mobile: 4-tab shell, unified Cloud/Desktop/SSH Hosts, Cloud Git Clone, PIN pairing, Pocket Approval, Negiko keybar & Remote Peek', async () => {
  await using app = await open('./tests/Scenario.tsx', {
    width: 390,
    height: 844,
    platform: 'ios',
    host: { params: { localScenario: true, withCloudServer: true, withWaitingNativeAgent: true, requireSignedApproval: true } },
    storage: { 'negiko.locale': 'zh-CN' },
  });
  await app.waitFor('mobile-shell');
  await app.waitFor('mobile-host-pill');
  await app.waitFor('mobile-tab-bar');
  expect(app.layout('mobile-tab-inbox')).toBeTruthy();
  expect(app.layout('mobile-tab-bots')).toBeTruthy();
  expect(app.layout('mobile-tab-studio')).toBeTruthy();
  expect(app.layout('mobile-tab-nodes')).toBeTruthy();

  // 1. Unified Hosts tab: verify ☁️ Self-Hosted Cloud Server, 💻 Desktop Daemon & 🔑 SSH Bare-Metal
  await app.press('mobile-tab-nodes');
  await app.waitFor('mobile-page-nodes');
  await app.waitFor('mobile-host-cloud-server');
  await app.waitFor('mobile-host-local');
  await app.waitFor('mobile-ssh-host-gpu-box');
  await app.waitFor('mobile-mac-telemetry');

  // 2. Cloud Server operation: clone Git repo directly on self-hosted headless server
  await app.press('mobile-cloud-clone-btn');
  await app.waitFor('mobile-cloud-clone-sheet');
  await app.type('mobile-cloud-clone-url', 'https://github.com/negiko/demo-app.git');
  await app.press('mobile-cloud-clone-confirm');
  await app.waitFor('mobile-cloud-cloned-list');
  expect(app.texts().join(' ')).toContain('/work/demo-app');
  expect(app.texts().join(' ')).toContain('Self-Hosted Cloud');

  // 3. Direct Computer Remote: switch back to Desktop host & pair iPhone via 6-digit PIN
  await app.press('mobile-host-local');
  await app.press('mobile-open-pair-btn');
  await app.waitFor('mobile-pairing-sheet');
  await app.press('mobile-pair-manual-toggle');
  await app.waitFor('mobile-pair-ticket-input');
  await app.type('mobile-pair-ticket-input', 'ticket-v020-1');
  await app.type('mobile-pair-pin-input', '482910');
  await app.press('mobile-pair-submit-btn');
  await app.waitFor('mobile-paired-mac-info');
  expect(app.texts().join(' ')).toContain('Local Mac Studio');
  expect(JSON.parse(app.storage()['negiko.mobile.paired']).session_token).toContain('mob_tok_');

  // 4. Approve pending desktop high-risk request from Inbox tab (mobile.decide)
  await app.press('mobile-tab-inbox');
  await app.waitFor('mobile-approval-card-req-mobile-deploy-1');
  expect(app.texts().join(' ')).toContain('Run production migration');
  await app.press('mobile-approve-once-req-mobile-deploy-1');
  await app.waitUntil(() => app.layout('mobile-approval-card-req-mobile-deploy-1') === null);
  // The state event and the pending list refer to one signed approval, not two cards.
  await app.waitFor('mobile-approval-card-' + waitingNativeId);
  expect(app.layout('mobile-approval-card-native-' + waitingNativeId)).toBeNull();
  await app.press('native-agent-deny-' + waitingNativeId);
  await app.waitUntil(() => app.layout('mobile-approval-card-' + waitingNativeId) === null);

  // 5. Open Studio PTY, operate Negiko Mobile keybar (Ctrl+C + Send to AI)
  await app.press('mobile-tab-studio');
  await app.waitFor('mobile-page-studio');
  await app.press('mobile-new-session-btn');
  await app.waitFor('mobile-new-session-sheet');
  await app.press('mobile-launch-session-confirm');
  await app.waitFor('terminal-grid');
  await app.waitFor('mobile-terminal-keybar');
  await app.press('mobile-key-ctrl-c');
  await app.press('mobile-term-send-ai');
  await app.waitFor('mobile-bot-chat');
  expect(app.texts().join(' ')).toContain('@terminal');

  // 6. Remote Peek: capture Mac window and attach screenshot to AI composer
  await app.press('mobile-tab-studio');
  await app.press('mobile-remote-peek-btn');
  await app.waitFor('mobile-peek-sheet');
  await app.waitFor('mobile-peek-port-5173');
  await app.press('mobile-peek-win-7001');
  await app.waitFor('mobile-peek-image');
  await app.press('mobile-peek-attach-ai');
  await app.waitFor('mobile-bot-chat');
  expect(app.texts().join(' ')).toContain('Notes');
});

test('v0.2.0 Android Mobile: responsive layout, Bot master-detail chat & Cloud Server Studio Agent', async () => {
  await using app = await open('./tests/Scenario.tsx', {
    width: 412,
    height: 915,
    platform: 'android',
    host: { params: { localScenario: true, withCloudServer: true } },
    storage: { 'negiko.locale': 'en' },
  });
  await app.waitFor('mobile-shell');
  await app.waitFor('mobile-host-pill');
  await app.waitFor('mobile-tab-bar');

  // 1. Bots master-detail navigation + voice dictation + chat + back
  await app.press('mobile-tab-bots');
  await app.waitFor('mobile-page-bots');
  await app.press('Negiko');
  await app.waitFor('mobile-bot-chat');
  await app.waitFor('mobile-chat-back');
  await app.press('mobile-chat-voice-btn');
  await app.press('mobile-chat-voice-btn');
  await app.press('mobile-chat-send');
  await app.waitUntil(() => app.texts().join(' ').includes('Alpha saw 1 messages'));
  await app.press('mobile-chat-back');
  await app.waitUntil(() => app.layout('mobile-bot-chat') === null);

  // 2. Select ☁️ Self-Hosted Cloud Server and launch a Cloud Studio Agent (ACP)
  await app.press('mobile-host-pill');
  await app.waitFor('mobile-host-cloud-server');
  await app.press('mobile-select-host-cloud-server');
  await app.press('mobile-cloud-open-studio-btn');
  await app.waitFor('mobile-page-studio');
  await app.press('mobile-new-session-btn');
  await app.waitFor('mobile-new-session-sheet');
  await app.press('mobile-launch-kind-acp');
  await app.press('mobile-node-chip-cloud-server');
  await app.press('mobile-agent-pi');
  await app.press('mobile-launch-session-confirm');
  await app.waitFor('acp-input');
  await app.type('acp-input', 'Check Android cloud flow');
  await app.press('Prompt');
  await app.waitUntil(() => app.texts().join(' ').includes('pi-reply:Check Android cloud flow'));
});

test('Terminal Mode right-hand Assistant Sidebar: toggle via button & ⌘J, attach live PTY output (@terminal), switch Bot & stream reply inline', async () => {
  await using app = await open('./tests/Scenario.tsx', {
    width: 1280,
    height: 920,
    platform: 'macos',
    host: { params: { localScenario: true } },
    storage: { 'negiko.locale': 'zh-CN' },
  });
  await app.waitFor('app-mode-terminal');
  expect(app.layout('open-quick-chat-btn')).toBeNull();

  // Create a second resident Bot so we can verify Bot switching inside Terminal Assistant Sidebar
  await app.press('+ New Bot');
  await app.type('bot-name', 'Ops Helper');
  await app.press('Auto-create dedicated folder');
  await app.waitFor('bot-workspace');
  await app.clear('bot-workspace');
  await app.type('bot-workspace', '/work/ops');
  await app.press('Create Bot');
  await app.waitUntil(() => app.layout('Create Bot') === null);
  await app.waitFor('Ops Helper');

  // Switch to Terminal Mode and open a local shell pane
  await app.press('app-mode-terminal');
  await app.waitFor('terminal-mode-view');
  await app.press('terminal-new-tab-btn');
  await app.waitFor('terminal-grid');
  expect(app.layout('terminal-assistant-sidebar')).toBeNull();

  // Open right-hand Assistant Sidebar via topbar toggle button
  await app.press('toggle-terminal-assistant-btn');
  await app.waitFor('terminal-assistant-sidebar');

  // 1-click attach live PTY output as @terminal chip in composer
  await app.press('terminal-assistant-attach-pty');
  await app.waitUntil(() => app.texts().join(' ').includes('@terminal'));

  // Send prompt inline inside Terminal Assistant Sidebar and verify live PTY context + streaming reply
  await app.type('composer', 'Explain this terminal output');
  await app.press('Send');
  await app.waitUntil(() => app.texts().join(' ').includes('Alpha saw 1 messages'));
  expect(app.texts().join(' ')).toContain('@terminal (/work)');
  expect(app.texts().join(' ')).toContain('Hello世界 output');

  // Switch Bot via the compact header Bot & Topic popover
  await app.press('terminal-assistant-bot-picker');
  await app.waitFor('terminal-assistant-bot-menu');
  await app.press('Negiko');
  await app.waitUntil(() => app.layout('terminal-assistant-bot-menu') === null);
  expect(app.texts().join(' ')).toContain('Negiko');

  // Open in-place Assistant Settings right from Terminal Assistant Sidebar, edit prompt + tools & save
  await app.press('terminal-assistant-settings-btn');
  await app.waitFor('system-prompt');
  await app.clear('system-prompt');
  await app.type('system-prompt', 'Always explain shell exit codes');
  await app.press('Enable Workspace Tools');
  await app.press('Save Bot');
  await app.waitUntil(() => app.layout('Save Bot') === null);
  const savedAfterTermEdit = JSON.parse(app.storage()['negiko.local.bots'] || '[]');
  const updatedNegiko = savedAfterTermEdit.find((b: any) => b.name === 'Negiko');
  expect(updatedNegiko?.system_prompt).toBe('Always explain shell exit codes');
  expect(updatedNegiko?.tools).toBe(true);

  // Toggle closed & reopened via ⌘J keyboard shortcut
  await app.keyboard.press('mod+j');
  await app.waitUntil(() => app.layout('terminal-assistant-sidebar') === null);
  await app.keyboard.press('mod+j');
  await app.waitFor('terminal-assistant-sidebar');
});

test('Settings -> Bots master-detail page manages, creates from template & syncs assistants globally', async () => {
  await using app = await open('./tests/Scenario.tsx', {
    width: 1280,
    height: 920,
    platform: 'macos',
    host: { params: { localScenario: true } },
    storage: { 'negiko.locale': 'zh-CN' },
  });
  await app.waitFor('Settings');
  await app.press('Settings');
  await app.waitFor('settings-sidebar');

  // Navigate to Settings -> Bots
  await app.press('Bots');
  await app.waitFor('settings-page-bots');
  expect(app.texts().join(' ')).toContain('Negiko');

  // Create a new assistant from the Architect expert template
  await app.press('bots-settings-tpl-architect');
  await app.waitFor('bots-settings-auto-folder');
  await app.press('bots-settings-auto-folder');
  await app.waitFor('bots-settings-workspace');
  await app.clear('bots-settings-workspace');
  await app.type('bots-settings-workspace', '/work/arch');
  await app.press('bots-settings-save-btn');
  await app.waitUntil(() => {
    const list = JSON.parse(app.storage()['negiko.local.bots'] || '[]');
    return list.some((b: any) => b.name === '架构师' && b.workspace_dir === '/work/arch');
  });

  // Close Settings and verify the newly created assistant is synced immediately into the Orca sidebar
  await app.press('Close');
  await app.waitUntil(() => app.layout('settings-modal') === null);
  expect(app.texts().join(' ')).toContain('架构师');
});

test('Chat Turn Tick Minimap Rail appears on multi-turn chats and jumps cleanly when clicking a tick', async () => {
  await using app = await open('./tests/Scenario.tsx', {
    width: 1280,
    height: 920,
    platform: 'macos',
    host: { params: { localScenario: true } },
    storage: { 'negiko.locale': 'zh-CN' },
  });
  await app.waitFor('composer');
  // Hidden when fewer than 2 turns
  expect(app.layout('chat-turn-rail')).toBeNull();

  // Turn 1
  await app.type('composer', 'First turn question');
  await app.press('Send');
  await app.waitUntil(() => app.texts().join(' ').includes('Alpha saw 1 messages'));
  expect(app.layout('chat-turn-rail')).toBeNull();

  // Turn 2 -> ruler rail automatically appears with tick 0 and tick 1
  await app.type('composer', 'Second turn follow up');
  await app.press('Send');
  await app.waitUntil(() => app.texts().join(' ').includes('Alpha saw 3 messages'));
  await app.waitFor('chat-turn-rail');
  await app.waitFor('chat-turn-tick-0');
  await app.waitFor('chat-turn-tick-1');

  // Click historical turn tick 0 to jump cleanly without errors
  await app.press('chat-turn-tick-0');
  await app.press('chat-turn-tick-1');
  expect(app.layout('chat-turn-rail')).toBeTruthy();
});

test('v0.1.0-alpha.3 Desktop cross-network loop: signing into Hub preserves local Bots, auto-connects Mac & hides manual pairing in menu', async () => {
  await using app = await open('./tests/Scenario.tsx', {
    width: 1280,
    height: 920,
    platform: 'macos',
    host: { params: { localScenario: true, withMockDesktopHost: true } },
    storage: { 'negiko.locale': 'zh-CN' },
    network: {
      ['POST ' + base + 'auth/login']: { body: { user, token: 'session' } },
      ['POST ' + base + 'nodes/pair/create']: { body: { code: '012345', expires_at_ms: Date.now() + 300000 } },
      [base + 'admin/users']: { body: [user] },
      [base + 'providers']: { body: [] },
      [base + 'bots']: { body: [] },
      [base + 'studio/sessions']: { body: [] },
      [base + 'account/usage']: {
        body: { daily_used_tokens: 150, daily_token_quota: 1000, remaining_percent: 85, online_nodes: 1 },
      },
    },
  });
  await app.waitFor('Negiko');
  await app.waitFor('footer-connection-menu-btn');

  // Open Settings -> Account and sign in (auto-connect local Mac enabled by default)
  await app.press('Settings');
  await app.press('Account');
  await app.waitFor('account-auto-connect-switch');
  await app.type('username', 'operator');
  await app.type('password', 'secret');
  await app.press('Sign in');

  // Auto-connected Mac card is visible with switch ON; manual pairing panels remain hidden in menu
  await app.waitFor('account-this-mac-card');
  await app.waitUntil(() => app.accessibility('account-connect-mac-switch')?.checked === 'true');
  expect(app.layout('settings-mobile-pairing')).toBeNull();
  expect(app.layout('settings-cli-pairing')).toBeNull();

  // Manual pairing menu exposes both headless CLI & serverless LAN options on demand
  await app.press('account-manual-menu-btn');
  await app.waitFor('account-menu-cli-pair');
  await app.waitFor('account-menu-lan-pair');
  await app.press('account-menu-cli-pair');
  await app.waitFor('settings-cli-pairing');

  // Toggle cloud access switch OFF -> local_only, then back ON -> supervised
  await app.press('account-connect-mac-switch');
  await app.waitUntil(() => app.accessibility('account-connect-mac-switch')?.checked === 'false');
  await app.press('account-connect-mac-switch');
  await app.waitUntil(() => app.accessibility('account-connect-mac-switch')?.checked === 'true');

  // Close Settings -> local Bot "Negiko" & local model "Alpha" were NEVER wiped by Hub sign-in
  await app.press('Close');
  await app.waitUntil(() => app.layout('settings-modal') === null);
  expect(app.texts().join(' ')).toContain('Negiko');
  expect(app.texts().join(' ')).toContain('Alpha');
});

test('v0.1.0-alpha.3 Mobile cross-network zero-scan loop: inline login -> auto mobile.hub_enroll -> signed approval without PIN/QR', async () => {
  await using app = await open('./tests/Scenario.tsx', {
    width: 390,
    height: 844,
    platform: 'ios',
    host: { params: { requireSignedApproval: true, mobileZeroScan: true } },
    storage: { 'negiko.locale': 'zh-CN' },
    network: {
      ['POST ' + base + 'auth/login']: { body: { user, token: 'session' } },
      [base + 'admin/users']: { body: [user] },
      [base + 'bots']: { body: [] },
      [base + 'providers']: { body: [] },
      [base + 'studio/sessions']: { body: [] },
      [base + 'account/usage']: {
        body: { daily_used_tokens: 150, daily_token_quota: 1000, remaining_percent: 85, online_nodes: 1 },
      },
    },
  });

  // 1. Fresh mobile opens to onboarding card (never dead empty list)
  await app.waitFor('mobile-connect-guide-card');
  await app.press('mobile-go-connect-btn');
  await app.waitFor('mobile-inline-login-card');

  // 2. Sign in directly inline (never opens desktop SettingsModal)
  await app.type('username', 'operator');
  await app.type('password', 'secret');
  await app.press('Sign in');
  await app.waitUntil(() => app.layout('mobile-inline-login-card') === null);
  expect(app.layout('settings-modal')).toBeNull();

  // 3. Auto-selects online remote Mac WITHOUT eagerly spamming mobile.hub_enroll on login
  await app.waitFor('mobile-host-n1');
  expect(app.storage()['negiko.mobile.hub.creds']).toBeUndefined();

  // 4. Switch to Inbox tab -> clicking Approve lazily enrolls via mobile.hub_enroll and approves with ZERO PIN/QR
  await app.press('mobile-tab-inbox');
  await app.waitFor('mobile-approval-card-req-mobile-deploy-1');
  await app.press('mobile-approve-once-req-mobile-deploy-1');
  await app.waitUntil(() => app.layout('mobile-approval-card-req-mobile-deploy-1') === null);
  expect(app.storage()['negiko.mobile.hub.creds']).toContain('hub-ios-');
});

test('v0.1.0-alpha.4 Mac <-> Hub <-> Web syncs Bot chat history and hides duplicate Mac / Negiko Web entries', async () => {
  const syncedBots: Record<string, any>[] = [];
  const hubNetwork = {
    ['POST ' + base + 'auth/login']: { body: { user, token: 'session' } },
    ['POST ' + base + 'nodes/pair/create']: { body: { code: '012345', expires_at_ms: Date.now() + 300000 } },
    [base + 'admin/users']: { body: [user] },
    [base + 'providers']: { body: [] },
    [base + 'bots']: () => ({ body: syncedBots }),
    ['POST ' + base + 'bots']: (req: StubRequest) => {
      const rec = JSON.parse(req.body!);
      const idx = syncedBots.findIndex((b) => b.id === rec.id);
      if (idx >= 0) syncedBots[idx] = rec;
      else syncedBots.push(rec);
      return { body: rec };
    },
    [base + 'studio/sessions']: { body: [] },
    ['POST ' + base + 'studio/sessions']: (req: StubRequest) => ({ body: JSON.parse(req.body!) }),
    [base + 'account/usage']: {
      body: { daily_used_tokens: 150, daily_token_quota: 1000, remaining_percent: 85, online_nodes: 1 },
    },
  };

  // 1. Desktop Mac creates local multi-turn chat history, then signs in & connects to Hub
  {
    await using mac = await open('./tests/Scenario.tsx', {
      width: 1280,
      height: 920,
      platform: 'macos',
      host: { params: { localScenario: true, withMockDesktopHost: true } },
      storage: { 'negiko.locale': 'zh-CN' },
      network: hubNetwork,
    });
    await mac.waitFor('composer');
    await mac.type('composer', 'Sync check from Mac');
    await mac.press('Send');
    await mac.waitUntil(() => mac.texts().join(' ').includes('Alpha saw 1 messages'));

    await mac.press('Settings');
    await mac.press('Account');
    await mac.type('username', 'operator');
    await mac.type('password', 'secret');
    await mac.press('Sign in');
    await mac.waitFor('account-this-mac-card');

    // Verify full local chat history was uploaded to Hub /api/v1/bots with node_id mapped to paired_id
    await mac.waitUntil(() =>
      syncedBots.some(
        (b) =>
          b.name === 'Negiko' &&
          b.node_id === 'mac-paired-1' &&
          JSON.stringify(b.history?.messages ?? []).includes('Sync check from Mac'),
      ),
    );
    // Main Account card never shows transient "Negiko Web" browser entries
    expect(mac.texts().join(' ')).not.toContain('Negiko Web');
  }

  // 2. Pure Web client signs into the exact same Hub account and immediately sees Mac's chat history
  {
    await using web = await open('./tests/Scenario.tsx', {
      width: 1280,
      height: 920,
      platform: 'macos',
      host: { params: { forceWebAuthGate: true } },
      storage: { 'negiko.locale': 'zh-CN' },
      network: hubNetwork,
    });
    await web.waitFor('web-hub-welcome');
    await web.type('web-hub-username-input', 'operator');
    await web.type('web-hub-password-input', 'secret');
    await web.press('web-hub-login-btn');
    await web.waitUntil(() => web.layout('web-hub-welcome') === null);
    await web.waitUntil(() => web.texts().join(' ').includes('Sync check from Mac'));
    expect(web.texts().join(' ')).toContain('Alpha saw 1 messages');
  }
});

test('v0.3-C: Studio Live Dev Preview (<WebView> fallback) + Click-to-Prompt Element Resolution into ACP Composer', async () => {
  await using app = await open('./tests/Scenario.tsx', {
    width: 1280,
    height: 920,
    platform: 'macos',
    host: { params: { localScenario: true } },
    storage: { 'negiko.locale': 'zh-CN' },
  });
  await app.press('Studio');

  // Open a PTY terminal so :5173 active port pill appears, plus an ACP agent pane
  await app.press('launch-pty-in-local-/work');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-submit');
  await app.waitFor('terminal-grid');
  await app.waitFor('active-port-pill');

  // Open an ACP agent tab in Studio so we can insert picked element context into its composer
  await app.press('+ ACP Agent');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-item-agent-codex');
  await app.press('launcher-mode-structured');
  await app.press('launcher-submit');
  await app.waitFor('acp-input');

  // Clicking :5173 port pill automatically opens Inspector -> Artifacts -> Live Web Preview
  await app.press('active-port-pill');
  await app.waitFor('live-preview-pane');
  expect(app.value('live-preview-url')).toContain('http://localhost:5173');

  // Toggle mobile viewport & inspect mode, then trigger element pick -> preview.resolve_element
  await app.press('live-preview-viewport-toggle');
  await app.press('live-preview-inspect-toggle');
  await app.press('live-preview-pick-simulate');
  await app.waitFor('picked-element-chip');
  expect(app.texts().join(' ')).toContain('src/components/CheckoutBar.tsx:42');

  // Insert resolved file:line prompt snippet straight into focused ACP Agent composer
  await app.press('picked-element-send-agent');
  await app.waitUntil(() =>
    (app.value('acp-input') ?? '').includes('src/components/CheckoutBar.tsx:42'),
  );
});

test('v0.3-C: Studio Multi-Agent Mission Board (AI DAG -> Launch -> Live Event -> Merge) & SSH negikod Upgrade', async () => {
  await using app = await open('./tests/Scenario.tsx', {
    width: 1280,
    height: 960,
    platform: 'macos',
    host: { params: { localScenario: true, withCloudServer: true } },
    storage: { 'negiko.locale': 'zh-CN' },
  });
  await app.press('Studio');

  // 1. Open Mission Board from Studio tab bar
  await app.waitFor('studio-missions-toggle');
  await app.press('studio-missions-toggle');
  await app.waitFor('studio-mission-board');

  // 2. Plan DAG with AI
  await app.type('mission-goal-input', 'Ship v0.3 multi-agent orchestration');
  await app.press('mission-plan-ai-btn');
  await app.waitFor('mission-task-t-api');
  await app.waitFor('mission-task-t-ui');

  // 3. Start parallel execution -> receives live missions.event moving t-api to Review
  await app.press('mission-parallel-2');
  await app.press('mission-start-btn');
  await app.waitFor('mission-merge-t-api');
  expect(app.texts().join(' ')).toContain('测试通过');
  expect(app.texts().join(' ')).toContain('+42 / -8');

  // 4. 1-click merge task branch
  await app.press('mission-merge-t-api');
  await app.waitUntil(() => app.layout('mission-merge-t-api') === null);
  await app.waitFor('mission-col-merged');

  // 5. Settings -> Nodes & CLI -> SSH host -> Probe & 1-Click Deploy negikod
  await app.press('Settings');
  await app.press('Nodes & CLI');
  await app.press('kind-ssh');
  await app.type('p1-ssh-label', 'GPU Server');
  await app.type('p1-ssh-host', '10.0.0.8');
  await app.press('save-ssh-p1');
  await app.waitFor('ssh-probe-daemon-btn');
  await app.press('ssh-probe-daemon-btn');
  await app.waitFor('ssh-daemon-status');
  expect(app.texts().join(' ')).toContain('linux/x86_64');
  expect(app.texts().join(' ')).toContain('未安装');

  await app.press('ssh-install-cargo');
  await app.press('ssh-deploy-daemon-btn');
  await app.waitUntil(() => app.texts().join(' ').includes('negikod 0.3.0'));
  expect(app.texts().join(' ')).toContain('运行中');
});

test('v0.3-C: Settings Channels (Telegram + Test Send), Voice (TTS Preview) & Composer Dictation + Reply Read-Aloud', async () => {
  await using app = await open('./tests/Scenario.tsx', {
    width: 1280,
    height: 960,
    platform: 'macos',
    host: { params: { localScenario: true } },
    storage: { 'negiko.locale': 'zh-CN' },
  });

  // 1. Settings -> External Channels: add Telegram channel & send inline test message
  await app.press('Settings');
  await app.press('Channels');
  await app.waitFor('settings-page-channels');
  await app.press('channel-add-btn');
  await app.press('channel-kind-telegram');
  await app.type('channel-name-input', 'Ops Telegram');
  await app.type('channel-allowed-senders-input', '@alice');
  await app.type('channel-default-chat-input', '-100999');
  await app.press('channel-save-btn');
  await app.waitUntil(() => app.texts().join(' ').includes('Ops Telegram'));

  await app.press('channel-test-send-btn');
  await app.waitFor('channel-test-result');
  expect(app.texts().join(' ')).toContain('Delivered test alert to channel');
  expect(app.texts().join(' ')).toContain('42ms');

  // 2. Settings -> Voice & Speech: check doctor status & preview TTS
  await app.press('Voice');
  await app.waitFor('settings-page-voice');
  await app.waitFor('voice-doctor-status');
  await app.press('voice-preview-tts-btn');
  await app.waitFor('voice-preview-result');
  expect(app.texts().join(' ')).toContain('820ms');

  // 3. Close Settings -> Composer voice dictation (🎙) -> Send -> Reply read-aloud (🔊)
  await app.press('Close');
  await app.waitFor('composer-voice-btn');
  await app.press('composer-voice-btn');
  await app.waitUntil(() =>
    (app.value('composer') ?? '').includes('Run all unit tests and summarize failures'),
  );
  await app.press('Send');
  await app.waitUntil(() => app.texts().join(' ').includes('Alpha saw 1 messages'));
  await app.waitFor('msg-tts-1');
  await app.press('msg-tts-1');
});

test('alpha.2 (a): Mode switcher ⌘⇧E round-trip shares exact PTY session_id, remembers AI page & shows agent.states badge', async () => {
  await using app = await open('./tests/Scenario.tsx', {
    width: 1220,
    height: 900,
    platform: 'macos',
    host: { params: { localScenario: true, withRunningAgent: true } },
    storage: { 'negiko.locale': 'en' },
  });

  // First launch defaults to AI Workbench (Bot), with running agent count badge from agent.states
  await app.waitFor('app-mode-switcher');
  await app.waitFor('app-mode-ai-badge');
  expect(app.texts()).toContain('1');

  // Switch to Studio and open a PTY session
  await app.press('Studio');
  await app.press('+ Terminal');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-submit');
  await app.waitFor('terminal-grid');

  const localStudio = JSON.parse(app.storage()['negiko.studio.local'] || '{"sessions":[]}');
  const sid: string = localStudio.sessions[0].id;
  expect(sid).toBeTruthy();
  expect(app.layout('tile-' + sid)).toBeTruthy();

  // Switch to Daily Terminal mode via ⌘⇧E -> exact same session_id is mounted & visible, no AI sidebar
  await app.keyboard.press('mod+shift+e');
  await app.waitFor('terminal-mode-view');
  await app.waitFor('terminal-mode-pane-' + sid);
  await app.waitFor('terminal-mode-tabs');
  expect(app.storage()['negiko.app.mode']).toBe('terminal');
  expect(app.layout('ssh-hosts-section')).toBeNull();

  // Running agent pill appears at titlebar right in terminal mode; clicking returns to AI Workbench -> Studio!
  await app.waitFor('terminal-running-agent-pill');
  expect(app.texts().join(' ')).toContain('Codex');
  await app.press('terminal-running-agent-pill');
  await app.waitFor('tile-' + sid);
  expect(app.storage()['negiko.app.mode']).toBe('ai');

  // Round-trip back via ⌘⇧E and verify Studio remembers Studio page (not reset to Bot)
  await app.keyboard.press('mod+shift+e');
  await app.waitFor('terminal-mode-pane-' + sid);
  await app.keyboard.press('mod+shift+e');
  await app.waitFor('tile-' + sid);
});

test('alpha.2 (b): Three-column launcher Cloud mkdir + Codex native_spawn, Local pin, SSH terminal, offline disabled & Esc/Enter', async () => {
  await using app = await open('./tests/Scenario.tsx', {
    width: 1240,
    height: 920,
    platform: 'macos',
    host: { params: { localScenario: true, withCloudServer: true, withOfflineNode: true } },
    storage: { 'negiko.locale': 'zh-CN' },
  });

  await app.waitFor('app-mode-switcher');
  await app.press('Studio');
  await app.waitFor('ssh-hosts-section');

  // 1. Open launcher via ⌘N -> verify Esc closes it
  await app.keyboard.press('mod+n');
  await app.waitFor('launch-columns-modal');
  await app.keyboard.press('escape');
  await app.waitUntil(() => !app.layout('launch-columns-modal'));

  // 2. Open launcher -> offline machine cannot be selected; Cloud -> create folder -> Codex Terminal Mode -> native_spawn
  await app.keyboard.press('mod+n');
  await app.waitFor('launch-columns-modal');
  await app.waitFor('launcher-machine-cloud-server');
  await app.waitFor('launcher-machine-offline-box');
  await app.waitFor('launcher-machine-ssh-gpu-box');
  await app.waitFor('launcher-machine-local');

  // Select Cloud first, then attempt clicking offline machine -> selection must remain on Cloud
  await app.press('launcher-machine-cloud-server');
  await app.waitFor('当前：/work');
  await app.press('launcher-machine-offline-box');
  expect(app.texts().join(' ')).toContain('Self-Hosted Cloud');

  // Create folder in Cloud
  await app.press('launcher-new-folder-btn');
  await app.type('launcher-new-folder-input', 'cloud-proj');
  await app.press('launcher-create-folder-confirm');
  await app.waitFor('当前：/work/cloud-proj');

  // Cloud tenants are sandboxed. Launch the native TUI only on a capable machine.
  await app.press('launcher-item-agent-codex');
  expect(app.layout('launcher-mode-native')).toBeNull();
  await app.press('launcher-machine-local');
  await app.waitFor('当前：/work');
  await app.waitFor('launcher-folder-projects');
  await app.press('launcher-folder-projects');
  await app.waitFor('当前：/work/projects');
  await app.press('launcher-item-agent-codex');
  await app.waitFor('launcher-mode-native');
  await app.keyboard.press('enter');
  await app.waitUntil(() => !app.layout('launch-columns-modal'));
  await app.waitFor('terminal-grid');

  // Verify native PTY pane opened with native_spawn snapshot
  await runCmd(app, 'terminal-transcript');
  await app.waitUntil(() => app.texts().join(' ').includes('native:codex:/work/projects'));
  await app.press('Close');
  expect(JSON.parse(app.storage()['negiko.studio.local']).sessions.length).toBe(1);

  // 3. The launcher remembers the local folder. Pin it without spawning again.
  await app.press('Pin workspace');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-machine-local');
  await app.waitFor('当前：/work/projects');
  await app.press('launcher-item-pin');
  await app.press('launcher-submit');
  await app.waitUntil(() => !app.layout('launch-columns-modal'));
  await app.waitFor('project-local-/work/projects');

  // 4. SSH host -> terminal
  await app.press('+ Terminal');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-machine-ssh-gpu-box');
  await app.waitFor('当前：/srv/train');
  await app.press('launcher-item-term');
  await app.press('launcher-submit');
  await app.waitUntil(() => !app.layout('launch-columns-modal'));
  await app.waitFor('terminal-grid');
});

test('alpha.2 (c): Settings Terminal page toggles shell_integration via settings.patch & honors startup mode', async () => {
  await using app = await open('./tests/Scenario.tsx', {
    width: 1180,
    height: 900,
    platform: 'macos',
    host: { params: { localScenario: true } },
    storage: { 'negiko.locale': 'zh-CN' },
  });

  // Open Settings -> Terminal page (right after General)
  await app.press('Settings');
  await app.waitFor('settings-sidebar');
  await app.press('Terminal');
  await app.waitFor('settings-page-terminal');
  await app.waitFor('terminal-switcher-shortcut-keycap');
  expect(app.texts()).toContain('⌘⇧E');

  // Toggle Shell Integration switch -> sends settings.patch { terminal: { shell_integration: false } }
  await app.press('terminal-shell-integration-switch');
  await app.waitUntil(() => {
    const raw = app.storage()['negiko.v7.settings'];
    return !!raw && JSON.parse(raw).terminal?.shell_integration === false;
  });

  // Close & reopen Settings -> settings.get from node confirms settings.patch persisted on node
  await app.press('Close');
  await app.press('Settings');
  await app.press('Terminal');
  await app.waitFor('settings-page-terminal');
  expect(JSON.parse(app.storage()['negiko.v7.settings']).terminal?.shell_integration).toBe(false);

  // Set Startup Mode to Daily Terminal
  await app.press('terminal-startup-terminal');
  await app.waitUntil(() => {
    const raw = app.storage()['negiko.terminal.prefs'];
    return !!raw && JSON.parse(raw).startupMode === 'terminal';
  });

  // Fresh launch honoring startupMode === 'terminal' opens directly in Daily Terminal mode
  const savedStorage = { ...app.storage() };
  await using relaunched = await open('./tests/Scenario.tsx', {
    width: 1180,
    height: 900,
    platform: 'macos',
    host: { params: { localScenario: true } },
    storage: savedStorage,
  });
  await relaunched.waitFor('terminal-mode-view');
  await relaunched.waitFor('terminal-mode-tabs');

  // Opening Settings from Daily Terminal works via gear button AND ⌘, even with terminal focused
  await relaunched.press('terminal-settings-btn');
  await relaunched.waitFor('settings-modal');
  await relaunched.waitFor('settings-page-terminal');
  await relaunched.press('Close');
  await relaunched.waitUntil(() => relaunched.layout('settings-modal') === null);

  await relaunched.press('terminal-new-tab-btn');
  await relaunched.waitFor('terminal-grid');
  await relaunched.press('terminal-grid');
  await relaunched.keyboard.press('mod+,');
  await relaunched.waitFor('settings-modal');
  await relaunched.waitFor('settings-page-terminal');
  await relaunched.press('Close');
});

test('alpha.2 (d): Command Blocks filters, Inline AI Ghost Paste (no newline), Mirror Blocks & Workspace Terminal Drawer', async () => {
  await using app = await open('./tests/Scenario.tsx', {
    width: 1240,
    height: 920,
    platform: 'macos',
    host: { params: { localScenario: true, withSampleBlocks: true } },
    storage: { 'negiko.locale': 'zh-CN' },
  });

  // 1. Studio PTY renders OSC 133 Command Blocks strip with source filters
  await app.press('Studio');
  await app.press('+ Terminal');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-submit');
  await app.waitFor('terminal-grid');
  await app.press('terminal-blocks-toggle');
  await app.waitFor('terminal-blocks-panel');
  await app.waitFor('cmd-block-0');
  await app.waitFor('cmd-block-1');

  // Filter: Me (shell) -> Agent -> All
  await app.press('block-filter-shell');
  await app.waitUntil(() => app.layout('cmd-block-1') === null);
  expect(app.layout('cmd-block-0')).toBeTruthy();

  await app.press('block-filter-agent');
  await app.waitUntil(() => app.layout('cmd-block-0') === null);
  expect(app.layout('cmd-block-1')).toBeTruthy();

  await app.press('block-filter-all');
  await app.waitFor('cmd-block-0');
  await app.waitFor('cmd-block-1');

  // 2. Ask AI on failing block -> queries pty.block_query -> Suggest next command -> Ghost bar -> Accept via pty.paste WITHOUT newline
  await app.press('block-ask-ai-0');
  await app.waitFor('terminal-inline-ai-popover');
  await app.waitUntil(() => app.texts().join('\n').includes('error[E0425]'));
  await app.press('inline-ai-next-cmd');
  await app.waitUntil(() => app.layout('terminal-inline-ai-popover') === null);
  await app.waitFor('terminal-ghost-bar');
  expect(app.texts().join(' ')).toContain('cargo test -- --nocapture');

  await app.press('terminal-accept-ghost');
  await app.waitUntil(() => app.layout('terminal-ghost-bar') === null);
  await runCmd(app, 'terminal-transcript');
  await app.waitUntil(() =>
    app.texts().join('\n').includes('[PASTED:"cargo test -- --nocapture"]'),
  );
  await app.press('关闭');

  // 3. ACP command tool produces a read-only mirror block citation -> clicking opens Workspace Terminal Drawer
  await app.press('+ ACP Agent');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-item-agent-codex');
  await app.waitFor('launcher-mode-structured');
  await app.press('launcher-mode-structured');
  await app.press('launcher-submit');
  await app.waitFor('acp-input');
  await app.type('acp-input', 'tool-trace-demo');
  await app.press('Prompt');
  await app.waitFor('chat-jump-block-btn');

  await app.press('chat-jump-block-btn');
  await app.waitFor('workspace-terminal-drawer');
  await app.waitUntil(() => app.texts().join(' ').includes('只读镜像'));
  expect(app.texts().join(' ')).toContain('cargo test --workspace');

  await app.press('close-terminal-drawer');
  await app.waitUntil(() => app.layout('workspace-terminal-drawer') === null);
});

test('alpha.2 (e): Quake Terminal (⌥Space) shares live PTY & Native-PTY Agent Approvals', async () => {
  await using app = await open('./tests/Scenario.tsx', {
    width: 1240,
    height: 920,
    platform: 'macos',
    host: { params: { localScenario: true, withWaitingNativeAgent: true } },
    storage: { 'negiko.locale': 'zh-CN' },
  });

  // 1. Studio sidebar shows Native-PTY waiting_approval badge & inline Allow/Deny controls
  await app.press('Studio');
  await app.waitFor('native-agent-row-' + waitingNativeId);
  await app.waitFor('native-agent-allow-' + waitingNativeId);
  expect(app.texts().join(' ')).toContain('等待审批');

  // Clicking Allow sends agent.native_decide -> transitions waiting_approval -> working -> idle
  await app.press('native-agent-allow-' + waitingNativeId);
  await app.waitUntil(() => app.layout('native-agent-allow-' + waitingNativeId) === null);
  await app.waitUntil(() => app.texts().join(' ').includes('空闲'));

  // 2. Open a PTY session in Studio, then summon Quake Terminal via ⌥Space -> shares exact session_id
  await app.press('+ Terminal');
  await app.waitFor('launch-columns-modal');
  await app.press('launcher-submit');
  await app.waitFor('terminal-grid');

  const localStudio = JSON.parse(app.storage()['negiko.studio.local'] || '{"sessions":[]}');
  const sid: string = localStudio.sessions[0].id;
  expect(sid).toBeTruthy();

  await app.keyboard.press('alt+space');
  await app.waitFor('quake-terminal-surface');
  await app.waitFor('quake-active-pane-' + sid);
  expect(app.layout('quake-quick-ask-btn')).toBeNull();

  // Close Quake dropdown -> underlying Studio PTY pane stays alive
  await app.press('quake-close-btn');
  await app.waitUntil(() => app.layout('quake-terminal-surface') === null);
  expect(app.layout('tile-' + sid)).toBeTruthy();
});

test('terminal mode standalone PTYs stay isolated from Studio and auto-restore across restart', async () => {
  let savedStorage: Record<string, string>;
  {
    await using app = await open('./tests/Scenario.tsx', {
      width: 1240,
      height: 920,
      platform: 'macos',
      host: { params: { localScenario: true } },
      storage: { 'negiko.locale': 'zh-CN' },
    });

    // 1. Switch to Daily Terminal mode and create a new standalone terminal tab
    await app.keyboard.press('mod+shift+e');
    await app.waitFor('terminal-mode-view');
    await app.waitFor('terminal-mode-empty');
    await app.press('terminal-new-tab-btn');
    await app.waitFor('terminal-grid');

    // Verify Daily Terminal persisted its standalone tab while Studio storage stays clean
    await app.waitUntil(() => {
      const raw = app.storage()['negiko.terminal.tabs.local'];
      return !!raw && JSON.parse(raw).tabs?.length === 1;
    });
    const studioLocal = JSON.parse(app.storage()['negiko.studio.local'] || '{"sessions":[]}');
    expect(studioLocal.sessions).toEqual([]);

    // Switch back to AI Workbench -> Studio: neither sidebar nor canvas has the standalone terminal
    await app.keyboard.press('mod+shift+e');
    await app.press('Studio');
    await app.waitFor('ssh-hosts-section');
    expect(app.layout('studio-tab-bar')).toBeNull();
    expect(app.layout('terminal-grid')).toBeNull();

    savedStorage = { ...app.storage() };
  }

  // 2. Simulate full app restart (fresh backend node with zero live PTYs)
  await using relaunched = await open('./tests/Scenario.tsx', {
    width: 1240,
    height: 920,
    platform: 'macos',
    host: { params: { localScenario: true } },
    storage: savedStorage,
  });

  // Studio still has zero phantom history terminals
  await relaunched.press('Studio');
  await relaunched.waitFor('ssh-hosts-section');
  expect(relaunched.layout('studio-tab-bar')).toBeNull();
  const studioAfterRestart = JSON.parse(
    relaunched.storage()['negiko.studio.local'] || '{"sessions":[]}',
  );
  expect(studioAfterRestart.sessions).toEqual([]);

  // Switching to Daily Terminal shows the auto-respawned live terminal tab & grid
  await relaunched.keyboard.press('mod+shift+e');
  await relaunched.waitFor('terminal-mode-view');
  await relaunched.waitFor('terminal-grid');
  expect(relaunched.layout('terminal-mode-empty')).toBeNull();
});

test('Orca unified dual-zone sidebar shows Bots + Projects in vertical ResizablePanelGroup, expands Bot topics & drives multi-source Quota Popover', async () => {
  await using app = await open('./tests/Scenario.tsx', {
    width: 1260,
    height: 920,
    platform: 'macos',
    host: { params: { localScenario: true } },
    storage: { 'negiko.locale': 'zh-CN' },
  });

  // 1. Unified 3-zone sidebar shows Bots, Projects, and SSH inside vertical ResizablePanelGroup
  await app.waitFor('在线');
  await app.waitFor('unified-orca-sidebar');
  await app.waitFor('orca-zones-split');
  await app.waitFor('orca-bots-zone');
  await app.waitFor('orca-projects-zone');
  await app.waitFor('orca-ssh-zone');
  await app.waitFor('orca-zones-resize-handle');
  await app.waitFor('orca-zones-resize-handle-1');
  await app.waitFor('ssh-hosts-section');
  await app.waitFor('sidebar-ai-quota-card');

  // Collapse & expand SSH zone cleanly into/from the 28px bottom strip
  await app.press('ssh-hosts-collapse-toggle');
  await app.waitFor('orca-ssh-collapsed-bar');
  expect(app.layout('orca-ssh-zone')).toBeNull();
  await app.waitFor('ssh-hosts-section');
  await app.press('ssh-hosts-collapse-toggle');
  await app.waitFor('orca-ssh-zone');
  expect(app.layout('orca-ssh-collapsed-bar')).toBeNull();

  // Compact footer pill shows probed Codex 7d remaining percentage (47%)
  await app.waitUntil(() => app.texts().includes('47%'));

  // 2. Expand Bot sub-topics (Orca Home Chat row) & create a second topic directly from sidebar
  await app.press('展开话题');
  await app.waitFor('主对话');
  await app.waitFor('新建话题');
  await app.press('新建话题');
  await app.waitUntil(() => app.texts().filter((x) => x === '新话题').length >= 2);

  // 3. Click compact footer quota pill -> opens multi-source "剩余额度" Popover with Codex windows + CPU row
  await app.press('sidebar-ai-quota-card');
  await app.waitFor('sidebar-quota-popover');
  expect(app.texts()).toContain('剩余额度');
  expect(app.texts()).toContain('Codex');
  expect(app.texts()).toContain('prolite');
  expect(app.texts()).toContain('5 小时');
  expect(app.texts()).toContain('7 天');
  expect(app.texts()).toContain('71%');
  expect(app.texts()).toContain('47%');
  await app.waitFor('sidebar-quota-cpu-row');
  await app.waitUntil(() => {
    const t = app.texts().join(' ');
    return t.includes('本机状态') && t.includes('CPU') && !t.includes('--%');
  });

  // Pin switches footer pill metric between Local Budget (100%) and Codex (47%)
  await app.press('quota-pin-local_budget');
  await app.waitUntil(() => app.texts().includes('100%'));
  await app.press('id:quota-pin-cli:codex');
  await app.waitUntil(() => app.texts().includes('47%'));

  // Toggle hide footer percentage (icon-only mode) and restore
  await app.press('sidebar-quota-toggle-pct');
  await app.waitUntil(() => app.layout('sidebar-ai-quota-metric') === null);
  await app.press('sidebar-quota-toggle-pct');
  await app.waitFor('sidebar-ai-quota-metric');

  // 4. Open dedicated AI Quota page from popover gear -> add custom branded group, edit label & sync live
  await app.press('sidebar-quota-open-settings');
  await app.waitFor('settings-modal');
  await app.waitFor('settings-ai-quota-section');
  await app.waitFor('quota-settings-pill-preview');
  expect(app.texts()).toContain('AI 额度');

  // General page stays clean (AI Quota no longer embedded inside General)
  await app.press('General');
  await app.waitFor('settings-page-general');
  expect(app.layout('settings-ai-quota-section')).toBeNull();

  // Navigate back to standalone AI Quota page in sidebar -> add custom Antigravity group with vector brand icon
  await app.press('AI Quota');
  await app.waitFor('settings-ai-quota-section');
  await app.type('quota-custom-name', 'Antigravity');
  await app.press('quota-icon-antigravity');
  await app.clear('quota-custom-pct');
  await app.type('quota-custom-pct', '88');
  await app.press('quota-add-group-btn');
  await app.waitUntil(() => app.texts().join(' ').includes('Antigravity'));

  await app.type('quota-label-input', '团队预算');
  await app.press('quota-save-btn');
  await app.waitUntil(() => {
    const raw = app.storage()['negiko.ai.quota.prefs'];
    return !!raw && JSON.parse(raw).label === '团队预算';
  });
  await app.press('Close');
  await app.waitUntil(() => app.layout('settings-modal') === null);
  await app.press('sidebar-ai-quota-card');
  await app.waitFor('sidebar-quota-popover');
  expect(app.texts().join(' ')).toContain('团队预算');
  expect(app.texts().join(' ')).toContain('Antigravity');
  expect(app.texts()).toContain('88%');

  // Toggle footer quota pill off -> disappears immediately
  await app.press('sidebar-quota-open-settings');
  await app.waitFor('settings-ai-quota-section');
  await app.press('quota-enabled-switch-switch');
  await app.press('Close');
  await app.waitUntil(() => app.layout('sidebar-ai-quota-card') === null);
});

test('Milestone 2: Unified Providers (3 groups + Codex CLI multi-account switch) & Skills & MCP large cards', async () => {
  await using app = await open('./tests/Scenario.tsx', {
    width: 1280,
    height: 960,
    platform: 'macos',
    host: { params: { localScenario: true } },
    storage: { 'negiko.locale': 'zh-CN' },
  });

  await app.waitFor('在线');
  await app.press('Settings');
  await app.waitFor('settings-modal');
  await app.press('Providers');
  await app.waitFor('providers-master-detail');

  // 1. Verify 3-group left rail: Enabled, On This Computer CLIs, Full built-in Providers directory
  const providerTexts = app.texts();
  expect(providerTexts).toContain('已启用');
  expect(providerTexts).toContain('这台电脑上');
  expect(providerTexts).toContain('提供商');
  await app.waitFor('providers-card-local-p');
  await app.waitFor('nodes-cli-card-cli-codex');
  await app.waitFor('nodes-cli-card-cli-claude');
  await app.waitFor('preset-openai');
  await app.waitFor('preset-aihubmix');
  await app.waitFor('preset-moonshot');
  await app.waitFor('preset-kimi-coding');

  // 2. Select Codex CLI -> manage & switch multi-account slots
  await app.press('nodes-cli-card-cli-codex');
  await app.waitFor('cli-accounts-manager');
  await app.waitFor('cli-account-active-default');

  // Snapshot current login into isolated slot
  await app.press('cli-account-snapshot-btn');
  await app.waitFor('cli-account-card-slot-1');

  // Create a second named account slot & 1-click switch to it
  await app.press('cli-account-add-btn');
  await app.waitFor('cli-account-label-input');
  await app.type('cli-account-label-input', 'Work Codex');
  await app.press('cli-account-save-confirm');
  await app.waitFor('cli-account-card-slot-2');
  await app.press('cli-account-activate-slot-2');
  await app.waitFor('cli-account-active-slot-2');
  expect(app.texts().join(' ')).toContain('Work Codex');

  // 3. Dedicated Skills & MCP large-card page
  await app.press('Skills & MCP');
  await app.waitFor('settings-page-skills');
  await app.waitFor('id:skill-card-personal:rust-review');

  // Toggle Skill switch & expand inline SKILL.md drawer
  await app.press('id:skill-toggle-personal:rust-review');
  await app.waitUntil(() => app.accessibility('id:skill-toggle-personal:rust-review')?.checked === 'false');
  await app.press('id:skill-toggle-personal:rust-review');
  await app.waitUntil(() => app.accessibility('id:skill-toggle-personal:rust-review')?.checked === 'true');
  await app.press('id:skill-expand-personal:rust-review');
  await app.waitFor('id:skill-detail-personal:rust-review');
  expect(app.texts().join(' ')).toContain('Check unwrap()');

  // Switch to MCP Servers large cards -> 1-click enable Context7 -> toggle switch -> expand & probe tools
  await app.press('skills-tab-mcp');
  await app.waitFor('curated-mcp-section');
  await app.waitFor('mcp-preset-enable-context7');
  await app.press('mcp-preset-enable-context7');
  await app.waitFor('mcp-card-context7');
  await app.press('mcp-toggle-context7');
  await app.waitUntil(() => app.accessibility('mcp-toggle-context7')?.checked === 'false');
  await app.press('mcp-toggle-context7');
  await app.waitUntil(() => app.accessibility('mcp-toggle-context7')?.checked === 'true');
  await app.press('mcp-expand-context7');
  await app.waitFor('mcp-detail-context7');
  await app.press('ProbeMcpServer');
  await app.waitFor('• ping: Ping MCP probe');
});

test('Milestone A: MillerColumnExplorer cascades subfolders, previews files & creates folders inline', async () => {
  await using app = await open('./tests/Scenario.tsx', {
    width: 1280,
    height: 920,
    platform: 'macos',
    host: { params: { localScenario: true } },
    storage: { 'negiko.locale': 'zh-CN' },
  });

  await app.waitFor('在线');
  await app.press('+ New Bot');
  await app.waitFor('Auto-create dedicated folder');
  // Switch off auto-folder to open the Miller Column workspace explorer
  await app.press('Auto-create dedicated folder');
  await app.waitFor('miller-explorer');
  await app.waitFor('miller-col-locations');
  await app.waitFor('miller-col-0');

  // Column 0 (/work) shows both subfolder `projects` and read-only file preview `lib.rs`
  await app.waitFor('miller-dir-0-projects');
  await app.waitFor('miller-file-0-lib.rs');

  // Clicking `projects` cascades Column 1 showing `app-a`
  await app.press('miller-dir-0-projects');
  await app.waitFor('miller-col-1');
  await app.waitFor('miller-dir-1-app-a');

  // Clicking `app-a` updates selected path and cascades Column 2
  await app.press('miller-dir-1-app-a');
  await app.waitFor('miller-col-2');
  expect(app.texts().join(' ')).toContain('/work/projects/app-a');

  // Create a new subfolder inline inside the rightmost Miller column
  await app.press('miller-new-folder-btn');
  await app.waitFor('miller-new-folder-input');
  await app.type('miller-new-folder-input', 'notes-sub');
  await app.press('Create subfolder');
  await app.waitUntil(() => app.texts().join(' ').includes('/work/projects/app-a/notes-sub'));
});

test('Milestone A: Muse companion renders backdrop hero & starters, edits SOUL/USER/Memory & auto-recalls FTS5 memory', async () => {
  await using app = await open('./tests/Scenario.tsx', {
    width: 1280,
    height: 920,
    platform: 'macos',
    host: { params: { localScenario: true } },
    storage: { 'negiko.locale': 'zh-CN' },
  });

  await app.waitFor('在线');
  await app.press('+ New Bot');
  await app.waitFor('expert-tpl-muse');
  await app.press('expert-tpl-muse');
  await app.press('Auto-create dedicated folder');
  await app.waitFor('bot-workspace');
  await app.clear('bot-workspace');
  await app.type('bot-workspace', '/work/muse');
  await app.press('Create Bot');

  // Zero-state Hero renders ambient backdrop, tagline, soul status pill & starter cards
  await app.waitFor('bot-zero-hero');
  await app.waitFor('bot-backdrop-glow');
  await app.waitFor('bot-hero-tagline');
  await app.waitFor('bot-hero-greeting');
  await app.waitFor('bot-starter-0');

  // Open Soul & Memory Drawer via top bar button -> edit & save SOUL.md and USER.md
  await app.press('toggle-bot-soul-btn');
  await app.waitFor('bot-soul-memory-drawer');
  await app.waitFor('soul-file-editor');
  await app.clear('soul-file-editor');
  await app.type('soul-file-editor', '# SOUL\nCUSTOM_MUSE_SOUL');
  await app.press('soul-file-save-btn');
  await app.waitFor('已保存 SOUL.md');

  await app.press('soul-tab-user');
  await app.waitFor('soul-file-editor');
  await app.clear('soul-file-editor');
  await app.type('soul-file-editor', '# USER\nUSER_LIKES_RUST');
  await app.press('soul-file-save-btn');
  await app.waitFor('已保存 USER.md');

  // Add a dynamic FTS5 long-term memory inside the drawer
  await app.press('soul-tab-dynamic');
  await app.waitFor('soul-memory-add-input');
  await app.type('soul-memory-add-input', 'Owner prefers a calm weekly sprint cadence');
  await app.press('soul-memory-add-btn');
  await app.waitFor('Owner prefers a calm weekly sprint cadence');

  // Close drawer and click the first starter prompt card -> verify SOUL + USER + recalled memory injected!
  await app.press('soul-drawer-close');
  await app.press('bot-starter-0');
  await app.waitFor('Muse verified: soul=ok user=ok mem=ok proto=ok');
  await app.waitFor('msg-memory-pill');
});

test('Swarm hardening: union-merge sync preserves divergent Mac & Web messages and mobile chat opens Soul & Memory sheet', async () => {
  const { mergeBotRecords, newBot } = await import('./src/resident');
  const base = { ...newBot('Muse', 'local'), id: 'b-merge', workspace_dir: '/work/muse' };
  const localRec = {
    ...base,
    updated: 200,
    topics: [
      {
        id: 't1',
        title: 'Main',
        updated: 200,
        history: {
          id: 't1',
          title: 'Main',
          messages: [
            { id: 'm1', role: 'user' as const, created_at_ms: 100, blocks: [{ type: 'text' as const, text: 'from mac 1' }], model_tag: null },
            { id: 'm2', role: 'user' as const, created_at_ms: 200, blocks: [{ type: 'text' as const, text: 'from mac 2' }], model_tag: null },
          ],
        },
      },
      {
        id: 't-mac',
        title: 'Mac Only',
        updated: 150,
        history: { id: 't-mac', title: 'Mac Only', messages: [{ id: 'm-mac', role: 'user' as const, created_at_ms: 150, blocks: [{ type: 'text' as const, text: 'mac topic' }], model_tag: null }] },
      },
    ],
    active_topic_id: 't1',
  };
  const remoteRec = {
    ...base,
    node_id: 'node_old_dead',
    tagline: 'Updated on Web',
    updated: 300,
    topics: [
      {
        id: 't1',
        title: 'Main',
        updated: 300,
        history: {
          id: 't1',
          title: 'Main',
          messages: [
            { id: 'm1', role: 'user' as const, created_at_ms: 100, blocks: [{ type: 'text' as const, text: 'from mac 1' }], model_tag: null },
            { id: 'm3', role: 'user' as const, created_at_ms: 300, blocks: [{ type: 'text' as const, text: 'from web 3' }], model_tag: null },
          ],
        },
      },
      {
        id: 't-web',
        title: 'Web Only',
        updated: 250,
        history: { id: 't-web', title: 'Web Only', messages: [{ id: 'm-web', role: 'user' as const, created_at_ms: 250, blocks: [{ type: 'text' as const, text: 'web topic' }], model_tag: null }] },
      },
    ],
    active_topic_id: 't1',
  };

  const res = mergeBotRecords(localRec, remoteRec);
  expect(res.localChanged).toBe(true);
  expect(res.needsUpload).toBe(true);
  // Preserves local node_id instead of overwriting with stale remote node_id
  expect(res.merged.node_id).toBe('local');
  expect(res.merged.tagline).toBe('Updated on Web');
  // All 3 topics preserved as union
  expect(res.merged.topics?.map((tp) => tp.id).sort()).toEqual(['t-mac', 't-web', 't1']);
  // Divergent messages m1, m2, m3 all preserved in chronological order
  const t1 = res.merged.topics?.find((tp) => tp.id === 't1');
  expect(t1?.history?.messages.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);

  // Verify mobile Bot chat header exposes Soul & Memory button opening the drawer sheet
  await using app = await open('./tests/Scenario.tsx', {
    width: 390,
    height: 844,
    platform: 'ios',
    host: { params: { localScenario: true } },
    storage: { 'negiko.locale': 'zh-CN' },
  });
  await app.waitFor('mobile-shell');
  await app.press('mobile-tab-bots');
  await app.waitFor('mobile-page-bots');
  await app.press('Negiko');
  await app.waitFor('mobile-bot-chat');
  await app.waitFor('mobile-chat-soul-btn');
  await app.press('mobile-chat-soul-btn');
  await app.waitFor('mobile-soul-sheet');
  await app.waitFor('bot-soul-memory-drawer');
  await app.waitFor('soul-tab-soul');
});
