# A0 — BASELINE & GOVERNANCE

## Mục tiêu

Tạo điểm xuất phát có thể khôi phục trước khi cài hoặc sửa thêm.

## Checklist

- [x] Kiểm kê phần cứng, Premiere, DirectorAI, LTT, port và source media.
- [x] Xác định source DirectorAI ở D và runtime ở C đều build 25.
- [x] Secret scan không lộ giá trị; khóa exclude/package rules.
- [x] Khởi tạo Git sạch cho DirectorAI source D; tag baseline build 25.
- [x] Khởi tạo repo LTT code-only mới; pointer worktree hỏng đã được lưu làm evidence.
- [x] Sinh manifest hash cho code/config/tool; loại runtime/model/data/secrets.
- [x] Port helper preflight từ C về source D; source/runtime cùng SHA-256, commit `c34bb48`.
- [x] Tạo Git bundle và `git bundle verify` PASS cho cả DirectorAI và LTT.
- [x] Tạo `workspace/rnd` template theo issue.
- [x] `machine-doctor --baseline` xuất JSON PASS.

## Exit gate

Không còn thay đổi code không truy vết; source, runtime, secret và artifact có ranh giới rõ; rollback được thử thật.

Trạng thái: **PASS — đóng A0 ngày 2026-08-04**.
