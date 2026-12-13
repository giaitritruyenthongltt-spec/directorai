# BÁO CÁO PREFLIGHT READ-ONLY — SEQUENCE 13

> **HISTORICAL EVIDENCE — KHÔNG DÙNG LÀM BASELINE.** Theo D-030, `Sequence 13` đã retire sau nhiều vòng mutation/biến dạng. Mọi R&D mới dùng clean baseline I-021 hoặc project mới.

## 1. Kết luận gate

- Trạng thái: **PASS để sang Media Pass A (phân tích hình/âm thanh), chưa PASS để ghi timeline**.
- Toàn bộ preflight dùng RPC đọc dữ liệu và `ffprobe`; không gọi lệnh cắt, di chuyển, đổi màu, trim, tạo marker hoặc đưa clip lên V2.
- Semantic fingerprint đầu/cuối cùng trùng nhau:
  `6cd82e22453dbb67a62b1213768611487a51d303ebf89e552b2ded1061b16cc8`.
- Quy ước đã khóa: clip AI luôn đặt trên **V2**; sequence hiện tại chưa có clip V2.

## 2. Handshake thực tế

| Thành phần | Kết quả |
|---|---|
| Premiere Pro | 26.0.0 |
| DirectorAI UXP | `uxp-8.1.0-local`, bundle build 25 |
| DirectorAI WebSocket | `127.0.0.1:7778` — hoạt động |
| DirectorAI sidecar | `127.0.0.1:8000/health` — OK, version 0.1.0 |
| LTT AI Studio | `127.0.0.1:8100` — đang chạy |
| Project | `Anh Thang 2026.prproj` |
| Active sequence | `Sequence 13` |

## 3. Inventory timeline

- Sequence ID: `80a4c9d6-10cf-4cd3-969d-375bcc551b37`.
- Thời lượng: 428.0609666667 giây, tương đương đúng 12.829 frame ở 30000/1001.
- Tổng TrackItem: 243, gồm 120 video và 123 audio; không có clip bị disable.
- Marker: 0.

| Track | Nội dung | Số clip | Coverage | Gap/overlap nội bộ |
|---|---|---:|---:|---:|
| V1 | video gốc đã cắt mảnh | 120 | 428.0276 s | 0 / 0 |
| V2 | track AI quy ước | 0 | — | — |
| A1 | audio đi kèm video gốc | 120 | 428.0276 s | 0 / 0 |
| A2 | `voice.wav` | 1 | 428.06097 s | 0 / 0 |
| A3 | `sfx.wav` | 1 | 428.06097 s | 0 / 0 |
| A4 | `music.wav` | 1 | 428.06097 s | 0 / 0 |

V1 và A1 kết thúc sớm hơn sequence đúng 0.0333667 giây, tức **1 frame ở 29.97 fps**. Đây là tail gap, không phải gap giữa các mảnh.

## 4. Nhãn nội dung hiện có

| Nhãn | Số mảnh |
|---|---:|
| bắn nhau | 38 |
| diễn / tĩnh | 28 |
| hành động / di chuyển | 23 |
| giới thiệu vũ khí | 13 |
| hài | 11 |
| cận chiến | 4 |
| nổ / cao trào | 3 |

Tổng cộng 120/120 mảnh V1 đã có nhãn trong tên clip.

## 5. Catalog media

| Source | Thông số chính |
|---|---|
| Video gốc MP4 | H.264 High, 1920×1080, yuv420p, BT.709, 30000/1001 fps; video stream 428.0276 s |
| Audio trong MP4 | AAC-LC, stereo, 44.1 kHz |
| `voice.wav` | PCM 16-bit, stereo, 48 kHz, 428.0831 s |
| `sfx.wav` | PCM 16-bit, stereo, 48 kHz, 428.0831 s |
| `music.wav` | PCM 16-bit, stereo, 48 kHz, 428.0831 s |

Media thật đang nằm cùng thư mục với project. Metadata `.prproj` vẫn giữ đường dẫn cũ tại `D:\xuat\360\Copied_Anh Thang 2026`; pipeline đã remap theo basename và xác minh từng file bằng `ffprobe`.

## 6. Cảnh báo phải khóa trước khi ghi timeline

1. Adapter hiện báo frame rate sequence là 30/1, nhưng source và toàn bộ biên thời gian xác nhận timebase thật là **30000/1001**. Mọi thao tác frame-accurate phải dùng `TickTime`/30000/1001, không dùng số giây làm tròn.
2. `tracks.list` trả mảng rỗng trên tổ hợp Premiere 26.0 + UXP hiện tại. Preflight đang suy track từ synthetic TrackItem ID; cần bổ sung adapter đọc track chuẩn trước khi mutation.
3. Premiere 26.0 thiếu các API TrackItem color-label đã probe (`createSetColorLabelAction`, `getColorLabelIndex`) và thiếu `sequence.createEmptySelection`. Không được dùng nhánh đổi màu/xóa selection thiết kế cho 26.3.
4. Tên clip từ UXP có dấu hiệu mojibake ở lớp transport; pipeline phải chuẩn hóa UTF-8 trước khi đưa nhãn vào prompt, báo cáo hoặc tên asset.
5. Đường dẫn source phải dùng thứ tự: path live hợp lệ → thư mục project theo basename → media-root được cấp → dừng và báo; không được âm thầm chọn file trùng tên.

## 7. Media Pass A được phép làm gì

- Trích contact sheet/keyframe có kiểm soát từ source, không render lại toàn bộ.
- Phân tích voice/SFX/music độc lập; đo loudness, silence, peak và tạo transcript có timecode.
- Ghép kết quả vào 120 mảnh V1 theo TickTime; tạo bảng `KEEP / REVIEW / REPLACE_AI` dưới dạng dữ liệu ngoài Premiere.
- Đối chiếu Bible Nerf và lập shot-level edit plan.
- Chưa di chuyển clip sang V2, chưa cắt/trim/speed, chưa nhập media AI cho tới khi edit plan được duyệt.

## 8. Artifact

- Bản chụp cuối: `workspace/jobs/20260804_sequence13_preflight/inventory_05_final.json`.
- Báo cáo máy đọc: `workspace/jobs/20260804_sequence13_preflight/preflight_report.json`.
- Báo cáo nhanh: `workspace/jobs/20260804_sequence13_preflight/PRE_FLIGHT_READ_ONLY.md`.
- Công cụ tái chạy: `C:\DirectorAI\tools\readonly-sequence-inventory.mjs` và `C:\DirectorAI\tools\build-readonly-preflight.mjs`.
