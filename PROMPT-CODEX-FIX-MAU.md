# PROMPT CHO CODEX — Chẩn đoán & fix bug "Đổ màu + ghi tên" trên máy nhân viên DirectorAI

> Dán TOÀN BỘ nội dung dưới đây cho Codex chạy TRÊN MÁY NHÂN VIÊN. Kết thúc, Codex phải để lại 1 file báo cáo (mục 8) để kỹ sư đọc & fix cho các máy khác.

---

## 0. VAI TRÒ & MỤC TIÊU
Bạn là kỹ sư tự động hoá chạy trên **máy nhân viên** đang lỗi tính năng **"Đổ màu + ghi tên"** (và có thể "Cân màu") của plugin **DirectorAI** (add-on UXP cho Adobe Premiere Pro). Máy DEV đã fix xong ở **build 24**; máy này "update rồi vẫn lỗi". Nhiệm vụ:
1. Tự dựng công cụ điều khiển/kiểm thử trên máy này.
2. Chẩn đoán ĐÚNG THỨ TỰ (đa số ca là bundle cũ / chưa reload / sai đường dẫn load).
3. Fix tận gốc (không chắp vá).
4. Viết **1 file báo cáo** đầy đủ (mục 8).

## 1. AN TOÀN (bắt buộc)
- KHÔNG tắt/vô hiệu hoá antivirus hay bảo mật. Nếu Defender chặn script (AMSI), ĐỔI CÁCH viết, không tắt AV.
- Dừng & báo người dùng khi gặp UAC. Không nhập mật khẩu/OTP/thanh toán. Không sửa registry gây mất dữ liệu.
- Chỉ thao tác trong phạm vi DirectorAI + Premiere. Không đụng dữ liệu cá nhân.

## 2. BỐI CẢNH KỸ THUẬT (đọc kỹ)
- **Kiến trúc**: 3 tiến trình — panel UXP (chạy TRONG Premiere) ⇄ WebSocket server Node `:7778` ⇄ sidecar Python FastAPI `:8000`.
- **Bản chạy** cài ở `C:\DirectorAI`. `phien-ban.txt` = build đang có; `.dai-state.txt` = build đã cài. Bật dịch vụ: `C:\DirectorAI\run-dist.bat` (mở 2 cửa sổ đen: sidecar + server). Cập nhật: `C:\DirectorAI\AP-DUNG-UPDATE.bat` (nhảy thẳng bản mới nhất từ host `lttstudios.com/directorai/`).
- **Host Premiere mục tiêu**: PPro 26.0.x. Trên 26.0, UXP **THIẾU** API set/đọc màu per-clip trên TrackItem (`item.createSetColorLabelAction` / `getColorLabelIndex` = KHÔNG có). Màu per-mảnh vẫn làm được qua **ProjectItem + overwrite** (xem mục 6).
- **Cơ chế "Đổ màu + ghi tên"**: cắt cảnh (SED) tạo N mảnh video cùng 1 file nguồn → mỗi mảnh được tô 1 màu label theo loại + đổi tên "i·loại".

## 3. DỰNG CÔNG CỤ ĐIỀU KHIỂN/KIỂM THỬ TRÊN MÁY NÀY
Ưu tiên **điều khiển qua WS RPC** (đáng tin, không phụ thuộc click UI). Cần Node (đã có trong bản cài).
- Kiểm Node: `node -v`. Nếu thiếu, dùng node trong cây cài (pnpm/tsx đã kèm).
- **Driver test có sẵn**: `C:\DirectorAI\tools\dai-live-test.mjs`. Lệnh (chạy từ thư mục gốc cài, nơi có `node_modules` chứa `ws`):
  - `node tools/dai-live-test.mjs host` → bundleBuild + hostVersion + bảng API.
  - `node tools/dai-live-test.mjs colorprobe` → trackItem/projItem có API màu không.
  - `node tools/dai-live-test.mjs clips` → liệt kê clip timeline.
  - `node tools/dai-live-test.mjs colortest` → đổ màu + ghi tên (xoay vòng 7 loại) rồi in colored/named/errors.
  - (nếu file này KHÔNG có trên máy — bản cũ — TẠO nó, mô tả ở mục 9.)
- **Chụp màn hình an toàn (verify màu bằng mắt)**: PowerShell `System.Drawing`. ⚠️ ĐỪNG dùng mẫu `VirtualScreen`+`CopyFromScreen`+`Save` toàn màn hình — Defender bắt chữ ký `HackTool:PowerShell/EmpireGetScreenshot`. Thay bằng chụp **theo rect cửa sổ** (BoundingRectangle) hoặc 1 vùng crop nhỏ. `.ps1` phải **thuần ASCII** (PowerShell 5.1 đọc cp1252, ký tự `—`/emoji làm vỡ parse).

## 4. QUY TRÌNH CHẨN ĐOÁN — LÀM ĐÚNG THỨ TỰ (đừng bỏ bước)
> Đa số ca "update rồi vẫn lỗi" KHÔNG phải lỗi logic mà là **bundle cũ / chưa reload / sai đường dẫn**. Kiểm 3 thứ đó TRƯỚC.

**Bước A — Build thực tế đang chạy:**
1. `type C:\DirectorAI\phien-ban.txt` và `type C:\DirectorAI\.dai-state.txt`. Nếu < 24 → chạy `AP-DUNG-UPDATE.bat` để lên 24.
2. Bật `run-dist.bat`, mở Premiere + panel DirectorAI (Window → UXP/Extensions → DirectorAI), mở 1 project có sequence + clip.
3. `node tools/dai-live-test.mjs host` → đọc `bundleBuild`.
   - **Nếu `bundleBuild` < 24** = Premiere đang chạy **BUNDLE CŨ trong RAM** (UXP KHÔNG auto-reload). → **KHỞI ĐỘNG LẠI PREMIERE** (hoặc reload panel qua UXP Developer Tool), rồi chạy lại `host`. **Đây là nguyên nhân #1.**
   - Ghi lại `hostVersion` (kỳ vọng 26.0.x).

**Bước B — Đường dẫn panel Premiere đang load (CỰC QUAN TRỌNG):**
4. Panel có thể được nạp từ **đường dẫn KHÁC** với chỗ update ghi (`C:\DirectorAI\apps\panel\dist`). Kiểm:
   - UXP Developer Tool: `%APPDATA%\Adobe\Adobe UXP Developer Tool\plugins_workspace.json` → field `manifestPath`.
   - Hoặc plugin cài .ccx: tìm trong `%APPDATA%\Adobe\UXP\...` các bản `com.directorai.panel_*`.
   - **Nếu `manifestPath` KHÔNG trỏ tới `C:\DirectorAI\apps\panel\dist\manifest.json`** → Premiere đang chạy 1 bản panel KHÁC mà update không đụng tới → **gỡ bản cũ, load lại đúng `C:\DirectorAI\apps\panel\dist`** (hoặc build lại đúng chỗ đó). Ghi rõ vào báo cáo.
   - Đối chiếu `bundle.js` mtime ở đường dẫn đang load với thời điểm update.

**Bước C — Chốt năng lực API host:**
5. `node tools/dai-live-test.mjs colorprobe` → kỳ vọng trên 26.0: `trackItem_hasColorAction=false`, `projItem_hasColorAction=true`. Ghi lại nguyên văn.

**Bước D — Test thật tính năng:**
6. `node tools/dai-live-test.mjs clips` — nếu chỉ 1 clip, cắt cảnh trước: `node tools/dai-live-test.mjs call recut.splitInPlace {}` (SED tự chọn-tất-cả; clip dài thì CHẬM vài phút — chờ, poll `clips`).
7. `node tools/dai-live-test.mjs colortest` → đọc `colored`/`named`/`errors` + JOB-LOG.
   - **Chụp timeline** (mục 3) → nhìn bằng mắt: mỗi mảnh 1 màu riêng (không đè/nhấp nháy)? (26.0 KHÔNG đọc màu qua API nên phải nhìn.)
8. (nếu cần) `node tools/dai-live-test.mjs call auto.correctShots {"normalize":0.6}` → kiểm Cân màu (`corrected` phải = số clip, không "clip not found").

## 5. KỲ VỌNG SAU KHI ĐÚNG BUILD 24
- `bundleBuild=24`, colortest → `colored=N, named=N, errors=[]`, timeline mỗi mảnh 1 màu, tên "i·loại". `auto.correctShots` → `corrected=N`.
- Nếu ĐẠT như trên = máy OK, nguyên nhân trước đó là bundle cũ/chưa reload/sai path (ghi rõ đã sửa bằng cách nào).
- Nếu VẪN sai (dù bundleBuild=24) → sang mục 6 kiểm code + mục 7 fix.

## 6. CƠ CHẾ MÀU ĐÚNG (build 14 — đã verify trên host 26.0) — dùng để đối chiếu code máy này
Trong `apps/panel/src/bridge/uxp-api.ts` hàm `applyTimelineColors`, mỗi clip i PHẢI là:
```
raw = await it.getProjectItem(); cast = ClipProjectItem.cast(raw) ?? raw;   // lấy Ở ĐẦU vòng
await proj.executeTransaction(c => { c.addAction(cast.createSetInOutPointsAction(ip,op));
                                     c.addAction(cast.createSetColorLabelAction(colorIdx)); }, ...);
await proj.lockedAccess(async () => {
  const ed = SequenceEditor.getEditor(await proj.getActiveSequence());
  await proj.executeTransaction(c => c.addAction(ed.createOverwriteItemAction(raw, st, 0, -1)), ...);  // raw/st GỐC
});
```
**HAI thứ build 18-23 làm HỎNG "đúng mảnh" — nếu thấy trong code máy này = bundle cũ, phải cập nhật/sửa:**
- (a) RE-FETCH item tươi TRONG lock sau khi đổi màu (`its2[i]` → `oRaw`/`oSt`) → lệch index → **màu sai mảnh**. PHẢI bỏ, dùng `raw`/`st` gốc.
- (b) Nhánh `if (typeof it.createSetColorLabelAction === 'function') { ... trackitem ... }` — API này KHÔNG có trên 26.0 → dead code gây rối. PHẢI bỏ.

**Bug Cân màu liên quan (adapter `packages/premiere-adapter/src/uxp.ts` hàm `findTrackItem`):** khi item có `nodeId`, code cũ `continue` bỏ qua tính ID synthetic (`track:ticks:name`) mà `context.activeSequenceClips` phát ra → "Clip ... not found". Fix build 24: LUÔN tính + check CẢ synthetic lẫn nodeId (bỏ `continue`).

## 7. FIX (nếu code máy này còn sai)
- Sửa code ở **cây phát triển** (nếu máy này có cây dev) rồi `pnpm --filter @directorai/panel build` (+ `premiere-adapter typecheck`) → **reload panel** (UXP Developer Tool → Reload, hoặc restart Premiere). Nếu máy chỉ có bản cài `C:\DirectorAI` mà chưa lên 24 → cách đúng là **AP-DUNG-UPDATE.bat** để nhận bundle build 24 (đừng vá tay bản cài).
- Sau mỗi sửa: chạy lại mục 4 bước D + chụp verify. KHÔNG coi là xong khi chưa nhìn thấy màu đúng bằng mắt + `errors=[]`.
- Chạy `pnpm test` nếu sửa source (151 test server + 23 test panel phải PASS).

## 8. BÁO CÁO (BẮT BUỘC — ghi 1 file `BAO-CAO-FIX-<tên-máy>-<ngày>.md`)
Gồm đúng các mục:
1. **Máy & môi trường**: tên máy, Windows, PPro version (`hostVersion`), `phien-ban.txt`, `.dai-state.txt`, `bundleBuild` (trước & sau).
2. **Triệu chứng quan sát**: mô tả lỗi màu/tên thực tế + ảnh chụp timeline (đính kèm đường dẫn ảnh).
3. **Chẩn đoán từng bước** (A→D): mỗi bước ghi LỆNH đã chạy + KẾT QUẢ nguyên văn (host/colorprobe/colortest, manifestPath, bundle mtime).
4. **NGUYÊN NHÂN GỐC** (chọn rõ 1 hoặc nhiều): [ ] chưa update lên 24 · [ ] bundle cũ trong RAM (chưa restart Premiere) · [ ] panel load từ đường dẫn khác (`manifestPath`=…) · [ ] code còn nhánh track-item/re-fetch (bundle cũ) · [ ] khác (ghi rõ).
5. **ĐÃ SỬA GÌ & SỬA NHƯ THẾ NÀO**: từng thao tác (update/restart/gỡ panel cũ/sửa file:dòng…), lệnh đã chạy.
6. **VERIFY**: colortest sau fix (`colored/named/errors`), `auto.correctShots corrected`, ảnh timeline sau fix (đường dẫn), `pnpm test` nếu có.
7. **CÒN TỒN / KHUYẾN NGHỊ cho máy khác**: bước nào cần lặp lại cho máy nhân viên khác (vd "luôn restart Premiere sau update"), cạm bẫy gặp phải.
8. Kèm **toàn văn output** `host` + `colorprobe` + `colortest` (để kỹ sư đối chiếu).

Đặt file báo cáo ở `C:\DirectorAI\BAO-CAO-FIX-<máy>-<ngày>.md` và in đường dẫn ra cuối phiên.

## 9. (Dự phòng) `tools/dai-live-test.mjs` nếu máy chưa có
Nếu `C:\DirectorAI\tools\dai-live-test.mjs` KHÔNG tồn tại (bản cài cũ), tạo driver WS RPC tới `ws://127.0.0.1:7778` hỗ trợ: `host` (`_debug.hostInfo`), `colorprobe` (`_debug.colorProbe`), `clips` (`context.activeSequenceClips`), `colortest` (đọc số clip video → mảng nhãn xoay vòng 7 loại `['bắn nhau','nổ / cao trào','cận chiến','hành động / di chuyển','giới thiệu vũ khí','diễn / tĩnh','hài']` → gọi `recut.applyTimelineColors {labels}` → in colored/named/errors/diag), và `call <method> [jsonParams]`. Dùng package `ws` (`import WebSocket from 'ws'`), gửi JSON-RPC 2.0 `{jsonrpc:'2.0',id,method,params}`, match theo `id`. Nếu bản cài đã build 24 thì file này ĐÃ có sẵn — ưu tiên dùng bản có sẵn.

---
**Chốt**: mục tiêu là (1) đưa máy về **bundle build 24 thực sự đang chạy** (không phải chỉ `.dai-state`=24), (2) xác minh màu/tên đúng bằng RPC + mắt, (3) để lại **báo cáo** đủ để fix máy khác nhanh. Nếu chỉ đạt tới "đã update + restart Premiere là hết lỗi" thì đó CHÍNH là kết luận cần ghi rõ.
