---
title: 'competitive research: Tabby vs native Chrome and tab-manager extensions'
type: 'competitive'
topic: 'Where Tabby overlaps native Chrome, where the whitespace is, and which 3-5 bets make it worth installing'
decision: 'Pick a direction and a short list of standout features for Tabby, keeping "no data leaves the device" as a hard constraint'
source: 'native run (inline, headless), plus a read of the Tabby source at the working tree state of 2026-11-30'
status: draft
preset: 'standard'
validation: 'normal'
created: '2026-11-30'
updated: '2026-11-30'
author: 'Mary (bmad-agent-analyst), unattended run'
---

# Tabby: product and competitive analysis

## Executive summary

Tabby today is mostly a thin skin over things Chrome already does for free. Tab search, tab discarding, session restore and saving tab groups are all native now [1][3][5]. The one feature carrying the tagline, "Smart tab groups, zero effort", is a manual button that buckets tabs by root domain (popup.js:339-423). That is neither smart (a task usually spans several domains) nor zero effort (nothing happens until you click). Worse, the same button recolors every group in the window and ungroups any group whose title collides with another, which includes every pair of untitled groups (popup.js:350-378). Chrome's own help says ungrouping a saved group deletes it on every synced device [1]. So the headline feature can destroy the user's organisation.

What Tabby does have is worth keeping: four permissions, no host permissions, no account, and nothing leaving the device (manifest.json:6-11, PRIVACY_POLICY.md). Every serious organiser in the market either needs an account and a cloud (Workona, Toby [13][19][20]) or sends tab titles and URLs to Google (Chrome's Tab Organizer at launch [2]). The local-only tools that remain (OneTab, Session Buddy, Tab Wrangler [13][14]) are storage or cleanup tools, not organisers, and two of them carry years of data-loss complaints [16][18].

The whitespace is narrow but real: **automatic, task-aware organisation that runs entirely on the device, backed by local history the user can trust.** The recommended bets, in priority order:

1. Task-aware auto-grouping using tab lineage (which tab opened which), with optional on-device naming through Chrome's Prompt API.
2. A local session time machine: rolling snapshots instead of the single overwrite-prone slot.
3. A declutter digest: stale tabs and duplicates surfaced on a schedule, stashed to a local, searchable archive with one click.
4. Hibernation rules that Memory Saver does not offer: a real timer, per-site and per-group rules, and "sleep this group".

Biggest caveat: Chrome keeps shipping into this space (saved groups in 2024, Gemini working across tabs in 2026 [24]). Any bet that is just "Chrome but slightly better" has a short shelf life. The defensible line is the privacy one: Google's versions of these features are tied to sign-in, sync and cloud models, and Tabby's are not.

## 1. What Tabby actually ships (code read, not evidence)

These observations come from the source and are product context, not market evidence. Line numbers refer to the working tree on 2026-11-30, which the owner was editing during this analysis: mid-run, background.js gained event-driven session saves, moved access times to `storage.session` and serialised access-time writes, and PRIVACY_POLICY.md was updated to match. Citations below are against the final state seen.

**Grouping.** `groupTabsByDomain` (popup.js:339-423) runs only when the user clicks "Group tabs". It skips pinned tabs and New Tab pages (popup.js:389), buckets the rest by root domain using a hand-written list of 20 two-part TLDs (popup.js:549-568), and creates a group only when two or more tabs share a domain (popup.js:408). Before that it does two destructive things:

- Phase 1 groups existing groups by lowercased title and ungroups every duplicate (popup.js:350-365). Untitled groups all share the key `""`, so with three untitled groups in a window, two get ungrouped. If those were saved groups, Chrome deletes them on every device on the account [1].
- Phase 2 reassigns a color to every existing group, user-created ones included (popup.js:372-378). Color is often the only cue people use to tell groups apart.

**Hibernation.** A 5 minute alarm discards tabs idle for 30 minutes, skipping active, pinned, already discarded and audible tabs (background.js:6-8, 87-114). The threshold is written back to the constant on every startup (background.js:19), so there is no user setting, although the privacy policy describes "your hibernation threshold preference". There is no exception list, and unlike Chrome's own heuristics [5] it does not protect tabs with half-filled forms, so a discard can throw away typed input. A page that reloads itself counts as "accessed" on every load (background.js:75-76) and never sleeps. Access times now live in `storage.session` behind a serialised update queue (background.js:34-58), which fixes an earlier lost-update race and stale tab-ID reuse across restarts; after a restart, `tab.lastAccessed` is the fallback (background.js:105).

**"Memory freed".** The footer is `sleeping tabs x 50 MB` (popup.js:9, 430). It counts tabs Chrome discarded on its own as well, and it is not a measurement.

**Session restore.** One slot, `lastSession`, overwritten on every save (background.js:156). The new event-driven saving (background.js:164-203) and the empty-window guard (background.js:135) fix the staleness problem, but not the core one: if Chrome starts without restoring the previous tabs, the first tab event two seconds later replaces the old session with the new, near-empty one. The thing the onboarding promises ("Never lose a tab", popup.html) is exactly the case that fails. Restore also flattens every window into one new window, drops non-http tabs, loads every tab eagerly, and labels any snapshot older than an hour as "Saved today at HH:MM" even when it is from last week (popup.js:478-531, 475).

**Search.** Title and URL filter over open tabs (popup.js:121-135). Same thing as Chrome's Tab Search, which also covers recently closed tabs and other devices [1]. The search query is interpolated into `innerHTML` without escaping (popup.js:135); low severity in an extension popup under MV3 CSP, but it is an HTML injection.

**Tests.** 57 tests pass (`node tests/unit.test.js`), but they exercise verbatim copies of the functions (tests/unit.test.js:35-36), not the shipped files, so they can drift silently. Nothing covers the destructive grouping phases or the new event-driven save.

**Assets.** Permissions are `tabs`, `tabGroups`, `storage`, `alarms` with no host permissions (manifest.json:6-11). That is a genuinely small footprint and an easy Chrome Web Store review.

## 2. Native Chrome overlap

| Tabby feature | Native equivalent | Verdict |
|---|---|---|
| Search open tabs (popup) | Tab Search, Ctrl/Cmd+Shift+A, includes recently closed and other devices [1][26] | Redundant |
| Manual "Sleep" per tab, "Hibernate inactive" | Memory Saver discards automatically; `chrome://discards` for manual [5] | Mostly redundant |
| Auto-hibernate after 30 min | Memory Saver, three modes, no user timer [5]; per a Chromium source read, background floors of 6h / 4h / 2h [6] | Partial overlap, see whitespace |
| Save and restore last session | "Continue where you left off" startup setting; saved groups survive close [1] | Redundant for the happy path; Tabby's version is weaker |
| Group tabs | Manual groups, saved and synced by default since 2024 [1][3]; Tab Organizer suggests topic groups with AI [2] | Chrome's suggestion is smarter than Tabby's domain rule |
| Memory stat | None in Chrome UI [5] | Tabby's number is an estimate, not a measurement |

Two facts about the native features matter for positioning:

- **Tab Organizer is cloud and account bound.** It shipped in M121 for signed-in users who opt into Experimental AI, US first, disabled for enterprise and education accounts [2]. At launch the classification ran in the cloud on tab titles and URLs (secondary source, medium confidence [2]).
- **Saved groups are sync-shaped and fragile.** Ungroup and delete propagate to every device on the account, there is no undo, and saved groups are not in the bookmark export [1][4]. Extensions cannot see closed saved groups at all, and open saved groups have edit restrictions that Chrome has been loosening slowly [10].

**Conflict, reported both ways.** One tested review describes Memory Saver's Balanced mode as driven by memory pressure plus an on-device revisit model since Chrome 140 [5]; a second article reading Chromium source reports fixed minimum background times of 6, 4 and 2 hours [6]. Both agree on the part that matters here: the user cannot set a timer, and nothing is discarded inside roughly the first two hours on the default modes. Confidence on the exact numbers is medium.

**Other native moves to watch.** Chrome's Android "Tab Declutter" (auto-archive of inactive tabs) was reported coming to desktop in 2024, and later reports say it was removed from desktop builds; status unconfirmed, low confidence [23]. Chrome has no stable "close duplicate tabs" command per several 2026 guides [25]. Gemini in Chrome now works across up to ten tabs for summarising and comparing [24], which is cloud AI on page content and squarely the opposite of Tabby's stance.

## 3. Competitor teardown

| Product | What it is | Storage / account | Price | Where it hurts |
|---|---|---|---|---|
| OneTab | Collapse all tabs into one list | Local, no account [13] | Free | Years of data-loss reports after crashes and updates; data sits in hard-to-recover local storage [16] (competitor source, medium confidence) |
| Session Buddy | Session save and crash recovery | Local [13] | Free (sources disagree on a paid tier) | Reports of saved sessions disappearing after updates [18] (low confidence) |
| Tab Wrangler | Auto-close idle tabs into a searchable "corral" | Local, settings sync via browser, open source [14] | Free | Closes rather than suspends; default 1h after 20+ tabs [14]. No grouping |
| Workona | Project workspaces with tabs, docs, notes | Cloud, account required [13][19] | Free tier, paid around $84/yr per one roundup | Your URLs live on their servers [19] |
| Toby | Collections board on new tab page | Cloud, account required [13] | Free capped at 60 saved tabs, paid from about $4.50/mo [20] | Account and cloud; replaces new tab page |
| Great Suspender forks | Suspend tabs to a placeholder page | Local | Free | Original sold and pulled as malware in 2021 [15]; forks are maintained but trust is damaged [17] |
| AI tab organisers (Tab Organizer, AI Tab Organizer, TabAutopilot, etc.) | LLM grouping by topic | Mostly user API key or vendor cloud; some claim on-device | Mixed | Sends tab data to a model provider in most cases (store listings, unverified) |

The pattern: **local-only tools don't organise, and tools that organise aren't local.** Nobody credible occupies "automatic, task-aware, local".

The Great Suspender story is the category's trust wound [15]. It is the reason a minimal-permission, open, local-only extension can stand out on trust alone, and also the reason any future permission creep (host permissions, content scripts) will be read harshly by this audience.

## 4. User pain (what research says people actually struggle with)

The CMU CHI 2021 study on tab usage found people keep tabs open as a stand-in for unfinished tasks, struggle to close tabs that "might still be needed", and a quarter had crashed their browser or machine from tab load [21]. The same group built Skeema, which organises tabs by task rather than site, and reported users switched tasks more easily with it [22]. That is direct support for task-based over domain-based grouping, and it says nothing good about domain grouping.

The two recurring complaints across OneTab and Session Buddy reviews are data loss and fear of data loss [16][18]. In this category, trust in persistence is the product.

## 5. Platform constraints

- **On-device AI is real but gated.** The Prompt API (Gemini Nano) shipped for extensions in Chrome 138, runs offline after a one-time model download, and needs 22 GB free disk plus either more than 4 GB VRAM or 16 GB RAM and 4 cores, on Windows, macOS 13+, Linux or Chromebook Plus [8]. A big share of users will not qualify, so any AI feature needs a deterministic fallback.
- **`tabs.discard`, `autoDiscardable`, `lastAccessed` (121+), `frozen` (132+)** give everything needed for rule-based hibernation without new permissions [7].
- **Storage:** `chrome.storage.local` is 10 MB unless the extension requests `unlimitedStorage` [9]. A rolling snapshot history fits easily in 10 MB if snapshots store URL and title only and are capped.
- **Chrome Web Store policy (enforced from 1 Aug 2026):** data handled must be strictly necessary for the single purpose and prominently disclosed [11]. The user-data FAQ is explicit that local-only handling still needs a privacy policy and an in-product disclosure with explicit consent, not just a policy link [12]. Tabby's current onboarding has no such disclosure, which is a compliance gap independent of any new feature.

## Cross-dimension insights

- Chrome's smart features and Tabby's privacy stance point the same way. Google can only offer AI grouping by sending data to the cloud or by gating it on hardware. Tabby can offer a decent task grouping on every machine by using tab lineage, a signal that needs no model at all, and treat the on-device model as a bonus.
- The cheapest feature on the list (snapshot history) addresses the category's biggest fear (data loss) and fixes Tabby's own broken onboarding promise. Value per line of code is highest there.
- Memory Saver's long floors leave a gap only for people who want aggressive or predictable sleeping. That is a real but small segment; it should not lead the pitch.

## Contrary evidence

Red team was off for this run. The strongest counter-argument found in passing: Chrome is closing gaps every year, and tab managers as a category monetise poorly (most local tools are free [13]). A plausible reading is that Tabby should not try to be a product at all, only a portfolio piece. That is a legitimate owner decision and is listed as an open question.

## Recommendations

Feeds the PRD at `_bmad-output/prd-tabby-local-task-organiser.md`.

1. **Reposition** from "Smart tab groups, zero effort" to something like "Your tabs, organised by task. Nothing leaves your machine." Confidence: medium; rests on verified facts about competitors' storage [13][19] and Tab Organizer's requirements [2], plus a medium-confidence claim that it sends data to the cloud.
2. **Fix before building:** stop the destructive dedupe and recolor, make the hibernation threshold a real setting, replace the "memory freed" estimate with honest counts, add the in-product data disclosure [12]. Confidence: high (code-backed).
3. **Bet 1, task-aware auto-grouping** via `openerTabId` lineage and time proximity, with optional Prompt API naming [7][8]. Confidence: medium; the user-value evidence is one strong academic source [21][22], not market data.
4. **Bet 2, session time machine** (rolling local snapshots). Confidence: high on the need [16][18], high on feasibility [9].
5. **Bet 3, declutter digest** (stale and duplicate tabs stashed to a local archive). Confidence: medium; native duplicate handling is absent per secondary sources [25].
6. **Bet 4, hibernation rules.** Confidence: medium on demand; the gap versus Memory Saver is verified [5].

## Open questions

- Does Chrome's Tab Organizer still send tab data to Google, or has it moved on-device? Needs a current primary source or a network trace on a signed-in profile.
- How many target users meet the Prompt API hardware bar? Answerable only with opt-in local telemetry, which conflicts with the privacy stance, or with a public hardware survey.
- Is Tab Declutter coming back to desktop? Watch Chromium flags and release notes.
- Are the OneTab and Session Buddy data-loss complaints still frequent in the last 12 months? Needs a scrape of recent 1-3 star reviews.

## Source appendix

| n | claim / finding it supports | publisher | pub date | accessed | confidence |
|---|---|---|---|---|---|
| [1] | Tab Search scope; groups auto-saved and synced; ungroup and delete propagate to all devices | [Google Chrome Help](https://support.google.com/chrome/answer/2391819) | undated, live page | 2026-11-30 | high |
| [2] | Tab Organizer in M121: sign-in, Experimental AI, US first, no enterprise/edu; cloud classification at launch (secondary) | [Google blog, Jan 2024](https://blog.google/products-and-platforms/products/chrome/google-chrome-generative-ai-features-january-2024/) | 2024-01-23 | 2026-11-30 | high (features), medium (cloud detail) |
| [3] | Saved and synced tab groups across devices | [Google blog, Sep 2024](https://blog.google/products-and-platforms/products/chrome/google-chrome-update-september-2024/) | 2024-09 | 2026-11-30 | high |
| [4] | Saved groups not in bookmark export; ungroup trap | [The Tab Extension blog](https://thetabextension.com/blog/chrome-saved-tab-groups) | 2026 | 2026-11-30 | medium (vendor) |
| [5] | Memory Saver modes, no custom timer, protections, no RAM readout | [Supercharge Browser review](https://www.superchargebrowser.com/library/chrome-native-memory-saver-review/) | 2026 | 2026-11-30 | medium (vendor) |
| [6] | Memory Saver floors 6h/4h/2h from Chromium source | [The Tab Extension blog](https://thetabextension.com/blog/is-chrome-memory-saver-good) | 2026-08-16 | 2026-11-30 | medium (vendor, cites source) |
| [7] | tabs.discard, autoDiscardable, lastAccessed, frozen | [Chrome for Developers, tabs API](https://developer.chrome.com/docs/extensions/reference/api/tabs) | live | 2026-11-30 | high |
| [8] | Prompt API in extensions since Chrome 138; hardware requirements | [Chrome for Developers, Prompt API](https://developer.chrome.com/docs/ai/prompt-api) | live | 2026-11-30 | high |
| [9] | storage.local 10 MB, unlimitedStorage | [Chrome for Developers, storage API](https://developer.chrome.com/docs/extensions/reference/api/storage) | live | 2026-11-30 | high |
| [10] | Extensions cannot access closed saved groups; edit restrictions | [chromium-extensions group thread](https://groups.google.com/a/chromium.org/g/chromium-extensions/c/rypFJOkAlz8) | 2024 | 2026-11-30 | medium |
| [11] | CWS policy update: limited use, prominent disclosure, enforced 2026-08-01 | [Chrome for Developers blog](https://developer.chrome.com/blog/cws-policy-updates-2026?hl=en) | 2026-07-01 | 2026-11-30 | high |
| [12] | Local-only handling still needs policy and in-product disclosure | [CWS user data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq) | live | 2026-11-30 | high |
| [13] | OneTab, Session Buddy, Toby, Workona storage, account and pricing model | [Tabox comparison](https://www.tabox.co/compare) | 2026 | 2026-11-30 | medium (competitor) |
| [14] | Tab Wrangler: 1h default, 20-tab minimum, corral, lock, local, GPLv3 | [tabwrangler.com](https://tabwrangler.com/) | live | 2026-11-30 | high |
| [15] | The Great Suspender removed as malware | [9to5Google](https://9to5google.com/2021/02/04/the-great-suspender-extension-has-been-removed-from-chrome-web-store-for-containing-malware/) | 2021-02-04 | 2026-11-30 | high |
| [16] | OneTab data loss on crashes, reinstalls, updates | [Partizion blog](https://www.partizion.io/blog/onetab-lost-all-tabs) | undated | 2026-11-30 | medium (competitor) |
| [17] | Marvellous Suspender maintained, MV3, ratings slipping | [Supercharge Browser](https://www.superchargebrowser.com/library/marvellous-suspender-status-2026/) | 2026 | 2026-11-30 | low (vendor) |
| [18] | Session Buddy sessions disappearing after updates | [Tooltivity review](https://tooltivity.com/extensions/session-buddy) | 2026 | 2026-11-30 | low (search summary, not read in full) |
| [19] | Workona stores spaces and URLs on its servers | [browsers.to review](https://browsers.to/extensions/workona) | 2026 | 2026-11-30 | low (secondary) |
| [20] | Toby free tier capped at 60 tabs, paid from about $4.50/mo | [SupaSidebar comparison](https://supasidebar.com/blog/toby-vs-onetab-vs-supasidebar) | 2026 | 2026-11-30 | low (competitor) |
| [21] | Tabs as task stand-ins; trouble closing; 25% crashed from tabs | [CHI 2021, Chang et al.](https://dl.acm.org/doi/fullHtml/10.1145/3411764.3445585) | 2021-05 | 2026-11-30 | high |
| [22] | Skeema task-centric tab management | [CMU SCS news](https://www.cs.cmu.edu/news/2021/overcoming-tab-overload) | 2021-05 | 2026-11-30 | high |
| [23] | Tab Declutter desktop status | [Windows Report](https://windowsreport.com/soon-chrome-will-automatically-archive-and-delete-inactive-tabs/) | 2024 | 2026-11-30 | low |
| [24] | Gemini in Chrome across multiple tabs | [Google blog](https://blog.google/products/chrome/new-ai-features-for-chrome/) | 2025-2026 | 2026-11-30 | medium (not read in full) |
| [25] | No native close-duplicates command | [Sideboo guide](https://sideboo.dev/blog/close-duplicate-tabs-chrome) | 2026 | 2026-11-30 | low (vendor) |
| [26] | Tab Search shortcut and recently closed | [Supercharge Browser guide](https://www.superchargebrowser.com/library/chrome-tab-search-shortcut-guide/) | 2026 | 2026-11-30 | medium |

## Staleness map

Pricing and feature claims [13][14][19][20] age fastest (pack bar: 3 months); recheck before any launch copy. Native Chrome claims [1][2][3][5][6] should be rechecked against Chrome release notes each quarter. Sentiment claims [16][18] are past or near the 12 month bar and need a fresh review scrape.
