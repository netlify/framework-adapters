import type { Plugin } from 'vite'
import createNetlifyPlugin, { type BuildTargetOptions, type NetlifyPluginOptions } from '@netlify/vite-plugin'

type DevOptions = Omit<NetlifyPluginOptions, 'build' | 'middleware'>

export type PluginOptions = BuildTargetOptions & {
  /**
   * Optional configuration of Netlify dev features
   * @see {link https://www.npmjs.com/package/@netlify/vite-plugin}
   */
  dev?: DevOptions
}

export default function createNetlifyTanstackStartPlugin(options: PluginOptions = {}): Plugin[] {
  const { dev, ...build } = options
  const netlifyPlugin = createNetlifyPlugin({
    build: {
      enabled: true,
      ...build,
    },
    ...dev,
  }) as Plugin[]
  return netlifyPlugin
}
