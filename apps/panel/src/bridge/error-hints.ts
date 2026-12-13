/**
 * Ánh xạ lỗi RPC / lỗi bước pipeline → GỢI Ý KHẮC PHỤC tiếng Việt cho người dùng.
 *
 * Mục tiêu: khi 1 bước (Phân tích / Tách tiếng / Chống trùng / Màu…) dừng, panel
 * hiện ĐÚNG nguyên nhân + CÁCH SỬA ngay tại chỗ — không bắt người dùng tự mò
 * "xem HUD/log". Trả null nếu không nhận diện được (caller hiển thị nguyên văn).
 */
export function fixHint(detail: string | undefined | null): string | null {
  const d = (detail ?? '').toLowerCase();
  if (!d) return null;

  // Sidecar AI (:8000) chưa chạy / đang load model — nguyên nhân #1 hay gặp.
  if (
    /fetch failed|econnrefused|connect.*8000|:8000|sidecar|\/color\/analyze|\/shots|\/audio|\/scenes|\/speed|networkerror|failed to fetch/.test(
      d
    )
  )
    return 'Sidecar AI (:8000) chưa chạy hoặc đang tải model. Mở run.bat → cửa sổ "DirectorAI Sidecar :8000", chờ tới khi báo "Uvicorn running on http://127.0.0.1:8000", rồi chạy lại. Lần đầu tải model ~30–60s.';

  // Mất kết nối panel↔server (:7778).
  if (/no panel connected|not connected|panel.*connect|:7778|rawpanelcall|server chưa nối/.test(d))
    return 'Mất kết nối panel↔server. Kiểm tra cửa sổ "DirectorAI Server :7778" còn chạy; nếu cần, Reload panel trong UXP Developer Tools.';

  // Gemini API.
  if (/gemini|api key|generativelanguage|quota|billing|api_key|permission denied/.test(d))
    return 'Lỗi Gemini API. Kiểm tra GEMINI_API_KEY trong file .env (đã điền + bật billing chưa). Hoặc tạm bỏ tích bước cần Gemini.';

  // Hết thời gian.
  if (/timeout|timed out|quá thời gian|deadline/.test(d))
    return 'Quá thời gian chờ. Thử lại; nếu sequence quá nhiều clip, chạy từng bước riêng thay vì "Chạy tất cả".';

  // Clip không có đường dẫn file media (sequence lồng / offline).
  if (/đường dẫn file media|nested|sequence lồng|media offline|video gốc|relink/.test(d))
    return 'Clip trên V1 không có file media để phân tích. Thường do bạn kéo MỘT SEQUENCE vào timeline (nested) thay vì video gốc, hoặc media bị offline. Cách sửa: đặt THẲNG file video gốc lên V1 (không lồng sequence), hoặc relink media trong Premiere, rồi "Chạy tất cả" lại.';

  // Chưa mở sequence.
  if (/no active sequence|active sequence.*null|sequence.*not|không có sequence|getactivesequence/.test(d))
    return 'Chưa mở sequence trong Premiere. Mở project + 1 sequence (có clip trên V1) rồi chạy lại.';

  // ffmpeg (render Lane-B / tách tiếng).
  if (/ffmpeg|demucs|torch|cuda|nvenc/.test(d))
    return 'Lỗi công cụ render/AI (ffmpeg/torch/Demucs). Kiểm tra cửa sổ Sidecar có lỗi đỏ không; nếu thiếu, chạy lại setup.bat.';

  return null; // không có gợi ý riêng → caller hiển thị nguyên văn detail
}
