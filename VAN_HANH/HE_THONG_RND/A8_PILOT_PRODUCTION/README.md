# A8 — PILOT PRODUCTION

Chạy tối thiểu ba job đại diện trên project/sequence copy:

1. job ngắn, ít AI;
2. job nhiều action/đa nhãn;
3. job có regeneration, trim AI, audio và upscale.

Đo: thời gian xử lý, số lần người can thiệp, false replace/false keep, crash/retry, chi phí AI, hậu kiểm và mức đạt Bible.

## Exit gate

KPI được khóa và đạt lặp lại; không còn P0/P1 trên critical path; người vận hành có runbook và quyền dừng/rollback.
