# CHỈ MỤC EVIDENCE HIỆN HÀNH

Cập nhật: 2026-08-05. Chỉ artifact có fingerprint/version và acceptance rõ mới được dùng để promote.

## DirectorAI A3

| Năng lực | Evidence chuẩn | Kết quả |
|---|---|---|
| Full D-live audit hiện hành | `workspace/rnd/I-027-directorai-release-bundle-cache/directorai-dev-audit-pass.json` | PASS HEAD `b21c703`; test/typecheck/lint/build + D runtime + UXP + invariant |
| Project identity và verified save | `workspace/rnd/I-024-I-025-project-identity-fix/live-regression.json` | PASS GUID string, path thường/extended, mismatch fail-closed và timeline hash bất biến |
| Panel active context | `workspace/rnd/I-023-directorai-panel-active-context/verification.json` | PASS GUID/fingerprint/refresh/race regression |
| Exclusive restart/updater guard | `workspace/rnd/I-022-directorai-dev-update-contamination/runtime-restart-e2e.json` + `workspace/rnd/I-024-I-025-project-identity-fix/live-regression.json` | PASS HEAD `b21c703`; old PID 0, one listener/port, update blocked, post-restart invariant PASS |
| Local release canary build 29 | `workspace/rnd/I-026-directorai-local-canary-release/canary-build29.json` | PASS signed artifact, updater C, release fingerprint, smoke, gap 0, verified-save; no upload/fleet |
| Release bundle cache regression | `workspace/rnd/I-027-directorai-release-bundle-cache/canary-retry.json` | PASS forced build; failed attempt retained, rollback recovered, retry fingerprint exact |
| Reinsert V2 observable | `workspace/rnd/I-021-directorai-av-desync-corruption/reinsert-v2-copy-probe.json` | PASS 2/2; 8 biên 0 frame, source/cleanup invariant |
| Reinsert design/failure history | `workspace/rnd/I-021-directorai-av-desync-corruption/REINSERT_V2_DESIGN.md` và `reinsert-v2-copy-probe-failures.json` | Contract + attempts 1–8, không xóa evidence âm tính |
| Clean baseline | `workspace/rnd/I-021-directorai-av-desync-corruption/clean-baseline-created.json` | PASS exact project/sequence baseline |
| Mutation-on-copy | `workspace/rnd/I-020-directorai-mutation-on-copy/mutation-copy-probe.json` | PASS inverse rollback/source/cleanup |
| Native Undo | `workspace/rnd/I-020-directorai-mutation-on-copy/native-undo-copy-probe.json` | PASS đúng một Ctrl-Z trên clone |
| Codex read-only MCP | `workspace/rnd/I-018-directorai-readonly-mcp/codex-d-live-e2e-evidence.json` | PASS 9 tools, UTF-8, live inventory, write locked |
| Compatibility | `workspace/rnd/I-006-directorai-premiere-compatibility/README.md` | PASS Premiere 26.0 gap 0 |

## Control, LTT và security

| Năng lực | Evidence chuẩn | Kết quả |
|---|---|---|
| Machine baseline | `workspace/rnd/A0-baseline/machine-doctor.json` | Critical PASS |
| Machine-doctor DEV/release separation | `workspace/rnd/I-036-machine-doctor-dev-release-separation/verification.json` | schema 2: 7778/8000 độc quyền từ source D, 8100 độc quyền; D/C build parity chỉ diagnostic; tracker healthy/drift 0 |
| Semantic UIA MCP | `workspace/rnd/I-009-semantic-uia-service/mcp-stdio-smoke.json` | PASS read-only |
| Codex host MCP | `workspace/rnd/I-009-semantic-uia-service/codex-host-e2e/` | PASS health/inspect/resolve |
| LTT semantic/auth | `workspace/rnd/I-014-ltt-semantic-control/README.md` | Partial; critical authenticated E2E còn thiếu |
| LTT auth storm | `workspace/rnd/I-015-ltt-auth-init-storm/verification.json` | Mitigation PASS |
| LTT critical test runtime | `workspace/rnd/I-028-ltt-dev-test-runtime/verification.json` | PASS source/payload 267 test, semantic 11, auth 7, sync 9/9 |
| LTT headless tool catalog | `workspace/rnd/I-031-ltt-headless-orchestration/inventory.json` | 15 manifests + route/schema/job audit; D-041 API-first, không whole-bot UI |
| LTT secure bootstrap | `workspace/rnd/I-029-ltt-default-admin-bootstrap/secure-bootstrap-verification.json` | source/payload 285 test; unique stdin bootstrap/rotation/marker PASS; full installer canary còn mở |
| LTT hidden launcher | `workspace/rnd/I-032-ltt-headless-launcher/verification.json` | start/stop hai vòng, wrapper cleanup, one-listener + health PASS |
| LTT headless service auth/adapter | `workspace/rnd/I-033-ltt-headless-service-auth/verification.json` | HEAD `75f5ae1`; 31 operation, source/payload 294 test, hash parity 11/11, token ACL/rotation + live doctor/models/estimate/scope/risk gate PASS; không provider call |
| LTT idempotency/artifact gate | `workspace/rnd/I-034-ltt-idempotency-artifact/verification.json` | HEAD `f5f5e52`; source/payload 301 test, parity 15/15, duplicate/UNKNOWN/lock regression và live hash+ffprobe artifact PASS; không provider call |
| LTT server idempotency/artifact resolver | `workspace/rnd/I-035-ltt-server-idempotency-artifact-resolver/verification.json` | HEAD `b274adc`; contract 2026-08-05.2/34 operation, source/payload 311 test, parity 15/15, live auth/ports/reconcile/resolver route PASS; không provider call |
| LTT normalized run state/ledger sync | `workspace/rnd/I-037-ltt-run-state-ledger-sync/verification.json` | HEAD `779834c`; contract 2026-08-05.3/35 operation, source/payload 318 test, parity 9/9, sync/watch deadline/auth/ports PASS; không provider call |
| Semantic video QC contract | `workspace/rnd/I-038-semantic-video-qc-contract/verification.json` | Bible rule pack + rational frame manifest + 5-axis review/gate; unit 4/4, MP4 prepare và negative-control REGEN PASS; gold-set/vision benchmark còn mở |
| Gemini semantic-QC fallback | `workspace/rnd/I-040-gemini-semantic-qc-fallback/verification.json` | HEAD `cc97014`; contract 2026-08-05.5/37 operation, source/payload 324 test; paid canary + video review JSON + local REGEN gate + cost ledger PASS |
| Gemini artifact gold-set seed | `workspace/rnd/I-041-gemini-ai-artifact-goldset/verification.json` | Seedance 496p/1080p thật; control+Gemini REJECT 2/2, paid cost ledger $0.006336; resolution dimension MAD 41 nên còn khóa human adjudication/calibration |
| LTT default-admin containment | `workspace/rnd/I-029-ltt-default-admin-bootstrap/containment.json` | UI exposure removed/browser clean; secure fresh-install bootstrap còn mở |
| LTT exclusive stop | `workspace/rnd/I-030-ltt-exclusive-stop/verification.json` | PASS process tree old PID 0, port 0, restart health ok |
| Secret environment filter | `workspace/rnd/I-016-codex-env-log-secret-exposure/codex-child-env-last.json` | PASS; credential rotation còn mở |
| Offline dependency bundle | `workspace/tooling/wheelhouse-sha256.json` | Hash manifest có sẵn |

## Cách dùng evidence

1. Đọc `sourceHead`, `auditedAt/expiresAt`, environment và checks.
2. So với Git HEAD/runtime fingerprint hiện tại; sai hoặc hết hạn thì vô hiệu.
3. Evidence mutation phải chỉ rõ copy/clone, checkpoint, read-back, rollback, source invariant và cleanup.
4. Kết quả fail được giữ để tránh lặp giả thuyết; không dùng làm promote.
5. Tracker máy đọc `workspace/progress/progress-state.json` và sinh `progress-report.json`/`STATUS_AUTO.md`.
