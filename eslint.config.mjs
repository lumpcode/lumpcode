import js from '@eslint/js';
import stylistic from '@stylistic/eslint-plugin';
import { defineConfig, globalIgnores } from 'eslint/config';
import simpleImportSort from 'eslint-plugin-simple-import-sort';
import tseslint from 'typescript-eslint';

const SHIPPED_TS_FILES = [
  'packages/core/src/**/*.ts',
  'packages/apps/cli/src/**/*.ts',
  'packages/apps/cli/cli-types/src/**/*.ts',
  'packages/apps/cli/cli-utils/src/**/*.ts',
  'packages/recipes/src/**/*.ts',
  'packages/apps/dashboard/src/**/*.ts',
];

const TEST_FILES = [
  '**/*.test.ts',
  '**/*.spec.ts',
  'packages/apps/cli/src/e2e/**/*.ts',
];

// Temporary max-lines allowlist for files that predated the cap; remove each entry as it is split.
const OVERSIZED_SOURCE_FILES = [
  'packages/core/src/helpers/createWorkflowRuntime/main.ts',
  'packages/core/src/helpers/runContextList/main.ts',
  'packages/apps/dashboard/src/page.ts',
  'packages/apps/cli/src/commands/setup/main.ts',
  'packages/apps/cli/src/utils/workspaceFileLock/main.ts',
  'packages/apps/cli/src/utils/orchestratorPlanner/main.ts',
  'packages/apps/cli/src/utils/createCliAgent/main.ts',
  'packages/apps/cli/src/utils/jsConfigToRunLumpInput/main.ts',
  'packages/apps/cli/src/utils/transpileTypeScriptToCachedMjs/main.ts',
  'packages/apps/cli/src/utils/ensureDiscoveryWorktreeLatest/main.ts',
  'packages/apps/cli/src/utils/internalEntry/main.ts',
  'packages/apps/cli/src/utils/orchestratorTick/main.ts',
];

const OVERSIZED_TEST_FILES = [
  'packages/apps/cli/src/presets/commands/session.unit.test.ts',
  'packages/apps/cli/src/utils/createCliAgent/unit.test.ts',
  'packages/apps/cli/src/utils/planLumpFromJsConfig/unit.test.ts',
  'packages/core/src/helpers/createWorkflowRuntime/unit.test.ts',
  'packages/core/src/usages/runLump/workflow.unit.test.ts',
];

export default defineConfig([
  globalIgnores([
    '**/node_modules/**',
    '**/dist/**',
    '**/*.d.ts',
    '.lumpcode/**',
    '.turbo/**',
    'packages/apps/cli/bin/**',
    'packages/apps/cli/scripts/**',
    'packages/apps/cli-meta/**',
    'packages/apps/website/**',
    'packages/libs/**',
    'scripts/**',
    'articles/**',
    'assets/**',
    'videos/**',
    '**/*.config.*',
  ]),
  {
    files: SHIPPED_TS_FILES,
    extends: [
      js.configs.recommended,
      ...tseslint.configs.recommended,
      stylistic.configs.customize({
        indent: 2,
        quotes: 'single',
        semi: true,
        commaDangle: 'always-multiline',
        braceStyle: '1tbs',
        arrowParens: true,
        jsx: false,
      }),
    ],
    plugins: {
      'simple-import-sort': simpleImportSort,
    },
    rules: {
      'max-lines': ['error', { max: 300, skipBlankLines: true, skipComments: true }],
      'eqeqeq': ['error', 'always', { null: 'ignore' }],
      'simple-import-sort/imports': 'error',
      'simple-import-sort/exports': 'error',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'separate-type-imports' },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      '@stylistic/quotes': ['error', 'single', { avoidEscape: true, allowTemplateLiterals: 'always' }],
      '@stylistic/operator-linebreak': ['error', 'before', { overrides: { '=': 'after' } }],
      '@stylistic/list-style': ['error', {
        overrides: {
          '{}': { singleLine: { spacing: 'always' } },
          '()': 'off',
          '[]': { singleLine: { spacing: 'never' } },
          '<>': 'off',
        },
      }],
    },
  },
  {
    files: TEST_FILES,
    rules: {
      'max-lines': ['error', { max: 500, skipBlankLines: true, skipComments: true }],
    },
  },
  {
    files: [...OVERSIZED_SOURCE_FILES, ...OVERSIZED_TEST_FILES],
    rules: {
      'max-lines': 'off',
    },
  },
]);
