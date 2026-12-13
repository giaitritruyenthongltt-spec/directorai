# A6 — CLOSED-LOOP EDITING

Luồng bắt buộc:

`Freeze → Analyze → Bible score → Edit plan → Human approve → Checkpoint → Execute atomic batch → Read-back → Media QC → Repair plan → Final QC → Save`.

Mỗi segment phải truy được từ source evidence đến prompt, asset AI, generated video, usable range và vị trí V2.

## Exit gate

Một job sequence copy hoàn tất end-to-end; mọi mutation có audit/rollback; số phút hậu kiểm và số lỗi lọt được đo.
