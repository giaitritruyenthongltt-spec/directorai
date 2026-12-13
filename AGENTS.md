# DirectorAI source rules — DEV

- Đây là source chuẩn. Runtime `C:\DirectorAI` không được sửa code trực tiếp.
- Trên máy DEV, server, sidecar và UXP phải chạy trực tiếp từ source D để audit; chỉ package/update C sau khi evidence đúng Git HEAD đạt PASS.
- Mọi issue theo `D:\AUTO DUNG PRE\VAN_HANH\HE_THONG_RND`; artifact/log đặt tại `D:\AUTO DUNG PRE\workspace\rnd\<ISSUE-ID>`.
- Trước thay đổi: xác nhận build, capability host và reproduction. Không đọc/in secret từ `.env`, `.secrets` hoặc publish config.
- Sau thay đổi TypeScript: chạy test liên quan, `pnpm typecheck`, `pnpm lint`, `pnpm build`; sau thay đổi Python chạy test context-engine liên quan.
- Write/E2E Premiere chỉ chạy trên sequence copy sau checkpoint và phải read-back/undo.
- Mọi thao tác frame-accurate dùng TickTime/timebase thật; không dùng float time hoặc tên/màu làm identity.
- Màu clip là projection; semantic manifest multi-label là source of truth.
- Không chạy `PHAT-HANH.bat`, upload, updater fleet, rollback fleet hoặc thay khóa nếu chưa có phê duyệt phát hành rõ ràng.
- Self-updater phải fail-closed trên `dev-d` và mọi root có `.git`; DEV không được chép release C đè source D.
- Khi đã duyệt release: package sạch, test, ký/hash, canary trên máy dev, nghiệm thu rồi mới staged rollout.
