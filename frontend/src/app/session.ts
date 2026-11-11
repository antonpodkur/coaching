import { type Schemas, api } from '../api/client'
import { installedApp } from '../shared/device'

export type AppSession = Schemas['AppSession']

/** The signed-in person in the query cache, inside Telegram or not. */
export const SESSION_KEY = ['session']

// Inside Telegram every launch signs in afresh. The last session is kept, so
// the app opens on it at once while that happens, and in a gym with no signal.

const MINI_APP_KEY = 'mini_app_session'
/** A little under the token's 12 hours, so a cached session is never expired. */
const MAX_AGE_MS = 11 * 60 * 60 * 1000
/** Opened on even after its token has run out, for the screens the phone kept. */
const KEPT_MS = 30 * 24 * 60 * 60 * 1000

interface Remembered {
  session: AppSession
  telegramUserId: number | undefined
  savedAt: number
}

/** Keeps the Mini App's session so it can open without signal, e.g. in the gym. */
export function rememberSession(session: AppSession, telegramUserId: number | undefined) {
  try {
    const saved: Remembered = { session, telegramUserId, savedAt: Date.now() }
    localStorage.setItem(MINI_APP_KEY, JSON.stringify(saved))
  } catch {
    // Without storage the app just needs a network to open.
  }
}

/**
 * The Mini App's last session for this Telegram user, up to a month old, and
 * whether its token still works.
 */
export function lastSession(
  telegramUserId: number | undefined,
): { session: AppSession; tokenWorks: boolean } | null {
  try {
    const raw = localStorage.getItem(MINI_APP_KEY)
    if (!raw) return null
    const saved = JSON.parse(raw) as Remembered
    const age = Date.now() - saved.savedAt
    if (saved.telegramUserId !== telegramUserId || age > KEPT_MS) return null
    return { session: saved.session, tokenWorks: age < MAX_AGE_MS }
  } catch {
    return null
  }
}

/** The remembered Mini App session, if its token still works and it belongs to this Telegram user. */
export function recalledSession(telegramUserId: number | undefined): AppSession | null {
  const last = lastSession(telegramUserId)
  return last?.tokenWorks ? last.session : null
}

/** Forgets the Mini App's session, e.g. once the backend no longer lets this person in. */
export function forgetSession() {
  try {
    localStorage.removeItem(MINI_APP_KEY)
  } catch {
    // Nothing kept, nothing to forget.
  }
}

/** Whose data the phone keeps for this session (shared/savedData.ts). */
export function sessionOwner(session: AppSession): string {
  return session.role === 'coach' ? `coach:${session.coach.id}` : `client:${session.client.id}`
}

// Outside Telegram the session from the bot sign-in lasts a month and is
// renewed each time the app opens.

const SAVED_KEY = 'app_session'
/** Dasha's browser token from before everyone signed in this way. */
const OLD_COACH_KEY = 'coach_token'

/** The session saved on this phone or computer. */
export function savedSession(): AppSession | null {
  try {
    const raw = localStorage.getItem(SAVED_KEY)
    return raw ? (JSON.parse(raw) as AppSession) : null
  } catch {
    return null
  }
}

/** Saves the session, or forgets it with `null` (signing out). */
export function saveSession(session: AppSession | null) {
  try {
    if (session) localStorage.setItem(SAVED_KEY, JSON.stringify(session))
    else localStorage.removeItem(SAVED_KEY)
    localStorage.removeItem(OLD_COACH_KEY)
  } catch {
    // Not kept: the next visit asks to sign in again.
  }
}

/** Dasha's older browser token, which renews into a full session. */
export function oldCoachToken(): string | null {
  try {
    return localStorage.getItem(OLD_COACH_KEY)
  } catch {
    return null
  }
}

/**
 * Bot messages follow the phone's clock: the client's reminders, Dasha's
 * evening summary. Best effort; the next sign-in tries again.
 */
export async function syncTimezone(session: AppSession) {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
  if (!timezone) return
  if (session.role === 'client' && !sameZone(session.client.timezone, timezone)) {
    await api.PUT('/me/timezone', { body: { timezone } }).catch(() => undefined)
  }
  if (session.role === 'coach' && !sameZone(session.coach.timezone, timezone)) {
    await api.PUT('/coach/me/timezone', { body: { timezone } }).catch(() => undefined)
  }
}

/**
 * The backend stores current names (Europe/Kyiv) where Chrome still reports
 * old ones (Europe/Kiev). Intl gives the stored name back in the phone's
 * spelling, so the same zone is not sent again on every sign-in.
 */
function sameZone(stored: string | null | undefined, phone: string) {
  if (stored === phone) return true
  if (!stored) return false
  try {
    return new Intl.DateTimeFormat('en', { timeZone: stored }).resolvedOptions().timeZone === phone
  } catch {
    // A phone too old to know the current name.
    return false
  }
}

/**
 * Tells the backend, once, that this person uses the installed app, so the
 * Telegram version stops offering it on every phone.
 */
export function noteInstalled(session: AppSession) {
  const known = session.role === 'coach' ? session.coach.app_installed : session.client.app_installed
  if (!known && installedApp()) void api.POST('/auth/installed').catch(() => undefined)
}
