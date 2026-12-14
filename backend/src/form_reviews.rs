//! Freeze-frame coach reviews on clients' technique videos: normalized SVG
//! strokes over a paused frame, optional still JPEG, optional short voice clip,
//! and optional caption. Shown on the report and surfaced automatically the
//! next time the client trains the same exercise.

use std::collections::HashMap;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    cdn_token,
    error::{AppError, AppResult},
    photos,
    state::AppState,
};

pub const MAX_AUDIO_BYTES: usize = 2 * 1024 * 1024;
const MAX_STROKES: usize = 40;
const MAX_POINTS_PER_STROKE: usize = 400;
const MAX_COMMENT_CHARS: usize = 500;
const MAX_AUDIO_SECS: i32 = 60;

#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct FormVideoReview {
    pub id: Uuid,
    pub form_video_id: Uuid,
    pub timestamp_ms: i32,
    /// Normalized `0..1` polylines drawn over the video frame.
    pub strokes: Vec<Vec<[f64; 2]>>,
    pub comment: String,
    /// Signed still frame captured at `timestamp_ms`, when stored.
    pub frame_url: Option<String>,
    /// Signed voice note, when recorded.
    pub audio_url: Option<String>,
    pub audio_duration_secs: Option<i32>,
    /// Signed HLS link of the underlying client video, to jump into motion.
    pub video_hls_url: Option<String>,
    pub video_thumbnail_url: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Deserialize, ToSchema)]
pub struct NewFormVideoReview {
    pub timestamp_ms: i32,
    #[serde(default)]
    pub strokes: Vec<Vec<[f64; 2]>>,
    #[serde(default)]
    pub comment: String,
    pub audio_duration_secs: Option<i32>,
}

/// Raw audio bytes for OpenAPI schema generation.
#[derive(ToSchema)]
#[schema(value_type = String, format = Binary)]
#[allow(dead_code)]
pub struct AudioFile(Vec<u8>);

struct ReviewRow {
    id: Uuid,
    form_video_id: Uuid,
    client_id: Uuid,
    video_uid: String,
    video_ready: bool,
    timestamp_ms: i32,
    strokes: serde_json::Value,
    comment: String,
    frame_path: Option<String>,
    audio_path: Option<String>,
    audio_duration_secs: Option<i32>,
    created_at: DateTime<Utc>,
}

fn hydrate(state: &AppState, row: ReviewRow, expires: i64) -> FormVideoReview {
    let dir = format!("clients/{}/reviews/{}/", row.client_id, row.id);
    let frame_url = row
        .frame_path
        .as_deref()
        .zip(state.storage.as_ref())
        .map(|(path, storage)| storage.signed_url(&dir, path, expires));
    let audio_url = row
        .audio_path
        .as_deref()
        .zip(state.storage.as_ref())
        .map(|(path, storage)| storage.signed_url(&dir, path, expires));
    let video_links = state
        .client_videos
        .as_ref()
        .filter(|_| row.video_ready)
        .map(|stream| {
            (
                stream.signed_url(&row.video_uid, "playlist.m3u8", expires),
                stream.signed_url(&row.video_uid, "thumbnail.jpg", expires),
            )
        });
    let strokes = serde_json::from_value(row.strokes).unwrap_or_default();
    FormVideoReview {
        id: row.id,
        form_video_id: row.form_video_id,
        timestamp_ms: row.timestamp_ms,
        strokes,
        comment: row.comment,
        frame_url,
        audio_url,
        audio_duration_secs: row.audio_duration_secs,
        video_hls_url: video_links.as_ref().map(|(hls, _)| hls.clone()),
        video_thumbnail_url: video_links.map(|(_, thumb)| thumb),
        created_at: row.created_at,
    }
}

fn validate_review(body: &NewFormVideoReview) -> AppResult<(&str, serde_json::Value)> {
    if body.timestamp_ms < 0 || body.timestamp_ms > 10 * 60 * 1000 {
        return Err(AppError::BadRequest("invalid_review"));
    }
    if body.strokes.len() > MAX_STROKES {
        return Err(AppError::BadRequest("invalid_review"));
    }
    for stroke in &body.strokes {
        if stroke.is_empty() || stroke.len() > MAX_POINTS_PER_STROKE {
            return Err(AppError::BadRequest("invalid_review"));
        }
        for &[x, y] in stroke {
            if !x.is_finite()
                || !y.is_finite()
                || !(0.0..=1.0).contains(&x)
                || !(0.0..=1.0).contains(&y)
            {
                return Err(AppError::BadRequest("invalid_review"));
            }
        }
    }
    if let Some(secs) = body.audio_duration_secs
        && !(1..=MAX_AUDIO_SECS).contains(&secs)
    {
        return Err(AppError::BadRequest("invalid_review"));
    }
    let comment = body.comment.trim();
    if comment.chars().count() > MAX_COMMENT_CHARS {
        return Err(AppError::BadRequest("invalid_review"));
    }
    if body.strokes.is_empty() && comment.is_empty() && body.audio_duration_secs.is_none() {
        return Err(AppError::BadRequest("invalid_review"));
    }
    let strokes_json =
        serde_json::to_value(&body.strokes).map_err(|_| AppError::BadRequest("invalid_review"))?;
    Ok((comment, strokes_json))
}

fn audio_extension(content_type: &str) -> AppResult<(&'static str, &'static str)> {
    let base = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    match base.as_str() {
        "audio/mp4" | "audio/x-m4a" | "audio/m4a" => Ok(("m4a", "audio/mp4")),
        "audio/webm" => Ok(("webm", "audio/webm")),
        "audio/ogg" => Ok(("ogg", "audio/ogg")),
        "audio/mpeg" => Ok(("mp3", "audio/mpeg")),
        _ => Err(AppError::BadRequest("invalid_audio")),
    }
}

pub async fn create(
    state: &AppState,
    coach_id: Uuid,
    form_video_id: Uuid,
    body: NewFormVideoReview,
) -> AppResult<FormVideoReview> {
    let (comment, strokes_json) = validate_review(&body)?;
    let target = sqlx::query!(
        r#"SELECT v.client_id, we.exercise_id, v.video_uid, v.status = 'ready' AS "video_ready!"
           FROM form_videos v
           JOIN workout_exercises we ON we.id = v.workout_exercise_id
           JOIN clients c ON c.id = v.client_id
           WHERE v.id = $1 AND c.coach_id = $2"#,
        form_video_id,
        coach_id,
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    let row = sqlx::query!(
        r#"INSERT INTO form_video_reviews
               (form_video_id, coach_id, client_id, exercise_id, timestamp_ms, strokes, comment, audio_duration_secs)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING id, created_at"#,
        form_video_id,
        coach_id,
        target.client_id,
        target.exercise_id,
        body.timestamp_ms,
        strokes_json,
        comment,
        body.audio_duration_secs,
    )
    .fetch_one(&state.db)
    .await?;

    let expires = cdn_token::link_expiry(Utc::now());
    Ok(hydrate(
        state,
        ReviewRow {
            id: row.id,
            form_video_id,
            client_id: target.client_id,
            video_uid: target.video_uid,
            video_ready: target.video_ready,
            timestamp_ms: body.timestamp_ms,
            strokes: strokes_json,
            comment: comment.to_owned(),
            frame_path: None,
            audio_path: None,
            audio_duration_secs: body.audio_duration_secs,
            created_at: row.created_at,
        },
        expires,
    ))
}

pub async fn upload_frame(
    state: &AppState,
    coach_id: Uuid,
    review_id: Uuid,
    jpeg: Vec<u8>,
) -> AppResult<FormVideoReview> {
    photos::check(&jpeg)?;
    let storage = photos::storage(state)?;
    let current = sqlx::query!(
        "SELECT client_id, frame_path FROM form_video_reviews WHERE id = $1 AND coach_id = $2",
        review_id,
        coach_id,
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    let path = format!(
        "clients/{}/reviews/{}/frame.jpg",
        current.client_id, review_id
    );
    storage.put(&path, jpeg, "image/jpeg").await?;
    sqlx::query!(
        "UPDATE form_video_reviews SET frame_path = $2 WHERE id = $1",
        review_id,
        path,
    )
    .execute(&state.db)
    .await?;

    if let Some(old) = current.frame_path
        && old != path
        && let Err(err) = storage.delete(&old).await
    {
        tracing::warn!(error = ?err, "could not delete replaced review frame on Bunny");
    }

    fetch_one(state, coach_id, review_id).await
}

pub async fn upload_audio(
    state: &AppState,
    coach_id: Uuid,
    review_id: Uuid,
    bytes: Vec<u8>,
    content_type: &str,
) -> AppResult<FormVideoReview> {
    if bytes.is_empty() || bytes.len() > MAX_AUDIO_BYTES {
        return Err(AppError::BadRequest("invalid_audio"));
    }
    let (ext, mime) = audio_extension(content_type)?;
    let storage = photos::storage(state)?;
    let current = sqlx::query!(
        "SELECT client_id, audio_path FROM form_video_reviews WHERE id = $1 AND coach_id = $2",
        review_id,
        coach_id,
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    let path = format!(
        "clients/{}/reviews/{}/audio.{ext}",
        current.client_id, review_id
    );
    storage.put(&path, bytes, mime).await?;
    sqlx::query!(
        "UPDATE form_video_reviews SET audio_path = $2 WHERE id = $1",
        review_id,
        path,
    )
    .execute(&state.db)
    .await?;

    if let Some(old) = current.audio_path
        && old != path
        && let Err(err) = storage.delete(&old).await
    {
        tracing::warn!(error = ?err, "could not delete replaced review audio on Bunny");
    }

    fetch_one(state, coach_id, review_id).await
}

pub async fn delete(state: &AppState, coach_id: Uuid, review_id: Uuid) -> AppResult<()> {
    let deleted = sqlx::query!(
        "DELETE FROM form_video_reviews WHERE id = $1 AND coach_id = $2
         RETURNING frame_path, audio_path",
        review_id,
        coach_id,
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    if let Some(storage) = state.storage.as_ref() {
        for path in [deleted.frame_path, deleted.audio_path]
            .into_iter()
            .flatten()
        {
            if let Err(err) = storage.delete(&path).await {
                tracing::warn!(error = ?err, "could not delete review media on Bunny");
            }
        }
    }
    Ok(())
}

/// Removes Bunny Storage media for any reviews attached to a deleted form video.
pub async fn cleanup_for_video(state: &AppState, form_video_id: Uuid) {
    let Some(storage) = state.storage.as_ref() else {
        return;
    };
    let rows = match sqlx::query!(
        "SELECT frame_path, audio_path FROM form_video_reviews WHERE form_video_id = $1",
        form_video_id,
    )
    .fetch_all(&state.db)
    .await
    {
        Ok(rows) => rows,
        Err(err) => {
            tracing::warn!(error = ?err, "could not look up review media before video delete");
            return;
        }
    };
    for row in rows {
        for path in [row.frame_path, row.audio_path].into_iter().flatten() {
            if let Err(err) = storage.delete(&path).await {
                tracing::warn!(error = ?err, "could not delete review media on Bunny");
            }
        }
    }
}

async fn fetch_one(
    state: &AppState,
    coach_id: Uuid,
    review_id: Uuid,
) -> AppResult<FormVideoReview> {
    let row = sqlx::query_as!(
        ReviewRow,
        r#"SELECT r.id, r.form_video_id, r.client_id, v.video_uid,
                  v.status = 'ready' AS "video_ready!",
                  r.timestamp_ms, r.strokes, r.comment,
                  r.frame_path, r.audio_path, r.audio_duration_secs, r.created_at
           FROM form_video_reviews r
           JOIN form_videos v ON v.id = r.form_video_id
           WHERE r.id = $1 AND r.coach_id = $2"#,
        review_id,
        coach_id,
    )
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    Ok(hydrate(state, row, cdn_token::link_expiry(Utc::now())))
}

/// Reviews grouped by `form_video_id`, newest first.
pub async fn for_videos(
    state: &AppState,
    video_ids: &[Uuid],
) -> sqlx::Result<HashMap<Uuid, Vec<FormVideoReview>>> {
    if video_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = sqlx::query_as!(
        ReviewRow,
        r#"SELECT r.id, r.form_video_id, r.client_id, v.video_uid,
                  v.status = 'ready' AS "video_ready!",
                  r.timestamp_ms, r.strokes, r.comment,
                  r.frame_path, r.audio_path, r.audio_duration_secs, r.created_at
           FROM form_video_reviews r
           JOIN form_videos v ON v.id = r.form_video_id
           WHERE r.form_video_id = ANY($1)
           ORDER BY r.created_at DESC"#,
        video_ids,
    )
    .fetch_all(&state.db)
    .await?;

    let expires = cdn_token::link_expiry(Utc::now());
    let mut by_video: HashMap<Uuid, Vec<FormVideoReview>> = HashMap::new();
    for row in rows {
        let video_id = row.form_video_id;
        by_video
            .entry(video_id)
            .or_default()
            .push(hydrate(state, row, expires));
    }
    Ok(by_video)
}

/// Latest coach review from an earlier workout for each exercise in the client's workout.
pub async fn latest_for_exercises(
    state: &AppState,
    client_id: Uuid,
    workout_id: Uuid,
    exercise_ids: &[Uuid],
) -> sqlx::Result<HashMap<Uuid, FormVideoReview>> {
    if exercise_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = sqlx::query!(
        r#"SELECT DISTINCT ON (r.exercise_id)
                  r.exercise_id, r.id, r.form_video_id, r.client_id, v.video_uid,
                  v.status = 'ready' AS "video_ready!",
                  r.timestamp_ms, r.strokes, r.comment,
                  r.frame_path, r.audio_path, r.audio_duration_secs, r.created_at
           FROM form_video_reviews r
           JOIN form_videos v ON v.id = r.form_video_id
           JOIN workout_exercises we ON we.id = v.workout_exercise_id
           WHERE r.client_id = $1 AND we.workout_id <> $2 AND r.exercise_id = ANY($3)
           ORDER BY r.exercise_id, r.created_at DESC"#,
        client_id,
        workout_id,
        exercise_ids,
    )
    .fetch_all(&state.db)
    .await?;

    let expires = cdn_token::link_expiry(Utc::now());
    let mut by_exercise: HashMap<Uuid, FormVideoReview> = HashMap::new();
    for row in rows {
        let exercise_id = row.exercise_id;
        by_exercise.insert(
            exercise_id,
            hydrate(
                state,
                ReviewRow {
                    id: row.id,
                    form_video_id: row.form_video_id,
                    client_id: row.client_id,
                    video_uid: row.video_uid,
                    video_ready: row.video_ready,
                    timestamp_ms: row.timestamp_ms,
                    strokes: row.strokes,
                    comment: row.comment,
                    frame_path: row.frame_path,
                    audio_path: row.audio_path,
                    audio_duration_secs: row.audio_duration_secs,
                    created_at: row.created_at,
                },
                expires,
            ),
        );
    }
    Ok(by_exercise)
}
