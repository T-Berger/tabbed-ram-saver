# Tabbed – RAM Saver 0.1.1 popup review

The updated toolbar popup measures 380 × 508 pixels in the sample below. These captures use synthetic pages with Auto-sleep enabled for illustration. Both automatic actions start off on a fresh install.

| Light                                                                               | Dark                                                   |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------ |
| ![Light popup with a lavender settings panel and five tabs asleep](0.1.1/popup.png) | ![Dark popup showing the same actions](0.1.1/dark.png) |

## What changed

- **Icon consistency.** The previous sky competed with the product name. Blue and teal outline icons felt disconnected from the owl. The moon, clock, stacked tabs and shield now use the owl’s violet outline, lavender feathers and gold highlights. The illustration has its own area on the right.
- **Action clarity.** The manual button now reads **Group by site** or **Group by URL**. Changing the mode explains that it affects both manual and automatic grouping. A separate status message leaves the save-edits warning in place when sleeping tabs is possible.
- **Protection and consent.** Enabling Auto-sleep requires confirmation. The warning states the delay, scope and risk to unsaved work. The shortcut opens Keep awake without turning on the timer. Existing saved preferences persist.
- **Keyboard access.** Keep awake focuses the website field. Enter adds a valid site. Escape and Back return focus to the opener. The field previews the saved host, rejects malformed input and preserves explicit ports, including HTTP on port 443.

| Auto-sleep confirmation                                            | Keep awake                                           |
| ------------------------------------------------------------------ | ---------------------------------------------------- |
| ![Warning, cancellation and protection options](0.1.1/confirm.png) | ![Protected sites and host preview](0.1.1/sites.png) |

## Verification

The full project check passed with 44 unit tests and 13 Playwright cases in disposable Chromium profiles. The suite checks the real toolbar dimensions, both themes, keyboard focus, a protected editor, HTTP port 443 and changing settings after the first discard in a ten-tab run. The latter uses a controlled pause in the test worker. An ongoing Chrome request can still finish.

The ZIP passed integrity and manifest checks. Permissions remain limited to tabs, tabGroups, storage and alarms. The dependency audit reported zero known runtime findings and 16 affected development packages, including 13 high and three moderate. Those development findings still need follow-up before distribution.

The SHA-256 digest of the local 0.1.1 ZIP is `7225dd55af08574bbeef3f3ab56b9b2cb958a1e7425c02f8cfbbb384dad82328`.

## Remaining risks

Explicit sleep can still discard unsaved drafts. Save edits and exempt sites before using it. Other extensions and Chrome can unload tabs independently. This review covers the local build. A real overnight run, minimum-version Chrome 140, participant testing and a store-signed build remain unverified. The [0.1.0 report](release-review-0.1.0.md) describes the earlier build.
