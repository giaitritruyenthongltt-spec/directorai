# A1 — DEV OBSERVABILITY & CONTROL FOUNDATION

## Checklist

- [x] Cài Accessibility Insights `1.1.2924.1`; ghi hash, signer và rollback.
- [x] Cài Codex Computer Use plugin `26.721.41059`.
- [x] Hợp nhất doctor cho process/port/version/MCP/UXP và plugin nền tảng.
- [x] Lập selector registry ban đầu cho Premiere, LTT, Calculator, Accessibility Insights và Claude.
- [x] Chứng minh read-only UIA tree trên Calculator và Premiere.
- [x] Computer Use sandbox mutation + read-back PASS 5/5 trên đúng một display; topology hai display vẫn read-only theo I-013.
- [x] Tạo `window-evidence.ps1`: chọn đúng một window, fail-closed redaction, metadata/hash; Calculator test PASS.
- [x] LTT auth/config semantic contract + Alpine error gate PASS; commit `d31121c`, đã đồng bộ bộ cài 14/14 file.
- [x] Native file-dialog coverage PASS không lộ nội dung riêng tư; fixture tạm thời đã đóng.
- [ ] Claude coverage: hiện có process nền nhưng 0 top-level UIA window; chờ người dùng mở một cửa sổ an toàn.
- [x] Bake-off .NET UIA/pywinauto; chọn pywinauto làm backend A2, giữ .NET UIA làm diagnostic fallback; FlaUI defer có điều kiện.
- [x] Chặn request storm trước đăng nhập (I-015): unauthenticated browser smoke 0 protected request, 0 console error/warn; source/payload tests PASS.
- [ ] Chạy valid-session/login/logout và critical-module E2E bằng test account để đóng I-015/I-014.

## Exit gate

Có thể quan sát và chẩn đoán UI mà không dựa vào tọa độ; mọi tool nền tảng có version, health check và uninstall/rollback note.

Trạng thái hiện tại: **90% — observability/auth-ready/native-dialog đạt; sandbox write chỉ cho một display; production write vẫn khóa**.
