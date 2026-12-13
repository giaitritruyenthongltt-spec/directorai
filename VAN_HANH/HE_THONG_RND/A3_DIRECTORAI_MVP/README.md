# A3 — DIRECTORAI MVP THẬT

## Ưu tiên sửa

1. timebase/TickTime và stable segment identity;
2. track inventory thật trên 26.0/26.3;
3. capability detection/fail-loud cho color, selection, action/transaction;
4. UTF-8 transport;
5. checkpoint/undo/read-back;
6. semantic manifest và color projection;
7. unit/integration/E2E test trên sample project và sequence copy.

## Luồng source–release bắt buộc

Issue → branch/commit sạch trong D source → build bundle `dev-d` → chạy server/sidecar/UXP trực tiếp từ D → audit test/typecheck/lint/build + live Premiere read-only/mutation invariant → evidence khớp Git HEAD → package/sign/hash → canary update C → `NGHIEM-THU` + host fingerprint → close issue.

Không copy tay file code sang C, không sửa trực tiếp C và không dùng panel/server C làm môi trường audit mã nguồn D.

## Hiện trạng triển khai — 2026-08-05

- [x] I-018: source D có MCP STDIO riêng gồm 9 tool read-only trên UXP/RPC; inventory lớn dùng summary/pagination.
- [x] Guard `_control.status` buộc fail-closed khi UXP thật chưa nối; không trả dữ liệu mock như job thật.
- [x] Codex new-session gọi đúng 9/9 tool; 157 server tests, 26 panel tests, typecheck, lint và build PASS.
- [x] I-004: source giữ đúng rational timebase 30000/1001 và các broadcast rate chuẩn.
- [x] I-005: source không còn bỏ cả track khi accessor UXP phụ lỗi; dùng kind hint video/audio.
- [x] UDT đã được chuyển từ manifest C sang `D:\DirectorAI-Next\DirectorAI-Next\apps\panel\dist\manifest.json`; server/sidecar DEV dùng cổng 7778/8000 từ D.
- [x] Đã bổ sung fingerprint `dev-d + sourceCommit + build` và hard gate trong `PHAT-HANH.bat`.
- [x] Full audit hiện hành HEAD `9dfddca` tại I-023: test/typecheck/lint/build, D server/sidecar, UXP `dev-d`, live inventory và mutation invariant đều PASS; panel 9 file/41 test PASS.
- [x] I-006: capability matrix Premiere 26.0/26.3, đúng ProjectItem color owner, gap live = 0 và fail-loud trước Action.
- [x] I-007: Unicode round-trip chính xác Codex→MCP→server→UXP→Codex, không mutation.
- [x] I-020 reversible mutation-on-copy: clone cô lập, checkpoint, rename/read-back, inverse rollback, source invariant và exact-clone cleanup đều PASS trên Premiere thật; production write vẫn khóa.
- [x] Native Undo probe semantic PID/handle PASS sau khi tự đưa Windows về một desktop logic trên màn lớn; đúng một Ctrl-Z, rollback exact, source invariant và clone cleanup.
- [x] I-021 containment: `c0c5723` khóa fail-closed `auto.buildCut`, `auto.trimDead`, `auto.reorderByStory`; `d1410f0` buộc sandbox baseline qua temporal/A-V integrity; runtime C không đổi.
- [x] I-021 read contract: `5150641` bổ sung ProjectItem ID + source/timeline ticks; D-live read-only 120/120 segment đầy đủ, 0 lỗi, inventory invariant PASS và xác nhận 117 overlap.
- [x] I-022: DEV self-update bị chặn tại `bf48bc4`, restart thay toàn bộ listener cũ và giữ đúng một listener trên 7778/8000; evidence hiện hành đã được làm mới tại HEAD `9dfddca`.
- [x] I-021 Reinsert V2: commit `8b53de5` xử lý paired V/A TickTime, stable identity/hash, rational speed, synchronous lock/transaction và host enum identity; observable live probe PASS 2/2 với 8 biên lệch 0 frame, source invariant và clone cleanup PASS.
- [x] I-023 panel observability: commit `9dfddca` refresh project/sequence từ UXP, hiển thị GUID + runtime fingerprint và chặn poll response cũ; regression + D-live audit + visual/RPC read-back PASS.
- [x] I-024/I-025: GUID string + canonical Win32/extended path, verified-save và mismatch fail-closed PASS trên UXP thật.
- [x] I-026/I-027: signed local canary build 29 PASS đúng `release/b21c703`; updater cưỡng bức build, smoke/gap 0/save PASS, không upload/fleet.
- [x] Live acceptance I-004/I-005 trên ma trận timebase/stable IDs và native Premiere Undo history.

Trạng thái hiện tại: **95% — IN PROGRESS**. A3 source, D-live audit và local canary C đã PASS. Control plane máy DEV đã trả về D; production write và fleet rollout vẫn khóa cho tới A4/A5/A8/A9.

## Exit gate

Inventory và một batch mutation nhỏ trên sequence copy chạy frame-accurate, undo được, đọc-ngược đúng và không phụ thuộc màu/tên clip làm identity.
