//! Large text sessions (docs/LARGE_FILES_PLAN.md 3.4 and Phase 3B).
//!
//! A file opened for reading gets one session: a sparse `LineIndex` built from 4 MB chunks,
//! the encoding detected from the first 64 KB, and the file's path. A page of lines is a
//! positioned read from the nearest sparse offset, so memory stays flat whatever the file
//! size. Search streams the file in chunks as a job with progress and Cancel.
//!
//! The commands are registered in `lib.rs`; this module owns the sessions.

use crate::files::canonical_file;
use crate::jobs::{Job, JobEvent};
use crate::limits;
use editfiles_core_text::encoding::{uses_crlf, TextEncoding};
use editfiles_core_text::index::{encoding_for, IndexEncoding, LineIndex};
use serde::Serialize;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::ipc::Channel;
use tauri::AppHandle;

/// How much of the file the line index reads at a time.
const CHUNK: usize = 4 * 1024 * 1024;
/// How much of the start is read to detect the encoding and line endings.
const HEAD_BYTES: u64 = 64 * 1024;
/// Lines longer than this many characters are cut for the view.
const MAX_LINE_CHARS: usize = 10_000;
/// Enough bytes to hold `MAX_LINE_CHARS` in UTF-8 or UTF-16.
const LINE_BYTE_CAP: usize = 64 * 1024;
/// A single search never returns more than this many hits.
const MAX_HITS: usize = 1000;
/// A partial line larger than this is searched and its start dropped, so one enormous line
/// cannot hold the whole file in memory.
const MAX_SEARCH_CARRY: usize = 4 * 1024 * 1024;
const PREVIEW_CHARS: usize = 300;
/// Sessions are dropped after this long without a read.
const SESSION_MAX_AGE: Duration = Duration::from_secs(30 * 60);
const MAX_SESSIONS: usize = 8;

struct TextSession {
    path: PathBuf,
    index: LineIndex,
    encoding: IndexEncoding,
    touched: Instant,
}

static SESSIONS: OnceLock<Mutex<HashMap<String, TextSession>>> = OnceLock::new();

fn sessions() -> &'static Mutex<HashMap<String, TextSession>> {
    SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn session_state_error() -> String {
    "The text sessions are unavailable.".into()
}

fn missing_session() -> String {
    "This file is no longer open for reading.".into()
}

fn new_session_id() -> String {
    static SEQUENCE: AtomicU64 = AtomicU64::new(0);
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!(
        "text-{}-{stamp}-{}",
        std::process::id(),
        SEQUENCE.fetch_add(1, Ordering::Relaxed)
    )
}

/// Drop sessions that are old, and any earlier session for the same file.
fn prune_sessions(map: &mut HashMap<String, TextSession>, path: &Path) {
    map.retain(|_, session| session.touched.elapsed() < SESSION_MAX_AGE && session.path != path);
    while map.len() >= MAX_SESSIONS {
        let Some(oldest) = map
            .iter()
            .min_by_key(|(_, session)| session.touched)
            .map(|(id, _)| id.clone())
        else {
            break;
        };
        map.remove(&oldest);
    }
}

/// The inserted session, with the info the window needs to describe the file.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextOpenInfo {
    pub session: String,
    pub bytes: u64,
    pub lines: u64,
    pub encoding: String,
    pub line_ending: &'static str,
    pub read_only: bool,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct TextHit {
    /// 0-based line number.
    pub line: u64,
    pub preview: String,
}

// ---------- reading ----------

/// A UTF-8 first sample that may end inside a multi-byte character is cut back to the last
/// complete character, so encoding detection does not mistake a UTF-8 file for a legacy one.
fn detection_sample(head: &[u8]) -> &[u8] {
    match std::str::from_utf8(head) {
        Ok(_) => head,
        Err(error) if error.error_len().is_none() => &head[..error.valid_up_to()],
        Err(_) => head,
    }
}

fn read_head(file: &File, total: u64) -> io::Result<Vec<u8>> {
    let want = total.min(HEAD_BYTES) as usize;
    let mut head = vec![0u8; want];
    let mut done = 0usize;
    while done < want {
        let read = read_at(file, &mut head[done..], done as u64)?;
        if read == 0 {
            break;
        }
        done += read;
    }
    head.truncate(done);
    Ok(head)
}

/// The file length now, which may differ from the index if the file changed after opening.
fn current_len(path: &Path, fallback: u64) -> u64 {
    fs::metadata(path).map(|meta| meta.len()).unwrap_or(fallback)
}

/// Build a `LineIndex` over `path`, reading `CHUNK` bytes at a time and starting after the
/// byte-order mark so every offset is a file offset.
fn build_index(path: &Path, job: Option<&Job>) -> Result<(LineIndex, IndexEncoding, Vec<u8>, u64), String> {
    let file = File::open(path).map_err(|_| "This file could not be read.".to_string())?;
    let total = file
        .metadata()
        .map_err(|_| "This file could not be read.".to_string())?
        .len();
    if let Some(job) = job {
        job.started(Some(total));
    }
    let head = read_head(&file, total).map_err(|_| "This file could not be read.".to_string())?;
    let encoding = encoding_for(detection_sample(&head));

    let mut index = LineIndex::new(encoding);
    let mut buffer = vec![0u8; CHUNK];
    let mut position = encoding.bom as u64;
    while position < total {
        if let Some(job) = job {
            job.check()?;
        }
        let want = ((total - position) as usize).min(CHUNK);
        let read = read_at(&file, &mut buffer[..want], position).map_err(|_| "This file could not be read.".to_string())?;
        if read == 0 {
            break;
        }
        index.push(&buffer[..read]);
        position += read as u64;
        if let Some(job) = job {
            job.progress(
                position,
                Some(total),
                format!("Indexing… {} lines", group_digits(index.line_count())),
            );
        }
    }
    index.finish();
    Ok((index, encoding, head, total))
}

/// The name the status bar shows for an encoding.
fn encoding_name(encoding: TextEncoding) -> String {
    match encoding {
        TextEncoding::Utf8 { bom: false } => "UTF-8".into(),
        TextEncoding::Utf8 { bom: true } => "UTF-8 with BOM".into(),
        TextEncoding::Utf16 { little_endian: true } => "UTF-16 LE".into(),
        TextEncoding::Utf16 { little_endian: false } => "UTF-16 BE".into(),
        TextEncoding::Legacy(encoding) => encoding.name().to_string(),
    }
}

fn encoding_rs_for(encoding: TextEncoding) -> &'static encoding_rs::Encoding {
    match encoding {
        TextEncoding::Utf8 { .. } => encoding_rs::UTF_8,
        TextEncoding::Utf16 { little_endian: true } => encoding_rs::UTF_16LE,
        TextEncoding::Utf16 { little_endian: false } => encoding_rs::UTF_16BE,
        TextEncoding::Legacy(encoding) => encoding,
    }
}

/// "CRLF" when most line breaks are CRLF. UTF-16 needs its own pass because the two bytes
/// of a CRLF are not adjacent in the file.
pub(crate) fn line_ending_of(head: &[u8], encoding: TextEncoding) -> &'static str {
    match encoding {
        TextEncoding::Utf16 { little_endian } => {
            let skip = usize::from(head.starts_with(&[0xFF, 0xFE]) || head.starts_with(&[0xFE, 0xFF])) * 2;
            let units: Vec<u16> = head[skip.min(head.len())..]
                .chunks_exact(2)
                .map(|pair| {
                    if little_endian {
                        u16::from_le_bytes([pair[0], pair[1]])
                    } else {
                        u16::from_be_bytes([pair[0], pair[1]])
                    }
                })
                .collect();
            let line_feeds = units.iter().filter(|unit| **unit == 0x000A).count();
            let crlf = units
                .windows(2)
                .filter(|pair| pair[0] == 0x000D && pair[1] == 0x000A)
                .count();
            if crlf > 0 && crlf * 2 >= line_feeds {
                "CRLF"
            } else {
                "LF"
            }
        }
        _ => {
            if uses_crlf(head) {
                "CRLF"
            } else {
                "LF"
            }
        }
    }
}

/// Read from a fixed file offset without moving a shared file pointer.
#[cfg(unix)]
fn read_at(file: &File, buffer: &mut [u8], offset: u64) -> io::Result<usize> {
    use std::os::unix::fs::FileExt;
    file.read_at(buffer, offset)
}

#[cfg(not(unix))]
fn read_at(file: &File, buffer: &mut [u8], offset: u64) -> io::Result<usize> {
    use std::io::{Read, Seek, SeekFrom};
    let mut handle = file.try_clone()?;
    handle.seek(SeekFrom::Start(offset))?;
    handle.read(buffer)
}

/// A windowed reader over a file, filled from `offset` with positioned reads.
struct ChunkReader {
    file: File,
    offset: u64,
    len: u64,
    buffer: Vec<u8>,
    start: usize,
    end: usize,
}

impl ChunkReader {
    fn new(file: File, offset: u64, len: u64) -> Self {
        Self {
            file,
            offset: offset.min(len),
            len,
            buffer: vec![0u8; 64 * 1024],
            start: 0,
            end: 0,
        }
    }

    fn fill(&mut self) -> io::Result<bool> {
        if self.start < self.end {
            return Ok(true);
        }
        if self.offset >= self.len {
            return Ok(false);
        }
        let want = ((self.len - self.offset) as usize).min(self.buffer.len());
        let read = read_at(&self.file, &mut self.buffer[..want], self.offset)?;
        if read == 0 {
            return Ok(false);
        }
        self.offset += read as u64;
        self.start = 0;
        self.end = read;
        Ok(true)
    }

    fn next_byte(&mut self) -> io::Result<Option<u8>> {
        if !self.fill()? {
            return Ok(None);
        }
        let byte = self.buffer[self.start];
        self.start += 1;
        Ok(Some(byte))
    }
}

/// Cut a line for the view: strip the CR, cap its characters, and mark that it went on.
fn finish_line(mut text: String, truncated: bool) -> String {
    if text.ends_with('\r') {
        text.pop();
    }
    let mut cut = false;
    if let Some((index, _)) = text.char_indices().nth(MAX_LINE_CHARS) {
        text.truncate(index);
        cut = true;
    }
    if cut || truncated {
        text.push('…');
    }
    text
}

/// The next line, without its ending. `None` at the end of the file.
fn next_line(reader: &mut ChunkReader, encoding: TextEncoding) -> io::Result<Option<String>> {
    let mut raw = Vec::new();
    let mut truncated = false;
    let mut saw = false;
    match encoding {
        TextEncoding::Utf16 { little_endian } => {
            loop {
                let Some(first) = reader.next_byte()? else {
                    break;
                };
                let Some(second) = reader.next_byte()? else {
                    break;
                };
                saw = true;
                let unit = if little_endian {
                    u16::from_le_bytes([first, second])
                } else {
                    u16::from_be_bytes([first, second])
                };
                if unit == 0x000A {
                    break;
                }
                if !truncated {
                    if raw.len() + 2 <= LINE_BYTE_CAP {
                        raw.push(first);
                        raw.push(second);
                    } else {
                        truncated = true;
                    }
                }
            }
            if !saw {
                return Ok(None);
            }
            let mut units = Vec::with_capacity(raw.len() / 2);
            for pair in raw.chunks_exact(2) {
                units.push(if little_endian {
                    u16::from_le_bytes([pair[0], pair[1]])
                } else {
                    u16::from_be_bytes([pair[0], pair[1]])
                });
            }
            Ok(Some(finish_line(String::from_utf16_lossy(&units), truncated)))
        }
        _ => {
            loop {
                let Some(byte) = reader.next_byte()? else {
                    break;
                };
                saw = true;
                if byte == b'\n' {
                    break;
                }
                if !truncated {
                    if raw.len() < LINE_BYTE_CAP {
                        raw.push(byte);
                    } else {
                        truncated = true;
                    }
                }
            }
            if !saw {
                return Ok(None);
            }
            let text = match encoding {
                TextEncoding::Utf8 { .. } => String::from_utf8_lossy(&raw).into_owned(),
                TextEncoding::Legacy(encoding) => encoding.decode_without_bom_handling(&raw).0.into_owned(),
                TextEncoding::Utf16 { .. } => unreachable!(),
            };
            Ok(Some(finish_line(text, truncated)))
        }
    }
}

fn read_lines(path: &Path, encoding: IndexEncoding, offset: u64, skip: u64, count: u64) -> Result<Vec<String>, String> {
    let file = File::open(path).map_err(|_| "This file could not be read.".to_string())?;
    let len = file
        .metadata()
        .map_err(|_| "This file could not be read.".to_string())?
        .len();
    let mut reader = ChunkReader::new(file, offset, len);
    for _ in 0..skip {
        if next_line(&mut reader, encoding.encoding)
            .map_err(|_| "This file could not be read.".to_string())?
            .is_none()
        {
            return Ok(Vec::new());
        }
    }
    let mut lines = Vec::with_capacity(count.min(1024) as usize);
    for _ in 0..count {
        match next_line(&mut reader, encoding.encoding).map_err(|_| "This file could not be read.".to_string())? {
            Some(line) => lines.push(line),
            None => break,
        }
    }
    Ok(lines)
}

/// A page of lines from an open session.
fn lines_for_session(session: &str, from: u64, count: u64) -> Result<Vec<String>, String> {
    let (path, encoding, offset, skip) = {
        let mut map = sessions().lock().map_err(|_| session_state_error())?;
        let entry = map.get_mut(session).ok_or_else(missing_session)?;
        entry.touched = Instant::now();
        if from >= entry.index.line_count() {
            return Ok(Vec::new());
        }
        let (offset, skip) = entry.index.nearest_offset(from);
        (entry.path.clone(), entry.encoding, offset, skip)
    };
    let count = count.min(10_000);
    read_lines(&path, encoding, offset, skip, count)
}

// ---------- search ----------

fn contains_ignore_case(line: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return false;
    }
    if line.is_ascii() && needle.is_ascii() {
        let haystack = line.as_bytes();
        let needle = needle.as_bytes();
        return haystack
            .windows(needle.len())
            .any(|window| window.eq_ignore_ascii_case(needle));
    }
    line.to_lowercase().contains(needle)
}

fn preview_line(line: &str) -> String {
    let line = line.strip_suffix('\r').unwrap_or(line);
    let mut characters = line.chars();
    let mut preview: String = characters.by_ref().take(PREVIEW_CHARS).collect();
    if characters.next().is_some() {
        preview.push('…');
    }
    preview
}

/// Decode one streamed chunk into `out`, keeping a multi-byte character split across two
/// chunks intact.
fn decode_into(
    decoder: &mut encoding_rs::Decoder,
    bytes: &[u8],
    last: bool,
    out: &mut String,
) -> Result<(), String> {
    if bytes.is_empty() {
        if last {
            let _ = decoder.decode_to_string(&[], out, true);
        }
        return Ok(());
    }
    let mut rest = bytes;
    loop {
        let spare = decoder
            .max_utf8_buffer_length(rest.len())
            .unwrap_or_else(|| rest.len().saturating_mul(3).saturating_add(16));
        out.reserve(spare.max(16));
        let (result, used, _) = decoder.decode_to_string(rest, out, last);
        rest = &rest[used..];
        match result {
            encoding_rs::CoderResult::InputEmpty => return Ok(()),
            encoding_rs::CoderResult::OutputFull => {
                if used == 0 {
                    return Err("This file could not be searched.".into());
                }
                if rest.is_empty() {
                    return Ok(());
                }
            }
        }
    }
}

fn search_text(session: &str, query: &str, max_hits: usize, job: Option<&Job>) -> Result<Vec<TextHit>, String> {
    let (path, encoding, total) = {
        let mut map = sessions().lock().map_err(|_| session_state_error())?;
        let entry = map.get_mut(session).ok_or_else(missing_session)?;
        entry.touched = Instant::now();
        let total = current_len(&entry.path, entry.index.byte_len());
        (entry.path.clone(), entry.encoding.encoding, total)
    };
    let max_hits = max_hits.clamp(1, MAX_HITS);
    if let Some(job) = job {
        job.started(Some(total));
    }
    let mut hits = Vec::new();
    if query.is_empty() || total == 0 {
        if let Some(job) = job {
            job.progress(total, Some(total), "Searching… 0 lines".to_string());
        }
        return Ok(hits);
    }

    let needle = query.to_lowercase();
    let file = File::open(&path).map_err(|_| "This file could not be read.".to_string())?;
    let mut decoder = encoding_rs_for(encoding).new_decoder();
    let mut buffer = vec![0u8; CHUNK];
    let mut position = 0u64;
    let mut carry = String::new();
    let mut line_no = 0u64;
    let mut line_hit = false;

    while position < total {
        if let Some(job) = job {
            job.check()?;
        }
        let want = ((total - position) as usize).min(CHUNK);
        let read = read_at(&file, &mut buffer[..want], position).map_err(|_| "This file could not be read.".to_string())?;
        if read == 0 {
            break;
        }
        position += read as u64;
        let last = position >= total;
        let mut text = String::new();
        decode_into(&mut decoder, &buffer[..read], last, &mut text)?;
        carry.push_str(&text);

        let mut start = 0usize;
        while let Some(found) = carry[start..].find('\n') {
            let end = start + found;
            if !line_hit && contains_ignore_case(&carry[start..end], &needle) {
                hits.push(TextHit {
                    line: line_no,
                    preview: preview_line(&carry[start..end]),
                });
                if hits.len() >= max_hits {
                    return Ok(hits);
                }
            }
            line_hit = false;
            line_no += 1;
            start = end + 1;
        }
        if start > 0 {
            carry.drain(..start);
        }

        // One enormous line must not hold the whole file: search what we have and keep the
        // tail long enough for a match that spans the cut.
        if carry.len() > MAX_SEARCH_CARRY {
            if !line_hit && contains_ignore_case(&carry, &needle) {
                hits.push(TextHit {
                    line: line_no,
                    preview: preview_line(&carry),
                });
                line_hit = true;
                if hits.len() >= max_hits {
                    return Ok(hits);
                }
            }
            let keep = (needle.len() * 8).max(256);
            let mut cut = carry.len().saturating_sub(keep);
            while cut < carry.len() && !carry.is_char_boundary(cut) {
                cut += 1;
            }
            carry.drain(..cut);
        }

        if let Some(job) = job {
            job.progress(
                position,
                Some(total),
                format!("Searching… {} lines", group_digits(line_no)),
            );
        }
    }

    if !carry.is_empty() && !line_hit && contains_ignore_case(&carry, &needle) {
        hits.push(TextHit {
            line: line_no,
            preview: preview_line(&carry),
        });
    }
    if let Some(job) = job {
        job.progress(
            total,
            Some(total),
            format!("Searching… {} lines", group_digits(line_no)),
        );
    }
    Ok(hits)
}

// ---------- commands ----------

/// Open a text file for reading: detect the encoding, index every line, and describe it.
#[tauri::command]
pub async fn text_open(
    app: AppHandle,
    path: String,
    job: Option<String>,
    on_event: Channel<JobEvent>,
) -> Result<TextOpenInfo, String> {
    let job = Job::start(&app, job, Some(on_event))?;
    tauri::async_runtime::spawn_blocking(move || job.run(|job| open_text(&path, Some(job))))
        .await
        .map_err(|_| "Opening the text file stopped unexpectedly.".to_string())?
}

fn open_text(path: &str, job: Option<&Job>) -> Result<TextOpenInfo, String> {
    let path = canonical_file(Path::new(path))?;
    let (index, encoding, head, total) = build_index(&path, job)?;
    let line_count = index.line_count();
    let read_only = limits::read_only_above("text")
        .or_else(|| limits::edit_limit("text"))
        .map_or(total > 64 * 1024 * 1024, |cap| total > cap);
    let line_ending = line_ending_of(&head, encoding.encoding);
    let session = new_session_id();
    {
        let mut map = sessions().lock().map_err(|_| session_state_error())?;
        prune_sessions(&mut map, &path);
        map.insert(
            session.clone(),
            TextSession {
                path,
                index,
                encoding,
                touched: Instant::now(),
            },
        );
    }
    if let Some(job) = job {
        job.progress(
            total,
            Some(total),
            format!("Indexed {} lines", group_digits(line_count)),
        );
    }
    Ok(TextOpenInfo {
        session,
        bytes: total,
        lines: line_count,
        encoding: encoding_name(encoding.encoding),
        line_ending,
        read_only,
    })
}

/// `count` lines from line `from` (0-based) of an open session.
#[tauri::command]
pub async fn text_lines(session: String, from: u64, count: u64) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || lines_for_session(&session, from, count))
        .await
        .map_err(|_| "Reading the lines stopped unexpectedly.".to_string())?
}

/// Every line that contains `query`, as a job. At most `max_hits` (1000) are returned.
#[tauri::command]
pub async fn text_search(
    app: AppHandle,
    session: String,
    query: String,
    max_hits: Option<usize>,
    job: Option<String>,
    on_event: Channel<JobEvent>,
) -> Result<Vec<TextHit>, String> {
    let job = Job::start(&app, job, Some(on_event))?;
    tauri::async_runtime::spawn_blocking(move || {
        job.run(|job| search_text(&session, &query, max_hits.unwrap_or(MAX_HITS), Some(job)))
    })
    .await
    .map_err(|_| "Searching the text stopped unexpectedly.".to_string())?
}

/// Release an open session when the window closes.
#[tauri::command]
pub fn text_close(session: String) -> Result<(), String> {
    if let Ok(mut map) = sessions().lock() {
        map.remove(&session);
    }
    Ok(())
}

fn group_digits(value: u64) -> String {
    let digits = value.to_string();
    let mut out = String::with_capacity(digits.len() + digits.len() / 3);
    for (index, character) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index) % 3 == 0 {
            out.push(',');
        }
        out.push(character);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use editfiles_core_text::index::STRIDE;
    use std::io::Write;

    fn temp_dir(name: &str) -> PathBuf {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
        let dir = std::env::temp_dir().join(format!("editfiles-textview-{name}-{stamp}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn open_session(path: &Path) -> String {
        let (index, encoding, _head, _total) = build_index(path, None).expect("index");
        let id = new_session_id();
        sessions().lock().unwrap().insert(
            id.clone(),
            TextSession {
                path: path.to_path_buf(),
                index,
                encoding,
                touched: Instant::now(),
            },
        );
        id
    }

    #[test]
    fn reads_lines_in_pages_with_crlf_and_a_final_line() {
        let dir = temp_dir("lines");
        let file = dir.join("notes.txt");
        let mut text = String::new();
        for index in 0..(STRIDE + 50) {
            text.push_str(&format!("line {index}\r\n"));
        }
        text.push_str("last line");
        fs::write(&file, text).unwrap();

        let session = open_session(&file);
        let first = lines_for_session(&session, 0, 3).unwrap();
        assert_eq!(first, vec!["line 0", "line 1", "line 2"]);
        let across = lines_for_session(&session, STRIDE - 1, 3).unwrap();
        assert_eq!(
            across,
            vec![format!("line {}", STRIDE - 1), format!("line {}", STRIDE), format!("line {}", STRIDE + 1)]
        );
        let tail = lines_for_session(&session, STRIDE + 49, 5).unwrap();
        assert_eq!(tail, vec![format!("line {}", STRIDE + 49), "last line".to_string()]);
        assert!(lines_for_session(&session, STRIDE + 51, 5).unwrap().is_empty());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn cuts_lines_over_ten_thousand_characters() {
        let dir = temp_dir("long");
        let file = dir.join("long.txt");
        let mut writer = File::create(&file).unwrap();
        writer.write_all(&vec![b'x'; 20_000]).unwrap();
        writer.write_all(b"\nshort\n").unwrap();
        drop(writer);

        let session = open_session(&file);
        let lines = lines_for_session(&session, 0, 2).unwrap();
        assert_eq!(lines[0].chars().count(), MAX_LINE_CHARS + 1);
        assert!(lines[0].ends_with('…'));
        assert_eq!(lines[1], "short");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn reads_utf16_lines() {
        let dir = temp_dir("utf16");
        let file = dir.join("utf16.txt");
        let mut bytes = vec![0xFF, 0xFE];
        for unit in "one\r\ntwo\nthree".encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        fs::write(&file, bytes).unwrap();

        let session = open_session(&file);
        let lines = lines_for_session(&session, 0, 5).unwrap();
        assert_eq!(lines, vec!["one", "two", "three"]);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn search_is_case_insensitive_and_finds_later_lines() {
        let dir = temp_dir("search");
        let file = dir.join("server.log");
        let mut text = String::new();
        for index in 0..100u64 {
            text.push_str(&format!("line {index} all fine\n"));
        }
        text.push_str("2026-01-01 ERROR something broke\n");
        text.push_str("another fine line\n");
        fs::write(&file, text).unwrap();

        let session = open_session(&file);
        let hits = search_text(&session, "error", MAX_HITS, None).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].line, 100);
        assert!(hits[0].preview.contains("ERROR"));
        assert!(search_text(&session, "nothing-matches-this", MAX_HITS, None).unwrap().is_empty());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn detection_sample_drops_a_cut_character() {
        assert_eq!(detection_sample("café".as_bytes()), "café".as_bytes());
        let cut = &"café".as_bytes()[..4];
        assert_eq!(detection_sample(cut), b"caf");
        assert_eq!(
            encoding_rs::UTF_8.decode_without_bom_handling(detection_sample(cut)).0,
            "caf"
        );
    }
}
