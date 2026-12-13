# DirectorAI — Công thức COPY plugin sang máy mới (Phương án 2: standalone)

> Mỗi máy chạy đủ 3 tầng tại chỗ (Panel + Server + Sidecar GPU). Không phụ thuộc máy khác.
> Đọc clip ở **local máy đó** → không có bug đọc-file-qua-mạng.

---

## A. CHUẨN BỊ MÁY MỚI (cài tay 1 lần — script KHÔNG cài hộ được)

| Thứ | Ghi chú |
|---|---|
| **Premiere Pro 2026** (v26+) | bắt buộc |
| **Node.js ≥ 20** | https://nodejs.org (bản LTS) |
| **Python 3.11 hoặc 3.12** | https://python.org — **tick "Add Python to PATH"** |
| **NVIDIA driver + CUDA** | máy phải có **GPU NVIDIA** |
| **UXP Developer Tools** | cài qua Creative Cloud → để nạp panel |

---

## B. COPY THƯ MỤC (chỉ copy SOURCE — KHÔNG copy môi trường máy cũ)

Copy cả thư mục dự án **TRỪ** các thư mục sau (chúng chứa đường dẫn máy cũ → hỏng nếu copy, sẽ tự tạo lại):
```
node_modules\        ❌ đừng copy
apps\**\node_modules\ ❌
.venv\  /  venv\      ❌ (môi trường Python — tạo lại trên máy mới)
dist\                ❌ (build lại)
.cache\  __pycache__\ ❌
```
> Mẹo: nếu dùng git → `git clone` ra máy mới là sạch sẵn (các thư mục trên đã trong `.gitignore`).
> Nếu copy tay → copy xong **xóa** các thư mục trên ở máy mới.

---

## C. CÀI ĐẶT — 1 lệnh

Mở **Command Prompt** trong thư mục dự án, chạy:
```
setup.bat
```
- GPU đời cũ→mới (GTX 10/16/20, RTX 30/40): để mặc định.
- **GPU 50-series (5070ti/Blackwell):** chạy `setup.bat cu128`

`setup.bat` tự làm: cài pnpm/uv → `pnpm install` → build → tạo `.venv` + deps Python → **cài torch GPU đúng CUDA** → tải model (CLIP + PANNs, ~vài GB, cần internet) → đóng `.ccx`.

> ⏱ Lần đầu **~10–30 phút** (tải torch + models). Các lần sau không cần chạy lại setup.

**Sau setup:** mở file `.env` → điền `GEMINI_API_KEY=...` (key Gemini có bật billing).

---

## D. CHẠY — mỗi lần dùng

```
run.bat
```
Bật 2 cửa sổ: **Sidecar** (:8000) + **Server** (:7778). Chờ ~30–60s (sidecar load model). Đóng 2 cửa sổ = tắt dịch vụ.

---

## E. NẠP PANEL vào Premiere (1 lần)

**Cách 1 — UXP Developer Tools (không cần cert):**
1. Mở **UXP Developer Tools**
2. **Add Plugin** → trỏ tới `apps\panel\manifest.json`
3. Bấm 3-chấm → **Load** → panel hiện trong Premiere (Window → Extensions → DirectorAI)

**Cách 2 — .ccx đã ký (double-click, nếu có Adobe cert):**
- Ký: `pwsh tools\sign-ccx.ps1 -CcxPath dist\installer\DirectorAI-*.ccx -CertPath your.p12 -CertPassword ...`
- Double-click file `.ccx` → Creative Cloud tự cài.

---

## F. KIỂM TRA OK
- Panel KHÔNG báo "📡 Đang kết nối server" → server :7778 đã chạy ✓
- Tab Tự động: banner hiện tên sequence + số clip → sidecar OK ✓
- Bấm "Phân tích cảnh quay" (Tách & Tái dựng) → có nhãn/màu → Gemini + GPU OK ✓

## G. LỖI THƯỜNG GẶP
| Lỗi | Nguyên nhân / Fix |
|---|---|
| `torch ... cu128 that bai` | GPU không khớp CUDA_TAG. GPU cũ → `setup.bat` (cu121); 50-series → `setup.bat cu128` |
| Sidecar chạy nhưng `GPU False` | torch bản CPU — chạy lại bước torch GPU trong setup; KIỂM driver NVIDIA |
| Panel "Đang kết nối server" mãi | server :7778 chưa chạy → chạy `run.bat`; firewall chặn localhost? |
| Phân tích báo lỗi Gemini | `.env` thiếu `GEMINI_API_KEY` hoặc key chưa bật billing |
| "Plugin signature invalid" khi cài .ccx | .ccx chưa ký → dùng UXP Developer Tools (Cách 1) |

---

## H. Chi phí
- Phần mềm: **0đ** (torch/CLIP/PANNs/Node mã nguồn mở).
- **Gemini API**: trả theo lượt (rất rẻ, ~vài trăm đ/video).
- Premiere: license sẵn của máy.
