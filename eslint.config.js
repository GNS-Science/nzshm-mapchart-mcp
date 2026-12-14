import js from '@eslint/js';
import globals from 'globals';

export default [
    { ignores: ['dist/', 'release/', 'vendor/', 'assets/', 'node_modules/', '.yarn/'] },
    js.configs.recommended,
    {
        rules: {
            // Properties destructured next to a rest element are left out on purpose: const { a, ...rest } = x.
            'no-unused-vars': ['error', { ignoreRestSiblings: true, varsIgnorePattern: '^_', argsIgnorePattern: '^_', caughtErrors: 'none' }],
        },
    },
    // Main process, scripts and tests: Node, ES modules.
    {
        files: ['src/*.js', 'scripts/**/*.mjs', 'test/**/*.{js,mjs}', 'eslint.config.js'],
        languageOptions: { globals: globals.node },
    },
    {
        files: ['src/preload.cjs'],
        languageOptions: { sourceType: 'commonjs', globals: globals.node },
    },
    // The pages: plain scripts loaded by <script> tags, sharing globals, with the libraries in vendor/.
    {
        files: ['src/renderer/**/*.js'],
        languageOptions: { sourceType: 'script', globals: { ...globals.browser, L: 'readonly', vega: 'readonly', vegaEmbed: 'readonly' } },
    },
];
