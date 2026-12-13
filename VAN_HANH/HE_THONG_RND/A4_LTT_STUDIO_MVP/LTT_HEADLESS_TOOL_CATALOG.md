# LTT AI STUDIO — HEADLESS TOOL CATALOG CHO PIPELINE

Phiên bản: 0.5  
Nguồn kiểm chứng: `D:\AUTO DUNG PRE\apps\LTT-AI-Studio`  
Phạm vi: những capability được lấy ra để Codex điều phối pipeline; không mô tả LTT như một bot UI nguyên khối.

## 1. Quyết định kiến trúc

LTT AI Studio là một **tool provider chạy nền**. Giao diện LTT là lớp thao tác/quan sát cho người dùng, không phải control plane bắt buộc của pipeline.

```text
Codex Orchestrator
  -> LTT headless adapter
      -> local HTTP API + scoped service token
      -> submit job / poll hoặc SSE / cancel
      -> artifact path hoặc download URL / cost / error taxonomy
  -> media validator: exists + hash + ffprobe + frame/audio QC
  -> job manifest
  -> DirectorAI/Premiere assembly
```

Thứ tự điều khiển bắt buộc:

1. HTTP API/contract ổn định của LTT.
2. Adapter/CLI mỏng bọc API và chuẩn hóa lỗi.
3. Đọc store/log chỉ cho chẩn đoán read-only, không coi là public contract.
4. UI LTT chỉ để cấu hình ban đầu, quan sát hoặc cứu hộ.
5. Không dùng tọa độ chuột và không điều khiển toàn bộ menu/tab để gọi một endpoint đã có.

Không import trực tiếp service/store nội bộ của LTT vào orchestrator production. Source nội bộ được phép dùng trong unit/integration test; production phải qua adapter có schema version để LTT có thể nâng cấp mà không kéo hỏng pipeline.

## 2. Contract chung cho một tool run

Mỗi lần gọi phải tạo một record `tool_run` trước khi submit:

```json
{
  "run_id": "stable-uuid",
  "job_id": "JOB_ID cua pipeline",
  "segment_id": "SEGMENT_ID neu co",
  "tool_id": "seedance_video",
  "tool_version": "0.1.0",
  "endpoint": "/api/seedance-video/generate",
  "request_hash": "sha256-canonical-request",
  "remote_job_id": null,
  "state": "PLANNED",
  "attempt": 1,
  "timeout_s": 600,
  "max_attempts": 2,
  "artifact_ids": [],
  "cost": null,
  "error_code": null
}
```

State chuẩn của adapter:

```text
PLANNED -> PREFLIGHT_PASS -> SUBMITTED -> RUNNING
        -> SUCCEEDED -> ARTIFACT_VALIDATED -> ACCEPTED
        -> FAILED_RETRYABLE -> RETRYING
        -> FAILED_TERMINAL | CANCELLED | NEEDS_REVIEW
```

Quy tắc gọi nền:

- Base URL phải lấy từ cấu hình runtime; máy DEV hiện dùng cổng riêng và bộ cài có thể dùng cổng khác. Không hard-code cổng trong pipeline.
- `GET /health` chỉ xác nhận process; phải gọi thêm status/capability của module sắp dùng.
- Auth orchestrator dùng header `X-LTT-Service-Token`; server chỉ lưu SHA-256 và ánh xạ token vào user active/approved. Mỗi request phải khớp đồng thời method, path và operation được cấp; bearer UI và service token không được gửi cùng lúc.
- Contract máy–máy hiện là `2026-08-05.5`, gồm 37 operation và được discover qua `/api/headless/whoami` và `/api/headless/capabilities`. `codex.generate` cần `--allow-ai`; `gemini.generate` là paid-provider cần `--allow-cost` và ghi cost ledger sau success. Token thô chỉ nằm trong file cục bộ đã ignore, bỏ ACL inheritance và chỉ cấp current identity/SYSTEM/Administrators; không ghi vào manifest/log/evidence.
- Adapter chuẩn là `tools/ltt_headless.py`. `doctor/capabilities/estimate/status/cancel/reconcile/artifact/sync/watch` chạy theo capability server; `paid_provider` cần `--allow-cost`, `local_compute` cần `--allow-compute`.
- Mọi `submit` bắt buộc truyền `--ledger-file`. Ledger canonicalize request hash, ghi `SUBMITTING` trước mạng và giữ `UNKNOWN` khi không biết provider đã nhận hay chưa; các state active/unknown chặn submit trùng cho tới khi đối soát.
- Artifact video local phải qua `tools/ltt_artifact_validator.py`: non-empty + SHA-256 + ffprobe + video stream và các expectation duration/resolution/audio. PASS kỹ thuật chưa đồng nghĩa PASS nội dung/continuity.
- Ghi `request_hash` trước submit và gửi chính hash đó làm `Idempotency-Key` cho Seedance Video/PLENX. Server lưu key bền vững theo owner; cùng key/cùng payload trả job cũ, cùng key/khác payload trả 409. Khi transport mơ hồ, dùng `reconcile`, không submit lại.
- Sau trạng thái `done`, gọi `artifact.resolve`; resolver chỉ chấp nhận artifact của đúng owner, nằm trong output root, tồn tại/non-empty và trả SHA-256 + probe verdict. `ARTIFACT_VALIDATED` mới đi tiếp; `NEEDS_REVIEW` không được tự lắp Premiere.
- Poll có backoff và deadline; ưu tiên SSE nếu endpoint đã có. Không poll vô hạn.
- Seedance/PLENX state phải đọc qua service-only `run.resolve` và map vào taxonomy version `2026-08-05.1`; dùng `sync` cho một lần read-back hoặc `watch` với deadline hữu hạn. Hết deadline là `UNKNOWN`, không phải failure chắc chắn và không cho phép resubmit mù.
- Không coi HTTP 2xx hoặc `status=done` là đủ. Artifact phải tồn tại, hash được, ffprobe đọc được và khớp duration/resolution/audio contract.
- Sau technical artifact gate, chạy `workspace/media_qc/semantic_video_qc.py`: `prepare` tạo rational frame evidence; reviewer điền 5 trục theo rule pack; `evaluate` trả ACCEPT/TRIM/REGEN/REJECT/NEEDS_REVIEW. Chỉ ACCEPT/TRIM có usable range rõ mới sang DirectorAI/Premiere V2.
- Không ghi đè artifact cũ. Mỗi attempt có lineage riêng.
- Lỗi provider phải map về `retryable`, `terminal`, `needs_review`; không lặp run mù.

## 3. Catalog công cụ dùng cho pipeline

### P0 — Seedance Prompt Studio (`seedance`, v4.0.0)

- Vai trò: quản lý brief, asset, prompt library, AI Director, storyboard và prompt nhiều cảnh.
- Base prefix: `/api/seedance`.
- Luồng nền chính:
  - `/director/preflight`, `/director/bundle`: chuẩn hóa context và build bundle; bundle không gọi LLM.
  - `/director/generate` hoặc `/director/generate-stream`: tạo prompt bằng AI Director.
  - `/storyboards`: tạo storyboard; `/{id}/breakdown`, `/{id}/preview`, `/{id}/generate`, `/{id}/status`, `/{id}/stream`.
  - `/image-gen/upload-reference`, `/image-gen/generate`, `/image-gen/jobs/{id}`, `/image-gen/jobs/{id}/stream`.
- Input pipeline: brief, story hiện tại, target scene/duration, asset references, style/continuity constraints.
- Output: prompt text/JSON, composite storyboard, ảnh WebP/ảnh tham chiếu và cost metadata.
- Cách dùng: G6 chuẩn bị asset/prompt. Không dùng UI để copy/paste prompt nếu API đã trả JSON.
- Gate: prompt phải lưu hash, taxonomy/rule-pack version và liên kết refs. Preview trước generate trả phí.

### P0 — Image generation

Ba provider được tách theo mục đích, không gọi đồng thời mặc định:

| Tool | Endpoint chính | Dùng khi | Artifact |
|---|---|---|---|
| Seedance Image Gen | `/api/seedance/image-gen/*` | cần template, composite character/prop/background và version/retry | image files + job/version metadata |
| Gemini Image | `POST /api/images/generate` | batch ảnh đơn giản theo prompt; ratio 16:9, 9:16, 1:1, 4:3, 3:4 | job IDs → image/png |
| Whisk/Nano | `/api/whisk/text-to-image`, `/style-transfer`, `/inpaint`, `/batch` | style transfer/inpaint hoặc workflow cookie đặc thù | image/png hoặc jpeg |

Gate chung: kiểm kích thước, alpha nếu yêu cầu, tỷ lệ khung, hash, content/safety, identity/prop/background consistency. Không chọn provider chỉ vì tab đang mở.

### P0 — Seedance Video (`seedance_video`, v0.1.0)

- Base prefix: `/api/seedance-video`.
- Đây là API BytePlus ModelArk, không cần browser.
- Preflight: `GET /models`, `POST /estimate`, kiểm pool/quota/capability liên quan.
- Reference: `POST /references`; request generation chỉ giữ `ref_id` owner-scoped hoặc URL công khai, không tin client-supplied local path.
- Submit: `POST /generate`.
- Theo dõi: `GET /jobs/{job_id}`; hủy `/jobs/{job_id}/cancel`; rerun `/jobs/{job_id}/rerun`.
- Input chuẩn: model, prompt, `text_to_video|image_to_video`, refs image/video/audio, duration, resolution, aspect, generate_audio, seed.
- State nội bộ có thể gồm `queued|submitting|auto_asset|polling|downloading|done|error|cancelled|needs_review`; adapter chỉ chuyển `done` sang validate artifact.
- Manifest hiện ghi chỉ `seedance-2.0-mini` là model active trên account. Pipeline luôn đọc `/models`; không giả định Fast/Standard đã kích hoạt.
- Dùng tại G7 để sinh shot AI. Sau `done`, tải/resolve artifact, chạy ffprobe và chuyển G8 QC; không đưa thẳng vào Premiere.

### P0/P1 fallback — PLENX (`plenx`, v0.1.0)

- Base prefix: `/api/plenx`; API provider, không cần browser.
- Contract gần tương thích Seedance Video: `/models`, `/health`, `/estimate`, `/references`, `/generate`, `/jobs/{id}`, cancel/rerun.
- Hỗ trợ Seedance/Kling theo catalog động; tier `business` ổn định hơn, `cheap` có thể fallback sang business. Phải lưu cả `server` được chọn và `server_used` thực tế.
- Dùng khi engine chính không phù hợp/không khả dụng hoặc cần phép thử so sánh đã được budget cho phép. Không tự submit song song với Seedance Video nếu plan chỉ yêu cầu một output.
- Gate artifact/QC giống Seedance Video; cost/credits và fallback phải vào manifest.

### P0 — Video Upscale (`video_upscale`, v1.0.0)

- Base prefix: `/api/video-upscale`; engine offline Real-ESRGAN NCNN-Vulkan.
- Preflight: `GET /status` phải xác nhận ffmpeg, engine, model và queue.
- Submit file: `POST /upload` với preset `fast|quality`, codec `h264|hevc`, target height và preview.
- Fast path server-side: `/from-seedance/{job_id}` hoặc `/from-plenx/{job_id}`; owner-scoped, không truyền path tùy ý.
- Theo dõi: `/jobs/{id}`, `/queue`; retry/cancel/delete có endpoint riêng.
- State: `queued|running|done|error|cancelled`.
- Dùng tại G10 hoặc ngay sau AI QC nếu nguồn 480/720p bắt buộc đạt 1080p. Luôn chạy preview khi preset/GPU chưa benchmark cho loại footage đó.
- Gate: output resolution, fps, duration, audio preservation, corruption scan, VRAM/temp budget và before/after sample.

### P1 — CUT CLIP SHORT (`cut_clip_short`, v1.0.0)

- Base prefix: `/api/cut-clip-short`; FFmpeg + AI models, không cần browser.
- `/upload` hoặc `/download-url` → `/analyze` → `/task/{id}` → candidates/transcript/review → `/render-preview` hoặc `/export`.
- Pipeline dùng capability phân tích transcript/candidate khi thật sự phù hợp; không điều khiển toàn bộ màn hình CẮT CLIP SHORT.
- Không dùng kết quả candidate như quyết định biên tập cuối. Phải map về timeline timecode/segment và audit theo Bible.

### P1 — Auto Sub Video (`auto_sub_video`, v1.0.0)

- Base prefix: `/api/auto-sub-video`.
- `/upload` → `/validate` → `/preview` hoặc `/render` → `/jobs/{id}` → `/download/{id}/{filename}`.
- Artifact: mp4, ASS, SRT.
- Dùng tại finishing khi subtitle đã được duyệt; ưu tiên lấy ASS/SRT làm artifact riêng trước khi burn-in.
- Gate: transcript text, timing, safe area, font, encoding, line length và audio/video duration.

### P1 — Video Chain và Concat PRO

- Video Chain: `/api/video-chain/chain|merge`, `/tasks/{id}`, `/status`; dùng nối T2V→I2V hoặc merge hữu hạn bằng FFmpeg.
- Concat PRO: `/api/concat-pro/upload-clips|submit`, `/jobs/{id}`, `/status`, `/quality-presets`; dùng nối file theo folder/workspace với FAST/SAFE/ULTRA-SAFE.
- Premiere vẫn là nơi assembly editorial chính. Hai tool này chỉ dùng cho intermediate/render kỹ thuật đã được plan hóa, không thay thế timeline edit/read-back của DirectorAI.

### P2 — Công cụ hỗ trợ

| Tool | Dùng đúng | Không được hiểu nhầm |
|---|---|---|
| `/api/ltt-tools/scene-extract` | lọc scene record theo `scene_id` từ JSONL/JSON/text; có task/status/SSE/result | không phải scene detection của video và không cắt clip Premiere |
| `/api/ltt-tools/file-renamer` | preview/audit quy tắc đổi tên | không mutation hàng loạt nếu preview/audit chưa PASS |
| Gemini API Chat | tác vụ chat văn bản phụ trợ qua API pool | Codex orchestrator vẫn là nơi quyết định pipeline; tránh agent lồng nhau không cần thiết |
| Codex Studio | coding/project/file workflow của LTT | không gọi một Codex thứ hai cho mọi bước khi Codex hiện tại đã điều phối |
| YouTube Script/Thumbnail API | script/thumbnail khi deliverable yêu cầu | không nằm critical path sửa shot Nerf mặc định |

## 4. Ánh xạ vào SOP biên tập

| SOP | Công cụ LTT lấy ra | Hành vi nền |
|---|---|---|
| G1 Preflight | `/health`, module status/models/queue | đọc capability; chưa submit |
| G2 Hiểu video | CUT CLIP SHORT có chọn lọc | upload/analyze/poll; lấy transcript/candidate làm evidence |
| G3 Audit | chưa có module LTT đủ làm semantic video QC | dùng Bible + media intelligence ngoài LTT; ghi gap A5 |
| G6 Asset/prompt | Seedance Director, Storyboard, Image Gen/Gemini/Whisk | build bundle/preview/generate; lưu refs + hashes |
| G7 Generate | Seedance Video; PLENX fallback | estimate → submit một lần → poll → lấy artifact |
| G8 AI QC | chưa xác nhận LTT có semantic QC chuẩn | ffprobe/frame sampling/vision review; PASS/TRIM/REGEN/REJECT |
| G9 Assembly | không dùng LTT | DirectorAI UXP/RPC ghi Premiere; V2 luôn dành cho AI |
| G10 Finishing | Upscale, Auto Sub, Video Chain/Concat khi cần | job nền + artifact validation |
| G11 Final QC | LTT chỉ cung cấp artifact/log/cost | Premiere/final media QC và save verification |

## 5. Dữ liệu phải lấy, không cần điều khiển UI

Cho mỗi module, adapter thu tối thiểu:

- manifest: module ID/version, runtime type, provider, artifact types;
- capability: models/presets/status/queue/quota;
- request đã canonicalize và request hash;
- remote job ID, state, phase, progress, ETA;
- provider/model/server thực dùng, attempt/retry/fallback;
- cost/token/credit nếu có;
- error code an toàn, không chứa secret;
- artifact path/download URL nội bộ, SHA-256, ffprobe metadata;
- prompt/ref lineage, segment ID và QC verdict.

UI color, tab đang mở, text badge hoặc thông báo toast không phải source of truth.

## 6. Gap phải phát triển trước pilot

1. Service auth/CLI đã PASS I-033; client ledger/validator PASS I-034; server idempotency + artifact resolver PASS I-035; normalized state + ledger sync/watch PASS I-037.
2. Durable idempotency hiện áp dụng cho Seedance Video/PLENX; các submit provider khác phải bổ sung cùng contract trước khi đưa vào critical path.
3. Semantic QC contract/evaluator phase 1 đã PASS I-038; còn gold set đa reviewer, vision-model benchmark/calibration và E2E trên artifact AI thật.
4. Live provider E2E phải test theo từng module với test account/budget riêng; không cần E2E toàn bộ UI LTT.

## 7. Exit gate A4 đã sửa

A4 không yêu cầu Codex điều khiển hết giao diện LTT. A4 PASS khi:

- catalog module/contract có version và test;
- headless auth cho orchestrator fail-closed;
- adapter gọi được preflight/submit/status/cancel/artifact cho từng module P0;
- canary provider có cost cap và artifact validation;
- retry/idempotency/timeout/error taxonomy có regression;
- source PASS rồi đồng bộ payload bộ cài;
- UI smoke chỉ kiểm phần cấu hình/quan sát còn cần UI.
