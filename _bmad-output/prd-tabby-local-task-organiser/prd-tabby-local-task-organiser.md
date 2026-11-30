---
title: "Tabby: local, task-aware tab organiser"
template: prd
label: "Initiative PRD"
version: 1.4.0
status: draft
created: "2026-11-30"
updated: "2026-11-30"
author: "John (bmad-agent-pm), unattended run seeded by Mary's analysis"
stakes: "public launch (Chrome Web Store), solo owner"
sources:
  - ../research-tabby-competitive-landscape/research-tabby-competitive-landscape.md
  - ../../manifest.json
  - ../../background.js
  - ../../popup.js
  - ../../popup.html
  - ../../PRIVACY_POLICY.md
  - ../../tests/unit.test.js
---

# Tabby: local, task-aware tab organiser

> Draft written without the owner in the room. Every judgment call is tagged `[ASSUMPTION: ...]` in place or listed under [Assumptions](#assumptions), and the decisions only the owner can make are in [Open questions for the owner](#open-questions-for-the-owner). Sections marked **OWNER INPUT NEEDED** cannot be finalised without you.

## Table of Contents

- [Problem and users](#problem-and-users): who it is for, positioning, why now
- [OKRs](#okrs): goals and success metrics with graded bands
- [Scope and non-goals](#scope-and-non-goals): MVP in/out, what stays and changes
- [Invariants](#invariants): rules every epic inherits (privacy, no silent destruction)
- [Quality budgets](#quality-budgets): non-functional requirements with numbers
- [Shared nouns and seams](#shared-nouns-and-seams): Task, Snapshot, Archive, Rule; Chrome APIs
- [Journeys](#journeys): four end-to-end flows
- [Epic map](#epic-map): E00 to E04, build order and effort
- [Feature requirements (seed for epic PRDs)](#feature-requirements-seed-for-epic-prds): testable requirements per epic
- [Deferred decisions and risks](#deferred-decisions-and-risks)
- [Open questions for the owner](#open-questions-for-the-owner)
- [Assumptions](#assumptions)

## Problem and users

**Reads on:** [the competitive analysis](../research-tabby-competitive-landscape/research-tabby-competitive-landscape.md) (source numbers like [2] below refer to its appendix) and the Tabby 0.1.0 source in this repo.

**The problem.** People who work in the browser keep tabs open as stand-ins for unfinished tasks, find it hard to close them in case they are still needed, and a quarter of participants in the CMU study had crashed their browser or machine from tab load [21]. Today they pick between two bad options. Chrome's own organisation (Tab Organizer, saved groups) works only when signed in and synced, and the AI grouping sent titles and URLs to Google at launch and is disabled on enterprise and education accounts [1][2][3]. The tools that stay local (OneTab, Session Buddy, Tab Wrangler) store or close tabs but don't organise them, and the storage ones have a long record of losing data [13][14][16].

**What Tabby is today.** A popup with search, manual sleep, a click-to-group-by-domain button and a single-slot session restore. Most of it duplicates Chrome (see the analysis, section 2). The grouping button can ungroup and recolor the user's own groups, and ungrouping a saved group deletes it on every synced device [1] (popup.js:350-378). The session slot is overwritten as soon as Chrome starts without restoring (background.js:156, 164-203).

**Who it serves.**

- *Primary:* knowledge workers and developers on desktop Chrome who run several tasks at once with 20 to 100+ tabs, and who either can't or won't use Chrome's signed-in, cloud features. Work profiles where admins disable sync or Experimental AI are the sharpest case [2]. `[ASSUMPTION: this segment exists in useful numbers; no market sizing was found]`
- *Secondary:* people burned by OneTab or Session Buddy data loss looking for something that won't lose their tabs [16][18].
- *Not for:* people with under ~10 tabs (Memory Saver and Tab Search are enough), teams wanting shared workspaces or cross-device sync (Workona, Toby), anyone wanting AI over page content (Gemini in Chrome [24]).

**Positioning.** For people who live in too many tabs and won't hand their browsing to a cloud, Tabby groups tabs by the task you're doing, keeps a local history you can rewind, and puts stale tabs away without losing them. Unlike Chrome's Tab Organizer it needs no sign-in and sends nothing anywhere; unlike OneTab or Session Buddy it organises, and it doesn't lose your data.

Working tagline: "Your tabs, sorted by task. Nothing leaves your machine." **OWNER INPUT NEEDED** (OQ-8).

**Why now.** The Prompt API has been available to extensions since Chrome 138, so naming a group on the device is possible for the first time [8]. Chrome Web Store tightened limited-use and disclosure rules from 1 Aug 2026 [11][12], which favours a product built local-first. And the Great Suspender episode still shapes how this audience reads permissions [15].

## OKRs

**OWNER INPUT NEEDED.** These are proposals to react to. Tabby collects no telemetry and this PRD keeps it that way (INV-1), so every measure below is either from the Chrome Web Store developer dashboard, from a scripted test suite, or computed locally and shown only to the user. Today's values are unknown because I could not confirm Tabby is published (OQ-2).

**O1. People trust Tabby with their tabs.**

| Id | Measure | Today | Passable | Good | Excellent | How and when measured | Epics |
|---|---|---|---|---|---|---|---|
| OKR-1 | Restore fidelity: share of scripted scenarios (crash, restart without restore, multi-window, groups, pinned) where restore reproduces windows, groups, order and pinned state | Fails "restart without restore" by design (single slot) | 90% | 100% | 100% plus scroll-free lazy load in all | Puppeteer suite, every release | E02 |
| OKR-2 | Data-loss reports attributable to Tabby (store reviews plus GitHub issues) | Unknown | 0 confirmed per release | 0 per quarter | 0 per year | Manual review of store reviews and issues, monthly | E00, E02, E03 |

**O2. Organisation happens without effort.**

| Id | Measure | Today | Passable | Good | Excellent | How and when measured | Epics |
|---|---|---|---|---|---|---|---|
| OKR-3 | Auto-group keep rate: share of Tabby-created groups not ungrouped or dissolved by the user within 10 minutes | n/a (no auto-grouping) | 60% | 75% | 85% | Counted locally, shown on a local stats page; dogfood cohort shares screenshots | E01 |
| OKR-4 | Share of open tabs that sit in a group, median across dogfood cohort | Unknown | 40% | 60% | 75% | Local stats page, weekly during beta | E01, E03 |

**O3. Tabby earns its place on the toolbar.**

| Id | Measure | Today | Passable | Good | Excellent | How and when measured | Epics |
|---|---|---|---|---|---|---|---|
| OKR-5 | Weekly users divided by cumulative installs, 60 days after launch | Unknown | 30% | 45% | 60% | CWS developer dashboard, monthly | all |
| OKR-6 | Store rating (min 20 ratings) | Unknown | 4.3 | 4.5 | 4.7 | CWS listing, monthly | all |

**Counter-metrics.** Permission count stays at today's four plus at most `favicon` (keeps OKR-3/4 from being bought with content scripts). Undo usage on Tabby-initiated changes is watched next to OKR-3: a high keep rate with heavy undo means users are fighting it. Storage used stays under the budget in QB-3, so OKR-1 isn't bought with unbounded history.

`[ASSUMPTION: OKR-5 and OKR-6 matter only if Tabby is meant as a product, not a portfolio piece (OQ-1)]`

## Scope and non-goals

**In for this MVP of the new direction**

- E00 trust fixes to the existing features.
- E01 task-aware auto-grouping by tab lineage, deterministic; on-device naming as an opt-in enhancement.
- E02 session time machine (rolling local snapshots, restore any of them).
- E03 declutter digest plus local archive (stash, search, reopen).

**Later, and what would bring it in**

- E04 hibernation rules (timer, per-site and per-group rules, sleep a group). Comes in once E01 is stable, because group-level rules need Tabby-managed groups to exist. Memory Saver covers the basic need meanwhile [5].
- Encrypted export/import of snapshots and archive to a file. Comes in if users ask to move between machines.
- Edge and other Chromium browsers. Comes in when someone asks and the APIs behave the same.

**Never**

- Cloud sync, accounts, servers, analytics, ads. Not even "anonymous".
- Reading page content (no content scripts, no host permissions).
- Team or shared workspaces.
- A new tab page takeover.
- Cloud AI of any kind, including user-supplied API keys.

**What stays, what changes, what's added**

| Stays | Changes | Added |
|---|---|---|
| Popup with search, focus on click, per-tab sleep (popup.js:121-290) | "Group tabs" stops deduping, ungrouping and recoloring existing groups (popup.js:350-378) | Lineage-based auto-grouping (E01) |
| Four permissions, no host permissions (manifest.json:6-11) | Hibernation threshold becomes a real, persisted setting (background.js:19) | Snapshot timeline (E02) |
| Auto-sleep skips active, pinned, audible tabs (background.js:101) | "Memory freed: ~N MB" estimate replaced by honest counts (popup.js:9, 430) | Archive and digest (E03) |
| Local-only storage | Restore keeps windows separate and loads tabs lazily (popup.js:478-531) | In-product data disclosure with consent (E00) |
| | Snapshot label shows real date (popup.js:475) | |

Things current users may rely on that nobody wrote down: domain grouping itself. Some users may like it. E01 keeps "group by site" as a manual option rather than deleting it. `[ASSUMPTION]`

**Ambition check.** Four epics for a solo owner is a lot. If time is tight, ship E00 plus E02 as release 1 (fixes the broken "never lose a tab" promise, mostly small), then E01 as release 2. E03 can wait without hurting the thesis. Headless, so nothing is cut here; see OQ-11.

## Invariants

- **INV-1 Local only:** no URL, title, timestamp or derived data leaves the device; extension code makes no network requests of its own. Chrome's own model download for the Prompt API is the one allowed exception and needs explicit opt-in.
- **INV-2 Permission floor:** no host permissions and no content scripts. Any new permission needs owner sign-off, an updated privacy policy and an updated in-product disclosure before release.
- **INV-3 No silent destruction:** Tabby never ungroups, deletes, recolors or renames a group it did not create, and every Tabby-initiated change to tabs or groups can be undone from Tabby's UI.
- **INV-4 Archive before close:** Tabby never closes a tab unless it has first written that tab to the local archive and the write succeeded.
- **INV-5 Disclosure first:** before Tabby stores any tab data, the user has seen an in-product disclosure of what is stored locally and accepted it [12].
- **INV-6 Works without AI:** every feature is complete without the Prompt API; the model only improves names.
- **INV-7 Sleep safety:** Tabby never discards an active, pinned or audible tab, or one on the user's keep-awake list.

## Quality budgets

The non-functional requirements, kept to the ones with a number attached.

- **QB-1 Popup speed:** popup interactive in under 150 ms with 200 open tabs on a mid-range laptop. `[ASSUMPTION: target picked, not measured today]`
- **QB-2 Background cost:** service worker work per tab event under 20 ms median; no polling more often than the 5 minute alarm except debounced event saves (pattern already in background.js:164-203).
- **QB-3 Storage:** everything Tabby stores stays under 8 MB of the 10 MB `storage.local` quota [9], with oldest snapshots evicted first; no `unlimitedStorage` unless OQ-6 says otherwise.
- **QB-4 Restore cost:** restoring a 100-tab snapshot creates tabs discarded or unloaded except the focused one per window, so restore does not spike memory.
- **QB-5 Grouping latency:** a new tab opened from a grouped tab joins its group within 1 s.
- **QB-6 Tests:** unit tests import the shipped modules instead of copying functions (tests/unit.test.js:35-36); each epic adds tests for its invariants (INV-3, INV-4 in particular).

## Shared nouns and seams

| Noun | What it is | States | Record held by |
|---|---|---|---|
| Tab | A Chrome tab | open, discarded, closed | Chrome |
| Group | A Chrome tab group | user-owned, Tabby-managed; open, closed (saved) | Chrome; Tabby keeps a list of ids it manages |
| Task | Tabby's cluster of tabs that belong to one piece of work, from lineage and time | forming, active, idle, archived | Tabby (`storage.local`), rendered as a Tabby-managed Group |
| Lineage edge | "Tab B was opened from tab A" (`openerTabId`) plus time | live for one browser session | Tabby (`storage.session`) |
| Snapshot | Point-in-time copy of windows, tabs (url, title, pinned, group) and groups (name, color) | kept, evicted | Tabby (`storage.local`) |
| Archive entry | A tab or group Tabby put away (stash) | archived, restored, deleted | Tabby (`storage.local`) |
| Digest | Periodic list of stale and duplicate tabs suggested for archiving | pending, acted on, dismissed | Tabby |
| Rule | User setting: keep-awake site, sleep timer, never-group site | on, off | Tabby (`storage.local`) |

```mermaid
erDiagram
  TASK ||--|| GROUP : "rendered as (Tabby-managed)"
  TASK ||--o{ TAB : contains
  TAB ||--o{ LINEAGE_EDGE : "opened"
  SNAPSHOT ||--o{ TAB : "copies"
  SNAPSHOT ||--o{ GROUP : "copies"
  ARCHIVE_ENTRY }o--|| TAB : "was"
  RULE }o--o{ TAB : "applies to"
```

**Seams**

- **Chrome tabs and tabGroups APIs.** Chrome owns the record; Tabby reads and writes. Group ids change across restarts, so anything persisted is keyed by Tabby's own ids plus URL, not Chrome ids.
- **Chrome sync of saved groups.** Chrome owns it. Any change Tabby makes to an open saved group propagates to the user's other devices, and ungroup deletes it everywhere [1]. Extensions can't see closed saved groups and have edit limits on open ones [10]. This is why INV-3 exists.
- **Memory Saver.** Chrome owns it and discards on its own schedule [5][6]. Tabby's sleep must not fight it; Tabby reports both kinds of discard honestly.
- **Prompt API.** Chrome owns the model, download and availability [8]. Tabby calls it only after opt-in and only when `availability()` says it is ready.

## Journeys

- **UJ-1 Task forms by itself.** Priya, a backend engineer, opens an incident ticket from Slack, clicks through to a dashboard, a GitHub PR and two Stack Overflow answers. Tabby sees they all descend from the ticket tab and puts them in one group named from the ticket title (or "Incident 1234" via the on-device model if she opted in). She opens a fresh tab from the address bar for lunch plans; it stays out. (E01)
- **UJ-2 Rewind.** Chrome updates overnight and Priya starts it without restoring. She opens Tabby, sees a timeline of snapshots, picks "yesterday 17:42, 3 windows, 61 tabs, 7 groups", and gets her windows and groups back with tabs unloaded until she clicks them. (E02)
- **UJ-3 Friday clean-up.** Tabby's digest shows 28 tabs untouched for a week and 5 duplicates. Priya archives them in one click; two weeks later she searches the archive for "flamegraph" and reopens the one she needed. (E03)
- **UJ-4 First run.** A new user installs Tabby, sees what is stored locally and why, accepts, and picks whether auto-grouping is on. Nothing is stored before that. (E00)

```mermaid
flowchart LR
  A[Install] --> B[Disclosure and consent E00]
  B --> C[Browse: tabs open from tabs]
  C --> D[Auto-group by task E01]
  C --> E[Snapshots every change E02]
  D --> F[Idle tabs and duplicates]
  F --> G[Digest and archive E03]
  E --> H[Crash or restart]
  H --> I[Pick snapshot and restore E02]
  G --> J[Search archive and reopen]
```

## Epic map

### E00 Trust baseline

**Status 2026-11-30:** R1 to R6 implemented and covered by unit tests plus an automated smoke run in Chrome for Testing; pending the owner's manual check in their own Chrome and the release itself.

Fixes what 0.1.0 gets wrong before anything new ships: remove dedupe/recolor from grouping, make the threshold a setting, honest stats, real snapshot dates, escape the search query in the empty state (popup.js:135), in-product disclosure and consent, tests against real modules. Done when the existing features obey INV-3, INV-5 and QB-6. Moves OKR-2. Effort: small, about 2 to 4 days. Needs nothing.

### E01 Task-aware auto-grouping

Groups tabs automatically by lineage (`openerTabId` chains) and time proximity, names the group from the root tab's title, optionally refines the name with the on-device Prompt API. Done when a link-opened tab joins its parent's task group within QB-5 and the user can turn it off, rename, or pull a tab out without Tabby fighting back. Moves OKR-3, OKR-4. Effort: medium for lineage, plus medium for model naming. Needs E00 (INV-3 behaviour in place).

Saved for epic: keep "group by site" as a manual command; never move tabs into a user-owned group; tabs opened from the address bar or bookmarks start no task until a second related tab appears.

**Dogfood prototype and decision criteria (agreed 2026-12-01).** Before the full build, a prototype behind "Auto-group by task (experimental)" (off by default, not published) runs in the owner's own Chrome for two weeks. It covers E01-R1 to R5 (global switch only) and counts, locally, the numbers below in Tabby's settings. Goal: find out whether grouping by opener produces groups the owner keeps without having to correct Tabby.

| Signal | Measure | Target |
|---|---|---|
| Groups survive | Tabby groups still there 10 minutes after creation, over those kept plus those the user ungrouped (OKR-3); groups closed with their tabs are left out | 60% or more |
| No fighting | Renames, recolors, tabs pulled out and groups ungrouped | Falling over the two weeks |
| It organises | Share of non-pinned tabs in any group, sampled every 5 minutes (OKR-4) | 40% or more |
| Owner wants it | Would the owner leave it on? | Yes |

Outcomes: all met, build full E01 (undo from the popup per INV-3, per-window switch, never-group list, on-device naming) as release 2, 0.3.0. Groups make sense but the rule misfires: tune the thresholds or the rule and run one more week, once. Not met: drop auto-grouping, keep "group by site" as the manual command, and position Tabby on "never lose a tab" (E02, E03). Since this is one user, a pass is followed by giving the unpacked build to three to five heavy-tab colleagues before publishing.

Prototype status 2026-12-01: built on branch `e01-prototype`. Known gap found while testing: Chrome gives tabs created over CDP (and possibly other non-link sources) the active tab as opener, starting at about:blank, so they read as children. Ctrl+T tabs are handled (they start as New Tab). If unrelated tabs land in groups during the dogfood, this is the first suspect; the "pulled out" count shows it.

### E02 Session time machine

**Status 2026-11-30:** R1 to R7 implemented. Decisions: OQ-13 settled as full copies, not deltas (a 100-tab snapshot is about 20 KB; the retention below keeps the history near 1 MB of the 7 MB snapshot budget). Retention is the 20 newest snapshots, plus the last of each of the 5 latest browser sessions, plus the last of each of the past 7 days, with oldest-first eviction if the budget is still exceeded. A title-only change refreshes the newest entry of the same browser session instead of adding one. R3 is enforced by a 60 s warmup after Chrome starts plus the per-session retention rule. Restore runs in the service worker and puts every tab but the first per window to sleep once its URL commits. Covered by unit tests and an e2e scenario that quits and restarts Chrome on the same profile; pending the owner's manual check.

Replaces the single `lastSession` slot with a capped ring of snapshots, a timeline in the popup and a faithful restore (windows kept separate, groups and pinned restored, tabs lazy). Done when OKR-1 Passable holds in the scripted suite. Moves OKR-1, OKR-2. Effort: small to medium. Builds on the debounced save already in background.js:164-203.

Saved for epic: never write a snapshot that is a strict subset taken within 60 s of startup over a richer one; mark snapshots taken right before shutdown.

### E03 Declutter digest and archive

A weekly (configurable) digest of stale tabs and duplicates with one-click archive, plus a searchable archive with restore. Done when UJ-3 works end to end and INV-4 is tested. Moves OKR-4, OKR-2. Effort: medium. Needs E02's storage layout and eviction.

**Status 2026-12-01:** R1 to R6 implemented on branch `e03-declutter` (stacked on `e01-prototype` and `inv3-undo`), pending owner's manual check. Decisions: staleness from `tab.lastAccessed` (OQ-15), with options of 3, 7, 14 or 30 days, default 7; pinned, active, audible and non-web tabs are never suggested; a tab reopened by Tabby's restore keeps its snapshot age until the user opens it. Duplicates (OQ-14): same URL after dropping the fragment, `utm_*` and a fixed list of click IDs (fbclid, gclid, msclkid and similar), ignoring parameter order and a trailing slash; generic names such as `ref` stay, and www/bare hosts stay apart; the copy kept is the active, then pinned, then audible, then most recently used one. The digest is a bar in the popup; the icon badge shows the count at most once per period (weekly default, daily or never), cleared when the digest is opened. Archive: worker-only writes through one queue, INV-4 enforced by writing, reading back and closing only confirmed tabs, own cap of 2000 entries and 900 KB next to the 7 MB snapshot budget (QB-3); archiving is in the undo log and undoing reopens tabs with their groups. No premium gating yet: OQ-10 is open and the archive is one module, so gating is a check at its entry points. INV-4 is tested with faults injected into the worker (write rejected, write silently lost). Disclosure gained an archive line while CONSENT_VERSION stays 1: neither consent text has shipped. If 0.2.0 is published before E03, bump CONSENT_VERSION when E03 ships.

### E04 Hibernation rules (later)

User timer, keep-awake and sleep-fast site rules, sleep a whole group, respect `autoDiscardable`. Done when a rule set survives restart and INV-7 is tested. Moves OKR-5 indirectly. Effort: small. Needs E01 for group-level rules.

**Build order:** E00, E02, E01, E03, then E04. E02 goes before E01 even though E01 is the headline: it is cheaper, fixes the promise the onboarding already makes, and E03 reuses its storage. `[ASSUMPTION: owner agrees trust before novelty]` The epic I am least sure of is E01: whether lineage alone produces groups people keep (OKR-3) is untested, so it should start with a dogfood prototype before full build.

## Feature requirements (seed for epic PRDs)

The template keeps detailed requirements in each epic's own PRD. The brief for this run asked for functional requirements here, so these are seeds, numbered per epic, for Sofia or the epic PRD to lift and refine.

**E00 Trust baseline**

- E00-R1: "Group tabs" never ungroups, recolors or renames a group Tabby did not create; untitled user groups are left alone.
- E00-R2: The hibernation threshold is chosen in the UI (off, 15, 30, 60, 120 min), persisted, and not reset on startup.
- E00-R3: Stats show counts (open, asleep by Tabby, asleep by Chrome); no MB estimate unless measured.
- E00-R4: Snapshot age shows "today", "yesterday" or a date as appropriate.
- E00-R5: First run shows the disclosure (what is stored, where, for what) and stores nothing until accepted; declining leaves search and manual actions working.
- E00-R6: Unit tests run against the shipped code, not copies.

**E01 Task-aware auto-grouping**

- E01-R1: A tab opened from a tab in a Tabby-managed group joins that group.
- E01-R2: When a tab opens two or more descendants within 10 minutes, Tabby creates a group for the root and its descendants, named from the root tab's title (trimmed to 24 characters). `[ASSUMPTION: thresholds to tune in dogfood]`
- E01-R3: Pinned tabs, New Tab pages, and tabs on a never-group list are never grouped.
- E01-R4: If the user renames, recolors or drags a tab out of a Tabby group, Tabby does not undo it; a tab dragged out is not re-added.
- E01-R5: Auto-grouping can be switched off globally and per window.
- E01-R6: With opt-in and `LanguageModel.availability()` ready, Tabby proposes a short name from the titles of the group's tabs (titles only, never page content); otherwise it uses the root title. Spike 2026-12-01: `LanguageModel` is exposed to both the service worker and extension pages in Chrome 158 with no flag or extra permission. In Chrome for Testing `availability()` returns "unavailable", most likely because automation turns off component updates, which is how Gemini Nano is downloaded; the owner's hardware (Apple M4 Pro, 24 GB) meets the requirements. To confirm on a real profile: chrome://on-device-internals.
- E01-R7: "Group by site" remains available as a manual command that creates only Tabby-managed groups.

**E02 Session time machine**

- E02-R1: A snapshot is written after tab or group changes (debounced) and on the 5 minute alarm when state changed since the last one.
- E02-R2: Snapshots are kept in a ring capped by QB-3, keeping at least one per day for the last 7 days.
- E02-R3: A snapshot taken within 60 s of browser startup never evicts or replaces the last snapshot from the previous browser session.
- E02-R4: The popup lists snapshots with time, window count, tab count and group count.
- E02-R5: Restore recreates each window separately, with groups (name, color), pinned state and order; tabs other than the first per window are created unloaded.
- E02-R6: Restore of the same snapshot twice in a row asks before duplicating.
- E02-R7: Non-http(s) tabs are listed in the restore summary as skipped, not silently dropped.

**E03 Declutter digest and archive**

- E03-R1: A tab is stale when not activated for N days (default 7, configurable).
- E03-R2: Duplicates are tabs whose URLs match after removing fragment and common tracking params.
- E03-R3: The digest is shown in the popup (badge count on the action icon), never as a system notification by default.
- E03-R4: Archive writes (url, title, group name, archived time) and confirms the write before closing the tab (INV-4).
- E03-R5: The archive is searchable by title and URL and restores single entries or a whole archived group.
- E03-R6: The user can delete archive entries and clear the archive.

**E04 Hibernation rules (later)**

- E04-R1: Keep-awake and sleep-fast lists by site.
- E04-R2: "Sleep this group" discards every eligible tab in a group.
- E04-R3: Tabs with `autoDiscardable: false` are never discarded by Tabby.

## Deferred decisions and risks

| Id | Decision deliberately not made here | Settled by | Owner | Needed by |
|---|---|---|---|---|
| OQ-12 | Exact lineage thresholds (descendant count, time window) | E01 dogfood | Owner | Before E01 build |
| OQ-13 | Snapshot diffing format (full copies vs deltas) to fit QB-3. Resolved 2026-11-30: full copies, see E02 status | E02 design | Owner | Before E02 build |
| OQ-14 | Duplicate URL normalisation rules. Settled 2026-12-01, see E03 status | E03 | Claude | Settled |
| OQ-15 | Where "last activated" lives for E03-R1 staleness. Since 2026-11-30 `tabAccessTimes` is in `storage.session` (cleared when the browser closes) because tab IDs are reused across browser sessions, so it cannot measure days. Options: Chrome's `tab.lastAccessed`, or a separate persistent record keyed by URL, not tab ID, with its own eviction under QB-3 and a privacy policy entry. **Spike 2026-12-01 (Chrome 158 for Testing, session restore):** `tab.lastAccessed` survives a restart; background tabs came back with their pre-restart value, the tab restored in front got a fresh one. Settled for E03: use `tab.lastAccessed`, and carry it in snapshots so tabs reopened by Tabby's restore keep their age | E03 design | Claude | Settled |

| Risk | Impact | What is being done |
|---|---|---|
| Lineage misses tabs opened from the address bar, bookmarks or other apps (no `openerTabId`) | E01 groups feel incomplete, OKR-3/4 miss | E01-R2 only groups confident cases; manual "add to task"; measured in dogfood |
| Tabby edits on saved groups sync to other devices [1][10] | Changes appear on a user's other machines | INV-3; Tabby only edits groups it created |
| Prompt API unavailable on many machines (22 GB free, >4 GB VRAM or 16 GB RAM) [8] | Naming falls back to titles for most users | INV-6; naming is a bonus, not the pitch |
| Chrome ships an on-device Tab Organizer or desktop Tab Declutter [2][23] | Overlap returns | Positioning rests on no sign-in, no sync, durable local history, not on AI |
| MV3 service worker suspends between events | Debounced timers lost | Persist pending state; alarm catch-up already in place |
| CWS rejects or flags disclosure | Listing blocked | E00-R5 ships before any new data type |
| `storage.local` quota exhausted | Writes fail silently, history lost | QB-3 eviction plus a test filling storage to quota |

## Open questions for the owner

- **OQ-1 Product or portfolio piece?** Resolved 2026-11-30: both. The owner intends to monetise and also uses Tabby as a learning project built around a real pain. OKR-5/6 stay; pricing becomes a real question (OQ-10).
- **OQ-2 Is 0.1.0 published, and with how many users?** Resolved 2026-11-30: published on the Chrome Web Store, zero users. Every "Today" baseline is zero, nobody depends on current behavior, and E00 is not a hotfix. It still ships before anything new, because the listing is live and the disclosure requirement (E00-R5) applies to it.
- **OQ-3 Allow opt-in on-device naming?** Resolved 2026-11-30: yes, opt-in only, off by default.
- **OQ-4 Any telemetry, ever?** Resolved 2026-11-30: none. Measurement comes from the store dashboard, reviews and feedback, and an uninstall survey via `chrome.runtime.setUninstallURL` (a page the user chooses to fill in, nothing sent automatically). Original default: Success is measured through the store dashboard, a scripted suite and a local stats page. Relaxing this (for example opt-in anonymous counters) is the single biggest lever on measurement quality and the biggest risk to the pitch.
- **OQ-5 May Tabby ever add tabs to a group the user made?** Default here: no.
- **OQ-6 Request `unlimitedStorage` for longer history?** Default here: no, stay under 8 MB.
- **OQ-7 Other browsers?** Default here: Chrome only for this MVP.
- **OQ-8 New name or tagline?** "Smart tab groups, zero effort" overclaims today; proposed "Your tabs, sorted by task. Nothing leaves your machine."
- **OQ-9 Favicons.** Resolved and shipped 2026-11-30: the popup reads icons from Chrome's local `_favicon` cache, with the `favicon` permission added to the manifest and the privacy policy.
- **OQ-10 Monetisation.** Reopened by OQ-1: the owner wants revenue. Local tools in this category are free [13], so the model (one-time license, freemium on E01/E03, donations) needs a decision before E03. Any license check must respect INV-1.
- **OQ-11 Release slicing.** Resolved 2026-11-30: release 1 is E00 plus E02, release 2 is E01, subject to the E01 dogfood decision criteria in the epic map.
- **OQ-15 Target users.** Is the "work profile with sync or AI disabled" segment real for you? Talking to five heavy-tab colleagues would settle it faster than any metric.

## Assumptions

- Altitude is an initiative PRD (several capabilities sharing invariants), not a program or a single epic.
- No `active_initiative` is set, so the document lives loose under `_bmad-output/`.
- The privacy stance ("no data leaves the device") is a hard constraint; nothing here relaxes it.
- Stakes are a public Chrome Web Store launch by a solo owner; review depth was Standard.
- The primary segment (heavy-tab users who can't or won't use signed-in Chrome features) exists in useful numbers; no sizing data was found.
- OKR bands, QB numbers and E01 thresholds are proposals, not agreed targets.
- Owner prefers trust fixes before new features (build order E00, E02, E01, E03).
- Domain grouping is kept as a manual command in case existing users rely on it. OQ-2 found no existing users, so this is now a product choice, not a compatibility one.
- "Feature requirements" deviates from the template (which leaves requirements to epic PRDs) because the brief for this run asked for them here; ids use `E0N-RN` because the template forbids an `FR` prefix.
- Code citations reflect the working tree on 2026-11-30, which the owner was editing during this run.
