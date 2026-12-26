# Tabbed – RAM Saver 0.2.2 local verification

This build addresses the [grouped sleep review](app-review-0.2.0.md). **Save edits first.** A sleeping page reloads when you select it. Tabbed cannot read drafts.

## Why some tabs stayed awake

The new [Sleep details](sleep-details.png) view identified background tabs where Chrome reported auto-discard disabled. In a disposable profile with this flag set, no timer started and the tabs stayed loaded through 140 simulated seconds. We cannot identify which component set the flag or recover the state of the earlier test pages.

**Allow once** applies only to the otherwise eligible background tabs shown for the active Tabbed group. It leaves Chrome’s flags unchanged. A real alarm put the one permitted disposable tab to sleep after 60.4 seconds. The active tab and the entire second group stayed awake. The grant cleared after use. The [Playwright tests](../e2e/extension.spec.ts) also cover revocation, navigation during authorization and leaving and immediately rejoining.

## Installed Chrome check

Chrome showed version 0.2.2 enabled with grouping by website and a one-minute grouped delay. All-sites sleep remained off. Two disposable Example Domain pages grouped automatically in a separate window. Sleep details showed auto-discard disabled for the background page. After allowing that page once, the dialog reported one running timer. With both example pages in the background, the first check after the minute showed one sleeping tab. The other page stayed awake with auto-discard disabled. No personal tabs received exceptions.

## Timing and cancellation

- With ordinary eligible pages, both matching tabs slept after 60.9 seconds. An unrelated page stayed awake. After one tab was reactivated and returned to the background, its timer restarted within 9 ms and the tab slept again after 62.6 seconds. These are elapsed times on one machine. Chrome can delay alarms.
- Renaming a group or closing the other member during the final tab lookup stopped the pending discard. The check also covers Chrome replacing a sleeping sibling’s ID before it closes.
- A pair split at second 1 and reunited at second 59. Both tabs stayed awake through second 118.999. The next check at second 120 put them to sleep.
- Disabling Auto-group after the first of three groups stopped the two pending requests. Manual grouping remained available. Chrome can finish a request it has already received.

## Package checks

The final `npm run check:all` passed formatting, lint, type checks, 74 unit tests and 31 Playwright tests. An earlier run exposed a race in the port test setup and a browser exit before the one-minute alarm. The port test now waits for timer initialization and passed three additional runs. The real alarm passed both in isolation and in the full suite.

The ZIP passed integrity and manifest checks. Two builds produced the same SHA-256 digest, `e772e5ea9011cb07c7b3e050896208e80bf5113fb1fabb50b52130086553b2d7`. The only permissions remain `storage`, `tabs`, `tabGroups` and `alarms`. No content scripts or host permissions were added.

The runtime dependency audit reported zero known vulnerabilities. The development dependency audit still flagged 16 packages, 13 high and three moderate. This was a local build. No store release was published.
