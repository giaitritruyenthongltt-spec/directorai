# HỆ ĐIỀU HÀNH BIÊN TẬP VIDEO AI — KIẾN TRÚC VÀ HIỆN TRẠNG

Phiên bản: 0.1-draft  
Ngày kiểm kê: 2026-08-04  
Phạm vi: Codex/Claude Desktop điều khiển Premiere Pro và chuỗi công cụ AI trên máy Windows.

> Cập nhật 2026-08-04: bảng hiện trạng bên dưới là snapshot đầu kỳ. DirectorAI hiện đã handshake với Premiere/project thật và preflight `Sequence 13` PASS read-only. Trạng thái R&D hiện hành, nguồn sửa code và roadmap A0–A9 nằm tại `VAN_HANH/HE_THONG_RND/README.md` và `PROGRESS.md`.

> Trạng thái chuẩn 2026-08-05 nằm tại `00_SO_TAY_TONG_HOP_HE_THONG.md`. `Sequence 13` đã retire khỏi baseline; clean baseline I-021 và HEAD DirectorAI `9dfddca` là môi trường kiểm thử hiện hành.

## 1. Mục tiêu đã khóa

Xây một hệ thống trong đó trợ lý AI có thể:

1. Đọc và hiểu project, sequence, timeline, hình ảnh, âm thanh, lời nói và ngữ cảnh video.
2. Đối chiếu video với bộ luật chất lượng Nerf Tactical.
3. Đề xuất kế hoạch sửa theo cảnh/đoạn/frame trước khi ghi vào Premiere.
4. Đưa các đoạn cần tái tạo bằng AI lên V2, lấy frame/tài sản tham chiếu, tạo prompt và gọi công cụ sinh ảnh/video.
5. Kiểm định video AI so với prompt, chỉ nhận bản đạt chuẩn.
6. Lắp ráp, cắt lỗi, cân âm thanh/màu/hiệu ứng, kiểm tra lại và lưu project.
7. Điều khiển bằng giao diện có ngữ nghĩa/API, không dựa vào tọa độ chuột cố định.

## 2. Nguyên tắc kiến trúc điều khiển

Thứ tự ưu tiên bắt buộc:

1. **API/MCP/CLI có cấu trúc**: dùng khi công cụ có API hoặc lệnh dòng lệnh.
2. **Premiere UXP + DirectorAI RPC**: kênh chính để đọc/ghi timeline theo clip, track, timecode và frame.
3. **DOM/Accessibility/UI Automation**: dùng selector, role, label, control tree; áp dụng cho web/app chưa có API.
4. **Phím tắt có trạng thái xác minh**: chỉ dùng khi không có giao diện ngữ nghĩa tốt hơn.
5. **Tọa độ chuột**: không thuộc đường vận hành chuẩn; chỉ là biện pháp cứu hộ có giám sát và phải xác minh ảnh trước/sau.

Không một thao tác nào được coi là thành công chỉ vì tool trả `success`. Phải đọc-ngược trạng thái đích để xác minh.

## 3. Kiến trúc đề xuất

```text
Người vận hành
  -> Codex hoặc Claude Desktop (Orchestrator)
     -> Job Manager + State Machine + Audit Log
        -> Knowledge/Rules: Bible + prompt master + QA scripts + project brief
        -> Media Intelligence: ffprobe/ffmpeg + transcript + scene/shot/audio/vision
        -> Premiere Control: DirectorAI server :7778 -> UXP panel -> Premiere
        -> AI Studio: LTT AI Studio -> image/prompt/Seedance/upscale
        -> Artifact Store: frame, prompt, ảnh, video, báo cáo, manifest
        -> Verification: timeline read-back + media QC + Bible scoring
```

Codex và Claude dùng chung một giao thức job, cùng tài liệu và cùng trạng thái. Không để hai agent cùng ghi một sequence trong cùng thời điểm. Job Manager phải cấp khóa ghi `project/sequence` cho đúng một tác nhân.

### Phân tách DirectorAI trên máy DEV

- `D:\DirectorAI-Next\DirectorAI-Next` là source-of-truth đồng thời là runtime audit DEV: server, sidecar và UXP manifest đều phải chạy từ D.
- `C:\DirectorAI` là runtime release/canary, không dùng để chứng minh mã nguồn D đã PASS và không sửa code trực tiếp.
- `_control.status` phải trả fingerprint `dev-d` khớp Git HEAD trước khi tạo evidence; `PHAT-HANH.bat` từ chối đóng gói nếu evidence thiếu, hết hạn hoặc sai commit.
- Quy trình chi tiết: `VAN_HANH/06_QUY_TRINH_DEV_AUDIT_RELEASE_DIRECTORAI.md`.

## 4. Hiện trạng máy đã kiểm tra

| Hạng mục | Kết quả | Đánh giá |
|---|---|---|
| Windows | Windows 11 Pro build 22631 | Đạt |
| CPU/RAM | Intel i7-9700K, 8C/8T, 31.9 GB RAM | Đủ cho orchestration và dựng; ML nặng cần quản trị hàng đợi |
| GPU | NVIDIA GTX 1660 SUPER | Dùng được CUDA/Vulkan; VRAM hạn chế, cần tile/chunk/preflight |
| Dung lượng trống | C: 133.2 GB; D: 211.5 GB | Có thể đặt runtime/data ở D; cần quota temp |
| Premiere | Adobe Premiere Pro 2026 v26.0, đang chạy | Đạt nền tảng |
| UXP Developer Tools | 2.2.1 | Đã cài |
| Beauty Box | 4.0.12 | Đã cài |
| Node/Python/Git/ffmpeg | Có | Đạt; DirectorAI dùng Python 3.11 riêng |
| DirectorAI server | Port 7778 đang nghe | Dịch vụ chạy |
| DirectorAI sidecar | Port 8000, `/health` OK | Dịch vụ chạy; `/health/full` chưa tồn tại |
| Kết nối Premiere thật | Probe trả `Sample Sequence`, 0 clip | **FAIL: đang dùng mock/fallback, chưa điều khiển project thật** |
| `_debug.hostInfo` | `Unknown RPC method` | Có dấu hiệu bundle/server lệch phiên bản hoặc panel chưa đúng build |
| Claude Desktop MCP | Cấu hình local read-only đã có backup | Host E2E/điều phối Claude tạm hoãn theo Codex-first |
| LTT AI Studio | Đã cài tại `D:\AUTO DUNG PRE\apps\LTT-AI-Studio`, port 8100 | PASS `/health`, đang chạy local-only |

### Kết luận cổng kết nối

Chưa được phép chạy mutation trên Premiere cho đến khi tất cả điều kiện sau PASS:

- UXP panel đăng ký thật với server.
- Read-only probe trả đúng tên sequence đang mở, không phải `Sample Sequence`.
- Số clip/track đọc lại khớp giao diện Premiere.
- Host/build fingerprint khớp server-panel.
- `REQUIRE_PANEL_FOR_MUTATION=true` để cấm ghi giả lên MockAdapter.
- Tạo checkpoint và thử một mutation nhỏ trên sequence bản sao; đọc-ngược xác minh rồi undo.

### Cập nhật kiểm định hiện hành — commit `9dfddca`

- Server/sidecar/UXP đều chạy trực tiếp từ source D với fingerprint `dev-d/9dfddca`; full audit đúng Git HEAD PASS.
- Premiere thật đọc clean baseline GUID `49c4e6fb…`: 6 track, 2 clip, 0 marker; compatibility gap=0 và Unicode round-trip PASS.
- Reversible mutation-on-copy PASS: clone cô lập, checkpoint audit, rename/read-back, inverse rollback, source fingerprint invariant và exact-clone cleanup.
- Native Premiere Undo trên clone đã PASS; checkpoint JSON vẫn chỉ là audit metadata, không phải restore engine.
- Reinsert V2 observable PASS 2/2 với 8 biên A/V lệch 0 frame; footer panel hiển thị GUID/fingerprint và chống stale response.
- Production write vẫn **LOCKED**; chỉ DEV sandbox trên clone được phép theo runner hai lớp xác nhận.
- Evidence hiện hành: `workspace/rnd/I-023-directorai-panel-active-context/directorai-dev-audit-pass.json`, I-022 restart và I-021 Reinsert V2.

## 5. Tài nguyên LTT AI Studio đã kiểm kê

Bộ cài: `D:\AUTO DUNG PRE\LTT-AI-Studio-Setup`.

Ranh giới vận hành đã khóa: LTT là **headless tool provider**. Codex lấy manifest/capability, gọi API module, poll job và thu artifact/log/cost; UI chỉ phục vụ cấu hình/quan sát/cứu hộ. Không điều khiển toàn bộ bot để gọi một capability đã có endpoint. Catalog chuẩn nằm tại `VAN_HANH/HE_THONG_RND/A4_LTT_STUDIO_MVP/LTT_HEADLESS_TOOL_CATALOG.md`.

Module có manifest:

| Nhóm | Module | Công dụng |
|---|---|---|
| Trợ lý | Codex Studio | Chat/điều phối Codex |
| Prompt | Seedance Prompt Studio | Xây prompt/kịch bản cảnh Seedance |
| Video AI | Seedance Video | Sinh video Seedance |
| Video AI | Gemini Video | Text-to-video và image-to-video |
| Ảnh AI | Gemini Image | Sinh ảnh qua Gemini API |
| Ảnh AI | Whisk/Nano Image | Text-to-image, style transfer, inpaint, batch |
| API chat | Gemini API Chat | Chat nhiều lượt qua API pool |
| Dịch vụ AI | PLENX | Tích hợp API developer PLENX |
| Hậu kỳ | Video Upscale | Real-ESRGAN NCNN-Vulkan, nâng tới 1080p |
| Hậu kỳ | Cut Clip Short | Phân tích và tạo clip ngắn bằng AI |
| Hậu kỳ | Concat PRO | Ghép video theo FAST/SAFE/ULTRA-SAFE |
| Hậu kỳ | Video Chain | Chuỗi T2V/I2V và ghép video bằng ffmpeg |
| Phụ đề | Auto Sub Video | Transcript, SRT/ASS và burn subtitle |
| Nội dung | YouTube Script Generator | Sinh kịch bản YouTube có cấu trúc |
| Thumbnail | Thumbnail API | Tạo thumbnail bằng Gemini Image API |

Lưu ý contract: route `ltt-tools/scene-extract` chỉ trích record theo `scene_id` từ JSONL/JSON/text, không phải scene detection video và không thay công cụ cắt scene của DirectorAI/Premiere.

Bộ cài đã hỗ trợ tham số thư mục đích. Ngày 2026-08-04 đã cài đủ bốn tầng vào `D:\AUTO DUNG PRE\apps\LTT-AI-Studio`, dùng port 8100 để không xung đột DirectorAI sidecar ở port 8000. LAN và autostart đang tắt.

Post-install verify đã PASS: ffmpeg/ffprobe, 3 model upscale + Vulkan, Codex CLI, 15 gói import, giải mã API key, `/health`, web UI và bốn route module chính. Máy có biến môi trường toàn cục `DEBUG=release` làm Pydantic boolean từ chối; launcher, installer và verify đã được sửa để đặt `DEBUG=false` cho riêng tiến trình LTT.

Đề xuất layout sau khi duyệt:

```text
D:\AUTO DUNG PRE\
  apps\LTT-AI-Studio\       # mã chạy + venv + vendor
  apps\DirectorAI\          # chỉ chuyển khi đã có kế hoạch build/relink
  workspace\                # job, manifests, báo cáo
  projects\<PROJECT_ID>\    # tài sản theo dự án
  cache\                     # cache có thể tái tạo
  temp\                      # temp có quota và dọn theo job
  VAN_HANH\                  # tài liệu này
```

**Cảnh báo bảo mật:** bộ cài LTT hiện chứa thư mục `secrets` và tài liệu của chính bộ cài nói đây là khóa/cookie/token thật. Không đưa thư mục này lên cloud, Git hoặc báo cáo. Trước khi triển khai nhiều máy phải tách secrets khỏi bộ cài, dùng kho bí mật theo từng máy và lập quy trình xoay khóa. Chưa xóa hay di chuyển dữ liệu này trong đợt kiểm kê.

## 6. Năng lực DirectorAI và mức sẵn sàng

| Năng lực | Mức hiện tại theo audit nội bộ | Quy tắc dùng |
|---|---:|---|
| FilmTab dài: preview/approve/checkpoint | 8.0/10 | Ưu tiên cho quy trình có phê duyệt |
| Phân tích chất lượng read-only | 8.0/10 | Dùng được; báo cáo phải có timestamp để tránh ghi đè |
| Cắt cảnh SED | 7.5/10 | Chỉ sau checkpoint; xác minh before/after |
| Recut/cắt gọn | 7.5/10 | Dùng theo ID cache, kiểm tra hiệu năng timeline dài |
| Cân màu | 7.5/10 | Đọc-ngược Lumetri; tăng số frame mẫu theo thời lượng |
| Transition | 8.5/10 | Năng lực chín nhất; vẫn kiểm tra media handle |
| Làm mịn da | 7.0/10 | Beauty Box đã có; vẫn phải probe effect và đọc-ngược param |
| Upscale | 6.5/10 | Preflight Vulkan/đĩa/VRAM, chạy chunk, không tin chỉ file-exists |
| Dựng thô | 5.0/10 | Chưa dùng tự động trên sequence thật trước khi sửa segment-key/frame-exact |
| Đổi tên + màu clip | 4.5/10 | Chưa dùng production trước colorProbe + fail-loud + verify toàn bộ |
| Đổ look | 5.0/10 | Không dùng đường cũ; phải tách Lumetri slot correct/look |
| DirectorTab execute | 4.0/10 | Chỉ dùng plan; chưa cho execute trực tiếp |
| Context/search | 7.0/10 | Cần sửa ingest/search index thống nhất |

Các năng lực ngữ cảnh trong sidecar đã có mã cho: transcript, beat, scene/shot, quality, dead-air, audio analysis/separation, face detection, color analysis, semantic scene, clip understanding, edit plan, editorial order, reframe, cluster, assemble và upscale.

## 7. Bộ luật Nerf đã trích xuất

Nguồn chuẩn chính: `BIBLE.md`, `KHUNG_PROMPT_MASTER_v1.md` và các tài liệu QA trong kho Nerf.

Ba tầng nghiệm thu bắt buộc:

1. **Định lượng:** cấu trúc, beat, màu yếu tố, retention, asset/location, prompt và hygiene.
2. **Đối soát khung:** so 8 trục giữa các tập để tránh clone-template.
3. **Đọc tay/AI có lý luận:** cold open, cliffhanger/kết, nhịp, logic hành động và chất lượng hình ảnh thực tế.

Ngưỡng vận hành ban đầu cho video sửa lại:

- Hook rõ trong 0–15 giây; không vùng chết quá 60 giây.
- Nhịp dao động, có van xả sau đoạn căng; đỉnh lớn nằm trong khoảng 40% cuối.
- Hài/hành động định hướng 30/70; advertiser-friendly, không máu me, không bắn cận mặt.
- Mỗi đoạn AI có prompt đủ subject, camera, motion, lighting/mood, style và ràng buộc an toàn.
- Tài sản/bối cảnh phải khớp kho thật; không re-skin nửa vời.
- Mỗi cảnh phải có mục tiêu riêng, action/impact cụ thể, không dùng mô tả generic.
- Nếu áp bar “viral-grade”: retention mục tiêu >=90, cận chiến và gag thể chất đủ mật độ theo Bible.

## 8. Quy tắc quyền hạn

Người dùng cho phép toàn quyền vận hành máy, nhưng quyền đó được biểu diễn thành policy rõ ràng thay vì tắt mù mọi lớp bảo vệ:

- **Tự động:** đọc hệ thống, phân tích media, tạo file trong workspace, gọi AI theo ngân sách đã duyệt, thao tác Premiere trên sequence bản sao/đúng job, lưu và đọc-ngược xác minh.
- **Có checkpoint bắt buộc:** mọi batch mutation timeline, relink, overwrite source, thay đổi color/effect hàng loạt.
- **Chặn và hỏi:** xóa dữ liệu gốc, ghi đè project duy nhất, xuất bản/upload/gửi ra ngoài, mua dịch vụ, xoay/xóa secrets, thay firewall/LAN diện rộng.
- **Cấm:** chạy mutation khi đang ở MockAdapter; chạy hai agent ghi cùng sequence; coi nút “done” là bằng chứng; lưu khóa vào log/prompt/tài liệu.
