# PLAN TINH GỌN HỆ THỐNG TÀI LIỆU

Trạng thái: **ĐỀ XUẤT TRIỂN KHAI — CHƯA XÓA/MIGRATE TÀI LIỆU CŨ**  
Ngày: 2026-08-05  
Mục tiêu: giảm mạnh thời gian ghi/đồng bộ tài liệu nhưng vẫn giữ 100% coverage của dữ liệu bắt buộc, traceability, rollback và khả năng bàn giao.

## 1. Kết luận audit

- Ba vùng chính hiện có 75 file Markdown và 139 file JSON; `workspace/rnd` có 41 thư mục issue và 38 README.
- Một kết quả mới thường bị chép lại ở 8–12 nơi: README issue, verification JSON, ISSUES, DECISIONS, PROGRESS, EVIDENCE_INDEX, README gate, STATUS_AUTO, AGENTS và tài liệu bàn giao.
- I-040/I-041 mỗi ID hiện xuất hiện trong khoảng 9–10 file Markdown. Commit/test count cũng được lặp ở nhiều nơi, tạo drift và tăng thời gian hậu kiểm.
- Có ba loại dữ liệu đang bị trộn:
  1. quy tắc bền vững ít đổi;
  2. trạng thái động thay đổi sau mỗi run;
  3. evidence/artifact chi tiết của từng thử nghiệm.

Nút thắt chính là **nhiều nguồn cùng tự nhận là source of truth**. Giải pháp không phải viết ngắn từng file riêng lẻ, mà là chỉ nhập dữ liệu một lần rồi sinh các view còn lại.

## 2. Kiến trúc tài liệu đích

### 2.1 Ba nguồn chuẩn được phép sửa thủ công

| Nguồn | Nội dung | Tần suất |
|---|---|---|
| `AGENTS.md` | quy tắc bắt buộc cho agent, source boundary, safety | chỉ khi policy thay đổi |
| `VAN_HANH/OPERATOR_RUNBOOK.md` | hướng dẫn người vận hành: start, preflight, recovery, pipeline | chỉ khi hành vi vận hành thay đổi |
| `VAN_HANH/HE_THONG_RND/roadmap.json` | gate, acceptance item, critical path, trọng số | khi scope/acceptance thay đổi |

Không đưa kết quả test, commit hiện tại hoặc phần trăm động vào ba file policy/runbook.

### 2.2 Một record chuẩn cho mỗi work item

Mỗi issue/experiment chỉ bắt buộc có:

`workspace/rnd/<ID>/record.json`

Schema v2 tối thiểu:

```json
{
  "id": "I-041",
  "title": "...",
  "gate": ["A5"],
  "severity": "P0",
  "status": "PARTIAL",
  "baseline": {},
  "expected": {},
  "changes": [],
  "tests": [],
  "live_checks": [],
  "cost": {},
  "decisions": [],
  "evidence": [],
  "blockers": [],
  "next_actions": [],
  "secret_scan_pass": true
}
```

Artifact lớn, log, ảnh, manifest và verdict vẫn nằm trong thư mục issue. `README.md` của issue trở thành **tùy chọn**, chỉ dùng khi cần giải thích dài mà JSON không thể truyền đạt rõ; không tạo mặc định.

### 2.3 Các tài liệu chỉ được sinh tự động

Một lệnh `docctl build` quét `roadmap.json` và toàn bộ `record.json`, sau đó sinh:

- `STATUS.md`: trạng thái hiện hành một trang, gate, blocker và next action.
- `ISSUES.md`: bảng issue từ record.
- `DECISIONS.md`: decision log từ `record.decisions`.
- `EVIDENCE_INDEX.md`: đường dẫn, hash, freshness và kết quả.
- `PROGRESS.md`: phần trăm tính từ acceptance item có evidence PASS.
- `Huong_Dan_Claude.md`: wrapper bàn giao gồm policy link, current status và tool fingerprint; không sao chép lịch sử dài.

Các file sinh tự động có header `GENERATED — DO NOT EDIT`. Agent không sửa trực tiếp.

## 3. Định nghĩa “thu thập đạt 100%”

100% không có nghĩa hệ thống đã biết mọi điều chưa được nghiên cứu. Nó có nghĩa **100% trường bắt buộc của phạm vi đã thực hiện có evidence và truy vết được**.

Một work item chỉ `CLOSED/PASS` khi validator xác nhận:

1. baseline và expected result tồn tại;
2. source root/commit/runtime fingerprint được ghi khi có thay đổi code;
3. test command, exit result và scope được ghi;
4. live mutation có checkpoint, target identity, read-back và rollback/cleanup;
5. provider trả phí có token split, cost và ledger status;
6. evidence file tồn tại, hash đúng và không ra ngoài root cho phép;
7. blocker/next action không mâu thuẫn status;
8. secret scan PASS và record không chứa raw credential;
9. mọi acceptance item PASS trỏ tới tối thiểu một evidence hợp lệ;
10. generated views có drift bằng 0.

Dashboard báo hai số riêng:

- `Documentation coverage`: tỷ lệ required field/evidence hợp lệ; mục tiêu 100%.
- `Production readiness`: critical-path gate thấp nhất; không được dùng coverage để thay thế readiness.

## 4. Luồng làm việc mới cho mỗi vòng R&D

```text
Khởi tạo record
  → chạy baseline/reproduction
  → tool tự ghi test/log/hash/cost
  → agent chỉ bổ sung kết luận + decision + blocker
  → docctl validate
  → docctl build
  → machine doctor/read-back
  → PASS hoặc giữ OPEN/PARTIAL
```

Giới hạn vận hành:

- Một vòng thông thường chỉ sửa thủ công tối đa **hai file**: `record.json` và một file code/policy liên quan.
- Kết quả lệnh không được chép tay sang nhiều Markdown.
- Không cập nhật phần trăm thủ công; phần trăm chỉ do acceptance calculator sinh.
- Không tạo README cho work item nếu record + artifact đã đủ.
- Một lỗi mới chỉ tạo một ID và một record; mọi view khác là projection.

## 5. Lộ trình chuyển đổi

### T0 — Freeze và bảo toàn hiện trạng

Mục tiêu: rollback tuyệt đối trước migration.

- Tạo manifest SHA-256 cho toàn bộ tài liệu hiện hành.
- Đánh dấu bộ cũ là `legacy-readonly`; chưa xóa, chưa di chuyển.
- Chụp tracker health, drift, gate progress và issue count làm baseline.

Exit gate: manifest đầy đủ, hash verify 100%, tracker cũ PASS.

### T1 — Schema v2 và validator

Mục tiêu: định nghĩa một record có thể thay thế các lần ghi lặp.

- Tạo `work-item.schema.json` và `roadmap.schema.json`.
- Viết validator kiểm required field, path boundary, evidence hash, secret name/value pattern, status consistency và cost gate.
- Dùng I-040/I-041 làm fixture vì có test, live provider, cost và blocker.

Exit gate: fixture hợp lệ PASS; cố ý bỏ từng trường bắt buộc phải fail-closed; unit test PASS.

### T2 — Generator một chiều

Mục tiêu: sinh toàn bộ view động từ record.

- Viết `docctl validate/build/status`.
- Sinh sáu view động; output deterministic UTF-8.
- Chạy hai lần liên tiếp phải cho hash giống nhau nếu input không đổi.
- Generator không được đọc `.env`, token store, cookie hoặc raw secret.

Exit gate: deterministic PASS, drift 0, broken link 0, secret scan PASS.

### T3 — Migration có adapter, không viết lại lịch sử bằng tay

Mục tiêu: chuyển nhanh mà không mất hai ngày đọc/chép lại toàn bộ.

- Migrate đầy đủ các item đang OPEN/PARTIAL và 5 item mới nhất.
- Với item lịch sử đã RESOLVED, tạo adapter/index record trỏ tới evidence cũ; không diễn giải lại log.
- So số issue, decision, evidence và gate với baseline; mọi record cũ đều phải được map hoặc ghi `legacy_only` có lý do.

Exit gate: coverage mapping 100%, orphan evidence 0 hoặc có waiver rõ, issue count không giảm ngoài chủ đích.

### T4 — Cutover song song

Mục tiêu: chứng minh hệ mới trước khi ngừng ghi hệ cũ.

- Dùng schema mới cho ba work item liên tiếp.
- Trong thời gian này generator vẫn so parity với bảng cũ.
- Đo số file sửa, thời gian documentation, drift và lỗi thiếu evidence.

Exit gate: ba vòng liên tiếp coverage 100%, drift 0, tối đa hai file nhập tay/vòng, không mất evidence.

### T5 — Khóa quy trình tinh gọn

- Cập nhật `AGENTS.md`: chỉ record/schema là nguồn trạng thái; generated docs không sửa tay.
- Đổi `00_SO_TAY_TONG_HOP_HE_THONG.md` thành entrypoint ngắn trỏ tới runbook/status.
- Đưa tài liệu động cũ sang chế độ archive read-only; chỉ xóa bản dư khi người vận hành duyệt manifest và rollback đã thử.

Exit gate: machine doctor + doc validator + tracker mới PASS; rollback phục hồi được bộ cũ.

## 6. KPI bắt buộc

| KPI | Hiện tại ước lượng | Mục tiêu |
|---|---:|---:|
| File phải cập nhật cho một issue | 8–12 | ≤2 nhập tay |
| README issue bắt buộc | gần 1/issue | 0; chỉ khi cần |
| Drift giữa status/progress/evidence | kiểm thủ công | 0 tự động |
| Documentation coverage | không có schema chung | 100% validator |
| Evidence có hash/path check | không đồng đều | 100% required evidence |
| Thời gian chốt tài liệu mỗi vòng | có thể hàng chục phút | ≤5 phút mục tiêu |
| Thời gian đọc để tiếp quản | nhiều file | một STATUS + link evidence |

## 7. Phạm vi không làm trong đợt tinh gọn

- Không xóa evidence âm tính, log thử nghiệm hoặc rollback checkpoint.
- Không gộp source code DirectorAI/LTT hay thay đổi release flow.
- Không mở production write.
- Không dùng AI tự tóm tắt làm source of truth nếu thiếu hash/test/read-back.
- Không tự tăng progress chỉ vì migration tài liệu hoàn tất.

## 8. Thứ tự triển khai đề xuất

Ưu tiên thực hiện T0 → T1 → T2 trước khi tiếp tục mở rộng thêm nhiều issue A5. Sau T2, mọi nghiên cứu kỹ thuật mới dùng record v2 ngay; T3 migration lịch sử chạy nền theo adapter, không chặn pipeline chính. Đây là điểm giúp lấy lại tốc độ: **không đợi migrate hết 41 issue mới được làm việc tiếp**.

Ước lượng triển khai mục tiêu trên máy DEV:

- T0: 30–45 phút.
- T1: 60–120 phút.
- T2: 90–150 phút.
- T3: 60–120 phút nhờ adapter.
- T4: được kiểm chứng trong ba work item thực tế, không tạo ba demo riêng.

Sau T2, chi phí tài liệu của mỗi vòng phải giảm ngay; nếu không đạt KPI ≤2 file nhập tay và ≤5 phút chốt tài liệu thì dừng migration, phân tích generator thay vì tiếp tục nhân thêm Markdown.
