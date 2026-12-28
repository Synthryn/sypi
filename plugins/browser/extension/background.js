// MV3 service worker: carries DevTools commands between SyPi (loopback WebSocket) and tabs you approved.
import { handshake, PROTOCOL } from "./handshake.js";
import { createGuard } from "./origin-guard.js";

let socket;
let connecting = false;
let proven = false; // whether the current socket's peer showed it holds the pairing
const attached = new Set(); // tabs this extension holds the debugger on
const created = new Set(); // tabs SyPi made itself; closing them is allowed
const asks = new Map();

const open = () => proven && socket?.readyState === WebSocket.OPEN;
const send = (message) => open() && socket.send(JSON.stringify(message));
const originOf = (url) => {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : "";
  } catch {
    return "";
  }
};

async function connect() {
  // Taken before the first await: the alarm, startup and popup can all call at once.
  if (connecting || (socket && socket.readyState <= WebSocket.OPEN)) return;
  connecting = true;
  try {
    const { token, port } = await chrome.storage.local.get(["token", "port"]);
    if (token) await dial(token, port ?? 17923);
  } finally {
    connecting = false;
  }
}
async function dial(token, port) {
  const shake = await handshake(token);
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, [PROTOCOL]);
  socket = ws;
  proven = false;
  ws.addEventListener("open", () => ws.send(JSON.stringify(shake.hello)));
  const receive = async (event) => {
    if (ws !== socket) return;
    const message = JSON.parse(event.data);
    if (proven) return handle(message);
    // Nothing is obeyed until the peer proves the pairing; anything else ends the connection.
    const reply = await shake.answer(message);
    if (!reply || ws !== socket) return ws.close();
    ws.send(JSON.stringify(reply));
    proven = true;
  };
  ws.addEventListener("message", (event) => void receive(event));
  ws.addEventListener("close", () => {
    // The plugin is the one that asked for control; when it is gone nothing stays attached.
    for (const id of attached) {
      chrome.debugger.detach({ tabId: id }).catch(() => {});
      guard.forget(id);
    }
    attached.clear();
    created.clear();
  });
}
chrome.alarms.create("keepalive", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(connect);
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
void connect();

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (attached.has(source.tabId) && guard.open(source.tabId))
    send({ event: "cdp", tabId: source.tabId, method, params });
});
chrome.debugger.onDetach.addListener((source, reason) => {
  if (!attached.delete(source.tabId)) return;
  guard.forget(source.tabId);
  send({ event: "detached", tabId: source.tabId, reason });
});
chrome.tabs.onRemoved.addListener((tabId) => {
  created.delete(tabId);
  guard.forget(tabId);
  if (attached.delete(tabId)) send({ event: "detached", tabId, reason: "tab closed" });
});
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.url !== undefined) guard.moved(tabId, change.url);
});

async function askPerson(tab, origin) {
  const ask = crypto.randomUUID();
  const query = new URLSearchParams({ ask, title: tab.title ?? "", origin });
  const answer = new Promise((resolve) => asks.set(ask, resolve));
  const win = await chrome.windows.create({
    url: `consent.html?${query}`,
    type: "popup",
    width: 420,
    height: 300,
    focused: true,
  });
  const timer = setTimeout(() => asks.get(ask)?.(false), 110000);
  const allowed = await answer;
  clearTimeout(timer);
  asks.delete(ask);
  chrome.windows.remove(win.id).catch(() => {});
  return allowed;
}

async function detachTab(tabId) {
  const had = attached.delete(tabId);
  guard.forget(tabId);
  if (!had) return;
  await chrome.debugger.detach({ tabId }).catch(() => {});
  send({ event: "detached", tabId, reason: "origin declined" });
}
// Asked whenever an attached tab reaches an origin the person has not approved for it.
const guard = createGuard({
  originOf,
  ask: async (tabId, origin) => askPerson(await chrome.tabs.get(tabId), origin),
  detach: detachTab,
});

const ops = {
  async tabs() {
    const tabs = await chrome.tabs.query({});
    return {
      tabs: tabs
        .filter((t) => originOf(t.url))
        .map((t) => ({ id: t.id, title: t.title, url: t.url })),
    };
  },
  async tab({ tabId }) {
    const t = await chrome.tabs.get(tabId);
    return { title: t.title, url: t.url };
  },
  async create({ url }) {
    const t = await chrome.tabs.create({ url, active: false });
    created.add(t.id);
    await chrome.debugger.attach({ tabId: t.id }, "1.3");
    attached.add(t.id);
    // A tab SyPi made starts on no origin; the first one it goes to is asked about.
    guard.track(t.id, "", "");
    return { tabId: t.id };
  },
  async attach({ tabId, origin }) {
    if (attached.has(tabId)) return {};
    if (!created.has(tabId)) {
      const t = await chrome.tabs.get(tabId);
      const actual = originOf(t.url);
      // The tab may have moved since SyPi's user approved it there; ask about what it is now, and refuse a mismatch.
      if (!actual || actual !== origin) throw "The tab is no longer on the approved origin";
      if (!(await askPerson(t, actual))) throw "You declined";
    }
    const t = await chrome.tabs.get(tabId);
    // The page can move while the question is open: only the origin the person saw is approved.
    if (!created.has(tabId) && originOf(t.url) !== origin)
      throw "The tab is no longer on the approved origin";
    await chrome.debugger.attach({ tabId }, "1.3");
    attached.add(tabId);
    guard.track(tabId, created.has(tabId) ? "" : origin, t.url);
    return {};
  },
  async detach({ tabId }) {
    guard.forget(tabId);
    if (attached.delete(tabId)) await chrome.debugger.detach({ tabId });
    return {};
  },
  async close({ tabId }) {
    if (!created.has(tabId)) throw "Not a tab SyPi created";
    attached.delete(tabId);
    guard.forget(tabId);
    created.delete(tabId);
    await chrome.tabs.remove(tabId);
    return {};
  },
  async cdp({ tabId, method, params }) {
    if (!attached.has(tabId)) throw "Tab is not attached";
    // Only while the tab is on an approved origin; a navigation SyPi asks for is asked about first.
    const tab = await chrome.tabs.get(tabId);
    await guard.ensure(tabId, tab.url ?? "");
    if (method === "Page.navigate") await guard.ensure(tabId, String(params?.url ?? ""));
    return (await chrome.debugger.sendCommand({ tabId }, method, params)) ?? {};
  },
};

async function handle(message) {
  const op = ops[message.op];
  try {
    if (!op) throw "Unknown op";
    send({ id: message.id, result: await op(message) });
  } catch (error) {
    send({ id: message.id, error: String(error?.message ?? error) });
  }
}

chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (message.type === "consent") asks.get(message.ask)?.(message.allow === true);
  else if (message.type === "reconnect") {
    socket?.close();
    setTimeout(() => void connect(), 100);
  } else if (message.type === "status") {
    reply({ connected: open(), attached: attached.size });
  }
  return false;
});
