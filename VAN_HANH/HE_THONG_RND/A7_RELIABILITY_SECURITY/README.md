# A7 — RELIABILITY, PERFORMANCE & SECURITY

- Timeout/retry/backoff/cancel/idempotency theo từng tool.
- GPU queue concurrency = 1 cho tác vụ ML nặng trên GTX 1660 SUPER.
- Disk/temp quota, crash recovery và resume manifest.
- Correlation ID xuyên agent → MCP → server → sidecar/LTT → artifact.
- Redact secret/log; package scan; signed manifest/hash; canary và rollback drill.
- Performance budget: latency, VRAM/RAM, disk I/O, Premiere responsiveness.

## Hiện trạng triển khai — 2026-08-04

- [x] Bật lại cơ chế loại secret mặc định của Codex và bổ sung filter cho `PASSWORD/CREDENTIAL/COOKIE/AUTH/SIGNING`.
- [x] E2E từ tiến trình Codex mới xác nhận không còn tên biến nhạy cảm trong môi trường con; phép thử không đọc giá trị.
- [x] Scanner lịch sử chỉ thống kê tên biến và số lần xuất hiện, không xuất giá trị.
- [ ] Xoay vòng 3 credential đã định danh trong I-016 với người dùng và thu hồi credential cũ.
- [ ] Khóa chính sách retention rồi dọn log lịch sử bằng quy trình có backup/rollback phù hợp.
- [ ] Định nghĩa reliability budget, fault injection và recovery drill xuyên lớp.

Trạng thái hiện tại: **25% — rò rỉ mới qua kế thừa môi trường đã được chặn; xử lý credential/log lịch sử còn chờ phối hợp**.

## Exit gate

Fault injection và recovery PASS; không mất project/secret; log đủ tái hiện nhưng không chứa dữ liệu nhạy cảm.
