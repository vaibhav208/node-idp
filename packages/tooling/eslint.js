// Shared ESLint flat config. In each package's eslint.config.js:
//   import { idpConfig } from '@idp/tooling/eslint';
//   export default idpConfig(import.meta.dirname);
// The browser app (React) passes { web: true }:
//   export default idpConfig(import.meta.dirname, { web: true });
import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/**
 * @param {string} tsconfigRootDir the package folder (import.meta.dirname)
 * @param {{ web?: boolean }} [options] web: browser globals, .tsx and React hooks rules
 */
export function idpConfig(tsconfigRootDir, { web = false } = {}) {
  return defineConfig([
    globalIgnores(['**/node_modules/', '**/src/generated/', '**/coverage/', '**/dist/']),
    js.configs.recommended,
    {
      files: web ? ['**/*.ts', '**/*.tsx'] : ['**/*.ts'],
      extends: [tseslint.configs.strictTypeChecked, tseslint.configs.stylisticTypeChecked],
      languageOptions: {
        globals: web ? globals.browser : globals.node,
        parserOptions: { projectService: true, tsconfigRootDir },
      },
      rules: {
        '@typescript-eslint/consistent-type-imports': 'error',
        '@typescript-eslint/consistent-type-exports': 'error',
        '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
        'no-console': 'error',
      },
    },
    ...(web
      ? [
          {
            files: ['src/**/*.tsx', 'src/**/*.ts'],
            extends: [reactHooks.configs.flat['recommended-latest']],
          },
        ]
      : []),
    {
      files: ['**/*.js', '**/*.cjs', '**/*.mjs'],
      extends: [tseslint.configs.disableTypeChecked],
      languageOptions: { globals: globals.node },
    },
  ]);
}
