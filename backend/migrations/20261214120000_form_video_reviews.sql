-- Freeze-frame coach feedback attached to a client's technique video.
-- Replays on the client's next workout for the same exercise.

CREATE TABLE form_video_reviews (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    form_video_id UUID NOT NULL REFERENCES form_videos(id) ON DELETE CASCADE,
    coach_id UUID NOT NULL REFERENCES coaches(id),
    client_id UUID NOT NULL REFERENCES clients(id),
    exercise_id UUID NOT NULL REFERENCES exercises(id),
    timestamp_ms INT NOT NULL,
    strokes JSONB NOT NULL DEFAULT '[]'::jsonb,
    comment TEXT NOT NULL DEFAULT '',
    frame_path TEXT,
    audio_path TEXT,
    audio_duration_secs INT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX form_video_reviews_video_idx
    ON form_video_reviews (form_video_id, created_at DESC);

CREATE INDEX form_video_reviews_client_exercise_idx
    ON form_video_reviews (client_id, exercise_id, created_at DESC);
