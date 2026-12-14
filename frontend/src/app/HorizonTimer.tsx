import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { successFeedback, tapFeedback } from '../shared/haptics'

const PREP_SECS = 3

interface Props {
  exerciseName: string
  setNumber: number
  totalSets: number
  targetSecs: number
  onFinish: (actualSecs: number) => void
  onCancel: () => void
}

function formatClock(secs: number): string {
  const s = Math.max(0, Math.ceil(secs))
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${m}:${String(r).padStart(2, '0')}`
}

/**
 * Full-screen timed-set countdown designed to be read from the gym floor.
 * Acquires Screen Wake Lock silently while open and plays soft synthesized
 * ticks at 10s, 3-2-1, and finish without pausing music.
 */
export function HorizonTimer({
  exerciseName,
  setNumber,
  totalSets,
  targetSecs,
  onFinish,
  onCancel,
}: Props) {
  const [muted, setMuted] = useState(false)
  const [phase, setPhase] = useState<'prep' | 'run'>('prep')
  const [display, setDisplay] = useState(String(PREP_SECS))
  const [progress, setProgress] = useState(0)

  const mutedRef = useRef(muted)
  const startRef = useRef(0)
  const audioRef = useRef<AudioContext | null>(null)
  const doneRef = useRef(false)
  const onFinishRef = useRef(onFinish)

  useEffect(() => {
    mutedRef.current = muted
  }, [muted])

  useEffect(() => {
    onFinishRef.current = onFinish
  }, [onFinish])

  const beep = useCallback((freq: number, duration = 0.08, volume = 0.08) => {
    if (mutedRef.current) return
    try {
      const Ctx =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!Ctx) return
      audioRef.current ??= new Ctx()
      const ctx = audioRef.current
      if (ctx.state === 'suspended') void ctx.resume()
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.value = freq
      gain.gain.setValueAtTime(volume, ctx.currentTime)
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration)
      osc.connect(gain).connect(ctx.destination)
      osc.start()
      osc.stop(ctx.currentTime + duration)
    } catch {
      // Ignore Web Audio restrictions on locked devices.
    }
  }, [])

  // Keep the screen awake silently while the timer runs.
  useEffect(() => {
    let lock: WakeLockSentinel | null = null
    let cancelled = false
    const request = async () => {
      try {
        if (!('wakeLock' in navigator)) return
        const next = await navigator.wakeLock.request('screen')
        if (cancelled) void next.release()
        else lock = next
      } catch {
        // Unsupported or denied; the timer still runs.
      }
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void request()
    }
    void request()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', onVisibility)
      void lock?.release().catch(() => undefined)
    }
  }, [])

  // Wall-clock countdown so backgrounding or throttled frames never drift.
  useEffect(() => {
    startRef.current = performance.now()
    doneRef.current = false
    let lastBeep: number | null = null
    let raf = 0

    const frame = (now: number) => {
      if (doneRef.current) return
      const elapsed = (now - startRef.current) / 1000
      if (elapsed < PREP_SECS) {
        const left = Math.ceil(PREP_SECS - elapsed)
        setPhase('prep')
        setDisplay(String(left))
        setProgress(0)
        if (lastBeep !== -left) {
          lastBeep = -left
          beep(440, 0.06, 0.05)
        }
        raf = requestAnimationFrame(frame)
        return
      }

      const held = elapsed - PREP_SECS
      const rem = Math.max(0, targetSecs - held)
      setPhase('run')
      setDisplay(formatClock(rem))
      setProgress(Math.min(100, (held / targetSecs) * 100))

      const secCeil = Math.ceil(rem)
      if ((secCeil === 10 || (secCeil <= 3 && secCeil >= 1)) && lastBeep !== secCeil) {
        lastBeep = secCeil
        beep(secCeil <= 3 ? 660 : 520, 0.08, 0.07)
        if (secCeil <= 3) tapFeedback('soft')
      }

      if (rem <= 0) {
        doneRef.current = true
        beep(880, 0.24, 0.1)
        successFeedback()
        onFinishRef.current(targetSecs)
        return
      }
      raf = requestAnimationFrame(frame)
    }

    raf = requestAnimationFrame(frame)
    return () => {
      cancelAnimationFrame(raf)
      void audioRef.current?.close().catch(() => undefined)
      audioRef.current = null
    }
  }, [targetSecs, beep])

  const stopEarly = () => {
    if (doneRef.current) return
    doneRef.current = true
    const held = (performance.now() - startRef.current) / 1000 - PREP_SECS
    if (held < 1) {
      onCancel()
      return
    }
    tapFeedback('light')
    onFinish(Math.min(targetSecs, Math.max(1, Math.round(held))))
  }

  return createPortal(
    <div className="horizon-overlay" role="dialog" aria-modal="true" aria-label={exerciseName}>
      <div className="horizon-fill" style={{ height: `${progress.toFixed(1)}%` }}>
        <div className="horizon-crest" />
      </div>

      <div className="horizon-top">
        <span className="horizon-title">
          {exerciseName} · {setNumber}/{totalSets}
        </span>
        <button
          type="button"
          className="icon-button"
          aria-label={muted ? 'Увімкнути звук' : 'Вимкнути звук'}
          onClick={() => setMuted((current) => !current)}
        >
          {muted ? <SoundOffIcon /> : <SoundOnIcon />}
        </button>
      </div>

      <div className="horizon-center">
        <span className={phase === 'prep' ? 'horizon-clock prep' : 'horizon-clock'}>{display}</span>
      </div>

      <div className="horizon-actions">
        <button type="button" className="button primary block" onClick={stopEarly}>
          Стоп
        </button>
        <button type="button" className="link-button horizon-cancel" onClick={onCancel}>
          Скасувати
        </button>
      </div>
    </div>,
    document.body,
  )
}

function SoundOnIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11 5L6 9H2v6h4l5 4V5z" />
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
    </svg>
  )
}

function SoundOffIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11 5L6 9H2v6h4l5 4V5z" />
      <path d="M23 9l-6 6" />
      <path d="M17 9l6 6" />
    </svg>
  )
}
