# Privacy Policy — Tabby

**Last updated:** December 2026

---

## Overview

Tabby is a Chrome extension that groups, hibernates, and restores your browser tabs. This policy describes how Tabby handles your data.

---

## Data collection

Tabby does not collect, transmit, or share any personal data. No information ever leaves your device.

---

## Your consent

The first time you open Tabby, it shows what it stores and asks for your permission. Nothing described below is stored until you allow it. If you say no, Tabby stores only that choice, and search, grouping and manual sleep keep working without auto-sleep or session saving. You can turn storage on or off at any time in Tabby's settings; turning it off deletes everything listed below straight away.

---

## Data stored locally

Tabby stores the following data exclusively in your browser's local storage (`chrome.storage.local`):

- **Tab snapshots**: URLs, titles, windows and tab groups (name and color) of your open tabs, saved as you browse so you can restore an earlier session. Tabby keeps the 20 most recent snapshots, the last one of each of your 5 most recent browser sessions and the last one of each of the past 7 days, and deletes the rest automatically.
- **Archive**: tabs you choose to archive from the clean-up list (address, title, the name and color of the group they were in, and when you archived them). Archived tabs are kept until you reopen or delete them; past 2,000 entries the oldest are removed. The archive can be searched, and cleared at any time from Tabby.
- **Last used time in snapshots**: snapshots also note when each tab was last used, so a tab reopened from a snapshot is not mistaken for one you just used.
- **Settings**: your hibernation threshold preference (default: 30 minutes), when a tab counts as unused for the clean-up (default: 7 days), how often the clean-up count shows on Tabby's icon (default: weekly), when you last looked at it, and whether auto-grouping by task is on (default: off).
- **Auto-grouping counts**: if you turn on auto-grouping by task, Tabby counts how many groups it created, how many you kept, renamed, recolored, pulled tabs out of or ungrouped, and what share of your tabs sit in groups. Only the numbers are kept, never which tabs, pages or sites they refer to. They are shown in Tabby's settings.
- **Onboarding status and consent choice**: whether you have completed the first-run screens, and whether you allowed storage. These are kept even if you say no, so Tabby does not ask again every time.

Tabby also keeps the time each tab was last accessed, used to decide which tabs are eligible for auto-hibernation, a list of the tab groups it created (group ID and domain name), so it never changes groups you made yourself, which sleeping tabs it put to sleep, so it can tell them apart from tabs Chrome put to sleep, a random ID for the current browser session, so it can tell your previous session from this one, and which snapshot you last restored, so it can warn you before opening the same tabs twice. This data is held in memory only (`chrome.storage.session`), is never written to disk, and is cleared every time you close the browser.

While auto-grouping by task is on, Tabby also notes, for each tab, which tab opened it and when, and which of its groups each tab belongs to. That is how it knows which tabs belong to the same task and which tabs you took out of a group, so it never puts them back. These records hold tab and group IDs and times only, no URLs or titles, and are held in memory the same way.

When Tabby reopens tabs from a snapshot, it remembers for each of them when you had last used it, until you open it again. To let you undo what it does, Tabby also keeps a list of its last 20 changes in this browser session (which tabs it grouped, put to sleep or reopened, by tab and group ID, plus the group names it gave). It is held in memory the same way and cleared when you close the browser.

This data never leaves your device and is deleted automatically when you uninstall the extension.

---

## Permissions

Tabby requests the following Chrome permissions:

| Permission | Why it's needed |
|---|---|
| `tabs` | To read, hibernate, and focus browser tabs |
| `tabGroups` | To create and manage tab groups by domain |
| `storage` | To save your tab snapshots and settings locally |
| `alarms` | To run the automatic hibernation check every 5 minutes |
| `favicon` | To show each tab's icon from Chrome's local favicon cache, so the popup never contacts the sites you have open |

No permission is used beyond its stated purpose.

---

## Third parties

Tabby does not integrate with any third-party services, analytics platforms, or advertising networks. No data is shared with anyone.

---

## Changes to this policy

If this policy changes, the updated version will be published here with a new date. Continued use of Tabby after any changes constitutes acceptance of the updated policy.

---

## Contact

For any questions about this policy, feel free to reach out at [email](mailto:stela.melobarbosa@gmail.com).
