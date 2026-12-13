@echo off
REM ============================================================
REM  set-model-env.bat — Tro cache model ve BUNDLE (vendor\model-cache)
REM  neu co => KHONG tai lai, KHONG phu thuoc cache ~/.cache cua may cu.
REM  Goi (call) tu setup-dist.bat + run-sidecar-dist.bat. KHONG setlocal
REM  (de bien HF_HOME/TORCH_HOME giu lai cho tien trinh cha).
REM  Yeu cau: bien ROOT da set (thu muc goc, co dau \ cuoi). Neu chua -> tu suy.
REM ============================================================
if not defined ROOT set "ROOT=%~dp0"

if exist "%ROOT%vendor\model-cache\huggingface" (
  set "HF_HOME=%ROOT%vendor\model-cache\huggingface"
  set "HF_HUB_OFFLINE=0"
  echo [i] HF_HOME -^> bundle ^(khoi tai lai CLIP/MiniLM/whisper^).
)
if exist "%ROOT%vendor\model-cache\torch" (
  set "TORCH_HOME=%ROOT%vendor\model-cache\torch"
  echo [i] TORCH_HOME -^> bundle ^(htdemucs^).
)

REM  uv cache goi kem -> torch CUDA + deps cai TU CACHE (khong tai ~2.5GB), thieu moi tai.
if exist "%ROOT%vendor\uv-cache" (
  set "UV_CACHE_DIR=%ROOT%vendor\uv-cache"
  echo [i] UV_CACHE_DIR -^> bundle ^(torch + deps offline-first^).
)

REM  panns_inference doc tu %USERPROFILE%\panns_data (KHONG theo env) -> copy 1 lan neu thieu.
if exist "%ROOT%vendor\model-cache\panns_data\class_labels_indices.csv" (
  if not exist "%USERPROFILE%\panns_data\class_labels_indices.csv" (
    echo [i] Copy panns_data -^> %USERPROFILE%\panns_data ^(1 lan^)...
    robocopy "%ROOT%vendor\model-cache\panns_data" "%USERPROFILE%\panns_data" /E /NFL /NDL /NJH /NJS /NP >nul
  )
)
exit /b 0
