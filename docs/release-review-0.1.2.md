# Tabbed – RAM Saver 0.1.2 local verification

This build addresses the [0.1.0 review](release-review-0.1.0.md) and extends the [0.1.1 popup protections](popup-review-0.1.1.md).

## Fix before merge

1. **Require explicit consent for automatic sleep.** Old settings used the same flag for an inherited default and an intentional choice. The upgrade turns Auto-sleep off once and preserves the other settings. A separate confirmation flag also guards reads and change events if migration fails. A disposable Chromium profile upgraded from the original 0.1.0 ZIP to 0.1.2 with the same extension ID. The timer turned off, the scheduled alarm disappeared and the selected delay, grouping mode and site list survived. A separate stale-alarm test preserved an unprotected rich-text draft and textarea.
2. **Apply protection changes to work in progress.** The worker invalidates queued and active automatic checks when the switch or delay changes. Each disable clears the old idle times, even on a quick restart. Before each discard, it checks current preferences, reads the tab again and incorporates changes that arrived during the lookup. Ten-tab tests disabled, restarted or protected the site just after the first real discard. Only that first tab slept. A separate manual test protected a site during the final lookup and no tab slept.
3. **Retain ports.** A real popup saved an HTTP site on port 443. Manual and automatic sleep each unloaded a control page while the protected tab stayed loaded. Tests also cover padded ports, IPv6, the standard ports for full URLs and bare hostnames. A missing port in an old entry cannot be inferred. Add the full address again if needed.

## Suggestion

**Report partial success.** Separate tests forced Chrome's group update and session metadata write to fail after grouping succeeded. Both cases reported two grouped tabs and a separate details warning. The group stayed intact and a later matching tab was left outside it.

## Evidence and limits

- All 49 unit tests and 18 Playwright cases passed in the full check. The nine targeted regressions each passed twice more. The tests use intercepted pages, a disposable clock for idle time and controlled pauses for concurrent changes.
- The archive passed integrity and manifest checks. Permissions remain tabs, tabGroups, storage and alarms. No host permissions or content scripts were added. Two local builds produced the same SHA-256 digest, `01f7238781019a3f0192cdf1f5a6fb554e8f82c3e642fc8e5279a691cfb41650`.
- The dependency audit found no known runtime vulnerabilities and flagged 16 development packages, 13 high and three moderate. This was a local check. No Chrome Web Store release was tested or published.
- **Save drafts before using Sleep.** Tabbed cannot inspect unsaved edits. Manual sleep and explicitly enabled automatic sleep can unload a page with unsaved edits. Keep awake protects selected hosts from Tabbed. A discard already submitted to Chrome can finish.
