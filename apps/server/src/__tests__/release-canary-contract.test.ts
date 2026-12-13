import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const rootFile = (name: string): string =>
  readFileSync(resolve(import.meta.dirname, '../../../../', name), 'utf8');

describe('local canary release contract', () => {
  it('keeps audit, signing, and artifact verification ahead of the no-publish branch', () => {
    const script = rootFile('PHAT-HANH.bat');
    const auditGate = script.indexOf('verify-dev-audit-gate.ps1');
    const artifactGate = script.indexOf('verify-release-artifact.ps1');
    const localBranch = script.indexOf('if defined DAI_LOCAL_CANARY goto :local_canary_done');
    const sourceStamp = script.indexOf('Dong dau build=!NEWBUILD! vao phien-ban.txt');

    expect(auditGate).toBeGreaterThanOrEqual(0);
    expect(artifactGate).toBeGreaterThan(auditGate);
    expect(localBranch).toBeGreaterThan(artifactGate);
    expect(sourceStamp).toBeGreaterThan(localBranch);

    const localBlock = script.slice(script.lastIndexOf(':local_canary_done'));
    expect(localBlock).toContain('KHONG upload; KHONG thay doi phien-ban.txt');
    expect(localBlock).not.toContain('curl ');
    expect(localBlock).not.toMatch(/>\s*"%VERFILE%"/i);
  });

  it('allows a process-scoped canary endpoint without changing the production default', () => {
    const script = rootFile('AP-DUNG-UPDATE.bat');

    expect(script).toContain(
      'if not defined DAI_BASEURL set "DAI_BASEURL=https://lttstudios.com/directorai"'
    );
    expect(script).toContain('set "BASEURL=%DAI_BASEURL%"');
    expect(script).toContain('curl -sS -f "%BASEURL%/latest.json');
    expect(script).toContain('curl -sS -f "%BASEURL%/%SRCFILE%');
    expect(script).toContain('call pnpm build --force');
    expect(script).not.toMatch(/call pnpm build\s*\r?\n/i);
  });

  it('discovers current-HEAD audit evidence instead of pinning an old issue path', () => {
    const script = rootFile('tools/verify-dev-audit-gate.ps1');

    expect(script).not.toContain('I-019-directorai-dev-runtime-separation');
    expect(script).toContain("-Filter 'directorai-dev-audit-pass.json'");
    expect(script).toContain('[string]$candidateValue.sourceHead -eq $head');
    expect(script).toContain('Sort-Object AuditedAt -Descending');
  });
});
