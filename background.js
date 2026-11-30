/**
 * background.js: Tabby service worker
 * Tracks tab access times, hibernates idle tabs and snapshots the session.
 * Nothing about the user's browsing is stored or acted on until they accept
 * the disclosure shown in the popup.
 */

import {
  COLLECTED_LOCAL_KEYS,
  COLLECTED_SESSION_KEYS,
  STARTUP_WARMUP_MS,
  STORAGE_KEYS,
  buildSessionPayload,
  fitSnapshotsToBudget,
  getHibernatableTabs,
  hasConsent,
  migrateLegacySession,
  planRestore,
  pruneSnapshots,
  recordSnapshot,
  resolveHibernateAfterMs,
} from "./lib/core.js";

const ALARM_NAME        = "hibernation-check";
const ALARM_PERIOD_MINS = 5;

// ─── Startup ──────────────────────────────────────────────────────────────────

chrome.runtime.onInstalled.addListener(initAlarm);
chrome.runtime.onStartup.addListener(() => {
  initAlarm();
  startBrowserSession({ warmup: true });
});

async function initAlarm() {
  // Versions up to 0.1.0 kept access times in storage.local. Drop that copy so
  // stale entries from old browser sessions do not linger on disk.
  await chrome.storage.local.remove(STORAGE_KEYS.accessTimes);

  // Ensure the repeating alarm exists (safe to call if already registered)
  const alarm = await chrome.alarms.get(ALARM_NAME);
  if (!alarm) {
    chrome.alarms.create(ALARM_NAME, { periodInMinutes: ALARM_PERIOD_MINS });
  }
}

// ─── Consent ──────────────────────────────────────────────────────────────────
// Cached because tab events fire constantly; storage.onChanged keeps it fresh.

let consentGranted = false;
const consentLoaded = chrome.storage.local.get(STORAGE_KEYS.consent)
  .then(store => { consentGranted = hasConsent(store[STORAGE_KEYS.consent]); });

async function isCollectionAllowed() {
  await consentLoaded;
  return consentGranted;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !(STORAGE_KEYS.consent in changes)) return;

  consentGranted = hasConsent(changes[STORAGE_KEYS.consent].newValue);
  if (consentGranted) {
    // The user just said yes in the popup, so Chrome is not starting up.
    // The first snapshot should not wait out a warmup.
    endWarmup().then(scheduleSessionSave);
  } else {
    // The popup clears this too, for an immediate UI. Clearing here as well
    // catches writes that were already in flight when consent was withdrawn.
    deleteCollectedData();
  }
});

async function deleteCollectedData() {
  clearTimeout(pendingSessionSave);
  pendingSessionSave = null;
  await Promise.all([
    chrome.storage.local.remove(COLLECTED_LOCAL_KEYS),
    chrome.storage.session.remove(COLLECTED_SESSION_KEYS),
  ]);
}

// ─── Per-tab records ──────────────────────────────────────────────────────────
// Access times and the set of tabs Tabby put to sleep live in storage.session,
// which Chrome clears when the browser closes. Tab IDs are only valid within
// one browser session, and tabs open at shutdown never get onRemoved, so a
// persistent map would keep their entries and could hand an old record to a
// new tab that reuses the ID. After a restart, tabs without an access entry
// fall back to tab.lastAccessed in getHibernatableTabs.
//
// Each update is a read-modify-write of the whole map, and onActivated and
// onUpdated often fire together. Updates to one map are chained so each reads
// what the previous one wrote. This is enough because the service worker is
// the only writer of these keys.

function serializedSessionMap(key) {
  let queue = Promise.resolve();
  return function update(mutate) {
    const run = queue.then(async () => {
      if (!(await isCollectionAllowed())) return;
      const store = await chrome.storage.session.get(key);
      const map = store[key] || {};
      mutate(map);
      await chrome.storage.session.set({ [key]: map });
    });
    // A failed update must not block the ones queued behind it.
    queue = run.catch(() => {});
    return run;
  };
}

const updateAccessTimes    = serializedSessionMap(STORAGE_KEYS.accessTimes);
const updateTabbyDiscarded = serializedSessionMap(STORAGE_KEYS.tabbyDiscarded);

function recordAccess(tabId) {
  updateAccessTimes(times => { times[tabId] = Date.now(); });
  // A tab the user came back to is awake, whoever put it to sleep.
  updateTabbyDiscarded(ids => { delete ids[tabId]; });
}

chrome.tabs.onActivated.addListener(({ tabId }) => {
  recordAccess(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  // A tab finished loading: counts as fresh access
  if (changeInfo.status === "complete") recordAccess(tabId);
  // Reloaded in the background, so it is no longer asleep
  if (changeInfo.discarded === false) updateTabbyDiscarded(ids => { delete ids[tabId]; });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  updateAccessTimes(times => { delete times[tabId]; });
  updateTabbyDiscarded(ids => { delete ids[tabId]; });
});

// ─── Hibernation ──────────────────────────────────────────────────────────────

// Every discard Tabby makes goes through here, including the popup's buttons
// (via the "tabby:discard" message), so the stats can tell Tabby's sleeping
// tabs from Chrome's. Returns how many tabs were put to sleep.
async function discardTabs(tabIds) {
  const results = await Promise.allSettled(tabIds.map(id => chrome.tabs.discard(id)));
  // discard() resolves to undefined when Chrome refuses, and older Chrome
  // versions give the discarded tab a new ID, so use the tab it returns.
  const discardedIds = results
    .filter(r => r.status === "fulfilled" && r.value)
    .map(r => r.value.id);

  await updateTabbyDiscarded(ids => {
    for (const id of discardedIds) ids[id] = true;
  });
  return discardedIds.length;
}

const MESSAGE_HANDLERS = {
  "tabby:discard": async message => ({ discarded: await discardTabs(message.tabIds) }),
  "tabby:restore": message => restoreSnapshot(message.snapshotId),
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const handler = MESSAGE_HANDLERS[message?.type];
  if (!handler || sender.id !== chrome.runtime.id) return false;
  handler(message).then(sendResponse, err => sendResponse({ error: String(err) }));
  return true; // keep the channel open for the async response
});

async function runHibernationCheck() {
  if (!(await isCollectionAllowed())) return;

  const [settingsStore, timesStore] = await Promise.all([
    chrome.storage.local.get(STORAGE_KEYS.hibernateAfterMs),
    chrome.storage.session.get(STORAGE_KEYS.accessTimes),
  ]);

  const threshold = resolveHibernateAfterMs(settingsStore[STORAGE_KEYS.hibernateAfterMs]);
  if (threshold === 0) return; // auto-sleep turned off

  const times  = timesStore[STORAGE_KEYS.accessTimes] || {};
  const cutoff = Date.now() - threshold;
  const tabs   = await chrome.tabs.query({});

  await discardTabs(getHibernatableTabs(tabs, times, cutoff).map(tab => tab.id));
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) {
    runHibernationCheck();
    saveSession();
  }
});

// ─── Browser sessions ─────────────────────────────────────────────────────────
// Each Chrome start gets a random ID, kept in storage.session so it lasts
// exactly as long as the browser does. Snapshots carry it, which is how the
// popup finds "the previous session" and how retention protects it.

async function startBrowserSession({ warmup }) {
  const browserSession = { id: crypto.randomUUID(), startedAt: Date.now(), warmup };
  await chrome.storage.session.set({ [STORAGE_KEYS.browserSession]: browserSession });
  return browserSession;
}

// Same browser session, so same ID: only the warmup is switched off.
async function endWarmup() {
  const current = await getBrowserSession();
  if (!current.warmup) return;
  await chrome.storage.session.set({ [STORAGE_KEYS.browserSession]: { ...current, warmup: false } });
}

// storage.session starts empty with every Chrome start, so a missing record
// usually means Chrome has just started. onStartup is not reliable enough to
// be the only signal: extensions loaded with --load-extension get
// onInstalled("install") on every launch and never onStartup. So any new
// session waits out the warmup unless the user has just granted consent in
// the popup (see the storage.onChanged listener). The cost when the guess is
// wrong is one delayed snapshot.
async function getBrowserSession() {
  const store = await chrome.storage.session.get(STORAGE_KEYS.browserSession);
  return store[STORAGE_KEYS.browserSession] ?? startBrowserSession({ warmup: true });
}

// ─── Session persistence ──────────────────────────────────────────────────────

let snapshotQueue = Promise.resolve();

// Saves are chained: the alarm, a debounced event save and onSuspend can
// overlap, and each one rewrites the whole history.
function saveSession() {
  const run = snapshotQueue.then(writeSnapshot);
  snapshotQueue = run.catch(err => console.error("saveSession error:", err));
  return run;
}

async function writeSnapshot() {
  if (!(await isCollectionAllowed())) return;

  const browserSession = await getBrowserSession();
  const sinceStart = Date.now() - browserSession.startedAt;
  if (browserSession.warmup && sinceStart < STARTUP_WARMUP_MS) {
    // Chrome is still restoring tabs. Try again once it settles; if the worker
    // is suspended first, the next alarm or tab event saves instead.
    setTimeout(scheduleSessionSave, STARTUP_WARMUP_MS - sinceStart);
    return;
  }

  const [windows, groups] = await Promise.all([
    chrome.windows.getAll({ populate: true, windowTypes: ["normal"] }),
    chrome.tabGroups.query({}),
  ]);

  // With no windows open there is nothing to snapshot. Writing anyway would
  // add an empty entry on top of the session the user wants back after
  // closing Chrome (or the last window on macOS, where Chrome keeps running
  // and the alarm keeps firing).
  if (windows.length === 0) return;

  const now = Date.now();
  const snapshot = buildSessionPayload(windows, groups, now, {
    id: crypto.randomUUID(),
    sessionId: browserSession.id,
  });

  const store = await chrome.storage.local.get([STORAGE_KEYS.snapshots, STORAGE_KEYS.lastSession]);
  const history = store[STORAGE_KEYS.snapshots] ?? migrateLegacySession(store[STORAGE_KEYS.lastSession]);
  const updated = fitSnapshotsToBudget(pruneSnapshots(recordSnapshot(history, snapshot), now));

  // Consent can be withdrawn while this save was in flight.
  if (!(await isCollectionAllowed())) return;
  await chrome.storage.local.set({ [STORAGE_KEYS.snapshots]: updated });
  if (STORAGE_KEYS.lastSession in store) await chrome.storage.local.remove(STORAGE_KEYS.lastSession);
}

// ─── Restore ──────────────────────────────────────────────────────────────────
// Runs here rather than in the popup: the popup closes as soon as a new window
// takes focus, which would cut a restore short.

const URL_COMMIT_TIMEOUT_MS = 3000;

// A tab discarded before its navigation commits would come back as an empty
// tab. Wait until Chrome reports the URL, then put it to sleep.
async function discardOnceCommitted(tabId) {
  const deadline = Date.now() + URL_COMMIT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return null;
    if (tab.url && tab.url !== "about:blank" && !tab.pendingUrl) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return chrome.tabs.discard(tabId).catch(() => null);
}

async function restoreSnapshot(snapshotId) {
  const store = await chrome.storage.local.get(STORAGE_KEYS.snapshots);
  const snapshot = (store[STORAGE_KEYS.snapshots] ?? []).find(s => s.id === snapshotId);
  if (!snapshot) return { error: "That snapshot no longer exists." };

  const plan = planRestore(snapshot);
  let tabCount = 0;

  for (const win of plan.windows) {
    // Created in the background: the popup stays open to show the result.
    const [first, ...rest] = win.tabs;
    const created = await chrome.windows.create({ url: first.url, focused: false });
    const windowId = created.id;
    const tabIds = [created.tabs[0].id];
    if (first.pinned) await chrome.tabs.update(tabIds[0], { pinned: true });

    for (const tab of rest) {
      const newTab = await chrome.tabs.create({ windowId, url: tab.url, pinned: tab.pinned, active: false });
      tabIds.push(newTab.id);
    }

    for (const group of win.groups) {
      const members = tabIds.filter((_, i) => win.tabs[i].groupId === group.id);
      const groupId = await chrome.tabs.group({ tabIds: members, createProperties: { windowId } });
      await chrome.tabGroups.update(groupId, { title: group.name, color: group.color, collapsed: group.collapsed });
    }

    // QB-4: only the first tab of each window stays loaded.
    const discarded = (await Promise.all(tabIds.slice(1).map(discardOnceCommitted))).filter(Boolean);
    await updateTabbyDiscarded(ids => { for (const tab of discarded) ids[tab.id] = true; });
    tabCount += tabIds.length;
  }

  await chrome.storage.session.set({ [STORAGE_KEYS.lastRestored]: snapshotId });
  return { windows: plan.windows.length, tabs: tabCount, skipped: plan.skipped };
}

// Save when the service worker is about to be suspended
chrome.runtime.onSuspend.addListener(() => {
  saveSession();
});

// ─── Event-driven session saves ───────────────────────────────────────────────
// The alarm alone leaves the snapshot up to ALARM_PERIOD_MINS stale, so tabs
// opened right before closing Chrome were lost. Tab events schedule a save and
// every event inside the window joins the one already pending, so a burst
// (opening ten links) costs a single write. The pending timer is never reset:
// a page that changes its title every second would otherwise push the save
// back forever. saveSession reads live state, so the write still reflects the
// last event. The timer lives in the service worker, which Chrome keeps alive
// well past SESSION_SAVE_DELAY_MS after the event that scheduled it.

const SESSION_SAVE_DELAY_MS = 2000;
const SESSION_TAB_FIELDS    = ["url", "title", "pinned", "groupId"];

let pendingSessionSave = null;

function scheduleSessionSave() {
  if (pendingSessionSave) return;
  pendingSessionSave = setTimeout(() => {
    pendingSessionSave = null;
    saveSession();
  }, SESSION_SAVE_DELAY_MS);
}

chrome.tabs.onCreated.addListener(scheduleSessionSave);
chrome.tabs.onMoved.addListener(scheduleSessionSave);
chrome.tabs.onAttached.addListener(scheduleSessionSave);
chrome.tabGroups.onUpdated.addListener(scheduleSessionSave);

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (SESSION_TAB_FIELDS.some(field => field in changeInfo)) {
    scheduleSessionSave();
  }
});

// Tabs removed because their window is closing are skipped on purpose. When
// Chrome quits, windows close one after another; saving in between would keep
// only the windows still open at that moment and drop the ones already closed.
chrome.tabs.onRemoved.addListener((tabId, { isWindowClosing }) => {
  if (!isWindowClosing) scheduleSessionSave();
});
