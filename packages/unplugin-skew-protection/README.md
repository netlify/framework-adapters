# @netlify/unplugin-skew-protection

A bundler-agnostic plugin, built on [unplugin](https://unplugin.unjs.io/), that implements Netlify's
[Skew Protection](https://docs.netlify.com/deploy/deploy-overview#skew-protection) for frameworks not covered by any
Netlify-specific adapter.

Skew protection pins a browser session's JS/CSS asset requests to the deploy that served the initial page, so open tabs
don't hit "loading chunk failed" errors (or a CSS/JS mismatch) when a newer deploy ships mid-session.

## Bundler support

| Bundler                 | Support                                                                                                                                                           |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vite 7+                 | Stamps every URL that Vite writes into the build: static and dynamic imports, preloads, stylesheets, workers, images, fonts, other assets, and files in `public/` |
| Rolldown / Rollup       | Stamps static and dynamic imports between chunks, and the entry tags in any `.html` asset another plugin emits (e.g. `@rollup/plugin-html`)                       |
| Webpack 5               | Stamps lazily-loaded JS/CSS chunks (via a runtime module) and initial entry tags (via `html-webpack-plugin`, if present)                                          |
| esbuild, Rspack, others | Not yet supported                                                                                                                                                 |

## Installation

```bash
npm install -D @netlify/unplugin-skew-protection
```

## Usage

Each bundler has its own entry point (`rolldown`, `rollup`, `vite`, `webpack`), so you only pull in the code for the
bundler you're actually using:

### Rollup

```js
// rollup.config.js
import skewProtection from '@netlify/unplugin-skew-protection/rollup'

export default {
  plugins: [skewProtection()],
}
```

### Rolldown

```js
// rolldown.config.js
import skewProtection from '@netlify/unplugin-skew-protection/rolldown'

export default {
  plugins: [skewProtection()],
}
```

### Vite

```ts
// vite.config.ts
import { defineConfig } from 'vite'
import skewProtection from '@netlify/unplugin-skew-protection/vite'

export default defineConfig({
  plugins: [skewProtection()],
})
```

### Webpack

```js
// webpack.config.js
import skewProtection from '@netlify/unplugin-skew-protection/webpack'

export default {
  plugins: [skewProtection()],
}
```

## How it works

- **Stamping**: a deploy-pinning query parameter (`?nfdpl=<token>` by default) is added to asset URLs.
  - On Vite 8.5 and later, this uses the
    [`renderBuiltUrl` plugin hook](https://vite.dev/guide/build#advanced-base-options). Earlier versions don't have that
    hook, so the `experimental.renderBuiltUrl` config option is used for assets, HTML tags, and preloads, and imports
    are rewritten in the `generateBundle` hook. In server builds, only asset URLs are stamped, as server chunks are
    loaded from disk.
  - On Rollup and Rolldown, imports are rewritten in the rendered chunk code via the `renderChunk` hook, using
    [MagicString](https://github.com/rich-harris/magic-string) to keep sourcemaps accurate. Entry `<script>`/`<link>`
    tags are stamped via a `generateBundle` hook (registered with `order: 'post'`, so it runs regardless of plugin
    registration order) that parses any emitted `.html` asset with [parse5](https://github.com/inikulin/parse5). It's a
    no-op if nothing emits an HTML asset.
  - On webpack, a runtime module wraps the functions that return the filenames of lazily-loaded JS/CSS chunks, including
    those of `mini-css-extract-plugin`.
- **Manifest**: a `.netlify/v1/skew-protection.json` file is written per the
  [Frameworks API](https://docs.netlify.com/build/frameworks/frameworks-api/), telling Netlify's CDN to treat that query
  parameter as a skew protection token for URLs matching `patterns`.

The plugin does nothing when there is no token, so it's safe to leave enabled for local development. Netlify provides a
token for each deploy, so builds that aren't part of one, such as `netlify build` on your machine, don't have it.

## Configuration options

| Option      | Type       | Default                                                                     | Description                                                                                                                                                      |
| ----------- | ---------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `baseDir`   | `string`   | `process.cwd()`                                                             | The directory the `.netlify/v1/` folder is written into.                                                                                                         |
| `paramName` | `string`   | `'nfdpl'`                                                                   | The name of the query parameter appended to matching asset URLs to pin them to this deploy. Written into `.netlify/v1/skew-protection.json` as a `query` source. |
| `patterns`  | `string[]` | `['.*']` on Vite, `['.*\\.(js\|mjs\|cjs)$', '.*\\.css$']` on other bundlers | Regular expressions matching the URL paths to protect. Determines which URLs are stamped, and is written verbatim into `.netlify/v1/skew-protection.json`.       |
| `token`     | `string`   | `process.env.NETLIFY_SKEW_PROTECTION_TOKEN`                                 | The skew protection token that identifies the current deploy. Netlify sets this automatically during production builds.                                          |

### Default patterns on Vite

On Vite, `patterns` defaults to `.*`, so that every file in the build is protected, including images, fonts, and files
in `public/`. It also means that Netlify accepts the token on any path of the site, not only on assets. A request to a
page or an API route that includes the token of an older deploy is served by that deploy. The plugin itself only adds
the token to URLs of files in the build.

To limit this, set `patterns` to the paths you want to protect. For example, this only covers Vite's default assets
directory, so files in `public/` are no longer protected:

```ts
skewProtection({ patterns: ['^/assets/.*'] })
```

Patterns are matched against the full path, so include `base` if you have configured one.

## Known limitations

### Vite

- URLs that Vite doesn't process are not stamped, such as `` `${import.meta.env.BASE_URL}logo.svg` `` or a hard-coded
  `/logo.svg` in JavaScript.
- The plugin can't be combined with the `experimental.renderBuiltUrl` config option, which some frameworks set. It logs
  a warning and disables itself in that case. The same applies to `build.chunkImportMap` before Vite 8.5.
- Tags that a server renders from Vite's `manifest.json` are not stamped, as the manifest contains filenames, not URLs.
  Add the query parameter to those tags yourself. Otherwise the entry is not protected, and is evaluated twice if a
  lazily loaded chunk imports from it. Server-rendering the built `index.html` is not affected.
- With `@vitejs/plugin-legacy`, chunks for legacy browsers are only fully stamped on Vite 8.5 and later, with a version
  of that plugin that supports the hook.
- `@netlify/vite-plugin` writes the same `.netlify/v1/skew-protection.json` file when a framework enables skew
  protection through it. Don't combine the two for such frameworks.

### Rollup, Rolldown and webpack

- Only JS and CSS are stamped, as described under "Bundler support". Images, fonts, and other static assets are not,
  even if you add matching extensions to `patterns`.
