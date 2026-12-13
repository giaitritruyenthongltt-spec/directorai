# PROGRESS BOARD

Cập nhật: 2026-08-05. Đây là baseline theo acceptance evidence, không phải % số dòng code.

| Gate | Progress | Trạng thái | Evidence/Blocker chính |
|---|---:|---|---|
| A0 | 100% | PASS | Git baseline, secret scan, hash manifest, verified bundles; machine-doctor schema 2 kiểm process DEV D trên 7778/8000 + exclusivity 8100 và tracker drift 0 PASS |
| A1 | 95% | IN PROGRESS | Một-display Computer Use, LTT auth lifecycle + headless authenticated E2E, pywinauto + native dialog đều PASS; còn I-013 hai-display |
| A2 | 70% | IN PROGRESS | JSON CLI + MCP STDIO 4 read-only tools PASS; Codex host E2E 3 tool PASS bằng cấu hình cố định; Claude E2E tạm hoãn theo D-019 |
| A3 | 95% | IN PROGRESS | HEAD `b21c703`: full D-live audit và local canary C build 29 đều PASS; panel/server exact fingerprint, capability gap 0, verified-save PASS. Production write/fleet vẫn khóa |
| A4 | 92% | IN PROGRESS | HEAD `cc97014`: scoped Gemini fallback + budget/cost ledger PASS; source/payload 324 test, live contract 37 operation, paid canary và một listener 8100 PASS |
| A5 | 55% | IN PROGRESS | I-041 đã đưa cặp artifact Seedance 496p/1080p thật vào seed gold set; control+Gemini REJECT 2/2, cost ledger PASS; còn hai reviewer người, adjudication và calibration |
| A6 | 15% | PLANNED | Có SOP và preflight; chưa closed-loop execute/repair an toàn |
| A7 | 25% | IN PROGRESS | Lọc secret khỏi tiến trình con Codex PASS; còn xoay vòng credential lịch sử, dọn log an toàn và reliability budget |
| A8 | 10% | PLANNED | Mới preflight một sequence; chưa pilot mutation trên copy |
| A9 | 30% | IN PROGRESS | Local-only signed canary, updater C, rollback checkpoint và smoke acceptance PASS; chưa staged rollout/fleet dashboard/MCPB |

## Chỉ số tổng hợp ban đầu

- Roadmap/quy tắc R&D: 75%.
- Implementation kỹ thuật: khoảng 91%.
- Verification có evidence: khoảng 93%.
- Production readiness: **10%**, bị chặn bởi A2/A3/A4/A5 và chưa qua A8/A9.
- Trung bình gate tham khảo: 59%; không dùng số này để cho phép production.

## Gate đang làm

`A4/A5 — LTT STUDIO MVP + MEDIA EVAL`, nhánh **Codex-first/headless với Gemini fallback tạm thời**. D-050/I-040 giữ nguyên Codex pool nhưng chuyển semantic reviewer mặc định sang `gemini.generate --allow-cost`; source HEAD `cc97014`, source/payload 324 test, contract 2026-08-05.5/37 operation và một listener 8100 PASS. I-041 đã dùng cặp Seedance thật 496p/1080p: control+Gemini cùng REJECT 2/2, cost ledger tổng $0.006336; score dimension lệch 41 điểm theo resolution. Bước tiếp theo là hai reviewer người/adjudication, tập quyết định cân bằng và calibration; Codex auth xử lý sau tại A7.

## Tiến độ thu thập thông tin

- Hạ tầng/kết nối/cổng/fingerprint DEV: **97%**.
- Contract DirectorAI server–UXP–Premiere: **93%**.
- Dataset lỗi mutation timeline và A/V: **85%**.
- Clean baseline và khả năng lặp lại: **94%**; Reinsert V2 PASS hai vòng, timebase matrix PASS 6/6 và inventory A4 stable 5/5.
- Phân tích nội dung hình/âm thanh/ngữ cảnh job: **50%**; đã có negative-control và seed gold set artifact Seedance thật, còn thiếu human adjudication/tập cân bằng.
- Inventory/contract và E2E module LTT Studio: **92%**.
- Tổng hợp thu thập thông tin toàn hệ thống (ước lượng có trọng số): **80%**. Chỉ số này không đồng nghĩa production readiness, hiện vẫn là **10%**.

## Cách cập nhật

Mỗi README giai đoạn có acceptance checklist. Chỉ đổi `%` khi checkbox chuyển PASS và gắn đường dẫn artifact/test. Không tự tăng % vì đã viết kế hoạch.
