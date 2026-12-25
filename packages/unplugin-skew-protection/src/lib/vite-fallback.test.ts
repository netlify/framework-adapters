import { runInNewContext } from 'node:vm'

import type { ResolvedConfig } from 'vite'
import { describe, expect, test } from 'vitest'

import { assertDefined } from './test-utils.js'
import { compilePatterns } from './patterns.js'
import { createViteFallback } from './vite-fallback.js'
import { resolveOptions } from './options.js'

describe('createViteFallback', () => {
  const evaluateAssetUrl = (globals: Record<string, unknown>): unknown => {
    const resolved = assertDefined(resolveOptions({ patterns: ['.*'], token: 'abc123' }))
    const fallback = createViteFallback(resolved, compilePatterns(resolved.patterns))
    fallback.enable({ base: './', build: { assetsDir: 'assets' } } as ResolvedConfig)
    fallback.trackFormat('assets/index.js', 'iife')

    const result = fallback.renderBuiltUrl('assets/image.svg', {
      hostId: 'assets/index.js',
      hostType: 'js',
      ssr: false,
      type: 'asset',
    })

    return runInNewContext((result as { runtime: string }).runtime, { URL, ...globals })
  }

  const baseURI = 'https://example.com/'

  test('resolves URLs in classic scripts against the script', () => {
    const currentScript = { src: 'https://example.com/assets/index.js', tagName: 'SCRIPT' }

    expect(evaluateAssetUrl({ document: { baseURI, currentScript } })).toBe(
      'https://example.com/assets/image.svg?nfdpl=abc123',
    )
  })

  test('resolves URLs in classic workers against the worker', () => {
    expect(evaluateAssetUrl({ self: { location: { href: 'https://example.com/assets/worker.js' } } })).toBe(
      'https://example.com/assets/image.svg?nfdpl=abc123',
    )
  })

  test('is not affected by DOM clobbering of `document.currentScript`', () => {
    const currentScript = { src: 'https://attacker.example/x.js', tagName: 'IMG' }

    expect(evaluateAssetUrl({ document: { baseURI, currentScript } })).toBe(
      'https://example.com/image.svg?nfdpl=abc123',
    )
  })
})
