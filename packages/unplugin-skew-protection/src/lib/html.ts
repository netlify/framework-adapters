import MagicString from 'magic-string'
import { parse, type DefaultTreeAdapterMap } from 'parse5'

import { appendQueryParam, shouldStampPageUrl } from './patterns.js'
import type { ResolvedSkewProtectionOptions } from './options.js'

type Node = DefaultTreeAdapterMap['node']
type Element = DefaultTreeAdapterMap['element']

export interface HtmlPage {
  /** The `href` of the page's `<base>` element, if any */
  baseHref?: string
  /** Path of the page, relative to the output directory */
  fileName: string
  /** Every file in the build, relative to the output directory */
  files: string[]
}

function decorateAttribute(
  html: string,
  element: Element,
  attributeName: 'href' | 'src',
  resolved: ResolvedSkewProtectionOptions,
  regexps: RegExp[],
  page: HtmlPage,
  magicString: MagicString,
): void {
  const attr = element.attrs.find((candidate) => candidate.name === attributeName)
  const location = element.sourceCodeLocation?.attrs?.[attributeName]

  if (!attr || !location || !shouldStampPageUrl(attr.value, page, regexps)) {
    return
  }

  // Reuses whichever quote style the attribute already used, except when unquoted: the appended
  // `?param=token` suffix contains `=`, which HTML forbids in an unquoted attribute value.
  const raw = html.slice(location.startOffset, location.endOffset)
  const quote = /^[^=]+=(["'])/.exec(raw)?.[1] ?? '"'
  const stampedUrl = appendQueryParam(attr.value, resolved.paramName, resolved.token)

  // parse5 decodes HTML entities in `attr.value` (e.g. `&quot;` -> `"`), so a matching URL that
  // contains an encoded quote/ampersand would otherwise be written back as literal markup — closing
  // the attribute early and injecting whatever follows as a new attribute.
  const escapedUrl = escapeAttributeValue(stampedUrl, quote)
  magicString.overwrite(location.startOffset, location.endOffset, `${attributeName}=${quote}${escapedUrl}${quote}`)
}

export function decorateHtml(
  html: string,
  resolved: ResolvedSkewProtectionOptions,
  regexps: RegExp[],
  page: HtmlPage,
): string {
  const document = parse(html, { sourceCodeLocationInfo: true })
  const magicString = new MagicString(html)
  const pageWithBase = { ...page, baseHref: findBaseHref(document) }

  function visit(node: Node) {
    if ('tagName' in node) {
      if (node.tagName === 'script') {
        decorateAttribute(html, node, 'src', resolved, regexps, pageWithBase, magicString)
      } else if (node.tagName === 'link') {
        decorateAttribute(html, node, 'href', resolved, regexps, pageWithBase, magicString)
      }
    }

    if ('childNodes' in node) {
      for (const child of node.childNodes) {
        visit(child)
      }
    }
  }

  visit(document)
  return magicString.toString()
}

// Browsers only use the first `<base>` that has an `href`
function findBaseHref(node: Node): string | undefined {
  if ('tagName' in node && node.tagName === 'base') {
    return node.attrs.find(({ name }) => name === 'href')?.value
  }

  if ('childNodes' in node) {
    for (const child of node.childNodes) {
      const href = findBaseHref(child)

      if (href !== undefined) {
        return href
      }
    }
  }

  return undefined
}

function escapeAttributeValue(value: string, quote: string): string {
  const quoteEntity = quote === "'" ? '&#39;' : '&quot;'
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(new RegExp(quote, 'g'), quoteEntity)
}
