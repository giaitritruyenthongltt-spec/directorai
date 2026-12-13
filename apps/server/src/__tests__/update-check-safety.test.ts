import { describe, expect, it } from 'vitest';
import { evaluateUpdateSafety } from '../update-check.js';

describe('DirectorAI self-update target safety', () => {
  it('blocks every non-release runtime channel', () => {
    expect(evaluateUpdateSafety({ runtimeChannel: 'dev-d', gitWorktree: false })).toEqual({
      allowed: false,
      reason: 'DEV_RUNTIME_CHANNEL',
    });
    expect(evaluateUpdateSafety({ runtimeChannel: 'staging', gitWorktree: false }).allowed).toBe(
      false
    );
  });

  it('blocks a Git checkout even when the channel is missing or release', () => {
    expect(evaluateUpdateSafety({ gitWorktree: true })).toEqual({
      allowed: false,
      reason: 'GIT_WORKTREE',
    });
    expect(evaluateUpdateSafety({ runtimeChannel: 'release', gitWorktree: true }).allowed).toBe(
      false
    );
  });

  it('allows only an installed non-Git release runtime', () => {
    expect(evaluateUpdateSafety({ runtimeChannel: 'release', gitWorktree: false })).toEqual({
      allowed: true,
    });
    expect(evaluateUpdateSafety({ gitWorktree: false })).toEqual({ allowed: true });
  });
});
