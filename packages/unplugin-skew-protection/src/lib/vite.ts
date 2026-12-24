import { posix } from 'node:path'

import type { Plugin, ResolvedConfig } from 'vite'

import { compilePatterns, matchesAnyPattern, PLACEHOLDER_ORIGIN } from './patterns.js'
import { createViteFallback } from './vite-fallback.js'
import { getCssOutputDir } from './vite-css.js'
import { writeManifest } from './manifest.js'
import type { ResolvedSkewProtectionOptions } from './options.js'

const PLUGIN_NAME = 'netlify:skew-protection'

function hasRenderBuiltUrlHook(viteVersion: string): boolean {
  const [major = 0, minor = 0] = viteVersion.split('.').map((part) => Number.parseInt(part, 10))
  return major > 8 || (major === 8 && minor >= 5)
}

export function createVitePluginHooks(resolved: ResolvedSkewProtectionOptions): Plugin {
  const { paramName, patterns, token } = resolved
  const regexps = compilePatterns(patterns)
  const fallback = createViteFallback(resolved, regexps)
  let useFallback = false
  let isDisabled = false

  const disable = (config: ResolvedConfig, reason: string) => {
    isDisabled = true
    config.logger.warn(`[${PLUGIN_NAME}] ${reason} Skew protection is disabled for this build.`)
  }

  // The CDN matches `patterns` against the absolute path, while chunk imports are always relative to their host, and so are
  // all other URLs with a relative `base`
  const isProtected = (pathname: string, hostId: string, { base, build }: Pick<ResolvedConfig, 'base' | 'build'>) => {
    const baseUrl = new URL(base, PLACEHOLDER_ORIGIN)
    let host = hostId

    if (hostId.endsWith('.css') && !pathname.startsWith('/')) {
      const cssOutputDir = getCssOutputDir(hostId, build)

      // The CDN ignores the token on paths that don't match, so adding it to too many URLs is better than to too few
      if (cssOutputDir === undefined) {
        return true
      }

      host = posix.join(cssOutputDir, posix.basename(hostId))
    }

    return matchesAnyPattern(new URL(pathname, new URL(host, baseUrl)).pathname, regexps)
  }

  // Everything that has to run for both the main bundle and worker bundles
  const stampPlugin: Plugin = {
    name: PLUGIN_NAME,
    apply: 'build',
    // Run after other plugins' `renderBuiltUrl`, so that `patterns` see the final path
    enforce: 'post',

    // Vite 8.5 and later
    renderBuiltUrl(specifier, { hostId, type }) {
      const isImport = type === 'static-import' || type === 'dynamic-import'

      // Server chunks are loaded from disk. Asset URLs in server code do reach the browser though, and have to match the
      // ones in client code for hydration.
      if (isImport && this.environment.config.consumer === 'server') {
        return specifier
      }

      if (specifier.type === 'raw' || !('pathname' in specifier.value) || !specifier.value.pathname) {
        return specifier
      }

      if (!isProtected(specifier.value.pathname, hostId, this.environment.config)) {
        return specifier
      }

      const searchParams = new URLSearchParams(specifier.value.searchParams)
      searchParams.set(paramName, token)

      return { type: 'url', value: { ...specifier.value, searchParams } }
    },

    // Earlier versions
    renderChunk: {
      order: 'pre',
      handler(_code, chunk, { format }) {
        if (useFallback) {
          fallback.trackFormat(chunk.fileName, format)
        }

        return null
      },
    },
    augmentChunkHash() {
      // The fallback stamps imports after chunks are hashed. Without this, deploys would emit chunks with the same
      // filename but a different token.
      return useFallback && !isDisabled && this.environment.config.consumer === 'client' ? token : undefined
    },
    generateBundle: {
      // Vite's own `generateBundle` has to find the unstamped imports first, to know which CSS and JS to preload for them
      order: 'post',
      handler(_options, bundle) {
        if (useFallback && !isDisabled && this.environment.config.consumer === 'client') {
          return fallback.stampImports(bundle, this.environment.config)
        }
      },
    },
  }

  return {
    ...stampPlugin,
    config(userConfig) {
      useFallback = !hasRenderBuiltUrlHook(this.meta.viteVersion)

      if (useFallback && !userConfig.experimental?.renderBuiltUrl) {
        userConfig.experimental = { ...userConfig.experimental, renderBuiltUrl: fallback.renderBuiltUrl }
      }

      // Workers are bundled with their own plugin list, so chunks they import would be left unstamped otherwise
      const workerPlugins = userConfig.worker?.plugins
      userConfig.worker = {
        ...userConfig.worker,
        plugins: () => [...(workerPlugins?.() ?? []), stampPlugin],
      }
    },
    configResolved(config) {
      const { renderBuiltUrl } = config.experimental

      if (renderBuiltUrl && renderBuiltUrl !== fallback.renderBuiltUrl) {
        disable(
          config,
          '`experimental.renderBuiltUrl` is already configured, which this plugin cannot be combined with.',
        )
      } else if (useFallback && 'chunkImportMap' in config.build && config.build.chunkImportMap) {
        disable(config, '`build.chunkImportMap` is only supported with Vite 8.5 or later.')
      } else if (useFallback) {
        fallback.enable(config)
      }
    },
    async writeBundle() {
      if (!isDisabled) {
        await writeManifest(resolved)
      }
    },
  }
}
