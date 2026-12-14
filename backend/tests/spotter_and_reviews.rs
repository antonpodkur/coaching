//! Live Spotter presence/pulse and Freeze-Frame form video reviews.

mod common;

use axum::{
    body::Body,
    http::{Request, StatusCode, header},
};
use coaching_backend::{
    auth::{Role, jwt::MINI_APP_TOKEN_TTL},
    storage::{StorageClient, StorageSettings},
    video::{StreamClient, StreamSettings},
};
use common::{call, coach_token, seed_client, seed_coach, test_state};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use sqlx::PgPool;
use tower::ServiceExt;
use uuid::Uuid;

fn fake_storage() -> StorageClient {
    StorageClient::fake(StorageSettings {
        zone: "coaching-photos".into(),
        hostname: "storage.bunnycdn.com".into(),
        password: "secret".into(),
        cdn_hostname: "photos.b-cdn.net".into(),
        token_key: "token-key".into(),
    })
}

fn fake_client_videos() -> StreamClient {
    StreamClient::fake(StreamSettings {
        library_id: "54321".into(),
        api_key: "api-key".into(),
        read_only_api_key: Some("ro-key".into()),
        cdn_hostname: "vz-private.b-cdn.net".into(),
        token_key: Some("vid-token-key".into()),
    })
}

#[sqlx::test]
async fn live_spotter_tracks_active_workout_and_delivers_pulse(db: PgPool) {
    let coach_id = seed_coach(&db, 555_001).await;
    let other_coach_id = seed_coach(&db, 555_002).await;
    let client_id = seed_client(&db, coach_id, 777_001).await;

    let exercise_id: Uuid = sqlx::query_scalar(
        "INSERT INTO exercises (coach_id, name) VALUES ($1, 'Тяга') RETURNING id",
    )
    .bind(coach_id)
    .fetch_one(&db)
    .await
    .unwrap();
    let workout_id: Uuid = sqlx::query_scalar(
        "INSERT INTO workouts (coach_id, client_id, title, date, status, published_at)
         VALUES ($1, $2, 'Спина', '2026-12-14', 'published', now()) RETURNING id",
    )
    .bind(coach_id)
    .bind(client_id)
    .fetch_one(&db)
    .await
    .unwrap();
    let we_id: Uuid = sqlx::query_scalar(
        "INSERT INTO workout_exercises (workout_id, exercise_id, position)
         VALUES ($1, $2, 0) RETURNING id",
    )
    .bind(workout_id)
    .bind(exercise_id)
    .fetch_one(&db)
    .await
    .unwrap();
    let set_id: Uuid = sqlx::query_scalar(
        "INSERT INTO workout_sets (workout_exercise_id, position, target_kg, target_reps_min, target_reps_max)
         VALUES ($1, 0, 35, 10, 12) RETURNING id",
    )
    .bind(we_id)
    .fetch_one(&db)
    .await
    .unwrap();

    let state = test_state(db);
    let app = coaching_backend::router(state.clone());
    let coach = coach_token(&state, coach_id);
    let other_coach = coach_token(&state, other_coach_id);
    let client = state
        .jwt
        .issue(Role::Client, client_id, MINI_APP_TOKEN_TTL)
        .unwrap();

    // Before client opens workout: no active presence.
    let (status, list) = call(&app, "GET", "/coach/clients", Some(&coach), None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(list[0]["active_workout"].is_null());

    // Opening the workout marks the client active (0/1).
    let (status, _) = call(
        &app,
        "GET",
        &format!("/workouts/{workout_id}"),
        Some(&client),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (_, list) = call(&app, "GET", "/coach/clients", Some(&coach), None).await;
    assert_eq!(list[0]["active_workout"]["title"], "Спина");
    assert_eq!(list[0]["active_workout"]["done_sets"], 0);
    assert_eq!(list[0]["active_workout"]["total_sets"], 1);
    assert_eq!(list[0]["active_workout"]["pulsed"], false);

    // Logging a set updates done_sets to 1/1.
    let (status, _) = call(
        &app,
        "PUT",
        &format!("/sets/{set_id}/result"),
        Some(&client),
        Some(json!({
            "actual_kg": 35,
            "actual_reps": 12,
            "completed": true,
            "client_updated_at": "2026-12-14T12:00:00Z"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, list) = call(&app, "GET", "/coach/clients", Some(&coach), None).await;
    assert_eq!(list[0]["active_workout"]["done_sets"], 1);

    // Another coach cannot pulse this client.
    let (status, _) = call(
        &app,
        "POST",
        &format!("/coach/clients/{client_id}/pulse"),
        Some(&other_coach),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // The client's coach sends a pulse; client pops it once.
    let (status, _) = call(
        &app,
        "POST",
        &format!("/coach/clients/{client_id}/pulse"),
        Some(&coach),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, list) = call(&app, "GET", "/coach/clients", Some(&coach), None).await;
    assert_eq!(list[0]["active_workout"]["pulsed"], true);

    let (status, pulse) = call(&app, "GET", "/me/pulse", Some(&client), None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(pulse["sent_at"].is_string());
    let (_, second) = call(&app, "GET", "/me/pulse", Some(&client), None).await;
    assert!(second.is_null());

    // Finishing the workout clears active presence.
    let (status, _) = call(
        &app,
        "POST",
        &format!("/workouts/{workout_id}/finish"),
        Some(&client),
        Some(json!({ "effort": "ok", "comment": "", "duration_min": 40 })),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, list) = call(&app, "GET", "/coach/clients", Some(&coach), None).await;
    assert!(list[0]["active_workout"].is_null());
}

#[sqlx::test]
async fn form_video_review_attaches_media_and_replays_on_next_workout(db: PgPool) {
    let coach_id = seed_coach(&db, 555_010).await;
    let other_coach_id = seed_coach(&db, 555_011).await;
    let client_id = seed_client(&db, coach_id, 777_010).await;

    let exercise_id: Uuid = sqlx::query_scalar(
        "INSERT INTO exercises (coach_id, name) VALUES ($1, 'Присідання') RETURNING id",
    )
    .bind(coach_id)
    .fetch_one(&db)
    .await
    .unwrap();

    // Earlier workout with a ready form video.
    let w1: Uuid = sqlx::query_scalar(
        "INSERT INTO workouts (coach_id, client_id, title, date, status, published_at)
         VALUES ($1, $2, 'Ноги 1', '2026-12-07', 'done', now()) RETURNING id",
    )
    .bind(coach_id)
    .bind(client_id)
    .fetch_one(&db)
    .await
    .unwrap();
    let we1: Uuid = sqlx::query_scalar(
        "INSERT INTO workout_exercises (workout_id, exercise_id, position)
         VALUES ($1, $2, 0) RETURNING id",
    )
    .bind(w1)
    .bind(exercise_id)
    .fetch_one(&db)
    .await
    .unwrap();
    let video_id: Uuid = sqlx::query_scalar(
        "INSERT INTO form_videos (workout_exercise_id, client_id, video_uid, status, ready_at, length_secs)
         VALUES ($1, $2, 'bunny-vid-1', 'ready', now(), 18) RETURNING id",
    )
    .bind(we1)
    .bind(client_id)
    .fetch_one(&db)
    .await
    .unwrap();

    // Next week's workout containing the same exercise.
    let w2: Uuid = sqlx::query_scalar(
        "INSERT INTO workouts (coach_id, client_id, title, date, status, published_at)
         VALUES ($1, $2, 'Ноги 2', '2026-12-14', 'published', now()) RETURNING id",
    )
    .bind(coach_id)
    .bind(client_id)
    .fetch_one(&db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO workout_exercises (workout_id, exercise_id, position)
         VALUES ($1, $2, 0)",
    )
    .bind(w2)
    .bind(exercise_id)
    .execute(&db)
    .await
    .unwrap();

    let storage = fake_storage();
    let state = test_state(db)
        .with_storage(Some(storage.clone()))
        .with_client_videos(Some(fake_client_videos()));
    let app = coaching_backend::router(state.clone());
    let coach = coach_token(&state, coach_id);
    let other_coach = coach_token(&state, other_coach_id);
    let client = state
        .jwt
        .issue(Role::Client, client_id, MINI_APP_TOKEN_TTL)
        .unwrap();

    // Another coach is refused.
    let (status, _) = call(
        &app,
        "POST",
        &format!("/coach/form-videos/{video_id}/reviews"),
        Some(&other_coach),
        Some(json!({
            "timestamp_ms": 8200,
            "strokes": [[[0.2, 0.3], [0.4, 0.5]]],
            "comment": "Коліна назовні"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Coach creates review.
    let (status, review) = call(
        &app,
        "POST",
        &format!("/coach/form-videos/{video_id}/reviews"),
        Some(&coach),
        Some(json!({
            "timestamp_ms": 8200,
            "strokes": [[[0.2, 0.3], [0.4, 0.5]]],
            "comment": "Коліна назовні",
            "audio_duration_secs": 6
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let review_id = review["id"].as_str().unwrap();

    // Upload JPEG frame + M4A audio.
    let frame_req = Request::builder()
        .method("PUT")
        .uri(format!("/coach/form-video-reviews/{review_id}/frame"))
        .header(header::AUTHORIZATION, format!("Bearer {coach}"))
        .header(header::CONTENT_TYPE, "image/jpeg")
        .body(Body::from(vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]))
        .unwrap();
    let resp = app.clone().oneshot(frame_req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let updated: Value = serde_json::from_slice(&bytes).unwrap();
    assert!(updated["frame_url"].as_str().unwrap().contains("frame.jpg"));

    let audio_req = Request::builder()
        .method("PUT")
        .uri(format!("/coach/form-video-reviews/{review_id}/audio"))
        .header(header::AUTHORIZATION, format!("Bearer {coach}"))
        .header(header::CONTENT_TYPE, "audio/mp4")
        .body(Body::from(vec![0x00, 0x01, 0x02, 0x03]))
        .unwrap();
    let resp = app.clone().oneshot(audio_req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let updated: Value = serde_json::from_slice(&bytes).unwrap();
    assert!(updated["audio_url"].as_str().unwrap().contains("audio.m4a"));

    // Coach sees the review inside the workout report.
    let (status, results) = call(
        &app,
        "GET",
        &format!("/coach/workouts/{w1}/results"),
        Some(&coach),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        results["exercises"][0]["videos"][0]["reviews"][0]["comment"],
        "Коліна назовні"
    );

    // Client opens NEXT week's workout and automatically receives `last_review`.
    let (status, next_workout) =
        call(&app, "GET", &format!("/workouts/{w2}"), Some(&client), None).await;
    assert_eq!(status, StatusCode::OK);
    let last_review = &next_workout["exercises"][0]["last_review"];
    assert_eq!(last_review["comment"], "Коліна назовні");
    assert_eq!(last_review["timestamp_ms"], 8200);
    assert!(last_review["frame_url"].as_str().is_some());
    assert!(last_review["audio_url"].as_str().is_some());
    assert!(last_review["video_hls_url"].as_str().is_some());

    // Deleting the review removes it and cleans up Bunny Storage files.
    let (status, _) = call(
        &app,
        "DELETE",
        &format!("/coach/form-video-reviews/{review_id}"),
        Some(&coach),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(storage.fake_files().is_empty());
}
