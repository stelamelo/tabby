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

const server = http.createServer((req, res) => {
  res.setHeader("content-type", "text/html");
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

  const openPopup = async () => {
    const popup = await browser.newPage();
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

    // Hibernate inactive goes through the service worker and is attributed to Tabby.
    await popup.click("#btn-hibernate-all");
    await popup.waitForFunction(() => document.querySelector("#btn-hibernate-all").textContent.trim() === "Hibernate inactive");
    const discarded = Object.keys((await session("tabbyDiscarded")).tabbyDiscarded || {}).length;
    const breakdown = await popup.$eval("#sleep-breakdown", el => el.textContent);
    check("Hibernate inactive records Tabby's discards", discarded >= 4, `${discarded} recorded`);
    check("footer attributes sleeping tabs to Tabby", /by Tabby/.test(breakdown) && !/MB/.test(breakdown), breakdown);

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

// ─── Scenario 2: quit Chrome, start it again, restore the previous session ───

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

for (const scenario of [firstRunScenario, restartScenario]) {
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
