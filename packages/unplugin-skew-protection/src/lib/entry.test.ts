import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { originalPositionFor, TraceMap } from '@jridgewell/trace-mapping'
import { afterEach, describe, expect, test } from 'vitest'
import { rolldown } from 'rolldown'
import { rollup } from 'rollup'

import rolldownSkewProtection from '../rolldown.js'
import rollupSkewProtection from '../rollup.js'

// Loads the entry the way a page without the token does. The lazy chunk imports `store` back from the entry.
const FILES = {
  'main.js': `
    import { external } from 'some-package/external.js'
    globalThis.runs = (globalThis.runs ?? 0) + 1
    export const store = new Map([['external', external]])
    export default 'default export'
    export const result = globalThis.runs > 1 ? undefined : import('./lazy.js').then((lazy) => lazy.get())
    export const fail = () => { throw new Error('marker') }`,
  'lazy.js': `import { store } from './main.js'\nexport const get = () => store`,
  'package.json': '{ "type": "module" }',
}

const CHECK = `
  import { readdirSync } from 'node:fs'
  const entry = readdirSync('dist').find((name) => /^main(?!.*-shared).*\\.js$/.test(name))
  const main = await import('./dist/' + entry)
  const store = await main.result
  console.log(JSON.stringify({
    default: main.default, external: store.get('external'), isSameStore: store === main.store, runs: globalThis.runs,
  }))`

describe.for(['rollup', 'rolldown'] as const)('entries that lazy chunks import from, with %s', (bundler) => {
  const roots: string[] = []

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })))
  })

  async function run(
    entryFileNames: string,
    sourcemap: boolean | 'inline' = false,
    entries: Record<string, string> = {},
    patterns?: string[],
  ) {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'skew-protection-entry-')))
    roots.push(root)

    await mkdir(join(root, 'node_modules/some-package'), { recursive: true })
    await writeFile(join(root, 'node_modules/some-package/package.json'), '{ "type": "module" }')
    await writeFile(join(root, 'node_modules/some-package/external.js'), `export const external = 'external'`)

    for (const [name, contents] of Object.entries({ ...FILES, ...entries, 'check.js': CHECK })) {
      await writeFile(join(root, name), contents)
    }

    const input = {
      external: ['some-package/external.js'],
      input: ['main.js', ...Object.keys(entries)].map((name) => join(root, name)),
    }
    const options = { baseDir: root, patterns, token: 'abc123' }
    const output = { dir: join(root, 'dist'), entryFileNames, format: 'es', sourcemap } as const

    if (bundler === 'rollup') {
      await (await rollup({ ...input, plugins: [rollupSkewProtection(options)] })).write(output)
    } else {
      await (await rolldown({ ...input, plugins: [rolldownSkewProtection(options)] })).write(output)
    }

    const { stdout } = await promisify(execFile)(process.execPath, ['check.js'], { cwd: root })
    return { dist: join(root, 'dist'), names: await readdir(join(root, 'dist')), result: JSON.parse(stdout) as unknown }
  }

  test.for(['[name].js', '[name]-[hash].js'])('evaluates the entry once with `entryFileNames: %s`', async (names) => {
    const { result } = await run(names)
    expect(result).toEqual({ default: 'default export', external: 'external', isSameStore: true, runs: 1 })
  })

  test.for([true, 'inline'] as const)('keeps source maps accurate with `sourcemap: %s`', async (sourcemap) => {
    const { dist, names } = await run('[name].js', sourcemap)
    const code = await readFile(join(dist, 'main-shared.js'), 'utf8')
    const url = /\/\/# sourceMappingURL=(.*)/.exec(code)?.[1] ?? ''
    const map = url.startsWith('data:')
      ? Buffer.from(url.split('base64,')[1] ?? '', 'base64').toString()
      : await readFile(join(dist, url), 'utf8')

    const lines = code.split('\n')
    const line = lines.findIndex((text) => text.includes('marker') && !text.startsWith('//#'))
    const position = originalPositionFor(new TraceMap(map), {
      column: lines[line]?.indexOf('new Error') ?? 0,
      line: line + 1,
    })

    expect(names).toContain('main-shared.js')
    expect(position).toMatchObject({ line: 7, source: expect.stringMatching(/main\.js$/) as string })
    expect(await readFile(join(dist, 'main.js'), 'utf8')).not.toContain('sourceMappingURL')
  })

  test('does not overwrite an entry that has the name of the shared file', async () => {
    const { dist, names, result } = await run('[name].js', false, { 'main-shared.js': `console.log('user entry')` })

    expect(result).toEqual({ default: 'default export', external: 'external', isSameStore: true, runs: 1 })
    expect(names).toContain('main-shared2.js')
    expect(await readFile(join(dist, 'main-shared.js'), 'utf8')).toContain('user entry')
  })

  // `CHECK` loads the entry without the token, like the HTML of a page that doesn't get stamped
  test('evaluates the entry once when `patterns` do not match the shared file', async () => {
    const { result } = await run('[name].js', false, {}, ['^/(main|lazy)\\.js$'])
    expect(result).toEqual({ default: 'default export', external: 'external', isSameStore: true, runs: 1 })
  })
})
