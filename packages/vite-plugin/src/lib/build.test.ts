import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { platform } from 'node:process'
import { pathToFileURL } from 'node:url'

import { build } from 'vite'
import { afterEach, describe, expect, test } from 'vitest'

import { createBuildPlugin, type BuildPluginOptions } from './build.js'

const cleanupJobs: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(cleanupJobs.splice(0).map((job) => job()))
})

const createProject = async () => {
  const root = await mkdtemp(join(tmpdir(), 'vite-plugin-build-'))
  cleanupJobs.push(() => rm(root, { force: true, recursive: true }))

  await writeFile(
    join(root, 'server.js'),
    `export default { fetch: (request) => new Response("hello from " + new URL(request.url).pathname) }`,
  )
  await mkdir(join(root, 'public', 'fonts'), { recursive: true })
  await writeFile(join(root, 'public', 'favicon.ico'), '')

  return root
}

const buildProject = async (root: string, options: BuildPluginOptions, base?: string) => {
  await build({
    root,
    base,
    logLevel: 'silent',
    build: { ssr: 'server.js', outDir: 'dist/server' },
    environments: { client: { build: { outDir: 'dist/client' } } },
    plugins: [createBuildPlugin(options)],
  })
}

const writeClientBuild = async (root: string, files: string[]) => {
  for (const file of files) {
    await mkdir(dirname(join(root, 'dist/client', file)), { recursive: true })
    await writeFile(join(root, 'dist/client', file), '')
  }
}

const FILES = {
  function: '.netlify/v1/functions/netlify-vite-plugin.mjs',
  edge: '.netlify/v1/edge-functions/netlify-vite-plugin.mjs',
  server: '.netlify/v2/server/index.mjs',
} as const

// JSON, so this also checks that the config is a literal.
const readConfig = async (root: string, target: keyof typeof FILES) => {
  const contents = await readFile(join(root, FILES[target]), 'utf8')
  const [, config = 'null'] = /^export const config = (.*);$/ms.exec(contents) ?? []

  return JSON.parse(config) as Record<string, unknown>
}

const readExcludedPath = async (root: string) => (await readConfig(root, 'edge')).excludedPath

type Handler = (request: Request) => Promise<Response>

const importModule = async <T>(path: string) => (await import(pathToFileURL(path).href)) as T

describe('build targets', () => {
  test('writes a function that serves the SSR entry', async () => {
    const root = await createProject()
    await buildProject(root, {})

    const file = join(root, '.netlify/v1/functions/netlify-vite-plugin.mjs')
    const { default: handler, config } = await importModule<{ default: Handler; config: unknown }>(file)

    expect(config).toMatchObject({ path: '/*', excludedPath: ['/.netlify/*'], preferStatic: true })
    expect(await (await handler(new Request('http://localhost/a'))).text()).toBe('hello from /a')
  })

  test.for([
    { target: 'function', file: '.netlify/v1/functions/netlify-vite-plugin.mjs' },
    { target: 'edge', file: '.netlify/v1/edge-functions/netlify-vite-plugin.mjs' },
  ] as const)('writes a display name with quotes for the $target target', async ({ target, file }) => {
    const root = await createProject()
    const displayName = 'Docs "preview" \\ handler'
    await buildProject(root, { target, displayName })

    const { config } = await importModule<{ config: { name: string } }>(join(root, file))

    expect(config.name).toBe(displayName)
  })

  test('writes an edge function that leaves every file in the client build to the CDN', async () => {
    const root = await createProject()
    await writeClientBuild(root, ['index.html', 'assets/app.js', 'about/index.html', 'docs.html', 'favicon.ico'])
    await buildProject(root, { target: 'edge' })

    expect(await readConfig(root, 'edge')).toMatchObject({ path: '/*', cache: 'manual' })
    expect(await readExcludedPath(root)).toEqual([
      '/.netlify/*',
      '/',
      '/about',
      '/about/',
      '/about/index.html',
      '/assets/app.js',
      '/docs',
      '/docs.html',
      '/favicon.ico',
      '/index.html',
    ])
  })

  test("writes an edge function that sets Node's globals before the SSR entry loads", async () => {
    const root = await createProject()
    await writeFile(
      join(root, 'server.js'),
      `const types = [typeof Buffer, typeof global, typeof setImmediate, typeof clearImmediate].join()
      export default { fetch: () => new Response(types) }`,
    )
    await buildProject(root, { target: 'edge' })

    // Like the edge runtime, where npm packages are the only code that sees them.
    const { Buffer, global, setImmediate, clearImmediate } = Object.getOwnPropertyDescriptors(globalThis)
    const originals = { Buffer, global, setImmediate, clearImmediate }
    cleanupJobs.push(() => {
      Object.defineProperties(globalThis, originals)
      return Promise.resolve()
    })
    for (const name of Object.keys(originals)) {
      Reflect.deleteProperty(globalThis, name)
    }

    const file = join(root, '.netlify/v1/edge-functions/netlify-vite-plugin.mjs')
    const { default: handler } = await importModule<{ default: Handler }>(file)

    expect(await (await handler(new Request('http://localhost/'))).text()).toBe('function,object,function,function')
  })

  test('escapes URLPattern syntax in file names', async () => {
    const root = await createProject()
    await writeClientBuild(root, ['photo(1).png', 'c++.txt', '{a}.js'])
    await buildProject(root, { target: 'edge' })

    expect(await readExcludedPath(root)).toEqual(['/.netlify/*', '/\\{a\\}.js', '/c\\+\\+.txt', '/photo\\(1\\).png'])
  })

  // Windows doesn't allow these characters in file names.
  test.skipIf(platform === 'win32')('escapes URLPattern syntax that only some file systems allow', async () => {
    const root = await createProject()
    await writeClientBuild(root, ['file:v2.js', 'a*b.png', 'what?.html'])
    await buildProject(root, { target: 'edge' })

    expect(await readExcludedPath(root)).toEqual([
      '/.netlify/*',
      '/a\\*b.png',
      '/file\\:v2.js',
      '/what\\?',
      '/what\\?.html',
    ])
  })

  // https://vite.dev/config/shared-options#base
  test.for([
    { base: '', prefix: '/' },
    { base: './', prefix: '/' },
    { base: '/', prefix: '/' },
    { base: '/foo', prefix: '/foo/' },
    { base: '/foo/', prefix: '/foo/' },
    { base: 'https://example.com/foo', prefix: '/foo/' },
    { base: 'https://example.com/foo/', prefix: '/foo/' },
  ])("prefixes the edge function's excluded paths with the base $base", async ({ base, prefix }) => {
    const root = await createProject()
    await writeClientBuild(root, ['index.html', 'bar/index.html', 'docs.html', 'assets/app.js'])
    await buildProject(root, { target: 'edge' }, base)

    const staticPaths = [
      prefix,
      `${prefix}assets/app.js`,
      `${prefix}bar`,
      `${prefix}bar/`,
      `${prefix}bar/index.html`,
      `${prefix}docs`,
      `${prefix}docs.html`,
      `${prefix}index.html`,
      // The root's path without the trailing slash, which only exists under a base.
      ...(prefix === '/' ? [] : [prefix.slice(0, -1)]),
    ]

    expect(await readExcludedPath(root)).toEqual(['/.netlify/*', ...staticPaths.sort()])
  })

  test('falls back to the assets and public directories before the client build has run', async () => {
    const root = await createProject()
    await mkdir(join(root, 'public/about'), { recursive: true })
    await writeFile(join(root, 'public/about/index.html'), '')
    await writeFile(join(root, 'public/docs.html'), '')
    await buildProject(root, { target: 'edge' })

    expect(await readExcludedPath(root)).toEqual([
      '/.netlify/*',
      '/about',
      '/about/',
      '/about/index.html',
      '/assets/*',
      '/docs',
      '/docs.html',
      '/favicon.ico',
    ])
  })

  test('writes a server that serves the SSR entry', async () => {
    const root = await createProject()
    await buildProject(root, { target: 'server' })

    const file = join(root, '.netlify/v2/server/index.mjs')
    const { default: server } = await importModule<{ default: { fetch: Handler } }>(file)
    expect(await (await server.fetch(new Request('http://localhost/b'))).text()).toBe('hello from /b')
    expect(await readConfig(root, 'server')).toEqual({
      generator: expect.stringMatching(/^@netlify\/vite-plugin@/),
      excludedPath: ['/.netlify/*'],
    })
  })
})

describe('config', () => {
  test('passes the function options through, keeping the paths it excludes', async () => {
    const root = await createProject()
    await buildProject(root, {
      config: {
        excludedPath: '/app/admin/*',
        rateLimit: { windowLimit: 10, windowSize: 60 },
        region: 'fra',
        includedFiles: ['content/**', './data/\\*.json'],
        memory: '2gb',
      },
    })

    expect(await readConfig(root, 'function')).toEqual({
      name: '@netlify/vite-plugin server handler',
      generator: expect.stringMatching(/^@netlify\/vite-plugin@/),
      path: '/*',
      excludedPath: ['/.netlify/*', '/app/admin/*'],
      preferStatic: true,
      includedFiles: ['../../../content/**', '../../../data/\\*.json'],
      memory: '2gb',
      rateLimit: { windowLimit: 10, windowSize: 60 },
      region: 'fra',
    })
  })

  test('passes the edge function options through, keeping the paths it excludes', async () => {
    const root = await createProject()
    await writeClientBuild(root, ['index.html'])
    await buildProject(root, {
      target: 'edge',
      config: {
        excludedPath: ['/app/admin/*'],
        onError: 'bypass',
        rateLimit: { action: 'rewrite', to: '/limited', windowLimit: 10, windowSize: 60 },
      },
    })

    expect(await readConfig(root, 'edge')).toEqual({
      name: '@netlify/vite-plugin server handler',
      generator: expect.stringMatching(/^@netlify\/vite-plugin@/),
      path: '/*',
      excludedPath: ['/.netlify/*', '/app/admin/*', '/', '/index.html'],
      cache: 'manual',
      onError: 'bypass',
      rateLimit: { action: 'rewrite', to: '/limited', windowLimit: 10, windowSize: 60 },
    })
  })

  test('passes the server options through', async () => {
    const root = await createProject()
    await buildProject(root, {
      target: 'server',
      config: {
        excludedPath: '/app/static/*',
        includedFiles: ['content/**', '!content/drafts/**'],
        region: 'fra',
        scale: { min: 1, max: 3 },
        size: 'medium',
      },
    })

    expect(await readConfig(root, 'server')).toEqual({
      generator: expect.stringMatching(/^@netlify\/vite-plugin@/),
      excludedPath: ['/.netlify/*', '/app/static/*'],
      includedFiles: ['../../../content/**', '!../../../content/drafts/**'],
      region: 'fra',
      scale: { min: 1, max: 3 },
      size: 'medium',
    })
  })
})
