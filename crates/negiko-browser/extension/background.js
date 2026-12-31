// No content scripts, tab discovery or adoption. Only retain IDs returned by
// our own tabs.create calls, and abandon a tab as soon as it leaves our group.
const owned = new Map();
let ws, connecting = false, opening = Promise.resolve();
const methods = new Set([
  "Page.enable", "Page.navigate", "Page.getFrameTree", "Page.createIsolatedWorld",
  "Page.getLayoutMetrics", "Page.captureScreenshot", "Accessibility.enable",
  "Accessibility.getFullAXTree", "DOMSnapshot.captureSnapshot", "DOM.focus",
  "DOM.getBoxModel", "DOM.getContentQuads", "DOM.resolveNode", "DOM.scrollIntoViewIfNeeded",
  "Input.dispatchKeyEvent", "Input.dispatchMouseEvent", "Input.insertText",
  "Runtime.evaluate", "Runtime.callFunctionOn", "Runtime.releaseObjectGroup",
  "Emulation.setDeviceMetricsOverride", "Fetch.continueRequest", "Fetch.failRequest"
]);
function send(socket, data) {
  if (socket === ws && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(data));
}
function abandon(tab) {
  if (owned.get(tab.sessionId) !== tab) return;
  owned.delete(tab.sessionId);
  chrome.debugger.detach({tabId: tab.id}).catch(() => {});
  send(tab.socket, {method: "Negiko.detached", sessionId: tab.sessionId});
}
async function check(tab) {
  const live = await chrome.tabs.get(tab.id);
  if (live.groupId !== tab.group || owned.get(tab.sessionId) !== tab) {
    abandon(tab);
    throw Error("Tab no longer managed");
  }
}
async function closeTab(tab) {
  await check(tab);
  owned.delete(tab.sessionId);
  await chrome.tabs.remove(tab.id);
}
async function openTab(socket, sessionId) {
  if (socket !== ws || owned.has(sessionId)) throw Error("Inactive session");
  const created = await chrome.tabs.create({url: "about:blank", active: false});
  const tab = {id: created.id, window: created.windowId, sessionId, socket};
  try {
    const sibling = [...owned.values()].find(t => t.window === tab.window && t.socket === socket);
    if (sibling) await check(sibling);
    tab.group = await chrome.tabs.group({tabIds: [tab.id], ...(sibling ? {groupId: sibling.group} : {})});
    if (!sibling) await chrome.tabGroups.update(tab.group, {title: "Negiko", color: "green"});
    owned.set(sessionId, tab);
    await check(tab);
    const target = {tabId: tab.id};
    await chrome.debugger.attach(target, "1.3");
    // Pause redirects and subresources too. No request continues without a
    // positive decision from the node's per-session network policy.
    await chrome.debugger.sendCommand(target, "Network.setBypassServiceWorker", {bypass: true});
    await chrome.debugger.sendCommand(target, "Fetch.enable", {patterns: [{urlPattern: "*"}]});
    if (socket !== ws || socket.readyState !== WebSocket.OPEN) throw Error("Disconnected");
    return {};
  } catch (error) {
    if (owned.get(sessionId) === tab) await closeTab(tab).catch(() => abandon(tab));
    throw error;
  }
}
async function dispatch(socket, msg) {
  const {id, method, params, sessionId} = msg;
  if (method === "Negiko.pong") return;
  try {
    let result;
    if (method === "Negiko.open") {
      const task = opening.then(() => openTab(socket, sessionId));
      opening = task.catch(() => {});
      result = await task;
    } else {
      const tab = owned.get(sessionId);
      if (!tab || tab.socket !== socket) throw Error("Unknown session");
      if (method === "Negiko.close") await closeTab(tab);
      else {
        if (!methods.has(method)) throw Error("Unsupported method");
        await check(tab);
        result = await chrome.debugger.sendCommand({tabId: tab.id}, method, params);
      }
    }
    send(socket, {id, result: result || {}});
  } catch (e) { send(socket, {id, error: {message: e.message}}); }
}
chrome.debugger.onEvent.addListener(({tabId}, method, params) => {
  if (!["Page.frameNavigated", "Page.frameRequestedNavigation", "Page.javascriptDialogOpening",
        "Fetch.requestPaused"].includes(method)) return;
  for (const tab of owned.values()) if (tab.id === tabId) {
    // Never forward cookies, authorization headers or POST bodies.
    if (method === "Fetch.requestPaused") params = {requestId: params.requestId, url: params.request.url};
    send(tab.socket, {method, params, sessionId: tab.sessionId});
  }
});
chrome.debugger.onDetach.addListener(({tabId}) => {
  for (const tab of owned.values()) if (tab.id === tabId) abandon(tab);
});
chrome.tabs.onUpdated.addListener((id, change, live) => {
  for (const tab of owned.values()) if (tab.id === id && live.groupId !== tab.group) abandon(tab);
});
async function connect() {
  if (connecting || ws?.readyState === WebSocket.OPEN) return;
  connecting = true;
  try {
    const config = await (await fetch(chrome.runtime.getURL("config.json"), {cache: "no-store"})).json();
    if (!Number.isInteger(config.port) || !config.token) throw Error("Missing configuration");
    const {instance = crypto.randomUUID()} = await chrome.storage.local.get("instance");
    await chrome.storage.local.set({instance});
    const query = new URLSearchParams({token: config.token, instance});
    const socket = new WebSocket("ws://127.0.0.1:" + config.port + "/ws/browser-relay?" + query);
    ws = socket;
    socket.onopen = async () => {
      connecting = false;
      const browser = navigator.brave ? "Brave" : navigator.userAgent.includes("Edg/") ? "Edge" : "Chrome";
      send(socket, {method:"Negiko.hello", params:{browser_name:browser, extension_version:chrome.runtime.getManifest().version}});
    };
    socket.onmessage = e => dispatch(socket, JSON.parse(e.data));
    socket.onclose = () => {
      connecting = false;
      for (const tab of owned.values()) if (tab.socket === socket) closeTab(tab).catch(() => abandon(tab));
      setTimeout(connect, 3000);
    };
  } catch { connecting = false; }
}
chrome.runtime.onMessage.addListener(({retry}, sender, reply) => {
  if (retry) connect();
  reply({connected: ws?.readyState === WebSocket.OPEN, tabs: owned.size});
});
chrome.alarms.onAlarm.addListener(connect);
chrome.alarms.create("relay", {periodInMinutes: 1});
setInterval(() => { if (ws) send(ws, {method:"Negiko.ping"}); }, 20000);
connect();
