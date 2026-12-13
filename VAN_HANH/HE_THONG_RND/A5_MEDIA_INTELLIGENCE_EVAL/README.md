# A5 — MEDIA INTELLIGENCE & EVALUATION

## Dữ liệu chuẩn

- Gold set segment đa dạng, có multi-label và reviewer.
- Transcript word-level, shot/scene, audio event, face/object, quality và Bible evidence.
- Tất cả time range dùng TickTime hoặc rational timebase; không float làm identity.

## Taxonomy ban đầu

- `combat.ranged`, `combat.melee`, `explosion.climax`, `movement`, `exposition.weapon`, `performance.static`, `comedy`.
- Edit decision riêng: `KEEP`, `REVIEW`, `REPLACE_AI`, `TRIM`, `SPEED`, `AUDIO_FIX`, `COLOR_FIX`.

## Metric

Precision/recall/F1 per class, confusion matrix, abstain rate, calibration và human correction time. Confidence thấp chuyển REVIEW.

## Exit gate

Đạt threshold đã duyệt trên gold set; kết quả tái lập theo model/taxonomy version; màu render đúng từ primary view label.

## Hiện trạng 2026-08-05

- [x] I-038/D-048: rule pack video QC ánh xạ từ Bible; manifest ffprobe/hash/frame rational; review schema 5 trục; usable-range gate ACCEPT/TRIM/REGEN/REJECT/NEEDS_REVIEW.
- [x] Unit 4/4 và MP4 prepare/negative-control REGEN PASS, không provider call.
- [x] I-039/D-049: cổng headless `codex.generate` đã nối semantic reviewer vào Codex pool hiện hữu; auth scoped, media bounded, `--allow-ai`, cleanup và 429 login signal đều có regression. Source/payload 322 test, live contract 36 operation PASS.
- [x] I-040/D-050: Gemini paid canary PASS; semantic review nhận cả 3 frame + video, sinh JSON hợp lệ, gate REGEN trùng human negative-control. Review đã ghi cost ledger $0.002209; Codex auth deferred.
- [x] I-041/D-051: seed gold set bằng cặp artifact Seedance 496p/1080p thật; control viết trước Gemini và model cùng REJECT 2/2 do realistic revolver. Cost ledger $0.006336; phát hiện paired-resolution dimension MAD 41 điểm.
- [ ] Gold set video AI Nerf thật có tối thiểu hai reviewer người/adjudication; I-041 hiện chỉ là hai vision-model review, không giả danh human.
- [ ] Benchmark vision model: per-decision precision/recall/F1, confusion, abstain, calibration và correction time.
- [ ] Threshold production được duyệt và regression theo model/taxonomy version.

Trạng thái: **55% — IN PROGRESS**.
