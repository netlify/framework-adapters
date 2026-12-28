import { createContext, runInContext } from 'node:vm'

export function assertDefined<T>(value: T | null | undefined, message = 'expected value to be defined'): T {
  if (value === null || value === undefined) {
    throw new Error(message)
  }

  return value
}

// Executes a compiled webpack runtime in a minimal DOM shim and returns URLs
// requested for lazy chunks, letting tests verify actual chunk-loading behavior
// instead of searching bundle source text.
export async function captureRequestedUrls(mainBundle: string): Promise<string[]> {
  const capturedUrls: string[] = []

  const context: {
    [key: string]: unknown
    self: unknown
  } = {
    // Webpack's chunk-load runtime schedules a real timeout before `appendChild` and only clears
    // it from the script's `onload`/`onerror` handlers, which this shim never invokes — using the
    // real timers here would leave a live ~120s timer referenced after every call.
    clearTimeout: () => undefined,
    console,
    document: {
      createElement: () => ({}),
      getElementsByTagName: () => [],
      head: {
        appendChild(element: { href?: string; src?: string }) {
          return capturedUrls.push(element.src ?? element.href ?? '')
        },
      },
    },
    module: {
      exports: {},
    },
    self: undefined,
    setTimeout: () => 0,
  }

  context.self = context
  createContext(context)
  runInContext(mainBundle, context, {
    filename: 'main.js',
  })

  await new Promise((resolve) => setTimeout(resolve, 50))
  return capturedUrls
}
