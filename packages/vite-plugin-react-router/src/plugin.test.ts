import { expect, it } from 'vitest'

import { getStaticFilePattern, netlifyPlugin } from './plugin.js'

it('exports a Vite plugin factory', () => {
  const plugin = netlifyPlugin()
  expect(plugin).toBeInstanceOf(Object)
})

it.each([
  ['assets/index-abc123.js', '/assets/index-abc123.js'],
  ['.well-known/[id] $a.json', '/.well-known/[id] $a.json'],
  ['assets/(lang)-abc123.js', '/assets/\\(lang\\)-abc123.js'],
  ['logo (1).ico', '/logo \\(1\\).ico'],
  ['a+b*c?d:e{f}.js', '/a\\+b\\*c\\?d\\:e\\{f\\}.js'],
  ['100%.png', '/100%25.png'],
])('escapes the static file "%s" for use as a URL pattern', (file, expected) => {
  expect(getStaticFilePattern(file)).toBe(expected)
})
