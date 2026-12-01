/**
 * tests/unit.test.js: zero-dependency unit tests for Tabby core logic.
 * Run with: npm test
 */

import {
  CONSENT_VERSION,
  DEFAULT_HIBERNATE_AFTER_MS,
  buildSessionPayload,
  countTabs,
  describeSnapshot,
  findPreviousSessionSnapshot,
  fitSnapshotsToBudget,
  hasConsent,
  needsConsentDecision,
  resolveHibernateAfterMs,
  displayName,
  escapeHtml,
  findOwnedDomainGroups,
  formatSessionTime,
  formatUrl,
  getHibernatableTabs,
  getRootDomain,
  migrateLegacySession,
  planDomainGrouping,
  planRestore,
  pruneSnapshots,
  recordSnapshot,
  summarizeSnapshot,
  COLLECTED_LOCAL_KEYS,
  COLLECTED_SESSION_KEYS,
  STORAGE_KEYS,
  TASK_GROUP_RULES,
  addToStats,
  emptyTaskGroupStats,
  emptyTaskState,
  forgetTab,
  groupedShare,
  isTaskCandidate,
  markEvaluated,
  planTaskGrouping,
  recordGroupApplied,
  recordGroupChange,
  recordGroupRemoved,
  recordMembershipChange,
  recordTabCreated,
  recordTaskGroup,
  settleKeptGroups,
  summarizeTaskGroupStats,
  taskGroupTitle,
  UNDO_LOG_LIMIT,
  describeAction,
  formatActionTime,
  isEmptyUndoPlan,
  isValidAction,
  markActionUndone,
  planUndo,
  recordAction,
  ARCHIVE_LIMITS,
  DEFAULT_STALE_DAYS,
  addToArchive,
  archivedGroupOf,
  badgeText,
  buildArchiveEntries,
  buildDigest,
  confirmArchived,
  effectiveLastAccessed,
  findDuplicates,
  isDigestDue,
  normalizeUrlForDuplicates,
  removeFromArchive,
  resolveDigestFrequency,
  resolveStaleDays,
  searchArchive,
} from "../lib/core.js";

// ─── Test runner ──────────────────────────────────────────────────────────────

let passed = 0, failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    failed++;
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message || "Assertion failed");
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(message || `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function assertNull(actual, message) {
  if (actual !== null) throw new Error(message || `Expected null, got ${JSON.stringify(actual)}`);
}

// ─── getRootDomain ────────────────────────────────────────────────────────────

console.log("\ngetRootDomain");

test("bare domain returns itself", () => {
  assertEqual(getRootDomain("https://google.com"), "google.com");
});

test("www. is stripped", () => {
  assertEqual(getRootDomain("https://www.google.com"), "google.com");
});

test("subdomain is stripped", () => {
  assertEqual(getRootDomain("https://mail.google.com"), "google.com");
});

test("deep subdomain is stripped", () => {
  assertEqual(getRootDomain("https://a.b.c.google.com"), "google.com");
});

test("country TLD com.au preserved: amazon.com.au", () => {
  assertEqual(getRootDomain("https://www.amazon.com.au"), "amazon.com.au");
});

test("country TLD co.uk preserved: bbc.co.uk", () => {
  assertEqual(getRootDomain("https://bbc.co.uk"), "bbc.co.uk");
});

test("subdomain + country TLD: shop.amazon.co.uk", () => {
  assertEqual(getRootDomain("https://shop.amazon.co.uk"), "amazon.co.uk");
});

test("chrome:// returns null", () => {
  assertNull(getRootDomain("chrome://newtab/"));
});

test("ftp:// returns null", () => {
  assertNull(getRootDomain("ftp://example.com"));
});

test("invalid URL returns null", () => {
  assertNull(getRootDomain("not a url"));
});

test("http scheme works", () => {
  assertEqual(getRootDomain("http://example.com/path"), "example.com");
});

// ─── formatSessionTime ────────────────────────────────────────────────────────

console.log("\nformatSessionTime");

test("under 1 minute → 'Saved just now'", () => {
  const savedAt = Date.now() - 30_000;
  assertEqual(formatSessionTime(savedAt), "Saved just now");
});

test("exactly 1 minute → singular", () => {
  const savedAt = Date.now() - 60_000;
  assertEqual(formatSessionTime(savedAt), "Saved 1 minute ago");
});

test("5 minutes → plural", () => {
  const savedAt = Date.now() - 5 * 60_000;
  assertEqual(formatSessionTime(savedAt), "Saved 5 minutes ago");
});

test("59 minutes → still uses minutes", () => {
  const savedAt = Date.now() - 59 * 60_000;
  assertEqual(formatSessionTime(savedAt), "Saved 59 minutes ago");
});

test("over an hour ago on the same day names today", () => {
  const now = new Date(2026, 10, 30, 15, 0).getTime();
  const savedAt = new Date(2026, 10, 30, 13, 30).getTime();
  assertEqual(formatSessionTime(savedAt, now), "Saved today at 13:30");
});

test("a save from before midnight reads as yesterday, not today", () => {
  const now = new Date(2026, 10, 30, 0, 30).getTime();
  const savedAt = new Date(2026, 10, 29, 23, 0).getTime();
  assertEqual(formatSessionTime(savedAt, now), "Saved yesterday at 23:00");
});

test("an older save in the same year shows day and month", () => {
  const now = new Date(2026, 10, 30, 15, 0).getTime();
  const savedAt = new Date(2026, 10, 27, 9, 5).getTime();
  assertEqual(formatSessionTime(savedAt, now), "Saved on 27 Nov at 09:05");
});

test("a save from a previous year includes the year", () => {
  const now = new Date(2026, 0, 3, 15, 0).getTime();
  const savedAt = new Date(2025, 11, 30, 9, 5).getTime();
  assertEqual(formatSessionTime(savedAt, now), "Saved on 30 Dec 2025 at 09:05");
});

test("yesterday is a calendar day, not 24 hours: 1 Jan reads 31 Dec as yesterday", () => {
  const now = new Date(2026, 0, 1, 10, 0).getTime();
  const savedAt = new Date(2025, 11, 31, 8, 0).getTime();
  assertEqual(formatSessionTime(savedAt, now), "Saved yesterday at 08:00");
});

// ─── displayName ─────────────────────────────────────────────────────────────

console.log("\ndisplayName");

test("strips TLD and capitalises", () => {
  assertEqual(displayName("google.com"), "Google");
});

test("strips multi-part TLD", () => {
  assertEqual(displayName("amazon.co.uk"), "Amazon");
});

test("single word capitalised", () => {
  assertEqual(displayName("github"), "Github");
});

test("empty string returns empty string", () => {
  assertEqual(displayName(""), "");
});

test("null returns empty string", () => {
  assertEqual(displayName(null), "");
});

test("undefined returns empty string", () => {
  assertEqual(displayName(undefined), "");
});

// ─── escapeHtml ───────────────────────────────────────────────────────────────

console.log("\nescapeHtml");

test("escapes <", () => {
  assertEqual(escapeHtml("<div>"), "&lt;div&gt;");
});

test("escapes &", () => {
  assertEqual(escapeHtml("a & b"), "a &amp; b");
});

test("escapes quotes", () => {
  assertEqual(escapeHtml('say "hi"'), "say &quot;hi&quot;");
});

test("no-op on safe string", () => {
  assertEqual(escapeHtml("hello world"), "hello world");
});

test("coerces non-strings", () => {
  assertEqual(escapeHtml(42), "42");
});

// ─── formatUrl ───────────────────────────────────────────────────────────────

console.log("\nformatUrl");

test("strips www and trailing slash", () => {
  assertEqual(formatUrl("https://www.google.com/"), "google.com");
});

test("preserves path", () => {
  assertEqual(formatUrl("https://github.com/user/repo"), "github.com/user/repo");
});

test("strips www with path", () => {
  assertEqual(formatUrl("https://www.example.com/about"), "example.com/about");
});

test("returns raw string on invalid URL", () => {
  assertEqual(formatUrl("not a url"), "not a url");
});

// ─── groupTabsByDomain (planning) ────────────────────────────────────────────

console.log("\ngroupTabsByDomain: planning");

const NO_GROUP = -1;
const noOwnedGroups = new Map();
const tab = (id, url, extra = {}) =>
  ({ id, url, title: "Page", pinned: false, groupId: NO_GROUP, ...extra });

test("two loose tabs on the same root domain get a new group", () => {
  const plan = planDomainGrouping(
    [tab(1, "https://google.com/search"), tab(2, "https://google.com/maps")],
    noOwnedGroups
  );
  assertEqual(JSON.stringify(plan.create), JSON.stringify([{ domain: "google.com", tabIds: [1, 2] }]));
  assertEqual(plan.addTo.length, 0);
});

test("www. and subdomains land in the same new group", () => {
  const plan = planDomainGrouping(
    [tab(1, "https://www.google.com/"), tab(2, "https://mail.google.com/"), tab(3, "https://drive.google.com/")],
    noOwnedGroups
  );
  assertEqual(plan.create.length, 1);
  assertEqual(plan.create[0].tabIds.length, 3);
});

test("a single loose tab does not get a group of its own", () => {
  const plan = planDomainGrouping([tab(1, "https://unique.com/")], noOwnedGroups);
  assertEqual(plan.create.length, 0);
  assertEqual(plan.addTo.length, 0);
});

test("a single loose tab joins the Tabby group that already exists for its domain", () => {
  const plan = planDomainGrouping([tab(1, "https://google.com/")], new Map([["google.com", 99]]));
  assertEqual(JSON.stringify(plan.addTo), JSON.stringify([{ groupId: 99, tabIds: [1] }]));
  assertEqual(plan.create.length, 0);
});

test("a tab already in its domain's Tabby group stays put", () => {
  const plan = planDomainGrouping(
    [tab(1, "https://google.com/", { groupId: 99 }), tab(2, "https://google.com/")],
    new Map([["google.com", 99]])
  );
  assertEqual(JSON.stringify(plan.addTo), JSON.stringify([{ groupId: 99, tabIds: [2] }]));
});

test("a tab in a Tabby group for another domain moves to its own domain's group", () => {
  const owned = new Map([["google.com", 99], ["github.com", 98]]);
  const plan = planDomainGrouping([tab(1, "https://github.com/", { groupId: 99 })], owned);
  assertEqual(JSON.stringify(plan.addTo), JSON.stringify([{ groupId: 98, tabIds: [1] }]));
});

test("tabs in a group the user made are never moved, even when the domains match", () => {
  const plan = planDomainGrouping(
    [tab(1, "https://google.com/", { groupId: 7 }), tab(2, "https://google.com/", { groupId: 7 })],
    noOwnedGroups
  );
  assertEqual(plan.create.length, 0);
  assertEqual(plan.addTo.length, 0);
});

test("a user group is not merged into the Tabby group for the same domain", () => {
  const plan = planDomainGrouping(
    [tab(1, "https://google.com/", { groupId: 7 })],
    new Map([["google.com", 99]])
  );
  assertEqual(plan.addTo.length, 0);
});

test("pinned tabs are never grouped", () => {
  const plan = planDomainGrouping(
    [tab(1, "https://google.com/", { pinned: true }), tab(2, "https://google.com/")],
    noOwnedGroups
  );
  assertEqual(plan.create.length, 0, "only one movable tab left, so no new group");
});

test("New Tab pages are never grouped, by URL or by title", () => {
  const plan = planDomainGrouping(
    [tab(1, "chrome://newtab/", { title: "New Tab" }), tab(2, "https://example.com/", { title: "New Tab" }),
     tab(3, "https://example.com/")],
    noOwnedGroups
  );
  assertEqual(plan.create.length, 0);
});

test("non-web URLs are never grouped", () => {
  const plan = planDomainGrouping(
    [tab(1, "chrome-extension://abc/options.html"), tab(2, "chrome-extension://abc/other.html"),
     tab(3, "file:///home/user/a.html"), tab(4, "file:///home/user/b.html")],
    noOwnedGroups
  );
  assertEqual(plan.create.length, 0);
});

console.log("\ngroupTabsByDomain: group ownership");

test("a group Tabby created and the user left alone is owned", () => {
  const owned = findOwnedDomainGroups([{ id: 99, title: "google.com" }], { 99: "google.com" });
  assertEqual(owned.get("google.com"), 99);
});

test("a group Tabby created but the user renamed is no longer owned", () => {
  const owned = findOwnedDomainGroups([{ id: 99, title: "Research" }], { 99: "google.com" });
  assertEqual(owned.size, 0);
});

test("a user group titled like a domain is not owned", () => {
  const owned = findOwnedDomainGroups([{ id: 7, title: "google.com" }], {});
  assertEqual(owned.size, 0);
});

// ─── runHibernationCheck (filter logic) ──────────────────────────────────────

console.log("\nrunHibernationCheck: filter logic");

const OLD  = Date.now() - 2 * 60 * 60 * 1000; // 2 hours ago, beyond threshold
const NEW  = Date.now() - 5 * 60 * 1000;       // 5 minutes ago, within threshold
const CUTOFF = Date.now() - 30 * 60 * 1000;    // 30-minute cutoff

test("active tab is skipped", () => {
  const tabs = [{ id: 1, active: true, pinned: false, discarded: false, audible: false }];
  assertEqual(getHibernatableTabs(tabs, { 1: OLD }, CUTOFF).length, 0);
});

test("pinned tab is skipped", () => {
  const tabs = [{ id: 1, active: false, pinned: true, discarded: false, audible: false }];
  assertEqual(getHibernatableTabs(tabs, { 1: OLD }, CUTOFF).length, 0);
});

test("already-discarded tab is skipped", () => {
  const tabs = [{ id: 1, active: false, pinned: false, discarded: true, audible: false }];
  assertEqual(getHibernatableTabs(tabs, { 1: OLD }, CUTOFF).length, 0);
});

test("audible tab is skipped", () => {
  const tabs = [{ id: 1, active: false, pinned: false, discarded: false, audible: true }];
  assertEqual(getHibernatableTabs(tabs, { 1: OLD }, CUTOFF).length, 0);
});

test("tab accessed within threshold is skipped", () => {
  const tabs = [{ id: 1, active: false, pinned: false, discarded: false, audible: false }];
  assertEqual(getHibernatableTabs(tabs, { 1: NEW }, CUTOFF).length, 0);
});

test("tab accessed before cutoff is hibernatable", () => {
  const tabs = [{ id: 1, active: false, pinned: false, discarded: false, audible: false }];
  assertEqual(getHibernatableTabs(tabs, { 1: OLD }, CUTOFF).length, 1);
});

test("tab with no access time and no lastAccessed is skipped", () => {
  const tabs = [{ id: 1, active: false, pinned: false, discarded: false, audible: false }];
  assertEqual(getHibernatableTabs(tabs, {}, CUTOFF).length, 0);
});

test("tab falls back to lastAccessed when no stored time", () => {
  const tabs = [{ id: 1, active: false, pinned: false, discarded: false, audible: false, lastAccessed: OLD }];
  assertEqual(getHibernatableTabs(tabs, {}, CUTOFF).length, 1);
});

test("mixed tabs: only eligible ones returned", () => {
  const tabs = [
    { id: 1, active: true,  pinned: false, discarded: false, audible: false }, // active → skip
    { id: 2, active: false, pinned: false, discarded: false, audible: false }, // old → hibernate
    { id: 3, active: false, pinned: false, discarded: false, audible: false }, // new → skip
    { id: 4, active: false, pinned: true,  discarded: false, audible: false }, // pinned → skip
  ];
  const times = { 1: OLD, 2: OLD, 3: NEW, 4: OLD };
  const result = getHibernatableTabs(tabs, times, CUTOFF);
  assertEqual(result.length, 1);
  assertEqual(result[0].id, 2);
});

// ─── saveSession (serialization) ─────────────────────────────────────────────

console.log("\nsaveSession: serialization");

const NOW = 1_700_000_000_000;

const sampleWindows = [
  {
    id: 1,
    tabs: [
      { url: "https://google.com", title: "Google", pinned: false, groupId: -1 },
      { url: "https://github.com", title: "GitHub", pinned: true,  groupId: 10 },
    ],
  },
];

const sampleGroups = [
  { id: 10, title: "Dev", color: "blue", windowId: 1 },
];

test("savedAt is set correctly", () => {
  const s = buildSessionPayload(sampleWindows, sampleGroups, NOW);
  assertEqual(s.savedAt, NOW);
});

test("windows shape is correct", () => {
  const s = buildSessionPayload(sampleWindows, sampleGroups, NOW);
  assertEqual(s.windows.length, 1);
  assertEqual(s.windows[0].id, 1);
  assertEqual(s.windows[0].tabs.length, 2);
});

test("tab fields serialized correctly", () => {
  const s = buildSessionPayload(sampleWindows, sampleGroups, NOW);
  const tab = s.windows[0].tabs[1];
  assertEqual(tab.url, "https://github.com");
  assertEqual(tab.title, "GitHub");
  assertEqual(tab.pinned, true);
  assertEqual(tab.groupId, 10);
});

test("groups shape is correct", () => {
  const s = buildSessionPayload(sampleWindows, sampleGroups, NOW);
  assertEqual(s.groups.length, 1);
  const g = s.groups[0];
  assertEqual(g.id, 10);
  assertEqual(g.name, "Dev");
  assertEqual(g.color, "blue");
  assertEqual(g.windowId, 1);
});

test("empty windows and groups produce minimal payload", () => {
  const s = buildSessionPayload([], [], NOW);
  assertEqual(s.windows.length, 0);
  assertEqual(s.groups.length, 0);
  assertEqual(s.savedAt, NOW);
});

// ─── Snapshot payload ────────────────────────────────────────────────────────

console.log("\nsnapshot payload");

test("snapshot carries its id and browser session id", () => {
  const s = buildSessionPayload(sampleWindows, sampleGroups, NOW, { id: "snap-1", sessionId: "browser-a" });
  assertEqual(s.id, "snap-1");
  assertEqual(s.sessionId, "browser-a");
});

test("a collapsed group is remembered as collapsed", () => {
  const s = buildSessionPayload(sampleWindows, [{ ...sampleGroups[0], collapsed: true }], NOW);
  assertEqual(s.groups[0].collapsed, true);
});

test("summary counts windows, tabs and groups", () => {
  const s = buildSessionPayload(sampleWindows, sampleGroups, NOW);
  assertEqual(JSON.stringify(summarizeSnapshot(s)), JSON.stringify({ windows: 1, tabs: 2, groups: 1 }));
});

test("description leaves out a single window and zero groups", () => {
  assertEqual(describeSnapshot({ windows: 1, tabs: 1, groups: 0 }), "1 tab");
  assertEqual(describeSnapshot({ windows: 3, tabs: 61, groups: 7 }), "3 windows, 61 tabs, 7 groups");
});

// ─── Restore planning ────────────────────────────────────────────────────────

console.log("\nrestore planning");

const snap = (windows, groups = []) => ({ id: "s", sessionId: "b", savedAt: NOW, windows, groups });
const t = (url, extra = {}) => ({ url, title: url, pinned: false, groupId: -1, ...extra });

test("each window is restored as its own window, in its original tab order", () => {
  const plan = planRestore(snap([
    { tabs: [t("https://a.com"), t("https://b.com")] },
    { tabs: [t("https://c.com")] },
  ]));
  assertEqual(plan.windows.length, 2);
  assertEqual(plan.windows[0].tabs.map(x => x.url).join(), "https://a.com,https://b.com");
  assertEqual(plan.windows[1].tabs.map(x => x.url).join(), "https://c.com");
});

test("pages an extension cannot open are listed as skipped, not dropped silently", () => {
  const plan = planRestore(snap([{ tabs: [
    t("https://a.com"), t("chrome://settings/"), t("file:///tmp/x.html"), t(""),
  ] }]));
  assertEqual(plan.windows[0].tabs.length, 1);
  assertEqual(plan.skipped.map(x => x.url).join(), "chrome://settings/,file:///tmp/x.html,");
});

test("a window with nothing restorable is not recreated", () => {
  const plan = planRestore(snap([{ tabs: [t("chrome://newtab/")] }, { tabs: [t("https://a.com")] }]));
  assertEqual(plan.windows.length, 1);
  assertEqual(plan.skipped.length, 1);
});

test("groups come back with their name, color and collapsed state", () => {
  const plan = planRestore(snap(
    [{ tabs: [t("https://a.com", { groupId: 10 }), t("https://b.com", { groupId: 10 }), t("https://c.com")] }],
    [{ id: 10, name: "Dev", color: "blue", collapsed: true, windowId: 1 }],
  ));
  assertEqual(JSON.stringify(plan.windows[0].groups),
    JSON.stringify([{ id: 10, name: "Dev", color: "blue", collapsed: true }]));
  assertEqual(plan.windows[0].tabs.map(x => x.groupId).join(), "10,10,-1");
});

test("pinned tabs stay pinned and lose their group, since Chrome cannot group pinned tabs", () => {
  const plan = planRestore(snap(
    [{ tabs: [t("https://a.com", { pinned: true, groupId: 10 })] }],
    [{ id: 10, name: "Dev", color: "blue" }],
  ));
  assertEqual(plan.windows[0].tabs[0].pinned, true);
  assertEqual(plan.windows[0].tabs[0].groupId, -1);
  assertEqual(plan.windows[0].groups.length, 0);
});

test("a tab pointing at a group missing from the snapshot is restored ungrouped", () => {
  const plan = planRestore(snap([{ tabs: [t("https://a.com", { groupId: 99 })] }]));
  assertEqual(plan.windows[0].tabs[0].groupId, -1);
});

// ─── Snapshot history ────────────────────────────────────────────────────────

console.log("\nsnapshot history");

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const entry = (id, savedAt, sessionId = "now", urls = [id]) =>
  ({ id, sessionId, savedAt, windows: [{ tabs: urls.map(u => t(`https://${u}.com`)) }], groups: [] });

test("a snapshot whose tabs changed is added on top of the history", () => {
  const history = recordSnapshot([entry("old", NOW - HOUR)], entry("new", NOW));
  assertEqual(history.map(s => s.id).join(), "new,old");
});

test("when only titles changed, the newest entry is refreshed instead of adding one", () => {
  const before = entry("a", NOW - 60_000, "now", ["x"]);
  const after = { ...entry("b", NOW, "now", ["x"]) };
  after.windows[0].tabs[0].title = "(3) Inbox";
  const history = recordSnapshot([before], after);
  assertEqual(history.length, 1);
  assertEqual(history[0].id, "a", "keeps its id");
  assertEqual(history[0].savedAt, NOW);
  assertEqual(history[0].windows[0].tabs[0].title, "(3) Inbox");
});

test("an identical snapshot from an earlier browser session is never overwritten", () => {
  const previous = entry("prev", NOW - HOUR, "yesterday", ["x"]);
  const history = recordSnapshot([previous], entry("cur", NOW, "now", ["x"]));
  assertEqual(history.map(s => s.id).join(), "cur,prev");
  assertEqual(history[1].savedAt, NOW - HOUR);
});

test("the newest 20 snapshots are kept", () => {
  const history = Array.from({ length: 25 }, (_, i) => entry(`s${i}`, NOW - i * 60_000));
  const kept = pruneSnapshots(history, NOW);
  assert(kept.length >= 20);
  assert(kept.slice(0, 20).every((s, i) => s.id === `s${i}`));
});

test("a burst of snapshots after startup cannot push out the previous session's last one", () => {
  const current = Array.from({ length: 40 }, (_, i) => entry(`c${i}`, NOW - i * 2_000, "now"));
  const previousLast = entry("prev-last", NOW - 2 * HOUR, "yesterday");
  const previousOlder = entry("prev-older", NOW - 3 * HOUR, "yesterday");
  const kept = pruneSnapshots([...current, previousLast, previousOlder], NOW);
  assert(kept.some(s => s.id === "prev-last"), "previous session's last snapshot kept");
  assert(!kept.some(s => s.id === "prev-older"), "older snapshots of that session can go");
});

test("only the latest 5 browser sessions keep a guaranteed snapshot", () => {
  const filler = Array.from({ length: 20 }, (_, i) => entry(`f${i}`, NOW - i * 1000, "now"));
  const sessions = Array.from({ length: 7 }, (_, i) => entry(`b${i}`, NOW - (i + 1) * 30 * DAY, `browser-${i}`));
  const kept = pruneSnapshots([...filler, ...sessions], NOW).map(s => s.id);
  assert(kept.includes("b3"), "4th older session kept (5 sessions counting the current one)");
  assert(!kept.includes("b4") && !kept.includes("b6"), "sessions beyond 5 are dropped");
});

test("the last snapshot of each of the last 7 days is kept", () => {
  const now = new Date(2026, 10, 30, 12, 0).getTime();
  const filler = Array.from({ length: 20 }, (_, i) => entry(`f${i}`, now - i * 1000, "same"));
  const daily = [1, 2, 6, 7].map(d => entry(`d${d}`, new Date(2026, 10, 30 - d, 18, 0).getTime(), "same"));
  const earlierSameDay = entry("d1-early", new Date(2026, 10, 29, 9, 0).getTime(), "same");
  const kept = pruneSnapshots([...filler, daily[0], earlierSameDay, ...daily.slice(1)], now).map(s => s.id);
  assert(kept.includes("d1") && kept.includes("d2") && kept.includes("d6"), "days within the week kept");
  assert(!kept.includes("d1-early"), "only the last snapshot of a day is guaranteed");
  assert(!kept.includes("d7"), "a snapshot from 8 calendar days ago is not guaranteed");
});

test("over budget, the oldest snapshots are dropped first", () => {
  const history = Array.from({ length: 10 }, (_, i) => entry(`s${i}`, NOW - i * HOUR));
  const oneSize = new TextEncoder().encode(JSON.stringify([history[0]])).length;
  const fitted = fitSnapshotsToBudget(history, oneSize * 3);
  assert(fitted.length < 10);
  assertEqual(fitted[0].id, "s0");
  assert(fitted.every((s, i) => s.id === `s${i}`), "keeps a contiguous newest run");
});

test("the newest snapshot is kept even when it alone is over budget", () => {
  const fitted = fitSnapshotsToBudget([entry("big", NOW), entry("old", NOW - HOUR)], 10);
  assertEqual(fitted.map(s => s.id).join(), "big");
});

test("previous session means the newest snapshot from another browser session", () => {
  const history = [entry("c1", NOW, "now"), entry("p1", NOW - HOUR, "yesterday"), entry("p0", NOW - 2 * HOUR, "older")];
  assertEqual(findPreviousSessionSnapshot(history, "now").id, "p1");
  assertNull(findPreviousSessionSnapshot([entry("c1", NOW, "now")], "now"));
});

test("the 0.1.0 lastSession becomes the first history entry, from an earlier session", () => {
  const legacy = buildSessionPayload(sampleWindows, sampleGroups, NOW);
  const history = migrateLegacySession(legacy);
  assertEqual(history.length, 1);
  assertEqual(history[0].sessionId, "legacy");
  assertEqual(history[0].id, `legacy-${NOW}`);
  assertEqual(migrateLegacySession(undefined).length, 0);
});

// ─── Consent ─────────────────────────────────────────────────────────────────

console.log("\nconsent");

test("nothing is collected before the user decides", () => {
  assertEqual(hasConsent(undefined), false);
  assertEqual(needsConsentDecision(undefined), true);
});

test("accepting the current disclosure grants consent and stops asking", () => {
  const consent = { status: "granted", version: CONSENT_VERSION };
  assertEqual(hasConsent(consent), true);
  assertEqual(needsConsentDecision(consent), false);
});

test("declining the current disclosure is remembered, not asked again", () => {
  const consent = { status: "declined", version: CONSENT_VERSION };
  assertEqual(hasConsent(consent), false);
  assertEqual(needsConsentDecision(consent), false);
});

test("consent given to an older disclosure no longer counts and is asked again", () => {
  const consent = { status: "granted", version: CONSENT_VERSION - 1 };
  assertEqual(hasConsent(consent), false);
  assertEqual(needsConsentDecision(consent), true);
});

// ─── Hibernation threshold ───────────────────────────────────────────────────

console.log("\nhibernation threshold");

test("with nothing stored the threshold is the 30 minute default", () => {
  assertEqual(resolveHibernateAfterMs(undefined), DEFAULT_HIBERNATE_AFTER_MS);
});

test("a stored choice is used as is", () => {
  assertEqual(resolveHibernateAfterMs(60 * 60 * 1000), 60 * 60 * 1000);
});

test("Never is stored as 0 and kept, not replaced by the default", () => {
  assertEqual(resolveHibernateAfterMs(0), 0);
});

test("a value that is not one of the options falls back to the default", () => {
  assertEqual(resolveHibernateAfterMs(42), DEFAULT_HIBERNATE_AFTER_MS);
  assertEqual(resolveHibernateAfterMs("1800000"), DEFAULT_HIBERNATE_AFTER_MS);
});

// ─── Stats ───────────────────────────────────────────────────────────────────

console.log("\nstats");

test("sleeping tabs are split between Tabby and Chrome", () => {
  const tabs = [
    { id: 1, discarded: true }, { id: 2, discarded: true },
    { id: 3, discarded: true }, { id: 4, discarded: false },
  ];
  const counts = countTabs(tabs, { 1: true, 2: true });
  assertEqual(JSON.stringify(counts),
    JSON.stringify({ open: 4, asleep: 3, asleepByTabby: 2, asleepByChrome: 1 }));
});

test("a tab Tabby put to sleep that has since woken up is not counted as asleep", () => {
  const counts = countTabs([{ id: 1, discarded: false }], { 1: true });
  assertEqual(counts.asleep, 0);
  assertEqual(counts.asleepByTabby, 0);
});

// ─── Task grouping (E01 prototype) ───────────────────────────────────────────

console.log("\ntask grouping");

const TASK_MIN = 60 * 1000;
const TASK_NOW = Date.UTC(2026, 11, 1, 12, 0);

function webTab(id, opts = {}) {
  return { id, windowId: 1, url: `https://site${id}.com/page`, title: `Page ${id}`, pinned: false, groupId: -1, ...opts };
}

// Builds lineage as if each tab was created `ago` ms before TASK_NOW by `opener`.
function lineageOf(entries) {
  let state = emptyTaskState();
  for (const { id, opener = null, ago = 0, url = `https://site${id}.com/page` } of entries) {
    state = recordTabCreated(state, { id, openerTabId: opener ?? undefined, pendingUrl: url }, TASK_NOW - ago);
  }
  return state;
}

function plan(tabId, windowTabs, state) {
  return planTaskGrouping({ tabId, windowTabs, state, now: TASK_NOW });
}

test("a tab that opens two tabs becomes a group named after it, root first", () => {
  const tabs = [webTab(1, { title: "INC-1234 checkout down" }), webTab(2), webTab(3)];
  const state = lineageOf([{ id: 1 }, { id: 2, opener: 1 }, { id: 3, opener: 1 }]);
  const action = plan(3, tabs, state);
  assertEqual(action.type, "create");
  assertEqual(action.title, "INC-1234 checkout down");
  assertEqual(JSON.stringify(action.tabIds), "[1,2,3]");
});

test("a tab that opened only one tab does not start a group", () => {
  const tabs = [webTab(1), webTab(2)];
  const state = lineageOf([{ id: 1 }, { id: 2, opener: 1 }]);
  assertEqual(plan(2, tabs, state).type, "none");
});

test("grandchildren count towards the task of the tab at the top of the chain", () => {
  const tabs = [webTab(1), webTab(2), webTab(3)];
  const state = lineageOf([{ id: 1 }, { id: 2, opener: 1 }, { id: 3, opener: 2 }]);
  const action = plan(3, tabs, state);
  assertEqual(action.type, "create");
  assertEqual(JSON.stringify(action.tabIds), "[1,2,3]");
});

test("tabs opened more than ten minutes ago do not count towards a new group", () => {
  const tabs = [webTab(1), webTab(2), webTab(3)];
  const state = lineageOf([
    { id: 1 }, { id: 2, opener: 1, ago: TASK_GROUP_RULES.windowMs + TASK_MIN }, { id: 3, opener: 1 },
  ]);
  assertEqual(plan(3, tabs, state).type, "none");
});

test("a new tab whose ancestor is in a Tabby group joins that group", () => {
  let state = lineageOf([{ id: 1 }, { id: 2, opener: 1 }, { id: 3, opener: 1 }, { id: 4, opener: 2 }]);
  state = recordTaskGroup(state, 50, "Task", [1, 2, 3], TASK_NOW);
  const tabs = [webTab(1, { groupId: 50 }), webTab(2, { groupId: 50 }), webTab(3, { groupId: 50 }), webTab(4)];
  const action = plan(4, tabs, state);
  assertEqual(action.type, "join");
  assertEqual(action.groupId, 50);
  assertEqual(JSON.stringify(action.tabIds), "[4]");
});

test("a new tab whose opener is in the user's own group is left to Chrome", () => {
  const tabs = [webTab(1, { groupId: 77 }), webTab(2), webTab(3)];
  const state = lineageOf([{ id: 1 }, { id: 2, opener: 1 }, { id: 3, opener: 1 }]);
  assertEqual(plan(3, tabs, state).type, "none");
});

test("a tab already in a group, put there by Chrome or the user, is not moved", () => {
  const tabs = [webTab(1), webTab(2), webTab(3, { groupId: 77 })];
  const state = lineageOf([{ id: 1 }, { id: 2, opener: 1 }, { id: 3, opener: 1 }]);
  assertEqual(plan(3, tabs, state).type, "none");
});

test("tabs opened from a pinned tab are separate tasks", () => {
  const tabs = [webTab(1, { pinned: true }), webTab(2), webTab(3)];
  const state = lineageOf([{ id: 1 }, { id: 2, opener: 1 }, { id: 3, opener: 1 }]);
  assertEqual(plan(3, tabs, state).type, "none");
});

test("a tab that started as a New Tab page is a new task even if Chrome gave it an opener", () => {
  const tabs = [webTab(1), webTab(2), webTab(3)];
  let state = lineageOf([{ id: 1 }, { id: 3, opener: 1 }]);
  state = recordTabCreated(state, { id: 2, openerTabId: 1, pendingUrl: "chrome://newtab/" }, TASK_NOW);
  assertEqual(plan(3, tabs, state).type, "none", "only one real child of tab 1");
  assertEqual(plan(2, tabs, state).type, "none", "the typed tab is its own root");
});

test("an opener in another window does not pull a tab into its task", () => {
  const tabs = [webTab(2, { windowId: 2 }), webTab(3, { windowId: 2 })];
  const state = lineageOf([{ id: 1 }, { id: 2, opener: 1 }, { id: 3, opener: 1 }]);
  assertEqual(plan(3, tabs, state).type, "none");
});

test("pinned tabs, New Tab pages and chrome:// pages are never task candidates", () => {
  assert(!isTaskCandidate(webTab(1, { pinned: true })));
  assert(!isTaskCandidate({ id: 1, pinned: false, url: "chrome://newtab/" }));
  assert(!isTaskCandidate({ id: 1, pinned: false, url: "chrome://settings/" }));
  assert(isTaskCandidate({ id: 1, pinned: false, url: "", pendingUrl: "https://example.com/" }),
    "a tab still loading counts by its pending URL");
});

test("a tab the user pulled out of a Tabby group is never put back in a new group", () => {
  const tabs = [webTab(1), webTab(2), webTab(3), webTab(4)];
  let state = lineageOf([{ id: 1 }, { id: 2, opener: 1 }, { id: 3, opener: 1 }, { id: 4, opener: 1 }]);
  state.pulledOut[2] = true;
  const action = plan(4, tabs, state);
  assertEqual(JSON.stringify(action.tabIds), "[1,3,4]");
  assertEqual(plan(2, tabs, state).type, "none");
});

test("tabs opened from a pulled-out tab start their own task instead of rejoining the old group", () => {
  let state = lineageOf([{ id: 1 }, { id: 2, opener: 1 }, { id: 3, opener: 2 }, { id: 4, opener: 2 }]);
  state = recordTaskGroup(state, 50, "Task", [1], TASK_NOW);
  state.pulledOut[2] = true;
  const tabs = [webTab(1, { groupId: 50 }), webTab(2, { title: "Side quest" }), webTab(3), webTab(4)];
  const action = plan(4, tabs, state);
  assertEqual(action.type, "create");
  assertEqual(action.title, "Side quest");
  assertEqual(JSON.stringify(action.tabIds), "[2,3,4]");
});

test("an opener loop in the lineage does not hang the planner", () => {
  const tabs = [webTab(1), webTab(2)];
  const state = lineageOf([{ id: 1, opener: 2 }, { id: 2, opener: 1 }]);
  assertEqual(plan(2, tabs, state).type, "none");
});

test("evaluated tabs are marked, and forgotten tabs leave no trace", () => {
  let state = lineageOf([{ id: 1 }]);
  state = markEvaluated(state, 1);
  assert(state.lineage[1].evaluated);
  state.memberOf[1] = 50;
  state.pulledOut[1] = true;
  state = forgetTab(state, 1);
  assertEqual(JSON.stringify(state), JSON.stringify(emptyTaskState()));
});

test("group titles longer than 24 characters are cut at a word with an ellipsis", () => {
  const title = taskGroupTitle("Postgres connection pool exhaustion runbook", "https://wiki.example.com/x");
  assert(title.length <= 24, `got ${title.length} chars`);
  assertEqual(title, "Postgres connection…");
});

test("a root still titled with its URL names the group after its site", () => {
  assertEqual(taskGroupTitle("https://www.example.co.uk/a", "https://www.example.co.uk/a"), "example.co.uk");
  assertEqual(taskGroupTitle("", "https://news.ycombinator.com/item"), "ycombinator.com");
});

test("planner input state is never mutated", () => {
  const state = lineageOf([{ id: 1 }, { id: 2, opener: 1 }]);
  const before = JSON.stringify(state);
  recordTaskGroup(state, 50, "Task", [1, 2], TASK_NOW);
  recordMembershipChange(state, { id: 2, groupId: -1 }, true);
  forgetTab(state, 1);
  assertEqual(JSON.stringify(state), before);
});

// ─── User edits on Tabby groups (E01-R4) ──────────────────────────────────────

console.log("\ntask grouping: user edits");

function appliedGroup() {
  let state = recordTaskGroup(emptyTaskState(), 50, "Task", [1, 2, 3], TASK_NOW);
  return recordGroupApplied(state, 50, { title: "Task", color: "blue" });
}

test("group events Chrome fires while Tabby is still setting the title are not user edits", () => {
  const state = recordTaskGroup(emptyTaskState(), 50, "Task", [1, 2], TASK_NOW);
  const { corrections } = recordGroupChange(state, { id: 50, title: "", color: "grey" });
  assertEqual(corrections.length, 0);
});

test("a rename by the user is counted once and Tabby keeps the new title", () => {
  const first = recordGroupChange(appliedGroup(), { id: 50, title: "Incident", color: "blue" });
  assertEqual(JSON.stringify(first.corrections), '["renamed"]');
  assertEqual(first.state.groups[50].title, "Incident");
  const again = recordGroupChange(first.state, { id: 50, title: "Incident", color: "blue" });
  assertEqual(again.corrections.length, 0);
});

test("a color change by the user is counted as a recolor", () => {
  const { corrections } = recordGroupChange(appliedGroup(), { id: 50, title: "Task", color: "red" });
  assertEqual(JSON.stringify(corrections), '["recolored"]');
});

test("changes to a group Tabby did not create are ignored", () => {
  const { corrections } = recordGroupChange(appliedGroup(), { id: 99, title: "Mine", color: "red" });
  assertEqual(corrections.length, 0);
});

test("a tab taken out of a Tabby group that still exists is a pull-out and is remembered", () => {
  const { state, correction } = recordMembershipChange(appliedGroup(), { id: 2, groupId: -1 }, true);
  assertEqual(correction, "pulledOut");
  assert(state.pulledOut[2]);
  assertEqual(state.memberOf[2], undefined);
});

test("tabs leaving a group that no longer exists are part of an ungroup, not pull-outs", () => {
  const { state, correction } = recordMembershipChange(appliedGroup(), { id: 2, groupId: -1 }, false);
  assertNull(correction);
  assert(!state.pulledOut[2]);
  assertEqual(state.groups[50].ungroupedTabs, 1);
});

test("a pulled-out tab the user drags back into the group is a member again", () => {
  let { state } = recordMembershipChange(appliedGroup(), { id: 2, groupId: -1 }, true);
  ({ state } = recordMembershipChange(state, { id: 2, groupId: 50 }, false));
  assertEqual(state.memberOf[2], 50);
  assert(!state.pulledOut[2]);
});

test("a tab joining a Tabby group, for example through Chrome, becomes a member", () => {
  const { state, correction } = recordMembershipChange(appliedGroup(), { id: 4, groupId: 50 }, false);
  assertNull(correction);
  assertEqual(state.memberOf[4], 50);
});

// ─── Keep rate (OKR-3) ────────────────────────────────────────────────────────

console.log("\ntask grouping: keep rate");

test("a Tabby group ungrouped before ten minutes counts as dissolved", () => {
  let { state } = recordMembershipChange(appliedGroup(), { id: 1, groupId: -1 }, false);
  const result = recordGroupRemoved(state, 50, 0, TASK_NOW + TASK_MIN);
  assertEqual(result.outcome, "dissolved");
  assertEqual(result.state.groups[50], undefined);
  assertEqual(Object.keys(result.state.memberOf).length, 0);
});

test("a Tabby group removed while its tabs are still open counts as dissolved", () => {
  assertEqual(recordGroupRemoved(appliedGroup(), 50, 2, TASK_NOW + TASK_MIN).outcome, "dissolved");
});

test("a Tabby group whose tabs were all closed early is left out of the keep rate", () => {
  assertEqual(recordGroupRemoved(appliedGroup(), 50, 0, TASK_NOW + TASK_MIN).outcome, "closed");
});

test("a Tabby group that lasted ten minutes counts as kept even if removed before settling", () => {
  assertEqual(recordGroupRemoved(appliedGroup(), 50, 3, TASK_NOW + TASK_GROUP_RULES.keepAfterMs).outcome, "kept");
});

test("live Tabby groups are settled as kept once, after ten minutes", () => {
  const early = settleKeptGroups(appliedGroup(), [50], TASK_NOW + TASK_MIN);
  assertEqual(early.kept, 0);
  const due = settleKeptGroups(appliedGroup(), [50], TASK_NOW + TASK_GROUP_RULES.keepAfterMs);
  assertEqual(due.kept, 1);
  assertEqual(settleKeptGroups(due.state, [50], TASK_NOW + 2 * TASK_GROUP_RULES.keepAfterMs).kept, 0);
  assertNull(recordGroupRemoved(due.state, 50, 3, TASK_NOW + 3 * TASK_GROUP_RULES.keepAfterMs).outcome,
    "a settled group is not counted again when it goes away");
});

test("groups that no longer exist are not settled as kept", () => {
  assertEqual(settleKeptGroups(appliedGroup(), [], TASK_NOW + TASK_GROUP_RULES.keepAfterMs).kept, 0);
});

test("keep rate is kept over kept plus dissolved, leaving closed groups out", () => {
  let stats = emptyTaskGroupStats(TASK_NOW);
  stats = addToStats(stats, { created: 5, kept: 3, dissolved: 1, closed: 1, renamed: 2 });
  const summary = summarizeTaskGroupStats(stats);
  assertEqual(summary.keepRate, 0.75);
  assertEqual(summary.judged, 4);
  assertEqual(summary.corrections, 3);
});

test("keep rate and average share are null before anything was measured", () => {
  const summary = summarizeTaskGroupStats(emptyTaskGroupStats(TASK_NOW));
  assertNull(summary.keepRate);
  assertNull(summary.averageShare);
});

test("grouped share counts only tabs that can be grouped", () => {
  const tabs = [webTab(1, { pinned: true }), webTab(2, { groupId: 5 }), webTab(3), webTab(4, { groupId: 6 })];
  assertEqual(groupedShare(tabs), 2 / 3);
  assertNull(groupedShare([webTab(1, { pinned: true })]));
});

test("auto-grouping data is deleted with the rest when consent is withdrawn", () => {
  assert(COLLECTED_LOCAL_KEYS.includes(STORAGE_KEYS.taskGroupStats));
  assert(COLLECTED_LOCAL_KEYS.includes(STORAGE_KEYS.autoGroupEnabled));
  assert(COLLECTED_SESSION_KEYS.includes(STORAGE_KEYS.taskState));
});

// ─── Undo (INV-3) ─────────────────────────────────────────────────────────────

console.log("\nundo");

const siteGrouping = {
  id: "a1", at: 0, kind: "group", source: "site",
  groups: [
    { groupId: 10, title: "github.com", created: true, tabIds: [1, 2] },
    { groupId: 20, title: "jira.com", created: false, tabIds: [3] },
  ],
};

test("undoing a grouping ungroups only the tabs still in the group Tabby put them in", () => {
  const live = [
    { id: 1, groupId: 10 },
    { id: 2, groupId: 99 },  // the user moved it to their own group since
    { id: 3, groupId: 20 },
  ];
  const plan = planUndo(siteGrouping, live);
  assertEqual(JSON.stringify(plan.ungroup), "[1,3]");
});

test("undoing a grouping skips tabs that were closed since", () => {
  assertEqual(JSON.stringify(planUndo(siteGrouping, [{ id: 3, groupId: 20 }]).ungroup), "[3]");
});

test("undoing a sleep wakes only tabs that are still asleep", () => {
  const action = { kind: "sleep", source: "manual", tabIds: [1, 2, 3] };
  const live = [{ id: 1, discarded: true }, { id: 2, discarded: false }];
  assertEqual(JSON.stringify(planUndo(action, live).wake), "[1]");
});

test("undoing a restore closes the reopened tabs still open, not whole windows", () => {
  const action = { kind: "restore", snapshotId: "s1", tabIds: [5, 6, 7] };
  const live = [{ id: 5, windowId: 2 }, { id: 7, windowId: 2 }, { id: 8, windowId: 2 }];
  const plan = planUndo(action, live);
  assertEqual(JSON.stringify(plan.close), "[5,7]", "tab 8, opened by the user in that window, stays");
});

test("an undo with nothing left to revert is reported as empty", () => {
  assert(isEmptyUndoPlan(planUndo(siteGrouping, [])));
  assert(!isEmptyUndoPlan(planUndo(siteGrouping, [{ id: 1, groupId: 10 }])));
});

test("the log keeps the newest changes first, up to its limit", () => {
  let log = [];
  for (let i = 0; i < UNDO_LOG_LIMIT + 5; i++) log = recordAction(log, { id: `a${i}` });
  assertEqual(log.length, UNDO_LOG_LIMIT);
  assertEqual(log[0].id, `a${UNDO_LOG_LIMIT + 4}`);
});

test("marking a change undone touches only that entry", () => {
  const log = markActionUndone([{ id: "a" }, { id: "b" }], "b", 123);
  assertEqual(log[0].undoneAt, undefined);
  assertEqual(log[1].undoneAt, 123);
});

test("changes are described the way the user saw them", () => {
  assertEqual(describeAction(siteGrouping), "Grouped 3 tabs by site");
  assertEqual(describeAction({ kind: "group", source: "task",
    groups: [{ groupId: 1, title: "INC-1234", created: true, tabIds: [1, 2, 3] }] }), 'Grouped 3 tabs as "INC-1234"');
  assertEqual(describeAction({ kind: "group", source: "task",
    groups: [{ groupId: 1, title: "INC-1234", created: false, tabIds: [4] }] }), 'Added 1 tab to "INC-1234"');
  assertEqual(describeAction({ kind: "sleep", source: "timer", tabIds: [1] }), "Put 1 idle tab to sleep");
  assertEqual(describeAction({ kind: "restore", tabIds: [1, 2] }), "Reopened 2 tabs from a snapshot");
});

test("actions coming from the popup are checked before use", () => {
  assert(isValidAction(siteGrouping));
  assert(isValidAction({ kind: "sleep", tabIds: [1] }));
  assert(!isValidAction(null));
  assert(!isValidAction({ kind: "sleep", tabIds: ["1"] }), "tab IDs must be numbers");
  assert(!isValidAction({ kind: "group", groups: [{ groupId: "x", tabIds: [1] }] }));
  assert(!isValidAction({ kind: "close-everything", tabIds: [1] }));
});

test("change times read as minutes, then as the time of day", () => {
  const now = new Date(2026, 11, 1, 15, 30).getTime();
  assertEqual(formatActionTime(now - 20_000, now), "just now");
  assertEqual(formatActionTime(now - 4 * 60_000, now), "4 min ago");
  assertEqual(formatActionTime(new Date(2026, 11, 1, 9, 5).getTime(), now), "at 09:05");
});

test("the undo log is deleted with the rest when consent is withdrawn", () => {
  assert(COLLECTED_SESSION_KEYS.includes(STORAGE_KEYS.undoLog));
});

// ─── Clean-up digest (E03) ────────────────────────────────────────────────────

console.log("\nclean-up digest");

const DIGEST_DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 1, 9, 0);

function idleTab(id, idleDays, opts = {}) {
  return { id, url: `https://site${id}.com/`, title: `Tab ${id}`, pinned: false, active: false, audible: false,
    groupId: -1, lastAccessed: T0 - idleDays * DIGEST_DAY, ...opts };
}

test("duplicate URLs match without fragment, tracking parameters, parameter order or trailing slash", () => {
  const base = normalizeUrlForDuplicates("https://shop.com/item/42?color=red&size=m");
  assertEqual(normalizeUrlForDuplicates("https://shop.com/item/42/?size=m&color=red&utm_source=x&fbclid=abc#reviews"), base);
});

test("parameters that change the page keep URLs apart", () => {
  assert(normalizeUrlForDuplicates("https://github.com/o/r?ref=main") !==
         normalizeUrlForDuplicates("https://github.com/o/r?ref=dev"));
  assert(normalizeUrlForDuplicates("https://www.example.com/") !== normalizeUrlForDuplicates("https://example.com/"),
    "www and bare hosts can be different sites");
});

test("non-web pages are never duplicates", () => {
  assertNull(normalizeUrlForDuplicates("chrome://settings/"));
  assertNull(normalizeUrlForDuplicates("not a url"));
});

test("of a page open twice, the more recently used copy stays", () => {
  const tabs = [idleTab(1, 3, { url: "https://a.com/x" }), idleTab(2, 1, { url: "https://a.com/x#top" })];
  const [dup] = findDuplicates(tabs);
  assertEqual(dup.keepId, 2);
  assertEqual(JSON.stringify(dup.extraIds), "[1]");
});

test("the active or pinned copy of a page always stays, and a pinned copy is never suggested", () => {
  const active = findDuplicates([idleTab(1, 30, { url: "https://a.com/", active: true }), idleTab(2, 0, { url: "https://a.com/" })]);
  assertEqual(active[0].keepId, 1);
  const pinned = findDuplicates([idleTab(1, 0, { url: "https://a.com/" }), idleTab(2, 9, { url: "https://a.com/", pinned: true }),
    idleTab(3, 9, { url: "https://a.com/", pinned: true })]);
  assert(!pinned.flatMap(d => d.extraIds).some(id => id === 2 || id === 3), JSON.stringify(pinned));
});

test("tabs idle for the chosen number of days or more are stale, oldest first", () => {
  const digest = buildDigest([idleTab(1, 6), idleTab(2, 7), idleTab(3, 20)], { staleDays: 7, now: T0 });
  assertEqual(JSON.stringify(digest.stale), JSON.stringify([{ id: 3, idleDays: 20 }, { id: 2, idleDays: 7 }]));
});

test("pinned, active, audible and non-web tabs are never stale", () => {
  const tabs = [
    idleTab(1, 30, { pinned: true }), idleTab(2, 30, { active: true }),
    idleTab(3, 30, { audible: true }), idleTab(4, 30, { url: "chrome://history/" }),
  ];
  assertEqual(buildDigest(tabs, { staleDays: 7, now: T0 }).count, 0);
});

test("a tab with no last-used time is not called stale", () => {
  assertEqual(buildDigest([idleTab(1, 0, { lastAccessed: undefined })], { staleDays: 7, now: T0 }).count, 0);
});

test("a tab both stale and duplicated is listed once, as a duplicate", () => {
  const tabs = [idleTab(1, 30, { url: "https://a.com/" }), idleTab(2, 1, { url: "https://a.com/" })];
  const digest = buildDigest(tabs, { staleDays: 7, now: T0 });
  assertEqual(digest.stale.length, 0);
  assertEqual(digest.count, 1);
});

test("a tab reopened by Tabby keeps the age it had until the user opens it", () => {
  const restoredAt = T0 - DIGEST_DAY;
  const ages = { 1: { lastAccessed: T0 - 12 * DIGEST_DAY, restoredAt } };
  const untouched = idleTab(1, 0, { lastAccessed: restoredAt + 2000 });
  assertEqual(effectiveLastAccessed(untouched, ages), T0 - 12 * DIGEST_DAY);
  const opened = idleTab(1, 0, { lastAccessed: T0 - 60_000 });
  assertEqual(effectiveLastAccessed(opened, ages), T0 - 60_000);
});

test("the badge is due once per period and never when switched off", () => {
  assert(isDigestDue({ frequency: "weekly", seenAt: null, now: T0 }), "never seen counts as due");
  assert(!isDigestDue({ frequency: "weekly", seenAt: T0 - 6 * DIGEST_DAY, now: T0 }));
  assert(isDigestDue({ frequency: "weekly", seenAt: T0 - 7 * DIGEST_DAY, now: T0 }));
  assert(isDigestDue({ frequency: "daily", seenAt: T0 - DIGEST_DAY, now: T0 }));
  assert(!isDigestDue({ frequency: "off", seenAt: null, now: T0 }));
});

test("badge text is empty at zero and capped at 99+", () => {
  assertEqual(badgeText(0), "");
  assertEqual(badgeText(7), "7");
  assertEqual(badgeText(140), "99+");
});

test("unknown stored settings fall back to 7 days and weekly", () => {
  assertEqual(resolveStaleDays(5), DEFAULT_STALE_DAYS);
  assertEqual(resolveStaleDays(14), 14);
  assertEqual(resolveDigestFrequency("hourly").value, "weekly");
});

// ─── Archive (E03, INV-4) ─────────────────────────────────────────────────────

console.log("\narchive");

let nextEntryId = 0;
const makeId = () => `e${++nextEntryId}`;

test("archive entries keep URL, title and the group the tab was in", () => {
  const groups = new Map([[5, { title: "Flamegraphs", color: "red" }]]);
  const entries = buildArchiveEntries(
    [idleTab(1, 9, { groupId: 5 }), idleTab(2, 9), idleTab(3, 9, { url: "chrome://settings/" })],
    groups, { now: T0, batchId: "b1", makeId });
  assertEqual(entries.length, 2, "only web pages can be reopened, so only they are archived");
  assertEqual(entries[0].groupName, "Flamegraphs");
  assertEqual(entries[0].groupColor, "red");
  assertNull(entries[1].groupName);
  assertEqual(entries[1].batchId, "b1");
});

test("INV-4: only entries read back from storage with the same URL count as archived", () => {
  const entries = [{ id: "a", url: "https://a.com/" }, { id: "b", url: "https://b.com/" }];
  assertEqual(JSON.stringify(confirmArchived([{ id: "a", url: "https://a.com/" }], entries)), '["a"]');
  assertEqual(confirmArchived(undefined, entries).length, 0, "a failed read confirms nothing");
  assertEqual(confirmArchived([{ id: "b", url: "https://other.com/" }], entries).length, 0);
});

test("a full archive keeps every archived entry and leaves out new ones past the entry limit", () => {
  const old = Array.from({ length: 3 }, (_, i) => ({ id: `old${i}`, url: "https://a.com/" }));
  const added = [{ id: "new1" }, { id: "new2" }];
  const next = addToArchive(old, added, { entries: 4, bytes: Infinity });
  assertEqual(JSON.stringify(next.map(e => e.id)), '["new1","old0","old1","old2"]');
  assertEqual(addToArchive(next, [{ id: "new3" }], { entries: 4, bytes: Infinity }).length, 4, "once full, nothing new gets in");
});

test("a full archive leaves out new entries past the byte budget", () => {
  const old = Array.from({ length: 10 }, (_, i) => ({ id: `old${i}`, url: `https://a.com/${"x".repeat(100)}` }));
  const budget = new TextEncoder().encode(JSON.stringify(old)).length + 60;
  const next = addToArchive(old, [{ id: "small" }, { id: "big", url: "x".repeat(100) }, { id: "after" }], { entries: 1000, bytes: budget });
  assertEqual(JSON.stringify(next.map(e => e.id).slice(0, 2)), '["small","old0"]', "stops at the first entry that does not fit");
  assertEqual(next.length, 11, "no archived entry is dropped");
  assert(new TextEncoder().encode(JSON.stringify(next)).length <= budget);
});

test("entries left out of a full archive are not confirmed, so their tabs stay open", () => {
  const added = [{ id: "a", url: "https://a.com/" }, { id: "b", url: "https://b.com/" }];
  const stored = addToArchive([{ id: "old", url: "https://o.com/" }], added, { entries: 2, bytes: Infinity });
  assertEqual(JSON.stringify(confirmArchived(stored, added)), '["a"]');
});

test("the default archive budget leaves room under QB-3 next to snapshots", () => {
  assert(ARCHIVE_LIMITS.bytes <= 1024 * 1024);
});

test("search needs every word somewhere in the title or URL, ignoring case", () => {
  const archive = [
    { id: "1", title: "CPU Flamegraph for checkout", url: "https://perf.internal/a" },
    { id: "2", title: "Flame emoji", url: "https://emoji.com/fire" },
    { id: "3", title: "Grafana", url: "https://grafana.com/d/checkout-flamegraph" },
  ];
  assertEqual(JSON.stringify(searchArchive(archive, "flamegraph CHECKOUT").map(e => e.id)), '["1","3"]');
  assertEqual(searchArchive(archive, "   ").length, 3);
});

test("a whole archived group is the entries of that group from the same batch", () => {
  const archive = [
    { id: "1", batchId: "b1", groupName: "Perf", groupColor: "red" },
    { id: "2", batchId: "b1", groupName: "Perf", groupColor: "red" },
    { id: "3", batchId: "b2", groupName: "Perf", groupColor: "red" },
    { id: "4", batchId: "b1", groupName: null, groupColor: null },
  ];
  assertEqual(JSON.stringify(archivedGroupOf(archive, archive[0]).map(e => e.id)), '["1","2"]');
  assertEqual(JSON.stringify(archivedGroupOf(archive, archive[3]).map(e => e.id)), '["4"]');
});

test("entries can be removed one by one", () => {
  assertEqual(JSON.stringify(removeFromArchive([{ id: "a" }, { id: "b" }], ["a"]).map(e => e.id)), '["b"]');
});

test("archiving is a change that can be undone", () => {
  assert(isValidAction({ kind: "archive", entryIds: ["e1"] }));
  assertEqual(describeAction({ kind: "archive", entryIds: ["e1", "e2"] }), "Archived 2 tabs");
});

test("snapshots keep when each tab was last used, and restore passes it on", () => {
  const payload = buildSessionPayload([{ id: 1, tabs: [{ url: "https://a.com/", title: "A", pinned: false, groupId: -1, lastAccessed: 123 }] }], [], 0);
  assertEqual(payload.windows[0].tabs[0].lastAccessed, 123);
  assertEqual(planRestore(payload).windows[0].tabs[0].lastAccessed, 123);
});

test("archive and clean-up settings are deleted with the rest when consent is withdrawn", () => {
  for (const key of [STORAGE_KEYS.archive, STORAGE_KEYS.staleDays, STORAGE_KEYS.digestFrequency, STORAGE_KEYS.digestSeenAt]) {
    assert(COLLECTED_LOCAL_KEYS.includes(key), key);
  }
  assert(COLLECTED_SESSION_KEYS.includes(STORAGE_KEYS.restoredAges));
});

// ─── Summary ─────────────────────────────────────────────────────────────────

console.log(`\n${"─".repeat(50)}`);
console.log(`${passed + failed} tests: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
