import { posix } from 'node:path'

import remapping, { type SourceMapInput } from '@jridgewell/remapping'
import { init, parse } from 'es-module-lexer'
import MagicString from 'magic-string'
import type { ResolvedConfig, Rollup } from 'vite'

import { appendQueryParam, hasQueryParam, matchesAnyPattern, PLACEHOLDER_ORIGIN } from './patterns.js'
import { getCssOutputDir } from './vite-css.js'
import { mayHaveImports } from './render-chunk.js'
import type { ResolvedSkewProtectionOptions } from './options.js'

type RenderBuiltUrl = NonNullable<ResolvedConfig['experimental']['renderBuiltUrl']>

/**
 * Support for Vite versions without the `renderBuiltUrl` plugin hook (7.0 to 8.4). No single API covers every URL there:
 * - the `experimental.renderBuiltUrl` option handles assets, HTML tags and preloads, but not chunk imports
 * - chunk imports are rewritten in `generateBundle` instead
 */
export function createViteFallback(resolved: ResolvedSkewProtectionOptions, regexps: RegExp[]) {
  const { paramName, token } = resolved
  const formats = new Map<string, string>()
  let isEnabled = false
  let base = '/'
  let build: ResolvedConfig['build'] | undefined

  const isRelativeBase = () => base === '' || base === './'

  const getPathname = (filename: string) => {
    const { pathname } = new URL(isRelativeBase() ? '/' : base, PLACEHOLDER_ORIGIN)
    return posix.join(pathname, encodeURI(filename.replace(/[?#].*$/s, '')))
  }

  const stamp = (url: string) => {
    const stamped = appendQueryParam(url, paramName, token)
    const [path = ''] = url.split(/[?#]/)

    // Vite's preload helper only treats dependencies as stylesheets when their URL ends in `.css` (until 8.3)
    return path.endsWith('.css') ? appendRawQuery(stamped, '.css') : stamped
  }

  const renderBuiltUrl: RenderBuiltUrl = (filename, { hostId, hostType, ssr }) => {
    if (!isEnabled || !matchesAnyPattern(getPathname(filename), regexps)) {
      return undefined
    }

    if (!isRelativeBase()) {
      return stamp(base + filename)
    }

    // Vite doesn't use relative URLs in server code either, as there is no document to resolve them against
    if (ssr) {
      return stamp(posix.join('/', filename))
    }

    const hostDir = hostType === 'css' && build ? getCssOutputDir(hostId, build) : posix.dirname(hostId)

    // Leave the URL to Vite, as one without the token is better than one that doesn't work
    if (hostDir === undefined) {
      return undefined
    }

    const relative = posix.relative(hostDir, filename)
    const url = stamp(relative.startsWith('.') ? relative : `./${relative}`)

    // Vite encodes the path itself
    if (hostType !== 'js') {
      return url
    }

    const scriptUrl = getScriptUrlExpression(formats.get(hostId))
    const encodedUrl = url.replace(/^[^?#]*/, (path) => encodeURI(path))
    return scriptUrl ? { runtime: `new URL(${JSON.stringify(encodedUrl)}, ${scriptUrl}).href` } : undefined
  }

  return {
    renderBuiltUrl,

    enable(config: ResolvedConfig) {
      isEnabled = true
      ;({ base, build } = config)
    },

    trackFormat(fileName: string, format: string) {
      formats.set(fileName, format)
    },

    async stampImports(bundle: Rollup.OutputBundle, { build }: Pick<ResolvedConfig, 'build'>) {
      await init

      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk' || !mayHaveImports(chunk.code)) {
          continue
        }

        const magicString = new MagicString(chunk.code)

        for (const { d, e, n, s } of parse(chunk.code)[0]) {
          // Skips `import.meta` (`d === -2`), non-literal specifiers, and anything that isn't a relative or absolute path
          if (d === -2 || n === undefined || !/^\.{0,2}\//.test(n) || hasQueryParam(n, paramName, token)) {
            continue
          }

          const target = decodeURI(new URL(n, new URL(chunk.fileName, `${PLACEHOLDER_ORIGIN}/`)).pathname).slice(1)

          if (!(target in bundle) || !matchesAnyPattern(getPathname(target), regexps)) {
            continue
          }

          // Only the ranges of dynamic imports include the quotes
          const isDynamic = d > -1
          magicString.overwrite(isDynamic ? s : s - 1, isDynamic ? e : e + 1, JSON.stringify(stamp(n)))
        }

        if (magicString.hasChanged()) {
          updateChunk(chunk, magicString, bundle, build.sourcemap)
        }
      }
    },
  }
}

function appendRawQuery(url: string, value: string): string {
  const [base = '', ...fragment] = url.split('#')
  return [`${base}&${value}`, ...fragment].join('#')
}

// `import.meta` is a syntax error outside of ES modules, such as in Vite's default worker format. URLs in formats that
// aren't listed are left to Vite, and thus not stamped.
function getScriptUrlExpression(format = 'es'): string | undefined {
  switch (format) {
    case 'es':
      return 'import.meta.url'
    case 'iife':
      // Same as in Vite. The `tagName` check guards against DOM clobbering, e.g. by `<img name="currentScript">`.
      return `(typeof document === 'undefined' ? self.location.href : document.currentScript && document.currentScript.tagName.toUpperCase() === 'SCRIPT' && document.currentScript.src || document.baseURI)`
    default:
      return undefined
  }
}

// Mirrors what Vite does when it injects preloads in its own `generateBundle` hook
function updateChunk(
  chunk: Rollup.OutputChunk,
  magicString: MagicString,
  bundle: Rollup.OutputBundle,
  sourcemap: ResolvedConfig['build']['sourcemap'],
) {
  chunk.code = magicString.toString()

  if (!sourcemap || !chunk.map) {
    return
  }

  const { debugId, file } = chunk.map as typeof chunk.map & { debugId?: string }
  const nextMap = magicString.generateMap({ hires: 'boundary', source: chunk.fileName })
  const combined = remapping([nextMap as SourceMapInput, chunk.map as SourceMapInput], () => null)
  const map = Object.assign(combined, { file }, debugId ? { debugId } : {})
  const toUrl = () => `data:application/json;charset=utf-8;base64,${Buffer.from(map.toString()).toString('base64')}`

  chunk.map = Object.assign(map, { toUrl }) as unknown as Rollup.SourceMap

  if (sourcemap === 'inline') {
    const commentStart = chunk.code.lastIndexOf('//# sourceMappingURL=')
    chunk.code = `${commentStart === -1 ? `${chunk.code}\n` : chunk.code.slice(0, commentStart)}//# sourceMappingURL=${toUrl()}\n`
    return
  }

  const mapFileName = `${chunk.fileName}.map`
  const mapAsset = mapFileName in bundle ? bundle[mapFileName] : undefined

  if (mapAsset?.type === 'asset') {
    mapAsset.source = map.toString()
  }
}
