# SỔ TAY TỔNG HỢP HỆ THỐNG BIÊN TẬP VIDEO AI

Phiên bản: 1.0 — 2026-08-05  
Orchestrator hiện hành: **Codex-first**  
Máy: DEV — mọi project Premiere hiện có chỉ là dữ liệu kiểm thử  
Trạng thái production write: **LOCKED**

Đây là điểm vào duy nhất để hiểu toàn hệ thống. Tài liệu chi tiết vẫn là nguồn chuẩn cho từng lớp; không sao chép lịch sử chat làm runbook.

## 1. Mục tiêu và Definition of Done

Hệ thống phải giúp Codex, và sau này Claude Desktop, đọc–hiểu–lập kế hoạch–điều khiển Premiere cùng chuỗi LTT AI Studio để sửa video cũ, tái tạo cảnh AI và QC sản phẩm. Đường vận hành phải dựa trên API/MCP/UXP/selector ngữ nghĩa, có checkpoint, một writer, read-back và rollback; tọa độ chuột không thuộc production path.

Một job chỉ hoàn tất khi:

1. đúng project/sequence/GUID và source manifest;
2. video được hiểu bằng timeline, media, transcript, shot/audio/vision evidence;
3. kế hoạch edit đối chiếu rule pack/Bible và có tiêu chí chấp nhận;
4. mọi mutation chạy theo transaction nhỏ trên working copy;
5. V2 luôn dành cho clip AI;
6. asset/prompt/generation/QC có lineage;
7. timeline, A/V, save và output được đọc-ngược;
8. issue phát hiện trong job được đưa lại vòng R&D và có regression test.

## 2. Trạng thái chuẩn hiện hành

| Hạng mục | Trạng thái |
|---|---|
| DirectorAI source | `D:\DirectorAI-Next\DirectorAI-Next`, HEAD `9dfddca` |
| DirectorAI DEV runtime | server `7778`, sidecar `8000`, UXP manifest D, channel `dev-d` |
| DirectorAI release runtime | `C:\DirectorAI`, đóng băng; không sửa trực tiếp |
| Premiere baseline | `I021_CLEAN_BASELINE_v001.prproj` |
| Sequence baseline | `DIRECTORAI I021 CLEAN BASELINE`, GUID `49c4e6fb-80e5-4e55-ab55-f86135cbc90b` |
| Baseline inventory | 6 track, 2 clip, 0 marker, 30000/1001, 428.0276 giây |
| Reinsert V2 | PASS 2/2 trên clone quan sát được; 8 biên A/V lệch 0 frame |
| Panel observability | project/sequence + GUID rút gọn + `channel/commit`; poll chống response cũ |
| Runtime restart | đúng một listener/cổng, process cũ thoát, panel tự reconnect |
| Production mutation | khóa cho tới live matrix và canary |
| LTT AI Studio | source/runtime dev `D:\AUTO DUNG PRE\apps\LTT-AI-Studio`, port `8100` |
| Claude | đã có runbook nhưng chưa nhận writer; Codex vẫn là orchestrator chính |

Máy hiện khỏe theo tracker nếu mọi check trong `workspace/progress/progress-report.json` là `true`. Phần trăm hiện hành nằm ở `HE_THONG_RND/PROGRESS.md`.

## 3. Kiến trúc điều khiển

```text
Người vận hành
  → Codex orchestrator
    → Job state + writer lock + audit log
      → Rule/Bible + taxonomy + prompt contracts
      → Media intelligence: ffprobe/ffmpeg/transcript/shot/audio/vision
      → DirectorAI server :7778 → UXP panel → Premiere
      → DirectorAI context sidecar :8000
      → LTT headless adapter → LTT AI Studio :8100 → image/prompt/Seedance/upscale
      → Artifact store + manifest + QC + progress tracker
```

Thứ tự điều khiển bắt buộc:

1. API/MCP/CLI;
2. Premiere UXP/RPC;
3. DOM/UI Automation theo role/name/AutomationId;
4. phím tắt có trạng thái trước/sau;
5. Computer Use có giám sát;
6. tọa độ chỉ là cứu hộ có bằng chứng, không được chuẩn hóa thành production flow.

## 4. Nguồn chuẩn và ranh giới thay đổi

| Thành phần | Nơi sửa | Luồng bắt buộc |
|---|---|---|
| DirectorAI | `D:\DirectorAI-Next\DirectorAI-Next` | issue → fix nhỏ → test → commit sạch → build `dev-d` → D-live audit → package → canary C → nghiệm thu |
| DirectorAI C | `C:\DirectorAI` | chỉ nhận release; tuyệt đối không sửa code trực tiếp |
| LTT AI Studio | `D:\AUTO DUNG PRE\apps\LTT-AI-Studio` | checkpoint → issue/change → test bằng venv LTT → E2E → commit → sync hash-identical về bộ cài |
| LTT installer | `D:\AUTO DUNG PRE\LTT-AI-Studio-Setup` | chỉ nhận thay đổi LTT đã PASS |
| Tài liệu | `D:\AUTO DUNG PRE\VAN_HANH` | cập nhật cùng behavior/contract/port/release change |
| Job/evidence | `D:\AUTO DUNG PRE\workspace` | không chứa secret; artifact theo job/issue |

Không log hoặc đóng gói `.env`, token, cookie, signing key, publish secret. Mọi secret chỉ được inject hẹp cho đúng tiến trình.

## 5. Runbook khởi động và preflight

### 5.1 DirectorAI DEV

1. Xác nhận Git worktree D sạch và lấy HEAD.
2. Dừng toàn bộ supervisor/child đúng source; từ chối chủ cổng lạ.
3. Start D runtime; chỉ PASS khi 7778/8000 mỗi cổng đúng một listener thuộc D.
4. UDT workspace phải có đúng một manifest `D:\DirectorAI-Next\DirectorAI-Next\apps\panel\dist\manifest.json` và semantic state `Loaded`.
5. Build phải nhúng `DIRECTORAI_BUNDLE_CHANNEL=dev-d` và current HEAD; reload UDT sau build.
6. `_control.status` phải trả panel/server cùng `dev-d/<HEAD>`, adapter `uxp`, inventory mutation `false`.
7. Probe đọc project/sequence/clips/tracks/markers trước–sau phải bất biến.
8. Không dùng thông báo `success` hoặc `Reload All` làm bằng chứng duy nhất.

### 5.2 Job Premiere

1. Foreground Premiere và xác nhận title project.
2. Đọc exact project path, sequence GUID, timebase, duration, track/clip/marker count.
3. Không dùng `Sequence 13` làm control; dùng clean baseline hoặc project mới.
4. Tạo Save As/working sequence, checkpoint và writer lock.
5. Trước mutation, công bố project/sequence/clone/phase/expected result; giữ hình trước và sau đủ lâu để quan sát.
6. Read-back exact ticks, A/V boundaries, locks, source invariant và cleanup.

### 5.3 LTT AI Studio

1. Xem LTT là headless tool provider; không mở/điều khiển toàn bộ bot cho mỗi job.
2. Health port runtime và auth lifecycle phải PASS; không hard-code 8100 cho máy khác.
3. Chọn đúng module theo manifest/contract, gọi API nền, lấy `job_id`, poll/SSE và validate artifact.
4. Chưa có live provider E2E cho endpoint đang dùng thì giữ human review/cost cap; không cần E2E toàn bộ UI LTT.
5. Mọi output lưu input/prompt/model/time/cost/hash/path, không ghi đè generation cũ.
6. Contract chi tiết: `HE_THONG_RND/A4_LTT_STUDIO_MVP/LTT_HEADLESS_TOOL_CATALOG.md`.

## 6. Pipeline sản xuất chuẩn

State machine:

```text
RECEIVED → PREFLIGHT_PASS → INGESTED → UNDERSTOOD → AUDITED
→ PLAN_DRAFTED → PLAN_APPROVED → TIMELINE_PREPARED
→ ASSETS_PREPARED → GENERATING → AI_QC_PASS → ASSEMBLED
→ FINISHING → FINAL_QC_PASS → SAVED → DELIVERED

*_FAIL → DIAGNOSED → RETRY | REPLAN | HUMAN_REVIEW
```

Tóm tắt trách nhiệm:

| Gate | Đầu ra bắt buộc |
|---|---|
| G0 nhận job | `JOB_ID`, target, DoD, budget, writer lock |
| G1 preflight | machine/runtime/project/sequence fingerprint PASS |
| G2 hiểu video | baseline report, timeline map, transcript, shot/audio manifest |
| G3 audit Bible | issue có range, severity, rule, evidence, confidence |
| G4 edit plan | action nhỏ, expected result, cost/retry limit |
| G5 timeline prep | working copy, V2 AI, marker/segment identity, read-back |
| G6 asset/prompt | reference pack + prompt có identity/action/camera/light/continuity/safety |
| G7 generate | model/seed/settings/hash/output lineage |
| G8 AI QC | PASS/TRIM_PASS/REGENERATE/REJECT có usable range |
| G9 assembly | import/place/trim/read-back theo frame, A/V guard |
| G10 finishing | thoại/nhạc/SFX/loudness/màu/effect/upscale |
| G11 final QC | gap/overlap/offline/black/silence/issue closure/save/export gate |

Chi tiết thao tác nằm ở `01_SOP_PIPELINE_BIEN_TAP.md`.

## 7. Quy tắc mutation Premiere

- Một project/sequence chỉ có một writer.
- Chỉ mutation trên clone/working copy đã xác minh fingerprint.
- Mỗi transaction nhỏ, có checkpoint, expected state, read-back và rollback.
- `lockedAccess`/`executeTransaction` callback phải đồng bộ; Promise lookup hoàn tất ngoài lock.
- UXP enum giữ nguyên identity, không ép `Number`.
- Reinsert V2 clear V/A non-ripple, place/trim theo TickTime, kiểm đủ 8 biên tick.
- Stable identity dùng GUID/project item ID/path/ticks; không dùng tên hoặc màu làm khóa.
- Màu chỉ là projection; semantic manifest là source of truth.
- Save sau mỗi batch nguyên tử và trước khi dừng Premiere.
- Ba lần cùng failure signature: dừng mutation, giữ evidence, thu actual-state và thu nhỏ reproduction.

## 8. Dữ liệu phân tích và nhãn

Mỗi segment là multi-label record có:

- `segment_id`, sequence/source identity và time range bằng tick;
- `content_tags` tách khỏi `edit_decision`;
- `confidence`, `evidence`, model/taxonomy version;
- `review_status` và primary view label tùy chọn;
- quyết định `KEEP/REVIEW/REPLACE_AI/TRIM/AUDIO_FIX/...`.

Confidence thấp phải `REVIEW`; không ép model chọn một lớp. Gold set phải báo precision/recall/F1 theo lớp, confusion matrix và abstain rate. Color mapping chỉ đánh giá sau semantic label.

## 9. Vòng R&D và xử lý bottleneck

```text
OBSERVE → BASELINE → REPRODUCE → LOCALIZE → HYPOTHESIS
→ MINIMAL CHANGE → UNIT → INTEGRATION → E2E → READ-BACK
→ RECORD → PROMOTE
```

Mỗi issue có thư mục `workspace/rnd/<ID>/` chứa baseline, input/output, log đã làm sạch, version/fingerprint, test và kết luận. Không chạy lại mù; không sửa nhiều lớp cùng lúc. Chỉ đóng issue khi reproduction trước fix FAIL, regression sau fix PASS, E2E môi trường thật PASS, rollback rõ và tài liệu đồng bộ.

## 10. Quyền hạn, an toàn và recovery

Được tự động: đọc hệ thống, phân tích media, tạo artifact trong workspace, test/restart DEV đúng scope, mutation trên copy theo gate đã khóa.

Phải checkpoint: batch timeline, relink, overwrite, effect/color hàng loạt, save/promote.

Phải dừng xin quyết định: xóa source/project duy nhất, upload/publish/gửi ra ngoài, mua dịch vụ, thay firewall/privacy/security, xoay hoặc xóa secret.

Recovery ưu tiên:

1. khóa writer và dừng mutation;
2. giữ bản hỏng làm evidence, không Save đè;
3. quay lại clean project/sequence hoặc Save As/autosave;
4. chạy lại đúng công đoạn đã có acceptance;
5. Ctrl-Z chỉ dùng khi native Undo đã được chứng minh cho đúng action;
6. checkpoint JSON là audit metadata, không phải restore engine.

## 11. Roadmap và blockers hiện hành

- A0 PASS 100%; A1 90%; A2 70%; A3 80%; A4 35%; A5 25%; A6 15%; A7 25%; A8 10%; A9 20%.
- Production readiness vẫn **10%** vì chưa qua pilot/canary/fleet.
- Bước kỹ thuật tiếp theo: live acceptance I-004/I-005 cho timebase chuẩn và stable track/clip identity.
- Sau đó: canary có rollback; authenticated E2E module LTT critical; gold set taxonomy; closed-loop pilot trên copy.
- Security lane song song: người dùng + Codex phối hợp xoay credential I-016 mà không in giá trị.

## 12. Bản đồ tài liệu

| Cần biết | Tài liệu chuẩn |
|---|---|
| Kiến trúc và inventory | `00_KIEN_TRUC_VA_HIEN_TRANG.md` |
| Pipeline sản xuất | `01_SOP_PIPELINE_BIEN_TAP.md` |
| Câu hỏi logic đã khóa | `02_BANG_CAU_HOI_KHOA_LOGIC.md` |
| LTT install | `03_NHAT_KY_CAI_DAT_LTT_2026-08-04.md` |
| Thu thập/phân tích sequence | `04_LO_TRINH_THU_THAP_VA_PHAN_TICH_SEQUENCE.md` |
| DEV audit/release DirectorAI | `06_QUY_TRINH_DEV_AUDIT_RELEASE_DIRECTORAI.md` |
| Roadmap A0–A9 | `HE_THONG_RND/README.md` |
| Quy tắc R&D | `HE_THONG_RND/RND_OPERATING_RULES.md` |
| Tiến độ | `HE_THONG_RND/PROGRESS.md` + `STATUS_AUTO.md` |
| Issue/decision | `HE_THONG_RND/ISSUES.md` + `DECISIONS.md` |
| Evidence | `HE_THONG_RND/EVIDENCE_INDEX.md` |
| Tool/cài đặt | `HE_THONG_RND/TOOL_INSTALL_MATRIX.md` |
| Bàn giao Claude | `..\Huong_Dan_Claude.md` |

## 13. Quy tắc duy trì tài liệu

Mỗi thay đổi behavior, tool contract, dependency, port, test gate, source path hoặc release flow phải cập nhật tài liệu trong cùng vòng. Trước bàn giao Claude phải cập nhật tối thiểu `Huong_Dan_Claude.md`, `PROGRESS.md`, `ISSUES.md`, `DECISIONS.md`. Không tăng phần trăm nếu không có evidence; không dùng chat làm nguồn bàn giao duy nhất.
