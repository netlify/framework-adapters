import { describe, expect, test } from 'vitest'

import { assertDefined } from './test-utils.js'
import { compilePatterns } from './patterns.js'
import { decorateHtml } from './html.js'
import { resolveOptions } from './options.js'

const PAGE = { fileName: 'index.html', files: ['assets/own.js', 'index.html'] }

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

    const result = decorateHtml(html, resolved, compilePatterns(resolved.patterns), PAGE)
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

    const result = decorateHtml(html, resolved, compilePatterns(resolved.patterns), PAGE)
    expect(result).toContain("href='/assets/index-abc.css?nfdpl=abc123'")
    expect(result).toContain("src='/assets/index-abc.js?nfdpl=abc123'")
  })

  test('decorates URLs that contain an apostrophe', () => {
    const resolved = assertDefined(resolveOptions({ token: 'abc123' }))
    const decorate = (html: string) => decorateHtml(html, resolved, compilePatterns(resolved.patterns), PAGE)

    expect(decorate(`<script src="/assets/o'connor.js"></script>`)).toBe(
      `<script src="/assets/o'connor.js?nfdpl=abc123"></script>`,
    )
    // The apostrophe has to stay escaped here, as it would end the attribute otherwise
    expect(decorate(`<script src='/assets/o&#39;connor.js'></script>`)).toBe(
      `<script src='/assets/o&#39;connor.js?nfdpl=abc123'></script>`,
    )
  })

  test('resolves relative URLs against the first <base> with an `href`', () => {
    const resolved = assertDefined(resolveOptions({ patterns: ['^/assets/.*\\.js$'], token: 'abc123' }))
    const decorate = (html: string) => decorateHtml(html, resolved, compilePatterns(resolved.patterns), PAGE)
    const script = '<script src="app.js"></script>'

    expect(decorate(`<base target="_blank"><base href="/assets/"><base href="/other/">${script}`)).toContain(
      'src="app.js?nfdpl=abc123"',
    )
    expect(decorate(script)).toContain('src="app.js"')
    expect(decorate(`<base href="https://cdn.example.com/assets/">${script}`)).toContain('src="app.js"')
  })

  test('does not throw on malformed characters', () => {
    const resolved = assertDefined(resolveOptions({ token: 'abc123' }))
    const html = '<p>\uDC00\uDC00</p>'

    expect(decorateHtml(html, resolved, compilePatterns(resolved.patterns), PAGE)).toBe(html)
  })

  test('does not mistake a data-src attribute for src', () => {
    const resolved = assertDefined(
      resolveOptions({
        paramName: 'nfdpl',
        token: 'abc123',
      }),
    )

    const html = '<script data-src="/assets/lazy-preview.js" src="/assets/index-abc.js"></script>'

    const result = decorateHtml(html, resolved, compilePatterns(resolved.patterns), PAGE)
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

    const result = decorateHtml(html, resolved, compilePatterns(resolved.patterns), PAGE)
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

    const html = '<!-- <script src="/assets/index-abc.js"></script> --><script src="/assets/index-real.js"></script>'

    const result = decorateHtml(html, resolved, compilePatterns(resolved.patterns), PAGE)
    expect(result).toBe(html.replace('index-real.js', 'index-real.js?nfdpl=abc123'))
  })

  test('does not decorate a string literal inside a script body that looks like a tag', () => {
    const resolved = assertDefined(
      resolveOptions({
        paramName: 'nfdpl',
        token: 'abc123',
      }),
    )

    const html = `<script>const s = "<script src=quux.js>"</script><script src="/assets/index-real.js"></script>`

    const result = decorateHtml(html, resolved, compilePatterns(resolved.patterns), PAGE)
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
    const result = decorateHtml(html, resolved, compilePatterns(resolved.patterns), PAGE)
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

    const result = decorateHtml(html, resolved, compilePatterns(resolved.patterns), PAGE)
    expect(result).toContain('href="/assets/index-abc.css?nfdpl=abc123"')
    expect(result).toContain('src="/assets/index-abc.js?nfdpl=abc123"')
  })

  test('only decorates URLs on another origin when they point to a file of this build', () => {
    const resolved = assertDefined(resolveOptions({ token: 'abc123' }))
    const html = [
      '<script src="https://cdn.example.com/third-party.js"></script>',
      '<script src="//cdn.example.com/third-party.js"></script>',
      '<script src="https://assets.example.com/base/assets/own.js"></script>',
    ].join('')

    expect(decorateHtml(html, resolved, compilePatterns(resolved.patterns), PAGE)).toBe(
      html.replace('own.js', 'own.js?nfdpl=abc123'),
    )
  })

  test('matches patterns against the absolute path, without the query string', () => {
    const resolved = assertDefined(resolveOptions({ patterns: ['^/assets/.*\\.js$'], token: 'abc123' }))
    const html = '<script src="../assets/own.js?v=1"></script><script src="other.js"></script>'
    const page = { ...PAGE, fileName: 'nested/index.html' }

    expect(decorateHtml(html, resolved, compilePatterns(resolved.patterns), page)).toBe(
      '<script src="../assets/own.js?v=1&amp;nfdpl=abc123"></script><script src="other.js"></script>',
    )
  })
})
