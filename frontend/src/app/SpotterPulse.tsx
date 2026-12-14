import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router'

import { api } from '../api/client'
import { Avatar } from '../shared/Avatar'
import { tapFeedback } from '../shared/haptics'
import { BoltIcon } from '../shared/icons'
import { useCoachCard, useCoachName } from './coachCard'
import { onDrained } from './outbox'

const POLL_MS = 15_000
const SHOW_MS = 3_400

/**
 * Listens quietly for a coach's presence pulse while the client is inside a
 * workout. Polls only while visible, checks right away on waking the phone or
 * after syncing a set, and greets with a double-tap haptic + brief floating pill.
 */
export function SpotterPulse() {
  const { pathname } = useLocation()
  const coach = useCoachCard()
  const coachName = useCoachName()
  const [visible, setVisible] = useState(false)
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const inWorkout =
    pathname.startsWith('/app/workouts/') && !pathname.endsWith('/finish')

  const show = useCallback(() => {
    tapFeedback('light')
    setTimeout(() => tapFeedback('soft'), 120)
    setVisible(true)
    clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => setVisible(false), SHOW_MS)
  }, [])

  useEffect(() => {
    if (!inWorkout) return
    let cancelled = false
    const poll = async () => {
      if (document.visibilityState !== 'visible') return
      try {
        const result = await api.GET('/me/pulse')
        if (!cancelled && result.response.ok && result.data) show()
      } catch {
        // Quietly skipped offline.
      }
    }
    const initial = setTimeout(() => void poll(), 0)
    const timer = setInterval(() => void poll(), POLL_MS)
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void poll()
    }
    document.addEventListener('visibilitychange', onVisibility)
    const unsub = onDrained(() => void poll())
    return () => {
      cancelled = true
      clearTimeout(initial)
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
      unsub()
    }
  }, [inWorkout, show])

  useEffect(() => () => clearTimeout(hideTimer.current), [])

  return (
    <div
      className={visible ? 'spotter-pill show' : 'spotter-pill'}
      role="status"
      aria-live="polite"
      aria-hidden={!visible}
    >
      <Avatar name={coachName} url={coach?.avatar_url} />
      <span className="spotter-pill-text">{coachName} поруч</span>
      <span className="spotter-pill-icon">
        <BoltIcon size={14} />
      </span>
    </div>
  )
}
