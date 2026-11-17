// Shared ESLint flat config for the whole monorepo (owned by F0).
// Packages do not keep their own ESLint config; everything is linted from the root.
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import { defineConfig } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

import naqsh, { guardrailRules } from './tooling/eslint-plugin-naqsh.mjs';

export default defineConfig(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/coverage/**',
      '**/.next/**',
      '**/*.d.ts',
      'apps/api/src/generated/**', // Prisma client, generated on install (F1)
      '**/playwright-report/**', // Playwright output (F4)
      '**/test-results/**',
      'Procurement-System-Analysis-Updated.md',
    ],
  },

  {
    linterOptions: {
      reportUnusedDisableDirectives: 'error',
    },
  },

  // JavaScript (tooling, scripts, config files)
  {
    files: ['**/*.{js,mjs,cjs,jsx}'],
    extends: [js.configs.recommended],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.node },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
  },

  // n8n Code-node bodies (N1): plain scripts whose top level is the node's function body, so a
  // top-level `return` is legal; `$input` and `$` are n8n globals.
  {
    files: ['n8n/src/code/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: { $input: 'readonly', $: 'readonly' },
      parserOptions: { ecmaFeatures: { globalReturn: true } },
    },
  },

  // TypeScript (all workspace packages), with type-aware rules
  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    extends: [...tseslint.configs.strictTypeChecked, ...tseslint.configs.stylisticTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },

  // React hooks rules for the web app (F4)
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat['recommended-latest']],
  },

  // Jest globals in test files
  {
    files: ['**/__tests__/**/*.{ts,tsx,mjs}', '**/*.test.{ts,tsx,mjs}'],
    languageOptions: { globals: { ...globals.jest } },
  },

  // Formatting is Prettier's job.
  prettier,

  // Security guardrails: last, so no earlier block can override them.
  {
    files: ['**/*.{js,mjs,cjs,jsx,ts,tsx,mts,cts}'],
    plugins: { naqsh },
    rules: guardrailRules,
  },
);
