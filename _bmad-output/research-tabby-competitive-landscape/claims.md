---
type: competitive
topic: Tabby vs native Chrome and tab-manager extensions
decision: Which direction and 3-5 features make Tabby worth installing
preset: standard
validation: normal
created: 2026-11-30T20:33
---

- (decision) Headless run, intent=run, type=competitive (market and user-voice angles folded in). Subagents=none: run inline, sequential.
- (decision) Topology breadth-first over: native Chrome overlap, named competitors, platform constraints (MV3, CWS policy, on-device AI), user pain.
- (assumption) No active_initiative set; treated as loose pre-commitment work under _bmad-output/.
- (assumption) Code-derived claims about Tabby are cited by file:line as product context, not as research evidence (firewall).
- (assumption) Source digests were not split into digests/ files; the inline run kept sources directly in the report appendix.
- (assumption) Privacy stance (no data leaves device) treated as a hard constraint.
- (source) Batch 1 native Chrome: blog.google Jan 2024 and Sep 2024, support.google.com/chrome/answer/2391819, developer.chrome.com tabs/storage/prompt-api, thetabextension.com memory saver + saved groups, superchargebrowser.com memory saver review.
- (source) Batch 2 competitors: tabox.co/compare, tabwrangler.com, partizion.io OneTab loss, Session Buddy roundups, Workona reviews, Toby pricing roundups, Great Suspender coverage (9to5google, superchargebrowser).
- (source) Batch 3 platform/policy: developer.chrome.com CWS policy 2026 blog, user-data FAQ; chromium-extensions saved groups threads; CMU CHI 2021 tab study.
- (claim) Chrome Tab Organizer (M121) suggests and creates groups; needs sign-in + Experimental AI; titles/URLs go to Google at launch status=verified ref=[2]
- (claim) Chrome saves and syncs tab groups across devices; ungroup deletes group on all devices status=verified ref=[3]
- (claim) Memory Saver has no user-settable timer; modes Moderate/Balanced/Maximum status=verified ref=[5]
- (claim) Memory Saver background floors 6h/4h/2h per Chromium source status=unverified ref=[6]
- (claim) Prompt API for extensions shipped Chrome 138; needs 22GB free, >4GB VRAM or 16GB RAM status=verified ref=[8]
- (claim) Extensions cannot read closed saved tab groups status=verified ref=[10]
- (claim) Local-only handling still needs privacy policy and in-product disclosure status=verified ref=[12]
- (claim) OneTab and Session Buddy have recurring data-loss complaints status=unverified ref=[16]
