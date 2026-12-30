import { expect, open, test, type StubRequest } from 'nsh/test';
import type { Provider } from './src/types';

const base = 'http://127.0.0.1:8787/api/v1/';
const user = { id: 'u', username: 'operator', role: 'admin', daily_token_quota: null };
async function signedIn() {
  const summary = {
    id: 'f8080eee-c424-4ef2-8546-1df6d582bf77',
    title: 'Last week',
    active_model: 'Beta',
    active_provider_id: 'byok',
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
    width: 1120,
    height: 1000,
    network: {
      ['POST ' + base + 'auth/login']: { body: { user, token: 'session' } },
      [base + 'threads']: { body: [summary] },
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
  return app;
}

test('Bot landing and Studio navigation', async () => {
  const app = await open('./tests/Scenario.tsx', { width: 1100, height: 820 });
  expect(app.texts()).toContain('What shall we build?');
  await app.press('Studio');
  expect(app.texts()).toContain('Dispatch a Bot reply to prepare a workspace task.');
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
  expect(app.texts()).toContain('Gamma');
});

test('Shared stream, reasoning, tools, personal model replay and Studio handoff', async () => {
  const app = await signedIn();
  await app.press('Close');
  await app.type('composer', 'Sketch plan');
  await app.press('Send');
  await app.waitFor('Dispatch to CLI');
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
  await app.press('Parse <think>');
  await app.type('composer', 'Refine plan');
  await app.press('Send');
  await app.waitUntil(() => app.texts().join(' ').includes('Beta saw 3 messages'));
  expect(app.texts().join(' ').includes('Beta saw 3 messages with parsing')).toBe(false);
  await app.press('Dispatch');
  await app.press('codex');
  await app.type('dispatch-note', 'Add tests');
  await app.press('Send to Studio');
  expect(app.texts()).toContain('codex · n1');
  expect(app.texts()).toContain('/work');
  const brief = app.texts().join(' ');
  expect(brief).toContain('# Workspace task: Sketch plan');
  expect(brief).toContain('Refine plan');
  expect(brief).toContain('Add tests');
  expect(brief.includes('Private analysis')).toBe(false);
  expect(brief.includes('hidden-signature')).toBe(false);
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
  expect(app.texts().join(' ')).toContain('Build Mac');
});

test('Cloud sidebar restores the model, renames and deletes a saved thread', async () => {
  const app = await signedIn();
  await app.press('Close');
  await app.press('Last week');
  await app.waitFor('Restored prompt');
  expect(app.texts()).toContain('Personal · Beta ▾');
  await app.press('Edit thread');
  await app.clear('thread-title');
  await app.type('thread-title', 'Today');
  await app.press('Rename');
  await app.waitFor('Today');
  await app.press('+ New thread');
  await app.press('Today');
  await app.waitFor('Restored prompt');
  await app.press('Edit thread');
  await app.press('Delete thread');
  await app.waitFor('What shall we build?');
  expect(app.texts().includes('Today')).toBe(false);
  expect(app.requests().some((r) => r.method === 'DELETE')).toBe(true);
});
