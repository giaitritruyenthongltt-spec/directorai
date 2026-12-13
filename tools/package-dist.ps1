<#
  package-dist.ps1 — Đóng gói SẠCH bộ cài DirectorAI ra một thư mục độc lập.

  Chạy trên MÁY NGUỒN (máy này). KHÔNG xoá/sửa gì trong repo gốc — chỉ copy RA.
  Loại bỏ mọi thứ phụ thuộc môi trường máy cũ + rác + bí mật, rồi nhúng ffmpeg.

  Kết quả: một thư mục bạn copy thẳng sang máy mới, chạy CAI-DAT.bat là xong.

  Cách dùng (Windows PowerShell 5.1 — KHÔNG cần cài pwsh 7):
    powershell -ExecutionPolicy Bypass -File tools\package-dist.ps1
    powershell -ExecutionPolicy Bypass -File tools\package-dist.ps1 -Dest "D:\DirectorAI-Setup"
    powershell -ExecutionPolicy Bypass -File tools\package-dist.ps1 -Dest "D:\DirectorAI-Setup" -Zip
    powershell -ExecutionPolicy Bypass -File tools\package-dist.ps1 -NoFfmpeg   (bỏ nhúng ffmpeg, máy mới tự tải)
#>
[CmdletBinding()]
param(
  [string] $Dest = 'D:\DirectorAI-Setup',
  [switch] $Zip,
  [switch] $NoFfmpeg,
  # Gom luon cache model (~5GB: HF CLIP/MiniLM/whisper + torch htdemucs + panns) vao
  # vendor\model-cache => may moi KHONG tai lai (set-model-env.bat tro HF_HOME/TORCH_HOME).
  [switch] $WithModels,
  # BAN GIUA (~1.5-2GB): gom MODEL NHE hay dung (CLIP + whisper-base + htdemucs + panns)
  # + ffmpeg, BO torch (2.5GB, may moi tai) + whisper medium/tiny (khong dung).
  [switch] $Medium
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot   # tools\ -> repo root

Write-Host ""
Write-Host "=================== DirectorAI — DONG GOI BO CAI ===================" -ForegroundColor Cyan
Write-Host "  Nguon : $repo"
Write-Host "  Dich  : $Dest"
Write-Host "===================================================================="
Write-Host ""

if (Test-Path $Dest) {
  Write-Host "[!] Thu muc dich da ton tai. Se ghi de noi dung trung ten." -ForegroundColor Yellow
}
New-Item -ItemType Directory -Force -Path $Dest | Out-Null

# --- Robocopy: copy toan bo repo TRU cac thu muc/file phu thuoc moi truong ---
# /MIR de dich = nguon (da loc); /XD thu muc loai; /XF file loai.
$excludeDirs = @(
  'node_modules', '.venv', 'venv', 'dist', '.git', '.github', '.husky',
  '.turbo', '.ruff_cache', '.cache', '__pycache__', '.claude', '.vscode',
  '.secrets', 'future', 'press', 'social', 'samples', 'vendor',
  # Khong can khi CHAY (chi la tai lieu/dev) -> loai cho nhe goi.
  'docs', 'installer', '.changeset', 'coverage'
)
$excludeFiles = @(
  '.env', '*.log', '*.pyc', '*.tmp', 'install.log'
)

$rcArgs = @($repo, $Dest, '/MIR', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:1', '/W:1')
$rcArgs += '/XD'; $rcArgs += $excludeDirs
$rcArgs += '/XF'; $rcArgs += $excludeFiles

Write-Host "[1/4] Copy source (loai node_modules/.venv/.secrets/dist/.git...)..." -ForegroundColor Cyan
& robocopy @rcArgs | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy that bai (ma $LASTEXITCODE)." }
Write-Host "      OK" -ForegroundColor Green

# --- .env: KHONG mang key may cu sang. Bao dam chi co .env.example ---
$envFile = Join-Path $Dest '.env'
if (Test-Path $envFile) { Remove-Item $envFile -Force }
if (-not (Test-Path (Join-Path $Dest '.env.example'))) {
  Write-Host "[!] Thieu .env.example trong nguon — may moi se khong co mau .env." -ForegroundColor Yellow
}

# --- Nhung ffmpeg vao vendor\ffmpeg (de may moi khong phu thuoc PATH) ---
if (-not $NoFfmpeg) {
  Write-Host "[2/4] Nhung ffmpeg vao vendor\ffmpeg..." -ForegroundColor Cyan
  $vendor = Join-Path $Dest 'vendor\ffmpeg'
  try {
    # Chay trong tien trinh powershell con: 'exit' cua fetch khong giet script nay.
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'fetch-ffmpeg.ps1') -Dest $vendor
    if ($LASTEXITCODE -ne 0) { throw "fetch-ffmpeg exit $LASTEXITCODE" }
  } catch {
    Write-Host "[!] Khong nhung duoc ffmpeg: $_" -ForegroundColor Yellow
    Write-Host "    Khong sao — setup-dist.bat se tu tai ffmpeg tren may moi (can internet)." -ForegroundColor Yellow
  }
} else {
  Write-Host "[2/4] Bo qua nhung ffmpeg (-NoFfmpeg). May moi se tu tai khi setup." -ForegroundColor Yellow
}

# --- (Tuy chon) Gom cache model nang (~5GB) de may moi KHONG tai lai ---
if ($WithModels) {
  Write-Host "[2c] Gom cache model (HF + torch + panns) vao vendor\model-cache..." -ForegroundColor Cyan
  $mc = Join-Path $Dest 'vendor\model-cache'
  $home = $env:USERPROFILE
  $srcs = @(
    @{ src = (Join-Path $home '.cache\huggingface'); dst = (Join-Path $mc 'huggingface'); name = 'huggingface (CLIP/MiniLM/whisper)' },
    @{ src = (Join-Path $home '.cache\torch');       dst = (Join-Path $mc 'torch');       name = 'torch hub (htdemucs)' },
    @{ src = (Join-Path $home 'panns_data');         dst = (Join-Path $mc 'panns_data');  name = 'panns_data' }
  )
  foreach ($s in $srcs) {
    if (Test-Path $s.src) {
      Write-Host "      copy $($s.name)..." -ForegroundColor DarkGray
      $rc = @($s.src, $s.dst, '/MIR', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:1', '/W:1')
      & robocopy @rc | Out-Null
      if ($LASTEXITCODE -ge 8) { Write-Host "      [!] copy $($s.name) loi (ma $LASTEXITCODE)" -ForegroundColor Yellow }
    } else {
      Write-Host "      [!] nguon thieu: $($s.src) -> bo qua ($($s.name))" -ForegroundColor Yellow
    }
  }
  Write-Host "      Model-cache da gom (may moi se tro HF_HOME/TORCH_HOME ve day)." -ForegroundColor Green

  # Tier 2 — uv cache (~6GB): torch CUDA + python deps -> may moi cai TU CACHE (khong tai ~2.5GB).
  Write-Host "      copy uv-cache (torch + deps, ~6GB)..." -ForegroundColor DarkGray
  $uvSrc = Join-Path $env:LOCALAPPDATA 'uv\cache'
  $uvDst = Join-Path $Dest 'vendor\uv-cache'
  if (Test-Path $uvSrc) {
    $rc = @($uvSrc, $uvDst, '/MIR', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:1', '/W:1')
    & robocopy @rc | Out-Null
    if ($LASTEXITCODE -ge 8) { Write-Host "      [!] copy uv-cache loi (ma $LASTEXITCODE)" -ForegroundColor Yellow }
    else { Write-Host "      uv-cache da gom (may moi se tro UV_CACHE_DIR ve day)." -ForegroundColor Green }
  } else {
    Write-Host "      [!] khong thay uv cache: $uvSrc" -ForegroundColor Yellow
  }
}

# --- (Tuy chon) BAN GIUA: gom MODEL NHE (~1.5GB), BO torch + whisper medium/tiny ---
if ($Medium) {
  Write-Host "[2m] Ban GIUA — gom model nhe (CLIP + whisper-base + htdemucs + panns)..." -ForegroundColor Cyan
  $mc = Join-Path $Dest 'vendor\model-cache'
  $usr = $env:USERPROFILE
  # HF: CHI copy model can (bo whisper medium/tiny = 1.5GB, MiniLM neu co).
  $hfHubSrc = Join-Path $usr '.cache\huggingface\hub'
  $hfHubDst = Join-Path $mc 'huggingface\hub'
  $keep = @(
    'models--sentence-transformers--clip-ViT-B-32',
    'models--Systran--faster-whisper-base',
    'models--sentence-transformers--all-MiniLM-L6-v2'
  )
  foreach ($m in $keep) {
    $s = Join-Path $hfHubSrc $m
    if (Test-Path $s) {
      Write-Host "      copy HF $m..." -ForegroundColor DarkGray
      & robocopy $s (Join-Path $hfHubDst $m) /MIR /NFL /NDL /NJH /NJS /NP /R:1 /W:1 | Out-Null
    } else { Write-Host "      [i] bo qua (khong cache): $m" -ForegroundColor DarkGray }
  }
  # torch hub (htdemucs) + panns — nhe, gom het.
  foreach ($p in @(
      @{ src = (Join-Path $usr '.cache\torch'); dst = (Join-Path $mc 'torch');      n = 'torch-hub (htdemucs)' },
      @{ src = (Join-Path $usr 'panns_data');   dst = (Join-Path $mc 'panns_data'); n = 'panns' })) {
    if (Test-Path $p.src) {
      Write-Host "      copy $($p.n)..." -ForegroundColor DarkGray
      & robocopy $p.src $p.dst /MIR /NFL /NDL /NJH /NJS /NP /R:1 /W:1 | Out-Null
    }
  }
  $sz = [math]::Round(((Get-ChildItem -Recurse -File $mc -EA SilentlyContinue | Measure-Object Length -Sum).Sum / 1GB), 2)
  Write-Host "      Model nhe da gom: $sz GB (torch se tai khi cai)." -ForegroundColor Green
}

# --- Model YuNet (do mat, cho Beauty Box) — bi .gitignore nen dam bao co trong goi ---
Write-Host "[2b] Dam bao model YuNet (do mat)..." -ForegroundColor Cyan
$modelRel = 'apps\context-engine\src\directorai_context\models\face_detection_yunet_2023mar.onnx'
$srcModel = Join-Path $repo $modelRel
$dstModel = Join-Path $Dest $modelRel
if (Test-Path $dstModel) {
  Write-Host "      OK (da co trong goi qua robocopy)." -ForegroundColor Green
} elseif (Test-Path $srcModel) {
  New-Item -ItemType Directory -Force -Path (Split-Path $dstModel) | Out-Null
  Copy-Item $srcModel $dstModel -Force
  Write-Host "      Da copy model tu nguon vao goi." -ForegroundColor Green
} else {
  Write-Host "[!] Nguon KHONG co model YuNet -> thu tai vao goi..." -ForegroundColor Yellow
  try {
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'fetch-face-model.ps1') -Root $Dest
  } catch {
    Write-Host "[!] Chua co model YuNet trong goi — setup-dist.bat se tu tai tren may moi (can mang)." -ForegroundColor Yellow
  }
}

# --- MANIFEST ---
Write-Host "[3/4] Ghi MANIFEST.txt..." -ForegroundColor Cyan
$sizeMB = [math]::Round(((Get-ChildItem -Recurse -File $Dest | Measure-Object Length -Sum).Sum / 1MB), 1)
$manifest = @"
DirectorAI — bo cai dong goi
Ngay dong goi : $(Get-Date -Format 'yyyy-MM-dd HH:mm')
Nguon         : $repo
Dung luong    : $sizeMB MB
ffmpeg nhung  : $([bool](-not $NoFfmpeg))

CACH DUNG TREN MAY MOI:
  1) Cai tay (xem HUONG-DAN-CAI-DAT.docx): Premiere Pro 2026, NVIDIA driver, UXP Developer Tools.
     (Tuy chon) Beauty Box cua Digital Anarchy — CHI can neu dung tinh nang "Lam min da".
  2) Double-click  CAI-DAT.bat   (tu cai Node/Python/torch/demucs/yolo + tai model gom YuNet do-mat).
  3) Mo .env dien GEMINI_API_KEY.
  4) Chay  run-dist.bat  -> nap panel qua UXP Developer Tools (apps\panel\dist\manifest.json).
  5) doctor.bat de kiem tra (co check model YuNet + FaceDetectorYN + nhac Beauty Box).

DA KEM SAN: model YuNet do-mat (models\face_detection_yunet_2023mar.onnx), ffmpeg (neu bat).
DA LOAI KHOI GOI (tu sinh lai tren may moi):
  node_modules, .venv, dist, .git, .turbo, .secrets, future, press, social, samples, *.log, .env
"@
Set-Content -Path (Join-Path $Dest 'MANIFEST.txt') -Value $manifest -Encoding UTF8
Write-Host "      Dung luong goi: $sizeMB MB" -ForegroundColor Green

# --- Zip (tuy chon) ---
if ($Zip) {
  Write-Host "[4/4] Nen .zip..." -ForegroundColor Cyan
  $zipPath = "$Dest.zip"
  if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
  Compress-Archive -Path (Join-Path $Dest '*') -DestinationPath $zipPath
  Write-Host "      -> $zipPath" -ForegroundColor Green
} else {
  Write-Host "[4/4] Bo qua nen .zip (them -Zip neu muon 1 file)." -ForegroundColor DarkGray
}

Write-Host ""
Write-Host "================= DONG GOI HOAN TAT =================" -ForegroundColor Green
Write-Host "  Folder: $Dest"
Write-Host "  Copy folder nay sang may moi -> chay CAI-DAT.bat."
Write-Host "====================================================="
