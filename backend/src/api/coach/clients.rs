use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Deserializer, Serialize};
use utoipa::{IntoParams, ToSchema};
use uuid::Uuid;

use crate::{
    auth::CurrentCoach,
    avatars,
    error::{AppError, AppResult, ErrorBody},
    invites,
    presence::ActiveWorkout,
    questionnaire::Sex,
    state::AppState,
    telegram::{Button, ShareableMessage},
};

const MAX_NAME_CHARS: usize = 80;

#[derive(Serialize, ToSchema)]
pub struct CoachClient {
    pub id: Uuid,
    pub name: String,
    /// The client opened their invite and is linked to a Telegram account.
    pub joined: bool,
    /// Set while an unused invite exists; it may already have expired.
    pub invite_expires_at: Option<DateTime<Utc>>,
    pub paid_until: Option<NaiveDate>,
    pub created_at: DateTime<Utc>,
    /// Reports Dasha has not opened yet.
    pub unseen_reports: i64,
    /// Ready videos from the client that Dasha has not watched yet.
    pub new_videos: i64,
    /// Hidden from the list; the client cannot open the app until restored.
    pub archived: bool,
    /// From the questionnaire the client fills in; each answer may be missing.
    pub birth_year: Option<i32>,
    pub sex: Option<Sex>,
    pub height_cm: Option<i32>,
    /// Gym photos, and gym videos that arrived (encoding or ready).
    pub gym_photos: i64,
    pub gym_videos: i64,
    /// The client's photo, or their Telegram photo; signed for a few hours.
    pub avatar_url: Option<String>,
    /// The date of the next published workout not done yet, from the client's
    /// today on. `null` when nothing is planned.
    pub next_workout_on: Option<NaiveDate>,
    /// Workouts Dasha started and has not published.
    pub drafts: i64,
    /// Present when the client has interacted with a published workout recently.
    pub active_workout: Option<ActiveWorkout>,
}

struct ClientRow {
    id: Uuid,
    name: String,
    joined: bool,
    invite_expires_at: Option<DateTime<Utc>>,
    paid_until: Option<NaiveDate>,
    created_at: DateTime<Utc>,
    unseen_reports: i64,
    new_videos: i64,
    archived: bool,
    birth_year: Option<i32>,
    sex: Option<Sex>,
    height_cm: Option<i32>,
    gym_photos: i64,
    gym_videos: i64,
    avatar_url: Option<String>,
    next_workout_on: Option<NaiveDate>,
    drafts: i64,
}

#[derive(Serialize, ToSchema)]
pub struct InviteLink {
    /// `https://t.me/<bot>?startapp=inv_<code>`: opens the app straight away and
    /// joins. Works once.
    pub url: String,
    pub expires_at: DateTime<Utc>,
    /// The invitation as a message card with an "Відкрити" button, for
    /// `Telegram.WebApp.shareMessage` in Dasha's Mini App. `null` if Telegram
    /// could not prepare it; then share `url`.
    pub prepared_message_id: Option<String>,
}

#[derive(Deserialize, ToSchema)]
pub struct NewClient {
    pub name: String,
}

#[derive(Serialize, ToSchema)]
pub struct CreatedClient {
    pub client: CoachClient,
    pub invite: InviteLink,
}

#[derive(Deserialize, IntoParams)]
pub struct ClientFilter {
    /// `true` lists the archive instead, most recently archived first.
    #[serde(default)]
    pub archived: bool,
}

/// Changes to one client. Fields left out stay as they are.
#[derive(Deserialize, ToSchema)]
pub struct ClientChanges {
    pub name: Option<String>,
    /// The last day the client has paid for. `null` clears it.
    #[serde(default, deserialize_with = "present")]
    #[schema(value_type = Option<NaiveDate>)]
    pub paid_until: Option<Option<NaiveDate>>,
    /// `true` archives the client and ends their sessions; `false` restores them.
    pub archived: Option<bool>,
}

/// Tells a field sent as `null` (clear it) from one left out (keep it).
fn present<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

/// The coach's clients, newest first. Archived clients only on request.
#[utoipa::path(
    get,
    operation_id = "list_clients",
    path = "/coach/clients",
    tag = "coach",
    security(("bearer" = [])),
    params(ClientFilter),
    responses(
        (status = 200, body = Vec<CoachClient>),
        (status = 401, body = ErrorBody),
    )
)]
pub async fn list(
    State(state): State<AppState>,
    CurrentCoach(coach_id): CurrentCoach,
    Query(filter): Query<ClientFilter>,
) -> AppResult<Json<Vec<CoachClient>>> {
    let clients = sqlx::query_as!(
        ClientRow,
        r#"SELECT c.id, c.name, c.telegram_id IS NOT NULL AS "joined!", c.invite_expires_at,
                  c.paid_until, c.created_at,
                  (SELECT count(*) FROM workout_reports r JOIN workouts w ON w.id = r.workout_id
                   WHERE w.client_id = c.id AND r.seen_at IS NULL) AS "unseen_reports!",
                  (SELECT count(*) FROM form_videos v
                   WHERE v.client_id = c.id AND v.status = 'ready' AND v.seen_at IS NULL)
                   AS "new_videos!",
                  c.archived_at IS NOT NULL AS "archived!",
                  c.birth_year, c.sex AS "sex: Sex", c.height_cm,
                  (SELECT count(*) FROM gym_media m WHERE m.client_id = c.id AND m.kind = 'photo')
                   AS "gym_photos!",
                  (SELECT count(*) FROM gym_media m WHERE m.client_id = c.id AND m.kind = 'video'
                   AND m.status IN ('processing', 'ready')) AS "gym_videos!",
                  -- The storage path, replaced with a signed link below.
                  c.avatar_path AS avatar_url,
                  (SELECT min(w.date) FROM workouts w
                   WHERE w.client_id = c.id AND w.status = 'published'
                     -- The client's today; a timezone Postgres doesn't know counts as Kyiv.
                     AND w.date >= (now() AT TIME ZONE COALESCE(
                           (SELECT tz.name FROM pg_timezone_names tz WHERE tz.name = c.timezone),
                           'Europe/Kyiv'))::date)
                   AS next_workout_on,
                  (SELECT count(*) FROM workouts w WHERE w.client_id = c.id AND w.status = 'draft')
                   AS "drafts!"
           FROM clients c
           WHERE c.coach_id = $1 AND (c.archived_at IS NOT NULL) = $2
           ORDER BY c.archived_at DESC NULLS LAST, c.created_at DESC"#,
        coach_id,
        filter.archived,
    )
    .fetch_all(&state.db)
    .await?;
    let now = Utc::now();
    Ok(Json(
        clients
            .into_iter()
            .map(|row| hydrate(&state, row, now))
            .collect(),
    ))
}

/// Turns a database row into the API shape: signs the avatar and attaches live presence.
fn hydrate(state: &AppState, row: ClientRow, now: DateTime<Utc>) -> CoachClient {
    let avatar_url = avatars::signed_url(state, row.id, row.avatar_url.as_deref());
    let active_workout = if row.archived {
        None
    } else {
        state.presence.active_for(row.id, now)
    };
    CoachClient {
        id: row.id,
        name: row.name,
        joined: row.joined,
        invite_expires_at: row.invite_expires_at,
        paid_until: row.paid_until,
        created_at: row.created_at,
        unseen_reports: row.unseen_reports,
        new_videos: row.new_videos,
        archived: row.archived,
        birth_year: row.birth_year,
        sex: row.sex,
        height_cm: row.height_cm,
        gym_photos: row.gym_photos,
        gym_videos: row.gym_videos,
        avatar_url,
        next_workout_on: row.next_workout_on,
        drafts: row.drafts,
        active_workout,
    }
}

/// Adds a client and returns their first invite link.
#[utoipa::path(
    post,
    operation_id = "create_client",
    path = "/coach/clients",
    tag = "coach",
    security(("bearer" = [])),
    request_body = NewClient,
    responses(
        (status = 201, body = CreatedClient),
        (status = 400, body = ErrorBody, description = "`invalid_name`"),
        (status = 401, body = ErrorBody),
    )
)]
pub async fn create(
    State(state): State<AppState>,
    CurrentCoach(coach_id): CurrentCoach,
    Json(body): Json<NewClient>,
) -> AppResult<(StatusCode, Json<CreatedClient>)> {
    let name = clean_name(&body.name)?;

    let client_id = sqlx::query_scalar!(
        "INSERT INTO clients (coach_id, name) VALUES ($1, $2) RETURNING id",
        coach_id,
        name,
    )
    .fetch_one(&state.db)
    .await?;
    let invite = invites::issue(&state.db, coach_id, client_id)
        .await?
        .ok_or(AppError::NotFound)?;
    let client = fetch_client(&state, coach_id, client_id).await?;
    let invite = invite_link(&state, coach_id, invite).await?;

    Ok((StatusCode::CREATED, Json(CreatedClient { client, invite })))
}

/// A fresh invite link. The previous unused link stops working.
///
/// For a client who already joined, the new link re-links the profile to whoever
/// opens it, e.g. after they switched Telegram accounts.
#[utoipa::path(
    post,
    operation_id = "reinvite_client",
    path = "/coach/clients/{id}/invite",
    tag = "coach",
    security(("bearer" = [])),
    params(("id" = Uuid, Path, description = "Client id")),
    responses(
        (status = 200, body = InviteLink),
        (status = 401, body = ErrorBody),
        (status = 404, body = ErrorBody),
    )
)]
pub async fn reinvite(
    State(state): State<AppState>,
    CurrentCoach(coach_id): CurrentCoach,
    Path(client_id): Path<Uuid>,
) -> AppResult<Json<InviteLink>> {
    let invite = invites::issue(&state.db, coach_id, client_id)
        .await?
        .ok_or(AppError::NotFound)?;
    Ok(Json(invite_link(&state, coach_id, invite).await?))
}

async fn invite_link(
    state: &AppState,
    coach_id: Uuid,
    invite: invites::Invite,
) -> AppResult<InviteLink> {
    let url = state
        .config
        .app_start_url(&format!("{}{}", invites::START_PREFIX, invite.code));
    let coach = sqlx::query!(
        "SELECT telegram_id, name FROM coaches WHERE id = $1",
        coach_id
    )
    .fetch_one(&state.db)
    .await?;
    // The name stays as written: Ukrainian would change it by case.
    let card = ShareableMessage {
        title: "Запрошення до тренувань".to_owned(),
        description: format!("{} запрошує на онлайн-тренування", coach.name),
        text: format!(
            "{} запрошує тебе на онлайн-тренування.\n\n\
             У застосунку — твої тренування, відео техніки до вправ і звіт після кожного \
             тренування. Натисни «Відкрити», і він відкриється просто в Telegram.\n\n\
             Посилання особисте й діє {} днів.",
            coach.name,
            invites::INVITE_TTL.num_days()
        ),
        button: Button::Url {
            text: "Відкрити".to_owned(),
            url: url.clone(),
        },
    };
    // The plain link still works without the card, so a failure only logs.
    let prepared_message_id = match state
        .telegram
        .save_prepared_message(coach.telegram_id, card)
        .await
    {
        Ok(id) => Some(id),
        Err(err) => {
            tracing::warn!(error = ?err, "could not prepare the invite card");
            None
        }
    };
    Ok(InviteLink {
        url,
        expires_at: invite.expires_at,
        prepared_message_id,
    })
}

fn clean_name(name: &str) -> AppResult<&str> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > MAX_NAME_CHARS {
        return Err(AppError::BadRequest("invalid_name"));
    }
    Ok(name)
}

/// One client, archived or not.
#[utoipa::path(
    get,
    operation_id = "get_client",
    path = "/coach/clients/{id}",
    tag = "coach",
    security(("bearer" = [])),
    params(("id" = Uuid, Path, description = "Client id")),
    responses(
        (status = 200, body = CoachClient),
        (status = 401, body = ErrorBody),
        (status = 404, body = ErrorBody),
    )
)]
pub async fn get(
    State(state): State<AppState>,
    CurrentCoach(coach_id): CurrentCoach,
    Path(client_id): Path<Uuid>,
) -> AppResult<Json<CoachClient>> {
    Ok(Json(fetch_client(&state, coach_id, client_id).await?))
}

/// Renames a client, records how long they have paid for, or archives them.
///
/// Archiving keeps their workouts and reports for Dasha. The client is signed
/// out, gets no more bot messages, and their unused invite stops working until
/// they are restored.
#[utoipa::path(
    patch,
    operation_id = "update_client",
    path = "/coach/clients/{id}",
    tag = "coach",
    security(("bearer" = [])),
    params(("id" = Uuid, Path, description = "Client id")),
    request_body = ClientChanges,
    responses(
        (status = 200, body = CoachClient),
        (status = 400, body = ErrorBody, description = "`invalid_name`"),
        (status = 401, body = ErrorBody),
        (status = 404, body = ErrorBody),
    )
)]
pub async fn update(
    State(state): State<AppState>,
    CurrentCoach(coach_id): CurrentCoach,
    Path(client_id): Path<Uuid>,
    Json(changes): Json<ClientChanges>,
) -> AppResult<Json<CoachClient>> {
    let name = changes.name.as_deref().map(clean_name).transpose()?;
    let updated = sqlx::query!(
        "UPDATE clients SET
             name = COALESCE($3, name),
             paid_until = CASE WHEN $4 THEN $5 ELSE paid_until END,
             archived_at = CASE
                 WHEN $6::boolean IS NULL THEN archived_at
                 WHEN $6 THEN COALESCE(archived_at, now())
                 ELSE NULL
             END
         WHERE id = $1 AND coach_id = $2",
        client_id,
        coach_id,
        name,
        changes.paid_until.is_some(),
        changes.paid_until.flatten(),
        changes.archived,
    )
    .execute(&state.db)
    .await?;
    if updated.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(Json(fetch_client(&state, coach_id, client_id).await?))
}

/// Sends a silent presence pulse to an active client. Rate-limited per client.
#[utoipa::path(
    post,
    operation_id = "send_pulse",
    path = "/coach/clients/{id}/pulse",
    tag = "coach",
    security(("bearer" = [])),
    params(("id" = Uuid, Path, description = "Client id")),
    responses(
        (status = 204),
        (status = 401, body = ErrorBody),
        (status = 404, body = ErrorBody),
    )
)]
pub async fn send_pulse(
    State(state): State<AppState>,
    CurrentCoach(coach_id): CurrentCoach,
    Path(client_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let exists = sqlx::query_scalar!(
        "SELECT id FROM clients WHERE id = $1 AND coach_id = $2 AND archived_at IS NULL",
        client_id,
        coach_id,
    )
    .fetch_optional(&state.db)
    .await?;
    if exists.is_none() {
        return Err(AppError::NotFound);
    }
    state.presence.send_pulse(client_id, Utc::now());
    Ok(StatusCode::NO_CONTENT)
}

async fn fetch_client(state: &AppState, coach_id: Uuid, client_id: Uuid) -> AppResult<CoachClient> {
    sqlx::query_as!(
        ClientRow,
        r#"SELECT c.id, c.name, c.telegram_id IS NOT NULL AS "joined!", c.invite_expires_at,
                  c.paid_until, c.created_at,
                  (SELECT count(*) FROM workout_reports r JOIN workouts w ON w.id = r.workout_id
                   WHERE w.client_id = c.id AND r.seen_at IS NULL) AS "unseen_reports!",
                  (SELECT count(*) FROM form_videos v
                   WHERE v.client_id = c.id AND v.status = 'ready' AND v.seen_at IS NULL)
                   AS "new_videos!",
                  c.archived_at IS NOT NULL AS "archived!",
                  c.birth_year, c.sex AS "sex: Sex", c.height_cm,
                  (SELECT count(*) FROM gym_media m WHERE m.client_id = c.id AND m.kind = 'photo')
                   AS "gym_photos!",
                  (SELECT count(*) FROM gym_media m WHERE m.client_id = c.id AND m.kind = 'video'
                   AND m.status IN ('processing', 'ready')) AS "gym_videos!",
                  -- The storage path, replaced with a signed link below.
                  c.avatar_path AS avatar_url,
                  (SELECT min(w.date) FROM workouts w
                   WHERE w.client_id = c.id AND w.status = 'published'
                     -- The client's today; a timezone Postgres doesn't know counts as Kyiv.
                     AND w.date >= (now() AT TIME ZONE COALESCE(
                           (SELECT tz.name FROM pg_timezone_names tz WHERE tz.name = c.timezone),
                           'Europe/Kyiv'))::date)
                   AS next_workout_on,
                  (SELECT count(*) FROM workouts w WHERE w.client_id = c.id AND w.status = 'draft')
                   AS "drafts!"
           FROM clients c
           WHERE c.id = $1 AND c.coach_id = $2"#,
        client_id,
        coach_id,
    )
    .fetch_optional(&state.db)
    .await?
    .map(|row| hydrate(state, row, Utc::now()))
    .ok_or(AppError::NotFound)
}
