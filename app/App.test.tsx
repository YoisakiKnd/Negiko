import { expect, open, test, type StubRequest } from 'nsh/test';
import type { Provider } from './src/types';

const base = 'http://127.0.0.1:8787/api/v1/';
const user = { id: 'u', username: 'operator', role: 'admin', daily_token_quota: null };
async function signedIn(
  platform: 'macos' | 'ios' = 'ios',
  storage: Record<string, string> = {},
  width = 1120,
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
      models: [{ id: 'Beta' }],
    },
  ];
  const app = await open('./tests/Scenario.tsx', {
    width,
    height: 1000,
    platform,
    storage,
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
    },
  });
  await app.press('Settings');
  await app.type('username', 'operator');
  await app.type('password', 'secret');
  await app.press('Sign in');
  await app.waitFor('operator · admin');
  expect(app.storage()['negiko.session']).toBe('session');
  return app;
}

// Open the actual entry beside nsh.json, not the fixture entry. The host
// supplies only profile isolation; no native modules or sockets are replaced.
test('Production App mounts, connects the embedded Node and runs a local PTY', async () => {
  const app = await open('./App.tsx', {
    network: 'live',
    host: { params: { temporaryNode: true } },
    width: 1120,
    height: 900,
  });
  await app.waitFor('Online');
  await app.press('Settings');
  await app.press('Nodes');
  await app.waitFor('Allow workspace');
  await app.press('Close');
  await app.press('Studio');
  await app.press('+ Terminal');
  const windows = process.platform === 'windows';
  await app.type('shell', windows ? 'cmd.exe' : '/bin/sh');
  await app.press('Open terminal');
  await app.waitFor('terminal-grid');
  // The literal marker is absent from the command echoed by the PTY.
  await app.paste('terminal-input', {
    text: windows
      ? 'set NEGIKO_RESULT=42\recho NEGIKO_PTY_%NEGIKO_RESULT%\r'
      : "printf 'NEGIKO_PTY_%s\\n' 42\r",
  });
  await app.press('Transcript');
  await app.waitUntil(() => app.texts().join('\n').includes('NEGIKO_PTY_42'));
  await app.press('Close');
  await app.press('Close PTY');
  await app.waitFor('Remove');
  expect(app.texts().join(' ')).not.toContain('ERR_ACCESS_DENIED');
});

test('Bot landing and Studio navigation', async () => {
  const app = await open('./tests/Scenario.tsx', { width: 1100, height: 820 });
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
  expect(app.texts()).toContain('codex · Build Mac');
  await app.waitFor('Allow once');
  expect(app.texts()).toContain('Quick approve');
  await app.waitFor('workspace-diff');
  expect(app.layout('workspace-diff')!.height > 50).toBe(true);
  expect(app.texts()).toContain('before');
  expect(app.texts()).toContain('after');
  expect(app.texts()).toContain('lib.rs:8');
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
  await app.press('Admin');
  await app.press('operator');
  await app.type('quota', '120');
  await app.press('Save quota');
  await app.waitFor('120');
  await app.press('Nodes');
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
  await app.press('Open terminal');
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
        { type: 'move', position: { x: 65, y: 8 } },
        { type: 'up' },
      ],
    },
  ]);
  await app.press('Copy selection');
  expect(app.clipboard()).toBe('Hello世界');
  await app.type('terminal-input', '你好');
  await app.keyboard.press('ctrl+c');
  await app.press('Transcript');
  expect(app.texts().join(' ')).toContain('Hello世界 output 你好SIGINT');
  await app.press('Close');
  await app.press('Close PTY');
  await app.waitFor('Exit 0');
});

test('Focused workspace Git, editor, files and recipe', async () => {
  const app = await terminal();
  await app.press('git-status');
  await app.waitFor('/work2');
  expect(app.texts().join(' ')).toContain('main · 1 changed');
  await app.press('git-status');
  await app.press('Files');
  await app.press('lib.rs');
  await app.waitFor('fn main() {}');
  await app.press('Close');
  await app.press('VS Code');
  await app.press('Transcript');
  expect(app.texts().join(' ')).toContain('opened vscode');
  await app.press('Close');
  await app.press('Run lint');
  await app.waitFor('Exit 0 · Checked lint');
});

test('Private Hub session restore validates the token, logout and 401 forget it', async () => {
  const origin = 'http://192.168.1.20:8787',
    prefix = origin + '/api/v1/';
  const storage = { 'negiko.hub': origin, 'negiko.session': 'session' };
  const app = await open('./tests/Scenario.tsx', {
    storage,
    width: 1100,
    height: 820,
    network: {
      [prefix + 'auth/me']: { body: user },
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
test('Public cleartext Hub is rejected before login', async () => {
  const app = await open('./tests/Scenario.tsx', { width: 1100, height: 820 });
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
  await app.press('Split');
  await app.press('Run watch');
  await app.waitFor('watch · Build Mac');
  await app.press('Grid');
  await app.press('+ Terminal');
  await app.press('Open terminal');
  await app.press('+ ACP Agent');
  await app.press('codex');
  await app.press('Start agent');
  await app.type('acp-input', 'Add tests');
  await app.press('Prompt');
  await app.waitFor('Quick approve');
  const texts = app.texts();
  expect(texts.filter((t) => t === 'Close PTY').length).toBe(3);
  expect(texts.indexOf('Quick approve') < texts.indexOf('Running')).toBe(true);
  await app.press('Quick approve');
  await app.waitFor('Changes applied');
  await app.press('Single');
  expect(app.texts().includes('Close PTY')).toBe(false);
  await app.press('Grid');
  expect(app.texts().filter((t) => t === 'Close PTY').length).toBe(3);
});

test('Production App seeds a sandboxed Bot and switches Obsidian, Light and System', async () => {
  const app = await open('./App.tsx', {
    width: 1120,
    height: 900,
    network: 'live',
    host: { params: { temporaryNode: true } },
  });
  await app.waitFor('Online');
  await app.waitFor('composer');
  const data = JSON.parse(app.storage()['negiko.local.bots']);
  expect(data[0].name).toBe('Negiko');
  expect(data[0].workspace_dir).toContain('workspaces');
  expect(app.viewStyle('app-shell')!.backgroundColor).toBe('#11151cff');
  await app.press('Settings');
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
  await app.waitFor('EDIT PROVIDER');
  await app.press('Test & Fetch Models');
  await app.waitFor('model-Delta');
  await app.press('model-Delta');
  await app.press('Save provider');
  await app.waitUntil(() => app.requests().some((r) => r.method === 'PUT'));
  const req = app.requests().find((r) => r.method === 'PUT')!;
  expect(JSON.parse(req.body!)).toMatchObject({
    provider_id: 'byok',
    api_key: null,
    models: [{ id: 'Beta' }, { id: 'Delta' }],
  });
  await app.press('CLI & Recipes');
  await app.waitFor('config-id');
  for (const [kind, id] of [
    ['agent', 'custom'],
    ['recipe', 'lint'],
  ]) {
    if (kind === 'recipe') await app.press('Recipes');
    await app.type('config-id', id);
    await app.type('config-label', 'Initial');
    await app.type('config-command', 'program');
    await app.type('config-args', '["--test"]');
    if (kind === 'agent') await app.type('config-env', '{"A":"B"}');
    else await app.press('Run in PTY');
    await app.press('Save ' + kind);
    await app.waitFor('Edit ' + id);
    await app.press('Edit ' + id);
    await app.clear('config-label');
    await app.type('config-label', 'Updated');
    await app.press('Save ' + kind);
    await app.waitFor('Updated · ' + id);
    await app.press('Remove ' + id);
    await app.waitUntil(() => !app.texts().includes('Updated · ' + id));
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
  await app.waitFor('工作区');
  await app.waitFor('全部');
  await app.waitFor('Tab 1');
  await app.press('Pin workspace');
  await app.press('Browse subfolders');
  await app.press('projects');
  await app.press('app-a');
  await app.waitFor('Selected: /work/projects/app-a');
  await app.press('..');
  await app.waitFor('Selected: /work/projects');
  await app.press('app-a');
  await app.waitFor('Selected: /work/projects/app-a');
  await app.press('Pin project');
  await app.waitUntil(() => historyOf(app).pins[0]?.path === '/work/projects/app-a');
  expect(app.texts()).not.toContain('Tab 1');
  await app.press('+ Terminal');
  await app.waitFor('Selected: /work/projects/app-a');
  await app.press('Browse subfolders');
  await app.type('folder-name', 'child');
  await app.press('Create subfolder');
  await app.waitFor('Selected: /work/projects/app-a/child');
  await app.press('Open terminal');
  await app.waitFor('Tab 2');
  expect(historyOf(app).sessions.some((s) => s.cwd === '/work/projects/app-a/child')).toBe(true);
  await app.press('全部');
  await app.waitFor('Tab 1');
  await app.press('project-n1-/work/projects/app-a');
  expect(app.texts()).not.toContain('Tab 1');
  expect(app.texts()).toContain('Tab 2');
  await app.press('+ ACP Agent');
  await app.waitFor('Selected: /work/projects/app-a');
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
  const shown = app.texts();
  for (const title of ['今天', '昨天', '过去 7 天', '更早']) expect(shown).toContain(title);
  expect(shown).not.toContain('Other user');
  expect(shown).not.toContain('进行中');
  expect(shown).not.toContain('project-8');
  await app.press('+2 ▾');
  await app.waitFor('project-8');
  await app.press('收起 ▴');
  await app.press('Old tab 1');
  await app.waitFor('History');
  expect(app.texts()).not.toContain('Transcript');
  await app.press('Reopen');
  await app.waitFor('terminal-grid');
  await app.waitFor('进行中');
  expect(app.texts().indexOf('进行中') < app.texts().indexOf('今天')).toBe(true);
  await app.press('Close PTY');
  await app.waitFor('Exit 0');
  await app.press('Remove');
  await app.waitUntil(() => historyOf(app).sessions.length === 4);
});
test('Studio v2 parent, child and recipe PTY survive layout changes and collapse on completion', async () => {
  const app = await terminal();
  await app.waitFor('进行中');
  const root = historyOf(app).sessions[0];
  await app.press('+ Sub-session');
  await app.waitFor('Selected: /work');
  await app.press('Open terminal');
  await app.waitFor('Tab 2');
  await app.waitUntil(() =>
    historyOf(app).sessions.some((x) => x.title === 'Tab 2' && x.parentId === root.id),
  );
  await app.press('Close PTY');
  await app.waitFor('▸ 1 个已完成');
  expect(app.texts()).not.toContain('Tab 2');
  await app.press('▸ 1 个已完成');
  await app.waitFor('Tab 2');
  await app.press('▾ 1 个已完成');
  await app.press('session-' + root.id);
  await app.press('Run watch');
  await app.waitFor('watch · Build Mac');
  await app.waitUntil(() =>
    historyOf(app).sessions.some((x) => x.recipeId === 'watch' && x.parentId === root.id),
  );
  await app.press('session-' + root.id);
  await app.press('Close PTY');
  await app.waitFor('Exit 0');
  expect(app.texts()).toContain('进行中');
  await app.press('watch');
  await app.press('Close PTY');
  await app.waitFor('▸ 2 个已完成');
  await app.waitFor('今天');
  expect(app.texts()).not.toContain('进行中');
});

test('Studio v2 ACP sends image, text file and searchable workspace mention, reviews diff and closes', async () => {
  const app = await signedIn('macos');
  await app.press('Close');
  await app.press('Studio');
  await app.press('+ ACP Agent');
  await app.press('codex');
  await app.press('Start agent');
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
  await app.press('lib.rs');
  await app.waitFor('@lib.rs');
  await app.type('acp-input', 'Rich review');
  await app.press('Prompt');
  await app.waitFor('Verified attachment blocks');
  await app.waitFor('workspace-diff');
  await app.waitFor('Quick approve');
  await app.press('IDE: VS Code');
  await app.press('lib.rs:8');
  await app.press('Quick approve');
  await app.waitUntil(() => app.texts().join(' ').includes('Changes applied'));
  await app.press('Close ACP');
  await app.waitFor('ACP closed');
  expect(app.storage()[studioKey]).not.toContain('local context');
  await app.press('Remove');
  await app.waitUntil(() => historyOf(app).sessions.length === 0);
  expect(app.texts()).toContain('Open a workspace');
});
test('Studio v2 terminal wheel, live tail, page shortcuts, zoom resize, Clear and Tab', async () => {
  const app = await terminal('macos');
  const size = () => app.texts().find((t) => t.includes(' × '))!;
  await app.paste('terminal-input', {
    text:
      '\x1b]0;Build monitor\x07' + Array.from({ length: 140 }, (_, i) => 'Line ' + i + '\r\n').join(''),
  });
  await app.waitFor('Build monitor');
  await app.wheel('terminal-grid', { y: -180 });
  await app.waitFor('↓ Live (10 lines)');
  await app.press('terminal-live');
  expect(app.texts().join(' ')).not.toContain('↓ Live');
  await app.press('terminal-grid');
  await app.keyboard.press('shift+pageup');
  await app.waitFor('terminal-live');
  await app.keyboard.press('shift+pagedown');
  await app.waitUntil(() => !app.texts().join(' ').includes('↓ Live'));
  const before = size();
  await app.keyboard.press('mod+=');
  await app.waitFor('110%');
  await app.keyboard.press('mod+0');
  await app.waitFor('100%');
  await app.press('A+');
  await app.waitFor('110%');
  expect(parseInt(size()) < parseInt(before)).toBe(true);
  await app.paste('terminal-input', { text: ':size' });
  await app.press('Transcript');
  expect(app.texts().join(' ')).toContain('resized ' + size().split(' Build')[0]);
  await app.press('Close');
  await app.press('A-');
  await app.waitFor('100%');
  expect(size()).toBe(before);
  await app.press('A-');
  await app.waitFor('90%');
  await app.press('90%');
  await app.waitFor('100%');
  await app.press('Transcript');
  expect(app.texts().join(' ')).toContain('Line 139');
  await app.press('Close');
  await app.press('Clear');
  await app.wheel('terminal-grid', { y: -200 });
  expect(app.texts().join(' ')).not.toContain('↓ Live');
  await app.press('Transcript');
  expect(app.texts().join(' ')).not.toContain('Line 139');
  await app.press('Close');
  await app.press('+ Tab');
  await app.waitFor('Tab 2');
  expect(historyOf(app).sessions.length).toBe(2);
});
test('Production first-run API Bot saves its identity before any provider exists', async () => {
  const app = await open('./App.tsx', {
    width: 1100,
    height: 900,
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
  await app.press('Pin project');
  await app.waitFor('Sessions');
  await app.press('Sessions');
  await app.press('Unpin workspace');
  await app.waitUntil(() => historyOf(app).pins.length === 0);
  await app.press('+ Terminal');
  await app.press('Open terminal');
  await app.waitFor('terminal-grid');
  const height = app.layout('terminal-grid')!.height;
  await app.press('Toggle dock');
  expect(app.layout('terminal-grid')!.height > height).toBe(true);
  await app.press('Rename session');
  await app.clear('session-name');
  await app.type('session-name', 'Named task');
  await app.press('Save title');
  await app.waitUntil(() => historyOf(app).sessions[0]?.title === 'Named task');
  await app.press('Sessions');
  await app.press('Named task');
  await app.waitFor('terminal-grid');
});
