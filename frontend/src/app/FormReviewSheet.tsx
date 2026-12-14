import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import type { Schemas } from '../api/client'
import { Avatar } from '../shared/Avatar'
import { VideoPlayer } from '../shared/VideoPlayer'
import { formatClock } from '../shared/format'
import { CloseIcon } from '../shared/icons'

type Review = Schemas['FormVideoReview']

interface Props {
  review: Review
  coachName: string
  coachAvatarUrl?: string | null
  onClose: () => void
}

function strokePath(points: number[][]): string {
  return points
    .filter((pt): pt is [number, number] => pt.length >= 2)
    .map((pt, i) => `${i === 0 ? 'M' : 'L'}${(pt[0] * 1000).toFixed(1)} ${(pt[1] * 750).toFixed(1)}`)
    .join(' ')
}

/**
 * Replays the coach's freeze-frame technique review: animated pink strokes over
 * the paused frame, optional voice playback, caption, and jump into the video.
 */
export function FormReviewSheet({ review, coachName, coachAvatarUrl, onClose }: Props) {
  const [showVideo, setShowVideo] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [progress, setProgress] = useState(0)
  const audioRef = useRef<HTMLAudioElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)

  const seconds = Math.floor(review.timestamp_ms / 1000)
  const frameSrc = review.frame_url ?? review.video_thumbnail_url

  // Animate each SVG stroke sequentially using its real path length.
  useEffect(() => {
    if (showVideo) return
    const svg = svgRef.current
    if (!svg) return
    const paths = svg.querySelectorAll<SVGPathElement>('path')
    paths.forEach((path, index) => {
      const len = Math.max(12, path.getTotalLength())
      path.style.setProperty('--stroke-len', String(len))
      path.style.animationDelay = `${index * 200}ms`
      path.classList.add('review-stroke-draw')
    })
  }, [review.id, showVideo])

  // Auto-play the voice note once the sheet opens if the browser permits it.
  useEffect(() => {
    const audio = audioRef.current
    if (!audio || !review.audio_url) return
    audio.play().catch(() => undefined)
  }, [review.audio_url])

  const toggleAudio = () => {
    const audio = audioRef.current
    if (!audio) return
    if (audio.paused) void audio.play().catch(() => undefined)
    else audio.pause()
  }

  return createPortal(
    <div
      className="sheet-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`${coachName} · ${formatClock(seconds)}`}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="sheet review-sheet">
        <div className="review-sheet-head">
          <div className="review-sheet-coach">
            <Avatar name={coachName} url={coachAvatarUrl} />
            <strong>
              {coachName} · {formatClock(seconds)}
            </strong>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Закрити"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="review-stage">
          {showVideo && review.video_hls_url ? (
            <VideoPlayer
              src={review.video_hls_url}
              poster={frameSrc ?? undefined}
              label={`Відео з ${formatClock(seconds)}`}
              startAtSec={review.timestamp_ms / 1000}
              autoPlay
            />
          ) : (
            <div className="review-frame">
              {frameSrc && <img src={frameSrc} alt="" />}
              {review.strokes.length > 0 && (
                <svg
                  ref={svgRef}
                  className="review-strokes"
                  viewBox="0 0 1000 750"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  {review.strokes.map((pts, idx) => (
                    <path key={idx} d={strokePath(pts)} />
                  ))}
                </svg>
              )}
            </div>
          )}
        </div>

        {(review.audio_url || review.comment) && (
          <div className="review-note-box">
            {review.audio_url && (
              <div className="review-audio-row">
                <button
                  type="button"
                  className="review-play-btn"
                  aria-label={playing ? 'Пауза' : 'Відтворити'}
                  onClick={toggleAudio}
                >
                  {playing ? '❚❚' : '▶'}
                </button>
                <div className="review-audio-track">
                  <div className="review-audio-fill" style={{ width: `${progress}%` }} />
                </div>
                {review.audio_duration_secs != null && (
                  <span className="muted small">{formatClock(review.audio_duration_secs)}</span>
                )}
                <audio
                  ref={audioRef}
                  src={review.audio_url}
                  onPlay={() => setPlaying(true)}
                  onPause={() => setPlaying(false)}
                  onEnded={() => {
                    setPlaying(false)
                    setProgress(100)
                  }}
                  onTimeUpdate={(event) => {
                    const el = event.currentTarget
                    if (el.duration > 0) setProgress((el.currentTime / el.duration) * 100)
                  }}
                />
              </div>
            )}
            {review.comment && <p className="review-comment">{review.comment}</p>}
          </div>
        )}

        {review.video_hls_url && (
          <div className="review-sheet-foot">
            <button
              type="button"
              className="link-button"
              onClick={() => setShowVideo((current) => !current)}
            >
              {showVideo ? 'Кадр' : `Відео з ${formatClock(seconds)} →`}
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
