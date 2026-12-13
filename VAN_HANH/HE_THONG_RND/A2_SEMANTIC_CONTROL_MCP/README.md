# A2 — SEMANTIC CONTROL PLANE & MCP

## Tool surface tối thiểu

- `system.health`, `app.list`, `window.tree`, `control.find`, `control.invoke`, `control.set_value`, `window.screenshot`.
- `premiere.project`, `premiere.sequence.inventory`, `premiere.plan.validate` read-only trước.
- Write tools tách namespace và khai báo tác động/approval rõ ràng.

## Hiện trạng triển khai — 2026-08-04

- [x] Chọn pywinauto UIA `0.6.9` bằng bake-off 3 vòng trên Calculator/Premiere và native file dialog.
- [x] JSON CLI read-only: health/list/inspect/resolve, privacy-safe và fail-closed.
- [x] MCP STDIO `directorai-semantic-control` dùng SDK chính thức `mcp==2.0.0`.
- [x] 4 MCP tools có annotation read-only/non-destructive/idempotent/closed-world; 7/7 tests và STDIO subprocess smoke PASS.
- [x] Codex global MCP `semantic_control` installed/enabled.
- [x] Claude local dev MCP đã ghi atomically và có backup.
- [x] Codex new-session host E2E gọi đúng 3 tool `semantic_health` → `inspect_window` → `resolve_control`, mọi assertion read-only PASS bằng cấu hình cố định, không dùng cờ CLI override.
- [ ] Claude restart/tool-visible E2E tạm hoãn theo D-019.
- [ ] Bổ sung unique semantic ID cho ô lệnh DirectorAI; hiện AutomationId `1` có hai candidate và phải fail-closed.
- [ ] Thiết kế namespace write riêng với approval, allow-list, before/after/read-back; chưa mở production mutation.

## Thứ tự orchestrator

Theo D-019, hoàn thiện và nghiệm thu đường Codex trước. Claude đã có cấu hình dev và file bàn giao `D:\AUTO DUNG PRE\Huong_Dan_Claude.md`, nhưng restart/tool-visible E2E và vai trò orchestrator được tạm hoãn. Việc hoãn này không mở rộng quyền write của Codex.

## Quy tắc

- Selector không chứa tọa độ production.
- Tool result gồm before/after state, evidence và correlation ID.
- MCP instructions chứa giới hạn: một writer, V2 AI, checkpoint, no secret, no destructive default.
- Codex và Claude dùng cùng JSON schema/tool contract; client-specific packaging không làm thay đổi semantics.

## Exit gate

Codex và Claude đều gọi được cùng read-only tools; UIA test matrix PASS; write tools vẫn khóa cho đến khi A3 PASS.

Trạng thái hiện tại: **70% — Codex host/config read-only E2E PASS; Claude E2E và write permission layer còn khóa**.
