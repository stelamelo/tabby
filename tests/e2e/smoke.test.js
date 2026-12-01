/**
 * tests/e2e/smoke.test.js: end-to-end run of the built extension in Chrome
 * for Testing (installed by puppeteer). Covers what unit tests cannot: the
 * module service worker loading, popup <-> worker messaging, consent gating,
 * real tab group behaviour and restoring a session after Chrome restarts.
 * Run with: npm run test:e2e (builds dist/extension first)
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer";

const EXTENSION = process.argv[2]
  ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/extension");

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const results = [];
const consoleErrors = [];
const check = (name, ok, detail = "") =>
  results.push(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);

// ─── Harness ──────────────────────────────────────────────────────────────────

// /task/<name> is a page titled like a ticket, with links that open in new
// tabs, the way a ticket or a search results page spawns a task.
const server = http.createServer((req, res) => {
  res.setHeader("content-type", "text/html");
  const task = req.url.match(/^\/task\/(\w+)$/);
  if (task) {
    const links = [1, 2, 3, 4, 5]
      .map(i => `<a id="l${i}" href="/${task[1]}/c${i}" target="_blank">child ${i}</a>`).join("<br>");
    res.end(`<title>INC-${task[1]} checkout is down for EU users</title><body>${links}</body>`);
    return;
  }
  res.end(`<title>Page ${req.url}</title><body>${req.url}</body>`);
}).listen(0);
const BASE = `http://localhost:${server.address().port}`;

// --load-extension instead of puppeteer's enableExtensions: that one installs
// the extension over CDP after the profile has started, so Chrome never sends
// it runtime.onStartup, and the restart scenario depends on that event.
async function launch(userDataDir) {
  const browser = await puppeteer.launch({
    headless: true,
    pipe: true,
    protocolTimeout: 30000, // a stuck call fails the scenario instead of hanging the run
    ignoreDefaultArgs: ["--disable-extensions"],
    args: [`--load-extension=${EXTENSION}`, `--disable-extensions-except=${EXTENSION}`],
    ...(userDataDir && { userDataDir }),
  });
  const target = await browser.waitForTarget(t => t.type() === "service_worker", { timeout: 10000 });
  const extId = new URL(target.url()).host;

  // The worker can be suspended and restarted, so look it up on every call.
  const evalWorker = async (fn, ...args) => {
    const t = await browser.waitForTarget(t => t.type() === "service_worker" && t.url().includes(extId));
    const worker = await t.worker();
    return worker.evaluate(fn, ...args);
  };

  // nowOffsetMs moves the popup's clock forward, so tabs can look days old.
  const openPopup = async ({ nowOffsetMs = 0 } = {}) => {
    const popup = await browser.newPage();
    if (nowOffsetMs) {
      await popup.evaluateOnNewDocument(offset => {
        const realNow = Date.now.bind(Date);
        Date.now = () => realNow() + offset;
      }, nowOffsetMs);
    }
    popup.on("pageerror", e => consoleErrors.push(`popup: ${e.message}`));
    popup.on("console", m => { if (m.type() === "error") consoleErrors.push(`popup: ${m.text()}`); });
    await popup.goto(`chrome-extension://${extId}/popup.html`);
    return popup;
  };

  return {
    browser, extId, evalWorker, openPopup,
    local: keys => evalWorker(k => chrome.storage.local.get(k), keys),
    session: keys => evalWorker(k => chrome.storage.session.get(k), keys),
  };
}

// ─── Scenario 1: first run, consent, grouping, sleep, settings, withdrawal ───

async function firstRunScenario() {
  const { browser, evalWorker, openPopup, local, session } = await launch();
  try {
    check("service worker (ES module) starts", true);

    // Tabs: 2 in a group the user made (titled like the domain), 2 loose.
    for (const p of ["/u1", "/u2", "/a", "/b"]) {
      const page = await browser.newPage();
      await page.goto(BASE + p);
    }
    await evalWorker(async () => {
      const tabs = await chrome.tabs.query({ url: "http://localhost/*" });
      const user = tabs.filter(t => /\/u\d$/.test(t.url)).map(t => t.id);
      const gid = await chrome.tabs.group({ tabIds: user });
      await chrome.tabGroups.update(gid, { title: "localhost", color: "red" });
    });
    await sleep(2500);
    check("nothing stored before consent",
      !(await local("snapshots")).snapshots && !(await session("tabAccessTimes")).tabAccessTimes);

    const popup = await openPopup();
    await popup.waitForSelector("#onboarding:not(.hidden)");
    check("first run shows onboarding", true);

    await popup.click("#onboarding-skip");
    check("Skip lands on the disclosure, not past it",
      await popup.$eval(".onboarding-step.disclosure", el => el.classList.contains("active")));

    await popup.click("#consent-allow");
    await popup.waitForSelector("#onboarding.hidden");
    const consent = (await local("consent")).consent;
    check("Allow stores consent", consent?.status === "granted" && consent?.version === 1);

    await sleep(3000);
    const history = (await local("snapshots")).snapshots ?? [];
    check("a snapshot is saved right after consent", history.length === 1,
      `${history.length} snapshots, ${history[0]?.windows.flatMap(w => w.tabs).length ?? 0} tabs`);

    // Group tabs must leave the user's group alone and group the loose tabs.
    await popup.click("#btn-group-tabs");
    await popup.waitForFunction(() => document.querySelector("#btn-group-tabs").textContent.trim() === "Group tabs");
    const groups = await evalWorker(async () => {
      const gs = await chrome.tabGroups.query({});
      return Promise.all(gs.map(async g => ({
        title: g.title, color: g.color,
        urls: (await chrome.tabs.query({ groupId: g.id })).map(t => new URL(t.url).pathname).sort(),
      })));
    });
    const userGroup = groups.find(g => g.urls.join() === "/u1,/u2");
    check("user group keeps its tabs, title and color",
      userGroup?.title === "localhost" && userGroup?.color === "red", JSON.stringify(groups));
    check("loose tabs go into a new Tabby group", groups.some(g => g.urls.join() === "/a,/b"));
    check("Tabby records the group it created",
      Object.keys((await session("tabbyOwnedGroups")).tabbyOwnedGroups || {}).length === 1);

    // INV-3: the grouping can be taken back right away, and only Tabby's part.
    const undoText = await popup.$eval("#undo-text", el => el.textContent);
    await popup.click("#undo-action");
    await popup.waitForFunction(() => /Undone|Nothing/.test(document.querySelector("#undo-text").textContent));
    const afterUndo = await evalWorker(async () => (await chrome.tabGroups.query({})).map(g => g.title));
    check("undoing Group tabs ungroups Tabby's group and keeps the user's",
      undoText === "Grouped 2 tabs by site" && afterUndo.length === 1 && afterUndo[0] === "localhost",
      `${undoText} -> ${JSON.stringify(afterUndo)}`);

    // Hibernate inactive goes through the service worker and is attributed to Tabby.
    await popup.click("#btn-hibernate-all");
    await popup.waitForFunction(() => document.querySelector("#btn-hibernate-all").textContent.trim() === "Hibernate inactive");
    const discarded = Object.keys((await session("tabbyDiscarded")).tabbyDiscarded || {}).length;
    const breakdown = await popup.$eval("#sleep-breakdown", el => el.textContent);
    check("Hibernate inactive records Tabby's discards", discarded >= 4, `${discarded} recorded`);
    check("footer attributes sleeping tabs to Tabby", /by Tabby/.test(breakdown) && !/MB/.test(breakdown), breakdown);

    await popup.click("#undo-action");
    await popup.waitForFunction(() => /Undone|Nothing/.test(document.querySelector("#undo-text").textContent));
    const stillAsleep = await evalWorker(async () =>
      (await chrome.tabs.query({ url: "http://localhost/*" })).filter(t => t.discarded).length);
    check("undoing Hibernate inactive wakes the tabs again", stillAsleep === 0,
      `${await popup.$eval("#undo-text", el => el.textContent)} ${stillAsleep} still asleep`);

    // Settings: threshold persists, then withdrawing consent deletes the data.
    await popup.click("#btn-settings");
    await popup.waitForSelector("#settings:not(.hidden)");
    await popup.select("#setting-hibernate-after", "0");
    await sleep(300);
    check("choosing Never stores 0", (await local("settings.hibernateAfterMs"))["settings.hibernateAfterMs"] === 0);

    await popup.click("#settings-data-action");
    await sleep(1500);
    const afterLocal = await local(["consent", "snapshots", "settings.hibernateAfterMs"]);
    const afterSession = await session(["tabAccessTimes", "tabbyDiscarded", "tabbyOwnedGroups", "browserSession"]);
    check("withdrawing consent deletes collected data",
      afterLocal.consent?.status === "declined" && !afterLocal.snapshots &&
      !("settings.hibernateAfterMs" in afterLocal) && Object.keys(afterSession).length === 0,
      JSON.stringify({ ...afterLocal, ...afterSession }));
    check("popup switches to limited mode",
      await popup.$eval("#session-label", el => el.textContent) === "Limited mode");

    await sleep(3000);
    check("no snapshot saved after withdrawal", !(await local("snapshots")).snapshots);

    // Reopen: a decline is remembered, so no onboarding.
    await popup.reload();
    await sleep(800);
    check("a decline is not asked again on the next open",
      await popup.$eval("#onboarding", el => el.classList.contains("hidden")));
  } finally {
    await browser.close();
  }
}

// ─── Scenario 2: auto-grouping by task (E01 prototype) ───────────────────────

async function taskGroupingScenario() {
  const { browser, evalWorker, openPopup, local } = await launch();
  try {
    await evalWorker(() => chrome.storage.local.set({
      consent: { status: "granted", version: 1, decidedAt: Date.now() }, onboardingComplete: true,
    }));

    // A real click, so Chrome records the opener. Each click opens a tab in
    // the foreground, and a background page never renders the frame
    // puppeteer waits for, so the page comes back to the front first.
    const clickLink = async (page, i) => {
      await page.bringToFront();
      await page.click(`#l${i}`);
      await sleep(400);
    };

    // Opens /task/<name> with no opener, like a typed URL or a bookmark, then
    // clicks the given links like a user would. Not browser.newPage(): Chrome
    // gives tabs created over CDP the active tab as their opener, which would
    // make every task a child of the previous one.
    const openTask = async (name, links) => {
      const url = `${BASE}/task/${name}`;
      await evalWorker(u => chrome.tabs.create({ url: u }), url);
      const target = await browser.waitForTarget(t => t.url() === url);
      const page = await target.page();
      await page.waitForSelector("#l1");
      for (const i of links) await clickLink(page, i);
      return page;
    };
    // A tab still loading may only have pendingUrl.
    const tabIdsByPath = () => evalWorker(async () => Object.fromEntries(
      (await chrome.tabs.query({})).map(t => [t.url || t.pendingUrl || "", t.id])
        .filter(([url]) => url.startsWith("http")).map(([url, id]) => [new URL(url).pathname, id])));
    const groupsNow = () => evalWorker(async () => {
      const gs = await chrome.tabGroups.query({});
      return Promise.all(gs.map(async g => ({
        id: g.id, title: g.title, color: g.color,
        paths: (await chrome.tabs.query({ groupId: g.id }))
          .map(t => t.url || t.pendingUrl || "").filter(Boolean).map(u => new URL(u).pathname).sort(),
      })));
    });
    const stats = async () => (await local("prototype.taskGroupStats"))["prototype.taskGroupStats"];

    // Off by default: links opened from a tab change nothing.
    await openTask("off", [1, 2]);
    await sleep(1000);
    check("with auto-grouping off, nothing is grouped", (await groupsNow()).length === 0);

    // Switched on from the settings panel.
    const popup = await openPopup();
    await popup.click("#btn-settings");
    await popup.waitForSelector("#settings:not(.hidden)");
    check("auto-grouping is off by default", !(await popup.$eval("#setting-auto-group", el => el.checked)));
    await popup.click("#setting-auto-group");
    await popup.waitForSelector("#auto-group-stats:not([hidden])", { timeout: 3000 });
    check("switching it on starts counting", (await stats())?.created === 0);

    // A ticket opens two tabs: they become a group named after the ticket.
    const ticket = await openTask("a", [1, 2]);
    const startedAt = Date.now();
    let groups = [];
    while (Date.now() - startedAt < 3000 && groups.length === 0) {
      groups = await groupsNow();
      await sleep(100);
    }
    const task = groups[0];
    check("a tab that opens two tabs becomes a group with them",
      groups.length === 1 && task.paths.join() === "/a/c1,/a/c2,/task/a", JSON.stringify(groups));
    check("the group is named after the ticket, within 24 characters",
      task?.title === "INC-a checkout is down…", task?.title);

    // QB-5: a further link from the task joins the group within a second.
    await ticket.bringToFront();
    await ticket.click("#l3");
    const joinStart = Date.now();
    let joined = false;
    while (Date.now() - joinStart < 1000 && !joined) {
      joined = (await groupsNow()).find(g => g.id === task.id)?.paths.includes("/a/c3");
      if (!joined) await sleep(50);
    }
    check("a new tab opened from the task joins its group within 1 s", joined, `${Date.now() - joinStart} ms`);

    // The user renames the group and pulls one tab out. Tabby keeps both.
    await evalWorker(id => chrome.tabGroups.update(id, { title: "Checkout outage" }), task.id);
    const ids = await tabIdsByPath();
    await evalWorker(id => chrome.tabs.ungroup(id), ids["/a/c1"]);
    await sleep(500);
    await clickLink(ticket, 4);
    await sleep(1500);
    const afterEdits = (await groupsNow()).find(g => g.id === task.id);
    check("a renamed group keeps the user's name", afterEdits?.title === "Checkout outage", afterEdits?.title);
    check("a tab pulled out of the group stays out",
      afterEdits && !afterEdits.paths.includes("/a/c1") && afterEdits.paths.includes("/a/c4"),
      JSON.stringify(afterEdits?.paths));

    // A second task that the user ungroups right away counts against the keep rate.
    await openTask("b", [1, 2]);
    await sleep(1000);
    const taskB = (await groupsNow()).find(g => g.paths.includes("/task/b"));
    check("a second task gets its own group", taskB?.paths.length === 3, JSON.stringify(taskB));
    const idsB = await tabIdsByPath();
    await evalWorker(tabIds => chrome.tabs.ungroup(tabIds), ["/task/b", "/b/c1", "/b/c2"].map(p => idsB[p]));
    await sleep(1000);

    const counted = await stats();
    check("stats count created groups and every kind of user fix",
      counted?.created === 2 && counted?.renamed === 1 && counted?.pulledOut === 1 &&
      counted?.dissolved === 1 && counted?.recolored === 0,
      JSON.stringify(counted));

    // The settings panel shows the same numbers.
    await popup.bringToFront();
    await popup.reload();
    await popup.click("#btn-settings");
    await popup.waitForSelector("#auto-group-stats:not([hidden])");
    const shown = await popup.$eval("#auto-group-stats", el => el.innerText);
    check("settings show the prototype numbers",
      /Groups created\s+2/.test(shown) && /0 of 1 \(0%\)/.test(shown) && /1 renamed/.test(shown), shown.replace(/\n/g, " | "));

    // INV-3: an automatic task group can be undone from Recent changes, and
    // its tabs are not regrouped by the next link opened from the task.
    const taskD = await openTask("d", [1, 2]);
    await sleep(1000);
    await popup.bringToFront();
    await popup.click("#settings-close");
    await popup.click("#btn-changes");
    await popup.waitForSelector("#changes:not(.hidden) .history-row");
    const firstChange = await popup.$eval("#changes-list .history-row", el => el.innerText);
    check("Recent changes lists the automatic task group first",
      /Grouped 3 tabs as "INC-d checkout is down…"/.test(firstChange) && /automatic/.test(firstChange),
      firstChange.replace(/\n/g, " | "));
    await popup.click("#changes-list .history-row .btn-restore");
    await popup.waitForFunction(() => /Undone/.test(document.querySelector("#changes-list .history-status").textContent));
    await clickLink(taskD, 3);
    await sleep(1000);
    const dGroups = (await groupsNow()).filter(g => g.paths.some(p => p.includes("/d")));
    check("an undone task group stays undone when the task opens another tab", dGroups.length === 0,
      JSON.stringify(dGroups));
    await popup.bringToFront();
    await popup.click("#changes-close");
    await popup.click("#btn-settings");
    await popup.waitForSelector("#settings:not(.hidden)");

    // Switched off again: new tasks are left alone, existing groups stay.
    await popup.bringToFront();
    await popup.click("#setting-auto-group");
    await sleep(300);
    await openTask("c", [1, 2]);
    await sleep(1000);
    const finalGroups = await groupsNow();
    check("switching it off stops grouping and leaves existing groups alone",
      !finalGroups.some(g => g.paths.includes("/task/c")) && finalGroups.some(g => g.id === task.id),
      JSON.stringify(finalGroups.map(g => g.title)));
  } finally {
    await browser.close();
  }
}

// ─── Scenario 4: clean-up digest and archive (E03, UJ-3) ──────────────────────

async function cleanupScenario() {
  const { browser, evalWorker, openPopup, local } = await launch();
  try {
    await evalWorker(async base => {
      await chrome.storage.local.set({
        consent: { status: "granted", version: 1, decidedAt: Date.now() }, onboardingComplete: true,
      });
      for (const p of ["/idle1", "/idle2", "/dup", "/g1", "/g2"]) await chrome.tabs.create({ url: base + p, active: false });
      await new Promise(r => setTimeout(r, 300));
      await chrome.tabs.create({ url: `${base}/dup?utm_source=newsletter#top`, active: false });
      const tabs = await chrome.tabs.query({ url: `${base}/g*` });
      const gid = await chrome.tabs.group({ tabIds: tabs.map(t => t.id) });
      await chrome.tabGroups.update(gid, { title: "Perf", color: "red" });
      // Any change to the clean-up settings recomputes the badge.
      await chrome.storage.local.set({ "settings.digestFrequency": "weekly" });
    }, BASE);
    await sleep(800);
    const badge = () => evalWorker(() => chrome.action.getBadgeText({}));
    check("the icon badge counts the duplicate before any tab is old enough", await badge() === "1", await badge());

    const webTabs = () => evalWorker(async () =>
      (await chrome.tabs.query({})).map(t => t.url || t.pendingUrl || "")
        .filter(u => u.startsWith("http")).map(u => new URL(u).pathname).sort());
    const archived = async () => (await local("archive")).archive ?? [];

    // Eight days later, as far as the popup can tell.
    const popup = await openPopup({ nowOffsetMs: 8 * 24 * 60 * 60 * 1000 });
    await popup.waitForSelector("#cleanup-bar:not([hidden])");
    const meta = await popup.$eval("#cleanup-meta", el => el.textContent);
    check("the popup offers the clean-up", meta === "5 idle, 1 duplicate", meta);

    await popup.click("#btn-cleanup");
    await popup.waitForSelector("#cleanup:not(.hidden)");
    await sleep(500);
    check("opening the digest clears the badge until next week", await badge() === "", await badge());
    const listed = await popup.$$eval(".cleanup-pick", els => els.length);
    check("the digest lists every tab it counted, all picked", listed === 6, `${listed} rows`);

    // INV-4, fault injected in the worker: archive writes that fail, or that
    // report success but store nothing, must leave every tab open.
    const breakArchiveWrites = mode => evalWorker(m => {
      const local = chrome.storage.local;
      globalThis.realSet ??= local.set.bind(local);
      local.set = items => {
        if (!("archive" in items)) return globalThis.realSet(items);
        return m === "reject" ? Promise.reject(new Error("QUOTA_BYTES quota exceeded")) : Promise.resolve();
      };
    }, mode);
    const fixArchiveWrites = () => evalWorker(() => { chrome.storage.local.set = globalThis.realSet; });
    const archiveAndRead = async () => {
      await popup.$eval("#cleanup-status", el => { el.textContent = ""; });
      await popup.click("#cleanup-archive");
      await popup.waitForFunction(() => /\S/.test(document.querySelector("#cleanup-status").textContent));
      return popup.$eval("#cleanup-status", el => el.textContent);
    };

    await breakArchiveWrites("reject");
    const rejected = await archiveAndRead();
    check("INV-4: when the archive write fails, no tab is closed",
      /no tab was closed/.test(rejected) && (await webTabs()).length === 6, rejected);

    await breakArchiveWrites("lose");
    const lost = await archiveAndRead();
    check("INV-4: when the entries are not there on read-back, no tab is closed",
      /Nothing archived: 6 could not be saved/.test(lost) && (await webTabs()).length === 6, lost);
    await fixArchiveWrites();

    await popup.click("#cleanup-archive");
    await popup.waitForFunction(() => /^Archived/.test(document.querySelector("#cleanup-status").textContent));
    const entries = await archived();
    check("one click archives the digest and closes those tabs",
      (await webTabs()).length === 0 && entries.length === 6, `${entries.length} archived, open: ${await webTabs()}`);
    check("archived tabs keep the group they were in",
      entries.filter(e => e.groupName === "Perf" && e.groupColor === "red").length === 2);

    // Undo puts them back, the group included.
    await popup.click("#cleanup-close");
    await popup.waitForSelector("#undo-bar:not([hidden])");
    await popup.click("#undo-action");
    await popup.waitForFunction(() => /Undone|Nothing/.test(document.querySelector("#undo-text").textContent));
    const perf = await evalWorker(async () => {
      const [g] = await chrome.tabGroups.query({ title: "Perf" });
      return g ? { color: g.color, tabs: (await chrome.tabs.query({ groupId: g.id })).length } : null;
    });
    check("undoing the archive reopens the tabs and their group",
      (await webTabs()).length === 6 && (await archived()).length === 0 && perf?.color === "red" && perf?.tabs === 2,
      JSON.stringify(perf));

    // Archive again, then use the archive: search, reopen a group, delete, clear.
    await popup.click("#btn-cleanup");
    await popup.waitForSelector("#cleanup:not(.hidden)");
    await popup.click("#cleanup-archive");
    await popup.waitForFunction(() => /^Archived/.test(document.querySelector("#cleanup-status").textContent));
    await popup.click("#cleanup-close");
    await popup.waitForSelector("#btn-archive:not([hidden])");
    await popup.click("#btn-archive");
    await popup.waitForSelector("#archive-panel:not(.hidden)");
    await popup.type("#archive-search", "g1");
    const found = await popup.$$eval("#archive-list .history-row", rows => rows.map(r => r.innerText));
    check("the archive is searchable by title and URL", found.length === 1 && /g1/.test(found[0]), found.join(" | "));

    await popup.click('#archive-list .history-row button[data-act="group"]');
    await sleep(1000);
    const reopened = await evalWorker(async () => {
      const [g] = await chrome.tabGroups.query({ title: "Perf" });
      return g ? (await chrome.tabs.query({ groupId: g.id }))
        .map(t => new URL(t.url || t.pendingUrl).pathname).sort() : null;
    });
    check("a whole archived group reopens as a group",
      reopened?.join() === "/g1,/g2" && (await archived()).length === 4, JSON.stringify(reopened));

    await popup.click("#archive-search", { clickCount: 3 });
    await popup.keyboard.press("Backspace");
    await sleep(200);
    await popup.click('#archive-list .history-row button[data-act="delete"]');
    await sleep(500);
    check("an archived tab can be deleted on its own", (await archived()).length === 3);

    await popup.click("#archive-clear");
    const armed = await popup.$eval("#archive-clear", el => el.textContent);
    await popup.click("#archive-clear");
    await sleep(500);
    check("clearing the archive asks once, then empties it",
      armed === "Delete all 3?" && (await archived()).length === 0, armed);

    // A full archive keeps every entry it has: tabs that do not fit stay open.
    const newTabIds = await evalWorker(async base => {
      await chrome.storage.local.set({
        archive: Array.from({ length: 1999 }, (_, i) => ({
          id: `filler${i}`, url: `https://filler.test/${i}`, title: "filler",
          groupName: null, groupColor: null, archivedAt: 1, batchId: "filler",
        })),
      });
      const tabs = [];
      for (const p of ["/full1", "/full2"]) tabs.push(await chrome.tabs.create({ url: base + p, active: false }));
      return tabs.map(t => t.id);
    }, BASE);
    await sleep(500);
    const fullResult = await popup.evaluate(ids => chrome.runtime.sendMessage({ type: "tabby:archive", tabIds: ids }), newTabIds);
    const afterFull = await archived();
    const stillOpen = (await webTabs()).filter(p => p.startsWith("/full"));
    check("a full archive drops no entry and leaves the tabs that do not fit open",
      fullResult.archived === 1 && fullResult.kept === 1 && fullResult.full === true &&
      afterFull.length === 2000 && afterFull.filter(e => e.id.startsWith("filler")).length === 1999 &&
      stillOpen.length === 1,
      JSON.stringify({ ...fullResult, action: undefined, stillOpen }));
  } finally {
    await browser.close();
  }
}

// ─── Scenario 3: quit Chrome, start it again, restore the previous session ───

async function restartScenario() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "tabby-e2e-"));
  try {
    // First browser session: two windows worth restoring.
    let run = await launch(profile);
    await run.evalWorker(async base => {
      await chrome.storage.local.set({
        consent: { status: "granted", version: 1, decidedAt: Date.now() }, onboardingComplete: true,
      });
      const a = await chrome.windows.create({ url: `${base}/pinned` });
      await chrome.tabs.update(a.tabs[0].id, { pinned: true });
      const t1 = await chrome.tabs.create({ windowId: a.id, url: `${base}/dev1` });
      const t2 = await chrome.tabs.create({ windowId: a.id, url: `${base}/dev2` });
      await chrome.tabs.create({ windowId: a.id, url: `${base}/loose` });
      const gid = await chrome.tabs.group({ tabIds: [t1.id, t2.id], createProperties: { windowId: a.id } });
      await chrome.tabGroups.update(gid, { title: "Dev", color: "blue" });
      const b = await chrome.windows.create({ url: `${base}/b1` });
      await chrome.tabs.create({ windowId: b.id, url: `${base}/b2` });
      await chrome.tabs.create({ windowId: b.id, url: "chrome://version/" });
    }, BASE);
    await sleep(3500);
    const before = (await run.local("snapshots")).snapshots ?? [];
    await run.browser.close();

    // Second browser session.
    run = await launch(profile);
    const page = await run.browser.newPage();
    await page.goto(`${BASE}/during-warmup`);
    await sleep(3000);

    const browserSession = (await run.session("browserSession")).browserSession;
    check("a new Chrome start waits out the warmup before saving", browserSession?.warmup === true,
      JSON.stringify(browserSession));
    const duringWarmup = (await run.local("snapshots")).snapshots ?? [];
    check("no snapshot is written while Chrome is still starting",
      duringWarmup.length === before.length && duringWarmup[0]?.id === before[0]?.id,
      `${before.length} before, ${duringWarmup.length} after`);

    const popup = await run.openPopup();
    await popup.waitForFunction(() => document.querySelector("#session-label").textContent === "Previous session");
    check("popup offers the previous session", true,
      await popup.$eval("#session-meta", el => el.textContent));

    const windowsBefore = await run.evalWorker(() => chrome.windows.getAll()).then(w => w.length);
    await popup.click("#btn-restore");
    await popup.waitForFunction(() => /Opened|Could not/.test(document.querySelector("#session-meta").textContent), { timeout: 20000 });
    const status = await popup.$eval("#session-meta", el => el.textContent);
    check("restore reports what it opened and what it skipped",
      /Opened 6 tabs in 2 new windows/.test(status) && /chrome:\/\/version/.test(status), status);

    const restored = await run.evalWorker(async ids => {
      const wins = (await chrome.windows.getAll({ populate: true })).filter(w => !ids.includes(w.id));
      const groups = await chrome.tabGroups.query({});
      return wins.map(w => ({
        tabs: w.tabs.map(t => ({ path: new URL(t.url).pathname, pinned: t.pinned, discarded: t.discarded, groupId: t.groupId })),
        groups: groups.filter(g => g.windowId === w.id).map(g => ({ id: g.id, title: g.title, color: g.color })),
      }));
    }, await run.evalWorker(() => chrome.windows.getAll()).then(w => w.slice(0, windowsBefore).map(x => x.id)));

    const winA = restored.find(w => w.tabs.some(t => t.path === "/pinned"));
    const winB = restored.find(w => w.tabs.some(t => t.path === "/b1"));
    check("each window comes back separately, in tab order",
      winA?.tabs.map(t => t.path).join() === "/pinned,/dev1,/dev2,/loose" && winB?.tabs.map(t => t.path).join() === "/b1,/b2",
      JSON.stringify(restored.map(w => w.tabs.map(t => t.path))));
    check("pinned tab is pinned again", winA?.tabs[0].pinned === true);
    const dev = winA?.groups.find(g => g.title === "Dev");
    check("group comes back with its name and color", dev?.color === "blue" &&
      winA.tabs.filter(t => t.groupId === dev.id).map(t => t.path).join() === "/dev1,/dev2", JSON.stringify(winA?.groups));
    check("only the first tab per window is loaded, the rest sleep with their URL kept",
      [winA, winB].every(w => w && !w.tabs[0].discarded && w.tabs.slice(1).every(t => t.discarded && t.path !== "/")),
      JSON.stringify(restored.map(w => w.tabs.map(t => `${t.path}:${t.discarded ? "z" : "up"}`))));

    await popup.click("#btn-restore");
    const armedText = await popup.$eval("#btn-restore", el => el.textContent);
    const windowsAfterSecondClick = await run.evalWorker(() => chrome.windows.getAll()).then(w => w.length);
    check("restoring the same snapshot again asks first",
      armedText === "Restore again?" && windowsAfterSecondClick === windowsBefore + 2, armedText);

    // INV-3: the restore can be taken back; it closes the tabs it reopened.
    await popup.click("#undo-action");
    await popup.waitForFunction(() => /Undone|Nothing/.test(document.querySelector("#undo-text").textContent));
    const windowsAfterUndo = await run.evalWorker(() => chrome.windows.getAll()).then(w => w.length);
    check("undoing a restore closes what it reopened", windowsAfterUndo === windowsBefore,
      `${await popup.$eval("#undo-text", el => el.textContent)} ${windowsAfterUndo} windows`);

    // Once the warmup is over, saving resumes on its own, and the previous
    // session's snapshot is still in the history next to the new one.
    const warmupLeft = browserSession.startedAt + 60_000 - Date.now();
    await sleep(Math.max(0, warmupLeft) + 4000);
    const afterWarmup = (await run.local("snapshots")).snapshots ?? [];
    check("saving resumes after the warmup and keeps the previous session",
      afterWarmup.length === before.length + 1 && afterWarmup[0].sessionId === browserSession.id &&
      afterWarmup.some(s => s.id === before[0].id),
      `${afterWarmup.length} snapshots`);

    await run.browser.close();
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

// ─── Run ──────────────────────────────────────────────────────────────────────

// SCENARIO=taskGroupingScenario runs one scenario while working on it.
const scenarios = [firstRunScenario, taskGroupingScenario, cleanupScenario, restartScenario]
  .filter(s => !process.env.SCENARIO || s.name === process.env.SCENARIO);

for (const scenario of scenarios) {
  try {
    await scenario();
  } catch (e) {
    check(`${scenario.name} completed`, false, e.message);
  }
}
server.close();

console.log(results.join("\n"));
console.log(consoleErrors.length ? `\nConsole errors:\n${consoleErrors.join("\n")}` : "\nNo console errors");
process.exit(results.some(r => r.startsWith("FAIL")) || consoleErrors.length ? 1 : 0);
