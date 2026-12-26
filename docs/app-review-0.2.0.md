# Tabbed – RAM Saver 0.2.0 app review

**Hold the release.** Automatic grouping works and the grouped timer can put the right tabs to sleep. Two timing problems can unload a page after its group changes, and disabling grouping can leave more groups being created. Any discard can lose a draft. Protect editing sites with **Keep awake** before testing.

## Installed Chrome check

**Grouped sleep was enabled, but the live test did not put either test page to sleep.** Reopening the popup confirmed Auto-group by website, a one-minute grouped delay and all-sites Auto-sleep off. In a separate window Tabbed grouped two example pages automatically. Both were in the background when I checked at 61 and 138 seconds. The window showed zero tabs asleep and a disabled manual Sleep button. The latter means no tab passed the popup's [eligibility check](../src/policy.ts#L38) at those checks, even before applying the grouped timer.

The popup gives no reason for a skipped tab. The browser's internal diagnostics page was disabled. The evidence does not establish which check failed or whether another extension affected it. Keep the existing protections. Show the failed checks in the popup without collecting URLs or page contents, then repeat with two simple pages and confirm a protected tab stays awake.

## Fix before merge

### 1. A group can change while a sleep request is being prepared

In a two-tab group, I renamed the group during the worker’s final tab lookup. One member still went to sleep. Closing the other tab at that same point also put the remaining single tab to sleep. Both actions happened before the worker called Chrome to discard the tab.

[The sleep loop](../src/sleep.ts#L89) checks members and group details, awaits preferences and tab state, then compares just the current tab's group ID for group changes. The ID survives both scenarios. Mark pending checks stale as soon as the worker receives a relevant group or member event. Immediately before discard, skip the request if that group has changed. Test both cases with a controlled pause and assert that neither target sleeps.

### 2. Leaving and rejoining a group can reuse an old timer

In a two-tab group, one tab left at second 1 and returned at second 59. Both slept at second 60. The pair had been back together for only one second.

[Idle tracking](../src/sleep.ts#L35) compares group IDs between checks. [The worker](../src/entrypoints/background.ts#L87) misses intermediate membership changes. Reset the departing tab's timer on membership changes and clear the remaining timers when the group stops qualifying. Test that restoring the pair starts a fresh minute.

### 3. Turning off Auto-group can still let new groups form

With three pairs, I paused after Chrome created the first group, switched off Auto-group and verified that the switch had been saved. The worker then made two more grouping requests. No tab went to sleep in this test.

[The worker](../src/entrypoints/background.ts#L45) checks for changes between windows. [The grouping loop](../src/groups.ts#L130) continues through all batches in a window. Have automatic grouping check a cancellation signal before each call to group tabs. Preserve the manual command and any groups already created.

## Suggestions

- **Explain why no tab qualifies.** [The popup](../src/App.tsx#L94) shows all discarded tabs in the window. Its manual Sleep button counts all eligible tabs, including ungrouped ones. Display a separate count of tabs with a running grouped timer and the reason when that count is zero. Explain that groups from an earlier browser or extension session are excluded.
- **Start the timer when a reopened tab goes into the background.** In an isolated browser, two matching pages slept after 60.4 seconds. I reopened one and immediately switched away. It took 60.1 seconds to start timing and 119.8 seconds total to sleep again. [The worker](../src/entrypoints/background.ts#L66) skips already grouped pages on load and lacks an activation listener. Observe the previously active tab as it goes into the background and keep the alarm as a fallback.
- **Surface automatic grouping failures.** I simulated a failed session metadata write after Chrome grouped two pages. The group stayed visible, no timer started and the popup still showed the ordinary success message. [Both automatic paths](../src/entrypoints/background.ts#L48) ignore the partial failure count. Show the count and explain that those groups will stay awake. [Manual grouping](../src/App.tsx#L146) already reports the problem.

## Verification

- All 60 unit tests and 21 existing Playwright tests passed against the working project. The review used the built extension in fresh Chromium profiles with synthetic pages. The extra concurrency cases used controlled pauses, clock changes or a simulated storage error. The 60.4-second and 119.8-second measurements used real alarms and elapsed time. The unrelated page stayed awake.
- The 0.2.0 ZIP passed an integrity check. Its manifest requests `tabs`, `tabGroups`, `alarms` and `storage`, with no host permissions or content scripts. The review made no changes to extension code or permissions.
