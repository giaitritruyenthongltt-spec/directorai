# NHẬT KÝ CÀI ĐẶT LTT AI STUDIO — 2026-08-04

## Cấu hình đã chọn

- Nguồn: `D:\AUTO DUNG PRE\LTT-AI-Studio-Setup`.
- Đích: `D:\AUTO DUNG PRE\apps\LTT-AI-Studio`.
- Port: 8100, chỉ localhost.
- Module: đủ tầng 1, 2, 3, 4.
- LAN firewall: không mở.
- Autostart: tắt.
- Secrets nguồn: giữ nguyên bằng `-KeepSecrets`; chưa tách/xoay khóa.

## Kết quả

- Python 3.11 riêng đã được cài.
- Venv và toàn bộ thư viện đã cài; kích thước khoảng 2.17 GB.
- ffmpeg/ffprobe, engine Real-ESRGAN, model AI và Codex CLI hoạt động.
- 15 gói kiểm tra import PASS; 6/6 khóa API kiểm tra giải mã PASS.
- Shortcut Desktop và Start Menu đã tạo.
- Web UI: `http://localhost:8100`.
- Health: HTTP 200, LTT AI Studio 5.1.0, không subsystem degraded.
- Route Seedance Video, Video Upscale, Codex và CUT CLIP SHORT phản hồi 401 khi chưa đăng nhập, chứng minh route sống và có bảo vệ.
- Server hiện đang chạy trên port 8100.

## Lỗi đã xử lý

Máy có biến môi trường toàn cục `DEBUG=release`; cấu hình LTT yêu cầu boolean nên server thoát với `ValidationError`. Đã đặt `DEBUG=false` trong:

- Launcher của bản cài `run.bat`.
- Template launcher trong `setup/install.ps1`.
- Bước kiểm tra trong `setup/verify.ps1`.

Sau sửa, toàn bộ verify PASS.

## Việc còn lại

- Đăng nhập web và kiểm tra tài khoản/cookie còn hạn.
- Thực hiện pha riêng để tách secrets khỏi bộ cài và xoay khóa nếu nhân bản nhiều máy.
- Q38–Q40 chưa khóa.
- DirectorAI UXP đã kết nối project/sequence thật và preflight read-only PASS. Claude Desktop MCP vẫn chưa được cài; chưa mutation timeline Premiere.
