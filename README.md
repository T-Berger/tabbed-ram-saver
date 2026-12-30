# Tabbed – RAM Saver

Free up memory by putting background tabs to sleep. Gather matching tabs in native Chrome groups, without closing any of them.

![Tabbed – RAM Saver showing five sleeping tabs in a window of ten tabs](docs/popup.png)

See the [dark theme](docs/dark.png), [fresh install](docs/empty.png) and [protected sites editor](docs/sites.png).

## Install in Chrome 140 or newer

1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select the **dist** directory in this project. If someone gave you the ZIP instead, extract it and select the folder containing `manifest.json`.
3. Pin **Tabbed – RAM Saver** from the Extensions menu. After rebuilding, use **Reload** on the extensions page.

## Group then sleep

1. Choose **By website** or **By exact URL** under **Auto-group**.
2. Open **Then sleep grouped tabs** and choose a delay from **After 1 minute** to **After 4 hours**. Confirm **Group then sleep**. This turns on Auto-group, groups existing matches in each normal window and follows new matches.
3. Keep working in the active tab. The timer starts when Tabbed sees an eligible background tab in a matching group. Returning to the tab or leaving and rejoining the group resets its timer. If a pair breaks up or stops matching, both tabs need a fresh delay when they match again. In website mode, navigating within the same host resets only the page that changed. Chrome can run alarm checks late.

| Light                                                    | Dark                                                     |
| -------------------------------------------------------- | -------------------------------------------------------- |
| ![Grouped sleep set to one minute](docs/group-sleep.png) | ![Grouped sleep in dark mode](docs/group-sleep-dark.png) |

The setting starts off. Only matching groups that Tabbed manages in this session qualify. At least two matching tabs must remain together. Ungrouped tabs, your own groups and renamed, recolored or shared groups are excluded. **Keep awake** still applies. Save drafts before enabling either timer.

**Then sleep grouped tabs** and **Auto-sleep all sites** replace each other. Setting the grouped delay to **Off** keeps grouping on. Turning off Auto-group cancels pending automatic groups and stops grouped sleep. Chrome can still finish a request it has already received. The manual **Sleep** button still applies to all eligible background tabs in the current window.

## Save memory

**Auto-sleep** starts off on fresh installs. Turn it on and confirm the warning to use the 30-minute timer. Updating from 0.1.0 or 0.1.1 turns Auto-sleep off once because those versions did not record explicit consent separately. The update keeps the delay, grouping settings and protected sites. Choose a delay from 5 minutes to 4 hours in the popup. About once a minute, the worker checks eligible background tabs in all normal windows. Timing starts at the first check that finds a tab eligible and restarts on activation, navigation or reload. Each new page gets the full delay. Other tabs keep their own timers. Checks can run late, especially when the computer sleeps. Turning auto-sleep off clears the timers.

**Sleep** shows the number of eligible tabs in this window. It skips the delay. Chrome unloads the pages and leaves their tabs in place. Select a tab to reload it. Actual memory savings depend on the pages.

### See which tabs are asleep

Pin Tabbed to see the number of sleeping tabs on its toolbar icon. The badge counts pages Chrome has unloaded in this window, including those Chrome put to sleep on its own. It clears when all tabs are awake. A running timer does not count as sleep.

Open Tabbed and choose **View list** under the count. Search by page title or website. The tab number shows its position in the window so you can tell similar pages apart. Select **Wake** to switch to that tab and reload it. The list updates as tabs move, wake or close. Tabbed keeps the titles and search text in the popup only.

| Light                                                                  | Dark                                                       |
| ---------------------------------------------------------------------- | ---------------------------------------------------------- |
| ![Sleeping tabs with search and Wake controls](docs/sleeping-tabs.png) | ![Sleeping tabs in dark mode](docs/sleeping-tabs-dark.png) |

**Save edits before sleeping tabs.** Reloading can lose unsaved work. Tabbed cannot inspect forms, calls or pending uploads. Use **Keep awake** for sites with drafts, meetings or other ongoing work. It suggests the current host and also accepts a web address. Check the preview before adding the site. Only the host and non-default port are saved from a URL. An explicit port on a bare hostname is kept. If an earlier version dropped a nonstandard port, add the full web address again and check the preview. Add subdomains separately. Changes to this list apply to upcoming sleep requests. A request Chrome has already started can still finish. These exceptions apply to Tabbed. Chrome and other extensions can still manage those tabs.

Tabbed skips active, selected, pinned, audible, split-view, private, loading, already discarded and non-web tabs when sleeping. It respects Chrome's per-tab auto-discard setting by default.

### Why is a tab still awake?

Open [**Sleep details**](docs/sleep-details.png) for counts of running timers and reasons tabs were skipped. **Auto-discard disabled** means Chrome has marked a tab to stay loaded. Waiting longer won’t start its timer.

If you want to test on disposable pages, open a tab in a matching group created by Tabbed this session. With grouped sleep enabled, **Sleep details → Allow once** starts a timer for just the otherwise eligible background tabs shown for that group. **Revoke exception** cancels it. The exception starts off, never changes Chrome’s settings and does not apply to manual sleep, all-sites sleep, new tabs or other groups. It expires on sleep, activation, navigation, reload, leaving the group, changing the timer or ending the session. All other protections still apply. Reloading a sleeping tab can erase unsaved edits.

### Sleep tabs in existing groups once

With grouped sleep enabled, choose **Sleep details → Review open groups across windows**. This opens a separate window so your current pages stay active. It counts eligible background tabs in normal windows. The initial selection covers groups named for a website with at least two matching pages, including older groups with full hostnames. Tabs with a running timer are counted separately and may sleep sooner. **Include custom groups** also covers groups you created or edited, mixed websites and groups containing one tab. Shared groups stay excluded.

Save any drafts before choosing **Start timer**. The one-time timer uses the grouped delay and can unload pages where Chrome has auto-discard turned off. It leaves Chrome’s flags, group ownership and regular timers unchanged. Keep the review window open. Cancel with **Cancel timer** or close it. Changes to Tabbed settings stop further requests. Tabs you visit, move out of a group or navigate away from are skipped. The review holds the current tab details in memory and expires when you close the window. No tabs are reopened or moved. A sleeping page reloads when you return to it.

### Repeat sleep after waking an older tab

If Chrome still has auto-discard disabled for sleeping tabs, open **Sleep details → Review open groups across windows**. In website mode, **Review sleeping tabs** shows the affected tabs in matching website groups. Save edits before switching away. Choose **Enable repeat sleep** to start a fresh grouped delay every time one of those tabs wakes and becomes eligible in the background. You can close the review window. Choose **Stop repeat sleep** there to cancel this exception.

The exception covers only the sleeping tabs you reviewed. It leaves Chrome’s auto-discard flags and group ownership unchanged. New tabs, custom groups, manual sleep and all-sites sleep do not inherit it. Active, selected, audible and protected tabs stay awake. A tab loses approval if it changes website or leaves the group. Editing the group or changing the grouped timer also ends approval. Tabbed remembers approved tab, group and window IDs, the site and group color in session storage. When Chrome gives a tab a new ID during Tabbed’s own discard, approval follows that specific replacement.

**If only one tab remains**, repeat sleep pauses. Add another page from the same website to that group before restarting Chrome or reloading Tabbed to resume the original approval. The new tab gets no repeat approval. You can still choose **Stop repeat sleep** while paused.

**After a restart** Tabbed restores repeat sleep for approved tabs in matching groups that Chrome reopens. It starts a fresh delay and skips groups it cannot reliably match. If only some approvals can be restored, the group review shows how many are saved for restart. A restart can change tab IDs. Tabbed checks the group label, color and ordered pages using a salted fingerprint. Reloading or re-enabling Tabbed requires the original tab, window and group IDs. The local recovery record contains the fingerprint, a random salt, the delay, numeric IDs and approved positions. It contains no raw page URLs. Selecting **Stop repeat sleep** removes the record. See the [privacy policy](PRIVACY.md).

## Group tabs

Choose **By website** or **By exact URL** below **Auto-group**. The manual button changes to **Group by site** or **Group by URL**. It groups existing matches in the current window even with Auto-group off.

Tabbed automatically gives new groups short, plain text names. For example, `www.youtube.com` becomes **YouTube**, `mail.google.com` becomes **Gmail** and `www.example.de` becomes **Example**. If the short name is taken in that window, Tabbed uses the next free number, such as **Example 2**. Local addresses and IP addresses stay visible in full. The full host and port still determine which pages belong together.

**Clean up older groups** under **Sleep details → Review open groups across windows → Review group cleanup**. The preview lists groups named for their websites, including older numbered labels. Check the window, tab position and names before choosing **Merge** or **Ungroup**. Merging keeps the first group and removes grouped sleep timers from tabs moved into it. Ungrouping a lone tab leaves the page open. Groups with repeat approvals or active one-time exceptions stay separate.

For existing groups, open **Sleep details → Review open groups across windows → Preview names**. Choose **Shorten group names** to remove full website endings or icons from older Tabbed labels. Each title must match the full hostname or the exact old label for every member’s website. This works even with sleep disabled. It skips mixed sites, shared groups and other custom names, preserves colors and tabs, and keeps any repeat approvals already in place. Manually renaming a group still cancels its approval.

- **By website** matches the host and non-default port, so two pages on `docs.example.com` match each other. Subdomains stay separate.
- **By exact URL** compares the complete browser URL, including its query and fragment. The short label never includes the path or query.
- **Auto-group** starts off. Enable it to group matches as pages load. Selecting a grouped sleep delay also enables it. Each window is handled separately.
- New groups need at least two matching tabs. The extension skips pinned, private, split-view and non-web tabs. When one page remains in a group Tabbed manages, it removes the group and keeps the page open. With Auto-group on, pages that navigate away leave their group. Groups you created, renamed, recolored or shared stay untouched by automatic cleanup. After a browser or extension restart, Tabbed treats existing groups as yours.
- If Chrome creates a group but Tabbed cannot save its details, the group stays in Chrome. The grouped sleep timer skips it. Manual sleep and all-sites sleep still follow their usual rules.
- For automatic grouping, [**Group details not saved**](docs/group-warning.png) appears in the affected window. Open **Sleep details** for the current number of affected tabs. To retry, ungroup them in Chrome and use **Group by site** or **Group by URL**. **Dismiss warning** hides the message without changing the group. If Tabbed cannot read the warnings, it retries once. Open **Sleep details** and choose **Retry** if the error persists. Manual grouping reports partial success directly in the popup.
- Auto-group and the manual grouping button combine matching groups Tabbed manages in the same window. For example, switching from exact URLs to websites can combine two groups for the same host. Switching to exact URLs leaves existing website groups intact.

## Local data and permissions

The extension uses no content scripts, host permissions, analytics or remote services. Chrome handles page reloads and any browser syncing of your native tab groups.

For **Allow once**, Tabbed keeps a random value and a hash of that value, the tab and group IDs, last activation time and URL in Chrome’s session storage. This lets a restarted worker reject stale exceptions without saving full URLs. If Chrome cannot save a revocation or timer reset, Tabbed sets a local recovery flag. It clears uncertain timers and exceptions before resuming automatic sleep. The flag contains no page or tab information.

| Permission  | Purpose                                                                                                                                                                    |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tabs`      | Read tab titles, URLs and states, match pages, discard eligible tabs, count sleeping tabs and activate a tab you choose.                                                   |
| `tabGroups` | Inspect group membership and labels, then name and color new groups.                                                                                                       |
| `alarms`    | Schedule inactivity checks for the selected sleep mode.                                                                                                                    |
| `storage`   | Keep settings and protected hosts on this device. Session storage holds tab and group IDs, idle times, group labels and colors, one-time exceptions and group warning IDs. |

## Development

Generated from the local extension factory with the popup, background and storage modules. The source uses WXT, React and TypeScript. Use Node.js 22.13 or newer.

```sh
npm ci
npm audit
npx playwright install chromium --no-shell
npm run check:all
```

The full check verifies formatting, lints, runs the unit tests, type-checks, builds the ZIP, checks permissions and tests the extracted archive in a clean Chromium profile. The tests use intercepted web pages. A real-time Playwright test waits for Chrome’s one-minute alarm to sleep a newly grouped pair. The other timing tests advance the disposable worker's clock to exercise exact boundaries.

- `npm run dev` launches a disposable Chromium profile through Playwright. WXT can close and reopen it.
- `npm run watch` rebuilds the extension without opening a browser.
- `node scripts/screenshots.mjs` captures both themes and the site editor from the built extension in a disposable profile.
- `node scripts/icons.mjs` renders the [tab and moon mark](src/assets/mark.svg) at 16, 32, 48 and 128 pixels.
- `npm run build` writes the Chrome ZIP to `.output/` and extracts the verified package into `dist/`.

The WXT development runner uses the same Chromium dependency as the tests. This project does not need the optional `web-ext` launcher. The npm override for `linkedom@0.18.15` selects `htmlparser2@11.0.0` so WXT’s HTML parser uses the patched `domutils` version in the lockfile. Recheck this override when updating WXT or linkedom. Run `npm audit` after a clean install to check development dependencies too.

See [third-party notices](public/THIRD_PARTY_NOTICES.txt) for attribution.

## Licence

[MIT](LICENSE)
