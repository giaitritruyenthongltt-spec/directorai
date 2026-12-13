# LỘ TRÌNH THU THẬP VÀ PHÂN TÍCH SEQUENCE

Phiên bản: 0.1-draft  
Ngày nghiên cứu: 2026-08-04  
Phạm vi: sequence đã được cắt thành nhiều mảnh; DirectorAI UXP mở trong Premiere thật. Giai đoạn này **read-only**, chưa sửa timeline.

Roadmap phát triển hệ thống và quy tắc xử lý bottleneck nằm tại `VAN_HANH/HE_THONG_RND/README.md`. Tài liệu này là SOP chuyên biệt cho bước phân tích sequence, không thay thế gate A0–A9.

## 1. Quyết định thiết kế quan trọng

1. Không dùng ảnh màn hình làm nguồn dữ liệu chính. Premiere UXP DOM là nguồn chuẩn cho project, sequence, track, clip, marker, effect và timebase.
2. Nội bộ dùng `TickTime`/frame; timecode chỉ dùng để trình bày. Mọi mốc phải align về frame của sequence.
3. Không coi một TrackItem đã cắt là một “cảnh nội dung”. Hệ phân cấp chuẩn là:

```text
Source media
  -> TrackItem/segment trên timeline
     -> shot
        -> beat hành động
           -> narrative scene
              -> hồi/cấu trúc toàn video
```

4. Vì timeline đã cắt mảnh, **không chạy Scene Edit Detection lại ở lượt đầu**. Adobe ghi rõ SED có thể đặt cut và cắt cả audio linked; chạy lại có thể làm timeline phân mảnh thêm.
5. Phân tích theo hai lượt để tối ưu chi phí/tốc độ:
   - Lượt A: 100% cấu trúc và kỹ thuật, sampling nhẹ, full transcript/audio metric.
   - Lượt B: phân tích sâu chỉ cho vùng có vấn đề, ứng viên đưa lên V2 và vùng confidence thấp.
6. Một kết luận cần có bằng chứng: DOM/timecode + frame/audio/model. Không chỉ dựa vào mô tả của một model vision.

## 2. Dữ liệu sơ bộ nhìn từ ảnh người dùng

Chỉ coi là quan sát, chưa phải dữ liệu xác minh:

- Project có vẻ là `Anh Thang 2026`, active sequence là `Sequence 13`.
- Sequence hiển thị 29.97 fps và dài khoảng 7 phút 08 giây.
- V1 đã có nhiều mảnh được tô nhiều màu; V2/V3 có vẻ trống.
- A1–A4 có nội dung âm thanh; có thể gồm mix/voice/music/SFX nhưng chưa được xác minh.
- DirectorAI panel hiển thị build 25 và trạng thái kết nối màu xanh.

Màu xanh hoặc tên sequence trên UI chưa đủ chứng minh adapter thật. Handshake phải đọc đúng GUID/path/clip count từ Premiere và không được trả `Sample Sequence`.

Máy đã kiểm kê Premiere 26.0, trong khi audit DirectorAI có nhiều ghi chú “26.3-safe” và Adobe công bố thay đổi API ở 26.3 (ví dụ `Sequence.setSelection` đổi kiểu trả về, Action phải tạo trong `lockedAccess`). Vì vậy compatibility probe theo **host version thật** là cổng bắt buộc; không mặc định code build 25 tương thích hoàn toàn chỉ vì panel kết nối xanh.

## 3. Lộ trình 10 cổng

### Cổng 0 — Freeze và bảo vệ

Mục tiêu: bảo đảm quá trình thu thập không làm biến đổi job.

- Xác nhận project đã Save.
- Tạo fingerprint ban đầu: project path/GUID, sequence GUID, modification time, clip count, duration.
- Chưa gọi bất kỳ RPC mutation nào.
- Xác nhận `REQUIRE_PANEL_FOR_MUTATION=true` trên DirectorAI.
- Khi chuyển sang pha sửa mới tạo project/working-sequence copy. Giai đoạn phân tích chỉ đọc sequence hiện tại.

PASS khi fingerprint lấy được hai lần liên tiếp và không thay đổi.

### Cổng 1 — Handshake UXP thật

Thu thập:

- Premiere version + UXP version + panel build + server build/hash.
- Trạng thái panel registered/heartbeat.
- Adapter mode: `real`, tuyệt đối không `mock`.
- Project name, absolute path, GUID.
- Active sequence name/GUID.
- Số video/audio/caption track và số TrackItem.

Xác minh chéo:

- Tên sequence và số mảnh RPC phải khớp Timeline UI.
- Một TrackItem đang chọn trên UI phải đọc ra đúng track/start/end.
- Gọi read-only hai lần; kết quả định danh phải ổn định.

Nếu vẫn ra `Sample Sequence`, dừng toàn bộ và sửa kết nối trước.

### Cổng 2 — Sequence profile

Lấy một lần từ Premiere:

- Timebase/frame rate chính xác, drop-frame/non-drop.
- Frame size, pixel aspect, field order, preview/render settings.
- Audio sample rate và display format.
- Sequence start/zero point, in/out, end time.
- Tên, index, locked/muted/visible/targeted của từng track.
- Caption, adjustment layer, nest và multicam nếu có.

Đầu ra: `sequence_profile.json`.

### Cổng 3 — Timeline inventory 100%

Với mọi TrackItem video/audio, lấy:

- Track index và loại item.
- Timeline start/end/duration bằng ticks + frame + timecode.
- Source in/out, speed, reverse, disabled/enabled.
- ProjectItem ID, source path tuyệt đối, media online/offline.
- Tên clip, label màu, link/group nếu API cho phép.
- Motion/opacity/time-remap, component/effect chain, transition.
- Marker và selection liên quan.

`SEGMENT_ID`:

```text
project_guid | sequence_guid | source_abs_path | source_in_frame | source_out_frame | track_index
```

Không định danh bằng mỗi source path vì nhiều mảnh cùng lấy từ một file.

Kiểm tra toàn vẹn:

- Gap, overlap, clip âm, clip 0-duration, offline media.
- Video/audio sync và liên kết các mảnh cùng source.
- Clip speed/reverse/nest làm thay đổi ánh xạ timeline→source.
- Tổng duration theo track so với sequence end.

Đầu ra: `timeline_manifest.json`, `integrity_report.md`.

### Cổng 4 — Source media fingerprint và scan kỹ thuật

Chạy ffprobe trực tiếp trên mỗi **source file duy nhất**, không chạy lặp theo từng mảnh:

- Hash nhanh + size + modified time để cache.
- Container, codec, profile, duration.
- Exact FPS, CFR/VFR, timebase, start time.
- Resolution, pixel format, color space/transfer/primaries/range, HDR/SDR.
- Audio codec, channels/layout, sample rate, bit depth.
- Rotation và stream metadata.

Sau đó ánh xạ kết quả về mọi segment dùng source đó.

Đầu ra: `source_catalog.json`, danh sách mismatch với sequence.

### Cổng 5 — Proxy và sampling thích nghi

Không gửi toàn bộ mọi frame lên model đắt tiền.

Lượt A cho tất cả segment:

- Frame an toàn gần đầu, giữa và gần cuối; tránh đúng frame cut/dissolve.
- Contact sheet theo mốc timeline và theo narrative cluster sơ bộ.
- Proxy thấp hơn cho vision tổng quan; frame gốc chỉ dùng khi cần kiểm mặt/prop/artifact.
- Motion/scene-difference rẻ để phát hiện segment cần sampling dày hơn.

Tăng sampling khi:

- Segment dài, action nhanh hoặc có speed change.
- Có nhiều nhân vật/vũ khí/động tác.
- Model cho confidence thấp hoặc frame đầu–giữa–cuối không nhất quán.
- Có flicker/morph/blur/continuity issue.

Cache theo source hash + source frame để nhiều segment dùng chung không trích lại.

### Cổng 6 — Audio và lời nói

Chạy trên sequence mix và từng track cần thiết:

- Peak, clipping, RMS/LUFS, loudness range bằng `ebur128`/`loudnorm` measurement.
- Silence/dead-air bằng `silencedetect`; noise floor và imbalance kênh.
- Phân loại speech/music/SFX/ambience bằng PANNs hoặc module audio hiện có.
- Transcript có timestamp; ưu tiên transcript sequence của Premiere nếu đã tồn tại, nếu chưa thì chạy Whisper/local ASR.
- Không tin transcript tuyệt đối: giữ confidence và audio evidence, đánh dấu từ/tên riêng không chắc.

Chưa tách stem ở lượt A. Chỉ chạy Demucs/separation trong lượt B khi một vấn đề âm thanh thực sự cần sửa.

Đầu ra: `audio_map.json`, `transcript.json`, `loudness_report.md`.

### Cổng 7 — Hiểu hình ảnh và nhóm thành narrative scene

Vision analysis theo shot/cluster, không theo màu clip đơn thuần:

- Nhân vật, trang phục, mặt nạ, phe và continuity.
- Vũ khí/đạo cụ, tay cầm, hướng bắn và trạng thái đạo cụ.
- Location, thời gian, ánh sáng, palette.
- Action/choreography, mục tiêu, nguyên nhân→kết quả, impact.
- Shot type, camera movement, framing và screen direction.
- Lỗi: focus/exposure/black frame/flicker/jump/morph/physics/duplicate.

Nhóm các TrackItem thành narrative scene bằng kết hợp:

- Liên tục thời gian và source.
- Location/character/goal giống nhau.
- Transcript/audio transition.
- Visual boundary và thay đổi năng lượng.

Mỗi nhóm có confidence; nhóm không chắc đưa vào `REVIEW`, không tự hợp nhất cứng.

Đầu ra: `shot_map.json`, `scene_map.json`, storyboard/contact sheet.

### Cổng 8 — Audit Bible và retention

Đối chiếu trên **narrative scene/time range**, không đếm số clip đã cắt:

- Hook 0–15 giây.
- Khoảng chết >60 giây và mật độ stimulus.
- Đường cong năng lượng, van xả, leo thang, đỉnh ở khoảng 40% cuối.
- Hành động/hài/kịch tính/cảm xúc và advertiser-safety.
- Logic, continuity, mục tiêu từng cảnh và kết.
- Nhân vật/prop/location/camera/action có cụ thể và nhất quán không.
- Chất lượng prompt/AI artifact nếu timeline đã có đoạn AI.
- Nếu thuộc series: đối soát 8 trục chống clone-template.

Mỗi issue phải có:

```text
ISSUE_ID | severity | time range | segment/scene | rule_id
evidence | confidence | impact | proposed treatment
```

Đầu ra: `bible_scorecard.md`, `retention_curve.json`, `issue_heatmap.md`.

### Cổng 9 — Lượt B: phân tích sâu có mục tiêu

Chỉ đào sâu các vùng:

- `REPLACE_AI` tiềm năng.
- Severity cao hoặc ảnh hưởng retention lớn.
- Confidence thấp/mâu thuẫn giữa audio–vision–timeline.
- Continuity nhân vật/prop/vũ khí.
- Đoạn màu/âm thanh/artifact cần phép đo dày.

Tại đây mới dùng frame gốc dày, model vision thứ hai, stem separation hoặc phân tích chuyên sâu. Giới hạn số lần/model được ghi trong job manifest.

### Cổng 10 — Báo cáo trước mutation

Bàn giao để người dùng duyệt:

1. `System & connection report`.
2. `Sequence profile + timeline manifest`.
3. Storyboard và bản đồ shot/scene/beat.
4. Transcript và audio map.
5. Bible scorecard + retention curve + issue heatmap.
6. Danh sách đề xuất theo timecode:
   - KEEP / TRIM / SPEED / AUDIO / COLOR / EFFECT / REPLACE_AI / REVIEW.
7. Danh sách ứng viên đưa lên **V2**, gồm duration, reference cần lấy, độ khó, engine gợi ý, chi phí và rủi ro.
8. Các câu hỏi chỉ xuất hiện khi confidence thấp hoặc quyết định làm thay đổi ý nghĩa nội dung.

Chưa thao tác Premiere cho tới khi plan được duyệt theo Q01-A.

## 4. Thứ tự chạy thực tế đề xuất

```text
T0  Handshake + fingerprint                    1–3 phút
T1  DOM inventory + integrity                  2–10 phút
T2  ffprobe/source catalog                     2–10 phút (cache được)
T3  Proxy/frame/audio extraction               phụ thuộc độ dài/source
T4  Transcript + audio metrics                 chạy song song nội bộ nếu không nghẽn GPU
T5  Vision pass A + grouping scene             pass rẻ toàn video
T6  Bible/retention audit                      sau khi scene map ổn định
T7  Deep pass B                                chỉ vùng ưu tiên
T8  Báo cáo và plan                            chưa mutation
```

Trên GTX 1660 SUPER, không chạy đồng thời nhiều tác vụ ML nặng. Orchestrator có thể chuẩn bị/cache I/O song song, nhưng hàng đợi GPU nên concurrency = 1 để tránh OOM và làm Premiere giật.

## 5. Các điều không làm ở phiên phân tích đầu

- Không cut thêm, rename, recolor hoặc apply effect.
- Không di chuyển clip lên V2.
- Không chạy rough-cut/reorder.
- Không chạy Scene Edit Detection lại.
- Không tách stem toàn bộ khi chưa có issue.
- Không upload full-resolution source lên dịch vụ ngoài nếu local/proxy đủ.
- Không coi màu clip hiện có là ground truth trước khi biết ý nghĩa bảng màu.
- Không tin `success` của DirectorAI nếu chưa read-back.

## 6. Điều kiện bắt đầu phiên thu thập

Người dùng chỉ cần:

- Mở đúng project và active sequence cần phân tích.
- Mở DirectorAI panel, chờ trạng thái kết nối.
- Bảo đảm media online và project đã Save.
- Không chỉnh timeline trong thời gian tạo fingerprint/inventory ban đầu.
- Cho biết “BẮT ĐẦU PREFLIGHT READ-ONLY”.

Sau câu lệnh đó, bước đầu chỉ kiểm kết nối và xuất inventory; chưa phân tích sáng tạo và chưa ghi timeline.

## 7. Cơ sở tài liệu

- Adobe Premiere UXP API: https://developer.adobe.com/premiere-pro/uxp/
- Adobe Premiere DOM/Sequence/Project/TickTime/TrackItem/Markers: https://developer.adobe.com/premiere-pro/uxp/ppro_reference/
- Adobe UXP changelog, transaction/lockedAccess và thay đổi API 26.3: https://developer.adobe.com/premiere-pro/uxp/changelog/
- Adobe Scene Edit Detection: https://helpx.adobe.com/premiere/desktop/edit-projects/change-clip-sequence/detect-edit-points-using-scene-edit-detection.html
- Adobe Speech to Text: https://helpx.adobe.com/premiere/desktop/add-text-images/insert-captions/auto-transcribe-video-using-speech-to-text.html
- FFprobe: https://ffmpeg.org/ffprobe.html
- FFmpeg filters (`silencedetect`, `ebur128`, `loudnorm`, `scdet`): https://ffmpeg.org/ffmpeg-filters.html
- PySceneDetect detectors: https://www.scenedetect.com/docs/latest/api/detectors.html
- OpenAI Whisper paper: https://cdn.openai.com/papers/whisper.pdf
- PANNs paper: https://arxiv.org/abs/1912.10211
