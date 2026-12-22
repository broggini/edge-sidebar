import { DEFAULT_APPS, loadApps, fillIcons } from "./lib.js";

// The strip on web pages may read which app is open, and nothing else: session
// storage holds only that.
const shared = chrome.storage.session.setAccessLevel({ accessLevel: "TRUSTED_AND_UNTRUSTED_CONTEXTS" });
const key = (windowId) => `panel-${windowId}`;
const forget = (windowId) => chrome.storage.session.remove([key(windowId), `shown-${windowId}`]);

async function init() {
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  const { apps } = await chrome.storage.local.get("apps");
  if (!apps) await chrome.storage.local.set({ apps: DEFAULT_APPS });
  await fillIcons();
}
chrome.runtime.onInstalled.addListener(init);
chrome.runtime.onStartup.addListener(init);
chrome.storage.local.onChanged.addListener(({ apps }) => apps && fillIcons());

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const { type, id } = message;
  const windowId = sender.tab?.windowId ?? message.windowId; // the panel is not in a tab
  if (type === "hello") {
    const tab = sender.tab.id;
    Promise.all([chrome.tabs.getZoom(tab), chrome.tabs.getZoomSettings(tab), shared])
      .then(([zoom, { defaultZoomFactor }]) => reply({ windowId, zoom, standard: defaultZoomFactor ?? 1 }));
    return true;
  }
  if (type === "popup") {
    // App windows count too: Edge doesn't open the panel there.
    chrome.windows.get(windowId).then((win) => reply(win.type !== "normal"));
    return true;
  }
  if (type === "open") {
    // Must come first: the browser only allows this directly after a click.
    chrome.sidePanel.open({ windowId }).catch(() => forget(windowId));
    chrome.storage.session.set({ [key(windowId)]: id });
  }
  if (type === "close") {
    stopHelper().then(() => {
      chrome.sidePanel.close({ windowId });
      forget(windowId);
    });
  }
  if (type === "width") {
    setWidth(message.size).then(reply);
    return true;
  }
  if (type === "tab") {
    loadApps().then((apps) => {
      const app = apps.find((candidate) => candidate.id === id);
      if (app) chrome.tabs.create({ url: app.url });
    });
  }
});

// A tab can move into a pop-up window or out of one.
chrome.tabs.onAttached.addListener((tabId) => {
  chrome.tabs.sendMessage(tabId, { type: "moved" }).catch(() => {}); // not every page has the strip
});

// For every other way of closing it, such as Edge's own X: the panel keeps a
// connection open while it exists. Edge's sidePanel.onClosed event did not
// arrive reliably in Edge 159, so it isn't used.
chrome.runtime.onConnect.addListener((port) => {
  port.onDisconnect.addListener(() => forget(port.name.replace("panel-", "")));
});

// ---------- the helper program that brings back the panel's width ----------

// It starts with Edge and waits, because starting it only when the panel opens
// would take about 0.3 s. It answers in the order it was asked.
let helper = null;
const waiting = [];

function startHelper() {
  helper = chrome.runtime.connectNative("sidebar_apps.width");
  helper.onMessage.addListener((answer) => waiting.shift()?.(answer));
  helper.onDisconnect.addListener(() => {
    const note = chrome.runtime.lastError?.message ?? "helper stopped"; // reading it keeps the error log clean
    helper = null;
    for (const done of waiting.splice(0)) done({ ok: false, note });
  });
}

function setWidth(size) {
  if (!helper) startHelper();
  return new Promise((done) => {
    waiting.push(done);
    helper.postMessage(size);
  });
}

/**
 * While the helper is still widening the panel, its last key presses are on their
 * way to Edge. Stopping it first lets them arrive before the panel goes away, so
 * none of them ends up in the web page.
 */
function stopHelper() {
  if (!helper || !waiting.length) return Promise.resolve();
  const stopped = new Promise((done) => {
    waiting.push(done);
    helper.postMessage({ stop: true });
  });
  return Promise.race([stopped, new Promise((done) => setTimeout(done, 400))]);
}

startHelper();
