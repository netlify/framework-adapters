import { posix } from 'node:path'

import { init, parse } from 'es-module-lexer'
import MagicString from 'magic-string'

import { appendQueryParam, compilePatterns, hasQueryParam, matchesAnyPattern } from './patterns.js'
import type { ResolvedSkewProtectionOptions } from './options.js'

interface NormalizedSourceMap {
  file?: string
  mappings: string
  names: string[]
  sources: string[]
  sourcesContent?: string[]
  version: number
}

type RenderChunkResult = { code: string; map: NormalizedSourceMap } | null
export type RenderChunkHook = (
  code: string,
  chunk: { fileName: string },
  outputOptions: unknown,
  meta: { chunks: Record<string, { isEntry: boolean }> },
) => Promise<RenderChunkResult>

/**
 * Name of the file that holds the code of an entry that other chunks import from. Those chunks import it with the token,
 * while the page may well load the entry itself without one. Browsers would treat these as two modules, and evaluate the
 * entry twice. `rollup.ts` moves the code to this file, and leaves an entry that only re-exports it.
 *
 * `chunkFileNames` are the names of all chunks in the build, so that none of them is overwritten.
 */
export function getSharedFileName(entryFileName: string, chunkFileNames: string[]): string {
  const { dir, ext, name } = posix.parse(entryFileName)
  let sharedFileName = posix.join(dir, `${name}-shared${ext}`)

  for (let index = 2; chunkFileNames.includes(sharedFileName); index++) {
    sharedFileName = posix.join(dir, `${name}-shared${String(index)}${ext}`)
  }

  return sharedFileName
}

// Not all chunks with dependencies contain an `import`, as they can also consist of re-exports only
export function mayHaveImports(code: string): boolean {
  return /\b(?:import|export)\b/.test(code)
}

// Stamps dynamic `import()` call sites, and static cross-chunk `import ... from` specifiers, in
// already-rendered chunk code
export function createRenderChunk(resolved: ResolvedSkewProtectionOptions): RenderChunkHook {
  const regexps = compilePatterns(resolved.patterns)

  return async (code, { fileName }, _outputOptions, { chunks }) => {
    if (!mayHaveImports(code)) {
      return null
    }

    await init

    const [imports] = parse(code)
    let magicString: MagicString | undefined
    let chunkFileNames: string[] | undefined

    for (const imp of imports) {
      // Static imports of emitted chunks are stamped too. Those chunks may also have a modulepreload
      // tag, so leaving these imports unstamped would fetch them twice. Exclude `import.meta` (`d === -2`) and non-literal
      // specifiers, since only plain string literals can be matched against `patterns`.
      if (imp.d === -2 || imp.n === undefined) {
        continue
      }

      const specifier = imp.n

      // Detects an exact paramName=token query parameter to ensure idempotency
      // and avoid matching marker-shaped values embedded in other parameters.
      if (hasQueryParam(specifier, resolved.paramName, resolved.token)) {
        continue
      }

      // Anything that isn't a chunk of this build is an external import, such as a package or a third-party URL
      const [specifierPath = '', suffix = ''] = specifier.split(/(?=[?#])(.*)/s)
      const target = posix.join(posix.dirname(fileName), specifierPath)
      const targetChunk = /^\.{1,2}\//.test(specifierPath) && target in chunks ? chunks[target] : undefined

      if (!targetChunk || !matchesAnyPattern(`/${target}`, regexps)) {
        continue
      }

      let url = specifierPath
      let isProtected = true

      if (targetChunk.isEntry) {
        chunkFileNames ??= Object.keys(chunks)
        const sharedFileName = getSharedFileName(target, chunkFileNames)
        url = posix.join(posix.dirname(specifierPath), posix.basename(sharedFileName))
        isProtected = matchesAnyPattern(`/${sharedFileName}`, regexps)
      }

      const newSpecifier = `${url.startsWith('.') ? url : `./${url}`}${suffix}`
      const stamped = isProtected ? appendQueryParam(newSpecifier, resolved.paramName, resolved.token) : newSpecifier

      // Dynamic import() ranges include the quotes, but static import ranges only cover the
      // specifier. Expand the range to include the quotes so we replace the whole string instead
      // of nesting a new quoted string inside it.
      const isDynamic = imp.d > -1
      const start = isDynamic ? imp.s : imp.s - 1
      const end = isDynamic ? imp.e : imp.e + 1

      // Re-serialize with JSON.stringify to safely handle escaped quotes and backslashes.
      magicString ??= new MagicString(code)
      magicString.overwrite(start, end, JSON.stringify(stamped))
    }

    if (!magicString) {
      return null
    }

    // See https://rolldown.rs/apis/plugin-api/transformations#transforming-a-chunk
    const map = magicString.generateMap({
      hires: 'boundary',
    })

    return {
      code: magicString.toString(),
      map: {
        file: map.file,
        mappings: map.mappings,
        names: map.names,
        sources: map.sources,
        // magic-string types this as `(string | null)[]`; Rollup/Rolldown expect `string[]`.
        sourcesContent: map.sourcesContent?.map((content) => content ?? ''),
        version: map.version,
      },
    }
  }
}
