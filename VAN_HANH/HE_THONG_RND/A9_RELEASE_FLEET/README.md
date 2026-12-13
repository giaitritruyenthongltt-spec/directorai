# A9 — RELEASE & MULTI-MACHINE FLEET

## Luồng phát hành

Dev source D → clean commit → D-live server/sidecar/UXP audit → evidence PASS đúng Git HEAD (hết hạn sau 24 giờ) → signed package/manifest → canary C trên máy DEV → nghiệm thu → staged rollout → fleet dashboard → rollback/re-release khi cần.

`PHAT-HANH.bat` phải fail-closed nếu thiếu evidence, evidence hết hạn, worktree bẩn, sai HEAD, panel không mang fingerprint `dev-d`, UXP thật chưa nối hoặc snapshot read-only bị thay đổi. Bản đã đẩy trước gate chỉ được ghi nhận là early canary, không tự động trở thành bản production đã nghiệm thu.

Mỗi máy có `machine-doctor`, capability profile và version fingerprint. Không giả định GPU/Premiere/API giống máy dev.

DirectorAI dùng updater hiện có sau khi A0/A3/A7 nghiệm thu. LTT cần bổ sung nguồn phát hành để các sửa live đã chấp nhận đi vào installer/update cho máy khác.

## Hiện trạng 2026-08-05

- [x] Local-only package/sign/hash gate.
- [x] Updater C qua endpoint localhost theo tiến trình, rollback checkpoint và `NGHIEM-THU` PASS.
- [x] Panel/server release fingerprint exact; cache bundle cũ có regression `pnpm build --force`.
- [ ] Staged rollout trên một máy thứ hai.
- [ ] Fleet dashboard, rollback drill đa máy và self-contained MCPB.

## Exit gate

Máy mới cài một lần, tự nhận bản đúng, tự kiểm tra, báo trạng thái, rollback được và tái hiện cùng tool contract/behavior rules như máy dev.
