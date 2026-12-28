import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createContext, type ServerBuild } from 'react-router'

import { createNetlifyRequestHandler } from './handler.js'

const handle = (loader: () => Response) => {
  const build = {
    assets: { entry: { imports: [], module: '' }, routes: {}, url: '', version: '' },
    assetsBuildDirectory: '',
    basename: '/',
    entry: { module: { default: () => new Response() } },
    future: {},
    isSpaMode: false,
    prerender: [],
    publicPath: '/',
    routeDiscovery: { manifestPath: '/__manifest', mode: 'initial' },
    routes: { resource: { id: 'resource', module: { loader }, path: 'resource' } },
    ssr: true,
  } as unknown as ServerBuild

  const handler = createNetlifyRequestHandler({ build, netlifyRouterContext: createContext({}), runtimeName: 'test' })
  return handler(new Request('https://example.com/resource'), {})
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

it('adds a debug header to responses', async () => {
  const response = await handle(() => new Response('hello'))

  expect(await response.text()).toBe('hello')
  expect(response.headers.get('x-nf-runtime')).toBe('test')
})

it('returns responses with immutable headers as they are', async () => {
  const immutable = Response.redirect('https://example.com/other', 302)
  const response = await handle(() => immutable)

  expect(response).toBe(immutable)
  expect(response.status).toBe(302)
})
