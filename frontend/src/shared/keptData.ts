import {
  type DehydratedState,
  type Query,
  type QueryClient,
  dehydrate,
  hydrate,
} from '@tanstack/react-query'

/**
 * What each screen last showed stays on the phone, so the app opens straight
 * onto it, also with no signal, and every screen refreshes itself quietly
 * once it is on screen. Kept for one person at a time (`owner`), for a month,
 * and only while the API's shapes are the ones it was saved with
 * (`__API_VERSION__`, see vite.config.ts): a newer app never reads data
 * shaped for an older one.
 *
 * A query opts out with `meta: { keep: false }`: the session (kept with its
 * token in session.ts), and the builder's working copy, which must come from
 * the server.
 */

const STORAGE_KEY = 'kept_data'
const KEPT_MS = 30 * 24 * 60 * 60 * 1000
/** Changes come in bursts (a screen's few queries); saved once they settle. */
const SAVE_AFTER_MS = 1000

interface Kept {
  owner: string
  api: string
  savedAt: number
  state: DehydratedState
}

/** Puts what the phone kept for `owner` into the cache, before any screen asks. */
export function restoreKeptData(queryClient: QueryClient, owner: string) {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return
    const kept = JSON.parse(raw) as Kept
    const usable =
      kept.owner === owner &&
      kept.api === __API_VERSION__ &&
      Date.now() - kept.savedAt < KEPT_MS
    if (usable) hydrate(queryClient, kept.state)
    else localStorage.removeItem(STORAGE_KEY)
  } catch {
    // Without it the screens load as they open.
  }
}

/** Saves the cache for `owner` as it changes, until the returned function is called. */
export function keepData(queryClient: QueryClient, owner: string): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const save = () => {
    clearTimeout(timer)
    timer = undefined
    try {
      const state = dehydrate(queryClient, { shouldDehydrateQuery: worthKeeping })
      const kept: Kept = { owner, api: __API_VERSION__, savedAt: Date.now(), state }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(kept))
    } catch {
      // Full or blocked storage: the screens just load next time.
    }
  }
  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    const changed =
      (event.type === 'updated' && event.action.type === 'success') || event.type === 'removed'
    if (changed) timer ??= setTimeout(save, SAVE_AFTER_MS)
  })
  // Telegram may close the app at any moment once it is out of sight.
  const onHide = () => {
    if (document.visibilityState === 'hidden' && timer !== undefined) save()
  }
  document.addEventListener('visibilitychange', onHide)
  return () => {
    unsubscribe()
    document.removeEventListener('visibilitychange', onHide)
    clearTimeout(timer)
  }
}

/** Forgets what the phone kept, e.g. on signing out. */
export function forgetKeptData() {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // Nothing kept, nothing to forget.
  }
}

function worthKeeping(query: Query): boolean {
  return query.state.status === 'success' && query.meta?.keep !== false
}
