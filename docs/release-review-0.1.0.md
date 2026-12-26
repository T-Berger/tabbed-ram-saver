# Tabbed – RAM Saver 0.1.0 · Release review

26 December 2026 · Local Chrome MV3 build · Node 22.23.2 · npm 10.9.8 · Playwright 1.66.1 · Chromium 161.0.8219.4

**Recommendation — hold publication.** The ZIP matched a clean build. Extra browser checks reproduced data loss in a rich-text editor and two gaps in sleep protection. For local testing, turn off Auto-sleep before starting work, save edits before manual sleep, and use disposable pages. Another installed tab manager can still discard tabs independently.

The review covered [the local ZIP](../.output/tabbed-ram-saver-0.1.0-chrome.zip), [the unpacked files](../dist) and the project source. No separate published Tabbed release was identified in the connected GitHub account. No store-signed artifact was supplied. Tests used temporary browser profiles with synthetic pages. The installed extension, its configuration and other extensions were left unchanged.

## Fix before merge

### 1. Automatic sleep can erase unsaved editing work

**Evidence.** A synthetic rich-text editor using `contenteditable` contained a verified draft and registered a `beforeunload` warning. After advancing the disposable worker clock and firing the scheduled alarm, Chrome unloaded the tab. When reactivated, the editor was empty. A plain textarea retained its value in a control run. A page's ability to recover edits varies.

**Change.** [The default settings](../src/platform/storage.ts#L14) enable automatic sleep after 30 minutes. [The eligibility check](../src/policy.ts#L24) has no reliable indicator for unsaved page state. Make automatic sleep opt-in with a visible first-use warning and a shortcut to protect editing sites. Keep the warning for manual sleep. Test both editor types and verify that a fresh install never starts automatic discards before opt-in. Avoid requesting broad page access just to inspect forms.

### 2. A running sleep operation ignores changed protections

**Evidence.** In two separate ten-tab Playwright runs, the test saved updated preferences in response to Chrome's first discard events. Two tabs were already unloaded when the write finished. All ten ended up unloaded, both when disabling Auto-sleep alone and when adding the common host to Keep awake alone. These runs used the real discard API and changed preferences through extension storage. The clock was advanced in the disposable worker to avoid the 30-minute wait.

**Change.** [The worker](../src/entrypoints/background.ts#L25) queues alarm changes behind the active operation. [The loop](../src/sleep.ts#L33) refreshes tab state but keeps the initial settings. Invalidate the current automatic run immediately on relevant setting changes. Check for cancellation after the last asynchronous read and before each discard. Apply new host exceptions to manual operations as well. Test that subsequent requests stop, allowing for one already in progress.

### 3. Keep awake can save the wrong host on HTTP port 443

**Evidence.** For `http://nonstandard.test:443/work`, the toolbar suggested `nonstandard.test:443`. Accepting it saved `nonstandard.test`. The original page remained eligible for sleep. This is an uncommon configuration, but users see an exception that does not work.

**Change.** [The popup](../src/App.tsx#L183) extracts the host and [the form](../src/App.tsx#L75) reparses it as HTTPS. This drops the port because 443 is the HTTPS default. Preserve the suggested host unchanged or parse the original URL once. Test the round trip, including non-default ports and subdomains.

## Release security

- **Integrity.** All 10 ZIP entries passed the archive check and matched the unpacked files. A separate clean install from the lockfile with install scripts disabled followed by `npm run check:all` reproduced the identical ZIP. SHA-256 was `101a1b761c951cffdb289c1d7c3a1238388d9ec7c501504fe0f5751ce128da5b`. This verifies reproducibility. Publisher identity was outside the check.
- **Access.** [The manifest](../dist/manifest.json) requests only `tabs`, `tabGroups`, `alarms` and `storage`. No content scripts, host permissions, optional permissions, web-accessible resources or external message handlers were found. The [Chrome tabs permission](https://developer.chrome.com/docs/extensions/reference/api/tabs#permissions) still exposes sensitive metadata such as URLs and titles. [The worker](../src/entrypoints/background.ts#L63) checks the sender ID, action and target window ID.
- **Privacy.** The test used URLs with distinctive path, query and fragment markers. None appeared in the inspected local, session or sync storage or group titles. Local storage held settings and the saved host. Session storage held idle times keyed by tab ID and group labels and colors keyed by group ID. Groups display the host, so avoid treating group names as private. No unexpected HTTP or HTTPS requests were observed in the exercised flows.
- **Packaged code.** Scripts and styles were bundled locally. No suspected embedded credentials, source maps, private configuration, dynamic code evaluation or remote script loading were found in the inspection. The popup's generated fetch call is a module-preload fallback. No remote preload links were configured. Chrome applies its [default extension content security policy](https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy#default-policy). The review covers the inspected code and exercised flows.

### Dependency checks

| Check                      | Result                                                               |
| -------------------------- | -------------------------------------------------------------------- |
| `npm audit --omit=dev`     | 0 known findings                                                     |
| `npm audit`                | 16 affected development packages, 13 high and 3 moderate, 0 critical |
| `npm audit signatures`     | 564 verified registry signatures, 180 verified attestations          |
| Production signature check | 13 verified registry signatures, 7 verified attestations             |

The development results include dependent packages counted by [npm's audit methodology](https://docs.npmjs.com/cli/v10/commands/npm-audit/#calculating-meta-vulnerabilities-and-remediations). Twelve underlying advisories concerned four packages. A second build recorded the modules included in the JavaScript bundles and produced the same ZIP hash. None of the four affected packages was included. The two WXT modules present were the browser and background definition helpers.

| Affected version | Development dependency path                                          | Example advisory                                                              |
| ---------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| domutils 3.2.2   | WXT → linkedom → htmlparser2, also web-ext → addons-linter → cheerio | [Excessive CPU use](https://github.com/advisories/GHSA-42h4-gpjh-8xhf)        |
| css-what 6.2.2   | web-ext → addons-linter → cheerio → cheerio-select                   | [Selector handling](https://github.com/advisories/GHSA-4x64-245j-54h4)        |
| minimatch 10.2.6 | web-ext → multimatch                                                 | [Pattern processing](https://github.com/advisories/GHSA-g3hv-75wg-m249)       |
| parse5 7.3.0     | web-ext → addons-linter → cheerio                                    | [Parser denial of service](https://github.com/advisories/GHSA-wp8c-jm64-5g84) |

A non-forced `npm audit fix --package-lock-only --ignore-scripts` in a disposable copy left all 16 findings. Track compatible upgrades to WXT and web-ext, review the lockfile changes and repeat the clean build and audit. Avoid running these tooling paths on untrusted project inputs. No forced downgrade was applied.

## Suggestions

- [Grouping feedback](../src/groups.ts#L102) counts success only after naming a group and writing its ownership metadata. A simulated session-storage write failure left two tabs grouped but told the user both were skipped. Count the Chrome operation immediately and report naming or persistence failures separately.
- [Package verification](../scripts/verify-package.mjs#L29) checks the permissions and major entrypoints. Tighten it to reject unexpected files, validate every icon and require all linked scripts and styles to be local package entries. Consider an explicit `connect-src 'none'` policy while the extension needs no network access.
- Add the three protection scenarios above to [the browser suite](../e2e/extension.spec.ts). A green run of the existing tests did not catch them.

## Test evidence

The seven existing Playwright cases passed in three consecutive runs against the original unpacked files (21/21). All seven also passed on the clean rebuild. Formatting, linting, TypeScript and all 31 Vitest cases passed. The suite covered toolbar sizing, sleep and reload, tab protections, exact URL and host matching, preserving user groups, window isolation, alarm settings, simultaneous page loads and grouping tabs without waking them.

The additional cases above ran separately. HTTPS and HTTP test pages were intercepted in disposable profiles. Actual overnight timing, minimum-version Chrome 140, interactions with other installed extensions and a published store package were outside this test.
