// Strictest lint target for the `final` branch (draft for Chenzo to edit). No plugins and no imports, so it runs
// with a bare ESLint: `npx -y eslint@10 --max-warnings 0 .`. Undefined names are left to the type check (jsconfig.json).
export default [
  { ignores: ['node_modules/**', 'data/**', 'report/**', 'findings/**', 'inbox/**', '.agents/**', 'handoff/**'] },
  {
    files: ['**/*.js'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'module' },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      'no-unused-vars': ['error', { args: 'after-used', caughtErrors: 'none' }],
      'no-empty': ['error', { allowEmptyCatch: false }],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-var': 'error',
      'prefer-const': 'error',
      'no-fallthrough': 'error',
      'no-unreachable': 'error',
      'no-constant-condition': 'error',
      'no-dupe-keys': 'error',
      'no-duplicate-case': 'error',
      'no-self-compare': 'error',
      'no-unsafe-finally': 'error',
      'no-async-promise-executor': 'error',
      'no-promise-executor-return': 'error',
      'no-shadow-restricted-names': 'error',
      'no-throw-literal': 'error',
      'consistent-return': 'error',
    },
  },
];
