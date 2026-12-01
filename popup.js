/**
 * popup.js
 * Handles rendering the tab list, search filtering, per-tab hibernation,
 * stats, settings, the snapshot history, and the first-run disclosure and
 * consent.
 */

import {
  COLLECTED_LOCAL_KEYS,
  COLLECTED_SESSION_KEYS,
  CONSENT_VERSION,
  DIGEST_FREQUENCIES,
  STALE_OPTIONS,
  HIBERNATE_OPTIONS,
  STORAGE_KEYS,
  archivedGroupOf,
  buildDigest,
  countTabs,
  describeAction,
  describeSnapshot,
  displayName,
  escapeHtml,
  findOwnedDomainGroups,
  findPreviousSessionSnapshot,
  formatActionTime,
  formatSessionTime,
  formatUrl,
  groupedShare,
  hasConsent,
  isSleepCandidate,
  isWebUrl,
  migrateLegacySession,
  needsConsentDecision,
  planDomainGrouping,
  resolveDigestFrequency,
  resolveHibernateAfterMs,
  resolveStaleDays,
  searchArchive,
  summarizeSnapshot,
  summarizeTaskGroupStats,
} from "./lib/core.js";

// ─── Constants ───────────────────────────────────────────────────────────────

const GROUP_COLOR_CSS = {
  grey:   "#5f6368",
  gray:   "#5f6368", // alias: the Chrome API says "grey", but guard against variation
  blue:   "#1a73e8",
  red:    "#d93025",
  yellow: "#f9ab00",
  green:  "#1e8e3e",
  pink:   "#d01884",
  purple: "#a142f4",
  cyan:   "#007b83",
};
const FAVICON_FALLBACK = `
  <div class="favicon-placeholder">
    <svg viewBox="0 0 10 10" xmlns="http://www.w3.org/2000/svg">
      <rect x="1" y="1" width="8" height="6" rx="1" fill="none" stroke="currentColor" stroke-width="1.2"/>
      <rect x="1" y="1" width="8" height="2" rx="1"/>
    </svg>
  </div>
`.trim();

// ─── State ────────────────────────────────────────────────────────────────────

let allWindows   = [];          // chrome.windows with nested tabs
let allTabs      = [];          // flat list of all tabs
let allTabGroups = new Map();   // groupId → TabGroup
let query        = "";          // current search string
let consentGranted = false;     // see hasConsent; nothing is stored without it

// ─── Init ─────────────────────────────────────────────────────────────────────

document.addEventListener("DOMContentLoaded", async () => {
  setupSearch();
  setupHibernateAll();
  setupGroupTabs();
  setupOnboardingControls();
  setupSettings();
  setupHistory();
  setupChanges();
  setupCleanup();

  // Consent decides what the rest of the popup shows, so it loads first.
  const store = await chrome.storage.local.get([STORAGE_KEYS.consent, STORAGE_KEYS.onboardingComplete]);
  consentGranted = hasConsent(store[STORAGE_KEYS.consent]);
  if (needsConsentDecision(store[STORAGE_KEYS.consent])) {
    // Someone who already went through the tour only needs the disclosure.
    openOnboarding(store[STORAGE_KEYS.onboardingComplete] ? DISCLOSURE_STEP : 0);
  }

  loadTabs();
  loadSession();
});

// ─── Onboarding ───────────────────────────────────────────────────────────────

const ONBOARDING_STEP_COUNT = 4;
const DISCLOSURE_STEP = ONBOARDING_STEP_COUNT - 1; // last step: what Tabby stores, and consent
let onboardingStep = 0;

function setupOnboardingControls() {
  // Skip jumps to the disclosure: the tour is optional, the decision is not.
  document.getElementById("onboarding-skip").addEventListener("click", () => {
    setOnboardingStep(DISCLOSURE_STEP);
  });
  document.getElementById("onboarding-back").addEventListener("click", () => {
    if (onboardingStep > 0) setOnboardingStep(onboardingStep - 1);
  });
  document.getElementById("onboarding-next").addEventListener("click", () => {
    if (onboardingStep < DISCLOSURE_STEP) setOnboardingStep(onboardingStep + 1);
  });
  document.getElementById("consent-allow").addEventListener("click", () => decideConsent(true));
  document.getElementById("consent-decline").addEventListener("click", () => decideConsent(false));
}

function openOnboarding(step) {
  document.body.classList.add("onboarding-open");
  document.getElementById("onboarding").classList.remove("hidden");
  setOnboardingStep(step);
}

function setOnboardingStep(index) {
  onboardingStep = index;
  const atDisclosure = index === DISCLOSURE_STEP;

  document.querySelectorAll(".onboarding-step").forEach((el, i) => {
    el.classList.toggle("active", i === index);
  });

  document.querySelectorAll(".onboarding-dot").forEach((el, i) => {
    el.classList.toggle("active", i === index);
  });

  // On the disclosure the footer swaps Next and the dots for the choice itself.
  document.getElementById("onboarding-next").classList.toggle("hidden", atDisclosure);
  document.getElementById("onboarding-dots").classList.toggle("hidden", atDisclosure);
  document.getElementById("consent-actions").classList.toggle("hidden", !atDisclosure);
  document.getElementById("onboarding-skip").style.visibility = atDisclosure ? "hidden" : "visible";
  document.getElementById("onboarding-back").style.visibility = index === 0 ? "hidden" : "visible";
}

async function decideConsent(granted) {
  consentGranted = granted;
  await chrome.storage.local.set({
    [STORAGE_KEYS.consent]: { status: granted ? "granted" : "declined", version: CONSENT_VERSION, decidedAt: Date.now() },
    [STORAGE_KEYS.onboardingComplete]: true,
  });
  if (!granted) await deleteCollectedData();

  document.body.classList.remove("onboarding-open");
  document.getElementById("onboarding").classList.add("hidden");
  document.getElementById("settings").classList.add("hidden");
  document.getElementById("history").classList.add("hidden");
  loadTabs();
  loadSession();
}

// The service worker also clears on withdrawal; doing it here keeps the
// popup from showing a session that is about to disappear.
async function deleteCollectedData() {
  await Promise.all([
    chrome.storage.local.remove(COLLECTED_LOCAL_KEYS),
    chrome.storage.session.remove(COLLECTED_SESSION_KEYS),
  ]);
}

// ─── Settings ─────────────────────────────────────────────────────────────────

function setupSettings() {
  const select = document.getElementById("setting-hibernate-after");
  select.innerHTML = HIBERNATE_OPTIONS
    .map(option => `<option value="${option.ms}">${escapeHtml(option.label)}</option>`)
    .join("");
  select.addEventListener("change", () => {
    chrome.storage.local.set({ [STORAGE_KEYS.hibernateAfterMs]: Number(select.value) });
  });

  const staleSelect = document.getElementById("setting-stale-days");
  staleSelect.innerHTML = STALE_OPTIONS
    .map(option => `<option value="${option.days}">${escapeHtml(option.label)}</option>`).join("");
  staleSelect.addEventListener("change", () => {
    chrome.storage.local.set({ [STORAGE_KEYS.staleDays]: Number(staleSelect.value) });
  });
  const reminderSelect = document.getElementById("setting-digest-frequency");
  reminderSelect.innerHTML = DIGEST_FREQUENCIES
    .map(f => `<option value="${f.value}">${escapeHtml(f.label)}</option>`).join("");
  reminderSelect.addEventListener("change", () => {
    chrome.storage.local.set({ [STORAGE_KEYS.digestFrequency]: reminderSelect.value });
  });

  const autoGroup = document.getElementById("setting-auto-group");
  autoGroup.addEventListener("change", () => {
    chrome.storage.local.set({ [STORAGE_KEYS.autoGroupEnabled]: autoGroup.checked });
  });
  // The service worker writes the stats, including the first time the
  // prototype is switched on, so follow its writes while the panel is open.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !(STORAGE_KEYS.taskGroupStats in changes)) return;
    if (!document.getElementById("settings").classList.contains("hidden")) renderTaskGroupStats();
  });

  document.getElementById("btn-settings").addEventListener("click", openSettings);
  document.getElementById("settings-close").addEventListener("click", () => {
    document.getElementById("settings").classList.add("hidden");
  });
  document.getElementById("settings-data-action").addEventListener("click", () => {
    if (consentGranted) decideConsent(false);
    else openOnboarding(DISCLOSURE_STEP);
  });
}

async function openSettings() {
  const store = await chrome.storage.local.get(STORAGE_KEYS.hibernateAfterMs);
  const select = document.getElementById("setting-hibernate-after");
  select.value = String(resolveHibernateAfterMs(store[STORAGE_KEYS.hibernateAfterMs]));
  select.disabled = !consentGranted;

  const cleanupStore = await chrome.storage.local.get([STORAGE_KEYS.staleDays, STORAGE_KEYS.digestFrequency]);
  const staleSelect = document.getElementById("setting-stale-days");
  staleSelect.value = String(resolveStaleDays(cleanupStore[STORAGE_KEYS.staleDays]));
  staleSelect.disabled = !consentGranted;
  const reminderSelect = document.getElementById("setting-digest-frequency");
  reminderSelect.value = resolveDigestFrequency(cleanupStore[STORAGE_KEYS.digestFrequency]).value;
  reminderSelect.disabled = !consentGranted;

  const autoGroupStore = await chrome.storage.local.get(STORAGE_KEYS.autoGroupEnabled);
  const autoGroup = document.getElementById("setting-auto-group");
  autoGroup.checked = consentGranted && autoGroupStore[STORAGE_KEYS.autoGroupEnabled] === true;
  autoGroup.disabled = !consentGranted;
  await renderTaskGroupStats();

  document.getElementById("setting-hibernate-hint").hidden = consentGranted;
  document.getElementById("settings-data-status").textContent = consentGranted
    ? "Tabby keeps snapshots of your tabs from about the last week, your settings and, until Chrome closes, when you last used each tab. All of it stays on this device."
    : "Tabby is not storing anything. Auto-sleep and session saving are off.";
  document.getElementById("settings-data-action").textContent = consentGranted
    ? "Turn off and delete data"
    : "Turn on";

  document.getElementById("settings").classList.remove("hidden");
}

// Prototype numbers for the E01 dogfood decision (see the PRD). Shown once
// the prototype has been switched on at least once.
async function renderTaskGroupStats() {
  const store = await chrome.storage.local.get(STORAGE_KEYS.taskGroupStats);
  const stats = store[STORAGE_KEYS.taskGroupStats];
  const panel = document.getElementById("auto-group-stats");
  panel.hidden = !consentGranted || !stats;
  if (panel.hidden) return;

  const summary = summarizeTaskGroupStats(stats);
  const percent = share => `${Math.round(share * 100)}%`;
  const tabs = await chrome.tabs.query({ windowType: "normal" });
  const shareNow = groupedShare(tabs);

  document.getElementById("stat-created").textContent = String(summary.created);
  document.getElementById("stat-kept").textContent = summary.keepRate === null
    ? "not yet"
    : `${summary.kept} of ${summary.judged} (${percent(summary.keepRate)})`;
  document.getElementById("stat-fixes").textContent =
    `${stats.renamed} renamed, ${stats.recolored} recolored, ${stats.pulledOut} pulled out, ${stats.dissolved} ungrouped`;
  document.getElementById("stat-share").textContent = [
    shareNow === null ? null : `${percent(shareNow)} now`,
    summary.averageShare === null ? null : `${percent(summary.averageShare)} average`,
  ].filter(Boolean).join(", ") || "no tabs";
  document.getElementById("stat-since").textContent =
    `Counting since ${new Date(stats.since).toLocaleDateString()}. Only counts are kept, never which tabs or sites.`;
}

// ─── Load tabs ────────────────────────────────────────────────────────────────

async function loadTabs() {
  try {
    const windows = await chrome.windows.getAll({ populate: true });
    allWindows = windows;
    allTabs    = windows.flatMap(w => w.tabs);

    const groupArrays = await Promise.all(
      windows.map(w => chrome.tabGroups.query({ windowId: w.id }))
    );
    allTabGroups = new Map(groupArrays.flat().map(g => [g.id, g]));

    render();
    await updateStats();
    await loadCleanup();
  } catch (err) {
    document.getElementById("tab-list").innerHTML =
      `<div class="empty">Could not load tabs.<br>${err.message}</div>`;
  }
}

// ─── Render ───────────────────────────────────────────────────────────────────

function render() {
  const list = document.getElementById("tab-list");
  const q = query.toLowerCase().trim();

  const filteredWindows = allWindows.map(w => ({
    ...w,
    tabs: w.tabs.filter(t =>
      !q ||
      t.title?.toLowerCase().includes(q) ||
      t.url?.toLowerCase().includes(q)
    ),
  })).filter(w => w.tabs.length > 0);

  if (filteredWindows.length === 0) {
    list.innerHTML = `<div class="empty">No tabs match "${escapeHtml(query)}"</div>`;
    return;
  }

  const multiWindow = allWindows.length > 1;

  list.innerHTML = filteredWindows.map((w, wIndex) => {
    // Bucket tabs: groups in tab-bar order, ungrouped tabs at the bottom
    const groupBuckets = new Map(); // groupId → { group, tabs[] }
    const ungroupedTabs = [];

    for (const tab of w.tabs) {
      const grp = tab.groupId !== -1 ? allTabGroups.get(tab.groupId) : null;
      if (grp) {
        if (!groupBuckets.has(tab.groupId)) {
          groupBuckets.set(tab.groupId, { group: grp, tabs: [] });
        }
        groupBuckets.get(tab.groupId).tabs.push(tab);
      } else {
        ungroupedTabs.push(tab);
      }
    }

    let tabsHtml = "";
    for (const { group, tabs } of groupBuckets.values()) {
      tabsHtml += renderGroupHeader(group);
      tabsHtml += tabs.map(t => renderTab(t, group)).join("");
    }
    tabsHtml += ungroupedTabs.map(t => renderTab(t, null)).join("");

    return `
      <div class="window-group">
        ${multiWindow
          ? `<div class="window-label">Window ${wIndex + 1} &middot; ${w.tabs.length} tab${w.tabs.length !== 1 ? "s" : ""}</div>`
          : ""}
        ${tabsHtml}
      </div>
    `;
  }).join("");

  // Replace broken favicons without inline handlers (MV3 CSP compliance)
  list.querySelectorAll("img.favicon").forEach(img => {
    img.addEventListener("error", () => {
      img.outerHTML = FAVICON_FALLBACK;
    }, { once: true });
  });

  // Attach click handlers after rendering
  list.querySelectorAll(".tab-row[data-tab-id]").forEach(row => {
    const tabId = parseInt(row.dataset.tabId);

    row.addEventListener("click", e => {
      if (e.target.closest(".btn-hibernate")) return;
      focusTab(tabId, parseInt(row.dataset.windowId));
    });

    const btn = row.querySelector(".btn-hibernate");
    if (btn) {
      btn.addEventListener("click", e => {
        e.stopPropagation();
        hibernateTab(tabId);
      });
    }
  });
}

function renderGroupHeader(group) {
  const color = GROUP_COLOR_CSS[group.color] || "#5f6368";
  const name  = displayName(group.title);
  return `<div class="tab-group-header">
    <span class="tab-group-dot" style="background:${color}"></span>
    <span class="badge tab-group-name" style="background:${color};color:#fff">${escapeHtml(name)}</span>
  </div>`;
}

// Favicons come from Chrome's local favicon cache (the "favicon" permission)
// instead of tab.favIconUrl, which points at the site's server: loading it
// from the popup sends a request to every site with a tab open. Size 32 keeps
// the 16px icon sharp on high-DPI screens.
function faviconUrl(pageUrl) {
  if (!isWebUrl(pageUrl)) return null;
  const url = new URL(chrome.runtime.getURL("/_favicon/"));
  url.searchParams.set("pageUrl", pageUrl);
  url.searchParams.set("size", "32");
  return url.toString();
}

function renderTab(tab, group) {
  const isActive    = tab.active;
  const isDiscarded = tab.discarded;
  const isPinned    = tab.pinned;

  const classes = [
    "tab-row",
    group       ? "in-group"     : "",
    isActive    ? "is-active"    : "",
    isDiscarded ? "is-discarded" : "",
  ].filter(Boolean).join(" ");

  const faviconSrc = faviconUrl(tab.url);
  const favicon = faviconSrc
    ? `<img class="favicon" src="${escapeHtml(faviconSrc)}" alt=""/>`
    : FAVICON_FALLBACK;

  const title = tab.title || "Untitled";
  const url   = formatUrl(tab.url || "");

  const groupColor = GROUP_COLOR_CSS[group?.color] || "#5f6368";

  const badges = [
    isActive    ? `<span class="badge badge-active">Active</span>`  : "",
    isDiscarded ? `<span class="badge badge-sleep">Sleeping</span>` : "",
    isPinned    ? `<span class="badge badge-pinned">Pinned</span>`  : "",
  ].filter(Boolean).join("");

  // Disable hibernate for: active tab, pinned tab, already discarded
  const canHibernate = !isActive && !isPinned && !isDiscarded;

  return `
    <div class="${classes}" data-tab-id="${tab.id}" data-window-id="${tab.windowId}" title="${escapeHtml(title)}"${group ? ` style="--group-tint:${groupColor}"` : ""}>
      ${favicon}
      <div class="tab-info">
        <div class="tab-title">${escapeHtml(title)}</div>
        <div class="tab-url">${escapeHtml(url)}</div>
      </div>
      <div class="tab-badges">${badges}</div>
      <button
        class="btn-hibernate"
        ${canHibernate ? "" : "disabled"}
        title="${isActive ? "Can't hibernate the active tab" : isPinned ? "Can't hibernate pinned tabs" : isDiscarded ? "Already sleeping" : "Hibernate this tab"}"
      >Sleep</button>
    </div>
  `;
}

// ─── Actions ──────────────────────────────────────────────────────────────────

async function focusTab(tabId, windowId) {
  try {
    await chrome.tabs.update(tabId, { active: true });
    await chrome.windows.update(windowId, { focused: true });
    window.close(); // close popup after switching
  } catch (err) {
    console.error("focusTab error:", err);
  }
}

// Discards go through the service worker so it can record which sleeping
// tabs are Tabby's for the stats.
function requestDiscard(tabIds) {
  return chrome.runtime.sendMessage({ type: "tabby:discard", tabIds });
}

async function hibernateTab(tabId) {
  try {
    offerUndo((await requestDiscard([tabId]))?.action);
  } catch (err) {
    console.error("hibernateTab error:", err);
  }
  await loadTabs();
}

async function hibernateAllInactive() {
  const btn = document.getElementById("btn-hibernate-all");
  if (btn) { btn.disabled = true; btn.textContent = "Hibernating..."; }

  try {
    offerUndo((await requestDiscard(allTabs.filter(isSleepCandidate).map(t => t.id)))?.action);
  } catch (err) {
    console.error("hibernateAllInactive error:", err);
  }

  await loadTabs();
  if (btn) { btn.disabled = false; btn.textContent = "Hibernate inactive"; }
}

// ─── Search ───────────────────────────────────────────────────────────────────

function setupSearch() {
  const input = document.getElementById("search");
  input.addEventListener("input", e => {
    query = e.target.value;
    render();
  });

  // Keyboard: Escape clears search
  input.addEventListener("keydown", e => {
    if (e.key === "Escape") {
      query = "";
      input.value = "";
      render();
    }
  });

  // Auto-focus search on open
  input.focus();
}

function setupHibernateAll() {
  document.getElementById("btn-hibernate-all")
    .addEventListener("click", hibernateAllInactive);
}

function setupGroupTabs() {
  document.getElementById("btn-group-tabs")
    .addEventListener("click", groupTabsByDomain);
}

// Saves the owned-group record, dropping groups that no longer exist so the
// record does not grow for the rest of the browser session.
async function saveOwnedGroups(ownedGroupTitles) {
  const liveIds = new Set((await chrome.tabGroups.query({})).map(g => String(g.id)));
  const pruned = Object.fromEntries(
    Object.entries(ownedGroupTitles).filter(([id]) => liveIds.has(id))
  );
  await chrome.storage.session.set({ [STORAGE_KEYS.ownedGroups]: pruned });
}

async function groupTabsByDomain() {
  const btn = document.getElementById("btn-group-tabs");
  if (btn) { btn.disabled = true; btn.textContent = "Grouping..."; }

  const GROUP_COLORS = ["blue", "purple", "green", "red", "yellow", "pink", "cyan", "grey"];

  // Group IDs are only valid within one browser session, like tab IDs, so the
  // record of which groups Tabby created lives in storage.session. After a
  // restart Tabby treats every existing group as the user's and leaves it alone.
  // Without consent nothing is recorded, so Tabby owns no groups: it still
  // groups loose tabs, and never touches a group again once created.
  let ownedGroupTitles = null;
  const changes = []; // for undo: { groupId, title, created, tabIds }

  try {
    const store = consentGranted ? await chrome.storage.session.get(STORAGE_KEYS.ownedGroups) : {};
    ownedGroupTitles = store[STORAGE_KEYS.ownedGroups] || {};

    for (const win of allWindows) {
      const [groups, tabs] = await Promise.all([
        chrome.tabGroups.query({ windowId: win.id }),
        chrome.tabs.query({ windowId: win.id }),
      ]);
      const { addTo, create } = planDomainGrouping(tabs, findOwnedDomainGroups(groups, ownedGroupTitles));

      for (const { groupId, tabIds } of addTo) {
        await chrome.tabs.group({ tabIds, groupId });
        changes.push({ groupId, title: ownedGroupTitles[groupId], created: false, tabIds });
      }

      // New groups only get a color at creation; existing groups keep theirs.
      let colorIndex = groups.length;
      for (const { domain, tabIds } of create) {
        const groupId = await chrome.tabs.group({ tabIds, createProperties: { windowId: win.id } });
        const color = GROUP_COLORS[colorIndex++ % GROUP_COLORS.length];
        changes.push({ groupId, title: domain, created: true, tabIds });
        await chrome.tabGroups.update(groupId, { title: domain, color });
        ownedGroupTitles[groupId] = domain;
      }
    }
  } catch (err) {
    console.error("groupTabsByDomain error:", err);
  } finally {
    // Runs even after a partial failure, so groups created before the error
    // are still recorded as Tabby's.
    if (ownedGroupTitles && consentGranted) {
      await saveOwnedGroups(ownedGroupTitles).catch(err =>
        console.error("saveOwnedGroups error:", err));
    }
    if (changes.length > 0) {
      const action = { kind: "group", source: "site", groups: changes };
      const logged = await chrome.runtime.sendMessage({ type: "tabby:log-action", action }).catch(() => null);
      offerUndo(logged?.action ?? action);
    }
    await loadTabs();
    if (btn) { btn.disabled = false; btn.textContent = "Group tabs"; }
  }
}

// ─── Stats ────────────────────────────────────────────────────────────────────

async function updateStats() {
  const store = consentGranted ? await chrome.storage.session.get(STORAGE_KEYS.tabbyDiscarded) : {};
  const counts = countTabs(allTabs, store[STORAGE_KEYS.tabbyDiscarded] || {});

  document.getElementById("stat-open").textContent     = counts.open;
  document.getElementById("stat-sleeping").textContent = counts.asleep;

  // Without consent Tabby keeps no record of its own discards, so it cannot
  // say who put a tab to sleep.
  document.getElementById("sleep-breakdown").textContent =
    counts.asleep === 0       ? "No tabs asleep" :
    !consentGranted           ? `${counts.asleep} asleep` :
                                `Asleep: ${counts.asleepByTabby} by Tabby, ${counts.asleepByChrome} by Chrome`;
}

// ─── Session ──────────────────────────────────────────────────────────────────

let snapshots = [];          // newest first, see background.js writeSnapshot
let lastRestoredId = null;   // asks before restoring the same snapshot twice

async function loadSnapshots() {
  const [local, session] = await Promise.all([
    chrome.storage.local.get([STORAGE_KEYS.snapshots, STORAGE_KEYS.lastSession]),
    chrome.storage.session.get([STORAGE_KEYS.browserSession, STORAGE_KEYS.lastRestored]),
  ]);
  // Until the worker writes its first snapshot, a 0.1.0 lastSession is shown
  // as history so it can still be restored.
  snapshots = local[STORAGE_KEYS.snapshots] ?? migrateLegacySession(local[STORAGE_KEYS.lastSession]);
  lastRestoredId = session[STORAGE_KEYS.lastRestored] ?? null;
  return session[STORAGE_KEYS.browserSession]?.id ?? null;
}

async function loadSession() {
  const bar        = document.getElementById("session-bar");
  const label      = document.getElementById("session-label");
  const meta       = document.getElementById("session-meta");
  const btn        = document.getElementById("btn-restore");
  const historyBtn = document.getElementById("btn-history");

  bar.classList.remove("hidden");
  resetRestoreButton(btn);

  if (!consentGranted) {
    label.textContent = "Limited mode";
    meta.textContent  = "Auto-sleep and session saving are off.";
    btn.textContent   = "Turn on";
    btn.hidden  = false;
    btn.onclick = () => openOnboarding(DISCLOSURE_STEP);
    historyBtn.hidden = true;
    return;
  }

  const currentSessionId = await loadSnapshots();
  const previous = findPreviousSessionSnapshot(snapshots, currentSessionId);

  historyBtn.hidden = snapshots.length === 0;
  historyBtn.textContent = "History";

  if (previous) {
    label.textContent = "Previous session";
    meta.textContent  = `${formatSessionTime(previous.savedAt)} · ${describeSnapshot(summarizeSnapshot(previous))}`;
    btn.hidden  = false;
    btn.onclick = () => requestRestore(previous, btn, meta);
  } else {
    label.textContent = "Sessions";
    meta.textContent  = snapshots.length > 0
      ? "Your tabs are being saved. Earlier sessions show up here."
      : "No snapshots yet. Your tabs are saved automatically.";
    btn.hidden = true;
  }
}

function resetRestoreButton(btn) {
  btn.disabled = false;
  btn.textContent = "Restore";
  delete btn.dataset.armed;
}

// Restoring runs in the service worker. New windows open in the background,
// so the popup stays open and can report what happened.
async function requestRestore(snapshot, btn, statusEl) {
  // R6: a second restore of the same snapshot would duplicate every tab.
  if (snapshot.id === lastRestoredId && btn.dataset.armed !== "true") {
    btn.dataset.armed = "true";
    btn.textContent = "Restore again?";
    statusEl.textContent = "You already restored this one. Click again to open another copy.";
    return;
  }

  btn.disabled = true;
  btn.textContent = "Restoring...";

  let result;
  try {
    result = await chrome.runtime.sendMessage({ type: "tabby:restore", snapshotId: snapshot.id });
  } catch (err) {
    result = { error: String(err) };
  }

  resetRestoreButton(btn);
  if (result?.error) {
    statusEl.textContent = `Could not restore: ${result.error}`;
    return;
  }

  lastRestoredId = snapshot.id;
  statusEl.textContent = describeRestoreResult(result);
  offerUndo(result.action);
  await loadTabs();
}

function describeRestoreResult({ windows, tabs, skipped }) {
  const opened = `Opened ${tabs} tab${tabs === 1 ? "" : "s"} in ${windows} new window${windows === 1 ? "" : "s"}.`;
  if (skipped.length === 0) return opened;
  const examples = skipped.slice(0, 3).map(t => t.url || "an empty tab").join(", ");
  const more = skipped.length > 3 ? ` and ${skipped.length - 3} more` : "";
  return `${opened} Skipped ${skipped.length} that Chrome does not let extensions open: ${examples}${more}.`;
}

// ─── Undo ─────────────────────────────────────────────────────────────────────
// INV-3: whatever Tabby changes can be taken back from here. The bar offers
// the change just made from this popup; "Recent changes" lists everything the
// service worker logged in this browser session, including what Tabby did on
// its own (auto-sleep, task groups).

// Sends a logged action by id, so the worker can tell it was already undone,
// and the action itself for when there is no log (no consent).
async function requestUndo(action) {
  try {
    return await chrome.runtime.sendMessage({ type: "tabby:undo", actionId: action.id, action });
  } catch (err) {
    return { error: String(err) };
  }
}

function describeUndoResult(result) {
  if (result?.error) return `Could not undo: ${result.error}`;
  const parts = [
    result.ungrouped ? `ungrouped ${result.ungrouped}` : null,
    result.woken ? `woke ${result.woken}` : null,
    result.closed ? `closed ${result.closed}` : null,
    result.reopened ? `reopened ${result.reopened}` : null,
  ].filter(Boolean);
  return parts.length ? `Undone: ${parts.join(", ")}.` : "Nothing left to undo.";
}

function offerUndo(action) {
  const bar = document.getElementById("undo-bar");
  if (!action) return;
  bar.hidden = false;
  document.getElementById("undo-text").textContent = describeAction(action);
  const btn = document.getElementById("undo-action");
  btn.hidden = false;
  btn.disabled = false;
  btn.onclick = async () => {
    btn.disabled = true;
    const result = await requestUndo(action);
    document.getElementById("undo-text").textContent = describeUndoResult(result);
    btn.hidden = true;
    await loadTabs();
  };
}

function setupChanges() {
  document.getElementById("btn-changes").addEventListener("click", openChanges);
  document.getElementById("changes-close").addEventListener("click", () => {
    document.getElementById("changes").classList.add("hidden");
  });
}

async function openChanges() {
  const store = consentGranted ? await chrome.storage.session.get(STORAGE_KEYS.undoLog) : {};
  const log = store[STORAGE_KEYS.undoLog] ?? [];
  const list = document.getElementById("changes-list");

  list.innerHTML = log.length === 0
    ? `<p class="settings-text changes-empty">Nothing yet. Groups and sleeping tabs Tabby creates in this browser session show up here.</p>`
    : log.map((action, index) => `
      <div class="history-row" data-index="${index}">
        <div class="history-info">
          <div class="history-time">${escapeHtml(describeAction(action))}</div>
          <div class="history-meta">${escapeHtml(formatActionTime(action.at))}${action.source === "timer" || action.source === "task" ? " · automatic" : ""}</div>
          <div class="history-status"></div>
        </div>
        <button class="btn-restore" ${action.undoneAt ? "disabled" : ""}>${action.undoneAt ? "Undone" : "Undo"}</button>
      </div>`).join("");

  list.querySelectorAll(".history-row").forEach(row => {
    const action = log[Number(row.dataset.index)];
    const btn = row.querySelector(".btn-restore");
    btn.onclick = async () => {
      btn.disabled = true;
      const result = await requestUndo(action);
      row.querySelector(".history-status").textContent = describeUndoResult(result);
      btn.textContent = result?.error ? "Undo" : "Undone";
      btn.disabled = !result?.error;
      await loadTabs();
    };
  });

  document.getElementById("changes").classList.remove("hidden");
}

// ─── Clean-up and archive (E03) ───────────────────────────────────────────────
// The digest is worked out here from the tabs the popup already loaded. The
// service worker only does the archiving, so INV-4 (archive, read back, then
// close) is enforced in one place.

let digest = { stale: [], duplicates: [], count: 0 };
let archiveEntries = [];

async function loadCleanup() {
  const bar = document.getElementById("cleanup-bar");
  if (!consentGranted) { bar.hidden = true; return; }

  const [local, session] = await Promise.all([
    chrome.storage.local.get([STORAGE_KEYS.staleDays, STORAGE_KEYS.archive]),
    chrome.storage.session.get(STORAGE_KEYS.restoredAges),
  ]);
  const staleDays = resolveStaleDays(local[STORAGE_KEYS.staleDays]);
  digest = buildDigest(allTabs, { staleDays, now: Date.now(), restoredAges: session[STORAGE_KEYS.restoredAges] ?? {} });
  digest.staleDays = staleDays;
  archiveEntries = local[STORAGE_KEYS.archive] ?? [];

  const dupCount = digest.duplicates.reduce((n, d) => n + d.extraIds.length, 0);
  bar.hidden = digest.count === 0 && archiveEntries.length === 0;
  document.getElementById("cleanup-meta").textContent = digest.count === 0
    ? "Nothing to clean up"
    : [digest.stale.length ? `${digest.stale.length} idle` : null, dupCount ? `${dupCount} duplicate${dupCount === 1 ? "" : "s"}` : null]
        .filter(Boolean).join(", ");
  document.getElementById("btn-cleanup").hidden = digest.count === 0;
  document.getElementById("btn-archive").hidden = archiveEntries.length === 0;
}

function setupCleanup() {
  document.getElementById("btn-cleanup").addEventListener("click", openCleanup);
  document.getElementById("cleanup-close").addEventListener("click", closePanel("cleanup"));
  document.getElementById("cleanup-archive").addEventListener("click", archiveSelected);
  document.getElementById("cleanup-list").addEventListener("change", updateArchiveButton);
  document.getElementById("btn-archive").addEventListener("click", openArchive);
  document.getElementById("archive-close").addEventListener("click", closePanel("archive-panel"));
  document.getElementById("archive-search").addEventListener("input", renderArchive);
  document.getElementById("archive-clear").addEventListener("click", clearArchive);
}

function closePanel(id) {
  return () => {
    document.getElementById(id).classList.add("hidden");
    loadTabs();
  };
}

function cleanupRow(tab, note) {
  return `
    <label class="history-row cleanup-row">
      <input type="checkbox" class="cleanup-pick" value="${tab.id}" checked>
      <div class="history-info">
        <div class="history-time cleanup-title">${escapeHtml(tab.title || tab.url)}</div>
        <div class="history-meta">${escapeHtml(formatUrl(tab.url))} · ${escapeHtml(note)}</div>
      </div>
    </label>`;
}

async function openCleanup() {
  renderCleanupList();
  document.getElementById("cleanup-status").textContent = "";
  document.getElementById("cleanup").classList.remove("hidden");

  // E03-R3: seeing the digest clears the badge until the next period.
  await chrome.storage.local.set({ [STORAGE_KEYS.digestSeenAt]: Date.now() });
}

function renderCleanupList() {
  const tabsById = new Map(allTabs.map(t => [t.id, t]));
  const staleRows = digest.stale
    .filter(s => tabsById.has(s.id))
    .map(s => cleanupRow(tabsById.get(s.id), `${s.idleDays} days`));
  const dupRows = digest.duplicates.flatMap(d => d.extraIds)
    .filter(id => tabsById.has(id))
    .map(id => cleanupRow(tabsById.get(id), "also open in another tab"));

  document.getElementById("cleanup-list").innerHTML = [
    staleRows.length ? `<div class="cleanup-section">Not used for ${digest.staleDays}+ days</div>${staleRows.join("")}` : "",
    dupRows.length ? `<div class="cleanup-section">Duplicates</div>${dupRows.join("")}` : "",
  ].join("");
  updateArchiveButton();
}

function pickedTabIds() {
  return [...document.querySelectorAll(".cleanup-pick:checked")].map(el => Number(el.value));
}

function updateArchiveButton() {
  const n = pickedTabIds().length;
  const btn = document.getElementById("cleanup-archive");
  btn.textContent = `Archive ${n} tab${n === 1 ? "" : "s"}`;
  btn.disabled = n === 0;
}

async function archiveSelected() {
  const btn = document.getElementById("cleanup-archive");
  const status = document.getElementById("cleanup-status");
  btn.disabled = true;
  let result;
  try {
    result = await chrome.runtime.sendMessage({ type: "tabby:archive", tabIds: pickedTabIds() });
  } catch (err) {
    result = { error: String(err) };
  }
  if (result?.error) {
    status.textContent = result.error;
    btn.disabled = false;
    return;
  }
  status.textContent =
    result.kept === 0 ? `Archived ${result.archived}. Find them under Archive.`
    : result.full
      ? `${result.archived ? `Archived ${result.archived}. ` : ""}The archive is full, so ${result.kept} stayed open. Delete old entries under Archive to make room.`
    : result.archived === 0 ? `Nothing archived: ${result.kept} could not be saved, so they stayed open.`
    : `Archived ${result.archived}. ${result.kept} could not be saved and stayed open.`;
  offerUndo(result.action);
  // Tabs that could not be archived are still open, so they stay listed.
  await loadTabs();
  renderCleanupList();
}

async function openArchive() {
  const store = await chrome.storage.local.get(STORAGE_KEYS.archive);
  archiveEntries = store[STORAGE_KEYS.archive] ?? [];
  document.getElementById("archive-search").value = "";
  resetClearButton();
  renderArchive();
  document.getElementById("archive-panel").classList.remove("hidden");
  document.getElementById("archive-search").focus();
}

function formatArchivedAt(at) {
  const d = new Date(at);
  return `${d.getDate()} ${d.toLocaleString("en", { month: "short" })}`;
}

function renderArchive() {
  const query = document.getElementById("archive-search").value;
  const found = searchArchive(archiveEntries, query);
  const list = document.getElementById("archive-list");

  list.innerHTML = found.length === 0
    ? `<p class="settings-text changes-empty">${archiveEntries.length ? "No archived tab matches." : "The archive is empty."}</p>`
    : found.map(entry => {
      const groupSize = archivedGroupOf(archiveEntries, entry).length;
      return `
      <div class="history-row" data-id="${escapeHtml(entry.id)}">
        <div class="history-info">
          <div class="history-time cleanup-title">${escapeHtml(entry.title)}</div>
          <div class="history-meta">${escapeHtml(formatUrl(entry.url))} · ${escapeHtml(formatArchivedAt(entry.archivedAt))}${
            entry.groupName !== null ? ` · ${escapeHtml(entry.groupName || "Unnamed group")}` : ""}</div>
          <div class="history-status"></div>
        </div>
        <div class="session-actions">
          ${groupSize > 1 ? `<button class="btn-restore" data-act="group">Reopen group (${groupSize})</button>` : ""}
          <button class="btn-restore" data-act="open">Reopen</button>
          <button class="btn-restore" data-act="delete" title="Delete from archive">Delete</button>
        </div>
      </div>`;
    }).join("");

  list.querySelectorAll(".history-row").forEach(row => {
    const entry = archiveEntries.find(e => e.id === row.dataset.id);
    row.querySelectorAll("button").forEach(btn => {
      btn.onclick = () => archiveRowAction(btn.dataset.act, entry, row);
    });
  });
}

async function archiveRowAction(act, entry, row) {
  row.querySelectorAll("button").forEach(b => { b.disabled = true; });
  const message = act === "delete"
    ? { type: "tabby:archive-delete", entryIds: [entry.id] }
    : act === "group"
      ? { type: "tabby:unarchive", entryIds: archivedGroupOf(archiveEntries, entry).map(e => e.id), regroup: true }
      : { type: "tabby:unarchive", entryIds: [entry.id], regroup: false };
  const result = await chrome.runtime.sendMessage(message).catch(err => ({ error: String(err) }));
  if (result?.error) {
    row.querySelector(".history-status").textContent = result.error;
    row.querySelectorAll("button").forEach(b => { b.disabled = false; });
    return;
  }
  const store = await chrome.storage.local.get(STORAGE_KEYS.archive);
  archiveEntries = store[STORAGE_KEYS.archive] ?? [];
  renderArchive();
}

// Clearing everything asks once more, like restoring the same session twice.
function resetClearButton() {
  const btn = document.getElementById("archive-clear");
  btn.textContent = "Clear archive";
  btn.dataset.armed = "";
}

async function clearArchive() {
  const btn = document.getElementById("archive-clear");
  if (!btn.dataset.armed) {
    btn.textContent = `Delete all ${archiveEntries.length}?`;
    btn.dataset.armed = "1";
    return;
  }
  await chrome.runtime.sendMessage({ type: "tabby:archive-delete", entryIds: null });
  archiveEntries = [];
  resetClearButton();
  renderArchive();
}

// ─── History ──────────────────────────────────────────────────────────────────

function setupHistory() {
  document.getElementById("btn-history").addEventListener("click", openHistory);
  document.getElementById("history-close").addEventListener("click", () => {
    document.getElementById("history").classList.add("hidden");
    loadSession();
  });
}

async function openHistory() {
  const currentSessionId = await loadSnapshots();
  const list = document.getElementById("history-list");

  list.innerHTML = snapshots.map((snapshot, index) => `
    <div class="history-row" data-index="${index}">
      <div class="history-info">
        <div class="history-time">${escapeHtml(formatSessionTime(snapshot.savedAt))}${
          snapshot.sessionId === currentSessionId ? ` <span class="badge badge-current">This session</span>` : ""}</div>
        <div class="history-meta">${escapeHtml(describeSnapshot(summarizeSnapshot(snapshot)))}</div>
        <div class="history-status"></div>
      </div>
      <button class="btn-restore">Restore</button>
    </div>
  `).join("");

  list.querySelectorAll(".history-row").forEach(row => {
    const snapshot = snapshots[Number(row.dataset.index)];
    const btn = row.querySelector(".btn-restore");
    btn.onclick = () => requestRestore(snapshot, btn, row.querySelector(".history-status"));
  });

  document.getElementById("history").classList.remove("hidden");
}
