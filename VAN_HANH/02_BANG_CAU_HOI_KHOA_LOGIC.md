# BẢNG CÂU HỎI KHÓA LOGIC

## Trạng thái quyết định

Đã khóa ngày 2026-08-04:

- Q01–Q19, Q21–Q37: chọn phương án **A — Khuyến nghị**.
- Q20: chọn **B — Luôn V2**. V2 là track cố định cho đoạn chuyển sang AI; preflight phải kiểm tra V2 tồn tại/mở khóa trước khi thao tác.
- Q38–Q40: chờ người dùng trả lời sau.
- Cài đặt LTT: nguồn `D:\AUTO DUNG PRE\LTT-AI-Studio-Setup`; đích theo Q06-A là `D:\AUTO DUNG PRE\apps\LTT-AI-Studio`.

Cách trả lời nhanh: gửi chuỗi như `Q01-A, Q02-B, Q03-A...`. Nếu đồng ý toàn bộ phương án khuyến nghị, chỉ cần trả lời `CHỌN TẤT CẢ KHUYẾN NGHỊ`, sau đó ghi các câu muốn đổi.

## A. Quyền và phê duyệt

| ID | Câu hỏi | A — Khuyến nghị | B | C |
|---|---|---|---|---|
| Q01 | Mức tự động ghi Premiere | **A. Plan tự động, duyệt một lần trước batch** | B. Duyệt từng thao tác | C. Tự chạy toàn bộ sau preflight |
| Q02 | Sequence đích | **A. Luôn tạo working sequence, không sửa bản gốc** | B. Sửa bản gốc nhưng có Save As | C. Sửa thẳng bản gốc |
| Q03 | Khi user đang dùng chuột/bàn phím | **A. Tạm dừng mutation, chỉ phân tích** | B. Tiếp tục nếu khác ứng dụng | C. Luôn tiếp tục |
| Q04 | Hai AI cùng làm | **A. Một writer/sequence; agent kia read-only** | B. Chia theo track | C. Cùng ghi tự do |
| Q05 | Hành động phá hủy/ngoại hệ thống | **A. Luôn hỏi trước xóa gốc, upload, mua, firewall, secret** | B. Chỉ hỏi xóa/upload | C. Không hỏi |

## B. Tổ chức thư mục và cài đặt

| ID | Câu hỏi | A — Khuyến nghị | B | C |
|---|---|---|---|---|
| Q06 | Vị trí LTT runtime | **A. `D:\AUTO DUNG PRE\apps\LTT-AI-Studio`** | B. `D:\AUTO DUNG PRE\LTT-AI-Studio` | C. Giữ nơi cài hiện tại sau khi tìm thấy |
| Q07 | DirectorAI | **A. Giữ `C:\DirectorAI` ở pilot; ổn định rồi mới chuyển** | B. Chuyển ngay sang D | C. Giữ C lâu dài |
| Q08 | Dữ liệu job | **A. Mỗi project/job một folder + manifest** | B. Một folder chung theo ngày | C. Giữ theo cách từng module tự tạo |
| Q09 | Secrets trong bộ cài | **A. Tách khỏi bộ cài, kho riêng từng máy, xoay khóa** | B. Giữ nguyên offline | C. Sao chép chung qua LAN |
| Q10 | Cache/temp | **A. Dùng D, quota theo job, dọn khi job đóng** | B. Dùng ổ hệ thống | C. Mỗi tool tự chọn |

## C. Điều khiển giao diện

| ID | Câu hỏi | A — Khuyến nghị | B | C |
|---|---|---|---|---|
| Q11 | Kênh điều khiển Premiere | **A. UXP/RPC là chính, UI Automation chỉ fallback** | B. UI Automation là chính | C. Phím tắt/toạ độ là chính |
| Q12 | Web module LTT | **A. API/DOM selector; browser có session khi cần login** | B. Chỉ gọi API | C. Điều khiển màn hình |
| Q13 | Tọa độ chuột | **A. Cấm trong production; chỉ rescue có giám sát** | B. Cho phép nếu chụp màn hình | C. Cho phép tự do |
| Q14 | Mutation khi mock | **A. Bật `REQUIRE_PANEL_FOR_MUTATION=true`, fail-loud** | B. Cảnh báo rồi cho chạy mock | C. Giữ mặc định |

## D. Phân tích và Bible

| ID | Câu hỏi | A — Khuyến nghị | B | C |
|---|---|---|---|---|
| Q15 | Mức chất lượng | **A. Viral-grade: retention mục tiêu >=90** | B. Chuẩn thường >=70 | C. Chấm tham khảo, không chặn |
| Q16 | Bible áp dụng | **A. Bible là rule pack mặc định, cho phép waiver có lý do** | B. Bible là luật tuyệt đối | C. Chỉ tham khảo |
| Q17 | Video cũ không có kịch bản JSON | **A. Reverse-engineer thành timeline/scene manifest rồi chấm** | B. Chỉ chấm cảm quan | C. Viết lại full JSON trước khi sửa |
| Q18 | Phân tích model | **A. Local/tool trước, model vision thứ hai cho cảnh khó** | B. Chỉ ChatGPT vision | C. Chỉ local |
| Q19 | Confidence thấp | **A. Đánh marker REVIEW, không tự sửa nội dung lớn** | B. Tự chọn phương án tốt nhất | C. Bỏ qua đoạn đó |

## E. Track và chỉnh timeline

| ID | Câu hỏi | A — Khuyến nghị | B | C |
|---|---|---|---|---|
| Q20 | Quy ước track AI | **A. Dò track theo tên/role; tạo `AI_WORK` nếu thiếu** | B. Luôn V2 | C. Track người dùng chọn mỗi job |
| Q21 | Đoạn chuyển AI | **A. Giữ source, duplicate/lift sang AI_WORK + marker** | B. Move khỏi V1 | C. Chỉ đặt marker, không duplicate |
| Q22 | Timebase | **A. Nội bộ bằng frame, báo cáo bằng timecode** | B. Dùng giây thập phân | C. Dùng timecode text mọi nơi |
| Q23 | Batch mutation | **A. Batch nhỏ theo cảnh, save/read-back mỗi batch** | B. Toàn sequence một lượt | C. Từng clip một |
| Q24 | Speed change | **A. Giữ audio-sync theo policy, hỏi nếu đổi ý nghĩa thoại** | B. Luôn unlink audio | C. Chỉ thay video |

## F. Sinh ảnh/video AI

| ID | Câu hỏi | A — Khuyến nghị | B | C |
|---|---|---|---|---|
| Q25 | Mặc định Seedance | **A. Fast mặc định; Mini thử; Full cho shot khó/hero** | B. Full mọi shot | C. Mini/Fast ưu tiên chi phí |
| Q26 | Số lần sinh lại tự động | **A. Tối đa 3/shot rồi replan/hỏi** | B. Tối đa 1 | C. Tối đa 5 |
| Q27 | Điều kiện nhận video | **A. QC nội dung + artifact + continuity + usable frame range** | B. Chỉ khớp prompt | C. Người dùng xem hết |
| Q28 | Bản chỉ đạt một phần | **A. Cho `TRIM_PASS`, lưu chính xác frame dùng được** | B. Reject toàn bộ | C. Dùng toàn bộ |
| Q29 | Upscale | **A. Chỉ sau khi edit lock đoạn và preflight disk/GPU** | B. Upscale ngay mỗi output | C. Chỉ upscale final export |

## G. Âm thanh, màu và xuất file

| ID | Câu hỏi | A — Khuyến nghị | B | C |
|---|---|---|---|---|
| Q30 | Chuẩn loudness | **A. Chọn preset YouTube sau khi đo baseline** | B. Giữ loudness bản cũ | C. Chỉnh cảm quan |
| Q31 | Color/look | **A. Correct và Look ở hai Lumetri slot riêng** | B. Một Lumetri duy nhất | C. Chỉ LUT adjustment layer |
| Q32 | Export | **A. Chỉ export khi final QC PASS và preset đã khóa** | B. Export preview sau mỗi batch | C. Không tự export |
| Q33 | Upload/publish | **A. Luôn cần duyệt riêng** | B. Tự upload private/unlisted | C. Tự publish theo job |

## H. Lưu, log và phục hồi

| ID | Câu hỏi | A — Khuyến nghị | B | C |
|---|---|---|---|---|
| Q34 | Tần suất lưu | **A. Trước/sau mỗi batch và trước khi rời Premiere** | B. Mỗi 5 phút | C. Chỉ cuối job |
| Q35 | Log | **A. Lưu lệnh, before/after, prompt/model/cost; che secret** | B. Log tóm tắt | C. Không log |
| Q36 | Giữ generation lỗi | **A. Giữ trong job đến khi đóng, sau đó theo retention policy** | B. Xóa ngay | C. Giữ vĩnh viễn |
| Q37 | Khi read-back không khớp | **A. Dừng, rollback, chẩn đoán; không tiếp tục batch** | B. Retry 3 lần | C. Ghi nhận và tiếp tục |

## I. Ba lựa chọn cần thông tin riêng

Ba câu này không nên đoán; có thể trả lời ngắn:

- Q38: Preset sequence/export chuẩn của bạn là gì (resolution, FPS, codec)?
- Q39: Bạn muốn đặt giới hạn chi phí API/generation cho một video hoặc một shot là bao nhiêu?
- Q40: Project/video pilot đầu tiên sẽ dùng để nghiệm thu tên gì, và sequence nào là sequence bản sao an toàn?
