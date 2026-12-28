import { env } from 'node:process'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'

import { afterEach, describe, expect, test } from 'vitest'
import * as rspack2 from '@rspack/core'
import * as rspack1 from 'rspack-1'
import HtmlWebpackPlugin from 'html-webpack-plugin'
import JsHtmlRspackPlugin from 'html-rspack-plugin'
import type { Configuration, RspackPluginInstance } from '@rspack/core'

import { captureRequestedUrls } from './lib/test-utils.js'
import skewProtection from './rspack.js'
import type { SkewProtectionOptions } from './lib/options.js'

const VERSIONS = [rspack1 as unknown as typeof rspack2, rspack2].map(
  (rspack) => [rspack.rspackVersion, rspack] as const,
)

describe.for(VERSIONS)('rspack plugin with Rspack %s', ([, { CssExtractRspackPlugin, HtmlRspackPlugin, rspack }]) => {
  const originalToken = env.NETLIFY_SKEW_PROTECTION_TOKEN
  const dirsToClean: string[] = []

  afterEach(async () => {
    await Promise.all(dirsToClean.splice(0).map((dir) => rm(dir, { force: true, recursive: true })))

    if (originalToken === undefined) {
      delete env.NETLIFY_SKEW_PROTECTION_TOKEN
    } else {
      env.NETLIFY_SKEW_PROTECTION_TOKEN = originalToken
    }
  })

  const build = async (config: Configuration = {}, options: SkewProtectionOptions = { token: 'abc123' }) => {
    const root = await mkdtemp(join(tmpdir(), 'skew-protection-rspack-'))
    dirsToClean.push(root)

    await writeFile(join(root, 'index.js'), `import('./lazy.js').then((m) => console.log(m.default))`)
    await writeFile(join(root, 'lazy.js'), `import './lazy.css'\nexport default 'lazy chunk'`)
    await writeFile(join(root, 'lazy.css'), 'body { color: red }')

    const compiler = rspack({
      context: root,
      entry: join(root, 'index.js'),
      mode: 'production',
      module: {
        rules: [{ test: /\.css$/, type: 'javascript/auto', use: [CssExtractRspackPlugin.loader, 'css-loader'] }],
      },
      resolveLoader: { modules: [join(import.meta.dirname, '../../../node_modules')] },
      ...config,
      output: {
        chunkFilename: 'lazy.js',
        filename: 'main.js',
        path: join(root, 'dist'),
        publicPath: '/assets/',
        ...config.output,
      },
      plugins: [
        ...(config.plugins ?? []),
        new CssExtractRspackPlugin({ chunkFilename: 'lazy.css' }),
        skewProtection({ baseDir: root, ...options }),
      ],
    })

    await new Promise<void>((resolve, reject) => {
      compiler.run((error, stats) => {
        compiler.close(() => {
          if (error || !stats || stats.hasErrors()) {
            reject(error ?? new Error(stats?.toString({ errorDetails: true })))
          } else {
            resolve()
          }
        })
      })
    })

    const main = join(root, 'dist', 'main.js')

    return {
      main,
      readManifest: () => readFile(join(root, '.netlify/v1/skew-protection.json'), 'utf8').catch(() => null),
      readScripts: async (page = 'index.html') => {
        const html = await readFile(join(root, 'dist', page), 'utf8')
        return [...html.matchAll(/src="([^"]*)"/g)].map(([, src]) => src)
      },
      requestedUrls: async () => (await captureRequestedUrls(await readFile(main, 'utf8'))).sort(),
    }
  }

  test('stamps lazily loaded JS and CSS, and writes the manifest', async () => {
    const { readManifest, requestedUrls } = await build()

    expect(await requestedUrls()).toEqual(['/assets/lazy.css?nfdpl=abc123', '/assets/lazy.js?nfdpl=abc123'])
    expect(JSON.parse((await readManifest()) ?? '')).toEqual({
      patterns: ['.*\\.(js|mjs|cjs)$', '.*\\.css$'],
      sources: [{ type: 'query', name: 'nfdpl' }],
    })
  })

  test('only stamps paths that match the patterns', async () => {
    const { readScripts, requestedUrls } = await build(
      { plugins: [new HtmlRspackPlugin()] },
      { patterns: ['^/assets/lazy\\.js$'], token: 'abc123' },
    )

    expect(await requestedUrls()).toEqual(['/assets/lazy.css', '/assets/lazy.js?nfdpl=abc123'])
    expect(await readScripts()).toEqual(['/assets/main.js'])
  })

  test.for<[string, (options?: { base: string; filename: string }) => RspackPluginInstance]>([
    ['the built-in HtmlRspackPlugin', (options) => new HtmlRspackPlugin(options)],
    // The default in Rsbuild
    ['html-rspack-plugin', (options) => new JsHtmlRspackPlugin(options)],
    ['html-webpack-plugin', (options) => new HtmlWebpackPlugin(options) as unknown as RspackPluginInstance],
  ])('stamps tags added by %s, also with its `base` option', async ([, createHtmlPlugin]) => {
    const { readScripts } = await build({ plugins: [createHtmlPlugin()] })
    expect(await readScripts()).toEqual(['/assets/main.js?nfdpl=abc123'])

    const nested = { output: { filename: 'assets/main.js', publicPath: '' } }
    const page = { base: '/', filename: 'pages/index.html' }
    const { readScripts: readNestedScripts } = await build(
      { ...nested, plugins: [createHtmlPlugin(page)] },
      { patterns: ['^/assets/main\\.js$'], token: 'abc123' },
    )
    expect(await readNestedScripts('pages/index.html')).toEqual(['assets/main.js?nfdpl=abc123'])
  })

  test.for(['node', 'async-node'] as const)('does not break lazily loaded chunks with target "%s"', async (target) => {
    const { main } = await build({ target })
    const { stdout } = await promisify(execFile)(process.execPath, [main])

    expect(stdout).toBe('lazy chunk\n')
  })

  test('is a no-op without a token', async () => {
    delete env.NETLIFY_SKEW_PROTECTION_TOKEN
    const { readManifest, requestedUrls } = await build({}, {})

    expect(await requestedUrls()).toEqual(['/assets/lazy.css', '/assets/lazy.js'])
    expect(await readManifest()).toBeNull()
  })
})
