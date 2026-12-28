import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, posix } from 'node:path'

import { originalPositionFor, TraceMap } from '@jridgewell/trace-mapping'
import { build as buildLatest, createLogger, type InlineConfig, version as latestVersion } from 'vite'
import { build as build7, version as version7 } from 'vite-7'
import { build as build84, version as version84 } from 'vite-8.4'
import { afterEach, describe, expect, test } from 'vitest'

import skewProtection, { type SkewProtectionOptions } from './vite.js'

const SVG = '<svg xmlns="http://www.w3.org/2000/svg"/>'
const MANIFEST = '.netlify/v1/skew-protection.json'
const STAMP = '?nfdpl=abc123'

const FILES = {
  'index.html': `<html><head><link rel="icon" href="/favicon.svg"><link rel="stylesheet" href="/html.css"></head>
    <body><img src="/html.svg" srcset="/srcset.svg 2x"><script type="module" src="/entry.js"></script></body></html>`,
  'public/favicon.svg': SVG,
  'html.css': 'html { color: red }',
  'html.svg': SVG,
  'srcset.svg': SVG,
  'entry.js': `
    import './entry.css'
    import { vendor } from './vendor.js'
    import image from './image.svg'
    import cssUrl from './as-url.css?url'
    import QueryWorker from './query-worker.js?worker'
    vendor(image, cssUrl, new URL('./new-url.svg', import.meta.url).href)
    new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })
    new QueryWorker()
    import('./lazy.js').then((m) => m.default())
    import('./only.css')
    const globbed = import.meta.glob('./glob/*.js')
    globbed['./glob/a.js']()
    console.log('marker-entry')`,
  'entry.css': `@font-face { font-family: F; src: url('./font.woff2') } body { background: url('./background.svg') }`,
  'as-url.css': 'a { color: red }',
  'only.css': 'b { color: red }',
  'vendor.js': 'export const vendor = (...args) => console.log(args)',
  'lazy.js': `import './lazy.css'\nimport { vendor } from './vendor.js'\nexport default () => vendor('marker-lazy')`,
  'lazy.css': `i { background: url('./lazy-background.svg#icon') }`,
  'glob/a.js': 'export default 1',
  'worker.js': `import('./worker-dep.js').then((m) => postMessage(m.default))`,
  'query-worker.js': `import('./worker-dep.js').then((m) => postMessage(m.default))`,
  'worker-dep.js': 'export default "dep"',
  'image.svg': SVG,
  'new-url.svg': SVG,
  'background.svg': SVG,
  'lazy-background.svg': SVG,
  'font.woff2': 'font',
}

type Build = typeof buildLatest

const VERSIONS: [version: string, build: Build][] = [
  [version7, build7 as unknown as Build],
  [version84, build84 as unknown as Build],
  [latestVersion, buildLatest],
]

describe.for(VERSIONS)('vite plugin with Vite %s', ([version, build]) => {
  const roots: string[] = []

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })))
  })

  async function run(
    options: SkewProtectionOptions = {},
    config: InlineConfig = {},
    files: Record<string, string> = {},
  ) {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'skew-protection-vite-')))
    roots.push(root)

    for (const [name, contents] of Object.entries({ ...FILES, ...files })) {
      await mkdir(dirname(join(root, name)), { recursive: true })
      await writeFile(join(root, name), contents)
    }

    await build({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [skewProtection({ baseDir: root, token: 'abc123', ...options })],
      ...config,
      // Vite 7 doesn't support dynamic imports in its default worker format
      worker: { format: 'es', ...config.worker },
      build: {
        assetsInlineLimit: 0,
        [version.startsWith('7') ? 'rollupOptions' : 'rolldownOptions']: {
          output: {
            manualChunks: (id: string) => (id.includes('vendor.js') ? 'vendor' : undefined),
          },
        },
        ...config.build,
      },
    })

    const emitted = (await readdir(join(root, 'dist'), { recursive: true })).filter((name) => /\.\w+$/.test(name))
    const references: { host: string; file: string; stamped: boolean }[] = []

    for (const host of emitted.filter((name) => /\.(m?js|css|html)$/.test(name))) {
      const code = await readFile(join(root, 'dist', host), 'utf8')

      for (const file of emitted.map((name) => name.split(/[/\\]/).at(-1) ?? name)) {
        for (const after of code
          .replace(/\/\/# sourceMappingURL=.*/, '')
          .split(file)
          .slice(1)) {
          references.push({ host, file, stamped: after.startsWith(STAMP) })
        }
      }
    }

    const manifest = await readFile(join(root, MANIFEST), 'utf8').catch(() => null)
    return { emitted, manifest, references, dist: join(root, 'dist') }
  }

  test.for(['/', './', '/sub/', 'https://example.com/'])('stamps every built URL with base "%s"', async (base) => {
    const { emitted, manifest, references } = await run({}, { base })

    expect(references.filter(({ stamped }) => !stamped)).toEqual([])

    // Guards against the check above passing because a file is not referenced in the first place
    const referenced = new Set(references.map(({ file }) => file))
    const unreferenced = emitted.filter((name) => !referenced.has(name.split(/[/\\]/).at(-1) ?? name))
    expect(unreferenced).toEqual(['index.html'])
    expect(manifest).not.toBeNull()
  })

  test('matches patterns against the absolute path, also for relative chunk imports', async () => {
    const { references } = await run({ patterns: ['^/sub/assets/.*\\.js$'] }, { base: '/sub/' })

    expect(references.length).toBeGreaterThan(0)
    expect(references.filter(({ file, stamped }) => stamped !== file.endsWith('.js'))).toEqual([])
  })

  test.for([
    ['string', 'static/files/[name]-[hash][extname]'],
    ['function', () => 'static/files/[name]-[hash][extname]'],
  ] as const)('stamps URLs in CSS with a relative base and `assetFileNames` as a %s', async ([, assetFileNames]) => {
    const { dist, emitted } = await run(
      { patterns: ['^/static/files/.*'] },
      {
        base: './',
        build: { [version.startsWith('7') ? 'rollupOptions' : 'rolldownOptions']: { output: { assetFileNames } } },
      },
    )
    const urls: string[] = []

    for (const name of emitted.filter((file) => file.endsWith('.css'))) {
      for (const [, url = ''] of (await readFile(join(dist, name), 'utf8')).matchAll(/url\(["']?([^"')]+)/g)) {
        urls.push(url)
        expect(emitted.map((file) => file.replace(/\\/g, '/'))).toContain(
          posix.join(posix.dirname(name.replace(/\\/g, '/')), url.replace(/[?#].*/, '')),
        )
      }
    }

    expect(urls.length).toBeGreaterThanOrEqual(3)
    expect(urls.filter((url) => !url.includes(STAMP))).toEqual([])
  })

  test.for(['/', './'])('encodes filenames once with base "%s"', async (base) => {
    const { dist, emitted } = await run(
      {},
      { base },
      {
        'entry.css': `body { background: url('/logo mark.svg') }`,
        'entry.js': `import './entry.css'\nimport logo from '/logo mark.svg'\nconsole.log(logo)`,
        'index.html': `<link rel="icon" href="/logo mark.svg"><script type="module" src="/entry.js"></script>`,
        'public/logo mark.svg': SVG,
      },
    )

    for (const extension of ['.css', '.html', '.js']) {
      const code = await Promise.all(
        emitted
          .filter((name) => name.endsWith(extension) && !name.includes('worker'))
          .map((name) => readFile(join(dist, name), 'utf8')),
      )
      expect(code.join('\n')).toMatch(/logo(?:%20| )mark\.svg\?nfdpl=abc123/)
      expect(code.join('\n')).not.toContain('%2520')
    }
  })

  // Vite 8 passes the original file name to `assetFileNames`, but the plugin can't know it
  // Vite 7 doesn't pass it for stylesheets, so its own URLs don't work either
  test.runIf(!version.startsWith('7'))(
    'emits working URLs when `assetFileNames` depends on the original file name',
    async () => {
      const assetFileNames = ({ originalFileNames }: { originalFileNames: string[] }) =>
        originalFileNames[0]?.startsWith('src/') ? 'static/files/[name][extname]' : 'assets/[name][extname]'
      const { dist, emitted } = await run(
        {},
        {
          base: './',
          build: { rolldownOptions: { output: { assetFileNames } } },
        },
        {
          'index.html': `<script type="module" src="/src/theme.js"></script>`,
          'src/icon.svg': SVG,
          'src/theme.css': `body { background: url('./icon.svg') }`,
          'src/theme.js': `import './theme.css'`,
        },
      )
      const name = emitted.map((file) => file.replace(/\\/g, '/')).find((file) => file.endsWith('.css')) ?? ''
      const [, url = ''] = /url\(["']?([^"')?]+)/.exec(await readFile(join(dist, name), 'utf8')) ?? []

      expect(emitted.map((file) => file.replace(/\\/g, '/'))).toContain(posix.join(posix.dirname(name), url))
    },
  )

  // It has to be the real path, so the plugin can't call it with a made up one
  test.for(['/', './'])('supports `assetFileNames` that throws for unknown files with base "%s"', async (base) => {
    const assetFileNames = ({ originalFileNames }: { originalFileNames: string[] }) => {
      if (originalFileNames[0] && !/^(?:src\/|public\/|index\.html)/.test(originalFileNames[0])) {
        throw new Error(`Unknown file: ${originalFileNames[0]}`)
      }

      return 'assets/[name][extname]'
    }
    const { emitted } = await run(
      {},
      {
        base,
        build: { [version.startsWith('7') ? 'rollupOptions' : 'rolldownOptions']: { output: { assetFileNames } } },
      },
      {
        'index.html': `<script type="module" src="/src/theme.js"></script>`,
        'src/icon.svg': SVG,
        'src/theme.css': `body { background: url('./icon.svg') }`,
        'src/theme.js': `import './theme.css'`,
      },
    )

    expect(emitted.filter((name) => name.endsWith('.css'))).toHaveLength(1)
  })

  test.runIf(version === version7)('calls `assetFileNames` for CSS with the same names as Vite 7', async () => {
    const calls: unknown[] = []
    const assetFileNames = (asset: { names: string[]; originalFileName?: unknown; originalFileNames: string[] }) => {
      if (asset.names[0] === 'index.css') {
        calls.push([asset.originalFileName, asset.originalFileNames])
      }

      return 'static/[name]-[hash][extname]'
    }

    await run({ token: '0' }, { base: './', build: { rollupOptions: { output: { assetFileNames } } } })
    const [expected] = calls.splice(0)
    await run({}, { base: './', build: { rollupOptions: { output: { assetFileNames } } } })

    expect(expected).toEqual([null, []])
    expect(calls.filter((call) => JSON.stringify(call) === '[null,[]]').length).toBeGreaterThan(1)
    expect(calls.flat()).not.toContain(undefined)
  })

  test.runIf(version === latestVersion)('stamps URLs in CSS if its directory is unknown', async () => {
    const { dist, emitted } = await run(
      { patterns: ['^/static/.*'] },
      {
        base: './',
        build: {
          rolldownOptions: {
            output: {
              assetFileNames: ({ originalFileNames }) =>
                originalFileNames[0]?.endsWith('.svg')
                  ? 'static/images/[name][extname]'
                  : 'static/styles/[name][extname]',
            },
          },
        },
      },
    )
    const css = await Promise.all(
      emitted.filter((name) => name.endsWith('.css')).map((name) => readFile(join(dist, name), 'utf8')),
    )

    // All images have the same contents, so only one of them is emitted
    expect(css.join('\n')).toContain(`../images/html.svg${STAMP}`)
  })

  test('stamps chunks that only contain re-exports', async () => {
    const { references } = await run(
      {},
      {},
      {
        'entry.js': `import { other } from './vendor.js'\nimport('./lazy.js').then((m) => console.log(m.vendor, other))`,
        'lazy.js': `export { vendor } from './vendor.js'`,
        'vendor.js': `export const vendor = 'vendor'\nexport const other = 'other'`,
      },
    )

    expect(references.filter(({ stamped }) => !stamped)).toEqual([])
  })

  test('encodes the token once', async () => {
    const { dist, emitted } = await run({ token: 'a/b' }, { base: './' })
    const code = await Promise.all(
      emitted.filter((name) => /\.(js|css|html)$/.test(name)).map((name) => readFile(join(dist, name), 'utf8')),
    )

    expect(code.join('\n')).toContain('?nfdpl=a%2Fb')
    expect(code.join('\n')).not.toContain('a%252Fb')
  })

  test('preserves worker plugins configured by the user', async () => {
    let called = false

    const { references } = await run(
      {},
      {
        worker: {
          plugins: () => [
            {
              name: 'user-worker-plugin',
              renderStart() {
                called = true
              },
            },
          ],
        },
      },
    )

    expect(called).toBe(true)
    expect(references.filter(({ stamped }) => !stamped)).toEqual([])
  })

  test('stamps assets but not chunk imports in server builds', async () => {
    const { references } = await run({}, { build: { ssr: 'entry.js', ssrEmitAssets: true } })
    const chunks = references.filter(
      ({ host, file }) => /^(lazy|vendor|a)\b.*\.m?js$/.test(file) && !host.includes('worker'),
    )
    const assets = references.filter(({ file }) => /^image.*\.svg$/.test(file))

    expect(chunks.length).toBeGreaterThan(0)
    expect(chunks.filter(({ stamped }) => stamped)).toEqual([])
    expect(assets.length).toBeGreaterThan(0)
    expect(assets.filter(({ stamped }) => !stamped)).toEqual([])
  })

  test.for(['es', 'iife'] as const)('stamps URLs in "%s" workers with a relative base', async (format) => {
    const worker = `import image from './image.svg'\npostMessage(image)`
    const { references } = await run(
      {},
      { base: './', worker: { format } },
      { 'query-worker.js': worker, 'worker.js': worker },
    )

    const inWorkers = references.filter(({ host, file }) => host.includes('worker') && file.endsWith('.svg'))
    expect(inWorkers).toHaveLength(2)
    expect(references.filter(({ stamped }) => !stamped)).toEqual([])
  })

  test('emits chunks with a different filename for each token', async () => {
    const [first, second] = await Promise.all([run(), run({ token: 'def456' })])
    const getEntry = ({ emitted }: { emitted: string[] }) => emitted.find((name) => /index-.*\.js$/.test(name))

    expect(getEntry(first)).toBeDefined()
    expect(getEntry(first)).not.toBe(getEntry(second))
  })

  test.for([true, 'inline', 'hidden'] as const)(
    'keeps source maps accurate with `build.sourcemap: %s`',
    async (sourcemap) => {
      const getMarkers = async (token: string) => {
        const { dist, emitted } = await run({ token }, { build: { sourcemap } })
        const markers: Record<string, unknown> = {}

        for (const name of emitted.filter((file) => file.endsWith('.js'))) {
          const code = await readFile(join(dist, name), 'utf8')
          const inlined = /\/\/# sourceMappingURL=data:.*?base64,(.*)/.exec(code)?.[1]

          expect(code.split('//# sourceMappingURL=').length - 1).toBe(sourcemap === 'hidden' ? 0 : 1)

          const map = new TraceMap(
            inlined ? Buffer.from(inlined, 'base64').toString() : await readFile(join(dist, `${name}.map`), 'utf8'),
          )

          for (const [index, line] of code.split('\n').entries()) {
            for (const { 0: marker, index: column } of line.matchAll(/marker-\w+/g)) {
              if (!line.startsWith('//#')) {
                const { source, ...position } = originalPositionFor(map, { column: column - 1, line: index + 1 })
                markers[marker] = { ...position, source: source?.split('/').at(-1) }
              }
            }
          }
        }

        return markers
      }

      const [unstamped, stamped] = await Promise.all([getMarkers('0'), getMarkers('abc123')])

      expect(stamped).toMatchObject({ 'marker-entry': { source: 'entry.js' }, 'marker-lazy': { source: 'lazy.js' } })
      expect(stamped).toEqual(unstamped)
    },
  )

  test('warns and does nothing when `experimental.renderBuiltUrl` takes precedence', async () => {
    const warnings: string[] = []
    const customLogger = createLogger('silent')
    customLogger.warn = (message) => warnings.push(message)

    const { manifest, references } = await run({}, { customLogger, experimental: { renderBuiltUrl: () => undefined } })

    expect(warnings.join('\n')).toContain('Skew protection is disabled for this build')
    expect(references.filter(({ stamped }) => stamped)).toEqual([])
    expect(manifest).toBeNull()
  })

  test.runIf(version === version84)('does nothing with `build.chunkImportMap` before Vite 8.5', async () => {
    const { manifest, references } = await run({}, { build: { chunkImportMap: true } })

    expect(references.filter(({ stamped }) => stamped)).toEqual([])
    expect(manifest).toBeNull()
  })

  test('is a no-op without a token', async () => {
    const { manifest, references } = await run({ token: '0' })

    expect(references.filter(({ stamped }) => stamped)).toEqual([])
    expect(manifest).toBeNull()
  })
})
