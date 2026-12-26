# Tabbed – RAM Saver 0.2.3 pre-merge review

**No outstanding code blocker found in the tested build.** This review covers the Tabbed project. The parent starter ignores `projects/`, so merging a starter branch alone will omit these changes. The standalone source includes the lockfile, extension code, tests and build configuration.

## Dependency audit

The original development audit flagged 16 packages, 13 high and three moderate. A clean install now reports zero known vulnerabilities in the full dependency tree, the lockfile and the production subset. No findings were suppressed. npm verified registry signatures for all 303 packages checked and provenance attestations for 141.

- Removed the optional `web-ext` launcher from Tabbed. Its linter and matching libraries introduced affected versions of [css-what](https://github.com/advisories/GHSA-4x64-245j-54h4), [parse5](https://github.com/advisories/GHSA-wp8c-jm64-5g84), [minimatch](https://github.com/advisories/GHSA-c859-jr93-m5j4) and domutils. The [development runner](../wxt.config.ts) now uses the existing Playwright Chromium installation.
- WXT also reached an affected domutils through linkedom. The [npm override](../package.json) applies only to linkedom 0.18.15. It selects htmlparser2 11.0.0, which uses [patched domutils](https://github.com/advisories/GHSA-42h4-gpjh-8xhf) 4.1.2 in the lockfile. Recheck the override when upgrading linkedom.
- A separate clean project outside the starter built without the optional launcher. Watch mode opened no browser. Development mode launched, reopened and closed disposable profiles with a working popup.

## Fix before merge

The following three failures were reproduced against 0.2.2, fixed in 0.2.3 and covered by [Playwright regressions](../e2e/extension.spec.ts#L1188).

| Reproduction                                                          | Verified behavior                                                                                                                                                                           |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Move a tab into a personal group while Tabbed checks its destination. | [The grouping operation](../src/groups.ts#L131) drops the stale request. The tab stays in the personal group and stays awake.                                                               |
| Rename a new group while Chrome is returning its ID.                  | [The ownership check](../src/groups.ts#L176) preserves the new title. Tabbed leaves the group unmanaged and starts no timers.                                                               |
| Change a fragment and restore it during a scan in exact-URL mode.     | [Navigation tracking](../src/entrypoints/background.ts#L149) and [timer resets](../src/sleep.ts#L42) give the pair a fresh delay. In website mode, the untouched sibling retains its timer. |

Collapsing a group while a new member is being checked still lets Tabbed add the matching member. Chrome can finish a native request already submitted. Save drafts before sleeping tabs.

## Suggestion

**Explain automatic grouping failures.** When a simulated session write failed after Chrome created a group, Tabbed left the tabs awake. The popup reported zero timers but gave no reason for the failed save. The [automatic paths](../src/entrypoints/background.ts#L93) could surface the count of groups left unmanaged in Sleep details. Manual grouping already reports partial success.

## Package and upgrade checks

The full `npm run check:all` passed formatting, lint, type checks, 74 unit tests and 36 Playwright tests. The one-minute test used a real Chrome alarm. The race tests used controlled delays and disposable pages.

- The manifest keeps only `storage`, `tabs`, `tabGroups` and `alarms`. No content scripts or host permissions were added. Compared with 0.2.2, only the worker and manifest changed in the unpacked build.
- A disposable 0.2.2 profile upgraded to 0.2.3 with the same extension ID. The one-minute grouped timer, website mode, all-sites sleep off, alarm and protected HTTP host on port 443 survived. An old one-time exception did not persist.
- The build uses the same light and dark popup assets. Tests cover contrast, keyboard focus, activation, timer cancellation, protected sites and one-time sleep exceptions.
- The Chrome ZIP has SHA-256 digest `e170543e3725f0023310ae3a9803a7ede07a9c790cb75680374d61906f5d87a4`. No merge, store release or change to a personal Chrome profile was performed during this review.
