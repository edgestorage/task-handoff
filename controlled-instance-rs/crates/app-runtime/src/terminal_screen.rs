use avt::{Color, Pen, Terminal};
use serde::Serialize;

const SCROLLBACK_ROWS: usize = 1000;
const MAX_PENDING_ESCAPE_LENGTH: usize = 4096;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalScreenSnapshot {
    pub data: String,
    pub pending_escape: String,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalPlainTextSnapshot {
    pub content: String,
    pub line_count: usize,
    pub column_count: usize,
    pub truncated: bool,
}

pub struct TerminalScreenState {
    terminal: Terminal,
    pending_escape: PendingEscapeSequence,
    cols: u16,
    rows: u16,
}

impl TerminalScreenState {
    pub fn new(cols: u16, rows: u16) -> Self {
        let cols = cols.max(1);
        let rows = rows.max(1);
        Self {
            terminal: Terminal::with_scrollback(
                usize::from(cols),
                usize::from(rows),
                Some(SCROLLBACK_ROWS),
            )
            .expect("terminal dimensions are non-zero"),
            pending_escape: PendingEscapeSequence::default(),
            cols,
            rows,
        }
    }

    pub fn write(&mut self, data: &str) {
        self.terminal.feed(data);
        self.pending_escape.push(data);
    }

    pub fn resize(&mut self, cols: u16, rows: u16) {
        let cols = cols.max(1);
        let rows = rows.max(1);
        self.terminal.resize(usize::from(cols), usize::from(rows));
        self.cols = cols;
        self.rows = rows;
    }

    pub fn snapshot(&self) -> TerminalScreenSnapshot {
        let screen = self.terminal.screen();
        let mut data = String::new();
        let mut pen = Pen::default();
        for line in screen.all_lines() {
            let cells = line.cells();
            let end = cells
                .iter()
                .rposition(|cell| cell.char() != ' ' || !cell.pen().is_default())
                .map(|index| index + 1)
                .unwrap_or(0);
            for cell in &cells[..end] {
                if cell.width() == 0 {
                    continue;
                }
                if cell.pen() != &pen {
                    pen = *cell.pen();
                    data.push_str(&sgr(pen));
                }
                data.push(cell.char());
            }
            if !line.is_wrapped() {
                data.push_str("\r\n");
            }
        }
        let cursor = self.terminal.cursor();
        if let Some((col, row)) = cursor.position() {
            if col < usize::from(self.cols) && row < usize::from(self.rows) {
                data.push_str(&format!("\x1b[{};{}H", row + 1, col + 1));
            }
        }
        TerminalScreenSnapshot {
            data,
            pending_escape: self.pending_escape.current().to_string(),
            cols: self.cols,
            rows: self.rows,
        }
    }

    pub fn plain_text_snapshot(
        &self,
        tail_lines: usize,
        max_bytes: usize,
    ) -> TerminalPlainTextSnapshot {
        let mut lines: Vec<String> = Vec::new();
        let mut continue_previous = false;
        for line in self.terminal.screen().all_lines() {
            let mut text = String::new();
            for cell in line.cells() {
                if cell.width() == 0 {
                    continue;
                }
                text.push(cell.char());
            }
            let text = text.trim_end().to_string();
            if continue_previous && !lines.is_empty() {
                if let Some(previous) = lines.last_mut() {
                    previous.push_str(&text);
                }
            } else {
                lines.push(text);
            }
            continue_previous = line.is_wrapped();
        }
        while lines.last().is_some_and(String::is_empty) {
            lines.pop();
        }
        let line_count = lines.len();
        let start = line_count.saturating_sub(tail_lines.max(1));
        let mut content = lines[start..].join("\n");
        let mut truncated = start > 0;
        if let Some(value) = truncate_utf8_tail(&content, max_bytes) {
            content = value.to_string();
            truncated = true;
        }
        TerminalPlainTextSnapshot {
            content,
            line_count,
            column_count: usize::from(self.cols),
            truncated,
        }
    }
}

fn truncate_utf8_tail(value: &str, max_bytes: usize) -> Option<&str> {
    if value.len() <= max_bytes {
        return None;
    }
    let mut retained = 0;
    let mut start = value.len();
    for (index, character) in value.char_indices().rev() {
        if retained + character.len_utf8() > max_bytes {
            break;
        }
        retained += character.len_utf8();
        start = index;
    }
    Some(&value[start..])
}

fn sgr(pen: Pen) -> String {
    let mut params = vec!["0".to_string()];
    if pen.is_bold() {
        params.push("1".to_string());
    }
    if pen.is_faint() {
        params.push("2".to_string());
    }
    if pen.is_italic() {
        params.push("3".to_string());
    }
    if pen.is_underline() {
        params.push("4".to_string());
    }
    if pen.is_blink() {
        params.push("5".to_string());
    }
    if pen.is_inverse() {
        params.push("7".to_string());
    }
    if pen.is_strikethrough() {
        params.push("9".to_string());
    }
    if let Some(color) = pen.foreground() {
        append_color(&mut params, color, false);
    }
    if let Some(color) = pen.background() {
        append_color(&mut params, color, true);
    }
    format!("\x1b[{}m", params.join(";"))
}

fn append_color(params: &mut Vec<String>, color: Color, background: bool) {
    match color {
        Color::Indexed(index @ 0..=7) => {
            params.push((if background { 40 + index } else { 30 + index }).to_string())
        }
        Color::Indexed(index @ 8..=15) => params.push(
            (if background {
                100 + index - 8
            } else {
                90 + index - 8
            })
            .to_string(),
        ),
        Color::Indexed(index) => {
            params.push(format!("{};5;{index}", if background { 48 } else { 38 }))
        }
        Color::RGB(rgb) => params.push(format!(
            "{};2;{};{};{}",
            if background { 48 } else { 38 },
            rgb.r,
            rgb.g,
            rgb.b
        )),
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
enum EscapeState {
    #[default]
    Text,
    Escape,
    Csi,
    String,
    StringEscape,
}

#[derive(Debug, Default)]
struct PendingEscapeSequence {
    value: String,
}

impl PendingEscapeSequence {
    fn push(&mut self, chunk: &str) {
        let input = format!("{}{}", self.value, chunk);
        let mut state = EscapeState::Text;
        let mut sequence_start = None;
        for (index, character) in input.char_indices() {
            if state != EscapeState::Text && matches!(character, '\u{18}' | '\u{1a}') {
                state = EscapeState::Text;
                sequence_start = None;
                continue;
            }
            match state {
                EscapeState::Text => {
                    if character == '\u{1b}' {
                        state = EscapeState::Escape;
                        sequence_start = Some(index);
                    }
                }
                EscapeState::Escape => match character {
                    '[' => state = EscapeState::Csi,
                    ']' | 'P' | 'X' | '^' | '_' => state = EscapeState::String,
                    '\u{1b}' => sequence_start = Some(index),
                    character if character >= '0' => {
                        state = EscapeState::Text;
                        sequence_start = None;
                    }
                    _ => {}
                },
                EscapeState::Csi => {
                    if character == '\u{1b}' {
                        state = EscapeState::Escape;
                        sequence_start = Some(index);
                    } else if ('@'..='~').contains(&character) {
                        state = EscapeState::Text;
                        sequence_start = None;
                    }
                }
                EscapeState::String => {
                    if character == '\u{7}' {
                        state = EscapeState::Text;
                        sequence_start = None;
                    } else if character == '\u{1b}' {
                        state = EscapeState::StringEscape;
                    }
                }
                EscapeState::StringEscape => {
                    if character == '\\' {
                        state = EscapeState::Text;
                        sequence_start = None;
                    } else if character != '\u{1b}' {
                        state = EscapeState::String;
                    }
                }
            }
        }
        self.value = sequence_start
            .map(|start| input[start..].to_string())
            .filter(|value| value.encode_utf16().count() <= MAX_PENDING_ESCAPE_LENGTH)
            .unwrap_or_default();
    }

    fn current(&self) -> &str {
        &self.value
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshot_replay_preserves_basic_and_bright_palette_colors() {
        for index in 0..16 {
            let foreground = if index < 8 {
                30 + index
            } else {
                90 + index - 8
            };
            let background = if index < 8 {
                40 + index
            } else {
                100 + index - 8
            };
            let mut screen = TerminalScreenState::new(20, 4);
            screen.write(&format!("\x1b[{foreground};{background}mcolor"));
            let mut replay = TerminalScreenState::new(20, 4);
            replay.write(&screen.snapshot().data);
            let pen = *replay.terminal.screen().all_lines().next().unwrap().cells()[0].pen();
            assert_eq!(pen.foreground(), Some(Color::Indexed(index)));
            assert_eq!(pen.background(), Some(Color::Indexed(index)));
        }
    }

    #[test]
    fn snapshot_replay_resets_styles_between_lines() {
        let mut screen = TerminalScreenState::new(20, 4);
        screen.write("\x1b[1;38;5;196mred\x1b[0m\r\nplain");
        let mut replay = TerminalScreenState::new(20, 4);
        replay.write(&screen.snapshot().data);
        let replay_screen = replay.terminal.screen();
        let lines = replay_screen.all_lines().collect::<Vec<_>>();
        assert!(lines[0].cells()[0].pen().is_bold());
        assert!(lines[1].cells()[0].pen().is_default());
    }

    #[test]
    fn snapshots_restore_scrollback_styles_and_cursor() {
        let mut screen = TerminalScreenState::new(20, 4);
        screen.write("\x1b[31mred\x1b[0m\r\nsecond\r\nthird\r\nfourth\r\nfifth");
        let snapshot = screen.snapshot();
        assert!(snapshot.data.contains("red"));
        assert!(snapshot.data.contains("second"));
        assert!(snapshot.data.contains("fifth"));
        assert!(snapshot.data.contains('\u{1b}'));
        assert!(snapshot.data.ends_with("\x1b[4;6H"));
        assert_eq!(snapshot.pending_escape, "");
        assert_eq!((snapshot.cols, snapshot.rows), (20, 4));
    }

    #[test]
    fn incomplete_escape_sequences_are_reported_separately() {
        let mut screen = TerminalScreenState::new(20, 4);
        screen.write("hello\x1b[31");
        let snapshot = screen.snapshot();
        assert!(snapshot.data.contains("hello"));
        assert_eq!(snapshot.pending_escape, "\x1b[31");
    }

    #[test]
    fn cancelled_escape_sequences_are_not_replayed_after_reconnect() {
        for prefix in ["\x1b", "\x1b[31", "\x1b]0;title", "\x1b]0;title\x1b"] {
            for cancel in ['\u{18}', '\u{1a}'] {
                let mut pending = PendingEscapeSequence::default();
                pending.push(&format!("{prefix}{cancel}"));
                assert_eq!(pending.current(), "", "{prefix:?}, {cancel:?}");
            }
        }
    }

    #[test]
    fn pending_escape_budget_uses_the_node_utf16_length() {
        let mut pending = PendingEscapeSequence::default();
        let sequence = format!("\x1b]0;{}", "中".repeat(2000));
        pending.push(&sequence);
        assert_eq!(pending.current(), sequence);
        pending.push(&"🙂".repeat(1100));
        assert_eq!(pending.current(), "");
    }

    #[test]
    fn resize_changes_snapshot_dimensions_and_reflows_output() {
        let mut screen = TerminalScreenState::new(20, 4);
        screen.write("abcdefghij");
        screen.resize(6, 3);
        let snapshot = screen.snapshot();
        assert_eq!((snapshot.cols, snapshot.rows), (6, 3));
        assert!(snapshot.data.contains("abcdef"));
        assert!(snapshot.data.contains("ghij"));
    }

    #[test]
    fn plain_text_snapshots_strip_ansi_and_join_wrapped_lines() {
        let mut screen = TerminalScreenState::new(5, 4);
        screen.write("\x1b[31mabcdefghij\x1b[0m\r\nplain");
        let snapshot = screen.plain_text_snapshot(200, 256 * 1024);
        assert_eq!(snapshot.content, "abcdefghij\nplain");
        assert_eq!(snapshot.line_count, 2);
        assert_eq!(snapshot.column_count, 5);
        assert!(!snapshot.truncated);
    }

    #[test]
    fn plain_text_snapshots_take_the_bounded_tail() {
        let mut screen = TerminalScreenState::new(20, 4);
        screen.write("one\r\ntwo\r\nthree\r\nfour");
        let snapshot = screen.plain_text_snapshot(2, 256 * 1024);
        assert_eq!(snapshot.content, "three\nfour");
        assert_eq!(snapshot.line_count, 4);
        assert!(snapshot.truncated);
    }

    #[test]
    fn plain_text_snapshots_truncate_at_a_utf8_boundary() {
        let mut screen = TerminalScreenState::new(20, 4);
        screen.write("prefix\r\n中中中中");
        let snapshot = screen.plain_text_snapshot(200, 7);
        assert_eq!(snapshot.content, "中中");
        assert_eq!(snapshot.content.len(), 6);
        assert!(snapshot.truncated);
    }

    #[test]
    fn plain_text_snapshots_drop_only_trailing_blank_lines() {
        let mut screen = TerminalScreenState::new(20, 5);
        screen.write("first\r\n\r\nthird");
        let snapshot = screen.plain_text_snapshot(200, 256 * 1024);
        assert_eq!(snapshot.content, "first\n\nthird");
        assert_eq!(snapshot.line_count, 3);
    }
}
