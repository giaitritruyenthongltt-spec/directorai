export interface SafeSaveRequest {
  readonly expectedProjectPath: string;
  readonly expectedSequenceId: string;
  readonly reason?: string;
}

export interface ValidatedSafeSaveRequest {
  readonly expectedProjectPath: string;
  readonly expectedSequenceId: string;
  readonly reason: string;
}

export function normalizeWindowsPath(value: string): string {
  return String(value ?? '')
    .trim()
    .replace(/^\\\\\?\\/, '')
    .replace(/^\/\/\?\//, '')
    .replace(/\\/g, '/')
    .toLowerCase();
}

export function validateSafeSaveRequest(params: SafeSaveRequest): ValidatedSafeSaveRequest {
  const expectedProjectPath = String(params?.expectedProjectPath ?? '').trim();
  const expectedSequenceId = String(params?.expectedSequenceId ?? '').trim();
  const reason = String(params?.reason ?? 'verified Premiere mutation')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 120);
  if (!/^[a-z]:\/.+\.prproj$/i.test(normalizeWindowsPath(expectedProjectPath))) {
    throw new Error('Expected project path must be an absolute Windows .prproj path.');
  }
  if (!expectedSequenceId || expectedSequenceId === '[object Object]') {
    throw new Error('Expected active sequence ID is required.');
  }
  return {
    expectedProjectPath,
    expectedSequenceId,
    reason: reason || 'verified Premiere mutation',
  };
}
