# QUY TRÌNH DEV AUDIT VÀ PHÁT HÀNH DIRECTORAI

## 1. Ba lớp không được trộn

| Lớp | Đường dẫn | Vai trò |
|---|---|---|
| Source of truth | `D:\DirectorAI-Next\DirectorAI-Next` | sửa code, test, build và lưu Git |
| DEV live audit | cùng source D | server 7778, sidecar 8000 và UXP manifest D làm việc với Premiere thật |
| Release runtime | `C:\DirectorAI` | chỉ nhận package đã qua audit; canary/update/rollback, không sửa code trực tiếp |

Build 28 đang ở C được phân loại là **early canary chưa nghiệm thu production** vì đã phát hành trước khi khóa D-live audit gate. Không xóa bản này, nhưng không dùng nó làm bằng chứng rằng source D đã PASS.

## 2. Trình tự bắt buộc

1. Tạo/reproduce issue và lưu artifact tại `workspace/rnd/<ISSUE-ID>`.
2. Sửa code chỉ tại D; thêm regression test.
3. Commit sạch. Evidence không được sinh trên worktree bẩn.
4. Build panel với `DIRECTORAI_BUNDLE_CHANNEL=dev-d`, `DIRECTORAI_SOURCE_COMMIT=<Git HEAD>`; `DIRECTORAI_RUNTIME_CHANNEL` không thay thế bundle channel.
5. Dừng đúng tiến trình DirectorAI giữ cổng 7778/8000; chạy server và sidecar từ D.
6. Trong Adobe UXP Developer Tools, nạp `D:\DirectorAI-Next\DirectorAI-Next\apps\panel\dist\manifest.json`.
7. `_control.status` phải chứng minh server và panel cùng `dev-d`, cùng Git HEAD, adapter là `uxp`, mutation inventory là `false`.
8. Chạy test, typecheck, lint, build; capability matrix và UTF-8 exact phải PASS; đọc project/sequence/clips/tracks/markers thật và so snapshot trước/sau.
9. Chỉ khi tất cả PASS mới tạo evidence 24 giờ bằng `tools\invoke-dev-audit.ps1`.
10. Với thay đổi MCP, chạy `workspace\tools\invoke-directorai-codex-e2e.ps1`; chỉ raw event của đúng allow-list mới được dùng tính PASS, câu tổng hợp của model không thay thế evidence.
11. `PHAT-HANH.bat` kiểm tra evidence trước khi tăng build hoặc đóng gói. Sau đó mới canary C, nghiệm thu và staged rollout.

### Quy tắc restart và UDT bắt buộc

- Runtime `dev-d` hoặc bất kỳ install root nào chứa `.git` phải chặn cả kiểm tra/apply self-update; không dùng updater để đồng bộ source.
- Trước start/restart: dừng supervisor trước, rồi toàn bộ server/sidecar child thuộc đúng source root. Nếu port 7778/8000 do process không xác định giữ thì fail-closed, không kill mù.
- Chỉ báo ready khi cổng 7778 và 8000 mỗi cổng có đúng một listener và ancestry/command line chứng minh thuộc source D.
- UDT workspace phải có đúng một plugin và đúng manifest D. Trạng thái phải là `Loaded`; nếu là `Not loaded`, dùng semantic control theo role/name để chọn nút `Load`, không click tọa độ.
- `Reload All` chỉ hợp lệ khi manifest D đã ở trạng thái `Loaded`; nó không chứng minh instance cũ từ C đã đổi nguồn.
- Nếu Codex mở Adobe UXP Developer Tools, loại `ELECTRON_RUN_AS_NODE` chỉ khỏi môi trường tiến trình con UDT. Không xóa hoặc sửa biến môi trường hệ thống.
- Sau load/restart, `_control.status` bắt buộc chứng minh panel/server cùng `dev-d` và cùng Git HEAD trước mọi lệnh timeline.
- Nếu dùng `-PanelAlreadyReloaded`, bundle phải được build sẵn bằng đúng `DIRECTORAI_BUNDLE_CHANNEL=dev-d` và current HEAD trước semantic reload. Nếu audit vừa build lại bundle khác fingerprint, reload lại sau build rồi mới chạy live probe; không sửa evidence bằng tay để bỏ qua mismatch.

## 3. Lệnh chuẩn

Từ `D:\DirectorAI-Next\DirectorAI-Next`:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools\invoke-dev-audit.ps1
```

Kiểm tra riêng gate:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools\verify-dev-audit-gate.ps1
```

Không phát hành nếu gate báo thiếu, cũ, sai HEAD hoặc bất kỳ check nào không PASS. Sau một commit mới phải audit lại; evidence cũ tự mất hiệu lực.

## 4. Khi phát hiện bottleneck/bug

Không chuyển sang C để “thử cho nhanh”. Giữ input và expected result, thu log D-runtime, tạo reproduction nhỏ nhất, sửa tại D, thêm test, build lại fingerprint mới, reload UXP D và chạy lại audit. C chỉ thay đổi bằng artifact release đã ký/hash và phải có đường rollback.
