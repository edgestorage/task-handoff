use std::{
    fs, io,
    path::{Path, PathBuf},
    time::Duration,
};

use tokio::time::sleep;
use uuid::Uuid;

use super::{storage_error, write_recipe_log, AppRecipeExecutionContext, AppRecipeExecutionError};

const RETRY_MS: u64 = 30_000;
const SWITCH_MS: u64 = 700;

fn transient(error: &io::Error) -> bool {
    const ACCESS_DENIED: i32 = 5;
    const SHARING_VIOLATION: i32 = 32;
    const LOCK_VIOLATION: i32 = 33;
    const BUSY: i32 = 170;
    const USER_MAPPED_FILE: i32 = 1224;
    matches!(
        error.raw_os_error(),
        Some(ACCESS_DENIED | SHARING_VIOLATION | LOCK_VIOLATION | BUSY | USER_MAPPED_FILE)
    )
}

pub(super) async fn cleanup(directory: &Path, context: &AppRecipeExecutionContext) {
    for attempt in 0..=3 {
        match tokio::fs::remove_dir_all(directory).await {
            Ok(()) => return,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return,
            Err(error)
                if cfg!(windows)
                    && attempt < 3
                    && (transient(&error) || error.kind() == io::ErrorKind::DirectoryNotEmpty) =>
            {
                sleep(Duration::from_millis(100 * (attempt + 1))).await;
            }
            Err(error) => {
                write_recipe_log(
                    context,
                    "stderr",
                    &format!(
                        "[cleanup] Warning: could not remove {}: {error}",
                        directory.display()
                    ),
                );
                return;
            }
        }
    }
}

async fn sweep(parent: &Path, context: &AppRecipeExecutionContext) -> io::Result<()> {
    let prefix = format!("{}-", context.app_id);
    let mut entries = tokio::fs::read_dir(parent).await?;
    while let Some(entry) = entries.next_entry().await? {
        let name = entry.file_name();
        let Some(suffix) = name.to_str().and_then(|name| name.strip_prefix(&prefix)) else {
            continue;
        };
        let Ok(id) = Uuid::parse_str(suffix) else {
            continue;
        };
        if id.get_version_num() != 4
            || id.get_variant() != uuid::Variant::RFC4122
            || id.to_string() != suffix
        {
            continue;
        }
        let metadata = tokio::fs::symlink_metadata(entry.path()).await?;
        if metadata.is_dir()
            && metadata.modified()?.elapsed().unwrap_or_default() > Duration::from_secs(86_400)
        {
            cleanup(&entry.path(), context).await;
        }
    }
    Ok(())
}

pub(super) async fn prepare_parent(
    target: &Path,
    context: &AppRecipeExecutionContext,
) -> Result<PathBuf, AppRecipeExecutionError> {
    let parent = target.with_file_name(".staging");
    fs::create_dir_all(&parent).map_err(storage_error)?;
    if !fs::symlink_metadata(&parent)
        .map_err(storage_error)?
        .is_dir()
    {
        return Err(storage_error(io::Error::other("Invalid staging directory")));
    }
    if let Err(error) = sweep(&parent, context).await {
        write_recipe_log(
            context,
            "stderr",
            &format!(
                "[cleanup] Warning: could not inspect {}: {error}",
                parent.display()
            ),
        );
    }
    Ok(parent)
}

pub(super) fn create_staging(
    parent: &Path,
    app_id: &str,
) -> Result<PathBuf, AppRecipeExecutionError> {
    let staging = parent.join(format!("{app_id}-{}", Uuid::new_v4()));
    let builder = &mut fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(builder, 0o700);
    builder.create(&staging).map_err(storage_error)?;
    Ok(staging)
}

fn exists(path: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

struct DirectorySwap<'context, Rename> {
    context: &'context AppRecipeExecutionContext,
    windows: bool,
    rename: Rename,
}

impl<Rename: Fn(&Path, &Path) -> io::Result<()>> DirectorySwap<'_, Rename> {
    async fn move_dir(
        &self,
        source: &Path,
        destination: &Path,
        phase: &str,
        budget: u64,
    ) -> io::Result<()> {
        let mut waited = 0;
        let mut backoff = 100;
        loop {
            if exists(destination)? {
                return Err(io::Error::new(
                    io::ErrorKind::AlreadyExists,
                    format!(
                        "[{phase}] Destination already exists: {}",
                        destination.display()
                    ),
                ));
            }
            let error = match (self.rename)(source, destination) {
                Ok(()) => return Ok(()),
                Err(error) if self.windows && transient(&error) => error,
                Err(error) => return Err(error),
            };
            if waited >= budget {
                return Err(io::Error::other(format!("[{phase}] {error} after {waited}ms of retries. Close programs using the app and retry.")));
            }
            let delay = backoff.min(budget - waited);
            write_recipe_log(
                self.context,
                "stderr",
                &format!("[{phase}] {error}, retrying in {delay}ms ({waited}ms waited)"),
            );
            sleep(Duration::from_millis(delay)).await;
            waited += delay;
            backoff = (backoff * 2).min(2_000);
        }
    }

    async fn install(&self, target: &Path, staging: &Path) -> io::Result<()> {
        if !exists(target)? {
            return self.move_dir(staging, target, "replace", RETRY_MS).await;
        }
        let ready = staging.with_file_name("ready");
        let candidate = if self.windows {
            self.move_dir(staging, &ready, "prepare", RETRY_MS).await?;
            &ready
        } else {
            staging
        };
        let previous = target.with_file_name(format!(
            "{}.previous-{}",
            self.context.app_id,
            Uuid::new_v4()
        ));
        self.move_dir(target, &previous, "backup", RETRY_MS).await?;
        if let Err(error) = self.move_dir(candidate, target, "replace", SWITCH_MS).await {
            return match self.move_dir(&previous, target, "rollback", RETRY_MS).await {
                Ok(()) => Err(io::Error::other(format!(
                    "{error}; previous installation restored."
                ))),
                Err(rollback) => Err(io::Error::other(format!(
                    "{error}; rollback failed: {rollback}. Recovery path: {}",
                    previous.display()
                ))),
            };
        }
        cleanup(&previous, self.context).await;
        Ok(())
    }
}

pub(super) async fn replace(
    target: &Path,
    staging: &Path,
    context: &AppRecipeExecutionContext,
) -> Result<(), AppRecipeExecutionError> {
    DirectorySwap {
        context,
        windows: cfg!(windows),
        rename: |source: &Path, destination: &Path| fs::rename(source, destination),
    }
    .install(target, staging)
    .await
    .map_err(storage_error)
}

#[cfg(test)]
mod tests {
    use super::super::tests::managed_node_context;
    use super::*;
    use std::cell::Cell;

    fn fixture() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let root = tempfile::tempdir().unwrap();
        let target = root.path().join("codex");
        let staging = root.path().join(".staging/job/root");
        fs::create_dir(&target).unwrap();
        fs::create_dir_all(&staging).unwrap();
        fs::write(target.join("old"), "old").unwrap();
        fs::write(staging.join("new"), "new").unwrap();
        (root, target, staging)
    }

    #[tokio::test]
    async fn prepare_and_backup_retry_before_moving_the_previous_install() {
        let (_root, target, staging) = fixture();
        let prepare = Cell::new(true);
        let backup = Cell::new(true);
        let context = managed_node_context(None);
        DirectorySwap {
            context: &context,
            windows: true,
            rename: |source: &Path, destination: &Path| {
                if source == staging && prepare.replace(false) {
                    assert!(target.join("old").exists());
                    return Err(io::Error::from_raw_os_error(32));
                }
                if source == target && backup.replace(false) {
                    assert!(target.join("old").exists());
                    return Err(io::Error::from_raw_os_error(5));
                }
                fs::rename(source, destination)
            },
        }
        .install(&target, &staging)
        .await
        .unwrap();
        assert!(!prepare.get() && !backup.get());
        assert!(target.join("new").exists());
    }

    #[tokio::test]
    async fn switch_timeout_retries_rollback_independently() {
        let (_root, target, staging) = fixture();
        let rollback = Cell::new(true);
        let context = managed_node_context(None);
        let error = DirectorySwap {
            context: &context,
            windows: true,
            rename: |source: &Path, destination: &Path| {
                if destination == target && (source.ends_with("ready") || rollback.replace(false)) {
                    return Err(io::Error::from_raw_os_error(32));
                }
                fs::rename(source, destination)
            },
        }
        .install(&target, &staging)
        .await
        .unwrap_err();
        assert!(error.to_string().contains("700ms"));
        assert!(error.to_string().contains("previous installation restored"));
        assert!(!rollback.get());
        assert!(target.join("old").exists());
    }

    #[tokio::test]
    async fn unexpected_destination_preserves_recovery_directory_and_primary_error() {
        let (_root, target, staging) = fixture();
        let context = managed_node_context(None);
        let error = DirectorySwap {
            context: &context,
            windows: true,
            rename: |source: &Path, destination: &Path| {
                if destination == target {
                    fs::create_dir(&target)?;
                    fs::write(target.join("unexpected"), "other")?;
                    return Err(io::Error::other("switch failed"));
                }
                fs::rename(source, destination)
            },
        }
        .install(&target, &staging)
        .await
        .unwrap_err()
        .to_string();
        assert!(error.contains("switch failed; rollback failed"));
        let (_, backup) = error.split_once("Recovery path: ").unwrap();
        assert!(Path::new(backup).join("old").exists());
        assert!(target.join("unexpected").exists());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn sweep_only_expired_workspaces_owned_by_this_app() {
        let (_root, target, _staging) = fixture();
        let context = managed_node_context(None);
        let parent = target.with_file_name(".staging");
        let expired = create_staging(&parent, "codex").unwrap();
        let recent = create_staging(&parent, "codex").unwrap();
        let other = create_staging(&parent, "codex-other").unwrap();
        let unknown = parent.join("codex-other");
        fs::create_dir(&unknown).unwrap();
        for directory in [&expired, &other, &unknown] {
            fs::File::open(directory)
                .unwrap()
                .set_modified(std::time::UNIX_EPOCH)
                .unwrap();
        }
        prepare_parent(&target, &context).await.unwrap();
        assert!(!expired.exists());
        assert!(recent.exists() && other.exists() && unknown.exists());
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn windows_sharing_violation_recovers_after_directory_handle_closes() {
        use std::{
            os::windows::fs::OpenOptionsExt,
            sync::{Arc, Mutex},
        };
        let (_root, target, staging) = fixture();
        let handle = fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .custom_flags(0x02000000)
            .open(&staging)
            .unwrap();
        let lock = Arc::new(Mutex::new(Some(handle)));
        let held = Arc::clone(&lock);
        let context = managed_node_context(Some(Arc::new(move |_, message| {
            if message.contains("[prepare]") {
                held.lock().unwrap().take();
            }
        })));
        replace(&target, &staging, &context).await.unwrap();
        assert!(lock.lock().unwrap().is_none());
        assert!(target.join("new").exists());
    }
}
