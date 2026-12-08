import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { join as posixJoin, sep as posixSep } from 'node:path/posix'

import js from 'dedent'
import type { Plugin, ResolvedConfig, Rollup } from 'vite'

import { createLoggerFromViteLogger } from './logger.js'
import { version, name } from '../../package.json'
import type { BuildPluginOptions, BuildTarget } from './types.js'

export type { BuildPluginOptions }

const DEFAULT_DISPLAY_NAME = '@netlify/vite-plugin server handler'
const GENERATOR = `${name}@${version}`

interface Target {
  file: string
  render: (entrypoint: string) => string
}

const TARGETS: Record<BuildTarget, Target> = {
  function: {
    file: '.netlify/v1/functions/netlify-vite-plugin.mjs',
    render: (entrypoint) => js`
      import serverEntrypoint from ${JSON.stringify(entrypoint)};

      if (typeof serverEntrypoint?.fetch !== "function") {
        console.error("The server entry point must have a default export with a property \`fetch: (req: Request) => Promise<Response>\`");
      }

      export default serverEntrypoint.fetch;
    `,
  },

  edge: {
    file: '.netlify/v1/edge-functions/netlify-vite-plugin.mjs',
    // The edge runtime's Deno only exposes Node's globals to npm packages, but
    // server builds bundle those packages (e.g. React's server renderer), so they
    // are set before the entry point is imported.
    render: (entrypoint) => js`
      import { Buffer } from "node:buffer";
      import { clearImmediate, setImmediate } from "node:timers";

      globalThis.Buffer ??= Buffer;
      globalThis.global ??= globalThis;
      globalThis.setImmediate ??= setImmediate;
      globalThis.clearImmediate ??= clearImmediate;

      const { default: serverEntrypoint } = await import(${JSON.stringify(entrypoint)});

      if (typeof serverEntrypoint?.fetch !== "function") {
        console.error("The server entry point must have a default export with a property \`fetch: (req: Request) => Promise<Response>\`");
      }

      export default (request) => serverEntrypoint.fetch(request);
    `,
  },

  server: {
    file: '.netlify/v2/server/index.mjs',
    render: (entrypoint) => js`
      export { default } from ${JSON.stringify(entrypoint)};
    `,
  },
}

const toPosixPath = (path: string) => path.split(sep).join(posixSep)

// TODO(serhalp): In the future, support Remix/RR7 by allowing a custom `getServerEntrypoint`
// passed as a plugin opt.
const getServerEntrypoint = (bundle: Rollup.OutputBundle, outDir: string): string => {
  // Find the built server entry point file in the bundle.
  // NOTE: This assumes there is only one BUNDLE entry and that this is the SERVER request entry point. This is an
  // assumption that everyone in the Vite ecosystem seems to make and it holds for our supported frameworks.
  const entryChunks = Object.values(bundle).filter(
    (chunk): chunk is Rollup.OutputChunk => chunk.type === 'chunk' && chunk.isEntry,
  )
  if (entryChunks.length === 0) {
    throw new Error('Could not find entry chunk in bundle - aborting!')
  }
  if (entryChunks.length > 1) {
    throw new Error('Found multiple entry chunks, unable to resolve server entry point - aborting!')
  }
  return join(outDir, entryChunks[0].fileName)
}

const listFiles = async (directory: string): Promise<string[] | undefined> => {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true }).catch(() => undefined)

  return entries
    ?.filter((entry) => entry.isFile())
    .map((entry) => toPosixPath(relative(directory, join(entry.parentPath, entry.name))))
}

// `excludedPath` is a URLPattern, so characters in file names mustn't be read
// as pattern syntax.
const escapePattern = (path: string) => path.replace(/[\\:*?+(){}]/g, '\\$&')

// Every URL the CDN serves from the client build, including the extensionless
// paths of HTML files.
const getStaticPaths = async (config: ResolvedConfig): Promise<string[]> => {
  const base = new URL(config.base, 'http://localhost').pathname
  const client = config.environments.client.build
  const paths = new Set<string>()
  const patterns: string[] = []
  let files = await listFiles(resolve(config.root, client.outDir))

  // The client build hasn't run yet, so fall back to what it will contain.
  if (files === undefined) {
    patterns.push(`${escapePattern(`${base}${toPosixPath(client.assetsDir)}`)}/*`)
    files = config.publicDir ? await listFiles(config.publicDir) : undefined
  }

  for (const file of files ?? []) {
    paths.add(`${base}${file}`)

    if (file === 'index.html' || file.endsWith('/index.html')) {
      const path = `${base}${file.slice(0, -'index.html'.length)}`

      paths.add(path)

      if (path !== '/') {
        paths.add(path.slice(0, -1))
      }
    } else if (file.endsWith('.html')) {
      paths.add(`${base}${file.slice(0, -'.html'.length)}`)
    }
  }

  return [...patterns, ...[...paths].map(escapePattern)].sort()
}

const toArray = <T>(value: T | T[] | undefined): T[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value]

// In-source `includedFiles` resolve from the file's directory. Joined as posix
// paths, so `\` escapes in patterns survive on Windows.
const resolveIncludedFiles = (patterns: string[] | undefined, root: string, directory: string) => {
  const toRoot = toPosixPath(relative(directory, root))

  return patterns?.map((pattern) => {
    const negation = pattern.startsWith('!') ? '!' : ''

    return `${negation}${posixJoin(toRoot, pattern.slice(negation.length))}`
  })
}

const getConfig = async (
  options: BuildPluginOptions,
  resolvedConfig: ResolvedConfig,
  directory: string,
): Promise<Record<string, unknown>> => {
  const { root } = resolvedConfig
  const excludedPath = ['/.netlify/*', ...toArray(options.config?.excludedPath)]
  const name = options.displayName ?? DEFAULT_DISPLAY_NAME

  switch (options.target) {
    case 'edge': {
      const { onError, rateLimit } = options.config ?? {}

      return {
        name,
        generator: GENERATOR,
        path: '/*',
        // There's no `preferStatic`, so static paths are excluded.
        excludedPath: [...excludedPath, ...(await getStaticPaths(resolvedConfig))],
        // Without it, the app's caching headers are ignored.
        cache: 'manual',
        onError,
        rateLimit,
      }
    }

    case 'server': {
      const { includedFiles, region, scale, size } = options.config ?? {}

      return {
        generator: GENERATOR,
        excludedPath,
        includedFiles: resolveIncludedFiles(includedFiles, root, directory),
        region,
        scale,
        size,
      }
    }

    default: {
      const { includedFiles, memory, rateLimit, region, vcpu } = options.config ?? {}

      return {
        name,
        generator: GENERATOR,
        path: '/*',
        excludedPath,
        preferStatic: true,
        includedFiles: resolveIncludedFiles(includedFiles, root, directory),
        memory,
        rateLimit,
        region,
        vcpu,
      }
    }
  }
}

export function createBuildPlugin(options: BuildPluginOptions = {}): Plugin {
  const target = options.target ?? 'function'
  let resolvedConfig: ResolvedConfig

  return {
    name: 'vite-plugin-netlify:build',
    apply: 'build',
    /** @see {@link https://vite.dev/guide/api-environment-plugins.html#per-environment-plugins} */
    applyToEnvironment({ name }) {
      // There is a backwards-compatible environment with the name `ssr`:
      // https://vite.dev/guide/api-environment-runtimes.html#creating-a-new-environment-factory.
      // Eventually, to support more advanced configurations, we'll change this condition
      // to `consumer === 'server'` and pass down request routing metadata.
      return name === 'ssr'
    },
    /** @see {@link https://vite.dev/guide/api-plugin.html#configresolved} */
    configResolved(config) {
      resolvedConfig = config
    },

    /** @see {@link https://rollupjs.org/plugin-development/#writebundle} */
    async writeBundle(_, bundle) {
      const { root } = resolvedConfig
      const { file, render } = TARGETS[target]
      const outputPath = join(root, file)
      const outDir = resolve(root, this.environment.config.build.outDir)
      const serverEntrypoint = getServerEntrypoint(bundle, outDir)
      let entrypoint = toPosixPath(relative(dirname(outputPath), serverEntrypoint))

      if (!entrypoint.startsWith('.')) {
        entrypoint = `./${entrypoint}`
      }

      // A literal, since function and server config is read statically.
      const config = JSON.stringify(await getConfig(options, resolvedConfig, dirname(outputPath)), null, 2)

      await mkdir(dirname(outputPath), { recursive: true })
      await writeFile(outputPath, `${render(entrypoint)}\n\nexport const config = ${config};\n`)

      createLoggerFromViteLogger(resolvedConfig.logger).log(`✓ Wrote SSR entry point to ${file}\n`)
    },
  }
}
