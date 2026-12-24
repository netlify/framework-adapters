// Only used to resolve root-relative and relative URLs, never emitted
export const PLACEHOLDER_ORIGIN = 'https://netlify.invalid'

export function appendQueryParam(url: string, paramName: string, token: string): string {
  const hashIndex = url.indexOf('#')
  const base = hashIndex === -1 ? url : url.slice(0, hashIndex)
  const fragment = hashIndex === -1 ? '' : url.slice(hashIndex)
  const separator = base.includes('?') ? '&' : '?'
  return `${base}${separator}${serializeQueryParam(paramName, token)}${fragment}`
}

export function serializeQueryParam(paramName: string, token: string): string {
  return `${encodeURIComponent(paramName)}=${encodeURIComponent(token)}`
}

export function compilePatterns(patterns: string[]): RegExp[] {
  return patterns.map((pattern) => {
    try {
      return new RegExp(pattern)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)

      throw new Error(`Invalid skew protection pattern ${JSON.stringify(pattern)}: ${reason}`, {
        cause: error,
      })
    }
  })
}

export function hasQueryParam(url: string, paramName: string, token: string): boolean {
  const hashIndex = url.indexOf('#')
  const base = hashIndex === -1 ? url : url.slice(0, hashIndex)
  const queryIndex = base.indexOf('?')

  if (queryIndex === -1) {
    return false
  }

  const target = serializeQueryParam(paramName, token)

  return base
    .slice(queryIndex + 1)
    .split('&')
    .includes(target)
}

/**
 * Whether a script or stylesheet URL in an HTML page should be stamped. `patterns` are matched against the absolute path,
 * like the CDN does. URLs on another origin are only stamped when they point to a file of this build (such as with an
 * absolute `publicPath`), as the token means nothing to third parties.
 */
export function shouldStampPageUrl(
  url: string,
  { baseHref = '', fileName, files }: { baseHref?: string; fileName: string; files: string[] },
  regexps: RegExp[],
): boolean {
  const pageUrl = new URL(fileName, PLACEHOLDER_ORIGIN)
  const baseUrl = URL.canParse(baseHref, pageUrl) ? new URL(baseHref, pageUrl) : pageUrl

  if (!URL.canParse(url, baseUrl)) {
    return false
  }

  const { origin, pathname } = new URL(url, baseUrl)
  const isOwnFile = () => files.some((file) => pathname.endsWith(`/${encodeURI(file.replace(/[?#].*$/s, ''))}`))

  return (origin === PLACEHOLDER_ORIGIN || isOwnFile()) && matchesAnyPattern(pathname, regexps)
}

export function matchesAnyPattern(value: string, regexps: RegExp[]): boolean {
  return regexps.some((regexp) => regexp.test(value))
}
