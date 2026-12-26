# Tabbed – RAM Saver privacy policy

This policy covers Tabbed – RAM Saver, including version 0.2.9.

## What Tabbed uses

Tabbed works locally in Chrome. It reads open tab addresses, page titles, tab and window identifiers, group details, activity times and browser status such as whether a page is playing audio or is already asleep. It uses this information to group matching pages, decide which tabs can sleep, show sleeping tabs and let you wake them. It skips private tabs. It does not inspect the contents of pages, messages or forms. Save your work before sleeping a tab because the page reloads when you return.

## What stays on your device

Chrome’s local extension storage holds your timer and grouping preferences and the websites you add to Keep awake. Session storage holds temporary identifiers, tab group labels and colors, timers, warnings and one-time sleep permissions. A one-time permission uses a random value and a hash of tab details, including the address. Titles and search terms used in the sleeping list are not saved by Tabbed.

When you choose Repeat sleep, Tabbed also saves a local recovery record so it can recognize matching groups after a restart. This includes numeric tab, window and group identifiers, approved positions, timer information, a random value and salted fingerprints calculated from group details and page addresses. Tabbed does not save raw page addresses in this record. The record is used only for recovering your sleep choices.

Choose **Sleep details → Review open groups across windows → Stop repeat sleep** to clear repeat approvals. Turning off grouped sleep clears them too. Remove sites from **Keep awake** to delete those preferences. Removing the extension clears its local storage. Chrome separately manages your tabs, browsing history, session restoration and any browser syncing you enable.

## Sharing and contact

Tabbed does not transmit this data to the developer or third parties. It has no analytics, advertising, tracking or developer servers. No user data is sold or used for advertising. Chrome may contact the original website when it reloads a page. Tabbed’s use of data follows the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/limited-use), including its Limited Use requirements.

For questions, use the [project issue tracker](https://github.com/T-Berger/tabbed-ram-saver/issues). Issues are public. Please leave out private page addresses, screenshots of personal tabs and other sensitive information.
