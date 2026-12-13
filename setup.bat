@echo off
REM ============================================================
REM  DirectorAI - SETUP (cai dat toan bo tai nguyen plugin)
REM  Chay 1 LAN tren may moi sau khi copy thu muc source.
REM
REM  Cach dung:
REM     setup.bat            -> cai voi torch CUDA 12.1 (GPU GTX 10/16/20/30/40-series)
REM     setup.bat cu128      -> cho GPU 50-series / Blackwell (5070ti, 5080...)
REM
REM  PREREQ (phai cai TAY truoc - script khong cai duoc):
REM     - Premiere Pro 2026 (v26+)
REM     - Node.js >= 20      (https://nodejs.org)
REM     - Python 3.11 hoac 3.12 (https://python.org, tick "Add to PATH")
REM     - NVIDIA driver + CUDA runtime (GPU)
REM     - UXP Developer Tools (cai qua Creative Cloud) -- de nap panel
REM ============================================================
setlocal enabledelayedexpansion
cd /d "%~dp0"

set "CUDA_TAG=cu121"
if not "%~1"=="" set "CUDA_TAG=%~1"

echo.
echo ===================== DirectorAI SETUP =====================
echo  Thu muc : %cd%
echo  CUDA    : %CUDA_TAG%   (doi: setup.bat cu128  cho GPU 50-series)
echo ============================================================
echo.

REM --- 0) Kiem prereq ----------------------------------------
where node >nul 2>nul
if errorlevel 1 ( echo [LOI] Chua co Node.js. Cai >=20 tai https://nodejs.org roi chay lai. & goto :err )
where python >nul 2>nul
if errorlevel 1 ( echo [LOI] Chua co Python. Cai 3.11/3.12 ^(tick Add to PATH^) roi chay lai. & goto :err )

where pnpm >nul 2>nul
if errorlevel 1 ( echo [..] Cai pnpm... & call npm install -g pnpm@11.2.2 )
where uv >nul 2>nul
if errorlevel 1 ( echo [..] Cai uv ^(Python package manager^)... & call python -m pip install uv )

REM --- 1) .env -----------------------------------------------
if not exist ".env" (
  if exist ".env.example" ( copy /Y ".env.example" ".env" >nul )
  echo [!] DA TAO .env -- HAY MO .env va dien GEMINI_API_KEY truoc khi dung AI.
)

REM --- 2) Node deps + build (panel + server) -----------------
echo [1/6] pnpm install ^(deps Node^)...
call pnpm install
if errorlevel 1 goto :err

echo [2/6] pnpm build ^(build panel + server^)...
call pnpm build
if errorlevel 1 goto :err

REM --- 3) Python venv + deps (uv) ----------------------------
echo [3/6] uv sync ^(deps Python, tao .venv^)...
pushd apps\context-engine
call uv sync --extra dev
if errorlevel 1 ( popd & goto :err )

REM --- 4) torch GPU + panns (uv sync cai torch CPU -> ghi de GPU) ---
echo [4/6] Cai torch GPU ^(%CUDA_TAG%^) + panns_inference...
call .venv\Scripts\python.exe -m pip install --upgrade torch torchaudio torchvision --index-url https://download.pytorch.org/whl/%CUDA_TAG%
if errorlevel 1 ( echo [LOI] torch %CUDA_TAG% that bai - kiem CUDA_TAG dung GPU chua. & popd & goto :err )
call .venv\Scripts\python.exe -m pip install panns_inference
if errorlevel 1 ( popd & goto :err )

REM --- 5) Warm-up: tai san model (CLIP + PANNs) ve cache -----
echo [5/6] Tai model lan dau ^(CLIP + PANNs, vai GB - can internet^)...
call .venv\Scripts\python.exe -c "from sentence_transformers import SentenceTransformer; SentenceTransformer('clip-ViT-B-32'); print('CLIP OK')"
call .venv\Scripts\python.exe -c "import torch; print('torch', torch.__version__, '| GPU', torch.cuda.is_available(), torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'CPU')"
popd

REM --- 6) Bundle .ccx (panel) cho UDT/CC ---------------------
echo [6/6] Dong goi .ccx...
call pnpm bundle:ccx

echo.
echo ================= SETUP HOAN TAT =================
echo  1. Mo .env dien GEMINI_API_KEY (neu chua).
echo  2. Chay  run.bat  de bat server + sidecar.
echo  3. Trong Premiere: UXP Developer Tools -^> Add Plugin
echo       -^> tro toi  apps\panel\manifest.json  -^> Load.
echo     (Hoac double-click dist\installer\DirectorAI-*.ccx neu da ky cert.)
echo ==================================================
goto :eof

:err
echo.
echo [THAT BAI] Xem dong [LOI] o tren. Sua roi chay lai setup.bat.
exit /b 1
