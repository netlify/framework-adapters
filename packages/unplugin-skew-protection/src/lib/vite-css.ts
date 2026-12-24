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

  const accessed = { originalFileName: false }

  const fileName = assetFileNames({
    type: 'asset',
    name: cssName,
    names: [cssName],
    get originalFileName() {
      accessed.originalFileName = true
      return cssName
    },
    get originalFileNames() {
      accessed.originalFileName = true
      // Vite 7 doesn't pass any either
      return rolldownOptions ? [cssName] : []
    },
    source: '',
  })

  return accessed.originalFileName && rolldownOptions ? undefined : posix.dirname(fileName)
}
