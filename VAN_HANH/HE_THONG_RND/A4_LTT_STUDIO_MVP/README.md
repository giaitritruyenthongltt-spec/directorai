# A4 — LTT AI STUDIO MVP THẬT

## Module critical

Creative/Image Studio, Seedance Prompt Studio, Seedance Video, Upscale, Cut/Concat và các route/provider/account liên quan.

## Contract cho từng module

- input schema và asset constraints;
- output path/manifest;
- provider/model/version/cost/timeout;
- retry/idempotency/cancel;
- validation kỹ thuật và semantic;
- auth/session failure rõ ràng;
- health/smoke/E2E test;
- rollback và cách promote về installer.

## Quy tắc sửa live

Checkpoint file → issue → `apply_patch` nhỏ → test bằng LTT venv → restart riêng LTT → `/health` → route smoke → E2E → change log. Không sửa `venv`, model, output, data hoặc secrets như code.

## Exit gate

LTT là headless tool provider. Mỗi module P0 có contract `preflight/submit/status/cancel/artifact`, service auth fail-closed, idempotency/timeout/error taxonomy, canary provider có cost cap và artifact validation. Không yêu cầu Codex điều khiển toàn bộ UI; UI smoke chỉ giữ cho cấu hình/quan sát còn cần UI. Thay đổi đã PASS phải đồng bộ về bộ cài.

## Hiện trạng 2026-08-05

- [x] I-014/I-015 semantic auth contract: semantic 11/11, auth lifecycle 7/7 và browser unauthenticated console sạch.
- [x] I-028/I-029: venv dev tái lập; source + installer payload cùng PASS 285 critical test; secure bootstrap/rotation source contract PASS.
- [x] I-030: stop toàn process tree, restart đúng một listener 8100, health ok/degraded 0.
- [x] I-031/D-041: khóa mô hình headless tool provider; catalog hành vi, endpoint, artifact và ánh xạ SOP đã lập tại `LTT_HEADLESS_TOOL_CATALOG.md`.
- [x] I-032: hidden launcher/stop non-interactive PASS hai vòng, không còn wrapper treo.
- [x] I-033/D-043: service token theo operation, endpoint whoami/capabilities và CLI adapter chung PASS; source/payload 294 test, parity 11/11, live doctor/models/estimate/scope denial/risk gate đều PASS; không gọi provider.
- [x] I-034/D-044: client idempotency ledger + local technical artifact validator PASS; source/payload 301 test, parity 15/15 và live ffprobe/hash read-only PASS.
- [x] I-035/D-045: durable owner-scoped server idempotency cho Seedance/PLENX + reconcile CLI + service-only artifact resolver PASS; source/payload 311 test, parity 15/15, live contract 2026-08-05.2/34 operation và auth/ports PASS.
- [x] I-037/D-047: provider-neutral run taxonomy + service `run.resolve` + ledger `sync/watch` có deadline PASS; source/payload 318 test, parity 9/9, live contract 2026-08-05.3/35 operation.
- [x] I-038/D-048 phase 1: semantic video QC contract + Bible rule pack + rational frame evidence + usable-range verdict PASS provider-free; chưa phải gold-set/vision benchmark.
- [x] I-039/I-040: scoped Codex/Gemini AI operations; Gemini paid canary + semantic negative-control E2E + cost ledger PASS. HEAD `cc97014`, source/payload 324 test, live contract 2026-08-05.5/37 operation.
- [ ] I-029: full fresh-install + upgrade installer canary trước fleet.
- [ ] Gold set đa reviewer + vision benchmark/calibration cho semantic video QC trên artifact AI thật.
- [ ] Live provider E2E cho từng module P0 bằng test account/budget không production.

Trạng thái: **92% — IN PROGRESS**.
