import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useState } from 'react'

import {
  ApiError,
  api,
  holdRequests,
  releaseRequests,
  setOnUnauthorized,
  setSessionToken,
  unwrap,
} from '../api/client'
import { CoachWorkspace } from '../coach/CoachWorkspace'
import { KeepData } from '../shared/KeepData'
import { Loading } from '../shared/Loading'
import { Screen } from '../shared/Screen'
import { forgetKeptData } from '../shared/keptData'
import { ClientApp } from './ClientApp'
import { installSwipeBack } from './gestures'
import { flush } from './outbox'
import {
  type AppSession,
  SESSION_KEY,
  forgetSession,
  lastSession,
  recalledSession,
  rememberSession,
  sessionOwner,
  syncTimezone,
} from './session'
import { telegramWebApp } from './telegram'

const webApp = telegramWebApp()

/** A sign-in is good for a little under its token's 12 hours. */
const SIGNED_IN_MS = 11 * 60 * 60 * 1000
/** A call turned away this long after a sign-in signs in again by itself. */
const RESIGN_AFTER_MS = 60 * 1000

/** What a refused sign-in means, by the backend's error code. */
const SIGN_IN_ERRORS: Record<string, [string, string]> = {
  not_invited: [
    'Потрібне запрошення',
    'Застосунок відкривається за особистим посиланням-запрошенням. Якщо його немає — попроси.',
  ],
  invite_invalid: ['Запрошення вже не діє', 'Воно одноразове й діє 7 днів. Попроси нове.'],
  linked_elsewhere: [
    'Акаунт уже прив’язаний',
    'Цей Telegram-акаунт уже прив’язаний до іншого профілю. Якщо це помилка, напиши тому, хто тебе запросив.',
  ],
}

/** The backend said no to this person, as opposed to not answering or failing. */
function refused(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403)
}

/** A sign-in failed since the last one that worked, so calls since then carried an old token. */
let missedSignIn = false

/**
 * Trades Telegram's `initData` for a session. The backend decides the role:
 * Dasha gets her workspace, everyone else with an invite gets their workouts.
 * Without a network, a session from the last few hours is reused, so the app
 * still opens in a gym with no signal.
 */
async function signIn(initData: string, queryClient: QueryClient): Promise<AppSession> {
  const telegramUserId = webApp?.initDataUnsafe.user?.id
  try {
    let session: AppSession
    try {
      session = unwrap(await api.POST('/auth/telegram-webapp', { body: { init_data: initData } }))
    } catch (err) {
      if (refused(err)) {
        // No longer let in, e.g. archived: the phone forgets them.
        setSessionToken(null)
        forgetSession()
        forgetKeptData()
        throw err
      }
      const recalled = err instanceof ApiError ? null : recalledSession(telegramUserId)
      if (!recalled) {
        missedSignIn = true
        throw err
      }
      setSessionToken(recalled.token)
      return recalled
    }
    setSessionToken(session.token)
    rememberSession(session, telegramUserId)
    void syncTimezone(session)
    if (missedSignIn) {
      // What failed or was refused with the old token goes again.
      missedSignIn = false
      void queryClient.invalidateQueries({ predicate: (query) => query.meta?.keep !== false })
      if (session.role === 'client') void flush()
    }
    return session
  } finally {
    releaseRequests()
  }
}

/**
 * The app inside Telegram. It opens at once on the last session, showing
 * what the phone kept (shared/keptData.ts), and signs in again meanwhile. If
 * that session's token has run out, the screens' calls wait for the new one.
 * A first launch, or one from an invite link, waits for the sign-in.
 */
export function MiniApp() {
  const queryClient = useQueryClient()
  const [expired, setExpired] = useState(false)
  const onUnauthorized = useCallback(() => {
    const signedInAt = queryClient.getQueryState(SESSION_KEY)?.dataUpdatedAt ?? 0
    // Signed in only just now and still turned away: say so instead of trying again.
    if (Date.now() - signedInAt < RESIGN_AFTER_MS) return setExpired(true)
    // Most often the token simply ran out, or went out old while a sign-in
    // failed: Telegram's launch data (good for a day) signs in again unseen,
    // and what was turned away goes again (`missedSignIn`).
    missedSignIn = true
    holdRequests()
    void queryClient.refetchQueries({ queryKey: SESSION_KEY }, { cancelRefetch: false })
  }, [queryClient])

  // Any 401 (coach, client, or outbox) triggers re-sign-in from one place,
  // ignoring stale 401s from calls that carried an older token.
  useEffect(() => {
    setOnUnauthorized(onUnauthorized)
    return () => setOnUnauthorized(null)
  }, [onUnauthorized])

  // Decided before anything below renders, so no call goes out with an old token.
  const [start] = useState(() => {
    if (!webApp || webApp.initDataUnsafe.start_param?.startsWith('inv_')) return null
    const last = lastSession(webApp.initDataUnsafe.user?.id)
    if (!last) return null
    if (last.tokenWorks) setSessionToken(last.session.token)
    else holdRequests()
    return last.session
  })

  useEffect(() => {
    webApp?.setHeaderColor('#0e0d0d')
    webApp?.setBackgroundColor('#0e0d0d')
    webApp?.ready()
    webApp?.expand()
  }, [])
  // On Android the system back gesture already presses Telegram's back arrow.
  useEffect(() => (webApp?.platform === 'ios' ? installSwipeBack() : undefined), [])

  const session = useQuery({
    queryKey: SESSION_KEY,
    queryFn: () => signIn(webApp?.initData ?? '', queryClient),
    enabled: webApp !== null,
    initialData: start ?? undefined,
    // Stale from the start, so it signs in again as the app opens.
    initialDataUpdatedAt: 0,
    staleTime: SIGNED_IN_MS,
    // Back after many hours, it signs in again before the token runs out.
    refetchOnWindowFocus: true,
    // Open on the last session, a missing network is waited out; first
    // launches say so instead.
    retry: start ? (failures, error) => !refused(error) && failures < 5 : false,
    retryDelay: (attempt) => Math.min(2000 * 2 ** attempt, 30_000),
    // Run even when the phone says it is offline: sign-in then falls back to
    // the remembered session instead of waiting for a network.
    networkMode: 'always',
    meta: { keep: false },
  })

  if (!session.data || refused(session.error)) {
    if (session.isError) {
      const code = session.error instanceof ApiError ? session.error.code : null
      const [title, text] = (code && SIGN_IN_ERRORS[code]) ?? [
        'Не вдалося увійти',
        'Закрий застосунок і відкрий його ще раз.',
      ]
      return (
        <Screen>
          <h1>{title}</h1>
          <p className="muted">{text}</p>
        </Screen>
      )
    }
    return (
      <Screen>
        <Loading />
      </Screen>
    )
  }

  // Turned away right after signing in: signing in again by hand is the way out.
  if (expired) {
    return (
      <Screen>
        <h1>Сесія завершилась</h1>
        <p className="muted">Увійди знову. Якщо не вийде — закрий застосунок і відкрий ще раз.</p>
        <button
          type="button"
          className="button primary"
          onClick={() => {
            // The screens come back at once; their calls wait for the new token.
            holdRequests()
            setExpired(false)
            void session.refetch()
          }}
        >
          Увійти знову
        </button>
      </Screen>
    )
  }

  const owner = sessionOwner(session.data)
  return (
    <KeepData key={owner} owner={owner}>
      {session.data.role === 'coach' ? (
        // 401s are already handled by the API middleware above.
        <CoachWorkspace base="/app" coach={session.data.coach} onUnauthorized={noop} />
      ) : (
        <ClientApp client={session.data.client} />
      )}
    </KeepData>
  )
}

function noop() {}
