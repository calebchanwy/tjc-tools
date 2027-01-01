import js from '@eslint/js'
import globals from 'globals'

export default [
  { ignores: ['dist/**', 'node_modules/**', '.agents/**'] },
  {
    files: ['**/*.{js,mjs}'],
    rules: js.configs.recommended.rules
  },
  {
    files: ['*.{js,mjs}', 'test/**/*.{js,mjs}', 'test-support/**/*.{js,mjs}'],
    languageOptions: { globals: globals.node }
  },
  {
    files: ['public/**/*.{js,mjs}'],
    languageOptions: { globals: globals.browser }
  }
]
