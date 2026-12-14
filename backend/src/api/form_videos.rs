//! A client's own technique videos under an exercise of their workout.

use axum::{
    Json,
    body::Bytes,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header::CONTENT_TYPE},
};
use serde::Serialize;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    api::coach::exercises::UploadTicket,
    auth::{CurrentClient, CurrentCoach},
    error::{AppResult, ErrorBody},
    form_reviews::{self, AudioFile, FormVideoReview, NewFormVideoReview},
    form_videos,
    photos::PhotoFile,
    state::AppState,
    video::TUS_ENDPOINT,
};

#[derive(Serialize, ToSchema)]
pub struct FormVideoUpload {
    /// The new video; tell `/form-videos/{id}/uploaded` when the file is sent.
    pub id: Uuid,
    /// Send as the tus `title` metadata, so Bunny keeps this name.
    pub title: String,
    pub ticket: UploadTicket,
}

/// Starts uploading a video of how the client did this exercise: creates it on
/// Bunny and signs a tus upload straight from the phone. Up to three per
/// exercise in a workout.
#[utoipa::path(
    post,
    operation_id = "start_form_video",
    path = "/workout-exercises/{id}/videos",
    tag = "client",
    security(("bearer" = [])),
    params(("id" = Uuid, Path, description = "The exercise's ID in the workout")),
    responses(
        (status = 200, body = FormVideoUpload),
        (status = 401, body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 409, body = ErrorBody, description = "`too_many_videos`"),
        (status = 503, body = ErrorBody, description = "`client_videos_not_configured`"),
    )
)]
pub async fn start(
    State(state): State<AppState>,
    CurrentClient(client_id): CurrentClient,
    Path(workout_exercise_id): Path<Uuid>,
) -> AppResult<Json<FormVideoUpload>> {
    let (id, title, grant) = form_videos::start(&state, client_id, workout_exercise_id).await?;
    let library_id = form_videos::stream(&state)?.settings().library_id.clone();
    Ok(Json(FormVideoUpload {
        id,
        title,
        ticket: UploadTicket {
            endpoint: TUS_ENDPOINT.to_owned(),
            library_id,
            video_id: grant.video_id,
            expires_at: grant.expires_at,
            signature: grant.signature,
        },
    }))
}

/// The phone finished sending the file; Bunny encodes it next, then Dasha is told.
#[utoipa::path(
    post,
    operation_id = "finish_form_video",
    path = "/form-videos/{id}/uploaded",
    tag = "client",
    security(("bearer" = [])),
    params(("id" = Uuid, Path, description = "Form video id")),
    responses(
        (status = 204),
        (status = 401, body = ErrorBody),
        (status = 404, body = ErrorBody),
    )
)]
pub async fn finish(
    State(state): State<AppState>,
    CurrentClient(client_id): CurrentClient,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    form_videos::finish(&state, client_id, id).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The client deletes one of their videos, on Bunny too.
#[utoipa::path(
    delete,
    operation_id = "delete_form_video",
    path = "/form-videos/{id}",
    tag = "client",
    security(("bearer" = [])),
    params(("id" = Uuid, Path, description = "Form video id")),
    responses(
        (status = 204),
        (status = 401, body = ErrorBody),
        (status = 404, body = ErrorBody),
    )
)]
pub async fn delete(
    State(state): State<AppState>,
    CurrentClient(client_id): CurrentClient,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    form_videos::delete(&state, client_id, id).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Coach attaches a freeze-frame review (strokes, timestamp, comment) to a client's video.
#[utoipa::path(
    post,
    operation_id = "create_form_video_review",
    path = "/coach/form-videos/{id}/reviews",
    tag = "coach",
    security(("bearer" = [])),
    params(("id" = Uuid, Path, description = "Form video id")),
    request_body = NewFormVideoReview,
    responses(
        (status = 201, body = FormVideoReview),
        (status = 400, body = ErrorBody, description = "`invalid_review`"),
        (status = 401, body = ErrorBody),
        (status = 404, body = ErrorBody),
    )
)]
pub async fn create_review(
    State(state): State<AppState>,
    CurrentCoach(coach_id): CurrentCoach,
    Path(form_video_id): Path<Uuid>,
    Json(body): Json<NewFormVideoReview>,
) -> AppResult<(StatusCode, Json<FormVideoReview>)> {
    let review = form_reviews::create(&state, coach_id, form_video_id, body).await?;
    Ok((StatusCode::CREATED, Json(review)))
}

/// Uploads the captured still JPEG frame for a coach's form review.
#[utoipa::path(
    put,
    operation_id = "upload_form_review_frame",
    path = "/coach/form-video-reviews/{id}/frame",
    tag = "coach",
    security(("bearer" = [])),
    params(("id" = Uuid, Path, description = "Form video review id")),
    request_body(content = PhotoFile, content_type = "image/jpeg"),
    responses(
        (status = 200, body = FormVideoReview),
        (status = 400, body = ErrorBody, description = "`invalid_photo`"),
        (status = 401, body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 503, body = ErrorBody, description = "`photos_not_configured`"),
    )
)]
pub async fn upload_review_frame(
    State(state): State<AppState>,
    CurrentCoach(coach_id): CurrentCoach,
    Path(review_id): Path<Uuid>,
    jpeg: Bytes,
) -> AppResult<Json<FormVideoReview>> {
    let review = form_reviews::upload_frame(&state, coach_id, review_id, jpeg.to_vec()).await?;
    Ok(Json(review))
}

/// Uploads a short voice note for a coach's form review.
#[utoipa::path(
    put,
    operation_id = "upload_form_review_audio",
    path = "/coach/form-video-reviews/{id}/audio",
    tag = "coach",
    security(("bearer" = [])),
    params(("id" = Uuid, Path, description = "Form video review id")),
    request_body(content = AudioFile, content_type = "audio/mp4"),
    responses(
        (status = 200, body = FormVideoReview),
        (status = 400, body = ErrorBody, description = "`invalid_audio`"),
        (status = 401, body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 503, body = ErrorBody, description = "`photos_not_configured`"),
    )
)]
pub async fn upload_review_audio(
    State(state): State<AppState>,
    CurrentCoach(coach_id): CurrentCoach,
    Path(review_id): Path<Uuid>,
    headers: HeaderMap,
    audio: Bytes,
) -> AppResult<Json<FormVideoReview>> {
    let content_type = headers
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("audio/mp4");
    let review =
        form_reviews::upload_audio(&state, coach_id, review_id, audio.to_vec(), content_type)
            .await?;
    Ok(Json(review))
}

/// Deletes a coach's form video review and its stored frame/audio.
#[utoipa::path(
    delete,
    operation_id = "delete_form_video_review",
    path = "/coach/form-video-reviews/{id}",
    tag = "coach",
    security(("bearer" = [])),
    params(("id" = Uuid, Path, description = "Form video review id")),
    responses(
        (status = 204),
        (status = 401, body = ErrorBody),
        (status = 404, body = ErrorBody),
    )
)]
pub async fn delete_review(
    State(state): State<AppState>,
    CurrentCoach(coach_id): CurrentCoach,
    Path(review_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    form_reviews::delete(&state, coach_id, review_id).await?;
    Ok(StatusCode::NO_CONTENT)
}
