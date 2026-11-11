/**
 * The app's own address answers for the API too: `/api/*` goes on to the
 * backend on Render, the way the Vite dev server's proxy does, and everything
 * else is the built app (dist/). On one address a phone keeps one connection
 * and skips the CORS check (an OPTIONS request before nearly every call) that
 * a second address costs: a round trip each, to Frankfurt and back.
 *
 * The app sends its calls here once `VITE_API_URL` is `/api` (docs/DEPLOY.md).
 */

interface Env {
  /** The backend, e.g. `https://coaching-api.onrender.com` (wrangler.jsonc). */
  API_ORIGIN: string
  /** The built app. */
  ASSETS: { fetch: (request: Request) => Promise<Response> }
}

const API = /^\/api(?=\/|$)/

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    // wrangler.jsonc only sends `/api/*` here; anything else is the app's.
    if (!API.test(url.pathname)) return env.ASSETS.fetch(request)
    const target = new URL(url.pathname.replace(API, '') + url.search, env.API_ORIGIN)
    // Method, headers (the session token) and body as they came. Redirects
    // pass back to the app unfollowed.
    return fetch(new Request(target, request))
  },
}
