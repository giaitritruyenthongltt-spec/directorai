# A1 IMPLEMENTATION REPORT — 2026-08-04

## Completed

- Installed Accessibility Insights For Windows `1.1.2924.1` from the Microsoft-signed MSI; rollback command recorded.
- Installed and enabled Codex plugin `computer-use@openai-bundled` version `26.721.41059`.
- Extended `machine-doctor` to report Computer Use plugin install/enabled/version state.
- Computer Use read-only discovery and UIA tree capture PASS on Calculator and Premiere 2026.
- Premiere coverage found the Application menu, File menu and DirectorAI command edit; Premiere control priority remains UXP/RPC.
- LTT local web route and DOM were inspected read-only through the browser path.
- Created `workspace/control/selector-registry.json` with fail-closed write policy.
- Created `workspace/tools/window-evidence.ps1`; Calculator `PrintWindow` capture, fail-closed unredacted check and `RedactAll` test PASS.
- On the one-display topology, Computer Use completed `Clear → Seven → Plus → Eight → Equals` with immediate read-back `7 + 8 = 15` (5/5 PASS).
- Repaired the first LTT semantic contract in source commit `d31121c`, with pre-change tag `checkpoint-i014-semantic-control-20260804` and PASS tag `checkpoint-i014-semantic-control-pass-20260804`.
- LTT auth/config controls now have unique `data-testid`, bound labels and hidden-state semantics; Storyboard inline Alpine parse errors and undeclared modal defaults were repaired.
- LTT verification PASS: 7 semantic tests, Python compile, 50 JavaScript syntax checks, `/health` healthy, browser smoke with zero Alpine/ReferenceError/SyntaxError.
- Synced 14/14 accepted LTT files to `LTT-AI-Studio-Setup/payload/app`; SHA-256 source/payload pairs matched and payload tests passed.
- Implemented the LTT authentication lifecycle gate in source commit `5dd74f1`, bracketed by tags `checkpoint-i015-auth-init-20260804` and `checkpoint-i015-auth-init-pass-20260804`.
- Protected LTT initializers now follow `checking → anonymous | authenticated`, run once per authenticated user, clean up on logout/user switch and fail closed before authentication settles.
- I-015 unauthenticated browser smoke PASS: application bundle `v16.91`, zero protected requests, zero console errors/warnings, one auth overlay and one notification component.
- I-015 verification PASS in both source and installer payload: 10/10 semantic tests, 7/7 lifecycle tests, JavaScript syntax checks and 13/13 SHA-256 source/payload matches.
- Installed pywinauto `0.6.9` in an isolated environment and generated a four-wheel offline wheelhouse with SHA-256 hashes for fleet reproduction/rollback.
- UIA backend bake-off PASS: pywinauto resolved Calculator and Premiere selectors 3/3 runs; .NET UIA resolved Calculator but missed Premiere `MenuBar` in 3/3 runs.
- Both backends failed closed on an ambiguous three-window target; a temporary privacy-safe native Open dialog passed selectors `1148`, `1`, `2` and was closed after inspection.

## Blocking findings

### I-013 — Computer Use wrong-target mutation

`element_index` for Calculator Clear invoked Divide; after a fresh control runtime it targeted the History area. With the portrait secondary display disabled, the five-control sequence `Clear → Seven → Plus → Eight → Equals` passed and read back `7 + 8 = 15`. Computer Use is therefore sandbox-write only on exactly one display; multi-display and all Premiere production mutation remain disabled.

### I-014 — LTT semantic contract (partial)

The auth/config contract and Alpine expression layer are repaired and tested. LTT remains read-only because authenticated critical modules do not yet have complete selector/E2E coverage with a dedicated test account.

### I-015 — LTT expired-session initialization storm (mitigated)

The authentication-ready gate removed the 21-call expired-session storm: the final unauthenticated browser smoke made zero protected calls and logged zero errors/warnings. Unit/semantic coverage proves once-per-user initialization and logout/user-switch cleanup. Full closure still requires valid-session/login/logout E2E with a dedicated non-production test account.

## Gate status

A1 is **90% — IN PROGRESS; SINGLE-DISPLAY SANDBOX WRITE CONDITIONAL, PRODUCTION WRITE LOCKED**.

Remaining work:

1. Keep the normal two-display topology as an open regression target; do not compensate with coordinates.
2. Complete Claude coverage after a safe top-level Claude window is explicitly available; current 12 background processes expose zero UIA top-level windows.
3. Build the A2 read-only semantic-control service on the selected pywinauto backend; keep .NET UIA as a zero-dependency diagnostic fallback.
4. Run authenticated LTT module E2E with a dedicated test account to close the remaining I-015/I-014 evidence.
