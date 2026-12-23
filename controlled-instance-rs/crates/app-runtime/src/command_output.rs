use std::path::Path;

pub(crate) fn is_windows_interpreter(executable: &str) -> bool {
    cfg!(windows)
        && Path::new(executable)
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| {
                name.eq_ignore_ascii_case("cmd.exe") || name.eq_ignore_ascii_case("cmd")
            })
}

#[cfg(windows)]
fn console_page() -> u32 {
    use windows_sys::Win32::{Globalization::GetOEMCP, System::Console::GetConsoleOutputCP};
    match unsafe { GetConsoleOutputCP() } {
        0 => unsafe { GetOEMCP() },
        page => page,
    }
}

#[cfg(windows)]
fn decode_console(bytes: &[u8], page: u32, strict: bool) -> Option<String> {
    use windows_sys::Win32::Globalization::{MultiByteToWideChar, MB_ERR_INVALID_CHARS};
    let flags = if strict { MB_ERR_INVALID_CHARS } else { 0 };
    let size = i32::try_from(bytes.len()).ok()?;
    let mut wide = vec![0u16; bytes.len()];
    let written =
        unsafe { MultiByteToWideChar(page, flags, bytes.as_ptr(), size, wide.as_mut_ptr(), size) };
    (written > 0).then(|| String::from_utf16_lossy(&wide[..written as usize]))
}

fn decode_record(bytes: &[u8]) -> String {
    #[cfg(windows)]
    if std::str::from_utf8(bytes).is_err() {
        if let Some(value) = decode_console(bytes, console_page(), false) {
            return value;
        }
    }
    String::from_utf8_lossy(bytes).into_owned()
}

pub(crate) fn decode_output(bytes: &[u8], windows_text: bool) -> String {
    if !windows_text || std::str::from_utf8(bytes).is_ok() {
        return String::from_utf8_lossy(bytes).into_owned();
    }
    bytes
        .split_inclusive(|byte| matches!(byte, b'\r' | b'\n'))
        .map(decode_record)
        .collect()
}

pub(crate) struct OutputDecoder {
    pending: Vec<u8>,
    windows_text: bool,
}

impl OutputDecoder {
    pub(crate) fn new(windows_text: bool) -> Self {
        Self {
            pending: Vec::new(),
            windows_text,
        }
    }

    pub(crate) fn push(&mut self, bytes: &[u8]) -> String {
        let old_len = self.pending.len();
        self.pending.extend_from_slice(bytes);
        if self.windows_text {
            if let Some(end) = bytes.iter().rposition(|byte| matches!(byte, b'\r' | b'\n')) {
                let end = old_len + end + 1;
                let result = decode_output(&self.pending[..end], true);
                self.pending.drain(..end);
                return result;
            }
            if self.pending.len() < 64 * 1024 {
                return String::new();
            }
            if std::str::from_utf8(&self.pending).is_err_and(|error| error.error_len().is_some()) {
                #[cfg(windows)]
                {
                    let page = console_page();
                    for tail in 0..=3 {
                        let end = self.pending.len() - tail;
                        if let Some(result) = decode_console(&self.pending[..end], page, true) {
                            self.pending.drain(..end);
                            return result;
                        }
                    }
                }
                let result = decode_record(&self.pending);
                self.pending.clear();
                return result;
            }
        }
        let mut output = String::new();
        let mut remaining = self.pending.as_slice();
        while !remaining.is_empty() {
            match std::str::from_utf8(remaining) {
                Ok(text) => {
                    output.push_str(text);
                    remaining = &[];
                }
                Err(error) => {
                    let (valid, rest) = remaining.split_at(error.valid_up_to());
                    output.push_str(std::str::from_utf8(valid).unwrap_or_default());
                    remaining = rest;
                    let Some(invalid) = error.error_len() else {
                        break;
                    };
                    output.push('\u{fffd}');
                    remaining = &remaining[invalid..];
                }
            }
        }
        self.pending.drain(..self.pending.len() - remaining.len());
        output
    }

    pub(crate) fn finish(self) -> String {
        decode_output(&self.pending, self.windows_text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn cp936_requires_a_complete_trailing_character() {
        let bytes = [0xd6, 0xd0, 0xce, 0xc4];
        assert_eq!(decode_console(&bytes, 936, true).as_deref(), Some("中文"));
        assert_eq!(decode_console(&bytes[..3], 936, true), None);
    }

    #[test]
    fn arbitrary_splits_preserve_text_and_flush_partial_lines() {
        let value = "安装中文成功\r\n下一行🧪";
        for windows in [false, true] {
            for split in 0..=value.len() {
                let mut decoder = OutputDecoder::new(windows);
                let mut actual = decoder.push(&value.as_bytes()[..split]);
                actual.push_str(&decoder.push(&value.as_bytes()[split..]));
                actual.push_str(&decoder.finish());
                assert_eq!(actual, value);
            }
        }
    }
}
