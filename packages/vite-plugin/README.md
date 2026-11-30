# @netlify/vite-plugin

Vite plugin that emulates Netlify's platform features within your Vite dev server.

## Feature Support

| Feature                | Supported |
| ---------------------- | --------- |
| Functions              | ✅ Yes    |
| Edge Functions         | ✅ Yes    |
| Blobs                  | ✅ Yes    |
| Cache API              | ✅ Yes    |
| AI Gateway             | ✅ Yes    |
| Database               | ✅ Yes    |
| Redirects and Rewrites | ✅ Yes    |
| Headers                | ✅ Yes    |
| Environment Variables  | ✅ Yes    |
| Image CDN              | ✅ Yes    |

> This module is **not** intended to be a full replacement for the Netlify CLI.

## Installation

```bash
npm install -D @netlify/vite-plugin
```

## Usage

Add the plugin to your `vite.config.js` or `vite.config.ts`:

```js
import { defineConfig } from 'vite'
import netlify from '@netlify/vite-plugin'

export default defineConfig({
  plugins: [netlify()],
})
```

When building on Netlify, the plugin also enables
[skew protection](https://docs.netlify.com/deploy/deploy-overview/#skew-protection) for frameworks that support it.

## Configuration options

The plugin accepts the following options:

- `middleware` (boolean, default: `true`): Attach a Vite middleware that intercepts requests and handles them in the
  same way as the Netlify production environment
- `blobs`: Configure blob storage functionality
- `edgeFunctions`: Configure edge functions
- `functions`: Configure serverless functions
- `headers`: Configure response headers
- `images`: Configure Image CDN functionality
- `redirects`: Configure URL redirects
- `staticFiles`: Configure static file serving

### EXPERIMENTAL: Building your app for deployment

The `build` options prepare your app's server build for deployment to Netlify, so you don't need a framework-specific
adapter or plugin. They're currently supported for TanStack Start and SolidStart 2 projects.

- `build.enabled` (boolean, default: `false`): Prepare the server build for deployment to Netlify
- `build.target` (`'function'` | `'edge'` | `'server'`, default: `'function'`): Where the server build deploys
  - `'function'`: a [Netlify Function](https://docs.netlify.com/build/functions/overview/)
  - `'edge'`: a [Netlify Edge Function](https://docs.netlify.com/build/edge-functions/overview/). Requests for files in
    the client build are left to the CDN.
  - `'server'`: a [Netlify Server](https://docs.netlify.com/build/server/), for apps that need a long-lived process,
    such as ones that stream updates to clients
- `build.displayName` (string, default: `@netlify/vite-plugin server handler`): A display name for the serverless
  function or edge function deployed to Netlify

```js
import { defineConfig } from 'vite'
import netlify from '@netlify/vite-plugin'

export default defineConfig({
  plugins: [netlify({ build: { enabled: true } })],
})
```

To deploy the server build to a Netlify Server instead:

```js
netlify({ build: { enabled: true, target: 'server' } })
```

> [!WARNING]
>
> The generated function or edge function handles every path except Netlify's own `/.netlify/*` routes and, for an edge
> function, the files in your client build. If you have your own Netlify Functions (typically in `netlify/functions`)
> for which you've configured a `path`, the generated handler can receive requests meant for them. There is currently no
> option to exclude more paths.
