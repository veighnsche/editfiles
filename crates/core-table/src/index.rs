//! A sparse record index over CSV/TSV bytes read in chunks (docs/LARGE_FILES_PLAN.md 3.4).
//!
//! The scanner understands quoted fields and quoted newlines, so a record boundary is a
//! newline outside quotes. Offsets are stored every `STRIDE` records.

pub const STRIDE: u64 = 1024;

#[derive(Debug, Clone)]
pub struct RecordIndex {
    delimiter: u8,
    offsets: Vec<u64>,
    record_count: u64,
    columns: usize,
    byte_len: u64,
    in_quotes: bool,
    quote_pending: bool,
    fields: usize,
    record_started: bool,
}

impl RecordIndex {
    pub fn new(delimiter: u8) -> Self {
        Self {
            delimiter,
            offsets: vec![0],
            record_count: 0,
            columns: 0,
            byte_len: 0,
            in_quotes: false,
            quote_pending: false,
            fields: 1,
            record_started: false,
        }
    }

    pub fn delimiter(&self) -> u8 {
        self.delimiter
    }

    pub fn record_count(&self) -> u64 {
        self.record_count
    }

    pub fn columns(&self) -> usize {
        self.columns
    }

    pub fn byte_len(&self) -> u64 {
        self.byte_len
    }

    pub fn offsets(&self) -> &[u64] {
        &self.offsets
    }

    pub fn push(&mut self, chunk: &[u8]) {
        for byte in chunk {
            self.byte_len += 1;
            if self.quote_pending {
                self.quote_pending = false;
                if *byte == b'"' {
                    // An escaped quote inside a quoted field.
                    self.record_started = true;
                    continue;
                }
                // The previous quote closed the field; this byte is ordinary.
                self.in_quotes = false;
            }
            if *byte == b'"' {
                if self.in_quotes {
                    self.quote_pending = true;
                } else {
                    self.in_quotes = true;
                }
                self.record_started = true;
                continue;
            }
            if self.in_quotes {
                self.record_started = true;
                continue;
            }
            if *byte == self.delimiter {
                self.fields += 1;
                self.record_started = true;
            } else if *byte == b'\n' {
                let fields = self.fields;
                self.fields = 1;
                self.record_count += 1;
                if self.record_count % STRIDE == 0 {
                    self.offsets.push(self.byte_len);
                }
                self.record_started = false;
                self.columns = self.columns.max(fields);
            } else if *byte != b'\r' {
                self.record_started = true;
            }
        }
    }

    pub fn finish(&mut self) {
        if self.record_started {
            self.record_count += 1;
            self.columns = self.columns.max(self.fields);
        }
    }

    pub fn nearest_offset(&self, record: u64) -> (u64, u64) {
        let block = record / STRIDE;
        let offset = self.offsets.get(block as usize).copied().unwrap_or(0);
        (offset, record % STRIDE)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn index_of(delimiter: u8, parts: &[&[u8]]) -> RecordIndex {
        let mut index = RecordIndex::new(delimiter);
        for part in parts {
            index.push(part);
        }
        index.finish();
        index
    }

    #[test]
    fn counts_plain_and_final_records() {
        let index = index_of(b',', &[b"a,b\nc,d\n"]);
        assert_eq!(index.record_count(), 2);
        assert_eq!(index.columns(), 2);
        let final_line = index_of(b',', &[b"a,b\nc,d"]);
        assert_eq!(final_line.record_count(), 2);
        assert_eq!(index_of(b',', &[b""]).record_count(), 0);
    }

    #[test]
    fn quoted_newlines_stay_in_one_record() {
        let index = index_of(b',', &[b"a,\"one\ntwo\"\nb,plain\n"]);
        assert_eq!(index.record_count(), 2);
        assert_eq!(index.columns(), 2);
    }

    #[test]
    fn escaped_quotes_do_not_end_a_field() {
        let index = index_of(b',', &[b"a,\"say \"\"hi\"\"\"\nb,c\n"]);
        assert_eq!(index.record_count(), 2);
        assert_eq!(index.columns(), 2);
    }

    #[test]
    fn handles_crlf_tabs_and_chunk_splits() {
        let index = index_of(b'\t', &[b"a\tb\r", b"\nc\td\r\n"]);
        assert_eq!(index.record_count(), 2);
        assert_eq!(index.columns(), 2);
    }

    #[test]
    fn sparse_offsets_line_up_with_stride_records() {
        let mut data = Vec::new();
        for _ in 0..(STRIDE + 5) {
            data.extend_from_slice(b"x,y\n");
        }
        let index = index_of(b',', &[&data]);
        assert_eq!(index.record_count(), STRIDE + 5);
        assert_eq!(index.offsets().len(), 2);
        assert_eq!(index.nearest_offset(STRIDE + 1).1, 1);
    }
}
