import type { Config as NetlifyEdgeFunctionConfig } from '@netlify/edge-functions'
import type { Config as NetlifyFunctionConfig } from '@netlify/functions'
import type { Config as NetlifyServerConfig } from '@netlify/server'

export type BuildTarget = 'function' | 'edge' | 'server'

// Keeps exclusive options, such as `memory` and `vcpu`, exclusive.
type DistributivePick<T, K extends PropertyKey> = T extends unknown ? Pick<T, Extract<keyof T, K>> : never

// Unlike in the official types, relative to the project root.
interface IncludedFilesOption {
  /** Glob patterns of files to deploy with the handler, relative to the project root. */
  includedFiles?: string[]
}

/** @see {@link https://docs.netlify.com/build/functions/get-started/} */
export type FunctionConfig = DistributivePick<
  NetlifyFunctionConfig,
  'excludedPath' | 'memory' | 'rateLimit' | 'region' | 'vcpu'
> &
  IncludedFilesOption

/** @see {@link https://docs.netlify.com/build/edge-functions/declarations/} */
export type EdgeFunctionConfig = Pick<NetlifyEdgeFunctionConfig, 'excludedPath' | 'onError' | 'rateLimit'>

/** @see {@link https://docs.netlify.com/build/server/api/#config-object} */
export type ServerConfig = Pick<NetlifyServerConfig, 'excludedPath' | 'region' | 'scale' | 'size'> & IncludedFilesOption

interface BaseBuildPluginOptions {
  /**
   * A display name for the serverless function or edge function deployed to Netlify
   * (default: `@netlify/vite-plugin server handler`).
   */
  displayName?: string
}

/**
 * Where the server build deploys: a Netlify Function, Edge Function or Server
 * (default: `'function'`), and its configuration.
 */
export type BuildTargetOptions =
  | { target?: 'function'; config?: FunctionConfig }
  | { target: 'edge'; config?: EdgeFunctionConfig }
  | { target: 'server'; config?: ServerConfig }

export type BuildPluginOptions = BaseBuildPluginOptions & BuildTargetOptions
