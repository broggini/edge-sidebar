// Shared by the panel and the service worker: the app list, and the browser
// rules that let those apps load inside the panel.

// Order, addresses and mobile settings match the sidebar Edge had saved.
export const DEFAULT_APPS = [
  { id: "aliexpress", name: "AliExpress", url: "https://www.aliexpress.com/", site: "aliexpress.com", mobile: true },
  { id: "amazon", name: "Amazon", url: "https://www.amazon.com/", site: "amazon.com", mobile: true },
  { id: "check24", name: "CHECK24 Kundenkonto", url: "https://kundenbereich.check24.de/", site: "check24.de", mobile: false },
  { id: "calendar", name: "Google Calendar", url: "https://calendar.google.com/", site: "calendar.google.com", mobile: false },
  { id: "voice", name: "Voice", url: "https://voice.google.com/", site: "voice.google.com", mobile: false },
  { id: "dropbox", name: "Dropbox", url: "https://www.dropbox.com/", site: "dropbox.com", mobile: false },
  { id: "keep", name: "Google Keep", url: "https://keep.google.com/", site: "keep.google.com", mobile: false },
  { id: "whatsapp", name: "WhatsApp", url: "https://web.whatsapp.com/", site: "whatsapp.com", mobile: false },
];

export const siteOf = (url) => new URL(url).hostname.replace(/^www\./, "");
export const originsOf = (app) => [`https://*.${app.site}/*`];

export async function loadApps() {
  const { apps } = await chrome.storage.local.get("apps");
  return apps ?? DEFAULT_APPS;
}

export const saveApps = (apps) => chrome.storage.local.set({ apps });

// ---------- icons, kept as small data: images so web pages load nothing extra ----------

async function toDataUrl(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `data:${blob.type};base64,${btoa(binary)}`;
}

async function browserIcon(pageUrl) {
  const url = new URL(chrome.runtime.getURL("/_favicon/"));
  url.searchParams.set("pageUrl", pageUrl);
  url.searchParams.set("size", "32");
  return toDataUrl(await (await fetch(url)).blob());
}

async function saveIcon(id, icon) {
  const { icons = {} } = await chrome.storage.local.get("icons");
  if (icons[id] !== icon) await chrome.storage.local.set({ icons: { ...icons, [id]: icon } });
}

/** Uses the icons the browser already knows. Sites without one get a letter. */
export async function fillIcons() {
  const { icons = {} } = await chrome.storage.local.get("icons");
  const missing = (await loadApps()).filter((app) => !icons[app.id]);
  if (!missing.length) return;
  const blank = await browserIcon("https://unknown.invalid/");
  for (const app of missing) {
    const icon = await browserIcon(app.url);
    if (icon !== blank) await saveIcon(app.id, icon);
  }
}

/** Takes over the icon a site declared while it was open in the panel. */
export async function learnIcon(id, url) {
  const blob = await fetch(url, { credentials: "omit" }).then((response) => response.blob()).catch(() => null);
  if (blob?.type.startsWith("image/") && blob.size < 50_000) await saveIcon(id, await toDataUrl(blob));
}

const FRAME_SCRIPT_ID = "frame";
const ALL_TYPES = [
  "sub_frame", "stylesheet", "script", "image", "font", "object",
  "xmlhttprequest", "ping", "media", "websocket", "other",
];

function rulesFor(app, index) {
  // tabIds [-1] means "not in any tab". The side panel is not a tab, so the
  // same sites keep their full protection everywhere else in the browser.
  const condition = { requestDomains: [app.site], tabIds: [-1] };
  const rules = [
    {
      id: index * 3 + 1,
      condition: { ...condition, resourceTypes: ["sub_frame"] },
      action: {
        type: "modifyHeaders",
        responseHeaders: [
          { header: "x-frame-options", operation: "remove" },
          { header: "content-security-policy", operation: "remove" },
        ],
      },
    },
    {
      // Edge's own sidebar loaded apps as full pages. Some servers (Google,
      // WhatsApp) refuse frames, so loads started by the panel say the same.
      // Pages the site opens by itself are left alone.
      id: index * 3 + 2,
      condition: { ...condition, initiatorDomains: [chrome.runtime.id], resourceTypes: ["sub_frame"] },
      action: {
        type: "modifyHeaders",
        requestHeaders: [
          { header: "sec-fetch-dest", operation: "set", value: "document" },
          { header: "sec-fetch-site", operation: "set", value: "none" },
        ],
      },
    },
  ];
  if (app.mobile) {
    const major = navigator.userAgent.match(/Chrome\/(\d+)/)?.[1] ?? "140";
    rules.push({
      id: index * 3 + 3,
      condition: { ...condition, resourceTypes: ALL_TYPES },
      action: {
        type: "modifyHeaders",
        requestHeaders: [
          {
            header: "user-agent",
            operation: "set",
            value: `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Mobile Safari/537.36 EdgA/${major}.0.0.0`,
          },
          { header: "sec-ch-ua-mobile", operation: "set", value: "?1" },
          { header: "sec-ch-ua-platform", operation: "set", value: '"Android"' },
        ],
      },
    });
  }
  return rules;
}

// Session rules are the only kind that can be limited to the side panel, and
// they vanish when the browser closes, so this runs at every start.
export async function syncRules(apps) {
  const old = await chrome.declarativeNetRequest.getSessionRules();
  const addRules = apps.flatMap(rulesFor);
  await chrome.declarativeNetRequest.updateSessionRules({
    // Include the new ids: a panel in another window may be doing this too.
    removeRuleIds: [...new Set([...old, ...addRules].map((rule) => rule.id))],
    addRules,
  });

  const registered = await chrome.scripting.getRegisteredContentScripts({ ids: [FRAME_SCRIPT_ID] });
  const matches = [...new Set(apps.flatMap(originsOf))];
  if (!matches.length) {
    if (registered.length) await chrome.scripting.unregisterContentScripts({ ids: [FRAME_SCRIPT_ID] });
    return;
  }
  const script = { id: FRAME_SCRIPT_ID, matches, js: ["frame.js"], allFrames: true, runAt: "document_start" };
  if (registered.length) await chrome.scripting.updateContentScripts([script]);
  else await chrome.scripting.registerContentScripts([script]);
}
