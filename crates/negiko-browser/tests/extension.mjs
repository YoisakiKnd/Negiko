// Run with node --test crates/negiko-browser/tests/extension.mjs. No Chrome
// profile, installed extension, or external dependency is involved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { randomUUID } from "node:crypto";

test("worker uses only created group tabs and relinquishes moved tabs", async () => {
  const tabs = new Map([[1, {id: 1, windowId: 8, groupId: 99}]]); // personal tab
  const commands = [], replies = [];
  const event = () => ({addListener(listener) { this.fire = listener; }});
  const chrome = {
    runtime: {getURL: path => path, getManifest: () => ({version: "1"}), onMessage: event()},
    alarms: {create() {}, onAlarm: event()},
    storage: { local: {get: async () => ({}), set: async () => {}} },
    tabs: {
      onUpdated: event(),
      async create({url, active}) {
        assert.equal(active, false);
        assert.equal(url, "about:blank");
        const tab = {id: tabs.size + 1, windowId: 8, groupId: -1};
        tabs.set(tab.id, tab);
        return tab;
      },
      async get(id) { return tabs.get(id); },
      async group({tabIds, groupId}) {
        assert.notEqual(tabIds[0], 1);
        if (tabIds[0] > 2) assert.equal(groupId, 100);
        tabs.get(tabIds[0]).groupId = 100;
        return 100;
      },
      async remove(id) { tabs.delete(id); },
    },
    tabGroups: {async update(id, {title}) {assert.equal(title, "Negiko");}},
    debugger: {
      onEvent: event(), onDetach: event(),
      async attach({tabId}) {assert.equal(tabs.get(tabId).groupId, 100);},
      async detach({tabId}) {assert.notEqual(tabId, 1);},
      async sendCommand({tabId}, method) {commands.push([tabId, method]); return {ok:true};},
    },
  };
  let socket;
  class WebSocket {
    static OPEN = 1;
    readyState = 1;
    constructor(url) { socket = this; this.url = new URL(url); }
    send(data) { replies.push(JSON.parse(data)); }
  }
  runInNewContext(readFileSync(new URL("../extension/background.js", import.meta.url), "utf8"), {
    WebSocket, chrome, crypto: {randomUUID}, URLSearchParams, navigator: {userAgent: "Chrome"},
    fetch: async () => ({json: async () => ({port: 1234, token: "secret"})}),
    setInterval() {}, setTimeout() {},
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(socket.url.origin, "ws://127.0.0.1:1234");
  assert.equal(socket.url.pathname, "/ws/browser-relay");
  assert.equal(socket.url.searchParams.get("token"), "secret");
  assert.match(socket.url.searchParams.get("instance"), /^[a-f0-9-]{36}$/);
  await socket.onopen();
  async function call(sessionId, method) {
    await socket.onmessage({data: JSON.stringify({id: 1, sessionId, method, params: {}})});
    return replies.at(-1);
  }
  assert.ok((await call("a", "Negiko.open")).result);
  assert.ok((await call("b", "Negiko.open")).result);
  assert.ok((await call("1", "Page.navigate")).error);
  assert.ok((await call("a", "Target.closeTarget")).error);
  assert.ok((await call("a", "Accessibility.getFullAXTree")).result.ok);
  assert.deepEqual(commands.at(-1), [2, "Accessibility.getFullAXTree"]);
  tabs.get(2).groupId = -1;
  assert.ok((await call("a", "Input.insertText")).error);
  assert.ok((await call("a", "Negiko.close")).error);
  assert.ok((await call("b", "Negiko.close")).result);
  assert.deepEqual([...tabs.keys()], [1, 2]);
  assert.ok(commands.every(([id, method]) => id !== 1 && method !== "Input.insertText"));
});
