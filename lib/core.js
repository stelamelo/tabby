/**
 * lib/core.js
 * Pure logic shared by the popup, the service worker and the tests.
 * Nothing in here may touch the chrome.* APIs or the DOM, so it runs as is
 * under Node.
 */

// ─── URLs and domains ─────────────────────────────────────────────────────────

// Two-part TLDs that need 3 hostname segments for the root domain,
// e.g. "amazon.com.au" stays "amazon.com.au", not "com.au".
const MULTI_PART_TLDS = new Set([
  "com.au", "com.br", "com.ar", "com.mx", "com.co", "com.pe",
  "com.sg", "com.hk", "com.ph", "com.my", "com.tw",
  "co.uk", "co.nz", "co.in", "co.za", "co.jp", "co.ke",
  "org.uk", "net.au", "net.nz",
]);

export function getRootDomain(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    const parts = u.hostname.split(".");
    if (parts.length <= 2) return u.hostname;
    const sld = parts.slice(-2).join(".");
    return MULTI_PART_TLDS.has(sld) ? parts.slice(-3).join(".") : parts.slice(-2).join(".");
  } catch {
    return null;
  }
}

export function isWebUrl(url) {
  return /^https?:/.test(url || "");
}

// Hostname plus path for display, without "www." and without a bare "/".
export function formatUrl(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, "");
    const path = u.pathname === "/" ? "" : u.pathname;
    return host + path;
  } catch {
    return url;
  }
}

// ─── Display ──────────────────────────────────────────────────────────────────

export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function displayName(groupTitle) {
  if (!groupTitle) return "";
  const base = groupTitle.split(".")[0];
  return base.charAt(0).toUpperCase() + base.slice(1);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
                "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

// Snapshot age for the restore bar. Recent saves read as minutes; older ones
// name the calendar day in local time ("today", "yesterday", or a date), so a
// snapshot from last week never reads as "today". Month names are fixed in
// English to match the rest of the UI.
export function formatSessionTime(savedAt, now = Date.now()) {
  const diffMin = Math.floor((now - savedAt) / 60_000);

  if (diffMin < 1)  return "Saved just now";
  if (diffMin < 60) return `Saved ${diffMin} minute${diffMin !== 1 ? "s" : ""} ago`;

  const saved = new Date(savedAt);
  const today = new Date(now);
  const time  = `${String(saved.getHours()).padStart(2, "0")}:${String(saved.getMinutes()).padStart(2, "0")}`;

  // Calendar arithmetic through Date, not 24h steps, so DST days stay right.
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1).getTime();
  const savedDay  = startOfDay(saved);

  if (savedDay === startOfDay(today)) return `Saved today at ${time}`;
  if (savedDay === yesterday)         return `Saved yesterday at ${time}`;

  const year = saved.getFullYear() === today.getFullYear() ? "" : ` ${saved.getFullYear()}`;
  return `Saved on ${saved.getDate()} ${MONTHS[saved.getMonth()]}${year} at ${time}`;
}

// ─── Hibernation ──────────────────────────────────────────────────────────────

// Tabs Tabby may put to sleep on its own, whether from the timer or from
// "Hibernate inactive". Audible tabs are excluded so music or a call keeps
// playing. The per-tab sleep button is an explicit choice and skips this.
export function isSleepCandidate(tab) {
  return !tab.active && !tab.pinned && !tab.discarded && !tab.audible;
}

// Sleep candidates last accessed before the cutoff. Tabs with no recorded
// access fall back to tab.lastAccessed (Chrome 121+); tabs with neither are
// left alone, since there is no evidence they are idle.
export function getHibernatableTabs(tabs, accessTimes, cutoff) {
  return tabs.filter(tab => {
    if (!isSleepCandidate(tab)) return false;
    const accessedAt = accessTimes[tab.id] ?? tab.lastAccessed ?? null;
    return accessedAt !== null && accessedAt <= cutoff;
  });
}

// ─── Grouping ─────────────────────────────────────────────────────────────────

const TAB_GROUP_ID_NONE = -1;

// Tabby only touches groups it created, and only while they still carry the
// domain title Tabby gave them. A group the user renamed is theirs from then
// on. ownedGroupTitles maps group ID to the title Tabby set when creating it.
// Returns domain -> group ID for the owned groups among `groups`.
export function findOwnedDomainGroups(groups, ownedGroupTitles) {
  const byDomain = new Map();
  for (const group of groups) {
    const domain = ownedGroupTitles[group.id];
    if (domain !== undefined && group.title === domain) byDomain.set(domain, group.id);
  }
  return byDomain;
}

// Decides what "Group tabs" does in one window. Only ungrouped tabs and tabs
// in a group Tabby owns may move: user groups, titled or not, are never
// touched. Pinned tabs, New Tab pages and non-web URLs never move either.
//   addTo:  tabs joining an owned group that already exists for their domain
//   create: new groups to create, only when 2+ movable tabs share a domain
export function planDomainGrouping(tabs, ownedDomainGroups) {
  const ownedIds = new Set(ownedDomainGroups.values());
  const byDomain = new Map();

  for (const tab of tabs) {
    if (tab.pinned) continue;
    if (tab.url === "chrome://newtab/" || tab.title === "New Tab") continue;
    if (tab.groupId !== TAB_GROUP_ID_NONE && !ownedIds.has(tab.groupId)) continue;
    const domain = getRootDomain(tab.url);
    if (!domain) continue;
    if (tab.groupId === ownedDomainGroups.get(domain)) continue;
    if (!byDomain.has(domain)) byDomain.set(domain, []);
    byDomain.get(domain).push(tab.id);
  }

  const addTo = [];
  const create = [];
  for (const [domain, tabIds] of byDomain) {
    const groupId = ownedDomainGroups.get(domain);
    if (groupId !== undefined) addTo.push({ groupId, tabIds });
    else if (tabIds.length >= 2) create.push({ domain, tabIds });
  }
  return { addTo, create };
}

// ─── Sessions ─────────────────────────────────────────────────────────────────

// meta.id identifies the snapshot; meta.sessionId the browser session it was
// taken in (a random ID per Chrome start, see background.js).
export function buildSessionPayload(windows, groups, now, meta = {}) {
  return {
    ...meta,
    savedAt: now,
    windows: windows.map(w => ({
      id: w.id,
      tabs: w.tabs.map(t => ({
        url: t.url,
        title: t.title,
        pinned: t.pinned,
        groupId: t.groupId,
      })),
    })),
    groups: groups.map(g => ({
      id: g.id,
      name: g.title,
      color: g.color,
      collapsed: Boolean(g.collapsed),
      windowId: g.windowId,
    })),
  };
}

export function summarizeSnapshot(snapshot) {
  return {
    windows: snapshot.windows.length,
    tabs: snapshot.windows.reduce((n, w) => n + w.tabs.length, 0),
    groups: snapshot.groups.length,
  };
}

// "3 windows, 61 tabs, 7 groups"; a single window and empty counts are left
// out to keep the line short.
export function describeSnapshot({ windows, tabs, groups }) {
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  return [
    windows > 1 ? plural(windows, "window") : null,
    plural(tabs, "tab"),
    groups > 0 ? plural(groups, "group") : null,
  ].filter(Boolean).join(", ");
}

// What restoring a snapshot does, window by window. Windows stay separate and
// keep their tab order. Only http(s) URLs can be reopened by an extension, so
// chrome://, file:// and empty tabs are returned in `skipped` for the user to
// see instead of disappearing. Pinned tabs cannot be in a group, so they lose
// theirs. Windows left with no restorable tab are not recreated.
export function planRestore(snapshot) {
  const groupsById = new Map(snapshot.groups.map(g => [g.id, g]));
  const windows = [];
  const skipped = [];

  for (const win of snapshot.windows) {
    const tabs = [];
    for (const tab of win.tabs) {
      if (!isWebUrl(tab.url)) {
        skipped.push({ url: tab.url || "", title: tab.title || "" });
        continue;
      }
      const group = !tab.pinned && groupsById.get(tab.groupId);
      tabs.push({ url: tab.url, pinned: Boolean(tab.pinned), groupId: group ? group.id : TAB_GROUP_ID_NONE });
    }
    if (tabs.length === 0) continue;

    const groupIds = [...new Set(tabs.map(t => t.groupId))].filter(id => id !== TAB_GROUP_ID_NONE);
    const groups = groupIds.map(id => {
      const g = groupsById.get(id);
      return { id, name: g.name || "", color: g.color, collapsed: Boolean(g.collapsed) };
    });
    windows.push({ tabs, groups });
  }

  return { windows, skipped };
}

// ─── Snapshot history ─────────────────────────────────────────────────────────

export const SNAPSHOT_RETENTION = {
  recent: 20,   // newest snapshots, whatever their age
  sessions: 5,  // the last snapshot of each of the latest browser sessions
  days: 7,      // the last snapshot of each calendar day, today included
};

// Chrome restores tabs and fires a burst of events right after it starts.
// Snapshots taken in that window are usually a partial copy of the previous
// session, so none are written until it passes.
export const STARTUP_WARMUP_MS = 60_000;

// QB-3: everything Tabby stores stays under 8 MB of the 10 MB storage.local
// quota. Snapshots are by far the largest part.
export const SNAPSHOT_BUDGET_BYTES = 7 * 1024 * 1024;

// Tabs and groups without titles: page titles change constantly (unread
// counters, timers), and a new history entry for each would bury real ones.
function snapshotStructureKey(snapshot) {
  return JSON.stringify({
    windows: snapshot.windows.map(w => w.tabs.map(t => [t.url, t.pinned, t.groupId])),
    groups: snapshot.groups.map(g => [g.id, g.name, g.color]),
  });
}

// Adds a snapshot to the history (newest first). When nothing but titles
// changed since the newest snapshot of the same browser session, that entry is
// refreshed in place instead of adding one. A snapshot from an earlier browser
// session is never refreshed: it is what the user may want to go back to.
export function recordSnapshot(snapshots, snapshot) {
  const [newest, ...older] = snapshots;
  if (newest && newest.sessionId === snapshot.sessionId &&
      snapshotStructureKey(newest) === snapshotStructureKey(snapshot)) {
    return [{ ...snapshot, id: newest.id }, ...older];
  }
  return [snapshot, ...snapshots];
}

// Drops what the retention rules do not keep. Newest-first input and output.
export function pruneSnapshots(snapshots, now, retention = SNAPSHOT_RETENTION) {
  const keep = new Set(snapshots.slice(0, retention.recent).map(s => s.id));

  const sessionsSeen = new Set();
  for (const s of snapshots) {
    if (sessionsSeen.has(s.sessionId)) continue;
    sessionsSeen.add(s.sessionId);
    if (sessionsSeen.size > retention.sessions) break;
    keep.add(s.id); // first seen is the newest of that session
  }

  const today = new Date(now);
  const oldestDay = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (retention.days - 1)).getTime();
  const daysSeen = new Set();
  for (const s of snapshots) {
    const day = startOfDay(new Date(s.savedAt));
    if (day < oldestDay || daysSeen.has(day)) continue;
    daysSeen.add(day);
    keep.add(s.id);
  }

  return snapshots.filter(s => keep.has(s.id));
}

// Last line of defence for the storage budget: drops the oldest snapshots
// until the history fits, always keeping the newest one.
export function fitSnapshotsToBudget(snapshots, maxBytes = SNAPSHOT_BUDGET_BYTES) {
  const sizeOf = list => new TextEncoder().encode(JSON.stringify(list)).length;
  let fitted = snapshots;
  while (fitted.length > 1 && sizeOf(fitted) > maxBytes) fitted = fitted.slice(0, -1);
  return fitted;
}

// The snapshot to offer for "restore previous session": the newest one taken
// in an earlier browser session. Snapshots from the current session mostly
// mirror the tabs already open.
export function findPreviousSessionSnapshot(snapshots, currentSessionId) {
  return snapshots.find(s => s.sessionId !== currentSessionId) ?? null;
}

// Converts the single lastSession slot of versions up to 0.1.0 into a history.
export function migrateLegacySession(lastSession) {
  if (!lastSession) return [];
  return [{ ...lastSession, id: `legacy-${lastSession.savedAt}`, sessionId: "legacy" }];
}

// ─── Storage keys ─────────────────────────────────────────────────────────────

export const STORAGE_KEYS = {
  // storage.local (on disk)
  consent:            "consent",
  onboardingComplete: "onboardingComplete",
  hibernateAfterMs:   "settings.hibernateAfterMs",
  snapshots:          "snapshots",
  lastSession:        "lastSession", // up to 0.1.0, migrated into snapshots
  // storage.session (memory only, cleared when the browser closes)
  accessTimes:        "tabAccessTimes",
  tabbyDiscarded:     "tabbyDiscarded",
  ownedGroups:        "tabbyOwnedGroups",
  browserSession:     "browserSession",
  lastRestored:       "lastRestoredSnapshotId",
};

// Everything Tabby collects about the user's browsing, removed when consent is
// declined or withdrawn. The consent and onboarding flags stay: they record the
// user's choice, not their browsing.
export const COLLECTED_LOCAL_KEYS = [
  STORAGE_KEYS.hibernateAfterMs, STORAGE_KEYS.snapshots, STORAGE_KEYS.lastSession,
];
export const COLLECTED_SESSION_KEYS = [
  STORAGE_KEYS.accessTimes, STORAGE_KEYS.tabbyDiscarded, STORAGE_KEYS.ownedGroups,
  STORAGE_KEYS.browserSession, STORAGE_KEYS.lastRestored,
];

// ─── Consent ──────────────────────────────────────────────────────────────────

// Bump when the disclosure changes in substance, so everyone is asked again.
export const CONSENT_VERSION = 1;

export function hasConsent(consent) {
  return consent?.status === "granted" && consent.version === CONSENT_VERSION;
}

// A decline of the current disclosure is respected: the popup offers a way back
// in, but does not ask again on every open.
export function needsConsentDecision(consent) {
  return consent?.version !== CONSENT_VERSION;
}

// ─── Settings ─────────────────────────────────────────────────────────────────

export const DEFAULT_HIBERNATE_AFTER_MS = 30 * 60 * 1000;

export const HIBERNATE_OPTIONS = [
  { label: "Never",      ms: 0 },
  { label: "15 minutes", ms: 15 * 60 * 1000 },
  { label: "30 minutes", ms: 30 * 60 * 1000 },
  { label: "1 hour",     ms: 60 * 60 * 1000 },
  { label: "2 hours",    ms: 120 * 60 * 1000 },
];

// The stored threshold, or the default when nothing valid is stored. 0 means
// auto-sleep is off.
export function resolveHibernateAfterMs(stored) {
  return HIBERNATE_OPTIONS.some(option => option.ms === stored) ? stored : DEFAULT_HIBERNATE_AFTER_MS;
}

// ─── Stats ────────────────────────────────────────────────────────────────────

// Splits sleeping tabs by who put them to sleep. tabbyDiscarded holds the IDs
// of tabs Tabby discarded (keys of an object, so strings). Any other discarded
// tab was put to sleep by Chrome, for example by Memory Saver.
export function countTabs(tabs, tabbyDiscarded) {
  const asleep = tabs.filter(tab => tab.discarded);
  const asleepByTabby = asleep.filter(tab => tabbyDiscarded[tab.id]).length;
  return {
    open: tabs.length,
    asleep: asleep.length,
    asleepByTabby,
    asleepByChrome: asleep.length - asleepByTabby,
  };
}
