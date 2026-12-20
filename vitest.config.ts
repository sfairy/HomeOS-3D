import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const rootDir = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  resolve: {
    alias: [{ find: /^@\//, replacement: `${path.resolve(rootDir, 'homeos/frontend/src')}/` }],
  },
  test: {
    include: ['tests/web/**/*.test.ts'],
    environment: 'node',
  },
})
