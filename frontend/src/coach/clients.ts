import { type QueryClient, queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'

import { type Schemas, api, unwrap } from '../api/client'
import { daysBetween, formatAge, formatDate, formatShortDate, localDate } from '../shared/format'
import { CLIENTS_KEY, WORKOUTS_KEY, isUnauthorized, useCoach } from './context'
import { resultsQuery } from './results'

export type Client = Schemas['CoachClient']

export const SEX_WORD: Record<Schemas['Sex'], string> = { female: 'жіноча', male: 'чоловіча' }

/** One client's questionnaire: `[...CLIENTS_KEY, id, 'questionnaire']`. */
export function questionnaireQuery(id: string) {
  return queryOptions({
    queryKey: [...CLIENTS_KEY, id, 'questionnaire'],
    queryFn: async () =>
      unwrap(
        await api.GET('/coach/clients/{id}/questionnaire', { params: { path: { id } } }),
      ),
  })
}

/** One client's weigh-ins, oldest first: `[...CLIENTS_KEY, id, 'weight']`. */
export function weightQuery(id: string) {
  return queryOptions({
    queryKey: [...CLIENTS_KEY, id, 'weight'],
    queryFn: async () =>
      unwrap(await api.GET('/coach/clients/{id}/weight', { params: { path: { id } } })),
  })
}

/** One client's nutrition targets, newest first: `[...CLIENTS_KEY, id, 'nutrition']`. */
export function nutritionQuery(id: string) {
  return queryOptions({
    queryKey: [...CLIENTS_KEY, id, 'nutrition'],
    queryFn: async () =>
      unwrap(await api.GET('/coach/clients/{id}/nutrition', { params: { path: { id } } })),
  })
}

/** `34 роки · чоловіча · 182 см · 6 фото · 1 відео`, or `null` before any answer. */
export function questionnaireSummary(client: Client): string | null {
  const parts = [
    client.birth_year != null && formatAge(client.birth_year),
    client.sex && SEX_WORD[client.sex],
    client.height_cm != null && `${client.height_cm} см`,
    client.gym_photos > 0 && `${client.gym_photos} фото`,
    client.gym_videos > 0 && `${client.gym_videos} відео`,
  ].filter(Boolean)
  return parts.length > 0 ? parts.join(' · ') : null
}

/** The archive list, fetched only when Dasha opens it. */
export const ARCHIVED_KEY = [...CLIENTS_KEY, 'archived']

/** Dasha's evening summary lists payments ending within this many days. */
const RENEWAL_DAYS = 3

export function clientQuery(id: string) {
  return queryOptions({
    queryKey: [...CLIENTS_KEY, id],
    queryFn: async () =>
      unwrap(await api.GET('/coach/clients/{id}', { params: { path: { id } } })),
  })
}

/**
 * One client, starting from their row in the list when the page has none of
 * its own yet: the page opens with their name and status already in place.
 */
export function listedClientQuery(queryClient: QueryClient, id: string) {
  return queryOptions({
    ...clientQuery(id),
    initialData: () =>
      queryClient.getQueryData<Client[]>(CLIENTS_KEY)?.find((client) => client.id === id),
    initialDataUpdatedAt: () => queryClient.getQueryState(CLIENTS_KEY)?.dataUpdatedAt,
  })
}

/** One client's workouts, newest first. */
export function clientWorkoutsQuery(id: string) {
  return queryOptions({
    queryKey: [...WORKOUTS_KEY, 'client', id],
    queryFn: async () =>
      unwrap(await api.GET('/coach/clients/{id}/workouts', { params: { path: { id } } })),
  })
}

/**
 * Starts loading a client's page as the finger lands on their row, before the
 * tap is even over, and the newest report as soon as the workouts say which.
 */
export function prefetchClientPage(queryClient: QueryClient, id: string) {
  void queryClient.prefetchQuery(weightQuery(id))
  void queryClient.prefetchQuery(nutritionQuery(id))
  void queryClient.prefetchQuery(clientWorkoutsQuery(id)).then(() => {
    const workouts = queryClient.getQueryData(clientWorkoutsQuery(id).queryKey)
    const reported = workouts?.find((workout) => workout.report)
    if (reported) void queryClient.prefetchQuery(resultsQuery(reported.id))
  })
}

export interface Payment {
  /** Lower case, to follow other words: `оплачено до 8 жовтня`. */
  text: string
  /** Over, or ending soon enough that the bot reminds Dasha too. */
  due: boolean
}

export function payment(paidUntil: string | null | undefined): Payment | null {
  if (!paidUntil) return null
  const left = daysBetween(localDate(new Date()), paidUntil)
  if (left < 0) return { text: `оплата закінчилась ${formatDate(paidUntil)}`, due: true }
  return { text: `оплачено до ${formatDate(paidUntil)}`, due: left <= RENEWAL_DAYS }
}

/**
 * What is planned for a client who joined: the next workout, or that nothing
 * is, which is worth a look (`warn`).
 */
export function planned(client: Client): { text: string; warn: boolean } {
  if (client.next_workout_on) {
    const days = daysBetween(localDate(new Date()), client.next_workout_on)
    if (days <= 0) return { text: 'Тренування сьогодні', warn: false }
    if (days === 1) return { text: 'Тренування завтра', warn: false }
    return { text: `Наступне: ${formatShortDate(client.next_workout_on)}`, warn: false }
  }
  if (client.drafts > 0) return { text: 'Чернетка ще не опублікована', warn: true }
  return { text: 'Нічого не заплановано', warn: true }
}

/** Saves changes to one client and refreshes every list that shows them. */
export function useUpdateClient(id: string, onSaved?: (client: Client) => void) {
  const { onUnauthorized } = useCoach()
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (changes: Schemas['ClientChanges']) =>
      unwrap(
        await api.PATCH('/coach/clients/{id}', { params: { path: { id } }, body: changes }),
      ),
    onSuccess: (client) => {
      queryClient.setQueryData(clientQuery(id).queryKey, client)
      void queryClient.invalidateQueries({ queryKey: CLIENTS_KEY })
      onSaved?.(client)
    },
    onError: (err) => {
      if (isUnauthorized(err)) onUnauthorized()
    },
  })
}
