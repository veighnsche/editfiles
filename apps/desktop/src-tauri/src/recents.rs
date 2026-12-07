use rusqlite::{params, Connection};
use serde::Serialize;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

pub struct AppState {
    pub db: std::sync::Mutex<Connection>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RecentDoc {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub pages: usize,
    pub opened_at: u64,
}

pub fn open_db(path: &Path) -> rusqlite::Result<Connection> {
    let connection = Connection::open(path)?;
    init_schema(&connection)?;
    Ok(connection)
}

pub fn open_memory_db() -> rusqlite::Result<Connection> {
    let connection = Connection::open_in_memory()?;
    init_schema(&connection)?;
    Ok(connection)
}

fn init_schema(connection: &Connection) -> rusqlite::Result<()> {
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS recents (
            path TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            size INTEGER NOT NULL,
            pages INTEGER NOT NULL,
            opened_at INTEGER NOT NULL
        );",
    )
}


pub fn record_meta(
    connection: &mut Connection,
    path: &str,
    name: &str,
    size: u64,
    pages: usize,
) -> rusqlite::Result<()> {
    let opened_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;

    connection.execute(
        "INSERT INTO recents (path, name, size, pages, opened_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(path) DO UPDATE SET
            name = excluded.name,
            size = excluded.size,
            pages = excluded.pages,
            opened_at = excluded.opened_at",
        params![
            path,
            name,
            size as i64,
            pages as i64,
            opened_at as i64
        ],
    )?;

    connection.execute(
        "DELETE FROM recents WHERE path NOT IN (
            SELECT path FROM recents ORDER BY opened_at DESC LIMIT 20
        )",
        [],
    )?;

    Ok(())
}

pub fn list(connection: &Connection) -> rusqlite::Result<Vec<RecentDoc>> {
    let mut statement = connection.prepare(
        "SELECT path, name, size, pages, opened_at
         FROM recents
         ORDER BY opened_at DESC
         LIMIT 20",
    )?;
    let rows = statement.query_map([], |row| {
        Ok(RecentDoc {
            path: row.get(0)?,
            name: row.get(1)?,
            size: row.get::<_, i64>(2)? as u64,
            pages: row.get::<_, i64>(3)? as usize,
            opened_at: row.get::<_, i64>(4)? as u64,
        })
    })?;

    rows.collect()
}

pub fn remove(connection: &Connection, path: &str) -> rusqlite::Result<()> {
    connection.execute("DELETE FROM recents WHERE path = ?1", params![path])?;
    Ok(())
}

pub fn clear(connection: &Connection) -> rusqlite::Result<()> {
    connection.execute("DELETE FROM recents", [])?;
    Ok(())
}

/// After a rename on disk: keep the entry and its date under the new path and name.
pub fn rename(connection: &Connection, from: &str, to: &str, name: &str) -> rusqlite::Result<()> {
    connection.execute("DELETE FROM recents WHERE path = ?1", params![to])?;
    connection.execute(
        "UPDATE recents SET path = ?2, name = ?3 WHERE path = ?1",
        params![from, to, name],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_and_updates_recents() {
        let mut connection = open_memory_db().expect("memory database");
        record_meta(&mut connection, "/tmp/fixture.pdf", "fixture.pdf", 1024, 3)
            .expect("record");
        let rows = list(&connection).expect("list");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].name, "fixture.pdf");
        assert_eq!(rows[0].pages, 3);

        record_meta(&mut connection, "/tmp/fixture.pdf", "renamed.pdf", 1024, 3)
            .expect("update");
        let rows = list(&connection).expect("list");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].name, "renamed.pdf");
    }

    #[test]
    fn keeps_only_twenty_recents() {
        let mut connection = open_memory_db().expect("memory database");
        for index in 0..24 {
            record_meta(
                &mut connection,
                &format!("/tmp/{index}.pdf"),
                &format!("{index}.pdf"),
                1024,
                3,
            )
            .expect("record");
        }
        assert_eq!(list(&connection).expect("list").len(), 20);
    }

    #[test]
    fn removes_renames_and_clears() {
        let mut connection = open_memory_db().expect("memory database");
        record_meta(&mut connection, "/tmp/a.pdf", "a.pdf", 1, 1).expect("record");
        record_meta(&mut connection, "/tmp/b.pdf", "b.pdf", 1, 1).expect("record");
        rename(&connection, "/tmp/a.pdf", "/tmp/c.pdf", "c.pdf").expect("rename");
        let names: Vec<String> = list(&connection).expect("list").into_iter().map(|row| row.name).collect();
        assert!(names.contains(&"c.pdf".to_string()) && !names.contains(&"a.pdf".to_string()));
        remove(&connection, "/tmp/b.pdf").expect("remove");
        assert_eq!(list(&connection).expect("list").len(), 1);
        clear(&connection).expect("clear");
        assert!(list(&connection).expect("list").is_empty());
    }
}
