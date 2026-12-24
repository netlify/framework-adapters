import { posix } from 'node:path'

import type { ResolvedConfig } from 'vite'

/**
 * The directory that a stylesheet is emitted to. In `renderBuiltUrl`, Vite identifies stylesheets by a name that doesn't
 * include this directory, so it has to be known to resolve relative URLs. Mirrors `getCssAssetDirname` in Vite.
 */
export function getCssOutputDir(cssName: string, build: ResolvedConfig['build']): string {
  // Vite 7 only has `rollupOptions`
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  const { output } = (build as Partial<typeof build>).rolldownOptions ?? build.rollupOptions
  const assetFileNames = (Array.isArray(output) ? output[0] : output)?.assetFileNames
  const nameDir = posix.dirname(cssName)

  if (typeof assetFileNames === 'function') {
    const fileName = assetFileNames({
      type: 'asset',
      name: cssName,
      names: [cssName],
      originalFileNames: [],
      source: '',
    })

    return posix.dirname(fileName)
  }

  return posix.join(assetFileNames ? posix.dirname(assetFileNames) : build.assetsDir, nameDir)
}
