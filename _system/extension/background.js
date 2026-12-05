// Reels -> Second Brain: background service worker.
// Sends the saved Reel's or post's URL (and a photo post's image links) to the local pipeline.
// If the Mac pipeline is down, keeps it in storage and retries every minute, so a save is never lost.
//
// Background-tab jobs, both queued by the Mac and run with your normal signed-in session:
//  * collect: a photo/carousel post whose slides were not all on screen when you saved it. The
//    post opens in a background tab, the content script reads every slide, the tab closes.
//  * unsave: you removed a node from the Brain Map. The post opens in a background tab, the
//    content script taps its bookmark once, the tab closes.
// Jobs run right after a save that needs one, when Brave starts, and when the Brain Map nudges.
// The 30-minute check reads only the LOCAL queue; Instagram is opened only when a job is waiting.
// It never signs in.
const ENDPOINT = "http://127.0.0.1:8765";

const igUrl = (code, kind) => `https://www.instagram.com/${kind === "post" ? "p" : "reel"}/${code}/`;

async function post(item) {
  const { code, kind = null, media = null } = typeof item === "string" ? { code: item } : item;
  const { token } = await chrome.storage.local.get("token");
  if (!token) return { ok: false, error: "No token set - open the extension options" };
  const r = await fetch(ENDPOINT + "/ingest", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Brain-Token": token },
    body: JSON.stringify({ url: igUrl(code, kind), source: "extension", kind, media }),
  });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, ...j };
}

async function queueRetry(item) {
  const { pending = [] } = await chrome.storage.local.get("pending");
  const codeOf = (x) => (typeof x === "string" ? x : x.code);
  if (!pending.some((x) => codeOf(x) === item.code)) pending.push(item);
  await chrome.storage.local.set({ pending });
  chrome.alarms.create("flush", { periodInMinutes: 1 });
}

async function ingest(item) {
  try {
    const res = await post(item);
    if (res && res.need_media) setTimeout(() => runJobs("save"), 3000); // read the whole post now
    return res;
  } catch (e) {
    await queueRetry(item);
    return { ok: true, status: "retry-later" };
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === "ingest") {
    ingest({ code: msg.code, kind: msg.kind || null, media: msg.media || null }).then(sendResponse);
    return true; // async response
  }
  if (msg && msg.type === "health") {
    // /status needs the token, so this checks both "server up" and "token right".
    chrome.storage.local.get("token").then(({ token }) =>
      fetch(ENDPOINT + "/status", { headers: { "X-Brain-Token": token || "" } }))
      .then((r) => sendResponse({ ok: r.ok, reason: r.status === 401 ? "token" : r.ok ? "" : "server" }))
      .catch(() => sendResponse({ ok: false, reason: "offline" }));
    return true;
  }
});

chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name === "unsave") return runJobs("alarm");
  if (a.name !== "flush") return;
  const { pending = [] } = await chrome.storage.local.get("pending");
  const left = [];
  let needMedia = false;
  for (const item of pending) {
    try { const res = await post(item); needMedia = needMedia || !!(res && res.need_media); } catch (e) { left.push(item); }
  }
  if (needMedia) setTimeout(() => runJobs("flush"), 3000);
  await chrome.storage.local.set({ pending: left });
  if (!left.length) chrome.alarms.clear("flush");
});

async function sendVisibleReel() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && tab.id) chrome.tabs.sendMessage(tab.id, { type: "hotkey" }).catch(() => {});
}

chrome.commands.onCommand.addListener((cmd) => {
  if (cmd === "send-to-brain") sendVisibleReel();
});

// Toolbar button does the same as the hotkey.
chrome.action.onClicked.addListener(() => sendVisibleReel());

// ------------------------------------------------------------------ background-tab jobs
const MAX_ATTEMPTS = 3;
const PER_RUN = 5;

async function api(path, body) {
  const { token } = await chrome.storage.local.get("token");
  if (!token) throw new Error("no token");
  const r = await fetch(ENDPOINT + path, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", "X-Brain-Token": token },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error("http " + r.status);
  return r.json();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function waitForLoad(tabId, timeout = 30000) {
  return new Promise((resolve) => {
    const done = (ok) => { chrome.tabs.onUpdated.removeListener(fn); clearTimeout(t); resolve(ok); };
    const fn = (id, info) => { if (id === tabId && info.status === "complete") done(true); };
    const t = setTimeout(() => done(false), timeout);
    chrome.tabs.onUpdated.addListener(fn);
  });
}

// The content script may still be booting when the page reports "complete": ask a few times.
async function askTab(tabId, msg) {
  for (let i = 0; i < 12; i++) {
    try {
      const res = await chrome.tabs.sendMessage(tabId, msg);
      if (res) return res;
    } catch (e) { /* not ready yet */ }
    await sleep(1000);
  }
  return { ok: false, error: "content script did not answer" };
}

async function inBackgroundTab(item, msg) {
  let tab;
  try {
    tab = await chrome.tabs.create({ url: item.url, active: false });
    await waitForLoad(tab.id);
    return await askTab(tab.id, msg);
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  } finally {
    if (tab && tab.id) chrome.tabs.remove(tab.id).catch(() => {});
  }
}

let jobsRunning = false, jobsAgain = false;
async function runJobs(why) {
  if (jobsRunning) { jobsAgain = true; return; }
  jobsRunning = true;
  try {
    const { jobs = [] } = await api("/api/jobs/pending");
    const todo = jobs.filter((x) => (x.attempts || 0) < MAX_ATTEMPTS).slice(0, PER_RUN);
    for (const [i, item] of todo.entries()) {
      if (i) await sleep(4000 + Math.random() * 3000); // unhurried, like a person
      if (item.kind === "collect") {
        const res = await inBackgroundTab(item, { type: "collect", code: item.code });
        console.info("[reels-brain] collect", item.code, why, res.ok ? `${res.media.items.length} slides` : res.error);
        await api("/api/post/media", { code: item.code, ok: !!res.ok, media: res.media || null, error: res.error || null }).catch(() => {});
      } else {
        const res = await inBackgroundTab(item, { type: "unsave", code: item.code });
        console.info("[reels-brain] unsave", item.code, why, res);
        await api("/api/unsave/done", { code: item.code, ok: !!res.ok, error: res.error || null }).catch(() => {});
      }
    }
  } catch (e) {
    console.debug("[reels-brain] jobs skipped:", e && e.message); // server down or no token: try next start
  } finally {
    jobsRunning = false;
    if (jobsAgain) { jobsAgain = false; setTimeout(() => runJobs("again"), 2000); }
  }
}

// When Brave opens, and every 30 minutes while it is open, look at the LOCAL queue only
// (127.0.0.1). Instagram is visited only when that queue has something in it.
chrome.runtime.onStartup.addListener(() => { setTimeout(() => runJobs("startup"), 20000); });
chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create("unsave", { periodInMinutes: 30 });
  setTimeout(() => runJobs("installed"), 10000); // after an update or reload, pick up waiting jobs
});
chrome.alarms.get("unsave", (a) => { if (!a) chrome.alarms.create("unsave", { periodInMinutes: 30 }); });

// The Brain Map page (bridge.js) says "a node was just removed" or "retry this post": run now.
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg && msg.type === "unsave-now" && sender.url && sender.url.startsWith(ENDPOINT + "/")) {
    setTimeout(() => runJobs("brain-map"), 1500);
  }
});
