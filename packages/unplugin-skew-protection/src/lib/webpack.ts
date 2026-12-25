import { createRequire } from 'node:module'
import { join } from 'node:path'

import type { Chunk, Compilation, Compiler } from 'webpack'

import { appendQueryParam, compilePatterns, serializeQueryParam, shouldStampPageUrl } from './patterns.js'
import type { HtmlPage } from './html.js'
import type { ResolvedSkewProtectionOptions } from './options.js'

const PLUGIN_NAME = 'netlify-skew-protection'

/**
 * Applies skew protection to a webpack or Rspack compiler (Rspack implements the same plugin API):
 * - wraps the chunk-loading filename functions (`__webpack_require__.u`/`.k`/`.miniCssF`) so lazily
 *   loaded JS/CSS chunks are requested with the deploy-pinning query parameter
 * - decorates the initial `<script>`/`<link>` tags emitted by html-webpack-plugin or HtmlRspackPlugin, if present
 */

export function applySkewProtectionWebpackPlugin(compiler: Compiler, resolved: ResolvedSkewProtectionOptions) {
  const regexps = compilePatterns(resolved.patterns)

  wrapChunkFilenameFunctions(compiler, resolved, regexps)
  decorateHtmlPluginTags(compiler, resolved, regexps)
}

type HtmlPluginHooks = ReturnType<(typeof import('html-webpack-plugin'))['getHooks']>
type GetHtmlPluginHooks = (compilation: Compilation) => HtmlPluginHooks

const HTML_PLUGIN_NAMES = ['HtmlWebpackPlugin', 'HtmlRspackPlugin']

// `html-webpack-plugin` and Rspack's equivalents (the built-in one, and the `html-rspack-plugin` package that Rsbuild uses)
// have the same hooks, but not the same method to get them
function getHooksMethod(plugin: unknown): GetHtmlPluginHooks | undefined {
  const { getCompilationHooks, getHooks } = plugin as Partial<
    Record<'getCompilationHooks' | 'getHooks', GetHtmlPluginHooks>
  >

  return getCompilationHooks ?? getHooks
}

// Each copy of an HTML plugin has its own hooks, so this has to find the one that the app uses. Its instance in the
// config is the most reliable source, but another plugin can also add it, such as one that a framework provides.
function findHtmlPlugins(compiler: Compiler): Set<unknown> {
  const found = new Set<unknown>()

  // webpack allows falsy values here, which its types leave out
  for (const plugin of compiler.options.plugins as (object | false | null | undefined)[]) {
    if (plugin && HTML_PLUGIN_NAMES.includes(plugin.constructor.name)) {
      found.add(plugin.constructor)
    }
  }

  const { rspack } = compiler as { rspack?: { HtmlRspackPlugin: unknown } }

  if (rspack) {
    found.add(rspack.HtmlRspackPlugin)
  }

  for (const from of [join(compiler.context, 'noop.js'), import.meta.url]) {
    try {
      found.add(createRequire(from)('html-webpack-plugin'))
    } catch {
      // Not installed there
    }
  }

  return found
}

function decorateHtmlPluginTags(compiler: Compiler, resolved: ResolvedSkewProtectionOptions, regexps: RegExp[]) {
  let htmlPlugins: Set<unknown> | undefined

  compiler.hooks.compilation.tap(PLUGIN_NAME, (compilation) => {
    // Not any earlier, as plugins can still be added to the config while webpack applies them
    htmlPlugins ??= findHtmlPlugins(compiler)

    for (const htmlPlugin of htmlPlugins) {
      getHooksMethod(htmlPlugin)
        ?.call(htmlPlugin, compilation)
        .alterAssetTags.tap(PLUGIN_NAME, (data) => {
          // From the `base` option of the HTML plugin
          const baseHref = data.assetTags.meta.find(({ tagName }) => tagName === 'base')?.attributes.href
          const page: HtmlPage = {
            baseHref: typeof baseHref === 'string' ? baseHref : undefined,
            fileName: data.outputName,
            files: Object.keys(compilation.assets),
          }

          for (const tag of data.assetTags.scripts) {
            stampAttribute(tag, 'src', page, resolved, regexps)
          }

          for (const tag of data.assetTags.styles) {
            stampAttribute(tag, 'href', page, resolved, regexps)
          }

          return data
        })
    }
  })
}

function stampAttribute(
  tag: {
    attributes: Record<string, string | boolean | null | undefined>
  },
  attributeName: 'href' | 'src',
  page: HtmlPage,
  resolved: ResolvedSkewProtectionOptions,
  regexps: RegExp[],
) {
  const url = tag.attributes[attributeName]

  if (typeof url !== 'string' || !shouldStampPageUrl(url, page, regexps)) {
    return
  }

  tag.attributes[attributeName] = appendQueryParam(url, resolved.paramName, resolved.token)
}

// Server builds load chunks from disk, where the query parameter would become part of the filename
function loadsChunksFromDisk(chunk: Chunk, compilation: Compilation): boolean {
  const chunkLoading = chunk.getEntryOptions()?.chunkLoading ?? compilation.outputOptions.chunkLoading

  return (
    chunkLoading === 'require' ||
    chunkLoading === 'async-node' ||
    Boolean(compilation.compiler.options.externalsPresets.node)
  )
}

// Chunk filenames are only known when webpack runs, so the configured patterns
// can't be checked at compile time. Instead, the compiled regexes are inlined
// into the runtime module and matched against each chunk's absolute path, like the
// CDN does, ensuring patterns only stamp the chunks they actually match.

function wrapChunkFilenameFunctions(compiler: Compiler, resolved: ResolvedSkewProtectionOptions, regexps: RegExp[]) {
  const parameter = serializeQueryParam(resolved.paramName, resolved.token)
  const patternsLiteral = `[${regexps.map(String).join(', ')}]`

  const { RuntimeGlobals } = compiler.webpack
  const filenameFunctions = [
    RuntimeGlobals.getChunkScriptFilename,
    // Only used by webpack's built-in CSS support (`experiments.css`)
    RuntimeGlobals.getChunkCssFilename,
    // `mini-css-extract-plugin` has its own equivalent
    `${RuntimeGlobals.require}.miniCssF`,
  ]

  class SkewProtectionRuntimeModule extends compiler.webpack.RuntimeModule {
    constructor() {
      super('netlify skew protection', compiler.webpack.RuntimeModule.STAGE_ATTACH)
    }

    override generate(): string {
      return compiler.webpack.Template.asString([
        `var __netlifySkewPatterns__ = ${patternsLiteral};`,
        `var __netlifySkewParameter__ = ${JSON.stringify(parameter)};`,
        'function __netlifySkewStamp__(filename) {',
        compiler.webpack.Template.indent([
          `var publicPath = typeof ${RuntimeGlobals.publicPath} === "string" ? ${RuntimeGlobals.publicPath} : "";`,
          '// Only keep the absolute path, without the origin and query string',
          'var path = (publicPath + filename).replace(/[?#].*$/, "").replace(/^([a-z][a-z0-9+.-]*:)?\\/\\/[^/]*/i, "");',
          'var segments = [];',
          'path.split("/").forEach(function (segment) {',
          compiler.webpack.Template.indent([
            'if (segment === "..") segments.pop();',
            'else if (segment && segment !== ".") segments.push(segment);',
          ]),
          '});',
          'path = "/" + segments.join("/");',
          'for (var i = 0; i < __netlifySkewPatterns__.length; i++) {',
          compiler.webpack.Template.indent([
            'if (__netlifySkewPatterns__[i].test(path)) {',
            compiler.webpack.Template.indent(
              'return filename + (filename.indexOf("?") === -1 ? "?" : "&") + __netlifySkewParameter__;',
            ),
            '}',
          ]),
          '}',
          'return filename;',
        ]),
        '}',
        ...filenameFunctions.flatMap((filenameFunction, index) => [
          `if (typeof ${filenameFunction} === "function") {`,
          compiler.webpack.Template.indent([
            `var __netlifyOrigFilename${String(index)}__ = ${filenameFunction};`,
            `${filenameFunction} = function (chunkId) {`,
            compiler.webpack.Template.indent([
              `return __netlifySkewStamp__(__netlifyOrigFilename${String(index)}__(chunkId));`,
            ]),
            '};',
          ]),
          '}',
        ]),
      ])
    }
  }

  compiler.hooks.thisCompilation.tap(PLUGIN_NAME, (compilation) => {
    const patchedChunks = new WeakSet<Chunk>()

    function patchChunk(chunk: Chunk) {
      if (patchedChunks.has(chunk) || loadsChunksFromDisk(chunk, compilation)) {
        return
      }

      patchedChunks.add(chunk)
      compilation.addRuntimeModule(chunk, new SkewProtectionRuntimeModule())
    }

    for (const requirement of [
      RuntimeGlobals.getChunkScriptFilename,
      RuntimeGlobals.getChunkCssFilename,
      // What `mini-css-extract-plugin` itself taps into to add its runtime
      RuntimeGlobals.ensureChunkHandlers,
    ]) {
      compilation.hooks.runtimeRequirementInTree.for(requirement).tap(PLUGIN_NAME, patchChunk)
    }
  })
}
