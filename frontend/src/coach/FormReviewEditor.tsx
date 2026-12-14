import { useQueryClient } from '@tanstack/react-query'
import { type PointerEvent, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { type Schemas, api, unwrap } from '../api/client'
import { VideoPlayer } from '../shared/VideoPlayer'
import { formatClock } from '../shared/format'
import { successFeedback, tapFeedback } from '../shared/haptics'
import { CloseIcon } from '../shared/icons'
import { jpegBody } from '../shared/photos'
import { RESULTS_KEY, isUnauthorized, useCoach } from './context'

type FormVideo = Schemas['FormVideo']
type Stroke = [number, number][]

interface Props {
  video: FormVideo
  exerciseName: string
  onClose: () => void
}

function strokePath(points: Stroke): string {
  return points
    .map((pt, i) => `${i === 0 ? 'M' : 'L'}${(pt[0] * 1000).toFixed(1)} ${(pt[1] * 750).toFixed(1)}`)
    .join(' ')
}

function pickAudioMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined
  for (const mime of ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg']) {
    if (MediaRecorder.isTypeSupported(mime)) return mime
  }
  return undefined
}

/**
 * Coach freeze-frame review sheet: pause on a video moment, draw strokes on
 * the captured frame, optionally record a short voice note or type a caption.
 */
export function FormReviewEditor({ video, exerciseName, onClose }: Props) {
  const { onUnauthorized } = useCoach()
  const queryClient = useQueryClient()
  const videoRef = useRef<HTMLVideoElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)

  const [frozen, setFrozen] = useState(false)
  const [timestampMs, setTimestampMs] = useState(0)
  const [frameBlob, setFrameBlob] = useState<Blob | null>(null)
  const [framePreview, setFramePreview] = useState<string | null>(null)
  const [strokes, setStrokes] = useState<Stroke[]>([])
  const activeStrokeRef = useRef<Stroke | null>(null)

  const [comment, setComment] = useState('')
  const [recording, setRecording] = useState(false)
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null)
  const [audioSecs, setAudioSecs] = useState<number | null>(null)
  const [recElapsed, setRecElapsed] = useState(0)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const recTimerRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined)

  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const canRecord = typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia)

  useEffect(() => {
    return () => {
      if (framePreview) URL.revokeObjectURL(framePreview)
      clearInterval(recTimerRef.current)
      recorderRef.current?.stream.getTracks().forEach((track) => track.stop())
    }
  }, [framePreview])

  const captureFrame = () => {
    const el = videoRef.current
    const ms = el && Number.isFinite(el.currentTime) ? Math.round(el.currentTime * 1000) : 0
    el?.pause()
    setTimestampMs(ms)
    setFrozen(true)
    tapFeedback('light')

    if (!el || el.videoWidth === 0 || el.videoHeight === 0) return
    try {
      const maxW = 1280
      const scale = Math.min(1, maxW / el.videoWidth)
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(el.videoWidth * scale)
      canvas.height = Math.round(el.videoHeight * scale)
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.drawImage(el, 0, 0, canvas.width, canvas.height)
      canvas.toBlob(
        (blob) => {
          if (!blob) return
          setFrameBlob(blob)
          setFramePreview((prev) => {
            if (prev) URL.revokeObjectURL(prev)
            return URL.createObjectURL(blob)
          })
        },
        'image/jpeg',
        0.84,
      )
    } catch {
      // Cross-origin video without CORS falls back cleanly to thumbnail.
    }
  }

  const normalizedPoint = (event: PointerEvent<SVGSVGElement>): [number, number] => {
    const rect = event.currentTarget.getBoundingClientRect()
    const x = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
    const y = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height))
    return [Number(x.toFixed(4)), Number(y.toFixed(4))]
  }

  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId)
    const stroke: Stroke = [normalizedPoint(event)]
    activeStrokeRef.current = stroke
    setStrokes((current) => [...current, stroke])
  }

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const active = activeStrokeRef.current
    if (!active) return
    const pt = normalizedPoint(event)
    const prev = active[active.length - 1]
    if (prev && Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) < 0.008) return
    active.push(pt)
    setStrokes((current) => [...current.slice(0, -1), [...active]])
  }

  const onPointerUp = () => {
    activeStrokeRef.current = null
  }

  const toggleRecording = async () => {
    if (recording) {
      recorderRef.current?.stop()
      return
    }
    setError(null)
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const mimeType = pickAudioMime()
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
      const chunks: BlobPart[] = []
      const started = Date.now()

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data)
      }
      recorder.onstop = () => {
        clearInterval(recTimerRef.current)
        stream.getTracks().forEach((track) => track.stop())
        const elapsed = Math.max(1, Math.min(60, Math.round((Date.now() - started) / 1000)))
        const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || 'audio/mp4' })
        if (blob.size > 0) {
          setAudioBlob(blob)
          setAudioSecs(elapsed)
        }
        setRecording(false)
      }

      recorderRef.current = recorder
      setAudioBlob(null)
      setAudioSecs(null)
      setRecElapsed(0)
      setRecording(true)
      tapFeedback('light')
      recorder.start()
      recTimerRef.current = setInterval(() => {
        const secs = Math.floor((Date.now() - started) / 1000)
        setRecElapsed(secs)
        if (secs >= 60) recorder.stop()
      }, 250)
    } catch {
      setError('Немає доступу до мікрофона.')
    }
  }

  const canSend =
    !saving &&
    !recording &&
    (strokes.length > 0 || comment.trim().length > 0 || audioBlob !== null)

  const send = async () => {
    if (!canSend) return
    setSaving(true)
    setError(null)
    try {
      const review = unwrap(
        await api.POST('/coach/form-videos/{id}/reviews', {
          params: { path: { id: video.id } },
          body: {
            timestamp_ms: timestampMs,
            strokes,
            comment: comment.trim(),
            audio_duration_secs: audioSecs,
          },
        }),
      )

      if (frameBlob) {
        await api
          .PUT('/coach/form-video-reviews/{id}/frame', {
            params: { path: { id: review.id } },
            ...jpegBody(frameBlob),
          })
          .catch(() => undefined)
      }

      if (audioBlob) {
        const contentType = audioBlob.type || 'audio/mp4'
        await api
          .PUT('/coach/form-video-reviews/{id}/audio', {
            params: { path: { id: review.id } },
            headers: { 'Content-Type': contentType },
            body: audioBlob as unknown as string,
            bodySerializer: (body) => body as unknown as BodyInit,
          })
          .catch(() => undefined)
      }

      successFeedback()
      void queryClient.invalidateQueries({ queryKey: RESULTS_KEY })
      onClose()
    } catch (err) {
      if (isUnauthorized(err)) onUnauthorized()
      setError('Не вдалося зберегти розбір.')
    } finally {
      setSaving(false)
    }
  }

  const stageImage = framePreview ?? video.thumbnail_url

  return createPortal(
    <div
      className="sheet-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={exerciseName}
      onClick={(event) => {
        if (event.target === event.currentTarget && !saving) onClose()
      }}
    >
      <div className="sheet review-sheet">
        <div className="review-sheet-head">
          <div className="review-sheet-coach">
            <strong>
              {exerciseName} · {formatClock(Math.floor(timestampMs / 1000))}
            </strong>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Закрити"
            disabled={saving}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="review-stage">
          {!frozen && video.hls_url ? (
            <div className="review-video-pick">
              <VideoPlayer
                src={video.hls_url}
                poster={video.thumbnail_url ?? undefined}
                label={exerciseName}
                crossOrigin="anonymous"
                videoRef={videoRef}
              />
              <button
                type="button"
                className="button primary block"
                onClick={captureFrame}
              >
                Обрати кадр
              </button>
            </div>
          ) : (
            <div className="review-frame drawing">
              {stageImage && <img src={stageImage} alt="" />}
              <svg
                ref={svgRef}
                className="review-strokes interactive"
                viewBox="0 0 1000 750"
                preserveAspectRatio="none"
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
              >
                {strokes.map((pts, idx) => (
                  <path key={idx} d={strokePath(pts)} />
                ))}
              </svg>
              {strokes.length > 0 && (
                <div className="review-draw-tools">
                  <button
                    type="button"
                    className="review-tool-btn"
                    aria-label="Назад"
                    onClick={() => setStrokes((current) => current.slice(0, -1))}
                  >
                    ↩
                  </button>
                  <button
                    type="button"
                    className="review-tool-btn"
                    aria-label="Очистити"
                    onClick={() => setStrokes([])}
                  >
                    ✕
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {frozen && (
          <>
            <div className="review-editor-controls">
              <div className="review-voice-row">
                {canRecord && (
                  <button
                    type="button"
                    className={recording || audioBlob ? 'chip active' : 'chip'}
                    onClick={() => void toggleRecording()}
                  >
                    <span className={recording ? 'rec-dot live' : 'rec-dot'} />
                    {recording
                      ? formatClock(recElapsed)
                      : audioSecs != null
                        ? formatClock(audioSecs)
                        : 'Голос'}
                  </button>
                )}
                {audioBlob && !recording && (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => {
                      setAudioBlob(null)
                      setAudioSecs(null)
                    }}
                  >
                    Прибрати
                  </button>
                )}
                {video.hls_url && (
                  <button
                    type="button"
                    className="link-button review-repick"
                    onClick={() => setFrozen(false)}
                  >
                    Інший кадр
                  </button>
                )}
              </div>

              <input
                type="text"
                maxLength={500}
                value={comment}
                onChange={(event) => setComment(event.target.value)}
                placeholder="Коментар"
              />
            </div>

            {error && <p className="error">{error}</p>}

            <button
              type="button"
              className="button primary block"
              disabled={!canSend}
              onClick={() => void send()}
            >
              {saving ? 'Зберігаю…' : 'Надіслати'}
            </button>
          </>
        )}
      </div>
    </div>,
    document.body,
  )
}
