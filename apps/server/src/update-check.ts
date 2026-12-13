/**
 * Pha 3 — Auto-check cap nhat tu web (phia SERVER).
 *
 * - `checkForUpdate()`: doc build local (.dai-state.txt o thu muc cai = process.cwd())
 *   + fetch latest.json tren host -> so sanh -> {available, localBuild, webBuild, ...}.
 *   Panel goi khi mo de hien banner "co ban moi".
 * - `applyUpdate()`: sinh AP-DUNG-UPDATE.bat (cua so rieng, detached) -> tu cap nhat.
 *   Panel goi khi nguoi dung bam "Cap nhat".
 *
 * Base URL doi qua env DIRECTORAI_UPDATE_URL (mac dinh host lttstudios).
 */
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const UPDATE_BASE = process.env.DIRECTORAI_UPDATE_URL ?? 'https://lttstudios.com/directorai';

/**
 * Tim THU MUC CAI (root) that su — KHONG dua vao process.cwd().
 * run-dist chay: `cd C:\DirectorAI && pnpm --filter server serve` -> pnpm doi
 * cwd sang apps\server, nhung dat INIT_CWD = C:\DirectorAI. Vi vay cwd() SAI.
 * Uu tien: DIRECTORAI_HOME -> INIT_CWD -> di nguoc tu cwd tim AP-DUNG-UPDATE.bat
 * (file nay chi nam o root thu muc cai). Cuoi cung fallback cwd().
 */
function resolveInstallRoot(): string {
  const marker = (d: string): boolean =>
    existsSync(path.join(d, 'AP-DUNG-UPDATE.bat')) || existsSync(path.join(d, '.dai-state.txt'));
  for (const c of [process.env.DIRECTORAI_HOME, process.env.INIT_CWD]) {
    if (c && marker(c)) return c;
  }
  let d = process.cwd();
  for (let i = 0; i < 6; i++) {
    if (marker(d)) return d;
    const parent = path.dirname(d);
    if (parent === d) break;
    d = parent;
  }
  return process.env.DIRECTORAI_HOME ?? process.env.INIT_CWD ?? process.cwd();
}

export interface UpdateCheckResult {
  available: boolean;
  localBuild: number;
  webBuild: number;
  blocked?: boolean;
  version?: string;
  notes?: string;
  error?: string;
}

export interface UpdateSafetyInput {
  runtimeChannel?: string;
  gitWorktree: boolean;
}

export interface UpdateSafetyResult {
  allowed: boolean;
  reason?: 'DEV_RUNTIME_CHANNEL' | 'GIT_WORKTREE';
}

/**
 * The self-updater is only for an installed runtime. A DEV process must never
 * unpack a release over a Git checkout, even if it was started from that root.
 */
export function evaluateUpdateSafety(input: UpdateSafetyInput): UpdateSafetyResult {
  const channel = String(input.runtimeChannel ?? '').trim().toLowerCase();
  if (channel && channel !== 'release') {
    return { allowed: false, reason: 'DEV_RUNTIME_CHANNEL' };
  }
  if (input.gitWorktree) return { allowed: false, reason: 'GIT_WORKTREE' };
  return { allowed: true };
}

function updateSafetyForRoot(root: string): UpdateSafetyResult {
  return evaluateUpdateSafety({
    runtimeChannel: process.env.DIRECTORAI_RUNTIME_CHANNEL,
    gitWorktree: existsSync(path.join(root, '.git')),
  });
}

/**
 * Doc build da cai tu .dai-state.txt (root = thu muc cai). 0 neu chua co file.
 * BEN: neu file CO nhung chua thay 'build=' (co the updater DANG ghi lai file ->
 * doc trung cua so trong -> tranh bao build 0 gia) -> RETRY 1 lan sau 150ms.
 */
async function readLocalBuild(root: string): Promise<number> {
  const file = path.join(root, '.dai-state.txt');
  for (let attempt = 0; attempt < 2; attempt++) {
    let txt: string;
    try {
      txt = await readFile(file, 'utf8');
    } catch {
      return 0; // khong co file (vd may dev) -> 0 that su
    }
    const m = txt.match(/^\s*build\s*=\s*(\d+)/m);
    if (m) return parseInt(m[1]!, 10);
    if (attempt === 0) await new Promise((r) => setTimeout(r, 150)); // ghi do -> thu lai
  }
  return 0;
}

/** So build local vs latest.json tren host. Loi mang -> available:false (khong chan viec). */
export async function checkForUpdate(): Promise<UpdateCheckResult> {
  const root = resolveInstallRoot();
  const localBuild = await readLocalBuild(root);
  const safety = updateSafetyForRoot(root);
  if (!safety.allowed) {
    return {
      available: false,
      localBuild,
      webBuild: localBuild,
      blocked: true,
      error: `DIRECTORAI_UPDATE_BLOCKED_${safety.reason}`,
    };
  }
  try {
    const res = await fetch(`${UPDATE_BASE}/latest.json?t=${Date.now()}`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      return { available: false, localBuild, webBuild: localBuild, error: `HTTP ${res.status}` };
    }
    const j = (await res.json()) as { build?: number; version?: string; notes?: string };
    const webBuild = Number(j.build ?? 0);
    return {
      available: Number.isFinite(webBuild) && webBuild > localBuild,
      localBuild,
      webBuild,
      version: j.version,
      notes: j.notes,
    };
  } catch (e) {
    return {
      available: false,
      localBuild,
      webBuild: localBuild,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/**
 * Sinh AP-DUNG-UPDATE.bat trong 1 cua so rieng (detached) -> no tu tai/build/restart.
 * Server khong cho (unref). Chi chay tren Windows.
 */
export function applyUpdate(): { spawned: boolean; error?: string } {
  const root = resolveInstallRoot();
  const safety = updateSafetyForRoot(root);
  if (!safety.allowed) {
    return { spawned: false, error: `DIRECTORAI_UPDATE_BLOCKED_${safety.reason}` };
  }
  const bat = path.join(root, 'AP-DUNG-UPDATE.bat');
  if (!existsSync(bat)) {
    return { spawned: false, error: `khong tim thay AP-DUNG-UPDATE.bat tai ${root}` };
  }
  try {
    // cmd /c start "" "<bat>"  -> mo cua so moi chay bat, khong khoa server.
    const child = spawn('cmd.exe', ['/c', 'start', '""', bat], {
      cwd: root,
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      // Ep updater cap nhat DUNG thu muc server dang chay (khong dua vao mac dinh C:\DirectorAI).
      env: { ...process.env, DIRECTORAI_HOME: root },
    });
    child.unref();
    return { spawned: true };
  } catch (e) {
    return { spawned: false, error: e instanceof Error ? e.message : String(e) };
  }
}
