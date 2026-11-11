//! Work a request starts but does not wait for, such as the bot's messages: the
//! reply goes out first, so a slow Telegram never holds up the app. Anything
//! run here must be safe to lose if the process stops; notifications are, as
//! their rows stay queued for the jobs to retry (see `notify`).

use std::future::Future;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Background {
    /// Runs on its own; the request answers straight away.
    #[default]
    Spawned,
    /// Finishes before the request answers, so a test sees what it did at once.
    Inline,
}

impl Background {
    pub async fn run<F>(self, task: F)
    where
        F: Future<Output = ()> + Send + 'static,
    {
        match self {
            Self::Spawned => {
                tokio::spawn(task);
            }
            Self::Inline => task.await,
        }
    }
}
