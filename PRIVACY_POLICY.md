# Privacy Policy — Tabby

**Last updated:** May 2026

---

## Overview

Tabby is a Chrome extension that groups, hibernates, and restores your browser tabs. This policy describes how Tabby handles your data.

---

## Data collection

Tabby does not collect, transmit, or share any personal data. No information ever leaves your device.

---

## Data stored locally

Tabby stores the following data exclusively in your browser's local storage (`chrome.storage.local`):

- **Tab session** — URLs, titles, and group names of your open tabs, used to restore your session after a browser restart.
- **Tab access times** — timestamps of when each tab was last accessed, used to determine which tabs are eligible for auto-hibernation.
- **Settings** — your hibernation threshold preference (default: 30 minutes).
- **Onboarding status** — a flag indicating whether you have completed the first-run onboarding screen.

This data never leaves your device and is deleted automatically when you uninstall the extension.

---

## Permissions

Tabby requests the following Chrome permissions:

| Permission | Why it's needed |
|---|---|
| `tabs` | To read, hibernate, and focus browser tabs |
| `tabGroups` | To create and manage tab groups by domain |
| `storage` | To save your session and settings locally |
| `alarms` | To run the automatic hibernation check every 5 minutes |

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
