import { afterEach, describe, expect, it } from 'vitest';
import { UXPPremiereAdapter } from '../uxp.js';
import type { PProModule } from '../uxp-ppro.js';

const previousRequire = (globalThis as { require?: unknown }).require;

afterEach(() => {
  if (previousRequire === undefined) {
    delete (globalThis as { require?: unknown }).require;
  } else {
    (globalThis as { require?: unknown }).require = previousRequire;
  }
});

describe('UXP project identity serialization', () => {
  it('converts project and active-sequence Guid objects to exact strings', async () => {
    const projectGuid = { asString: () => 'project-guid-exact' };
    const sequenceGuid = { asString: () => 'sequence-guid-exact' };
    const project = {
      guid: projectGuid,
      name: 'Identity Test',
      path: '\\\\?\\D:\\jobs\\identity.prproj',
      getActiveSequence: async () => ({ guid: sequenceGuid }),
      getSequences: async () => [],
    };
    const fakeModule = {
      Project: { getActiveProject: async () => project },
      TickTime: {},
      MediaType: {},
      MarkerType: {},
    } as unknown as PProModule;
    (globalThis as { require?: (name: string) => unknown }).require = (name: string) => {
      if (name !== 'premierepro') throw new Error(`Unexpected module: ${name}`);
      return fakeModule;
    };

    const adapter = new UXPPremiereAdapter();
    await expect(adapter.getProject()).resolves.toMatchObject({
      id: { value: 'project-guid-exact' },
      activeSequenceId: 'sequence-guid-exact',
    });
  });
});
