// Shared ESLint flat config. In each package's eslint.config.js:
//   import { idpConfig } from '@idp/tooling/eslint';
//   export default idpConfig(import.meta.dirname);
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/** @param {string} tsconfigRootDir the package folder (import.meta.dirname) */
export function idpConfig(tsconfigRootDir) {
  return defineConfig([
    globalIgnores(['**/node_modules/', '**/src/generated/', '**/coverage/', '**/dist/']),
    js.configs.recommended,
    {
      files: ['**/*.ts'],
      extends: [tseslint.configs.strictTypeChecked, tseslint.configs.stylisticTypeChecked],
      languageOptions: {
        globals: globals.node,
        parserOptions: { projectService: true, tsconfigRootDir },
      },
      rules: {
        '@typescript-eslint/consistent-type-imports': 'error',
        '@typescript-eslint/consistent-type-exports': 'error',
        '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
        'no-console': 'error',
      },
    },
    {
      files: ['**/*.js', '**/*.cjs', '**/*.mjs'],
      extends: [tseslint.configs.disableTypeChecked],
      languageOptions: { globals: globals.node },
    },
  ]);
}
