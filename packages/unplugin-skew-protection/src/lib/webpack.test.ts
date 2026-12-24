import { createRequire } from 'node:module'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, test } from 'vitest'
import HtmlWebpackPlugin from 'html-webpack-plugin'
import MiniCssExtractPlugin from 'mini-css-extract-plugin'
import webpack, { type Compiler, type Configuration, type Stats } from 'webpack'

import { applySkewProtectionWebpackPlugin } from './webpack.js'
import { assertDefined } from './test-utils.js'
import { resolveOptions, type SkewProtectionOptions } from './options.js'

function compile(config: Configuration): Promise<Stats> {
  return new Promise((resolve, reject) => {
    webpack(config, (err, stats) => {
      if (err) {
        reject(err)
        return
      }

      if (!stats) {
        reject(new Error('webpack compiled without stats'))
        return
      }

      if (stats.hasErrors()) {
        reject(
          new Error(
            stats.toString({
              errorDetails: true,
            }),
          ),
        )

        return
      }

      resolve(stats)
    })
  })
}

// Executes a compiled webpack runtime in a minimal DOM shim and returns URLs
// requested for lazy chunks, letting tests verify actual chunk-loading behavior
// instead of searching bundle source text.

async function captureRequestedUrls(mainBundle: string): Promise<string[]> {
  const capturedUrls: string[] = []

  const context: {
    [key: string]: unknown
    self: unknown
  } = {
    // Webpack's chunk-load runtime schedules a real timeout before `appendChild` and only clears
    // it from the script's `onload`/`onerror` handlers, which this shim never invokes — using the
    // real timers here would leave a live ~120s timer referenced after every call.
    clearTimeout: () => undefined,
    console,
    document: {
      createElement: () => ({}),
      getElementsByTagName: () => [],
      head: {
        appendChild(element: { href?: string; src?: string }) {
          return capturedUrls.push(element.src ?? element.href ?? '')
        },
      },
    },
    module: {
      exports: {},
    },
    self: undefined,
    setTimeout: () => 0,
  }

  context.self = context
  const vm = await import('node:vm')
  vm.createContext(context)
  vm.runInContext(mainBundle, context, {
    filename: 'main.js',
  })

  await new Promise((resolve) => setTimeout(resolve, 50))
  return capturedUrls
}

describe('applySkewProtectionWebpackPlugin', () => {
  const dirsToClean: string[] = []

  afterEach(async () => {
    await Promise.all(
      dirsToClean.splice(0).map((dir) =>
        rm(dir, {
          force: true,
          recursive: true,
        }),
      ),
    )
  })

  const setupFixture = async () => {
    const root = await mkdtemp(join(tmpdir(), 'skew-protection-webpack-'))
    dirsToClean.push(root)
    await writeFile(join(root, 'index.js'), `import('./lazy.js').then((m) => console.log(m.default))`)
    await writeFile(join(root, 'lazy.js'), `module.exports = 'lazy chunk'`)
    return root
  }

  test('wraps the chunk-loading runtime so lazily loaded chunks are requested with the query parameter', async () => {
    const root = await setupFixture()

    const resolved = assertDefined(
      resolveOptions({
        paramName: 'nfdpl',
        token: 'abc123',
      }),
    )

    const stats = await compile({
      context: root,
      entry: join(root, 'index.js'),
      mode: 'production',
      optimization: {
        minimize: false,
      },
      output: {
        filename: 'main.js',
        path: join(root, 'dist'),
        publicPath: '/assets/',
      },
      plugins: [
        {
          apply(compiler: Compiler) {
            applySkewProtectionWebpackPlugin(compiler, resolved)
          },
        },
      ],
    })

    const { chunks } = stats.toJson({
      chunks: true,
    })

    const lazyChunk = assertDefined(assertDefined(chunks).find((chunk) => !chunk.names.includes('main')))
    const lazyChunkFile = assertDefined(lazyChunk.files)[0]

    const mainBundle = await readFile(join(root, 'dist', 'main.js'), 'utf8')
    expect(mainBundle).toContain('nfdpl=abc123')

    const capturedUrls = await captureRequestedUrls(mainBundle)
    expect(capturedUrls).toEqual([`/assets/${lazyChunkFile}?nfdpl=abc123`])
  })

  test('matches each chunk against the configured patterns individually, not by a fixed asset-type probe', async () => {
    const root = await mkdtemp(join(tmpdir(), 'skew-protection-webpack-'))
    dirsToClean.push(root)

    await writeFile(
      join(root, 'index.js'),
      [
        `import(/* webpackChunkName: "included" */ './included.js').then((m) => console.log(m.default))`,
        `import(/* webpackChunkName: "excluded" */ './excluded.js').then((m) => console.log(m.default))`,
      ].join('\n'),
    )
    await writeFile(join(root, 'included.js'), `module.exports = 'included chunk'`)
    await writeFile(join(root, 'excluded.js'), `module.exports = 'excluded chunk'`)

    const resolved = assertDefined(
      resolveOptions({
        paramName: 'nfdpl',
        // Matches only the path of the "included" chunk, and not "excluded.js" or "main.js"
        patterns: ['^/assets/included\\.js$'],
        token: 'abc123',
      }),
    )

    await compile({
      context: root,
      entry: join(root, 'index.js'),
      mode: 'production',
      optimization: {
        minimize: false,
      },
      output: {
        chunkFilename: '[name].js',
        filename: 'main.js',
        path: join(root, 'dist'),
        publicPath: '/assets/',
      },
      plugins: [
        {
          apply(compiler: Compiler) {
            applySkewProtectionWebpackPlugin(compiler, resolved)
          },
        },
      ],
    })

    const mainBundle = await readFile(join(root, 'dist', 'main.js'), 'utf8')
    const capturedUrls = await captureRequestedUrls(mainBundle)

    expect(capturedUrls).toContainEqual('/assets/included.js?nfdpl=abc123')
    expect(capturedUrls).toContainEqual('/assets/excluded.js')
  })

  test('is a no-op when patterns do not match JS/CSS assets', async () => {
    const root = await setupFixture()

    const resolved = assertDefined(
      resolveOptions({
        paramName: 'nfdpl',
        patterns: ['.*\\.wasm$'],
        token: 'abc123',
      }),
    )

    const stats = await compile({
      context: root,
      entry: join(root, 'index.js'),
      mode: 'production',
      optimization: {
        minimize: false,
      },
      output: {
        filename: 'main.js',
        path: join(root, 'dist'),
        publicPath: '/assets/',
      },
      plugins: [
        {
          apply(compiler: Compiler) {
            applySkewProtectionWebpackPlugin(compiler, resolved)
          },
        },
      ],
    })

    const { chunks } = stats.toJson({
      chunks: true,
    })

    const lazyChunk = assertDefined(assertDefined(chunks).find((chunk) => !chunk.names.includes('main')))
    const lazyChunkFile = assertDefined(lazyChunk.files)[0]

    const mainBundle = await readFile(join(root, 'dist', 'main.js'), 'utf8')
    const capturedUrls = await captureRequestedUrls(mainBundle)

    expect(capturedUrls).toEqual([`/assets/${lazyChunkFile}`])
  })

  test('stamps lazily loaded CSS chunks extracted by mini-css-extract-plugin', async () => {
    const root = await setupFixture()
    await writeFile(join(root, 'lazy.js'), `import './lazy.css'\nexport default 'lazy chunk'`)
    await writeFile(join(root, 'lazy.css'), 'body { color: red }')
    const resolved = assertDefined(resolveOptions({ paramName: 'nfdpl', token: 'abc123' }))

    await compile({
      context: root,
      entry: join(root, 'index.js'),
      mode: 'production',
      module: {
        rules: [
          { test: /\.css$/, use: [MiniCssExtractPlugin.loader, fileURLToPath(import.meta.resolve('css-loader'))] },
        ],
      },
      optimization: { minimize: false },
      output: { chunkFilename: 'lazy.js', filename: 'main.js', path: join(root, 'dist'), publicPath: '/assets/' },
      plugins: [
        {
          apply(compiler: Compiler) {
            applySkewProtectionWebpackPlugin(compiler, resolved)
          },
        },
        new MiniCssExtractPlugin({ chunkFilename: 'lazy.css' }),
      ],
    })

    const capturedUrls = await captureRequestedUrls(await readFile(join(root, 'dist', 'main.js'), 'utf8'))
    expect(capturedUrls.sort()).toEqual(['/assets/lazy.css?nfdpl=abc123', '/assets/lazy.js?nfdpl=abc123'])
  })

  test('decorates initial script/link tags emitted by html-webpack-plugin', async () => {
    const root = await setupFixture()
    const resolved = assertDefined(
      resolveOptions({
        paramName: 'nfdpl',
        token: 'abc123',
      }),
    )

    await compile({
      context: root,
      entry: join(root, 'index.js'),
      mode: 'production',
      optimization: {
        minimize: false,
      },
      output: {
        filename: 'main.js',
        path: join(root, 'dist'),
        publicPath: '/assets/',
      },
      plugins: [
        new HtmlWebpackPlugin(),
        {
          apply(compiler: Compiler) {
            applySkewProtectionWebpackPlugin(compiler, resolved)
          },
        },
      ],
    })

    const html = await readFile(join(root, 'dist', 'index.html'), 'utf8')
    expect(html).toContain('nfdpl=abc123')
  })

  const build = async (config: Configuration, options: SkewProtectionOptions = {}) => {
    const root = await setupFixture()
    const resolved = assertDefined(resolveOptions({ token: 'abc123', ...options }))

    await compile({
      context: root,
      entry: join(root, 'index.js'),
      mode: 'production',
      ...config,
      output: { chunkFilename: 'lazy.js', filename: 'main.js', path: join(root, 'dist'), ...config.output },
      plugins: [
        ...(config.plugins ?? []),
        {
          apply: (compiler: Compiler) => {
            applySkewProtectionWebpackPlugin(compiler, resolved)
          },
        },
      ],
    })

    const readScripts = async () => {
      const html = await readFile(join(root, 'dist', 'index.html'), 'utf8')
      return [...html.matchAll(/src="([^"]*)"/g)].map(([, src]) => src)
    }

    return { main: join(root, 'dist', 'main.js'), readScripts }
  }

  test.for<Configuration>([
    { target: 'node' },
    { target: 'async-node' },
    { target: 'node', output: { chunkLoading: 'async-node' } },
  ])('does not break lazily loaded chunks in server builds (%j)', async (config) => {
    const { main } = await build(config)
    const { stdout } = await promisify(execFile)(process.execPath, [main])

    expect(stdout).toBe('lazy chunk\n')
  })

  test('stamps filenames that already have a query string', async () => {
    const { main, readScripts } = await build({
      output: { chunkFilename: 'lazy.js?v=[contenthash]', filename: 'main.js?v=[contenthash]', publicPath: '/' },
      plugins: [new HtmlWebpackPlugin()],
    })

    expect(await readScripts()).toEqual([expect.stringMatching(/^\/main\.js\?v=\w+&(amp;)?nfdpl=abc123$/)])
    expect(await captureRequestedUrls(await readFile(main, 'utf8'))).toEqual([
      expect.stringMatching(/^\/lazy\.js\?v=\w+&nfdpl=abc123$/),
    ])
  })

  test('stamps tags with the `hash` option of html-webpack-plugin', async () => {
    const { readScripts } = await build({ plugins: [new HtmlWebpackPlugin({ hash: true })] })
    expect(await readScripts()).toEqual([expect.stringMatching(/^main\.js\?\w+&(amp;)?nfdpl=abc123$/)])
  })

  test.for(['/static/', 'https://assets.example.com/static/', '/static/nested/../'])(
    'matches patterns against the absolute path of tags and chunks with public path "%s"',
    async (publicPath) => {
      const config = { output: { publicPath }, plugins: [new HtmlWebpackPlugin()] }
      const matching = await build(config, { patterns: ['^/static/(main|lazy)\\.js$'] })

      expect(await matching.readScripts()).toEqual([`${publicPath}main.js?nfdpl=abc123`])
      expect(await captureRequestedUrls(await readFile(matching.main, 'utf8'))).toEqual([
        `${publicPath}lazy.js?nfdpl=abc123`,
      ])

      const other = await build(
        { ...config, plugins: [new HtmlWebpackPlugin()] },
        { patterns: ['^/(main|lazy)\\.js$'] },
      )

      expect(await other.readScripts()).toEqual([`${publicPath}main.js`])
      expect(await captureRequestedUrls(await readFile(other.main, 'utf8'))).toEqual([`${publicPath}lazy.js`])
    },
  )

  test('does not stamp third-party scripts', async () => {
    const thirdParty = 'https://cdn.example.com/third-party.js'

    const { readScripts } = await build({
      plugins: [
        new HtmlWebpackPlugin(),
        {
          apply(compiler: Compiler) {
            compiler.hooks.compilation.tap('third-party', (compilation) => {
              HtmlWebpackPlugin.getHooks(compilation).alterAssetTags.tap({ name: 'third-party', stage: -1 }, (data) => {
                data.assetTags.scripts.push({
                  attributes: { src: thirdParty },
                  meta: {},
                  tagName: 'script',
                  voidTag: false,
                })
                return data
              })
            })
          },
        },
      ],
    })

    expect(await readScripts()).toEqual(['main.js?nfdpl=abc123', thirdParty])
  })

  test('finds the copy of html-webpack-plugin that the app uses', async () => {
    const require = createRequire(import.meta.url)
    const paths = Object.keys(require.cache).filter((path) => /[\\/]html-webpack-plugin[\\/]/.test(path))
    const cached = paths.map((path) => [path, require.cache[path]] as const)

    for (const path of paths) {
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
      delete require.cache[path]
    }

    const OtherHtmlWebpackPlugin = require('html-webpack-plugin') as typeof HtmlWebpackPlugin

    for (const path of Object.keys(require.cache).filter((file) => /[\\/]html-webpack-plugin[\\/]/.test(file))) {
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
      delete require.cache[path]
    }

    Object.assign(require.cache, Object.fromEntries(cached))
    expect(OtherHtmlWebpackPlugin).not.toBe(require('html-webpack-plugin'))

    const { readScripts } = await build({ plugins: [new OtherHtmlWebpackPlugin()] })
    expect(await readScripts()).toEqual(['main.js?nfdpl=abc123'])
  })
})
