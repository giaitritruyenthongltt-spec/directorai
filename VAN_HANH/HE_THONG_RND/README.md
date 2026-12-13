# MASTER ROADMAP R&D — HỆ THỐNG BIÊN TẬP VIDEO AI

Điểm vào tổng hợp hiện hành: `VAN_HANH/00_SO_TAY_TONG_HOP_HE_THONG.md`. Chỉ mục bằng chứng: `VAN_HANH/HE_THONG_RND/EVIDENCE_INDEX.md`.

Phiên bản: 0.1  
Máy hiện tại: DEV machine  
Phạm vi: Codex + Claude Desktop + DirectorAI + LTT AI Studio + Premiere Pro.

Điểm vào cho Claude khi bàn giao sau này: `D:\AUTO DUNG PRE\Huong_Dan_Claude.md`. Thứ tự triển khai hiện tại là **Codex-first**; cấu hình Claude được giữ sẵn nhưng host E2E/điều phối Claude tạm hoãn cho đến khi đường Codex ổn định hơn.

## 1. Tuyên bố vận hành

Hệ thống hiện tại là **MVP đang phát triển**, không phải sản phẩm hoàn thiện. Làm job thật đồng thời là quá trình:

1. sản xuất video;
2. đo năng lực tool;
3. phát hiện bottleneck;
4. sửa code/tool contract;
5. kiểm thử lại;
6. chuẩn hóa thành bản phát hành cho máy khác.

Không che giấu lỗi bằng thao tác tay. Khi tool không đạt expected result, phải biến lỗi thành issue tái hiện được, sửa tại nguồn chuẩn và bổ sung regression test. Mục tiêu là giảm hậu kiểm thủ công qua từng vòng, không kỳ vọng tự động hoàn hảo ngay vòng đầu.

## 2. Hai hệ quy tắc song song

- **Bộ luật vận hành sản xuất:** preflight, phân tích, edit plan, mutation, QC, save, rollback.
- **Bộ luật nghiên cứu–phát triển:** baseline, issue, experiment, source control, test pyramid, release, update, fleet telemetry.

Một thay đổi chỉ được coi là hoàn tất khi cả hai bộ luật cùng PASS.

## 3. Nguồn chuẩn và ranh giới sửa code

| Hệ thống | Nguồn sửa trên máy dev | Runtime | Luồng promote |
|---|---|---|---|
| DirectorAI | `D:\DirectorAI-Next\DirectorAI-Next` | `C:\DirectorAI` | sửa D → test/build → `PHAT-HANH.bat` → signed manifest/hash → updater → nghiệm thu C |
| LTT AI Studio | `D:\AUTO DUNG PRE\apps\LTT-AI-Studio` | cùng thư mục | checkpoint → sửa trực tiếp có kiểm soát → restart/health/E2E → đồng bộ về `LTT-AI-Studio-Setup` trước khi nhân bản |
| Tài liệu/hành vi | `D:\AUTO DUNG PRE\VAN_HANH` + `AGENTS.md` | Codex/Claude/MCP đọc | review → version → đóng gói cùng hệ thống |

Hai ngoại lệ DirectorAI đã phát sinh trước khi khóa luật: hai helper preflight nằm ở `C:\DirectorAI\tools`. Chúng được ghi technical debt I-003; từ thời điểm tài liệu này có hiệu lực không thêm sửa trực tiếp nào vào C.

## 4. Roadmap gate A0–A9

| Gate | Tên | Kết quả bắt buộc |
|---|---|---|
| A0 | Baseline & governance | nguồn chuẩn, Git/checkpoint, secret boundary, inventory và rollback |
| A1 | Dev observability & control foundation | đủ inspector/log/probe/Computer Use fallback; tool doctor chạy được |
| A2 | Semantic control plane | MCP dùng chung, UIA semantic, permission/read-back, không tọa độ production |
| A3 | DirectorAI MVP thật | read/write frame-accurate, taxonomy/eval, transaction/undo, compatibility matrix |
| A4 | LTT toolchain MVP thật | contract và E2E cho từng module cần dùng; promote về installer |
| A5 | Media intelligence | transcript/shot/audio/vision/taxonomy được benchmark bằng gold set |
| A6 | Closed-loop editing | analyze → plan → approve → execute → verify → repair → QC |
| A7 | Reliability/security | retry có giới hạn, audit, crash recovery, secret policy, performance budgets |
| A8 | Pilot production | nhiều job thật trên sequence copy, đạt KPI hậu kiểm |
| A9 | Release & fleet | signed build, canary, auto-update, rollback, machine doctor và runbook |

Chi tiết nằm trong từng thư mục `A0_...` đến `A9_...`. Không nhảy gate chỉ vì một demo chạy được.

## 5. Định nghĩa dữ liệu nhãn mới

Màu Premiere không phải dữ liệu chuẩn. Mỗi segment phải có record như sau:

```json
{
  "segment_id": "stable-id",
  "range": {"start_tick": "...", "end_tick": "..."},
  "content_tags": ["combat.ranged", "movement.chase"],
  "primary_view_label": "combat.ranged",
  "edit_decision": "REVIEW",
  "confidence": 0.73,
  "evidence": ["frame:1234", "audio:impact@42.3"],
  "model_version": "...",
  "taxonomy_version": "nerf-v1",
  "review_status": "machine"
}
```

Color chỉ được render sau khi nhãn đã hợp lệ. Một clip có thể nhiều `content_tags`; `edit_decision` không được trộn với thể loại nội dung.

## 6. Định nghĩa phần trăm

Phần trăm không đo số dòng code. Mỗi gate có acceptance checklist; chỉ mục được chứng minh bằng artifact/test mới tính hoàn thành. Trạng thái tổng hợp:

`Gate progress = số acceptance item PASS / tổng acceptance item`.

Production readiness lấy theo gate thấp nhất trên critical path, không lấy trung bình để che blocker.

## 7. Nguồn tham chiếu chính

- Codex Computer Use: https://learn.chatgpt.com/docs/computer-use.md
- Codex `AGENTS.md`: https://learn.chatgpt.com/docs/agent-configuration/agents-md.md
- Codex MCP: https://learn.chatgpt.com/docs/extend/mcp.md
- Microsoft UI Automation: https://learn.microsoft.com/en-us/dotnet/framework/ui-automation/
- Accessibility Insights for Windows: https://accessibilityinsights.io/docs/windows/overview/
- Claude local MCP/Desktop Extensions: https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop
- Adobe Premiere UXP Sequence API: https://developer.adobe.com/premiere-pro/uxp/ppro-reference/classes/sequence

## 8. Sổ vận hành R&D

- `PROGRESS.md`: phần trăm và gate hiện tại.
- `ISSUES.md`: lỗi/bottleneck và bằng chứng.
- `DECISIONS.md`: quyết định kiến trúc đã khóa.
- `TOOL_INSTALL_MATRIX.md`: cài gì, khi nào, cách nghiệm thu.
- `RND_OPERATING_RULES.md`: vòng nghiên cứu và xử lý lệnh chạy sai.
- `EVIDENCE_INDEX.md`: evidence hiện hành theo năng lực và quy tắc hiệu lực.
- `D:\AUTO DUNG PRE\Huong_Dan_Claude.md`: runbook đọc tài liệu, nhận writer lock và tiếp quản an toàn cho Claude.
