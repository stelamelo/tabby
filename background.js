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
  addToArchive,
  addToStats,
  badgeText,
  buildArchiveEntries,
  buildDigest,
  buildSessionPayload,
  confirmArchived,
  isDigestDue,
  removeFromArchive,
  resolveStaleDays,
  emptyTaskGroupStats,
  emptyTaskState,
  forgetTab,
  groupedShare,
  isEmptyUndoPlan,
  isValidAction,
  isWebUrl,
  markActionUndone,
  markEvaluated,
  planUndo,
  recordAction,
  planTaskGrouping,
  recordGroupApplied,
  recordGroupChange,
  recordGroupRemoved,
  recordMembershipChange,
  recordTabCreated,
  recordTaskGroup,
  settleKeptGroups,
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
const updateRestoredAges   = serializedSessionMap(STORAGE_KEYS.restoredAges);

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
  updateRestoredAges(ages => { delete ages[tabId]; });
});

// ─── Hibernation ──────────────────────────────────────────────────────────────

// Every discard Tabby makes goes through here, including the popup's buttons
// (via the "tabby:discard" message), so the stats can tell Tabby's sleeping
// tabs from Chrome's. Returns how many tabs were put to sleep.
async function discardTabs(tabIds, source) {
  const results = await Promise.allSettled(tabIds.map(id => chrome.tabs.discard(id)));
  // discard() resolves to undefined when Chrome refuses, and older Chrome
  // versions give the discarded tab a new ID, so use the tab it returns.
  const discardedIds = results
    .filter(r => r.status === "fulfilled" && r.value)
    .map(r => r.value.id);

  await updateTabbyDiscarded(ids => {
    for (const id of discardedIds) ids[id] = true;
  });
  const action = discardedIds.length > 0
    ? await logAction({ kind: "sleep", source, tabIds: discardedIds })
    : null;
  return { discarded: discardedIds.length, action };
}

const MESSAGE_HANDLERS = {
  "tabby:discard": message => discardTabs(message.tabIds, "manual"),
  "tabby:restore": message => restoreSnapshot(message.snapshotId),
  "tabby:log-action": async message => ({ action: await logAction(message.action) }),
  "tabby:undo": message => undoAction(message),
  "tabby:archive": message => archiveTabs(message.tabIds),
  "tabby:unarchive": message => unarchive(message.entryIds, { regroup: Boolean(message.regroup) }),
  "tabby:archive-delete": message => deleteArchiveEntries(message.entryIds ?? null),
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

  await discardTabs(getHibernatableTabs(tabs, times, cutoff).map(tab => tab.id), "timer");
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) {
    runHibernationCheck();
    saveSession();
    runTaskGroupingCheck();
    updateDigestBadge();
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
  const restoredIds = [];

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
    const results = await Promise.all(tabIds.slice(1).map(discardOnceCommitted));
    const discarded = results.filter(Boolean);
    await updateTabbyDiscarded(ids => { for (const tab of discarded) ids[tab.id] = true; });
    tabCount += tabIds.length;
    // Older Chrome versions give a discarded tab a new ID; a failed discard
    // keeps the one it had.
    const windowIds = [tabIds[0], ...tabIds.slice(1).map((id, i) => results[i]?.id ?? id)];
    restoredIds.push(...windowIds);

    // E03: until the user opens a restored tab, the clean-up digest uses the
    // age it had in the snapshot instead of the time it was reopened.
    const restoredAt = Date.now();
    await updateRestoredAges(ages => {
      windowIds.forEach((id, i) => {
        const lastAccessed = win.tabs[i].lastAccessed;
        if (lastAccessed) ages[id] = { lastAccessed, restoredAt };
      });
    });
  }

  await chrome.storage.session.set({ [STORAGE_KEYS.lastRestored]: snapshotId });
  const action = await logAction({ kind: "restore", snapshotId, tabIds: restoredIds });
  return { windows: plan.windows.length, tabs: tabCount, skipped: plan.skipped, action };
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

// ─── Undo (INV-3) ─────────────────────────────────────────────────────────────
// The log is kept here, the only writer, so the popup and the background jobs
// cannot overwrite each other's entries. Like the other per-tab records it
// lives in storage.session and only with consent. Without consent the popup
// keeps the action it just made in memory and passes it back to undo it.

let undoLogQueue = Promise.resolve();

function updateUndoLog(mutate) {
  const run = undoLogQueue.then(async () => {
    if (!(await isCollectionAllowed())) return;
    const store = await chrome.storage.session.get(STORAGE_KEYS.undoLog);
    await chrome.storage.session.set({ [STORAGE_KEYS.undoLog]: mutate(store[STORAGE_KEYS.undoLog] ?? []) });
  });
  undoLogQueue = run.catch(err => console.error("undo log error:", err));
  return run;
}

// Returns the action as logged, with its id, so callers can offer to undo it
// even when the log itself is not kept.
async function logAction(action) {
  if (!isValidAction(action)) return null;
  const entry = { ...action, id: crypto.randomUUID(), at: Date.now() };
  await updateUndoLog(log => recordAction(log, entry));
  return entry;
}

async function findLoggedAction(actionId) {
  const store = await chrome.storage.session.get(STORAGE_KEYS.undoLog);
  return (store[STORAGE_KEYS.undoLog] ?? []).find(a => a.id === actionId) ?? null;
}

// message: { actionId } for a logged action, or { action } for one the popup
// kept in memory. Returns what was reverted.
async function undoAction(message) {
  // A logged action knows whether it was already undone; one the popup kept
  // in memory (no consent, so no log) is taken as given.
  const action = (message.actionId && await findLoggedAction(message.actionId)) || message.action;
  if (!isValidAction(action)) return { error: "That change can no longer be undone." };
  if (action.undoneAt) return { ungrouped: 0, woken: 0, closed: 0 };

  if (action.kind === "archive") {
    const result = await unarchive(action.entryIds, { regroup: true });
    if (result.error) return result;
    if (action.id) await updateUndoLog(log => markActionUndone(log, action.id, Date.now()));
    return { ungrouped: 0, woken: 0, closed: 0, reopened: result.opened };
  }

  const plan = planUndo(action, await chrome.tabs.query({}));
  if (!isEmptyUndoPlan(plan)) {
    if (plan.ungroup.length > 0) {
      if (action.source === "task") await ungroupTaskTabs(plan.ungroup);
      else await chrome.tabs.ungroup(plan.ungroup);
    }
    await Promise.allSettled(plan.wake.map(id => chrome.tabs.reload(id)));
    // One by one, as in archiveTabs: a list fails as a whole if one tab is gone.
    await Promise.allSettled(plan.close.map(id => chrome.tabs.remove(id)));
  }

  if (action.kind === "restore") {
    const store = await chrome.storage.session.get(STORAGE_KEYS.lastRestored);
    if (store[STORAGE_KEYS.lastRestored] === action.snapshotId) {
      await chrome.storage.session.remove(STORAGE_KEYS.lastRestored);
    }
  }
  if (action.id) await updateUndoLog(log => markActionUndone(log, action.id, Date.now()));
  return { ungrouped: plan.ungroup.length, woken: plan.wake.length, closed: plan.close.length };
}

// ─── Archive and clean-up digest (E03) ────────────────────────────────────────
// Every archive read-modify-write goes through one queue, so archiving from
// the popup, reopening and undo cannot drop each other's entries.

let archiveQueue = Promise.resolve();

function withArchive(job) {
  const run = archiveQueue.then(job);
  archiveQueue = run.catch(err => console.error("archive error:", err));
  return run;
}

async function readArchive() {
  const store = await chrome.storage.local.get(STORAGE_KEYS.archive);
  return store[STORAGE_KEYS.archive] ?? [];
}

// INV-4: a tab is closed only after its entry has been written and read back.
// A tab whose entry is not confirmed stays open, whatever the reason.
function archiveTabs(tabIds) {
  return withArchive(async () => {
    if (!(await isCollectionAllowed())) return { error: "Turn on data storage in settings to use the archive." };

    // Live tabs, not what the popup showed: a tab may have navigated since.
    const live = (await Promise.all((tabIds ?? []).map(id => chrome.tabs.get(id).catch(() => null))))
      .filter(t => t && isWebUrl(t.url));
    if (live.length === 0) return { archived: 0, kept: 0 };

    const groups = new Map((await chrome.tabGroups.query({})).map(g => [g.id, g]));
    const entries = buildArchiveEntries(live, groups, {
      now: Date.now(), batchId: crypto.randomUUID(), makeId: () => crypto.randomUUID(),
    });

    let full = false;
    try {
      if (!(await isCollectionAllowed())) return { error: "Data storage was turned off." };
      const current = await readArchive();
      const next = addToArchive(current, entries);
      full = next.length - current.length < entries.length;
      await chrome.storage.local.set({ [STORAGE_KEYS.archive]: next });
    } catch (err) {
      return { error: `Could not save the archive, so no tab was closed (${err.message ?? err}).` };
    }

    const confirmed = new Set(confirmArchived(await readArchive(), entries));
    // buildArchiveEntries keeps one entry per live tab, in order.
    const closeIds = live.filter((_, i) => confirmed.has(entries[i].id)).map(t => t.id);
    // One by one: removing a list fails as a whole if the user closed one of
    // the tabs meanwhile. Its entry stays archived either way.
    const closed = await Promise.allSettled(closeIds.map(id => chrome.tabs.remove(id)));

    const action = confirmed.size > 0
      ? await logAction({ kind: "archive", entryIds: [...confirmed] })
      : null;
    updateDigestBadge();
    const closedCount = closed.filter(r => r.status === "fulfilled").length;
    return { archived: confirmed.size, kept: live.length - confirmed.size, full, closed: closedCount, action };
  });
}

// Reopens archived entries in the last focused window and takes them out of
// the archive. With regroup, entries archived from the same group together
// come back as that group, with its name and color.
function unarchive(entryIds, { regroup }) {
  return withArchive(async () => {
    const archive = await readArchive();
    const wanted = new Set(entryIds ?? []);
    const entries = archive.filter(e => wanted.has(e.id));
    if (entries.length === 0) return { opened: 0 };

    let windowId = (await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => null))?.id;
    if (windowId === undefined) windowId = (await chrome.windows.create({ focused: true })).id;

    const opened = [];
    try {
      for (const entry of entries) {
        const tab = await chrome.tabs.create({ windowId, url: entry.url, active: false });
        opened.push({ entry, tabId: tab.id });
      }
      if (regroup) await regroupReopened(opened, windowId);
    } finally {
      // Whatever is open again leaves the archive, even if a later tab or the
      // regrouping failed, so trying again does not open it twice.
      if (opened.length > 0) {
        await chrome.storage.local.set({
          [STORAGE_KEYS.archive]: removeFromArchive(await readArchive(), opened.map(o => o.entry.id)),
        });
      }
    }
    return { opened: opened.length };
  });
}

async function regroupReopened(opened, windowId) {
  const byGroup = new Map();
  for (const { entry, tabId } of opened) {
    if (entry.groupName === null) continue;
    const key = `${entry.batchId}|${entry.groupName}|${entry.groupColor}`;
    if (!byGroup.has(key)) byGroup.set(key, { entry, tabIds: [] });
    byGroup.get(key).tabIds.push(tabId);
  }
  for (const { entry, tabIds } of byGroup.values()) {
    const groupId = await chrome.tabs.group({ tabIds, createProperties: { windowId } });
    await chrome.tabGroups.update(groupId, {
      title: entry.groupName, ...(entry.groupColor && { color: entry.groupColor }),
    });
  }
}

// entryIds null clears the whole archive (E03-R6).
function deleteArchiveEntries(entryIds) {
  return withArchive(async () => {
    const archive = await readArchive();
    const next = entryIds === null ? [] : removeFromArchive(archive, entryIds);
    await chrome.storage.local.set({ [STORAGE_KEYS.archive]: next });
    return { deleted: archive.length - next.length };
  });
}

// E03-R3: the icon shows how many tabs the digest would clean up, at most
// once per period (weekly by default), until the user opens the digest. No
// system notifications.
async function updateDigestBadge() {
  let text = "";
  if (await isCollectionAllowed()) {
    const [local, session, tabs] = await Promise.all([
      chrome.storage.local.get([STORAGE_KEYS.staleDays, STORAGE_KEYS.digestFrequency, STORAGE_KEYS.digestSeenAt]),
      chrome.storage.session.get(STORAGE_KEYS.restoredAges),
      chrome.tabs.query({ windowType: "normal" }),
    ]);
    const now = Date.now();
    if (isDigestDue({ frequency: local[STORAGE_KEYS.digestFrequency], seenAt: local[STORAGE_KEYS.digestSeenAt], now })) {
      const digest = buildDigest(tabs, {
        staleDays: resolveStaleDays(local[STORAGE_KEYS.staleDays]),
        now,
        restoredAges: session[STORAGE_KEYS.restoredAges] ?? {},
      });
      text = badgeText(digest.count);
    }
  }
  await chrome.action.setBadgeBackgroundColor({ color: "#7f77dd" });
  await chrome.action.setBadgeText({ text });
}

chrome.storage.onChanged.addListener((changes, area) => {
  const watched = [STORAGE_KEYS.consent, STORAGE_KEYS.staleDays, STORAGE_KEYS.digestFrequency, STORAGE_KEYS.digestSeenAt];
  if (area === "local" && watched.some(key => key in changes)) updateDigestBadge();
});

// ─── Task grouping (E01 prototype) ────────────────────────────────────────────
// Off by default, behind "Auto-group by task (experimental)" in the settings.
//
// Every handler goes through one queue. A job reads the state, may call
// Chrome, and writes the state back before the next job starts, so two tabs
// opened in the same instant cannot both decide to create a group. The queue
// is also the only writer of the stats.
//
// Tabs and groups are re-read from Chrome inside the job instead of taken from
// the event. Events wait in the queue behind Tabby's own changes, so by the
// time they run their payload can be older than what Tabby just did: the
// "group created, no title yet" event would otherwise read as the user
// clearing the title Tabby has just set.

let autoGroupEnabled = false;
const autoGroupLoaded = chrome.storage.local.get(STORAGE_KEYS.autoGroupEnabled)
  .then(store => { autoGroupEnabled = store[STORAGE_KEYS.autoGroupEnabled] === true; });

async function isAutoGroupActive() {
  await autoGroupLoaded;
  return autoGroupEnabled && (await isCollectionAllowed());
}

let taskQueue = Promise.resolve();

// job(state, stats) resolves to { state?, stats? } with whatever changed.
function runTaskJob(job) {
  const run = taskQueue.then(async () => {
    if (!(await isAutoGroupActive())) return;
    const [sessionStore, localStore] = await Promise.all([
      chrome.storage.session.get(STORAGE_KEYS.taskState),
      chrome.storage.local.get(STORAGE_KEYS.taskGroupStats),
    ]);
    const state = sessionStore[STORAGE_KEYS.taskState] ?? emptyTaskState();
    const storedStats = localStore[STORAGE_KEYS.taskGroupStats];
    const stats = storedStats ?? emptyTaskGroupStats(Date.now());

    const result = (await job(state, stats)) ?? {};

    // The toggle or consent may have changed while the job waited on Chrome.
    if (!(await isAutoGroupActive())) return;
    const writes = [];
    if (result.state && result.state !== state) {
      writes.push(chrome.storage.session.set({ [STORAGE_KEYS.taskState]: result.state }));
    }
    if (result.stats && (result.stats !== stats || !storedStats)) {
      writes.push(chrome.storage.local.set({ [STORAGE_KEYS.taskGroupStats]: result.stats }));
    }
    await Promise.all(writes);
  });
  taskQueue = run.catch(err => console.error("task grouping error:", err));
  return run;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !(STORAGE_KEYS.autoGroupEnabled in changes)) return;
  autoGroupEnabled = changes[STORAGE_KEYS.autoGroupEnabled].newValue === true;

  if (autoGroupEnabled) {
    // Starts the stats clock the first time the prototype is switched on.
    runTaskJob((state, stats) => ({ stats }));
  } else {
    // Lineage gathered before switching off would be stale if it came back on.
    // Groups Tabby already made stay as they are: they are the user's now.
    taskQueue = taskQueue
      .then(() => chrome.storage.session.remove(STORAGE_KEYS.taskState))
      .catch(err => console.error("task grouping error:", err));
  }
});

// Undoing a task group: the tabs are marked as pulled out first, in the same
// job, so a tab opened from them a moment later cannot regroup them before
// the mark lands. With auto-grouping off there is nothing to mark.
async function ungroupTaskTabs(tabIds) {
  let ungrouped = false;
  await runTaskJob(async state => {
    const next = structuredClone(state);
    for (const id of tabIds) next.pulledOut[id] = true;
    await chrome.tabs.ungroup(tabIds);
    ungrouped = true;
    return { state: next };
  });
  if (!ungrouped) await chrome.tabs.ungroup(tabIds);
}

function countCorrections(stats, corrections) {
  if (corrections.length === 0) return stats;
  return addToStats(stats, Object.fromEntries(corrections.map(c => [c, 1])));
}

// Runs once per tab, when it first has a web URL.
async function evaluateTab(tabId, state, stats) {
  const entry = state.lineage[tabId];
  if (!entry || entry.evaluated) return { state, stats };

  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return { state: forgetTab(state, tabId), stats };

  let next = markEvaluated(state, tabId);
  // Chrome puts a tab opened from a grouped tab straight into that group, with
  // no groupId change event to tell Tabby. Count it as a member here.
  next = recordMembershipChange(next, tab, false).state;

  const windowTabs = await chrome.tabs.query({ windowId: tab.windowId });
  const action = planTaskGrouping({ tabId, windowTabs, state: next, now: Date.now() });

  try {
    if (action.type === "join") {
      await chrome.tabs.group({ groupId: action.groupId, tabIds: action.tabIds });
      for (const id of action.tabIds) {
        next = recordMembershipChange(next, { id, groupId: action.groupId }, false).state;
      }
      await logAction({ kind: "group", source: "task", groups: [{
        groupId: action.groupId, title: next.groups[action.groupId].title, created: false, tabIds: action.tabIds,
      }] });
      return { state: next, stats: addToStats(stats, { joined: 1 }) };
    }
    if (action.type === "create") {
      const groupId = await chrome.tabs.group({ tabIds: action.tabIds, createProperties: { windowId: tab.windowId } });
      next = recordTaskGroup(next, groupId, action.title, action.tabIds, Date.now());
      const group = await chrome.tabGroups.update(groupId, { title: action.title });
      next = recordGroupApplied(next, groupId, group);
      await logAction({ kind: "group", source: "task", groups: [{
        groupId, title: action.title, created: true, tabIds: action.tabIds,
      }] });
      return { state: next, stats: addToStats(stats, { created: 1 }) };
    }
  } catch (err) {
    // A tab closed or dragged to another window mid-way. Keep what was
    // recorded; the next tab event plans again from live state.
    console.warn("task grouping skipped:", err);
  }
  return { state: next, stats };
}

async function trackMembership(tabId, state, stats) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return {};
  const before = state.memberOf[tabId];
  if (before === undefined && !state.groups[tab.groupId]) return {};

  const previousGroupStillExists = before !== undefined && before !== tab.groupId &&
    await chrome.tabGroups.get(before).then(() => true, () => false);
  const { state: next, correction } = recordMembershipChange(state, tab, previousGroupStillExists);
  return { state: next, stats: correction ? addToStats(stats, { [correction]: 1 }) : stats };
}

async function trackGroupChange(groupId, state, stats) {
  if (!state.groups[groupId]) return {};
  const group = await chrome.tabGroups.get(groupId).catch(() => null);
  if (!group) return {};
  const { state: next, corrections } = recordGroupChange(state, group);
  return { state: next, stats: countCorrections(stats, corrections) };
}

async function trackGroupRemoved(groupId, state, stats) {
  if (!state.groups[groupId]) return {};
  const memberIds = Object.entries(state.memberOf)
    .filter(([, gid]) => gid === groupId)
    .map(([tabId]) => Number(tabId));
  const open = await Promise.all(memberIds.map(id => chrome.tabs.get(id).then(() => true, () => false)));
  const { state: next, outcome } = recordGroupRemoved(state, groupId, open.filter(Boolean).length, Date.now());
  return { state: next, stats: outcome ? addToStats(stats, { [outcome]: 1 }) : stats };
}

// From the alarm: settles groups that lasted long enough and samples how much
// of the browser sits in groups (OKR-4).
function runTaskGroupingCheck() {
  return runTaskJob(async (state, stats) => {
    const [groups, tabs] = await Promise.all([
      chrome.tabGroups.query({}),
      chrome.tabs.query({ windowType: "normal" }),
    ]);
    const { state: next, kept } = settleKeptGroups(state, groups.map(g => g.id), Date.now());
    const share = groupedShare(tabs);
    const sample = share === null ? {} : { shareSamples: 1, shareSum: share };
    return { state: next, stats: addToStats(stats, { kept, ...sample }) };
  });
}

chrome.tabs.onCreated.addListener(tab => {
  runTaskJob(async (state, stats) => {
    const next = recordTabCreated(state, tab, Date.now());
    if (!isWebUrl(tab.pendingUrl || tab.url)) return { state: next };
    return evaluateTab(tab.id, next, stats);
  });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (isWebUrl(changeInfo.url)) runTaskJob((state, stats) => evaluateTab(tabId, state, stats));
  if ("groupId" in changeInfo) runTaskJob((state, stats) => trackMembership(tabId, state, stats));
});

chrome.tabs.onRemoved.addListener(tabId => {
  runTaskJob(state => ({ state: forgetTab(state, tabId) }));
});

chrome.tabGroups.onUpdated.addListener(group => {
  runTaskJob((state, stats) => trackGroupChange(group.id, state, stats));
});

chrome.tabGroups.onRemoved.addListener(group => {
  runTaskJob((state, stats) => trackGroupRemoved(group.id, state, stats));
});
