//! A sparse line index over a file read in chunks (docs/LARGE_FILES_PLAN.md 3.4).
//!
//! Offsets are kept every `STRIDE` lines, so a 2 GB log needs a few megabytes of index,
//! not one offset per line. A reader scans at most `STRIDE` lines from the nearest offset
//! to find an exact line start.

use crate::encoding::{TextEncoding, detect_encoding};

/// How many line starts are stored. The same value is used by the native and web sessions.
pub const STRIDE: u64 = 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IndexEncoding {
    pub encoding: TextEncoding,
    pub bom: usize,
}

pub fn encoding_for(bytes: &[u8]) -> IndexEncoding {
    let encoding = detect_encoding(bytes);
    let bom = match encoding {
        TextEncoding::Utf8 { bom: true } => 3,
        TextEncoding::Utf16 { .. } => 2,
        _ => 0,
    };
    IndexEncoding { encoding, bom }
}

#[derive(Debug, Clone)]
pub struct LineIndex {
    encoding: IndexEncoding,
    offsets: Vec<u64>,
    line_count: u64,
    byte_len: u64,
    /// An incomplete UTF-16 code unit split across two chunks.
    pending: Option<u8>,
    /// The previous byte was a newline; a following CRLF belongs to the same line ending.
    seen_newline: bool,
}

impl LineIndex {
    pub fn new(encoding: IndexEncoding) -> Self {
        Self {
            encoding,
            offsets: vec![encoding.bom as u64],
            line_count: 0,
            byte_len: encoding.bom as u64,
            pending: None,
            seen_newline: false,
        }
    }

    pub fn encoding(&self) -> IndexEncoding {
        self.encoding
    }

    pub fn line_count(&self) -> u64 {
        self.line_count
    }

    pub fn byte_len(&self) -> u64 {
        self.byte_len
    }

    pub fn offsets(&self) -> &[u64] {
        &self.offsets
    }

    /// Feed the next chunk. Chunks may split a UTF-16 unit or a CRLF pair.
    pub fn push(&mut self, chunk: &[u8]) {
        if chunk.is_empty() {
            return;
        }
        match self.encoding.encoding {
            TextEncoding::Utf16 { little_endian } => self.push_utf16(chunk, little_endian),
            _ => self.push_bytes(chunk),
        }
    }

    fn push_bytes(&mut self, chunk: &[u8]) {
        let base = self.byte_len;
        self.byte_len += chunk.len() as u64;
        for (index, byte) in chunk.iter().enumerate() {
            if *byte == b'\n' {
                self.newline_at(base + index as u64 + 1);
            } else {
                self.seen_newline = false;
            }
        }
    }

    fn push_utf16(&mut self, chunk: &[u8], little_endian: bool) {
        let base = self.byte_len;
        self.byte_len += chunk.len() as u64;
        let mut index = 0;
        if let Some(first) = self.pending.take() {
            if let Some(second) = chunk.first() {
                let unit = if little_endian {
                    u16::from_le_bytes([first, *second])
                } else {
                    u16::from_be_bytes([first, *second])
                };
                if unit == b'\n' as u16 {
                    self.newline_at(base + 1);
                } else {
                    self.seen_newline = false;
                }
                index = 1;
            } else {
                self.pending = Some(first);
                return;
            }
        }
        while index + 1 < chunk.len() {
            let unit = if little_endian {
                u16::from_le_bytes([chunk[index], chunk[index + 1]])
            } else {
                u16::from_be_bytes([chunk[index], chunk[index + 1]])
            };
            if unit == b'\n' as u16 {
                self.newline_at(base + index as u64 + 2);
            } else {
                self.seen_newline = false;
            }
            index += 2;
        }
        if index < chunk.len() {
            self.pending = Some(chunk[index]);
        }
    }

    fn newline_at(&mut self, offset: u64) {
        self.line_count += 1;
        if self.line_count % STRIDE == 0 {
            self.offsets.push(offset);
        }
        self.seen_newline = true;
    }

    /// The file has no final newline: the last partial line still counts.
    pub fn finish(&mut self) {
        self.pending = None;
        if self.byte_len > self.encoding.bom as u64 && !self.seen_newline {
            self.line_count += 1;
        }
        // A file that is only a BOM has no lines.
        if self.byte_len <= self.encoding.bom as u64 {
            self.line_count = 0;
        }
    }

    /// The sparse offset at or before `line` (0-based), for a reader to scan from.
    pub fn nearest_offset(&self, line: u64) -> (u64, u64) {
        let block = line / STRIDE;
        let offset = self.offsets.get(block as usize).copied().unwrap_or(0);
        (offset, line % STRIDE)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::encoding::TextEncoding;

    fn index_of(parts: &[&[u8]]) -> LineIndex {
        let first = parts.first().copied().unwrap_or_default();
        let mut index = LineIndex::new(encoding_for(first));
        for part in parts {
            index.push(part);
        }
        index.finish();
        index
    }

    #[test]
    fn counts_utf8_lines_and_a_final_line_without_a_newline() {
        let index = index_of(&[b"one\ntwo\nthree"]);
        assert_eq!(index.line_count(), 3);
        assert_eq!(index.encoding().encoding, TextEncoding::Utf8 { bom: false });
        let empty = index_of(&[b""]);
        assert_eq!(empty.line_count(), 0);
    }

    #[test]
    fn counts_crlf_without_adding_empty_lines() {
        let index = index_of(&[b"one\r\ntwo\r\n"]);
        assert_eq!(index.line_count(), 2);
    }

    #[test]
    fn handles_a_bom_and_a_chunk_split_inside_utf16() {
        let bytes = [0xFF, 0xFE, b'a', 0, b'\n', 0, b'b', 0];
        let mut index = LineIndex::new(encoding_for(&bytes));
        index.push(&bytes[..4]);
        index.push(&bytes[4..]);
        index.finish();
        assert_eq!(index.line_count(), 2);
        assert_eq!(index.encoding().bom, 2);
    }

    #[test]
    fn keeps_sparse_offsets_every_stride_lines() {
        let mut text = Vec::new();
        for _ in 0..(STRIDE * 2 + 1) {
            text.extend_from_slice(b"x\n");
        }
        let index = index_of(&[&text]);
        assert_eq!(index.line_count(), STRIDE * 2 + 1);
        assert_eq!(index.offsets().len(), 3);
        assert_eq!(index.nearest_offset(STRIDE + 2).1, 2);
    }
}
