//! Ephemeral in-memory presence for active workouts ("Live Spotter").
//!
//! When a client opens a published workout or logs a set, we note their live
//! progress for ~15 minutes. If the coach happens to open their client list
//! during that window, they can send a single silent pulse that greets the
//! client right away or the moment they wake their phone.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

use chrono::{DateTime, Duration, Utc};
use serde::Serialize;
use utoipa::ToSchema;
use uuid::Uuid;

/// How long a client counts as actively training after their last interaction.
pub const ACTIVE_WINDOW: Duration = Duration::minutes(15);
/// Minimum wait between coach pulses to the same client, keeping each one rare.
pub const PULSE_COOLDOWN: Duration = Duration::minutes(15);
/// How long an unread pulse waits if the client's phone is locked in a pocket.
pub const PULSE_TTL: Duration = Duration::minutes(15);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct ActiveWorkout {
    pub workout_id: Uuid,
    pub title: String,
    pub done_sets: i64,
    pub total_sets: i64,
    /// True once the coach already sent a pulse within the cooldown window.
    pub pulsed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct SpotterPulse {
    pub sent_at: DateTime<Utc>,
}

#[derive(Clone, Default)]
pub struct Presence {
    inner: Arc<Mutex<PresenceInner>>,
}

#[derive(Default)]
struct PresenceInner {
    active: HashMap<Uuid, Session>,
    pending_pulses: HashMap<Uuid, DateTime<Utc>>,
    last_pulsed: HashMap<Uuid, DateTime<Utc>>,
}

struct Session {
    workout_id: Uuid,
    title: String,
    done_sets: i64,
    total_sets: i64,
    last_seen: DateTime<Utc>,
}

impl Presence {
    pub fn record_activity(
        &self,
        client_id: Uuid,
        workout_id: Uuid,
        title: String,
        done_sets: i64,
        total_sets: i64,
        now: DateTime<Utc>,
    ) {
        let mut guard = self.inner.lock().expect("lock is never poisoned");
        guard.active.insert(
            client_id,
            Session {
                workout_id,
                title,
                done_sets,
                total_sets,
                last_seen: now,
            },
        );
    }

    pub fn clear_activity(&self, client_id: Uuid, workout_id: Uuid) {
        let mut guard = self.inner.lock().expect("lock is never poisoned");
        if guard
            .active
            .get(&client_id)
            .is_some_and(|session| session.workout_id == workout_id)
        {
            guard.active.remove(&client_id);
        }
        guard.pending_pulses.remove(&client_id);
    }

    pub fn active_for(&self, client_id: Uuid, now: DateTime<Utc>) -> Option<ActiveWorkout> {
        let guard = self.inner.lock().expect("lock is never poisoned");
        let session = guard.active.get(&client_id)?;
        if now - session.last_seen > ACTIVE_WINDOW {
            return None;
        }
        let pulsed = guard
            .last_pulsed
            .get(&client_id)
            .is_some_and(|&at| now - at < PULSE_COOLDOWN);
        Some(ActiveWorkout {
            workout_id: session.workout_id,
            title: session.title.clone(),
            done_sets: session.done_sets,
            total_sets: session.total_sets,
            pulsed,
        })
    }

    /// Queues a pulse for an active client unless still within cooldown.
    /// Returns `true` if a new pulse was queued.
    pub fn send_pulse(&self, client_id: Uuid, now: DateTime<Utc>) -> bool {
        let mut guard = self.inner.lock().expect("lock is never poisoned");
        let Some(session) = guard.active.get(&client_id) else {
            return false;
        };
        if now - session.last_seen > ACTIVE_WINDOW {
            guard.active.remove(&client_id);
            return false;
        }
        if guard
            .last_pulsed
            .get(&client_id)
            .is_some_and(|&at| now - at < PULSE_COOLDOWN)
        {
            return false;
        }
        guard.last_pulsed.insert(client_id, now);
        guard.pending_pulses.insert(client_id, now);
        true
    }

    /// Pops any unread pulse waiting for `client_id`.
    pub fn take_pulse(&self, client_id: Uuid, now: DateTime<Utc>) -> Option<SpotterPulse> {
        let mut guard = self.inner.lock().expect("lock is never poisoned");
        let sent_at = guard.pending_pulses.remove(&client_id)?;
        if now - sent_at > PULSE_TTL {
            return None;
        }
        Some(SpotterPulse { sent_at })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_active_workout_and_expires_after_window() {
        let presence = Presence::default();
        let client = Uuid::new_v4();
        let workout = Uuid::new_v4();
        let t0 = Utc::now();

        presence.record_activity(client, workout, "Спина".into(), 2, 6, t0);
        let active = presence
            .active_for(client, t0 + Duration::minutes(10))
            .unwrap();
        assert_eq!(active.title, "Спина");
        assert_eq!((active.done_sets, active.total_sets), (2, 6));
        assert!(!active.pulsed);

        assert!(
            presence
                .active_for(client, t0 + Duration::minutes(16))
                .is_none()
        );
    }

    #[test]
    fn pulse_respects_cooldown_and_delivers_once() {
        let presence = Presence::default();
        let client = Uuid::new_v4();
        let workout = Uuid::new_v4();
        let t0 = Utc::now();

        assert!(!presence.send_pulse(client, t0));
        presence.record_activity(client, workout, "Ноги".into(), 1, 4, t0);

        assert!(presence.send_pulse(client, t0 + Duration::seconds(5)));
        assert!(!presence.send_pulse(client, t0 + Duration::minutes(5)));
        assert!(
            presence
                .active_for(client, t0 + Duration::minutes(5))
                .unwrap()
                .pulsed
        );

        let taken = presence
            .take_pulse(client, t0 + Duration::minutes(2))
            .unwrap();
        assert_eq!(taken.sent_at, t0 + Duration::seconds(5));
        assert!(
            presence
                .take_pulse(client, t0 + Duration::minutes(3))
                .is_none()
        );

        // After cooldown expires, coach can pulse again if client is still active.
        let t2 = t0 + Duration::minutes(16);
        presence.record_activity(client, workout, "Ноги".into(), 3, 4, t2);
        assert!(presence.send_pulse(client, t2));
    }

    #[test]
    fn finish_clears_presence_and_pending_pulse() {
        let presence = Presence::default();
        let client = Uuid::new_v4();
        let workout = Uuid::new_v4();
        let t0 = Utc::now();

        presence.record_activity(client, workout, "Спина".into(), 4, 4, t0);
        assert!(presence.send_pulse(client, t0));
        presence.clear_activity(client, workout);

        assert!(presence.active_for(client, t0).is_none());
        assert!(presence.take_pulse(client, t0).is_none());
    }
}
