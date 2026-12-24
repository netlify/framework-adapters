import { describe, expect, test } from 'vitest'

import { assertDefined } from './test-utils.js'
import { compilePatterns } from './patterns.js'
import { decorateHtml } from './html.js'
import { resolveOptions } from './options.js'

describe('decorateHtml', () => {
  test('decorates initial <script> and <link> tags matching the configured patterns', () => {
    const resolved = assertDefined(
      resolveOptions({
        paramName: 'nfdpl',
        token: 'abc123',
      }),
    )

    const html = [
      '<html><head>',
      '<link rel="stylesheet" crossorigin href="/assets/index-abc.css">',
      '<link rel="icon" href="/favicon.ico">',
      '</head><body>',
      '<script type="module" crossorigin src="/assets/index-abc.js"></script>',
      '</body></html>',
    ].join('')

    const result = decorateHtml(html, resolved, compilePatterns(resolved.patterns))
    expect(result).toContain('href="/assets/index-abc.css?nfdpl=abc123"')
    expect(result).toContain('src="/assets/index-abc.js?nfdpl=abc123"')
    expect(result).toContain('href="/favicon.ico"')
  })

  test('decorates uppercase tags and single-quoted attributes', () => {
    const resolved = assertDefined(
      resolveOptions({
        paramName: 'nfdpl',
        token: 'abc123',
      }),
    )

    const html = [
      '<HTML><HEAD>',
      "<LINK REL='stylesheet' HREF='/assets/index-abc.css'>",
      "<SCRIPT TYPE='module' SRC='/assets/index-abc.js'></SCRIPT>",
      '</HEAD></HTML>',
    ].join('')

    const result = decorateHtml(html, resolved, compilePatterns(resolved.patterns))
    expect(result).toContain("href='/assets/index-abc.css?nfdpl=abc123'")
    expect(result).toContain("src='/assets/index-abc.js?nfdpl=abc123'")
  })

  test('does not mistake a data-src attribute for src', () => {
    const resolved = assertDefined(
      resolveOptions({
        paramName: 'nfdpl',
        token: 'abc123',
      }),
    )

    const html = '<script data-src="/assets/lazy-preview.js" src="/assets/index-abc.js"></script>'

    const result = decorateHtml(html, resolved, compilePatterns(resolved.patterns))
    expect(result).toContain('data-src="/assets/lazy-preview.js"')
    expect(result).toContain('src="/assets/index-abc.js?nfdpl=abc123"')
  })

  test('does not mistake a colon-namespaced data:src attribute for src', () => {
    const resolved = assertDefined(
      resolveOptions({
        paramName: 'nfdpl',
        token: 'abc123',
      }),
    )

    const html = '<script data:src="/assets/lazy-preview.js" src="/assets/index-abc.js"></script>'

    const result = decorateHtml(html, resolved, compilePatterns(resolved.patterns))
    expect(result).toContain('data:src="/assets/lazy-preview.js"')
    expect(result).toContain('src="/assets/index-abc.js?nfdpl=abc123"')
  })

  test('does not decorate a script tag written inside an HTML comment', () => {
    const resolved = assertDefined(
      resolveOptions({
        paramName: 'nfdpl',
        token: 'abc123',
      }),
    )

    const html = [
      '<!--',
      '<script src="/assets/index-abc.js"></script>',
      '-->',
      '<script src="/assets/index-real.js"></script>',
    ].join('\n')

    const result = decorateHtml(html, resolved, compilePatterns(resolved.patterns))
    expect(result).toContain('<script src="/assets/index-abc.js"></script>\n-->')
    expect(result).toContain('src="/assets/index-real.js?nfdpl=abc123"')
  })

  test('does not decorate a string literal inside a script body that looks like a tag', () => {
    const resolved = assertDefined(
      resolveOptions({
        paramName: 'nfdpl',
        token: 'abc123',
      }),
    )

    const html = `<script>const s = "<script src=quux.js>"</script><script src="/assets/index-real.js"></script>`

    const result = decorateHtml(html, resolved, compilePatterns(resolved.patterns))
    expect(result).toContain('const s = "<script src=quux.js>"')
    expect(result).toContain('src="/assets/index-real.js?nfdpl=abc123"')
  })

  test('escapes a decoded quote in the matched URL instead of injecting a new attribute', () => {
    const resolved = assertDefined(
      resolveOptions({
        paramName: 'nfdpl',
        patterns: ['^/assets/'],
        token: 'abc123',
      }),
    )

    const html = '<script src="/assets/app.js&quot; onload=&quot;evil()"></script>'
    const result = decorateHtml(html, resolved, compilePatterns(resolved.patterns))
    expect(result).not.toContain('" onload="')
    expect(result).toContain('src="/assets/app.js&quot; onload=&quot;evil()?nfdpl=abc123"')
  })

  test('decorates unquoted attribute values', () => {
    const resolved = assertDefined(
      resolveOptions({
        paramName: 'nfdpl',
        token: 'abc123',
      }),
    )

    const html = [
      '<html><head>',
      '<link rel=stylesheet href=/assets/index-abc.css>',
      '</head><body>',
      '<script type=module src=/assets/index-abc.js></script>',
      '</body></html>',
    ].join('')

    const result = decorateHtml(html, resolved, compilePatterns(resolved.patterns))
    expect(result).toContain('href="/assets/index-abc.css?nfdpl=abc123"')
    expect(result).toContain('src="/assets/index-abc.js?nfdpl=abc123"')
  })
})
