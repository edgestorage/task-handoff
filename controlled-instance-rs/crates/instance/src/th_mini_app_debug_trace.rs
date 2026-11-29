use std::sync::{Arc, Mutex};

use chrono::{SecondsFormat, Utc};
#[cfg(test)]
use controlled_instance_protocol::ThMiniAppCapability;
use controlled_instance_protocol::{
    ThMiniAppDebugBridgeTrace, ThMiniAppDebugHostCallOutcome, ThMiniAppDebugHostCallTrace,
    ThMiniAppDebugStderrTrace, TH_MINI_APP_DEBUG_MAX_HOST_CALLS,
    TH_MINI_APP_DEBUG_MAX_STDERR_BYTES, TH_MINI_APP_DEBUG_MAX_STDERR_LINES,
    TH_MINI_APP_DEBUG_MAX_STDERR_LINE_CHARS,
};

#[derive(Default)]
struct TraceState {
    host_calls: Vec<ThMiniAppDebugHostCallTrace>,
    stderr: Vec<ThMiniAppDebugStderrTrace>,
    host_calls_truncated: bool,
    stderr_truncated: bool,
    stderr_bytes: usize,
}

/// Per-invocation, memory-only diagnostics. Request and response bodies are
/// deliberately excluded from this boundary.
#[derive(Default)]
pub(crate) struct ThMiniAppDebugTraceCollector {
    state: Mutex<TraceState>,
}

impl ThMiniAppDebugTraceCollector {
    pub(crate) fn record_host_call(
        &self,
        capability: impl Into<String>,
        operation: impl Into<String>,
        outcome: ThMiniAppDebugHostCallOutcome,
    ) {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if state.host_calls.len() >= TH_MINI_APP_DEBUG_MAX_HOST_CALLS {
            state.host_calls_truncated = true;
            return;
        }
        state.host_calls.push(ThMiniAppDebugHostCallTrace {
            at: timestamp(),
            operation: operation.into(),
            capability: capability.into(),
            outcome,
        });
    }

    #[cfg(test)]
    pub(crate) fn record_capability_call(
        &self,
        capability: ThMiniAppCapability,
        operation: impl Into<String>,
        outcome: ThMiniAppDebugHostCallOutcome,
    ) {
        self.record_host_call(capability.as_str(), operation, outcome);
    }

    pub(crate) fn stderr(&self, line: &str) {
        let normalized = line
            .chars()
            .filter(|character| {
                !matches!(
                    character,
                    '\u{0000}'..='\u{0008}'
                        | '\u{000b}'
                        | '\u{000c}'
                        | '\u{000e}'..='\u{001f}'
                        | '\u{007f}'
                )
            })
            .collect::<String>();
        if normalized.trim().is_empty() {
            return;
        }
        let bounded = normalized
            .chars()
            .take(TH_MINI_APP_DEBUG_MAX_STDERR_LINE_CHARS)
            .collect::<String>();
        let bytes = bounded.len();
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if state.stderr.len() >= TH_MINI_APP_DEBUG_MAX_STDERR_LINES
            || state.stderr_bytes.saturating_add(bytes) > TH_MINI_APP_DEBUG_MAX_STDERR_BYTES
        {
            state.stderr_truncated = true;
            return;
        }
        state.stderr.push(ThMiniAppDebugStderrTrace {
            at: timestamp(),
            line: bounded,
        });
        state.stderr_bytes += bytes;
    }

    pub(crate) fn snapshot(&self) -> ThMiniAppDebugBridgeTrace {
        let state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        ThMiniAppDebugBridgeTrace {
            host_calls: state.host_calls.clone(),
            stderr: state.stderr.clone(),
            host_calls_truncated: state.host_calls_truncated,
            stderr_truncated: state.stderr_truncated,
        }
    }
}

pub(crate) type SharedThMiniAppDebugTrace = Arc<ThMiniAppDebugTraceCollector>;

fn timestamp() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use controlled_instance_protocol::{
        TH_MINI_APP_DEBUG_MAX_HOST_CALLS, TH_MINI_APP_DEBUG_MAX_STDERR_LINES,
    };

    #[test]
    fn host_calls_are_bounded_and_keep_the_audit_shape() {
        let trace = ThMiniAppDebugTraceCollector::default();
        for index in 0..=TH_MINI_APP_DEBUG_MAX_HOST_CALLS {
            trace.record_capability_call(
                ThMiniAppCapability::Storage,
                format!("storage.get-{index}"),
                ThMiniAppDebugHostCallOutcome::Allowed,
            );
        }
        let snapshot = trace.snapshot();
        assert_eq!(snapshot.host_calls.len(), TH_MINI_APP_DEBUG_MAX_HOST_CALLS);
        assert!(snapshot.host_calls_truncated);
        assert_eq!(snapshot.host_calls[0].capability, "storage");
        assert_eq!(
            snapshot.host_calls[0].outcome,
            ThMiniAppDebugHostCallOutcome::Allowed
        );
        assert!(chrono::DateTime::parse_from_rfc3339(&snapshot.host_calls[0].at).is_ok());
    }

    #[test]
    fn stderr_is_sanitized_bounded_and_never_retains_request_bodies() {
        let trace = ThMiniAppDebugTraceCollector::default();
        trace.stderr("first\u{0000} line");
        trace.stderr("   ");
        for index in 0..=TH_MINI_APP_DEBUG_MAX_STDERR_LINES {
            trace.stderr(&format!("line {index}"));
        }
        let snapshot = trace.snapshot();
        assert_eq!(snapshot.stderr[0].line, "first line");
        assert_eq!(snapshot.stderr.len(), TH_MINI_APP_DEBUG_MAX_STDERR_LINES);
        assert!(snapshot.stderr_truncated);
    }

    #[test]
    fn a_single_oversized_stderr_line_is_truncated_before_storage() {
        let trace = ThMiniAppDebugTraceCollector::default();
        trace.stderr(&"x".repeat(TH_MINI_APP_DEBUG_MAX_STDERR_LINE_CHARS + 12));
        let snapshot = trace.snapshot();
        assert_eq!(
            snapshot.stderr[0].line.chars().count(),
            TH_MINI_APP_DEBUG_MAX_STDERR_LINE_CHARS
        );
        assert!(!snapshot.stderr_truncated);
    }
}
