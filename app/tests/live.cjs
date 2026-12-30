// Opt-in Unix smoke test. Requires a packaged web app, debug binaries,
// playwright-core and a Chromium executable (see README.md).
const { chromium } = require('playwright-core');
const { execFileSync, spawn } = require('node:child_process');
const { join, resolve } = require('node:path');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { randomBytes } = require('node:crypto');
const { tmpdir } = require('node:os');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const base = resolve(__dirname, '../..');
const bin = (name) => join(base, 'target/debug', name);
const gl = process.env.GL === '1';
const quote = JSON.stringify;
async function eventually(check) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw Error('Timed out waiting for ' + check);
}
async function run() {
  const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'negiko-live-')));
  const root = join(dir, 'work');
  const upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = JSON.parse(Buffer.concat(chunks));
    const last = request.messages.at(-1);
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(req.headers.authorization, 'Bearer test');
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (last.content === 'Browser streaming') {
      assert.equal(request.tools.length, 6);
      assert.ok(request.tools.some((t) => t.function.name === 'delegate_subagent'));
      const call = {
        index: 0,
        id: 'edit-one',
        type: 'function',
        function: { name: 'write_file', arguments: quote({ path: 'bot.txt', content: 'approved' }) },
      };
      res.end(
        'data: ' +
          quote({
            choices: [{ index: 0, delta: { tool_calls: [call] }, finish_reason: 'tool_calls' }],
          }) +
          '\n\ndata: [DONE]\n\n',
      );
      return;
    }
    assert.equal(last.role, 'tool');
    assert.equal(last.tool_call_id, 'edit-one');
    assert.equal(fs.readFileSync(join(root, 'bot.txt'), 'utf8'), 'approved');
    for (const content of ['<think>inner', ' process</think>', 'Hello browser'])
      res.write(
        'data: ' + quote({ choices: [{ index: 0, delta: { content }, finish_reason: null }] }) + '\n\n',
      );
    res.end('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  const children = [];
  function start(name, args, env) {
    const proc = spawn(bin(name), args, {
      cwd: dir,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    children.push(proc);
    return proc;
  }
  let browser;
  try {
    fs.writeFileSync(
      join(dir, 'hub.toml'),
      'static_dir = ' +
        quote(join(base, 'app/.nsh/out/Negiko')) +
        '\ndatabase_url = "sqlite::memory:"\n',
    );
    const hub = start('negiko-hub', ['--bind', '127.0.0.1:0'], {
      NEGIKO_MASTER_KEY: randomBytes(32).toString('hex'),
    });
    const [line] = await once(createInterface({ input: hub.stderr }), 'line', {
      signal: AbortSignal.timeout(10000),
    });
    const origin = 'http://' + line.match(/127\.0\.0\.1:\d+/)[0];
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const request = async (path, payload, token) => {
      const r = await fetch(origin + '/api/v1/' + path, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
        },
        body: quote(payload),
      });
      if (!r.ok) throw Error(path + ' ' + r.status);
      return r.json();
    };
    const credentials = { username: 'browser-test', password: randomBytes(16).toString('hex') };
    const { token } = await request('auth/register', credentials);
    await request(
      'admin/providers/shared',
      {
        id: 'browser',
        name: 'Browser',
        protocol: 'openai_completions',
        base_url: 'http://127.0.0.1:' + upstream.address().port + '/v1',
        models: ['WebModel'],
        api_key: 'test',
      },
      token,
    );
    execFileSync('git', ['init', '-q', '-b', 'trunk', root]);
    const actorRoot = join(dir, 'cli');
    fs.mkdirSync(actorRoot);
    const actorFile = join(actorRoot, 'file.txt');
    fs.writeFileSync(actorFile, 'cli\n');
    const file = join(root, 'file.txt');
    fs.writeFileSync(file, 'original\n');
    fs.writeFileSync(
      join(dir, 'node.toml'),
      [
        'node_name="Smoke node"',
        'security_mode="full_trust"',
        'allowed_roots=[' + quote(root) + ',' + quote(actorRoot) + ']',
        '[acp_agents.probe]',
        'label="Live ACP Probe"',
        'command=' + quote(bin('examples/acp_probe')),
        'args=[]',
        '[[recipes]]',
        'id="check"',
        'label="Check"',
        'command="/bin/echo"',
        'args=["recipe-output"]',
        'run_in_pty=false',
        '',
      ].join('\n'),
    );
    const { code } = await request('nodes/pair/create', {}, token);
    execFileSync(bin('negikod'), ['--config', dir, 'pair', code, '--hub', origin]);
    const nodes = await (
      await fetch(origin + '/api/v1/nodes', { headers: { Authorization: 'Bearer ' + token } })
    ).json();
    await request(
      'bots',
      {
        id: 'browser-bot',
        name: 'Browser Bot',
        backend: 'api',
        color: '#2563EB',
        badge: 'B',
        node_id: nodes[0].node_id,
        workspace_dir: root,
        model: 'WebModel',
        provider_id: 'browser',
        tools: true,
        agent: 'probe',
        temperature: 0.7,
        parse: true,
        effort: '',
        system_prompt: '',
        max: '',
        budget: '',
      },
      token,
    );
    await request(
      'bots',
      {
        id: 'cli-bot',
        name: 'CLI Bot',
        backend: 'acp',
        node_id: nodes[0].node_id,
        workspace_dir: actorRoot,
        agent: 'probe',
      },
      token,
    );
    // Capture the real open_app argv rather than opening an editor on the developer's desktop.
    const record = join(dir, 'open-target');
    fs.writeFileSync(join(dir, 'code'), '#!/bin/sh\nprintf "%s" "$1" > "$EDITOR_RECORD"\n', {
      mode: 0o700,
    });
    start('negikod', ['--config', dir, 'start'], {
      EDITOR_RECORD: record,
      PATH: dir + ':' + process.env.PATH,
      SHELL: '/bin/sh',
    });
    browser = await chromium.launch({
      executablePath: process.env.BIN,
      headless: true,
      args: [
        '--enable-unsafe-swiftshader',
        ...(gl ? ['--disable-webgpu'] : ['--enable-unsafe-webgpu', '--use-angle=swiftshader']),
      ],
    });
    const page = await browser.newPage({ viewport: { width: 1120, height: 820 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    // Observe the actual NSH canvas backend and the 0x03 after a forced client disconnect.
    await page.addInitScript((disable) => {
      if (disable) Object.defineProperty(navigator, 'gpu', { value: undefined });
      const context = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (name, ...args) {
        const result = context.call(this, name, ...args);
        if (result) this.dataset.backend = name;
        return result;
      };
      window.snaps = 0;
      window.WebSocket = class extends WebSocket {
        constructor(...args) {
          super(...args);
          window.socket = this;
          this.addEventListener('message', (e) => {
            if (e.data instanceof ArrayBuffer && new Uint8Array(e.data)[0] === 3) window.snaps++;
          });
        }
      };
    }, gl);
    page.setDefaultTimeout(8000);
    await page.goto(origin);
    const button = (name) => page.getByRole('button', { name, exact: true }).click();
    const visible = (text) => page.getByText(text, { exact: true }).first().waitFor();
    await button('Connect to Hub');
    const fields = page.locator('input').filter({ visible: true });
    const offset = (await fields.count()) - 3;
    assert.equal(await fields.nth(offset).inputValue(), origin);
    await fields.nth(offset + 1).fill(credentials.username);
    await fields.nth(offset + 2).fill(credentials.password);
    await button('Sign in');
    await visible('browser-test · admin');
    await button('Close');
    await visible('Online');
    await page.reload();
    await visible('Online');
    await button('CLI Bot');
    const prompt = async (text) => {
      await page.locator('textarea').last().fill(text);
      await button('Send');
    };
    await prompt('first prompt');
    await button('Allow for session');
    await button('Allow for session');
    await eventually(() => fs.readFileSync(actorFile, 'utf8') === 'cli\nedited\n');
    await prompt('same ACP process');
    await eventually(() => fs.readFileSync(actorFile, 'utf8') === 'cli\nedited\nedited\n');
    await button('Browser Bot');
    await page.locator('textarea').last().fill('Browser streaming');
    await button('Send');
    await visible('Allow once');
    if (process.env.NEGIKO_SMOKE_CAPTURE)
      await page.screenshot({ path: process.env.NEGIKO_SMOKE_CAPTURE });
    assert.equal(fs.existsSync(join(root, 'bot.txt')), false);
    await button('Allow once');
    await visible('Hello browser');
    await button('▸ Reasoning');
    await visible('inner process');
    await page.getByRole('button', { name: 'Send to Studio', exact: true }).last().click();
    await button('probe');
    await page.getByRole('button', { name: 'Send to Studio', exact: true }).last().click();
    await button('Allow once');
    await visible(file);
    await page.getByTestId('workspace-diff').waitFor();
    if (process.env.NEGIKO_STUDIO_CAPTURE)
      await page.screenshot({ path: process.env.NEGIKO_STUDIO_CAPTURE + '-review.png' });
    assert.equal(fs.readFileSync(file, 'utf8'), 'original\n');
    await button('Allow once');
    await eventually(() => fs.readFileSync(file, 'utf8') === 'original\nedited\n');
    const git = page.getByRole('button', { name: /trunk.*untracked/ }).first();
    await git.click();
    await visible('WORKTREES');
    await git.click();
    await button('Open file.txt');
    await eventually(() => fs.existsSync(record) && fs.readFileSync(record, 'utf8') === file);
    await button('Files');
    await button('file.txt');
    await page
      .getByText(/original.*edited/s)
      .first()
      .waitFor();
    await button('Close');
    await button('VS Code');
    await eventually(() => fs.existsSync(record) && fs.readFileSync(record, 'utf8') === root);
    await button('Run check');
    await page
      .getByText(/recipe-output/)
      .first()
      .waitFor();
    await button('Split');
    await button('+ 终端');
    await button('Open terminal');
    const canvas = page.locator('canvas[data-backend=webgl2],canvas[data-backend=webgpu]').last();
    await canvas.waitFor();
    await page.waitForFunction(() => window.snaps > 0);
    if (process.env.NEGIKO_STUDIO_CAPTURE)
      await page.screenshot({ path: process.env.NEGIKO_STUDIO_CAPTURE + '-split.png' });
    const drag = async (label, dx, dy) => {
      const handle = page.getByLabel(label, { exact: true }).first();
      await handle.waitFor();
      const bounds = await handle.boundingBox();
      const x = bounds.x + bounds.width / 2,
        y = bounds.y + bounds.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 6 });
      await page.mouse.up();
    };
    const sidebar = page.getByLabel('Resize workspaces', { exact: true }).first();
    const sidebarX = (await sidebar.boundingBox()).x;
    await drag('Resize workspaces', -32, 0);
    await eventually(async () => (await sidebar.boundingBox()).x < sidebarX - 18);
    const oldWidth = (await canvas.boundingBox()).width;
    await drag('Resize columns', -48, 0);
    await eventually(async () => (await canvas.boundingBox()).width > oldWidth + 24);
    await button('A+');
    await button('110%');
    await visible('100%');
    await canvas.click({ force: true });
    await page.waitForFunction(
      () => document.activeElement.getAttribute('aria-label') === 'Terminal input',
    );
    await page.keyboard.type('i=0; while [ $i -lt 120 ]; do echo row-$i; i=$((i+1)); done');
    await page.keyboard.press('Enter');
    await canvas.hover();
    await eventually(async () => {
      await page.mouse.wheel(0, -180);
      return page.getByTestId('terminal-live').isVisible();
    });
    await page.getByTestId('terminal-live').click();
    await page.getByTestId('terminal-live').waitFor({ state: 'hidden' });
    await canvas.click({ force: true });
    await page.keyboard.type(
      "grep -q edited file.txt && printf '\\033[2J\\033[H\\033[31mPASS\\033[0m\\n'",
      { delay: 10 },
    );
    await page.keyboard.press('Enter');
    // Require rendered red pixels, not just a mounted canvas or the accessible transcript.
    const backend = gl ? 'webgl2' : 'webgpu';
    await page.locator('canvas[data-backend=' + backend + ']').waitFor();
    for (let i = 0; i < 20; i++) {
      const png = await canvas.screenshot();
      const red = await page.evaluate(async (bytes) => {
        const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
        const ctx = new OffscreenCanvas(40, 18).getContext('2d');
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        const pixels = ctx.getImageData(0, 0, 40, 18).data;
        let count = 0;
        for (let j = 0; j < pixels.length; j += 4)
          if (pixels[j] > 160 && pixels[j + 1] < 90 && pixels[j + 2] < 90) count++;
        return count;
      }, Array.from(png));
      if (red > 15) break;
      assert.ok(i < 19, 'missing red ink on ' + backend);
    }
    const count = await page.evaluate(() => window.snaps);
    await page.evaluate(() => window.socket.close());
    await page.waitForFunction((old) => window.snaps > old, count);
    await button('Transcript');
    await page.getByText(/^PASS/).first().waitFor();
    await button('Close');
    await button('Toggle dock');
    await button('Grid');
    await page.getByRole('button', { name: '+ Sub-session', exact: true }).last().click();
    await button('Open terminal');
    await page.getByTestId('terminal-grid').nth(1).waitFor();
    const childGrid = page.getByTestId('terminal-grid').nth(1);
    const oldHeight = (await childGrid.boundingBox()).height;
    await drag('Resize rows', 0, -35);
    await eventually(async () => (await childGrid.boundingBox()).height > oldHeight + 14);
    await page.getByRole('button', { name: 'Close PTY', exact: true }).last().click();
    await visible('▸ 1 个已完成');
    await page.getByTestId('Rename session').last().click();
    await page.getByTestId('session-name').locator('input,textarea').fill('Saved child');
    await button('Save title');
    await button('Close ACP');
    await page.getByRole('button', { name: 'Close ACP', exact: true }).waitFor({ state: 'hidden' });
    await button('Close PTY');
    await page.getByRole('button', { name: 'Close PTY', exact: true }).waitFor({ state: 'hidden' });
    await page.reload();
    await visible('Online');
    await button('Studio');
    await visible('今天');
    await visible('▸ 1 个已完成');
    await button('▸ 1 个已完成');
    await visible('Saved child');
    assert.equal(await page.getByTestId('terminal-grid').count(), 0);
    assert.deepEqual(errors, []);
    console.log(
      'PASS: session reload, resident ACP reuse, jailed Bot approval and continuation, shared SSE, ACP approval and edit, Git, preview, editor argv, recipe, drag resize, PTY zoom and scrollback, ' +
        backend +
        ' pixels and reconnect',
    );
  } finally {
    await browser?.close();
    upstream.close();
    for (const child of children.reverse()) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGINT');
        await once(child, 'exit', { signal: AbortSignal.timeout(3000) }).catch(() =>
          child.kill('SIGKILL'),
        );
      }
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
