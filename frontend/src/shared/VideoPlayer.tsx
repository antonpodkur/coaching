import type Hls from 'hls.js'
import { type RefObject, useEffect, useRef } from 'react'

const HLS_TYPE = 'application/vnd.apple.mpegurl'

/**
 * Plays an HLS stream from Bunny. iPhones play HLS natively; Android's WebView
 * does not, so there hls.js is loaded on demand (it is a large library).
 *
 * `autoPlay` is for a player that appears because of a tap: it starts at once,
 * so there is no second tap to aim. Where the phone refuses, the controls stay.
 */
export function VideoPlayer({
  src,
  poster,
  label,
  autoPlay = false,
  startAtSec,
  crossOrigin,
  videoRef,
}: {
  src: string
  poster?: string
  label: string
  autoPlay?: boolean
  /** Seek to this time (seconds) once metadata is ready. */
  startAtSec?: number
  crossOrigin?: 'anonymous'
  videoRef?: RefObject<HTMLVideoElement | null>
}) {
  const internalRef = useRef<HTMLVideoElement>(null)
  const ref = videoRef ?? internalRef

  useEffect(() => {
    const video = ref.current
    if (!video) return
    const seek = () => {
      if (startAtSec != null && startAtSec > 0) {
        try {
          video.currentTime = startAtSec
        } catch {
          // Ignore seek errors on unseekable streams.
        }
      }
    }
    const start = () => {
      seek()
      if (autoPlay) video.play().catch(() => undefined)
    }
    if (video.canPlayType(HLS_TYPE)) {
      video.src = src
      video.addEventListener('loadedmetadata', seek, { once: true })
      start()
      return () => video.removeEventListener('loadedmetadata', seek)
    }
    let player: Hls | undefined
    let cancelled = false
    void import('hls.js').then(({ default: HlsPlayer }) => {
      if (cancelled) return
      if (!HlsPlayer.isSupported()) {
        video.src = src
        video.addEventListener('loadedmetadata', seek, { once: true })
        start()
        return
      }
      player = new HlsPlayer()
      player.on(HlsPlayer.Events.MANIFEST_PARSED, start)
      player.loadSource(src)
      player.attachMedia(video)
    })
    return () => {
      cancelled = true
      player?.destroy()
    }
  }, [src, autoPlay, startAtSec, ref])

  return (
    <video
      ref={ref}
      className="video"
      controls
      playsInline
      preload="metadata"
      poster={poster}
      crossOrigin={crossOrigin}
      aria-label={label}
    />
  )
}
