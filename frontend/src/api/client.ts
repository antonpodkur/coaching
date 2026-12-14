import createClient, { type Middleware } from 'openapi-fetch'

import { isDemo } from '../demo/mode'
import type { components, paths } from './schema'

/** Request and response bodies, generated from the backend (`pnpm gen:api`). */
export type Schemas = components['schemas']

let sessionToken: string | null = null
/** Set while a sign-in is bringing the token that calls should carry. */
let tokenComing: { arrived: Promise<void>; arrive: () => void } | null = null
/** Called when a non-auth request carrying the current token gets 401. */
let onUnauthorizedHandler: (() => void) | null = null

/** Sets the bearer token sent with every request; `null` signs out. */
export function setSessionToken(token: string | null) {
  sessionToken = token
}

/** Registers what to do when a call with the current token is turned away (401). */
export function setOnUnauthorized(handler: (() => void) | null) {
  onUnauthorizedHandler = handler
}

/**
 * Holds every call but the sign-in's own until `releaseRequests`, e.g. while
 * the Mini App opens on a remembered session whose token has run out: the
 * screens show what the phone kept, and their calls go once the new token is in.
 */
export function holdRequests() {
  if (tokenComing) return
  let arrive = () => undefined as void
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve
  })
  tokenComing = { arrived, arrive }
}

/** Lets held calls go, with whatever token there is by now. */
export function releaseRequests() {
  tokenComing?.arrive()
  tokenComing = null
}

const auth: Middleware = {
  async onRequest({ request, schemaPath }) {
    if (tokenComing && !schemaPath.startsWith('/auth/')) await tokenComing.arrived
    if (sessionToken) request.headers.set('Authorization', `Bearer ${sessionToken}`)
    return request
  },
  onResponse({ request, response, schemaPath }) {
    if (response.status === 401 && !schemaPath.startsWith('/auth/')) {
      // Ignore a 401 from an in-flight call that carried an older token.
      const sent = request.headers.get('Authorization')
      const current = sessionToken ? `Bearer ${sessionToken}` : null
      if (sent === current) onUnauthorizedHandler?.()
    }
    return response
  },
}

/**
 * A call with no answer by then has failed. On a gym's weak signal a request
 * can otherwise hang for minutes, and the app keeps waiting instead of falling
 * back: on the session it remembers, or on sets queued on the phone.
 */
const TIMEOUT_MS = 15_000
/** Photos go up over that same signal, so they get longer. */
const UPLOAD_TIMEOUT_MS = 90_000

function fetchWithTimeout(request: Request): Promise<Response> {
  // Phones too old to know it wait as before.
  if (typeof AbortSignal.timeout !== 'function') return fetch(request)
  const upload = request.headers.get('Content-Type')?.startsWith('image/') === true
  const timeout = AbortSignal.timeout(upload ? UPLOAD_TIMEOUT_MS : TIMEOUT_MS)
  // Covers reading the answer too, not just waiting for it to start.
  const signal =
    typeof AbortSignal.any === 'function' ? AbortSignal.any([request.signal, timeout]) : timeout
  return fetch(request, { signal })
}

export const api = createClient<paths>({
  baseUrl: import.meta.env.VITE_API_URL.trim(),
  // The landing page's demo answers in the browser, never from the server.
  fetch: isDemo()
    ? (request) => import('../demo/transport').then((demo) => demo.demoFetch(request))
    : fetchWithTimeout,
})
api.use(auth)

/** A failed request, with the backend's machine-readable code (`not_a_client`, …). */
export class ApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string) {
    super(`${status} ${code}`)
    this.status = status
    this.code = code
  }
}

/** Returns the body of a successful response and throws `ApiError` otherwise. */
export function unwrap<T>(result: { data?: T; error?: unknown; response: Response }): T {
  if (result.response.ok) return result.data as T
  const error = result.error
  const code =
    typeof error === 'object' && error !== null && 'error' in error
      ? String(error.error)
      : 'unknown'
  throw new ApiError(result.response.status, code)
}
