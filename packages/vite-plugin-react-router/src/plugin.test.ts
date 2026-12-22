import { expect, it } from 'vitest'

import { netlifyPlugin } from './plugin.js'

it('exports a Vite plugin factory', () => {
  const plugin = netlifyPlugin()
  expect(plugin).toBeInstanceOf(Object)
})
