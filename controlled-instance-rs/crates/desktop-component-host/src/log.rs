use controlled_instance_core::log_retention::{RotatingLogWriter, DESKTOP_LOG_DIRECTORY};
use serde_json::{json, Value};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, BufReader};
use tokio::process::Child;
use tokio::task::JoinHandle;
use tokio::time::{timeout, Duration};

#[derive(Clone, Default)]
pub(super) struct DesktopLog {
    writer: Option<RotatingLogWriter>,
    pid: Option<u32>,
}

impl DesktopLog {
    pub fn open(root: &Path) -> Self {
        let path = root.join(DESKTOP_LOG_DIRECTORY).join("remote-desktop.log");
        Self {
            writer: RotatingLogWriter::open(path).ok(),
            pid: None,
        }
    }

    pub fn enabled(&self) -> bool {
        self.writer.is_some()
    }

    pub fn record(&self, event: &str, data: Value) {
        let Some(writer) = &self.writer else { return };
        let time = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        let record = json!({"time": time, "hostPid": std::process::id(), "pid": self.pid, "event": event, "data": data});
        let _ = writer.write(format!("{record}\n").as_bytes());
    }

    pub fn attach(&mut self, child: &mut Child) -> Option<JoinHandle<()>> {
        self.pid = child.id();
        self.record("spawn", json!({}));
        let stderr = child.stderr.take()?;
        let log = self.clone();
        Some(tokio::spawn(async move { log.drain(stderr).await }))
    }

    async fn drain(&self, stderr: impl AsyncRead + Unpin) {
        let mut reader = BufReader::new(stderr);
        let mut bytes = Vec::new();
        loop {
            bytes.clear();
            match (&mut reader)
                .take(16384)
                .read_until(b'\n', &mut bytes)
                .await
            {
                Ok(0) | Err(_) => break,
                Ok(_) => self.record(
                    "stderr",
                    json!({"message": String::from_utf8_lossy(&bytes).trim_end()}),
                ),
            }
        }
    }

    pub async fn reap(&self, child: &mut Child, drain: Option<JoinHandle<()>>, grace: Duration) {
        let (status, forced) = match timeout(grace, child.wait()).await {
            Ok(result) => (result.ok(), false),
            Err(_) => {
                let forced = child.start_kill().is_ok();
                (child.wait().await.ok(), forced)
            }
        };
        #[cfg(unix)]
        let signal =
            status.and_then(|status| std::os::unix::process::ExitStatusExt::signal(&status));
        #[cfg(not(unix))]
        let signal: Option<i32> = None;
        self.record("exit", json!({"code": status.and_then(|status| status.code()), "signal": signal, "forced": forced}));
        if let Some(mut drain) = drain {
            if timeout(Duration::from_millis(500), &mut drain)
                .await
                .is_err()
            {
                drain.abort();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn logs_abnormal_exit_and_partial_stderr_with_process_identity() {
        let root = tempfile::tempdir().unwrap();
        let mut log = DesktopLog::open(root.path());
        #[cfg(unix)]
        let mut command = tokio::process::Command::new("sh");
        #[cfg(unix)]
        command.args(["-c", "printf 'failure details' >&2; exit 42"]);
        #[cfg(windows)]
        let mut command = tokio::process::Command::new("cmd.exe");
        #[cfg(windows)]
        command.args(["/D", "/C", "echo failure details 1>&2 & exit /b 42"]);
        let mut child = command
            .stderr(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let pid = child.id().unwrap();
        let drain = log.attach(&mut child);
        log.reap(&mut child, drain, Duration::from_secs(5)).await;
        let text = std::fs::read_to_string(
            root.path()
                .join(DESKTOP_LOG_DIRECTORY)
                .join("remote-desktop.log"),
        )
        .unwrap();
        let records: Vec<Value> = text
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert!(records.iter().all(|row| row["pid"] == pid
            && row["hostPid"] == std::process::id()
            && row["time"].is_u64()));
        assert_eq!(records[0]["event"], "spawn");
        assert!(records
            .iter()
            .any(|row| row["event"] == "stderr" && row["data"]["message"] == "failure details"));
        assert!(records.iter().any(|row| row["event"] == "exit"
            && row["data"]["code"] == 42
            && row["data"]["forced"] == false));
    }
}
