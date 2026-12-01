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

// ─── Task grouping (E01 prototype) ────────────────────────────────────────────
//
// Tabs opened from the same tab usually belong to the same task. Tabby keeps a
// lineage record per tab (who opened it, and when) and groups a tab with what
// it spawned once it has opened enough tabs in a short time. The user always
// wins: a tab they pull out of a Tabby group never goes back in, and Tabby
// never touches a group's title or color after creating it.
//
// State shape, kept in storage.session (tab and group IDs die with the
// browser):
//   lineage:   tabId -> { openerId, createdAt, startedAsNewTab, evaluated }
//   groups:    groupId -> { title, color, createdAt, applied, settled, ungroupedTabs }
//              for groups Tabby created; `applied` turns true once Tabby has set
//              the title, so the group events Chrome fires while Tabby is still
//              setting it up are not mistaken for user edits
//   memberOf:  tabId -> groupId, for tabs inside a Tabby group
//   pulledOut: tabId -> true, tabs the user took out of a Tabby group

export const TASK_GROUP_RULES = {
  minDescendants: 2,              // E01-R2: two more tabs opened from the root...
  windowMs: 10 * 60 * 1000,       // ...within ten minutes
  keepAfterMs: 10 * 60 * 1000,    // OKR-3: a group still there after this was kept
  maxTitleLength: 24,
};

const NEW_TAB_URLS = new Set(["chrome://newtab/", "chrome://new-tab-page/"]);

export function emptyTaskState() {
  return { lineage: {}, groups: {}, memberOf: {}, pulledOut: {} };
}

// A tab that is being created often has only pendingUrl.
function currentUrl(tab) {
  return tab.pendingUrl || tab.url || "";
}

// E01-R3: pinned tabs, New Tab pages and non-web pages are never grouped.
export function isTaskCandidate(tab) {
  return !tab.pinned && isWebUrl(currentUrl(tab));
}

export function recordTabCreated(state, tab, now) {
  const next = structuredClone(state);
  next.lineage[tab.id] = {
    openerId: tab.openerTabId ?? null,
    createdAt: now,
    // Chrome may give a Ctrl+T tab the active tab as its opener. Whatever the
    // user then types in it is a new task, not a child of that tab.
    startedAsNewTab: NEW_TAB_URLS.has(currentUrl(tab)),
    evaluated: false,
  };
  return next;
}

export function forgetTab(state, tabId) {
  const next = structuredClone(state);
  delete next.lineage[tabId];
  delete next.memberOf[tabId];
  delete next.pulledOut[tabId];
  return next;
}

export function markEvaluated(state, tabId) {
  if (!state.lineage[tabId]) return state;
  const next = structuredClone(state);
  next.lineage[tabId].evaluated = true;
  return next;
}

// The group title comes from the root tab's title, cut at a word boundary when
// it is too long. A tab still showing its URL as title falls back to the site.
export function taskGroupTitle(title, url, maxLength = TASK_GROUP_RULES.maxTitleLength) {
  const clean = (title || "").replace(/\s+/g, " ").trim();
  const usable = clean && clean !== url && !/^https?:\/\//.test(clean);
  const text = usable ? clean : (getRootDomain(url) ?? "");
  if (text.length <= maxLength) return text;

  const cut = text.slice(0, maxLength - 1);
  const lastSpace = cut.lastIndexOf(" ");
  const base = lastSpace >= maxLength / 2 ? cut.slice(0, lastSpace) : cut;
  return `${base.replace(/[\s.,:;|·\-–]+$/, "")}…`;
}

// Walks up the opener chain from a tab, inside one window. Stops at a tab with
// no usable opener, at a pinned or non-web opener (a pinned mail tab spawns
// unrelated tasks), and at a tab the user pulled out of a group (it starts
// afresh). Returns
//   { join: groupId }  an ancestor sits in a group Tabby created
//   { root: tabId }    the top of the chain, possibly the tab itself
//   null               an ancestor sits in a user's group: hands off
function findTaskRoot(tabId, tabsById, state) {
  let cursor = tabsById.get(tabId);
  const visited = new Set();

  while (!visited.has(cursor.id)) {
    visited.add(cursor.id);
    const entry = state.lineage[cursor.id];
    if (!entry || entry.openerId === null || entry.startedAsNewTab) break;
    if (cursor.id !== tabId && state.pulledOut[cursor.id]) break;

    const parent = tabsById.get(entry.openerId);
    if (!parent || !isTaskCandidate(parent)) break;
    if (parent.groupId !== TAB_GROUP_ID_NONE) {
      return state.groups[parent.groupId] ? { join: parent.groupId } : null;
    }
    cursor = parent;
  }
  return { root: cursor.id };
}

// Decides what to do about one tab that just got a web URL. windowTabs are the
// live tabs of its window, in tab strip order.
//   { type: "none" }
//   { type: "join", groupId, tabIds }   E01-R1
//   { type: "create", title, tabIds }   E01-R2, root first
export function planTaskGrouping({ tabId, windowTabs, state, now, rules = TASK_GROUP_RULES }) {
  const none = { type: "none" };
  const tabsById = new Map(windowTabs.map(t => [t.id, t]));
  const tab = tabsById.get(tabId);

  if (!tab || !isTaskCandidate(tab)) return none;
  if (tab.groupId !== TAB_GROUP_ID_NONE) return none; // Chrome or the user already placed it
  if (state.pulledOut[tabId]) return none;

  const found = findTaskRoot(tabId, tabsById, state);
  if (!found) return none;
  if (found.join !== undefined) return { type: "join", groupId: found.join, tabIds: [tabId] };
  if (found.root === tabId) return none;

  const root = tabsById.get(found.root);
  const descendants = windowTabs.filter(t => {
    if (t.id === root.id || !isTaskCandidate(t)) return false;
    if (t.groupId !== TAB_GROUP_ID_NONE || state.pulledOut[t.id]) return false;
    const entry = state.lineage[t.id];
    if (!entry || now - entry.createdAt > rules.windowMs) return false;
    return findTaskRoot(t.id, tabsById, state)?.root === root.id;
  });

  if (descendants.length < rules.minDescendants) return none;
  return {
    type: "create",
    title: taskGroupTitle(root.title, root.url, rules.maxTitleLength),
    tabIds: [root.id, ...descendants.map(t => t.id)],
  };
}

// Records a group Tabby just created. Its title and color are filled in by
// recordGroupApplied once Tabby has set them.
export function recordTaskGroup(state, groupId, title, tabIds, now) {
  const next = structuredClone(state);
  next.groups[groupId] = { title, color: null, createdAt: now, applied: false, settled: false, ungroupedTabs: 0 };
  for (const id of tabIds) next.memberOf[id] = groupId;
  return next;
}

export function recordGroupApplied(state, groupId, { title, color }) {
  if (!state.groups[groupId]) return state;
  const next = structuredClone(state);
  Object.assign(next.groups[groupId], { title, color, applied: true });
  return next;
}

// A Tabby group changed. Any title or color that differs from what Tabby set
// was changed by the user (Tabby never edits a group after creating it). The
// record follows the new values so one edit counts once. E01-R4 needs nothing
// else: Tabby simply leaves the group alone.
export function recordGroupChange(state, group) {
  const record = state.groups[group.id];
  if (!record || !record.applied) return { state, corrections: [] };

  const corrections = [];
  if (group.title !== record.title) corrections.push("renamed");
  if (group.color !== record.color) corrections.push("recolored");
  if (corrections.length === 0) return { state, corrections };

  const next = structuredClone(state);
  Object.assign(next.groups[group.id], { title: group.title, color: group.color });
  return { state: next, corrections };
}

// A tab's group changed (live value in tab.groupId). Leaving a Tabby group
// that still exists means the user pulled the tab out: it is remembered so
// Tabby never puts it back (E01-R4). Leaving a group that is gone is part of
// the user ungrouping it, counted once for the group on removal. Joining a
// Tabby group, whoever did it, makes the tab a member and forgives a past
// pull-out.
export function recordMembershipChange(state, tab, previousGroupStillExists) {
  const before = state.memberOf[tab.id];
  const after = tab.groupId;
  if (before === after) return { state, correction: null };

  const next = structuredClone(state);
  let correction = null;

  if (before !== undefined) {
    delete next.memberOf[tab.id];
    if (previousGroupStillExists) {
      next.pulledOut[tab.id] = true;
      correction = "pulledOut";
    } else if (next.groups[before]) {
      next.groups[before].ungroupedTabs += 1;
    }
  }
  if (next.groups[after]) {
    next.memberOf[tab.id] = after;
    delete next.pulledOut[tab.id];
  }
  return { state: next, correction };
}

// A Tabby group is gone. Before keepAfterMs this is either the user ungrouping
// it (some of its tabs are still open) or the tabs being closed, which says
// nothing about the grouping and stays out of the keep rate.
//   outcome: "kept" | "dissolved" | "closed" | null (already settled or unknown)
export function recordGroupRemoved(state, groupId, openMemberCount, now, rules = TASK_GROUP_RULES) {
  const record = state.groups[groupId];
  if (!record) return { state, outcome: null };

  const next = structuredClone(state);
  delete next.groups[groupId];
  for (const [tabId, gid] of Object.entries(next.memberOf)) {
    if (gid === groupId) delete next.memberOf[tabId];
  }

  let outcome = null;
  if (!record.settled) {
    if (now - record.createdAt >= rules.keepAfterMs) outcome = "kept";
    else outcome = record.ungroupedTabs > 0 || openMemberCount > 0 ? "dissolved" : "closed";
  }
  return { state: next, outcome };
}

// Tabby groups still open keepAfterMs after creation count as kept, once.
export function settleKeptGroups(state, liveGroupIds, now, rules = TASK_GROUP_RULES) {
  const live = new Set(liveGroupIds.map(String));
  const due = Object.entries(state.groups)
    .filter(([id, g]) => !g.settled && live.has(id) && now - g.createdAt >= rules.keepAfterMs)
    .map(([id]) => id);
  if (due.length === 0) return { state, kept: 0 };

  const next = structuredClone(state);
  for (const id of due) next.groups[id].settled = true;
  return { state: next, kept: due.length };
}

// ─── Prototype stats (OKR-3, OKR-4) ───────────────────────────────────────────
// Counts only: no URLs, titles or tab IDs. Kept in storage.local so two weeks
// of dogfooding survive browser restarts.

export function emptyTaskGroupStats(now) {
  return {
    since: now,
    created: 0, joined: 0,
    kept: 0, dissolved: 0, closed: 0,
    renamed: 0, recolored: 0, pulledOut: 0,
    shareSamples: 0, shareSum: 0,
  };
}

export function addToStats(stats, delta) {
  const next = { ...stats };
  for (const [key, value] of Object.entries(delta)) next[key] = (next[key] ?? 0) + value;
  return next;
}

// Share of the tabs that can be grouped (not pinned) that sit in any group.
// null when there is nothing to measure.
export function groupedShare(tabs) {
  const groupable = tabs.filter(t => !t.pinned);
  if (groupable.length === 0) return null;
  return groupable.filter(t => t.groupId !== TAB_GROUP_ID_NONE).length / groupable.length;
}

// Keep rate leaves out groups closed with their tabs and groups not yet
// settled: neither says whether the grouping was right.
export function summarizeTaskGroupStats(stats) {
  const judged = stats.kept + stats.dissolved;
  return {
    created: stats.created,
    kept: stats.kept,
    judged,
    keepRate: judged > 0 ? stats.kept / judged : null,
    corrections: stats.renamed + stats.recolored + stats.pulledOut + stats.dissolved,
    averageShare: stats.shareSamples > 0 ? stats.shareSum / stats.shareSamples : null,
  };
}

// ─── Undo (INV-3) ─────────────────────────────────────────────────────────────
//
// Every change Tabby makes to tabs and groups is logged so the user can take
// it back from the popup. Kinds:
//   { kind: "group", source: "site" | "task", groups: [{ groupId, title, created, tabIds }] }
//   { kind: "sleep", source: "manual" | "timer", tabIds }
//   { kind: "restore", snapshotId, tabIds }
//   { kind: "archive", entryIds }   undone by reopening what is still archived
// plus id, at and, once taken back, undoneAt. Tab and group IDs only last one
// browser session, and so does the log.

export const UNDO_LOG_LIMIT = 20;

export function recordAction(log, action, limit = UNDO_LOG_LIMIT) {
  return [action, ...log].slice(0, limit);
}

export function markActionUndone(log, actionId, now) {
  return log.map(a => (a.id === actionId ? { ...a, undoneAt: now } : a));
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function describeAction(action) {
  if (action.kind === "group") {
    const tabs = action.groups.reduce((n, g) => n + g.tabIds.length, 0);
    if (action.source === "site") return `Grouped ${plural(tabs, "tab")} by site`;
    const [group] = action.groups;
    return group.created
      ? `Grouped ${plural(tabs, "tab")} as "${group.title}"`
      : `Added ${plural(tabs, "tab")} to "${group.title}"`;
  }
  if (action.kind === "sleep") {
    return `Put ${plural(action.tabIds.length, action.source === "timer" ? "idle tab" : "tab")} to sleep`;
  }
  if (action.kind === "restore") return `Reopened ${plural(action.tabIds.length, "tab")} from a snapshot`;
  if (action.kind === "archive") return `Archived ${plural(action.entryIds.length, "tab")}`;
  return "Unknown change";
}

// What taking an action back does now. Only what is still the way Tabby left
// it is reverted: a tab the user has since moved to another group stays there,
// a tab already awake is not reloaded, a restored tab already closed is gone.
// Closing restored tabs, not their windows, keeps tabs the user opened in
// those windows since.
export function planUndo(action, liveTabs) {
  const byId = new Map(liveTabs.map(t => [t.id, t]));
  const plan = { ungroup: [], wake: [], close: [] };

  if (action.kind === "group") {
    for (const group of action.groups) {
      for (const id of group.tabIds) {
        if (byId.get(id)?.groupId === group.groupId) plan.ungroup.push(id);
      }
    }
  } else if (action.kind === "sleep") {
    plan.wake = action.tabIds.filter(id => byId.get(id)?.discarded);
  } else if (action.kind === "restore") {
    plan.close = action.tabIds.filter(id => byId.has(id));
  }
  return plan;
}

export function isEmptyUndoPlan(plan) {
  return plan.ungroup.length + plan.wake.length + plan.close.length === 0;
}

// Messages come from the popup, so their actions are checked before use.
export function isValidAction(action) {
  const ids = list => Array.isArray(list) && list.every(Number.isInteger);
  if (!action || typeof action !== "object") return false;
  if (action.kind === "group") {
    return Array.isArray(action.groups) && action.groups.every(g => Number.isInteger(g.groupId) && ids(g.tabIds));
  }
  if (action.kind === "sleep" || action.kind === "restore") return ids(action.tabIds);
  if (action.kind === "archive") {
    return Array.isArray(action.entryIds) && action.entryIds.every(id => typeof id === "string");
  }
  return false;
}

// "just now", "4 min ago", then the time of day.
export function formatActionTime(at, now = Date.now()) {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const d = new Date(at);
  return `at ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

// ─── Clean-up digest (E03) ────────────────────────────────────────────────────

export const STALE_OPTIONS = [
  { label: "3 days",  days: 3 },
  { label: "7 days",  days: 7 },
  { label: "14 days", days: 14 },
  { label: "30 days", days: 30 },
];
export const DEFAULT_STALE_DAYS = 7;

export const DIGEST_FREQUENCIES = [
  { label: "Weekly", value: "weekly", ms: 7 * 24 * 60 * 60 * 1000 },
  { label: "Daily",  value: "daily",  ms: 24 * 60 * 60 * 1000 },
  { label: "Never",  value: "off",    ms: null },
];
export const DEFAULT_DIGEST_FREQUENCY = "weekly";

const DAY_MS = 24 * 60 * 60 * 1000;

export function resolveStaleDays(stored) {
  return STALE_OPTIONS.some(o => o.days === stored) ? stored : DEFAULT_STALE_DAYS;
}

export function resolveDigestFrequency(stored) {
  return DIGEST_FREQUENCIES.find(f => f.value === stored) ?? DIGEST_FREQUENCIES.find(f => f.value === DEFAULT_DIGEST_FREQUENCY);
}

// Query parameters that only say where a click came from. Generic names such
// as "ref" or "si" stay: some sites use them for real (GitHub's ?ref=branch).
const TRACKING_PARAMS = new Set([
  "fbclid", "gclid", "gclsrc", "dclid", "msclkid", "yclid", "twclid", "igshid",
  "mc_cid", "mc_eid", "_ga", "_gl", "_hsenc", "_hsmi", "mkt_tok", "vero_id",
  "oly_anon_id", "oly_enc_id", "rb_clickid", "s_cid", "wickedid", "ref_src",
]);

// E03-R2 (OQ-14): two tabs are the same page when their URLs match after
// dropping the fragment and tracking parameters, ignoring parameter order and
// a trailing slash. Hosts are compared as they are, so www.example.com and
// example.com stay apart. Returns null for anything that is not http(s).
export function normalizeUrlForDuplicates(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;

  const params = [...u.searchParams]
    .filter(([key]) => !/^utm_/i.test(key) && !TRACKING_PARAMS.has(key.toLowerCase()))
    .sort(([a, av], [b, bv]) => (a === b ? av.localeCompare(bv) : a.localeCompare(b)));
  const query = params.length ? `?${new URLSearchParams(params)}` : "";
  const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, "") : u.pathname;
  return `${u.protocol}//${u.host}${path}${query}`;
}

// Tabs the clean-up may ever suggest closing: web pages the user is not
// looking at, has not pinned and that are not playing sound.
function isCleanupCandidate(tab) {
  return isWebUrl(tab.url) && !tab.pinned && !tab.active && !tab.audible;
}

// When the user last used a tab. A tab reopened by Tabby's restore reports the
// time it was reopened, so until the user opens it again it keeps the age it
// had in the snapshot. restoredAges: tabId -> { lastAccessed, restoredAt }.
export const RESTORE_GRACE_MS = 10_000;

export function effectiveLastAccessed(tab, restoredAges = {}) {
  const restored = restoredAges[tab.id];
  if (restored && restored.lastAccessed && (tab.lastAccessed ?? 0) <= restored.restoredAt + RESTORE_GRACE_MS) {
    return restored.lastAccessed;
  }
  return tab.lastAccessed ?? null;
}

// For each page open more than once, which copy stays and which are extra.
// The copy kept is the one the user is on, else a pinned one, else one
// playing sound, else the most recently used. Extras are only ever cleanup
// candidates, so a pinned duplicate is never suggested.
export function findDuplicates(tabs, restoredAges = {}) {
  const byPage = new Map();
  for (const tab of tabs) {
    const key = normalizeUrlForDuplicates(tab.url);
    if (!key) continue;
    if (!byPage.has(key)) byPage.set(key, []);
    byPage.get(key).push(tab);
  }

  const rank = tab => [
    tab.active ? 1 : 0, tab.pinned ? 1 : 0, tab.audible ? 1 : 0, effectiveLastAccessed(tab, restoredAges) ?? 0,
  ];
  const better = (a, b) => {
    const [ra, rb] = [rank(a), rank(b)];
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] > rb[i];
    return a.id < b.id;
  };

  const duplicates = [];
  for (const copies of byPage.values()) {
    if (copies.length < 2) continue;
    const keep = copies.reduce((best, tab) => (better(tab, best) ? tab : best));
    const extras = copies.filter(t => t !== keep && isCleanupCandidate(t));
    if (extras.length) duplicates.push({ keepId: keep.id, extraIds: extras.map(t => t.id) });
  }
  return duplicates;
}

// The digest: tabs idle for staleDays or more, and extra copies of pages open
// twice. A tab is listed once, as a duplicate if it is both.
//   stale: [{ id, idleDays }] oldest first
export function buildDigest(tabs, { staleDays, now, restoredAges = {} }) {
  const duplicates = findDuplicates(tabs, restoredAges);
  const extraIds = new Set(duplicates.flatMap(d => d.extraIds));

  const stale = tabs
    .filter(t => isCleanupCandidate(t) && !extraIds.has(t.id))
    .map(t => ({ id: t.id, lastAccessed: effectiveLastAccessed(t, restoredAges) }))
    .filter(t => t.lastAccessed !== null && now - t.lastAccessed >= staleDays * DAY_MS)
    .sort((a, b) => a.lastAccessed - b.lastAccessed)
    .map(t => ({ id: t.id, idleDays: Math.floor((now - t.lastAccessed) / DAY_MS) }));

  return { stale, duplicates, count: stale.length + extraIds.size };
}

// E03-R3: the icon badge only appears once per period, and goes away when
// the user opens the digest. Never seen counts as due.
export function isDigestDue({ frequency, seenAt, now }) {
  const { ms } = resolveDigestFrequency(frequency);
  if (ms === null) return false;
  return seenAt == null || now - seenAt >= ms;
}

export function badgeText(count) {
  if (count <= 0) return "";
  return count > 99 ? "99+" : String(count);
}

// ─── Archive (E03) ────────────────────────────────────────────────────────────
// Newest first. Entry: { id, url, title, groupName, groupColor, archivedAt,
// batchId }. Tabs archived together share a batchId, which is how a whole
// archived group is restored at once.

export const ARCHIVE_LIMITS = {
  entries: 2000,
  // QB-3: snapshots get 7 MB, so the archive's share keeps Tabby under 8 MB.
  bytes: 900 * 1024,
};

export function buildArchiveEntries(tabs, groupsById, { now, batchId, makeId }) {
  return tabs.filter(t => isWebUrl(t.url)).map(t => {
    const group = groupsById.get(t.groupId);
    return {
      id: makeId(),
      url: t.url,
      title: t.title || t.url,
      groupName: group ? (group.title || "") : null,
      groupColor: group ? group.color : null,
      archivedAt: now,
      batchId,
    };
  });
}

// Adds entries on top while both limits allow, and never drops an entry that
// is already archived: its tab is closed, so the entry is the only copy left.
// Entries that do not fit are left out, confirmArchived does not find them
// and their tabs stay open. The user makes room by deleting old entries.
export function addToArchive(archive, entries, limits = ARCHIVE_LIMITS) {
  const sizeOf = value => new TextEncoder().encode(JSON.stringify(value)).length;
  let bytes = sizeOf(archive);
  const fitting = [];
  for (const entry of entries) {
    // One comma per entry joined to the array.
    const added = sizeOf(entry) + 1;
    if (archive.length + fitting.length >= limits.entries || bytes + added > limits.bytes) break;
    fitting.push(entry);
    bytes += added;
  }
  return [...fitting, ...archive];
}

// INV-4: a tab may be closed only once its entry is in the archive as read
// back from storage. Returns the IDs of the entries that are.
export function confirmArchived(storedArchive, entries) {
  const stored = new Map((storedArchive ?? []).map(e => [e.id, e]));
  return entries.filter(e => stored.get(e.id)?.url === e.url).map(e => e.id);
}

export function removeFromArchive(archive, entryIds) {
  const drop = new Set(entryIds);
  return archive.filter(e => !drop.has(e.id));
}

// E03-R5: every word of the query must appear in the title or the URL.
export function searchArchive(archive, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return archive;
  return archive.filter(e => {
    const text = `${e.title} ${e.url}`.toLowerCase();
    return words.every(w => text.includes(w));
  });
}

// The entries archived from the same group in the same batch as `entry`.
export function archivedGroupOf(archive, entry) {
  if (entry.groupName === null) return [entry];
  return archive.filter(e => e.batchId === entry.batchId && e.groupName === entry.groupName && e.groupColor === entry.groupColor);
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
        // Kept so a restored tab keeps its age for the clean-up digest (E03).
        lastAccessed: t.lastAccessed,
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
      tabs.push({
        url: tab.url, pinned: Boolean(tab.pinned), groupId: group ? group.id : TAB_GROUP_ID_NONE,
        lastAccessed: tab.lastAccessed ?? null,
      });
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
  autoGroupEnabled:   "settings.autoGroup",
  taskGroupStats:     "prototype.taskGroupStats",
  // storage.session (memory only, cleared when the browser closes)
  accessTimes:        "tabAccessTimes",
  tabbyDiscarded:     "tabbyDiscarded",
  ownedGroups:        "tabbyOwnedGroups",
  browserSession:     "browserSession",
  lastRestored:       "lastRestoredSnapshotId",
  taskState:          "taskGroupingState",
  undoLog:            "undoLog",
  restoredAges:       "restoredAges",
  // E03 (storage.local)
  archive:            "archive",
  staleDays:          "settings.staleDays",
  digestFrequency:    "settings.digestFrequency",
  digestSeenAt:       "digestSeenAt",
};

// Everything Tabby collects about the user's browsing, removed when consent is
// declined or withdrawn. The consent and onboarding flags stay: they record the
// user's choice, not their browsing.
export const COLLECTED_LOCAL_KEYS = [
  STORAGE_KEYS.hibernateAfterMs, STORAGE_KEYS.snapshots, STORAGE_KEYS.lastSession,
  STORAGE_KEYS.autoGroupEnabled, STORAGE_KEYS.taskGroupStats,
  STORAGE_KEYS.archive, STORAGE_KEYS.staleDays, STORAGE_KEYS.digestFrequency, STORAGE_KEYS.digestSeenAt,
];
export const COLLECTED_SESSION_KEYS = [
  STORAGE_KEYS.accessTimes, STORAGE_KEYS.tabbyDiscarded, STORAGE_KEYS.ownedGroups,
  STORAGE_KEYS.browserSession, STORAGE_KEYS.lastRestored, STORAGE_KEYS.taskState,
  STORAGE_KEYS.undoLog, STORAGE_KEYS.restoredAges,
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
