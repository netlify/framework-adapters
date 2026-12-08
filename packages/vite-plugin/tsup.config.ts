import { argv } from 'node:process'

import { defineConfig } from 'tsup'

export default defineConfig([
  {
    clean: true,
    entry: ['src/main.ts'],
    outDir: 'dist',
    format: ['esm'],
    // Inline the config types, so they needn't be dependencies.
    dts: { resolve: ['@netlify/edge-functions', '@netlify/functions', '@netlify/server', '@netlify/types'] },
    splitting: false,
    watch: argv.includes('--watch'),
    platform: 'node',
    bundle: true,
    external: ['vite'],
  },
])
