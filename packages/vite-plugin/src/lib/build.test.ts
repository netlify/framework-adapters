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

const readExcludedPath = async (root: string) => {
  const contents = await readFile(join(root, '.netlify/v1/edge-functions/server.mjs'), 'utf8')

  return JSON.parse(/excludedPath: (.*),/.exec(contents)?.[1] ?? 'null') as unknown
}

type Handler = (request: Request) => Promise<Response>

const importModule = async <T>(path: string) => (await import(pathToFileURL(path).href)) as T

const exists = (path: string) =>
  readFile(path).then(
    () => true,
    () => false,
  )

describe('build targets', () => {
  test('writes a function that serves the SSR entry', async () => {
    const root = await createProject()
    await buildProject(root, {})

    const file = join(root, '.netlify/v1/functions/server.mjs')
    const { default: handler, config } = await importModule<{ default: Handler; config: unknown }>(file)

    expect(config).toMatchObject({ path: '/*', excludedPath: ['/.netlify/*'], preferStatic: true })
    expect(await (await handler(new Request('http://localhost/a'))).text()).toBe('hello from /a')
  })

  test('writes an edge function that leaves every file in the client build to the CDN', async () => {
    const root = await createProject()
    await writeClientBuild(root, ['index.html', 'assets/app.js', 'about/index.html', 'docs.html', 'favicon.ico'])
    await buildProject(root, { target: 'edge' })

    const contents = await readFile(join(root, '.netlify/v1/edge-functions/server.mjs'), 'utf8')

    expect(contents).toContain('path: "/*"')
    expect(contents).toContain('cache: "manual"')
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

    const file = join(root, '.netlify/v1/edge-functions/server.mjs')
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

    const file = join(root, '.netlify/v1/server/index.mjs')
    const { default: server } = await importModule<{ default: { fetch: Handler } }>(file)
    expect(await (await server.fetch(new Request('http://localhost/b'))).text()).toBe('hello from /b')
  })

  test('fails when the project already has its own server', async () => {
    const root = await createProject()
    await mkdir(join(root, 'netlify/server'), { recursive: true })
    await writeFile(join(root, 'netlify/server/index.ts'), 'export default {}')

    await expect(buildProject(root, { target: 'server' })).rejects.toThrow(
      "build.target is set to 'server', but this project already has a Netlify Server in netlify/server/index.ts",
    )
    expect(await exists(join(root, '.netlify/v1/server/index.mjs'))).toBe(false)

    await buildProject(root, { target: 'function' })
  })

  test('fails when another tool already wrote a server', async () => {
    const root = await createProject()
    await mkdir(join(root, '.netlify/v1/server'), { recursive: true })
    await writeFile(join(root, '.netlify/v1/server/index.js'), 'export default {}')

    await expect(buildProject(root, { target: 'server' })).rejects.toThrow(
      'already has a Netlify Server in .netlify/v1/server/index.js',
    )
  })

  test('builds the server again over its own output', async () => {
    const root = await createProject()
    await buildProject(root, { target: 'server' })
    await buildProject(root, { target: 'server' })

    expect(await exists(join(root, '.netlify/v1/server/index.mjs'))).toBe(true)
  })
})
