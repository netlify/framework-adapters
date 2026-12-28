import { posix } from 'node:path'

import { appendQueryParam, compilePatterns, matchesAnyPattern } from './patterns.js'
import { decorateHtml } from './html.js'
import { createRenderChunk, getSharedFileName, type RenderChunkHook } from './render-chunk.js'
import type { ResolvedSkewProtectionOptions } from './options.js'

// Minimal, hand-rolled shapes (rather than importing Rollup's or Rolldown's actual types) since
// the object returned by `createRolldownRollupHooks` is assigned to both the `rollup` and
// `rolldown` fields of the same `UnpluginOptions` value, and only needs to satisfy each bundler's
// hook signature structurally, not nominally.
interface OutputAsset {
  fileName: string
  source: string | Uint8Array
  type: string
}

interface OutputChunk {
  code: string
  exports: string[]
  fileName: string
  isEntry: boolean
  type: string
}

type OutputBundle = Record<string, OutputAsset | OutputChunk | { type: string }>

interface PluginContext {
  emitFile: (file: { fileName: string; source: string; type: 'asset' }) => string
}

type GenerateBundleHook = {
  handler: (this: PluginContext, outputOptions: unknown, bundle: OutputBundle) => void
  order: 'post'
}

// Decorates HTML emitted by other plugins with matching <script src>/<link href> tags,
// like Vite's transformIndexHtml. order: 'post' ensures this runs after the plugin emits the HTML,
// regardless of registration order.
function createGenerateBundleHook(resolved: ResolvedSkewProtectionOptions): GenerateBundleHook {
  const regexps = compilePatterns(resolved.patterns)

  return {
    handler(_outputOptions, bundle) {
      const files = Object.keys(bundle)
      const chunks = Object.values(bundle).filter(isChunk)

      const chunkFileNames = chunks.map(({ fileName }) => fileName)

      for (const chunk of chunks) {
        const sharedFileName = getSharedFileName(chunk.fileName, chunkFileNames)

        // `renderChunk` has pointed other chunks to this file if they import from the entry
        if (chunk.isEntry && chunks.some(({ code }) => code.includes(posix.basename(sharedFileName)))) {
          this.emitFile({ fileName: sharedFileName, source: chunk.code, type: 'asset' })
          // Has to be the same URL as in `renderChunk`, as the entry would be evaluated twice otherwise
          const url = `./${posix.basename(sharedFileName)}`
          const isProtected = matchesAnyPattern(`/${sharedFileName}`, regexps)
          chunk.code = createEntryFacade(
            chunk,
            isProtected ? appendQueryParam(url, resolved.paramName, resolved.token) : url,
          )
        }
      }

      for (const entry of Object.values(bundle)) {
        if (isHtmlAsset(entry)) {
          entry.source = decorateHtml(entry.source, resolved, regexps, { fileName: entry.fileName, files })
        }
      }
    },
    order: 'post',
  }
}

function createEntryFacade({ code, exports }: OutputChunk, url: string): string {
  const specifier = JSON.stringify(url)
  const [hashbang] = /^#!.*\n/.exec(code) ?? ['']
  const lines = [`export * from ${specifier};`]

  // `export *` doesn't include the default export
  if (exports.includes('default')) {
    lines.push(`export { default } from ${specifier};`)
  }

  return `${hashbang}${lines.join('\n')}\n`
}

// Shared by Rollup and Rolldown targets, kept package-agnostic
// to avoid coupling the shared value to either plugin type.
export function createRolldownRollupHooks(resolved: ResolvedSkewProtectionOptions): {
  generateBundle: GenerateBundleHook
  renderChunk: RenderChunkHook
} {
  return {
    generateBundle: createGenerateBundleHook(resolved),
    renderChunk: createRenderChunk(resolved),
  }
}

function isChunk(entry: OutputBundle[string]): entry is OutputChunk {
  return entry.type === 'chunk'
}

function isHtmlAsset(entry: OutputBundle[string]): entry is OutputAsset & { source: string } {
  return (
    entry.type === 'asset' &&
    'source' in entry &&
    typeof entry.source === 'string' &&
    entry.fileName.toLowerCase().endsWith('.html')
  )
}
