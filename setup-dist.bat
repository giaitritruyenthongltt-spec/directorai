@echo off
REM ============================================================
REM  DirectorAI - SETUP-DIST (ban phan phoi, may trang)
REM  Khac setup.bat goc: TU CAI Node/Python neu thieu (winget),
REM  TU DO GPU chon CUDA, CAI THEM demucs + ultralytics(YOLO),
REM  WARM toan bo model. KHONG dung tren may dev (dung setup.bat).
REM
REM  Cach dung:
REM     setup-dist.bat            -> tu do GPU chon cu121/cu128
REM     setup-dist.bat cu128      -> ep cu128 (GPU 50-series/Blackwell)
REM
REM  CAI TAY TRUOC (script khong cai duoc - xem HUONG-DAN-CAI-DAT.docx):
REM     - Premiere Pro 2026 (v26+)
REM     - NVIDIA driver moi (torch da kem CUDA, KHONG can CUDA Toolkit rieng)
REM     - UXP Developer Tools (qua Creative Cloud)
REM ============================================================
setlocal enabledelayedexpansion
cd /d "%~dp0"
set "ROOT=%~dp0"
title DirectorAI - Cai dat

set "FORCE_TAG="
if not "%~1"=="" set "FORCE_TAG=%~1"
set "NEED_RESTART=0"

echo.
echo ===================== DirectorAI SETUP-DIST =====================
echo  Thu muc : %cd%
echo ================================================================
echo.

REM ============================================================
REM  0) BOOTSTRAP - tu cai Node / Python neu thieu (winget)
REM ============================================================
echo [0/8] Kiem tra phan mem nen (Node, Python)...

where winget >nul 2>nul
set "HAS_WINGET=%errorlevel%"

REM  Nap PATH moi nhat tu registry ngay tu dau (phong khi may vua cai tool o phien truoc).
call :refresh_path

call :ensure_tool node "OpenJS.NodeJS.LTS" "Node.js"
call :ensure_tool python "Python.Python.3.11" "Python 3.11"

if "%NEED_RESTART%"=="1" (
  echo.
  echo ============================================================
  echo  [x] Vua cai phan mem nen nhung phien hien tai van chua thay.
  echo      HAY DONG cua so nay va CHAY LAI  CAI-DAT.bat  ^(hoac setup-dist.bat^).
  echo ============================================================
  pause
  exit /b 0
)

REM Xac nhan ca hai da chay duoc
where node >nul 2>nul || ( echo [LOI] Van chua co Node.js. Cai tay tu https://nodejs.org roi chay lai. & goto :err )
where python >nul 2>nul || ( echo [LOI] Van chua co Python. Cai tay 3.11/3.12 ^(tick Add to PATH^) roi chay lai. & goto :err )

where pnpm >nul 2>nul || ( echo [..] Cai pnpm... & call npm install -g pnpm@11.2.2 & call :refresh_path )

REM  uv: cai KHONG phu thuoc Python (tranh loi "Python was not found ... Microsoft
REM  Store" khi 'python' chi la alias-stub cua Store). uv tu quan ly Python cho .venv.
where uv >nul 2>nul
if errorlevel 1 (
  if "%HAS_WINGET%"=="0" (
    echo [..] Cai uv qua winget...
    call winget install -e --id astral-sh.uv --accept-source-agreements --accept-package-agreements
  ) else (
    echo [..] Cai uv qua trinh cai chinh thuc astral.sh...
    call :install_uv_standalone
  )
  REM  winget dat uv.exe trong WinGet\Packages (KHONG phai Links) -> phai nap lai
  REM  PATH tu registry + tim truc tiep file uv.exe. Xem :refresh_path.
  call :refresh_path
)
where uv >nul 2>nul || ( echo [LOI] Cai uv that bai. Kiem internet roi chay lai. & goto :err )

REM  Bao dam uv co Python 3.11 de tao .venv (tai ve neu may chua co Python that su).
REM  Loi "Missing ... minor version link" cua uv la LANH TINH (thieu quyen tao
REM  symlink tren Windows) -> nuot stderr; 'uv sync' ben duoi van tu tai/dung 3.11.
echo [i] Bao dam Python 3.11 cho uv...
call uv python install 3.11 >nul 2>nul

REM  Tro cache MODEL + DEPS ve bundle SOM (truoc khi build .venv) -> uv dung uv-cache
REM  goi kem (torch + deps khong tai lai), warm dung HF_HOME bundle. Thieu bundle -> tai binh thuong.
if exist "%ROOT%set-model-env.bat" call "%ROOT%set-model-env.bat"

REM ============================================================
REM  1) .env tu mau
REM ============================================================
if not exist ".env" (
  if exist ".env.example" ( copy /Y ".env.example" ".env" >nul )
  echo [x] DA TAO .env -- nho mo .env dien GEMINI_API_KEY truoc khi dung AI.
)

REM ============================================================
REM  2) ffmpeg - dung ban nhung trong vendor\ffmpeg, thieu thi tu tai
REM ============================================================
echo [1/8] Kiem tra ffmpeg ^(vendor\ffmpeg^)...
if not exist "vendor\ffmpeg\ffmpeg.exe" (
  echo [..] Chua co ffmpeg nhung -^> dang tai...
  powershell -NoProfile -ExecutionPolicy Bypass -File "tools\fetch-ffmpeg.ps1" -Dest "vendor\ffmpeg"
  if errorlevel 1 ( echo [LOI] Tai ffmpeg that bai. Kiem internet roi chay lai. & goto :err )
)
set "PATH=%cd%\vendor\ffmpeg;%PATH%"
echo      ffmpeg OK.

REM ============================================================
REM  3) Node deps + build
REM ============================================================
echo [2/8] pnpm install...
call pnpm install
if errorlevel 1 goto :err

REM  Don .tsbuildinfo cu TRUOC khi build: neu bundle lo kem theo (nam o goc package,
REM  KHONG trong dist nen /XD dist khong loai duoc), 'tsc -b' tuong "da build" -> KHONG
REM  emit dist -> server build loi TS6305. Xoa = ep build sach lai. Idempotent, an toan.
echo [i] Don .tsbuildinfo cu ^(bao dam build sach^)...
del /s /q "%ROOT%packages\*.tsbuildinfo" >nul 2>nul
del /s /q "%ROOT%apps\*.tsbuildinfo" >nul 2>nul

echo [3/8] pnpm build ^(panel + server^)...
call pnpm build
if errorlevel 1 goto :err

REM ============================================================
REM  4) Python venv + deps
REM ============================================================
echo [4/8] uv sync ^(tao .venv^)...
pushd apps\context-engine
REM  Idempotent: neu .venv da co thi BO QUA uv sync. Ly do: uv sync dong bo venv
REM  ve dung lockfile -> se XOA torch GPU + demucs/ultralytics/panns (khong nam
REM  trong pyproject) o moi lan chay. Bo qua de giu nguyen, chay lai nhanh.
if exist ".venv\Scripts\python.exe" (
  REM  .venv da co: KHONG dung 'uv sync' (no dong bo torch ve ban CPU trong lock,
  REM  mat GPU). Dung 'uv pip install -e' (ADDITIVE): cai thu vien MOI trong
  REM  pyproject nhung GIU nguyen torch GPU + demucs/ultralytics/panns. Buoc [5]
  REM  ben duoi con la luoi an toan (tu cai lai torch GPU neu bi dong).
  echo      [i] .venv da co -^> uv pip install -e . ^(cai lib moi, giu torch GPU^)...
  call uv pip install --python ".venv\Scripts\python.exe" -e ".[dev]"
  if errorlevel 1 ( echo      [x] uv pip install -e bao loi - thu vien moi co the chua cai du. Kiem tra/chay lai setup-dist. )
) else (
  call uv sync --extra dev
  if errorlevel 1 ( popd & goto :err )
)

REM ---- 4b) Chon CUDA tag ----
set "CUDA_TAG=cu121"
if not "%FORCE_TAG%"=="" (
  set "CUDA_TAG=%FORCE_TAG%"
  echo [i] Dung CUDA do ban ep: !CUDA_TAG!
) else (
  echo [i] Tu do GPU de chon CUDA...
  for /f "usebackq delims=" %%C in (`powershell -NoProfile -Command "$c=(& nvidia-smi --query-gpu=compute_cap --format=csv,noheader 2>$null | Select-Object -First 1); if($c){[int]($c.Trim().Split('.')[0])}else{0}"`) do set "CC_MAJOR=%%C"
  if not defined CC_MAJOR set "CC_MAJOR=0"
  if !CC_MAJOR! GEQ 10 ( set "CUDA_TAG=cu128" ) else ( set "CUDA_TAG=cu121" )
  echo [i] compute capability major=!CC_MAJOR!  -^>  CUDA=!CUDA_TAG!
)

REM  Ghi tag GPU cho dashboard (AP-DUNG-UPDATE doc lai de bao ve web).
> "%ROOT%.dai-gpu.txt" echo !CUDA_TAG!

echo [5/8] Cai torch GPU ^(!CUDA_TAG!^)...
REM  Idempotent: neu torch GPU da san sang thi bo qua (tranh tai lai ~2.5GB).
.venv\Scripts\python.exe -c "import torch,sys; sys.exit(0 if torch.cuda.is_available() else 1)" >nul 2>nul
if not errorlevel 1 (
  echo      [OK] torch GPU da co -^> bo qua.
) else (
  REM  Dung "uv pip" (KHONG "python -m pip"): venv do uv tao KHONG co san pip.
  call uv pip install --python ".venv\Scripts\python.exe" --upgrade torch torchaudio torchvision --index-url https://download.pytorch.org/whl/!CUDA_TAG!
  if errorlevel 1 ( echo [LOI] torch !CUDA_TAG! that bai. GPU cu thu: setup-dist.bat cu121 ; 50-series: setup-dist.bat cu128 & popd & goto :err )
)

echo [6/8] Cai ML phu ^(panns + demucs + ultralytics/YOLO^)...
REM  Cai SAU torch GPU de khong bi keo ve torch CPU. Idempotent: bo qua neu da co.
REM  Dung find_spec (KHONG 'import') vi import panns_inference co side-effect tai
REM  data luc import -> se bao thieu sai. find_spec chi kiem goi DA cai hay chua.
.venv\Scripts\python.exe -c "import importlib.util as u,sys; sys.exit(0 if all(u.find_spec(m) for m in ['panns_inference','demucs','ultralytics']) else 1)" >nul 2>nul
if not errorlevel 1 (
  echo      [OK] panns + demucs + ultralytics da co -^> bo qua.
) else (
  REM  Dung "uv pip" (venv do uv tao khong co pip). torch da cai san -> khong bi keo CPU.
  call uv pip install --python ".venv\Scripts\python.exe" panns_inference demucs ultralytics
  if errorlevel 1 ( echo [x] Mot vai goi ML phu cai loi - tinh nang tach nhac/YOLO co the bi gioi han. & echo     ^(Recut van chay; chay lai setup neu can day du.^) )
)

REM ============================================================
REM  7) Warm model (tai san ve cache - best effort)
REM ============================================================
echo [7/8] Tai/warm model lan dau ^(CLIP, MiniLM, PANNs, whisper, htdemucs, yolov8n^)...
REM  Neu goi kem model-cache -> tro HF_HOME/TORCH_HOME + copy panns -> warm chi VERIFY,
REM  KHONG tai lai (tiet kiem ~5GB + thoi gian). Khong kem -> tai binh thuong.
if exist "%ROOT%set-model-env.bat" call "%ROOT%set-model-env.bat"
echo      ^(Neu KHONG goi kem model: lan dau co the lai vai GB - can internet. Loi tung phan khong chan setup.^)
REM  panns_inference tai du lieu bang 'wget' (Windows KHONG co wget) -> import loi.
REM  Tai san CSV (bat buoc de import) + checkpoint (de AudioTagging chay) bang PowerShell.
call :fetch_panns_data
REM  Model YuNet (do mat, cho Beauty Box lam min da). Bi .gitignore -> bao dam co.
echo      Bao dam model YuNet (do mat cho Beauty Box)...
call :fetch_face_model
call :warm "from sentence_transformers import SentenceTransformer; SentenceTransformer('clip-ViT-B-32')"        "CLIP"
call :warm "from sentence_transformers import SentenceTransformer; SentenceTransformer('all-MiniLM-L6-v2')"     "MiniLM"
call :warm "from faster_whisper import WhisperModel; WhisperModel('base')"                                      "whisper-base"
call :warm "from panns_inference import AudioTagging; AudioTagging(checkpoint_path=None)"                        "PANNs"
call :warm "from demucs.pretrained import get_model; get_model('htdemucs')"                                      "htdemucs"
call :warm "from ultralytics import YOLO; YOLO('yolov8n.pt')"                                                    "yolov8n"
call .venv\Scripts\python.exe -c "import torch; print('torch', torch.__version__, '| GPU', torch.cuda.is_available(), (torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'CPU'))"
popd

REM ============================================================
REM  8) Dong goi .ccx (panel) + kiem tra suc khoe
REM ============================================================
echo [8/8] Dong goi .ccx + kiem tra...
call pnpm bundle:ccx

echo.
echo ================= SETUP HOAN TAT =================
echo  1. Mo .env dien GEMINI_API_KEY (neu chua).
echo  2. Premiere: Edit -^> Preferences -^> Plugins -^> tick
echo     "Enable developer mode" -^> khoi dong lai Premiere ^(1 lan/may^).
echo  3. Chay  run-dist.bat  de bat server + sidecar.
echo  4. Premiere: UXP Developer Tools -^> Add Plugin
echo       -^> apps\panel\dist\manifest.json  -^> Load ^(ban da build^)
echo       -^> mo panel o  Window -^> UXP Plugins -^> DirectorAI.
echo ==================================================
echo.
echo Chay kiem tra suc khoe (doctor)...
call "%~dp0doctor.bat"
goto :eof


REM ============================================================
REM  HAM PHU
REM ============================================================

:ensure_tool
REM  %1 = lenh kiem tra ; %2 = winget id ; %3 = ten hien thi
where %~1 >nul 2>nul
if not errorlevel 1 ( echo      [OK] %~3 da co. & exit /b 0 )
echo      [..] Thieu %~3.
if not "%HAS_WINGET%"=="0" (
  echo      [LOI] Khong co winget de tu cai. Hay cai tay %~3 roi chay lai.
  exit /b 0
)
echo      [..] Tu cai %~3 qua winget...
call winget install -e --id %~2 --accept-source-agreements --accept-package-agreements
REM  Nap lai PATH tu registry ngay trong phien -> khoi bat nguoi dung restart.
call :refresh_path
where %~1 >nul 2>nul && ( echo      [OK] %~3 da cai xong. & exit /b 0 )
echo      [x] %~3 vua cai nhung phien hien tai chua thay -^> can mo lai cua so.
set "NEED_RESTART=1"
exit /b 0

:refresh_path
REM  Nap lai PATH tu registry (Machine + User) NGAY trong phien cmd dang chay,
REM  thay vi bat nguoi dung dong/mo lai cua so. Dung sau moi lan cai tool moi.
REM  Goc re loi "where uv fail sau winget install": winget ghi PATH vao registry
REM  nhung phien cmd hien tai khong tu nap lai.
for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command "[Environment]::GetEnvironmentVariable('Path','Machine')+';'+[Environment]::GetEnvironmentVariable('Path','User')"`) do set "PATH=%%P"
REM  Bo sung cac vi tri tool hay nam (phong khi registry chua kip cap nhat):
REM    - WinGet\Links            : shim cua nhieu goi winget
REM    - .local\bin / .cargo\bin : uv standalone / cargo
REM    - %APPDATA%\npm           : pnpm cai qua npm -g
set "PATH=%LOCALAPPDATA%\Microsoft\WinGet\Links;%USERPROFILE%\.local\bin;%USERPROFILE%\.cargo\bin;%APPDATA%\npm;%PATH%"
REM  uv qua winget nam trong WinGet\Packages\astral-sh.uv_* (KHONG co shim o Links)
REM  -> tim truc tiep uv.exe va them thu muc chua no vao PATH.
where uv >nul 2>nul
if errorlevel 1 if exist "%LOCALAPPDATA%\Microsoft\WinGet\Packages" (
  for /f "delims=" %%U in ('where /r "%LOCALAPPDATA%\Microsoft\WinGet\Packages" uv.exe 2^>nul') do set "PATH=%%~dpU;%PATH%"
)
exit /b 0

:install_uv_standalone
REM  Dau '|' nam trong ngoac kep -> cmd KHONG hieu la pipe (khong can ^ escape o day).
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://astral.sh/uv/install.ps1 | iex"
exit /b 0

:warm
REM  %1 = doan python ; %2 = nhan
call .venv\Scripts\python.exe -c %1 >nul 2>nul
if errorlevel 1 ( echo      [x] %~2 warm loi ^(se tu tai khi dung lan dau^). ) else ( echo      [OK] %~2 )
exit /b 0

:fetch_panns_data
REM  panns_inference tu tai data bang 'wget' (Windows khong co) -> import loi.
REM  Giao cho fetch-panns.ps1 tai (PowerShell, co kiem kich thuoc + atomic).
REM  Dung file .ps1 rieng de tranh dau dac biet trong URL/chuoi pha parser cmd.
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%tools\fetch-panns.ps1"
exit /b 0

:fetch_face_model
REM  Tai model YuNet (do mat) neu thieu. Loi khong chan setup (chi mat lam-min-da).
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%tools\fetch-face-model.ps1"
exit /b 0

:err
echo.
echo [THAT BAI] Xem dong [LOI] o tren. Sua roi chay lai setup-dist.bat.
pause
exit /b 1
