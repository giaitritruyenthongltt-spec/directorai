import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'text'],
      // Only the units we actually exercise. The panel is mostly untested UXP UI;
      // gating global coverage would be meaningless. Instead we gate the modules
      // that have tests so they cannot regress, and grow this list as tests land.
      include: [
        'src/components/WorkflowDiagram.tsx',
        'src/components/AutoTab.tsx',
        'src/bridge/reconnect-machine.ts',
        'src/components/ColorLookPicker.tsx',
        'src/components/HelpButton.tsx',
      ],
      // Regression floors measured from the current suite. After adding render+
      // interaction tests for ColorLookPicker/HelpButton (re-audit follow-up),
      // floors sit just below actual so the gate catches regressions without
      // being aspirational.
      thresholds: {
        lines: 55,
        statements: 55,
        branches: 65,
        functions: 42,
      },
    },
  },
});
