import { posix } from 'node:path'

import type { ResolvedConfig } from 'vite'

/**
 * The directory that a stylesheet is emitted to. In `renderBuiltUrl`, Vite identifies stylesheets by a name that doesn't
 * include this directory, so it has to be known to resolve relative URLs. Mirrors `getCssAssetDirname` in Vite.
 *
 * Returns `undefined` if it depends on the original file name of the stylesheet, which Vite 8 passes to `assetFileNames`,
 * but not to `renderBuiltUrl`.
 */
export function getCssOutputDir(cssName: string, build: ResolvedConfig['build']): string | undefined {
  // Vite 7 only has `rollupOptions`
  const { rolldownOptions } = build as Partial<typeof build>
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  const { output } = rolldownOptions ?? build.rollupOptions
  const assetFileNames = (Array.isArray(output) ? output[0] : output)?.assetFileNames

  if (typeof assetFileNames !== 'function') {
    return posix.join(assetFileNames ? posix.dirname(assetFileNames) : build.assetsDir, posix.dirname(cssName))
  }

  // Stops `assetFileNames`, as it can throw errors of its own when it is given a name that isn't the real one
  const unknownName = new Error('The original file name is unknown')
  const throwIfUnknown = () => {
    if (rolldownOptions) {
      throw unknownName
    }
  }

  try {
    const fileName = assetFileNames({
      type: 'asset',
      name: cssName,
      names: [cssName],
      get originalFileName() {
        throwIfUnknown()
        // What Vite 7 passes, although the types of later versions don't allow it
        return null as unknown as undefined
      },
      get originalFileNames() {
        throwIfUnknown()
        return []
      },
      source: '',
    })

    return posix.dirname(fileName)
  } catch (error) {
    if (error === unknownName) {
      return undefined
    }

    throw error
  }
}
