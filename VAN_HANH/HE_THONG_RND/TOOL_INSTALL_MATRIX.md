# TOOL INSTALL MATRIX — DEV MACHINE

## 1. Kết luận

Nên chuẩn bị trước tool nền tảng, nhưng chia ba lớp: `cài ngay`, `xây trong A2`, `chỉ cài khi có bằng chứng cần`. Tránh cài nhiều driver automation chồng nhau.

## 2. Đã có và phải giữ

| Công cụ | Vai trò | Trạng thái |
|---|---|---|
| Premiere Pro 26.0 | host dựng phim | Đã cài |
| UXP Developer Tools 2.2.1 | load/debug panel | Đã cài |
| DirectorAI server/UXP/sidecar | Premiere structured control + media AI | Đã chạy project thật |
| LTT AI Studio | image/prompt/Seedance/upscale/toolchain | Đã cài port 8100 |
| Node 24, Python 3.11/3.13, Git, FFmpeg | runtime/dev/media | Đã có |
| Faster-Whisper, PySceneDetect, OpenCV | transcript/scene/vision local | Đã có trong DirectorAI venv |
| Chrome + Playwright MCP | web DOM automation | Codex đã cấu hình |
| Codex Desktop/CLI/IDE | orchestrator/dev | Đã có |
| Claude Desktop | orchestrator thứ hai | Đã cài và có local read-only MCP config/backup; host E2E tạm hoãn theo Codex-first |

## 3. Cài trong A1

| Công cụ | Mức | Lý do | Acceptance |
|---|---|---|---|
| Accessibility Insights for Windows | Đã cài `1.1.2924.1` | xem UIA tree, role/name/AutomationId/pattern | Premiere/Calculator read-only đạt; còn File Dialog/Claude |
| Codex Computer Use plugin | Đã cài `26.721.41059`; sandbox write có điều kiện | quan sát/điều khiển GUI không có API | một-display Calculator PASS 5/5; hai-display và Premiere production vẫn khóa theo I-013 |
| Bộ `machine-doctor` nội bộ | Bắt buộc xây | kiểm tra version/port/process/GPU/path/MCP/UIA | JSON report + exit code ổn định |
| Screenshot/record evidence helper | Đã xây `window-evidence.ps1` | bằng chứng trước/sau và debug UI | PrintWindow + unique target + SHA-256 + fail-closed redaction PASS |
| pywinauto UIA | Đã cài cô lập `0.6.9` | backend semantic-control read-only được chọn sau bake-off | Calculator/Premiere 3/3 vòng, native dialog PASS; wheelhouse có SHA-256 |
| MCP Python SDK | Đã cài cô lập `2.0.0` | bọc semantic-control thành STDIO dùng chung | 7/7 tests + real subprocess smoke PASS; 33-wheel offline bundle |

Accessibility Insights có Live Inspect và hiển thị UIA properties/control patterns; đây là công cụ chẩn đoán, không phải engine production. Computer Use trên Windows chiếm active foreground, nên chỉ là fallback có giám sát.

## 4. Xây trong A2

| Thành phần | Hướng triển khai |
|---|---|
| `directorai-mcp` | 9 tool Codex read-only D-live đã PASS; inventory summary/pagination; write tools chỉ mở sau approval/checkpoint/read-back |
| `semantic-control` | enumerate window/control tree, find by process/role/name/AutomationId, Invoke/Value/Selection/Toggle, focus và screenshot |
| Claude Desktop extension | đóng gói local MCP thành `.mcpb`; config nhạy cảm dùng secure storage, không ghi key trong manifest/log |
| Codex integration | MCP/project config hoặc plugin; critical rules trong server `instructions` và `AGENTS.md` |

Backend UIA cho A2 đã chọn **pywinauto UIA** sau bake-off. Nó thấy đủ selector Calculator, Premiere và native dialog; .NET UIA thuần được giữ làm probe zero-dependency nhưng thiếu Premiere `MenuBar`. FlaUI chưa cài vì máy không có .NET SDK và chưa có khoảng trống độ phủ chứng minh cần thêm một stack automation. Chỉ đánh giá lại FlaUI nếu pywinauto không cung cấp pattern bắt buộc.

## 5. Chưa cài mặc định

| Công cụ | Quyết định |
|---|---|
| AutoHotkey | chỉ rescue/shortcut; không dùng làm control plane |
| WinAppDriver/Appium | chỉ khi cần WebDriver ecosystem/test suite; không cần cho MVP đầu |
| Tesseract OCR | chỉ cài nếu UIA/DOM/Computer Use không đọc được text cần thiết |
| Selenium | không cài; Playwright/Chrome control đã đủ web path |
| Power Automate Desktop | không cài trừ khi có workflow nghiệp vụ riêng chứng minh lợi ích |

## 6. Thứ tự cài

1. Snapshot/checkpoint A0.
2. Accessibility Insights.
3. Bật và test Codex Computer Use với allow-list hẹp.
4. Xây `machine-doctor` và evidence helper.
5. Bake-off UIA backend — PASS; pywinauto UIA được chọn, .NET UIA là diagnostic fallback.
6. Xây MCP read-only, cài cho Codex, new-session 9-tool D-live E2E — PASS.
7. Máy dev: Claude local MCP config đã cài có backup; fleet `.mcpb` hoãn đến binary self-contained A9.
8. Chỉ sau E2E read-only mới mở write tools.
