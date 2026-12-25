import type { Compiler } from 'webpack'
import type { UnpluginContextMeta, UnpluginOptions } from 'unplugin'

import { applySkewProtectionWebpackPlugin } from './lib/webpack.js'
import { createRolldownRollupHooks } from './lib/rollup.js'
import { createVitePluginHooks } from './lib/vite.js'
import { DEFAULT_PATTERNS, DEFAULT_VITE_PATTERNS, resolveOptions, type SkewProtectionOptions } from './lib/options.js'
import { writeManifest } from './lib/manifest.js'

// Internal factory shared by each bundler-specific entry point (./rollup.js, ./rolldown.js,
// ./vite.js, ./webpack.js) — this module has no public entry of its own, so users can only reach
// a single-bundler plugin via one of those subpaths, not a combined multi-bundler object.
export function unpluginFactory(
  userOptions: SkewProtectionOptions | undefined,
  { framework }: Pick<UnpluginContextMeta, 'framework'>,
): UnpluginOptions {
  const resolved = resolveOptions(userOptions, framework === 'vite' ? DEFAULT_VITE_PATTERNS : DEFAULT_PATTERNS)

  if (!resolved) {
    return {
      name: 'netlify:skew-protection',
    }
  }

  return {
    name: 'netlify:skew-protection',
    // Rolldown and Rollup share the hooks this plugin uses, but each target only
    // merges its own field, so both must be set explicitly.
    rolldown: createRolldownRollupHooks(resolved),
    rollup: createRolldownRollupHooks(resolved),
    rspack(compiler) {
      // Compatible at runtime for everything this uses, but the types are unrelated
      applySkewProtectionWebpackPlugin(compiler as unknown as Compiler, resolved)
    },
    webpack(compiler) {
      applySkewProtectionWebpackPlugin(compiler, resolved)
    },
    vite: createVitePluginHooks(resolved),
    writeBundle() {
      return writeManifest(resolved)
    },
  }
}
