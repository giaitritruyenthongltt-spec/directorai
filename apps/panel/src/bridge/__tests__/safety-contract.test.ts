import { describe, expect, it } from 'vitest';
import { normalizeWindowsPath, validateSafeSaveRequest } from '../safety-contract.js';

describe('fail-closed Premiere save contract', () => {
  it('accepts an explicit project path and sequence identity', () => {
    expect(
      validateSafeSaveRequest({
        expectedProjectPath: 'D:\\jobs\\clean.prproj',
        expectedSequenceId: 'sequence-guid',
        reason: 'Scene Edit Detection\nverified',
      })
    ).toEqual({
      expectedProjectPath: 'D:\\jobs\\clean.prproj',
      expectedSequenceId: 'sequence-guid',
      reason: 'Scene Edit Detection verified',
    });
  });

  it('rejects an ambiguous or non-project target', () => {
    expect(() =>
      validateSafeSaveRequest({ expectedProjectPath: 'clean.prproj', expectedSequenceId: 'seq' })
    ).toThrow(/absolute Windows/i);
    expect(() =>
      validateSafeSaveRequest({
        expectedProjectPath: 'D:\\jobs\\clean.txt',
        expectedSequenceId: 'seq',
      })
    ).toThrow(/\.prproj/i);
  });

  it('rejects a missing or unserialized sequence identity', () => {
    expect(() =>
      validateSafeSaveRequest({
        expectedProjectPath: 'D:\\jobs\\clean.prproj',
        expectedSequenceId: '',
      })
    ).toThrow(/sequence ID/i);
    expect(() =>
      validateSafeSaveRequest({
        expectedProjectPath: 'D:\\jobs\\clean.prproj',
        expectedSequenceId: '[object Object]',
      })
    ).toThrow(/sequence ID/i);
  });

  it('normalizes Windows paths for exact identity checks', () => {
    expect(normalizeWindowsPath('D:\\Jobs\\CLEAN.prproj')).toBe('d:/jobs/clean.prproj');
  });

  it('treats the Win32 extended prefix as the same project identity', () => {
    expect(normalizeWindowsPath('\\\\?\\D:\\Jobs\\CLEAN.prproj')).toBe(
      normalizeWindowsPath('d:/jobs/clean.prproj')
    );
  });

  it('accepts an extended path returned by Premiere without weakening identity checks', () => {
    expect(
      validateSafeSaveRequest({
        expectedProjectPath: '\\\\?\\D:\\jobs\\clean.prproj',
        expectedSequenceId: 'sequence-guid',
      })
    ).toMatchObject({
      expectedProjectPath: '\\\\?\\D:\\jobs\\clean.prproj',
      expectedSequenceId: 'sequence-guid',
    });
  });
});
