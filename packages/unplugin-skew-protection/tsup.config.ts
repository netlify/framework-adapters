import { argv } from 'node:process'

import { defineConfig } from 'tsup'

export default defineConfig([
  {
    bundle: true,
    clean: true,
    dts: true,
    entry: ['src/rolldown.ts', 'src/rollup.ts', 'src/rspack.ts', 'src/vite.ts', 'src/webpack.ts'],
    external: ['@rspack/core', 'html-webpack-plugin', 'rolldown', 'rollup', 'vite', 'webpack'],
    format: ['esm'],
    platform: 'node',
    outDir: 'dist',
    splitting: true,
    watch: argv.includes('--watch'),
  },
])
