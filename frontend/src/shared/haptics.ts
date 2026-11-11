import { telegramWebApp } from '../app/telegram'

/**
 * A light tap under the finger, e.g. for a ticked set: Telegram's haptics
 * inside Telegram, a short vibration on Android elsewhere. iPhone browsers
 * have neither.
 */
export function tapFeedback(style: 'light' | 'soft') {
  const webApp = telegramWebApp()
  if (webApp) webApp.HapticFeedback.impactOccurred(style)
  else navigator.vibrate?.(10)
}

/** The faintest tick, for picking something: a chip, a tab, a step of a −/+ stepper. */
export function selectionFeedback() {
  const webApp = telegramWebApp()
  if (webApp) webApp.HapticFeedback.selectionChanged()
  else navigator.vibrate?.(5)
}

/** Something finished well, e.g. a sent report. */
export function successFeedback() {
  const webApp = telegramWebApp()
  if (webApp) webApp.HapticFeedback.notificationOccurred('success')
  else navigator.vibrate?.([15, 80, 15])
}

/** Something asked for didn't happen, e.g. a save that failed. */
export function errorFeedback() {
  const webApp = telegramWebApp()
  if (webApp) webApp.HapticFeedback.notificationOccurred('error')
  else navigator.vibrate?.([30, 60, 30, 60, 30])
}

/**
 * What ticks when tapped: anything that picks one of several options. The
 * set's ✓ has its own tap (ExerciseScreen).
 */
const PICKS = '.chip, [role="radio"], [aria-pressed]:not(.set-check), .stepper button, .tab-bar a'

/**
 * A tick under the finger on every pick in the app, the way every button
 * gives under it (styles.css), so no screen has to remember to.
 */
export function tickOnPicks() {
  document.addEventListener(
    'click',
    (event) => {
      if (event.target instanceof Element && event.target.closest(PICKS)) selectionFeedback()
    },
    { capture: true, passive: true },
  )
}
