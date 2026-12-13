# SOP PIPELINE BIÊN TẬP VIDEO AI

Phiên bản: 0.1-draft

## 1. Đơn vị công việc

Mỗi yêu cầu được đóng thành một `JOB_ID`. Mỗi đoạn cần sửa có một `SEGMENT_ID` ổn định:

```text
SEGMENT_ID = project_id + sequence_id + source_absolute_path + source_in_frame + source_out_frame + track
```

Không dùng riêng tên file hoặc path để nhận diện đoạn, vì nhiều mảnh có thể cùng xuất phát từ một source.

Mỗi job phải có:

- Project/sequence đích và bản sao làm việc.
- Mục tiêu biên tập và Definition of Done.
- Phiên bản Bible/rule pack.
- Ngân sách thời gian/API và số lần sinh lại.
- Danh sách segment, artifact và quan hệ nguồn gốc.
- Checkpoint, nhật ký lệnh, kết quả đọc-ngược và lý do quyết định.

## 2. State machine

```text
RECEIVED
 -> PREFLIGHT_PASS
 -> INGESTED
 -> UNDERSTOOD
 -> AUDITED
 -> PLAN_DRAFTED
 -> PLAN_APPROVED
 -> TIMELINE_PREPARED
 -> ASSETS_PREPARED
 -> GENERATING
 -> AI_QC_PASS
 -> ASSEMBLED
 -> FINISHING
 -> FINAL_QC_PASS
 -> SAVED
 -> DELIVERED

Nhánh lỗi:
  *_FAIL -> DIAGNOSED -> RETRY | REPLAN | HUMAN_REVIEW
```

Không nhảy từ `UNDERSTOOD` sang `ASSEMBLED`. Mọi mutation phải thuộc một plan đã ghi nhận.

## 3. SOP theo giai đoạn

### G0 — Nhận job

1. Xác nhận sequence, phạm vi và mục tiêu sửa.
2. Đặt khóa ghi cho sequence.
3. Tạo thư mục job và manifest.
4. Ghi snapshot thông tin project trước khi làm.

### G1 — Preflight máy và kết nối

Kiểm tra bắt buộc:

- Premiere đang chạy, đúng project và đúng active sequence.
- DirectorAI server/sidecar khỏe.
- Nếu là máy DEV/audit mã nguồn: server, sidecar và UXP phải thuộc source D, fingerprint `dev-d` khớp Git HEAD; không dùng runtime C thay thế.
- UXP panel kết nối thật; adapter không phải mock.
- Tên sequence, số track và số clip đọc qua RPC khớp UI.
- FPS/timebase, resolution, audio sample rate và locked tracks.
- Dung lượng C/D/temp; GPU/Vulkan/CUDA; ffmpeg/ffprobe.
- LTT AI Studio và endpoint/module cần dùng khỏe.
- Project đã lưu; có checkpoint/Save As; autosave hoạt động.

Fail bất kỳ cổng nào thì không ghi timeline.

#### Ranh giới điều phối LTT AI Studio

- LTT chạy như dịch vụ công cụ nền. Codex không cần mở hoặc điều khiển toàn bộ giao diện LTT cho mỗi job.
- Luồng chuẩn là `health/auth/capability → submit API → job_id → poll/SSE → artifact → validate → manifest`.
- Chỉ mở UI LTT để cấu hình ban đầu, quan sát trực quan hoặc xử lý capability chưa có API ổn định. DOM/UI automation không phải production path của LTT.
- Pipeline không gọi module bằng import Python nội bộ. Mọi gọi nền đi qua adapter có schema/version và được ghi trong `tool_run` ledger.
- Catalog contract và cách dùng từng module nằm tại `VAN_HANH/HE_THONG_RND/A4_LTT_STUDIO_MVP/LTT_HEADLESS_TOOL_CATALOG.md`.

### G2 — Ingest và hiểu video

1. Xuất timeline inventory: clip, track, source path, in/out, start/end, enabled, effects.
2. Dùng ffprobe lấy metadata kỹ thuật.
3. Tạo proxy hoặc frame/audio mẫu; không phân tích source bằng screen recording nếu đọc file được.
4. Chạy transcript/diarization nếu có lời.
5. Phân tích scene/shot, hành động, nhân vật, vật thể/vũ khí, location, lỗi hình, âm thanh, nhịp và cảm xúc.
6. Tạo video map có timecode/frame và confidence.
7. Đánh dấu phần chưa chắc chắn để kiểm bằng model thứ hai hoặc người dùng.

Đầu ra: `baseline_report`, `timeline_map`, `transcript`, `shot_manifest`, `issue_list`.

### G3 — Audit theo Bible

Chấm từng đoạn và toàn video trên các lớp:

- Hook/retention/đường cong năng lượng.
- Logic truyện, continuity, mục tiêu từng cảnh.
- Hài/hành động/kịch tính/cảm xúc và mật độ stimulus.
- Camera, choreography, impact, advertiser-safety.
- Tính thống nhất nhân vật, trang phục, vũ khí, bối cảnh.
- Âm thanh, thoại, nhạc, SFX, loudness và khoảng chết.
- Kỹ thuật: frame lỗi, motion, blur, flicker, artifact, resolution, màu.
- Đối soát 8 trục nếu video thuộc series.

Mỗi issue có: `severity`, time range, evidence, rule_id, đề xuất, confidence.

### G4 — Lập kế hoạch

Plan chia thành các action nhỏ, có before/after mong đợi:

- `KEEP`, `TRIM`, `SPEED`, `MOVE`, `DELETE`, `REPLACE_AI`, `COLOR`, `AUDIO`, `SFX`, `TRANSITION`, `UPSCALE`, `REVIEW`.
- Timecode hiển thị cho người dùng; nội bộ tính bằng frame.
- Mỗi `REPLACE_AI` ghi rõ đoạn nguồn, mục tiêu mới, duration, match frame, character/prop/location refs, engine và tiêu chí QC.
- Ước lượng chi phí và số lần generate tối đa.

Kế hoạch chỉ được ghi vào timeline sau khi qua policy duyệt đã chọn.

### G5 — Chuẩn bị timeline

1. Save/Save As và checkpoint.
2. Không sửa sequence gốc; tạo working sequence theo quy tắc đặt tên.
3. Đọc track map và kiểm tra V2 tồn tại, không khóa và không bị xung đột. Theo quyết định Q20, **V2 luôn là track AI-work**.
4. Các đoạn `REPLACE_AI` được nâng/lặp sang V2, không làm mất source.
5. Đặt marker chứa `SEGMENT_ID`, lý do và trạng thái.
6. Chụp frame đầu/giữa/cuối ở chất lượng gốc; tách foreground/background/prop khi thực sự cần.
7. Đọc-ngược clip count, track, in/out, marker và checkpoint.

### G6 — Chuẩn bị tài sản và prompt

Mỗi AI segment có một `asset_pack`:

- Reference nhân vật, trang phục, khuôn mặt, pose.
- Background/location clean plate.
- Prop/vũ khí đúng mã và đúng bên trái/phải.
- Frame đầu/cuối, color palette, lens/camera, ánh sáng.
- Nội dung mong muốn và negative constraints.
- Duration/FPS/aspect/motion budget.

Prompt Seedance bắt buộc có:

1. Subject/identity.
2. Environment và spatial relation.
3. Action/choreography theo nhịp.
4. Camera/lens/movement.
5. Lighting/color/mood/style.
6. Continuity constraints từ clip trước/sau.
7. Safety/negative constraints.
8. Output duration/aspect và điểm vào/ra mong muốn.

### G7 — Chọn engine và sinh video

Chính sách đề xuất ban đầu:

- **Seedance 2.0 Mini:** thử concept, chuyển động đơn, chi phí thấp.
- **Seedance 2.0 Fast:** vòng lặp nhanh, shot trung bình, dùng làm mặc định production khi chất lượng đủ.
- **Seedance 2.0:** hero shot, nhiều nhân vật/đạo cụ, choreography/camera phức tạp hoặc khi Fast thất bại.

Mỗi generation ghi model, prompt hash, refs, seed nếu có, thời điểm, cost, output và lỗi. Không ghi đè output cũ.

Việc sinh video được gọi nền qua API của module đã chọn; model khả dụng phải lấy động từ endpoint catalog, không suy đoán từ giao diện hoặc tài liệu cũ. Job chỉ được chuyển sang QC khi trạng thái terminal là thành công, artifact tồn tại và ffprobe/hash/read-back đều hợp lệ.

### G8 — QC video AI

Cổng tự động + vision review:

- Khớp prompt và ý đồ cảnh.
- Nhận diện nhân vật/trang phục/prop/location.
- Đếm tay/ngón/chi, mặt, vũ khí, hướng nhìn và continuity.
- Camera/motion, tốc độ, duration, composition.
- Flicker, morph, texture crawl, object pop, physics và frame hỏng.
- Frame đầu/cuối có nối được clip lân cận.
- Advertiser-safe.

Quyết định:

- `PASS`: đưa vào assembly.
- `TRIM_PASS`: chỉ một range đạt, ghi frame usable.
- `REGENERATE`: lỗi sửa được bằng prompt/ref/model.
- `REJECT`: concept/model không phù hợp, quay lại plan.

### G9 — Assembly trong Premiere

1. Import bằng API/UXP, đặt đúng bin/job.
2. Insert/overwrite vào working sequence theo frame.
3. Dùng SED/công cụ tách cảnh để cắt bỏ đoạn AI lỗi; lưu danh sách usable range.
4. Trim/speed/ripple có guard audio-sync và track lock.
5. Match color, scale/reframe và transition có kiểm tra handle.
6. Đọc-ngược toàn bộ segment sau mỗi batch; sai thì rollback/checkpoint.

### G10 — Finishing

- Dialogue/voice, noise, dead-air, music, SFX và sync.
- Gain/fade/mute theo policy loudness được chọn.
- Color correction ở Lumetri slot `correct`; look ở slot `look`, không đè nhau.
- Hiệu ứng/Beauty Box có probe + verify parameter.
- Upscale chỉ sau preflight engine, VRAM, temp disk và output path.
- Kiểm tra title/subtitle nếu có.

### G11 — Final QC và lưu

1. Xem/scan toàn sequence từ đầu đến cuối.
2. So baseline với final theo issue list và rule score.
3. Kiểm tra media offline, gap, overlap, black/silent frames, frame rate, resolution, audio peaks/loudness.
4. Đảm bảo mọi marker/issue đã đóng hoặc được waive có lý do.
5. Lưu project; chờ hoàn tất; xác minh file project có timestamp/size mới.
6. Xuất báo cáo thay đổi, danh sách asset/prompt/model và các phần cần người dùng duyệt.
7. Export chỉ khi policy cho phép và cấu hình export đã khóa.

## 4. Quy tắc lưu và rollback

- Lưu sau mỗi batch nguyên tử và trước khi dừng tương tác với Premiere.
- Không dựa vào một file project duy nhất.
- Tên gợi ý: `<PROJECT>__AIWORK__vNNN__YYYYMMDD-HHMM`.
- Checkpoint trước mutation; read-back sau mutation; rollback khi read-back không khớp.
- Checkpoint JSON hiện là bằng chứng audit/crash-recovery metadata, **không tự restore Premiere**.
- Rollback kỹ thuật phải dùng inverse action đã đọc-ngược, working-sequence clone hoặc project Save As/autosave; không tuyên bố “đã phục hồi” chỉ vì có checkpoint ID.
- Undo chỉ dùng khi native Premiere Undo đã được chứng minh cho đúng action/host. `beginUndoGroup/endUndoGroup` no-op không được tính là Undo PASS.
- Clip lookup khi mutation phải khóa theo `sequence_id`; với synthetic ID, identity dùng `track_id + start_tick`, không dùng tên/màu làm khóa.
- Không tự xóa autosave, source, generation cũ hoặc temp đang được manifest tham chiếu.
- Khi phát hiện timeline biến dạng hoặc A/V lệch: đóng `writer_lock`, giữ nguyên bản hỏng làm evidence, không Save đè và không Ctrl-Z mù qua nhiều transaction.
- Phục hồi ưu tiên bằng project/sequence sạch từ source gốc. Chỉ chạy lại công đoạn đã có 0-frame A/V acceptance; checkpoint metadata không thay thế project backup.
- Mọi batch trim/reorder/rebuild phải kiểm tra riêng từng cặp video/audio: source-in/out, timeline-start/end, duration, speed, overlap/gap và sequence duration. Sai một invariant thì bỏ clone hoặc rollback exact.

## 5. Quy tắc chống hai tác nhân xung đột

- Một sequence chỉ có một `writer_lock`.
- Agent khác có thể phân tích read-only nhưng không được ghi.
- Mọi action mang `job_id`, `agent_id`, `sequence_id`, `checkpoint_id`.
- Trước khi ghi, agent so revision/fingerprint; nếu timeline đã đổi ngoài dự kiến thì dừng và rebase plan.

## 6. Definition of Done cho giai đoạn nền tảng

Hệ thống chỉ được coi là sẵn sàng pilot khi:

- Codex và Claude đều nhìn thấy cùng tool catalog và cùng rule pack.
- DirectorAI không thể mutation khi panel thật vắng mặt.
- Read-only map đúng project/sequence/clip thật.
- Một test mutation trên sequence sao chép được read-back, inverse rollback và exact-clone cleanup; native Undo có evidence riêng.
- Pipeline tạo asset/prompt/video có manifest truy xuất được.
- QC tự động phát hiện ít nhất lỗi continuity, artifact, duration và mismatch cơ bản.
- Save/checkpoint/log hoạt động qua một job hoàn chỉnh.

## 7. Quy tắc tự động hóa topology màn hình

- Trước mọi UI mutation hoặc phím native, kiểm tra topology bằng `workspace/tools/ensure-single-largest-display.ps1 -Action Inspect`.
- Nhánh tự detach màn hình bằng `ChangeDisplaySettingsEx` đang bị khóa vì từng làm topology rơi về sai màn/độ phân giải. Không được gọi `-Action Ensure` cho tới khi I-013 có phép thử restore PASS trên từng máy.
- Hệ thống tự chọn màn có diện tích pixel lớn nhất; ưu tiên primary khi bằng nhau. Không yêu cầu người dùng tự chuyển màn nếu helper có thể xử lý và xác minh.
- Chỉ tiếp tục khi Windows trả đúng một desktop logic, màn còn lại là primary, origin `(0,0)` và resolution khớp baseline máy.
- Sau topology change phải resolve lại cửa sổ theo process/PID/native handle; không tái dùng tọa độ, RuntimeId hoặc window handle cũ.
- Nếu chưa có đúng một desktop logic trên màn lớn, topology không hội tụ hoặc cửa sổ đích không duy nhất: chỉ dùng UXP/RPC read-only và dừng UI mutation; không thử nhiều lệnh display liên tiếp trong khi Premiere đang giữ job thật.
- Mỗi máy fleet có baseline display riêng; không hard-code `3440×1440` cho máy khác. Máy DEV hiện hành đã PASS một desktop logic `3440×1440`.
- UIA/keyboard chỉ được ghi sau gate này. Luồng UXP/RPC read-only vẫn có thể chạy đa màn hình vì không phụ thuộc vị trí giao diện.
