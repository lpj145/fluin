//! SQLite storage. Each project is one JSON document plus a revision counter.
//!
//! Writes are single conditional statements (`WHERE revision = ?`, `ON CONFLICT DO NOTHING`),
//! so concurrent writers can never silently overwrite each other and no explicit transactions
//! are needed.

use std::str::FromStr;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions};
use sqlx::{Row, SqlitePool};

#[derive(Clone)]
pub struct Db {
    pool: SqlitePool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummary {
    pub id: String,
    pub name: String,
    pub revision: i64,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRecord {
    pub revision: i64,
    pub updated_at: String,
    pub project: Value,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WriteResult {
    pub revision: i64,
    pub updated_at: String,
}

/// Outcome of a conditional write.
#[derive(Debug)]
pub enum WriteOutcome {
    Written(WriteResult),
    /// The stored revision differs from the one the client based its change on.
    /// Carries the current server copy (`None` when the project no longer exists).
    Conflict(Option<ProjectRecord>),
}

impl Db {
    /// Opens (creating if needed) the database at `url`, e.g. `sqlite://fluin.db`,
    /// and runs pending migrations.
    pub async fn connect(url: &str) -> Result<Self, sqlx::Error> {
        let options = SqliteConnectOptions::from_str(url)?
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal)
            .busy_timeout(Duration::from_secs(5));
        let pool = SqlitePoolOptions::new()
            .max_connections(8)
            .connect_with(options)
            .await?;
        Self::migrate(pool).await
    }

    /// A private in-memory database (used by tests).
    pub async fn in_memory() -> Result<Self, sqlx::Error> {
        let options = SqliteConnectOptions::from_str("sqlite::memory:")?;
        // Every connection to :memory: is a separate database, so keep exactly one alive.
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .min_connections(1)
            .idle_timeout(None)
            .max_lifetime(None)
            .connect_with(options)
            .await?;
        Self::migrate(pool).await
    }

    async fn migrate(pool: SqlitePool) -> Result<Self, sqlx::Error> {
        sqlx::migrate!("./migrations").run(&pool).await?;
        Ok(Self { pool })
    }

    pub async fn list_projects(&self) -> Result<Vec<ProjectSummary>, sqlx::Error> {
        let rows = sqlx::query(
            "SELECT id, name, revision, updated_at FROM projects ORDER BY updated_at DESC",
        )
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(|r| {
                Ok(ProjectSummary {
                    id: r.try_get("id")?,
                    name: r.try_get("name")?,
                    revision: r.try_get("revision")?,
                    updated_at: r.try_get("updated_at")?,
                })
            })
            .collect()
    }

    pub async fn get_project(&self, id: &str) -> Result<Option<ProjectRecord>, sqlx::Error> {
        let row = sqlx::query("SELECT revision, updated_at, data FROM projects WHERE id = ?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?;
        let Some(row) = row else { return Ok(None) };
        let data: String = row.try_get("data")?;
        let project = serde_json::from_str(&data).map_err(|e| sqlx::Error::Decode(Box::new(e)))?;
        Ok(Some(ProjectRecord {
            revision: row.try_get("revision")?,
            updated_at: row.try_get("updated_at")?,
            project,
        }))
    }

    /// Creates the project when `base_revision` is `None`, otherwise updates it only if the
    /// stored revision still equals `base_revision`.
    pub async fn put_project(
        &self,
        id: &str,
        name: &str,
        project: &Value,
        base_revision: Option<i64>,
    ) -> Result<WriteOutcome, sqlx::Error> {
        let data = project.to_string();

        let written = match base_revision {
            None => {
                sqlx::query(
                    "INSERT INTO projects (id, name, revision, data, created_at, updated_at) \
                     VALUES (?, ?, 1, ?, \
                             strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), \
                             strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) \
                     ON CONFLICT(id) DO NOTHING \
                     RETURNING revision, updated_at",
                )
                .bind(id)
                .bind(name)
                .bind(&data)
                .fetch_optional(&self.pool)
                .await?
            }
            Some(base) => {
                sqlx::query(
                    "UPDATE projects \
                     SET name = ?, data = ?, revision = revision + 1, \
                         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') \
                     WHERE id = ? AND revision = ? \
                     RETURNING revision, updated_at",
                )
                .bind(name)
                .bind(&data)
                .bind(id)
                .bind(base)
                .fetch_optional(&self.pool)
                .await?
            }
        };

        match written {
            Some(row) => Ok(WriteOutcome::Written(WriteResult {
                revision: row.try_get("revision")?,
                updated_at: row.try_get("updated_at")?,
            })),
            None => Ok(WriteOutcome::Conflict(self.get_project(id).await?)),
        }
    }

    /// Deletes the project. With `base_revision`, only deletes if it is still at that revision;
    /// otherwise returns the current copy. Deleting a missing project succeeds (idempotent).
    pub async fn delete_project(
        &self,
        id: &str,
        base_revision: Option<i64>,
    ) -> Result<Result<(), ProjectRecord>, sqlx::Error> {
        let affected = match base_revision {
            None => sqlx::query("DELETE FROM projects WHERE id = ?")
                .bind(id)
                .execute(&self.pool)
                .await?
                .rows_affected(),
            Some(base) => sqlx::query("DELETE FROM projects WHERE id = ? AND revision = ?")
                .bind(id)
                .bind(base)
                .execute(&self.pool)
                .await?
                .rows_affected(),
        };
        // Nothing deleted under a revision check: either it is already gone (fine) or it changed.
        if affected == 0
            && base_revision.is_some()
            && let Some(current) = self.get_project(id).await?
        {
            return Ok(Err(current));
        }
        Ok(Ok(()))
    }
}
