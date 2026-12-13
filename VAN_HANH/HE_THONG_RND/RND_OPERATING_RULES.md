# QUY TẮC NGHIÊN CỨU, PHÁT TRIỂN VÀ XỬ LÝ BOTTLENECK

## 1. Vòng chuẩn

`OBSERVE → BASELINE → REPRODUCE → LOCALIZE → HYPOTHESIS → MINIMAL CHANGE → TEST → READ-BACK → RECORD → PROMOTE`

## 2. Khi lệnh run không ra kết quả mong muốn

Không bấm/chạy lại vô hạn. Sau lần thất bại đầu:

1. đóng băng input, expected result, actual result và timestamp;
2. đọc log ở từng lớp;
3. xác nhận tool có chạy thật hay trả mock/fallback/cache;
4. kiểm tra version/capability contract;
5. tạo reproduction nhỏ nhất;
6. chỉ sửa lớp đã có bằng chứng;
7. thêm regression test trước khi đóng issue.

Nếu cùng failure signature lặp ba vòng mà không có bằng chứng mới, dừng mutation, đánh `BLOCKED-NEEDS-RESEARCH` và nghiên cứu phương án khác.

## 3. Bản đồ lớp lỗi

| Lớp | Bằng chứng tối thiểu |
|---|---|
| Agent/orchestrator | prompt, tool call, params, approval mode |
| MCP | initialize/tool list/schema/result/error |
| DirectorAI server | RPC method, correlation ID, adapter selected |
| UXP/Premiere | host/build/version, project GUID, sequence GUID, capability probe |
| UI Automation | process/window, selector, UIA pattern, screenshot |
| Sidecar/media | source fingerprint, ffprobe, model/dependency/GPU, output artifact |
| LTT module | route, account/session state, prompt/input manifest, provider response |
| Model/analysis | model version, taxonomy, confidence, evidence, gold expected label |

## 4. Quy tắc experiment

- Một hypothesis chính mỗi experiment.
- Một thay đổi nhỏ nhất; không trộn refactor với fix hành vi.
- Có control/baseline và expected metric.
- Artifact nằm trong `workspace/rnd/<issue-id>/`, không ghi lung tung vào source.
- Mọi output AI phải lưu prompt/model/seed/setting/source hash nếu hệ thống cung cấp.
- Kết quả âm tính vẫn ghi lại để không nghiên cứu lặp.

## 5. Quy tắc đánh giá phân loại

- Dùng gold set do người review, chứa cảnh dễ/khó/đa nhãn.
- Báo precision/recall/F1 theo lớp, confusion matrix và tỷ lệ abstain/REVIEW.
- Không dùng accuracy tổng để che lớp hiếm như cận chiến/cao trào.
- Color mapping chỉ đánh giá sau semantic label; lỗi màu và lỗi phân loại là hai issue riêng.
- Threshold phải version hóa và có lý do thay đổi.

## 6. Definition of Done cho một fix

- reproduction trước fix FAIL;
- unit/integration test sau fix PASS;
- E2E đúng môi trường mục tiêu PASS;
- read-back xác nhận trạng thái đích;
- rollback thử được;
- issue, decision, changelog và progress cập nhật;
- nếu là DirectorAI: thay đổi nằm trong D source; máy DEV chạy server/sidecar/UXP từ D, audit PASS đúng Git HEAD rồi mới package, canary/update C;
- nếu là LTT: thay đổi live đã được checkpoint và có kế hoạch sync installer.

## 7. Quy tắc mutation-on-copy DirectorAI

- Chỉ chạy khi worktree sạch và D-live audit PASS đúng Git HEAD hiện hành.
- Cần đồng thời có capability `sandboxCopyReady=true`, xác nhận CLI và biến môi trường process-local; thiếu một lớp thì fail-closed.
- Clone phải tương đương fingerprint nội dung với source trước mutation; mọi clip lookup khóa theo clone `sequence_id`.
- Mỗi mutation nhỏ phải có checkpoint audit, read-back, inverse rollback và read-back lần hai.
- Trước cleanup phải kích hoạt lại source; chỉ xóa đúng GUID clone; cuối cùng đối chiếu source fingerprint và sequence count.
- Checkpoint JSON không tự restore Premiere. Inverse rollback không được gọi là native Undo; Ctrl-Z/Undo history cần evidence riêng.
- Kết quả fail vẫn ghi vào issue; không retry nếu chưa có giả thuyết mới và regression test.
- PASS sandbox không tự mở production write, không tự phát hành sang C và không thay thế quyết định canary/release.

## 8. Display topology gate cho toàn bộ máy

- Agent tự chạy helper single-largest-display trước UI mutation; không mặc định yêu cầu người vận hành chuyển bằng tay.
- Baseline mỗi máy lưu số màn, primary, bounds, resolution và màn ưu tiên theo diện tích pixel; không dùng tên `DISPLAY1/2` làm identity lâu dài vì Windows có thể đánh số lại.
- Chuyển topology là một experiment có read-back: chỉ PASS khi còn một desktop logic đúng màn lớn và origin `(0,0)`.
- Mọi selector/window handle phải resolve lại sau `WM_DISPLAYCHANGE`.
- Nếu driver bỏ qua lệnh, chọn sai màn hoặc rollback không xác minh được thì khóa UI write; UXP/RPC semantic vẫn là đường ưu tiên.

## 9. Chế độ quan sát mutation trên máy DEV

- Trước mutation phải đưa Premiere ra foreground và công bố: project, sequence GUID, clone GUID, expected result và phase sắp chạy.
- Baseline bẩn hoặc đã qua mutation không kiểm soát chỉ dùng làm evidence; không tái sử dụng làm control. `Sequence 13` đã retire theo D-030.
- Probe DEV phải giữ clone hiển thị đủ lâu ở hai điểm: trước mutation và sau executor/read-back, trước khi cleanup.
- Mỗi transaction vẫn nhỏ, một writer, copy-only và fail-closed; khả năng quan sát không được nới lỏng checkpoint, source invariant hoặc cleanup.
- Evidence ghi `observableMode`, thời gian giữ hình, fingerprint trước/sau và kết quả cleanup. Nếu người vận hành không nhìn thấy phase thì run không được tính là nghiệm thu có quan sát.
- Offline unit/integration và read-only audit được chạy nền; timeline mutation trong R&D không chạy ẩn.
