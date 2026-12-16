import js from '@eslint/js';
import ts from 'typescript-eslint';
export default ts.config(
  {
    ignores: [
      'node_modules/**',
      'apps/web/dist/**',
      'apps/android/**/build/**',
      'apps/android/.gradle/**',
      'apps/android/app/src/main/assets/rich/**',
      // Vendored @xterm builds (see assets/terminal/README.md).
      'apps/android/app/src/main/assets/terminal/xterm.js',
      'apps/android/app/src/main/assets/terminal/addon-fit.js',
      'artifacts/**',
      'playwright-report/**',
      'test-results/**',
      '.agents/**',
    ],
  },
  js.configs.recommended,
  ...ts.configs.recommended,
  {
    files: ['**/*.ts', '**/*.tsx'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    files: ['**/*.js'],
    languageOptions: {
      globals: {
        process: 'readonly',
        self: 'readonly',
        caches: 'readonly',
        fetch: 'readonly',
        URL: 'readonly',
      },
    },
  },
);
