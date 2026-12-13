# A0 EXECUTION REPORT — 2026-08-04

## Kết quả

- DirectorAI source: local Git `main`, commit `7bfdde7`, tag `baseline-build25-20260804`.
- LTT live-dev: pointer Git hỏng đã lưu tại `workspace/rnd/I-002-ltt-git-baseline`; local Git mới `main`, commit `1d94bb5`, tag `baseline-ltt-dev-20260804`.
- Hai repo dùng identity cục bộ `LTT Dev Machine <dev-machine@local.invalid>`; không thay global Git identity.
- Không repo nào có remote; không upload, publish hoặc chạy updater.
- Secret scan high-confidence: 0 hit cho cả hai tập file dự kiến theo dõi.
- DirectorAI tracked manifest: 541 file, 3.23 MB; khớp `git ls-files`.
- LTT tracked manifest: 814 file, 7.27 MB; khớp `git ls-files`.
- Các path nhạy cảm/runtime được kiểm tra bằng ignore boundary riêng; không nằm trong tracked manifest.
- Git staged scan trước commit: 0 high-confidence secret hit, 0 file lớn hơn 10 MB.
- DirectorAI sidecar `/health`: OK 0.1.0.
- LTT `/health`: OK 5.1.0, không degraded subsystem.
- Hai helper preflight đã được port về source D ở commit `c34bb48`; SHA-256 source/runtime trùng nhau.
- Read-only preflight chạy từ source D PASS trên Premiere thật: 243 clip (120 video, 123 audio), fingerprint sequence không đổi.
- `machine-doctor` PASS toàn bộ critical checks; artifact tại `workspace/rnd/A0-baseline/machine-doctor.json`.

## Backup/rollback

- `workspace/rnd/A0-baseline/bundles/directorai-build25.bundle` — verified complete history.
- `workspace/rnd/A0-baseline/bundles/ltt-dev-20260804.bundle` — verified complete history.
- `workspace/rnd/A0-baseline/bundles/directorai-a0-close.bundle` — verified complete history đến commit `c34bb48`; SHA-256 `cf3649fed5a8dcdda31b3ebb82cd82322cbc504c06530fec473eca46618629bd`.
- SHA-256 được ghi khi tạo bundle; có thể kiểm tra lại bằng `Get-FileHash`.
- Hai repo có working tree sạch sau commit.

## Thay đổi ranh giới ignore

- DirectorAI loại `.env`, `.secrets`, publish/FTP config, `.dai-*`, vendor và payload update cục bộ.
- LTT loại `.env`, venv, bin/models/vendor, `*.pt`, data/output/log và install report.

## Việc chuyển sang gate sau

1. A1: cài Accessibility Insights và xác thực Computer Use/UI Automation có read-back.
2. A2: xây MCP chung cho Codex và Claude Desktop, mặc định read-only.
3. A7: hoàn thiện rotation/distribution policy và package regression test không chứa secret.

Trạng thái A0: **100% — PASS, đã đóng gate**.
