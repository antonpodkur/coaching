import { useQueryClient } from '@tanstack/react-query'
import { m } from 'motion/react'
import { type ChangeEvent, useState } from 'react'
import { Link, useParams } from 'react-router'

import { type Schemas, api } from '../api/client'
import { Avatar } from '../shared/Avatar'
import { BackLink } from '../shared/BackLink'
import { FormVideoTile } from '../shared/FormVideoTile'
import { Loading } from '../shared/Loading'
import { PhotoGrid } from '../shared/PhotoGrid'
import { VideoPlayer } from '../shared/VideoPlayer'
import { confirmAction } from '../shared/dialogs'
import {
  type Measure,
  type TimeUnit,
  formatClock,
  formatDone,
  formatInUnit,
  formatKg,
  formatTarget,
  parseInUnit,
  plural,
  timeUnitFor,
} from '../shared/format'
import { CameraIcon, CheckIcon, ChevronIcon } from '../shared/icons'
import { Screen } from '../shared/Screen'
import { tapFeedback } from '../shared/haptics'
import { POP } from '../shared/motion'
import { useNoSwipeToClose } from './gestures'
import { logSet } from './outbox'
import { VideoSendCards } from './VideoSendCards'
import { CoachNote } from '../shared/CoachNote'
import { FormReviewSheet } from './FormReviewSheet'
import { HorizonTimer } from './HorizonTimer'
import { useCoachCard, useCoachName } from './coachCard'
import { exerciseTarget, sendVideo, useVideoSends } from './videoSends'
import { type ClientSet, MY_WORKOUTS_KEY, useMyWorkout } from './workouts'

/**
 * One exercise in the gym: Dasha's video and note, last time's numbers, and
 * the sets. ✓ means "done as planned"; if it went differently, change the
 * numbers first. Every change is kept on the phone and sent when possible.
 */
export function ExerciseScreen() {
  useNoSwipeToClose()
  const { id = '', exerciseId = '' } = useParams()
  const workout = useMyWorkout(id)
  const coach = useCoachCard()
  const coachName = useCoachName()
  const [reviewOpen, setReviewOpen] = useState(false)
  const back = <BackLink to={`/app/workouts/${id}`} label="Тренування" />

  const exercises = workout.data?.exercises ?? []
  const index = exercises.findIndex((exercise) => exercise.id === exerciseId)
  const exercise = exercises[index]
  if (!workout.data || !exercise) {
    return (
      <Screen>
        {back}
        {workout.data ? <p className="muted">Такої вправи немає.</p> : <Loading />}
      </Screen>
    )
  }

  const next = exercises[index + 1]
  // Workouts cached on the phone before this field existed count as weight.
  const measure: Measure = exercise.measure ?? 'weight'
  // Bodyweight and timed exercises have a kg column only for extra weight.
  const showKg =
    measure === 'weight' ||
    exercise.sets.some((set) => set.target_kg != null || set.actual_kg != null)
  // Times are typed in the unit the plan reads best in: `60` for 60 хв.
  const unit = timeUnitFor(...exercise.sets.flatMap((set) => [set.target_reps_min, set.target_reps_max]))
  const done = exercise.sets.filter((set) => set.completed).length
  const firstOpenIndex = exercise.sets.findIndex((set) => !set.completed)
  const hasTimer = measure === 'time' && exercise.sets.some((set) => set.target_reps_max > 0)
  const tableClass = [
    'set-table',
    !showKg && 'no-kg',
    hasTimer && 'timed',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <Screen>
      {back}
      {exercise.video && (
        <VideoPlayer
          src={exercise.video.hls_url}
          poster={exercise.video.thumbnail_url}
          label={`Техніка: ${exercise.name}`}
        />
      )}

      <header className="exercise-head">
        <p className="muted small">
          Вправа {index + 1} з {exercises.length}
        </p>
        <h1>{exercise.name}</h1>
        <p className="muted small">
          {exercise.sets.length} {plural(exercise.sets.length, 'підхід', 'підходи', 'підходів')}
          {exercise.per_side_label && ` · ${exercise.per_side_label}`}
        </p>
      </header>

      {exercise.description && <p className="exercise-description">{exercise.description}</p>}
      {/* Workouts cached on the phone before photos existed have no list. */}
      <PhotoGrid photos={exercise.photos ?? []} strip />

      {exercise.note && <CoachNote coach={coach} text={exercise.note} />}
      {exercise.last_time.length > 0 && (
        <p className="last-time">
          Минулого разу:{' '}
          <strong>
            {exercise.last_time.map((set) => formatDone(set.kg, set.reps, measure)).join(' · ')}
          </strong>
        </p>
      )}

      {exercise.last_review && (
        <button
          type="button"
          className="review-pill"
          onClick={() => setReviewOpen(true)}
        >
          <Avatar name={coachName} url={coach?.avatar_url} />
          <span className="review-pill-body">
            <span className="review-pill-title">{coachName} · техніка</span>
            {exercise.last_review.comment && (
              <span className="review-pill-text">{exercise.last_review.comment}</span>
            )}
          </span>
          <span className="review-pill-badge">
            {exercise.last_review.audio_duration_secs != null
              ? `▶ ${formatClock(exercise.last_review.audio_duration_secs)}`
              : formatClock(Math.floor(exercise.last_review.timestamp_ms / 1000))}
          </span>
        </button>
      )}

      {reviewOpen && exercise.last_review && (
        <FormReviewSheet
          review={exercise.last_review}
          coachName={coachName}
          coachAvatarUrl={coach?.avatar_url}
          onClose={() => setReviewOpen(false)}
        />
      )}

      <section className={tableClass} aria-label="Підходи">
        <div className="set-table-head" aria-hidden="true">
          <span>№</span>
          <span>План</span>
          {showKg && <span>{measure === 'weight' ? 'Кг' : '+кг'}</span>}
          <span>{measure === 'time' ? UNIT_HEAD[unit] : 'Повт.'}</span>
          {hasTimer && <span />}
          <span />
        </div>
        {exercise.sets.map((set, setIndex) => (
          <SetRow
            key={set.id}
            workoutId={id}
            exerciseName={exercise.name}
            totalSets={exercise.sets.length}
            set={set}
            number={setIndex + 1}
            measure={measure}
            unit={unit}
            showKg={showKg}
            hasTimer={hasTimer}
            primaryStart={setIndex === firstOpenIndex}
          />
        ))}
      </section>

      <p className="muted small">
        {done === 0
          ? '✓ — зроблено як у плані. Було інакше — зміни цифри, а тоді натисни ✓.'
          : `Виконано ${done} з ${exercise.sets.length}.`}
      </p>

      <FormVideos
        workoutId={id}
        exercise={exercise}
        enabled={workout.data.videos_enabled === true}
      />

      <div className="exercise-nav">
        <Link className="button" to={`/app/workouts/${id}`}>
          Усі вправи
        </Link>
        {next ? (
          <Link className="button primary" to={`/app/workouts/${id}/exercises/${next.id}`}>
            Наступна
            <ChevronIcon />
          </Link>
        ) : (
          <Link className="button primary" to={`/app/workouts/${id}/finish`}>
            Завершити
          </Link>
        )}
      </div>
    </Screen>
  )
}

/** Videos the client sends Dasha of how they did this exercise. */
const MAX_VIDEOS = 3

function FormVideos({
  workoutId,
  exercise,
  enabled,
}: {
  workoutId: string
  exercise: { id: string; name: string; videos?: Schemas['FormVideo'][] }
  enabled: boolean
}) {
  const queryClient = useQueryClient()
  const coachName = useCoachName()
  const target = exerciseTarget(workoutId, exercise.id)
  const sends = useVideoSends().filter((send) => send.target === target.key)
  // Workouts cached before videos existed have no list.
  const videos = exercise.videos ?? []
  if (!enabled && videos.length === 0) return null

  const counted =
    videos.filter((video) => video.status !== 'failed').length +
    sends.filter((send) => send.phase !== 'failed').length

  const pick = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) void sendVideo(target, file, queryClient)
  }
  const remove = async (videoId: string, thumbnail?: string | null) => {
    const confirmed = await confirmAction({
      title: 'Видалити це відео?',
      detail: `${coachName} його більше не побачить.`,
      action: 'Видалити',
      image: thumbnail,
    })
    if (!confirmed) return
    await api.DELETE('/form-videos/{id}', { params: { path: { id: videoId } } }).catch(() => undefined)
    void queryClient.invalidateQueries({ queryKey: [...MY_WORKOUTS_KEY, workoutId] })
  }

  return (
    <section className="form-videos" aria-labelledby={`videos-${exercise.id}`}>
      <h2 id={`videos-${exercise.id}`} className="section-title">
        Відео на перевірку
      </h2>
      {videos.map((video, index) => (
        <FormVideoTile
          key={video.id}
          video={video}
          label={`Відео ${index + 1}`}
          onDelete={() => remove(video.id, video.thumbnail_url)}
        />
      ))}
      <VideoSendCards sends={sends} />
      {enabled && counted < MAX_VIDEOS && (
        <label className="button block file-button">
          <CameraIcon />
          Надіслати відео
          <input type="file" accept="video/*" onChange={pick} />
        </label>
      )}
      {enabled && (
        <p className="muted small">
          Зніми підхід збоку, щоб було видно все тіло. До 3 хвилин і до 3 відео на вправу. Відео
          бачить лише {coachName}.
        </p>
      )}
    </section>
  )
}

/** Plain numbers, so `27,5` and `27.5` both work; empty kg means no weight. */
function readKg(text: string): number | null | undefined {
  const value = text.trim().replace(',', '.')
  if (value === '') return null
  const kg = Number(value)
  return Number.isFinite(kg) && kg > 0 && kg <= 999 ? kg : undefined
}

function readReps(text: string): number | null | undefined {
  const value = text.trim()
  if (value === '') return null
  const reps = Number(value)
  return Number.isInteger(reps) && reps >= 0 && reps <= 500 ? reps : undefined
}

const UNIT_HEAD: Record<TimeUnit, string> = { sec: 'Сек', min: 'Хв', hour: 'Год' }
const UNIT_WORD: Record<TimeUnit, string> = { sec: 'секунди', min: 'хвилини', hour: 'години' }

interface SetRowProps {
  workoutId: string
  exerciseName: string
  totalSets: number
  set: ClientSet
  number: number
  measure: Measure
  /** What a time is typed in. */
  unit: TimeUnit
  /** Without it the set has no weight at all. */
  showKg: boolean
  hasTimer: boolean
  primaryStart: boolean
}

function SetRow({
  workoutId,
  exerciseName,
  totalSets,
  set,
  number,
  measure,
  unit,
  showKg,
  hasTimer,
  primaryStart,
}: SetRowProps) {
  const timed = measure === 'time'
  // Untouched sets start from the plan; the top of a range is the aim.
  const startKg = set.completed || set.client_updated_at ? set.actual_kg : set.target_kg
  const startReps = set.completed || set.client_updated_at ? set.actual_reps : set.target_reps_max
  const [kgText, setKgText] = useState(startKg == null ? '' : formatKg(startKg))
  const [repsText, setRepsText] = useState(
    startReps == null ? '' : timed ? formatInUnit(startReps, unit) : String(startReps),
  )
  // Ticked here and now, not already when the screen opened: the check draws itself.
  const [justTicked, setJustTicked] = useState(false)
  const [timing, setTiming] = useState(false)
  const readCount = timed ? (text: string) => parseInUnit(text, unit) : readReps
  const kg = readKg(kgText)
  const reps = readCount(repsText)
  const valid = kg !== undefined && reps !== undefined
  const timerSecs = reps && reps > 0 ? reps : set.target_reps_max

  const send = (completed: boolean, nextKg = kg, nextReps = reps) => {
    if (nextKg === undefined || nextReps === undefined) return
    logSet(workoutId, set.id, {
      actual_kg: nextKg,
      actual_reps: nextReps,
      completed,
      client_updated_at: new Date().toISOString(),
    })
  }

  const toggle = () => {
    if (!valid) return
    tapFeedback(set.completed ? 'soft' : 'light')
    setJustTicked(!set.completed)
    send(!set.completed)
  }

  const finishTimer = (actualSecs: number) => {
    setTiming(false)
    setRepsText(formatInUnit(actualSecs, unit))
    setJustTicked(true)
    send(true, kg, actualSecs)
  }

  // After ✓, corrections are logged straight away.
  const editKg = (text: string) => {
    setKgText(text)
    if (set.completed) send(true, readKg(text), reps)
  }
  const editReps = (text: string) => {
    setRepsText(text)
    if (set.completed) send(true, kg, readCount(text))
  }

  const target = formatTarget(set.target_kg, set.target_reps_min, set.target_reps_max, measure)

  return (
    <div className={set.completed ? 'set-row completed' : 'set-row'}>
      <span className="set-number">{number}</span>
      <span className="set-target">{target}</span>
      {showKg && (
        <input
          className={kg === undefined ? 'bad' : undefined}
          inputMode="decimal"
          aria-label={`Підхід ${number}: ${measure === 'weight' ? 'вага' : 'додаткова вага'}, кг`}
          placeholder="—"
          value={kgText}
          onChange={(event) => editKg(event.target.value)}
        />
      )}
      <input
        className={reps === undefined ? 'bad' : undefined}
        // Decimal, so `1,5` minutes can be typed.
        inputMode={timed ? 'decimal' : 'numeric'}
        aria-label={timed ? `Підхід ${number}: час, ${UNIT_WORD[unit]}` : `Підхід ${number}: повтори`}
        value={repsText}
        onChange={(event) => editReps(event.target.value)}
      />
      {hasTimer &&
        (!set.completed && timerSecs > 0 ? (
          <button
            type="button"
            className={primaryStart ? 'set-start primary' : 'set-start'}
            aria-label={`Старт, підхід ${number}`}
            onClick={() => setTiming(true)}
          >
            {showKg ? '▶' : 'Старт'}
          </button>
        ) : (
          <span />
        ))}
      <m.button
        type="button"
        className={justTicked && set.completed ? 'set-check ticked' : 'set-check'}
        aria-pressed={set.completed}
        aria-label={set.completed ? `Підхід ${number} виконано` : `Підхід ${number}: зроблено`}
        disabled={!valid}
        onClick={toggle}
        // Gives under the finger and pops back past full size.
        whileTap={valid ? { scale: 0.84 } : undefined}
        transition={POP}
      >
        <CheckIcon size={18} />
      </m.button>
      {timing && (
        <HorizonTimer
          exerciseName={exerciseName}
          setNumber={number}
          totalSets={totalSets}
          targetSecs={timerSecs}
          onFinish={finishTimer}
          onCancel={() => setTiming(false)}
        />
      )}
    </div>
  )
}
