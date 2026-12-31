use crate::{
    error::RepositoryOperationError,
    runtime_path::{
        file_access_scope_mode, resolve_runtime_path, FileAccessScopeMode, RuntimePathError,
    },
};
use controlled_instance_protocol::{
    RepositoryDirectoryEntry, RepositoryFileContent, RepositoryFileKind, RepositoryFileMode,
    RepositoryPathKind, RepositoryPathSearchEntry, RuntimeFileDirectoryListing, RuntimeFileDrive,
    RuntimeFileDrives, RuntimeFileMutationResult, RuntimeFileSearchResult,
};
use sha2::{Digest, Sha256};
#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;
use std::{
    collections::VecDeque,
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
};

const DEFAULT_MAX_FILE_BYTES: u64 = 4 * 1024 * 1024;
const DEFAULT_SEARCH_DEPTH: usize = 12;
const DEFAULT_SEARCH_VISITED: usize = 10_000;

#[derive(Debug, Clone)]
pub struct RuntimeFileService {
    base: PathBuf,
    max_file_bytes: u64,
}

impl RuntimeFileService {
    pub fn new(base: impl Into<PathBuf>) -> Result<Self, RepositoryOperationError> {
        let base = fs::canonicalize(base.into()).map_err(|_| {
            RepositoryOperationError::new(
                "RUNTIME_FILES_BASE_INACCESSIBLE",
                "The session directory is not accessible.",
            )
        })?;
        if !base.is_dir() {
            return Err(RepositoryOperationError::new(
                "RUNTIME_FILES_BASE_INACCESSIBLE",
                "The session directory is not accessible.",
            ));
        }
        Ok(Self {
            base,
            max_file_bytes: DEFAULT_MAX_FILE_BYTES,
        })
    }

    pub fn list(
        &self,
        input: &str,
    ) -> Result<RuntimeFileDirectoryListing, RepositoryOperationError> {
        let absolute = self.resolve(input, true)?;
        let metadata = fs::metadata(&absolute).map_err(file_io_error)?;
        if !metadata.is_dir() {
            return Err(RepositoryOperationError::new(
                "RUNTIME_FILES_PATH_INVALID",
                "Directory path does not identify a directory.",
            ));
        }
        let entries = self.entries_for(&absolute)?;
        Ok(RuntimeFileDirectoryListing {
            path: absolute.to_string_lossy().into_owned(),
            snapshot_id: directory_version(&entries),
            entries,
        })
    }

    pub fn drives(&self) -> RuntimeFileDrives {
        if file_access_scope_mode() == FileAccessScopeMode::InstanceDirectory {
            return RuntimeFileDrives {
                drives: vec![root_runtime_file_drive(&self.base)],
            };
        }
        runtime_file_drives()
    }

    pub fn search(
        &self,
        input: &str,
        query: &str,
        limit: usize,
    ) -> Result<RuntimeFileSearchResult, RepositoryOperationError> {
        let root = self.resolve(input, true)?;
        let metadata = fs::metadata(&root).map_err(file_io_error)?;
        if !metadata.is_dir() {
            return Err(RepositoryOperationError::new(
                "RUNTIME_FILES_PATH_INVALID",
                "Search path does not identify a directory.",
            ));
        }
        let query = query.trim().to_lowercase();
        if query.is_empty() {
            return Ok(RuntimeFileSearchResult {
                entries: Vec::new(),
                truncated: false,
            });
        }
        let mut entries = Vec::new();
        let mut pending = VecDeque::from([(root, 0usize)]);
        let mut visited = 0usize;
        while let Some((directory, depth)) = pending.pop_front() {
            let Ok(read_dir) = fs::read_dir(&directory) else {
                continue;
            };
            let mut children = read_dir.filter_map(Result::ok).collect::<Vec<_>>();
            children.sort_by(|left, right| {
                left.file_name()
                    .to_string_lossy()
                    .cmp(&right.file_name().to_string_lossy())
            });
            for child in children {
                visited += 1;
                if visited > DEFAULT_SEARCH_VISITED {
                    return Ok(RuntimeFileSearchResult {
                        entries,
                        truncated: true,
                    });
                }
                let name = child.file_name().to_string_lossy().into_owned();
                let Ok(metadata) = fs::symlink_metadata(child.path()) else {
                    continue;
                };
                if metadata.file_type().is_symlink() {
                    continue;
                }
                let kind = if metadata.is_dir() {
                    RepositoryPathKind::Directory
                } else if metadata.is_file() {
                    RepositoryPathKind::File
                } else {
                    continue;
                };
                if name.to_lowercase().contains(&query) {
                    if entries.len() >= limit {
                        return Ok(RuntimeFileSearchResult {
                            entries,
                            truncated: true,
                        });
                    }
                    entries.push(RepositoryPathSearchEntry {
                        name: name.clone(),
                        path: child.path().to_string_lossy().into_owned(),
                        kind,
                    });
                }
                if kind == RepositoryPathKind::Directory && depth < DEFAULT_SEARCH_DEPTH {
                    pending.push_back((child.path(), depth + 1));
                }
            }
        }
        Ok(RuntimeFileSearchResult {
            entries,
            truncated: false,
        })
    }

    pub fn content_path(&self, input: &str) -> Result<PathBuf, RepositoryOperationError> {
        let absolute = self.resolve(input, true)?;
        let metadata = fs::symlink_metadata(&absolute).map_err(file_io_error)?;
        if !metadata.is_file() || metadata.file_type().is_symlink() {
            return Err(RepositoryOperationError::new(
                "RUNTIME_FILES_UNSUPPORTED",
                "Only regular files can be opened.",
            ));
        }
        Ok(absolute)
    }

    pub fn read(&self, input: &str) -> Result<RepositoryFileContent, RepositoryOperationError> {
        let absolute = self.content_path(input)?;
        let metadata = fs::symlink_metadata(&absolute).map_err(file_io_error)?;
        if metadata.len() > self.max_file_bytes {
            return Err(RepositoryOperationError::new(
                "RUNTIME_FILES_FILE_TOO_LARGE",
                format!("File exceeds {} bytes.", self.max_file_bytes),
            ));
        }
        let bytes = fs::read(&absolute).map_err(file_io_error)?;
        if bytes.contains(&0) {
            return Err(RepositoryOperationError::new(
                "RUNTIME_FILES_FILE_BINARY",
                "Binary files cannot be opened in the text editor.",
            ));
        }
        let content = String::from_utf8(bytes.clone()).map_err(|_| {
            RepositoryOperationError::new(
                "RUNTIME_FILES_FILE_BINARY",
                "Binary files cannot be opened in the text editor.",
            )
        })?;
        Ok(RepositoryFileContent {
            path: absolute.to_string_lossy().into_owned(),
            content,
            byte_length: bytes.len() as u64,
            version: file_version(&bytes, &metadata),
            mode: file_mode(&metadata),
        })
    }

    pub fn create(
        &self,
        input: &controlled_instance_protocol::RuntimeFileCreateRequest,
    ) -> Result<RuntimeFileMutationResult, RepositoryOperationError> {
        let absolute = self.resolve(&input.path, false)?;
        let ancestor = nearest_existing_ancestor(&absolute)?;
        self.assert_snapshot(&ancestor, &input.expected_snapshot_id)?;
        if absolute.exists() {
            return Err(RepositoryOperationError::new(
                "RUNTIME_FILES_FILE_EXISTS",
                "File already exists.",
            ));
        }
        let buffer = text_buffer(&input.content, self.max_file_bytes)?;
        let parent = absolute.parent().ok_or_else(parent_missing)?;
        if !parent.is_dir() {
            fs::create_dir_all(parent).map_err(file_io_error)?;
        }
        atomic_write(&absolute, &buffer, 0o600)?;
        Ok(RuntimeFileMutationResult {
            file: Some(self.read(absolute.to_string_lossy().as_ref())?),
            snapshot_id: self.directory_snapshot(parent)?,
        })
    }

    pub fn write(
        &self,
        input: &controlled_instance_protocol::RuntimeFileWriteRequest,
    ) -> Result<RuntimeFileMutationResult, RepositoryOperationError> {
        let absolute = self.resolve(&input.path, true)?;
        let current = self.read(absolute.to_string_lossy().as_ref())?;
        if current.version != input.expected_version {
            return Err(RepositoryOperationError::new(
                "RUNTIME_FILES_FILE_STALE",
                "File changed before it was saved.",
            ));
        }
        let parent = absolute.parent().ok_or_else(parent_missing)?;
        self.assert_snapshot(parent, &input.expected_snapshot_id)?;
        atomic_write(
            &absolute,
            &text_buffer(&input.content, self.max_file_bytes)?,
            file_permissions(&fs::metadata(&absolute).map_err(file_io_error)?),
        )?;
        Ok(RuntimeFileMutationResult {
            file: Some(self.read(absolute.to_string_lossy().as_ref())?),
            snapshot_id: self.directory_snapshot(parent)?,
        })
    }

    pub fn rename(
        &self,
        input: &controlled_instance_protocol::RuntimeFileRenameRequest,
    ) -> Result<RuntimeFileMutationResult, RepositoryOperationError> {
        let source = self.resolve(&input.path, true)?;
        let destination = self.resolve(&input.destination, false)?;
        let current = self.read(source.to_string_lossy().as_ref())?;
        if current.version != input.expected_version {
            return Err(RepositoryOperationError::new(
                "RUNTIME_FILES_FILE_STALE",
                "File changed before it was renamed.",
            ));
        }
        let source_parent = source.parent().ok_or_else(parent_missing)?;
        self.assert_snapshot(source_parent, &input.expected_snapshot_id)?;
        if destination.exists() {
            return Err(RepositoryOperationError::new(
                "RUNTIME_FILES_FILE_EXISTS",
                "Destination already exists.",
            ));
        }
        fs::rename(&source, &destination).map_err(file_io_error)?;
        let destination_parent = destination.parent().ok_or_else(parent_missing)?;
        Ok(RuntimeFileMutationResult {
            file: Some(self.read(destination.to_string_lossy().as_ref())?),
            snapshot_id: self.directory_snapshot(destination_parent)?,
        })
    }

    pub fn delete(
        &self,
        input: &controlled_instance_protocol::RuntimeFileDeleteRequest,
    ) -> Result<RuntimeFileMutationResult, RepositoryOperationError> {
        let absolute = self.resolve(&input.path, true)?;
        let current = self.read(absolute.to_string_lossy().as_ref())?;
        if current.version != input.expected_version {
            return Err(RepositoryOperationError::new(
                "RUNTIME_FILES_FILE_STALE",
                "File changed before it was deleted.",
            ));
        }
        let parent = absolute.parent().ok_or_else(parent_missing)?;
        self.assert_snapshot(parent, &input.expected_snapshot_id)?;
        fs::remove_file(&absolute).map_err(file_io_error)?;
        Ok(RuntimeFileMutationResult {
            file: None,
            snapshot_id: self.directory_snapshot(parent)?,
        })
    }

    fn resolve(&self, input: &str, must_exist: bool) -> Result<PathBuf, RepositoryOperationError> {
        resolve_runtime_path(input, &self.base, must_exist, file_access_scope_mode())
            .map_err(runtime_path_error)
    }

    fn entries_for(
        &self,
        directory: &Path,
    ) -> Result<Vec<RepositoryDirectoryEntry>, RepositoryOperationError> {
        let mut entries = Vec::new();
        let read_dir = fs::read_dir(directory).map_err(file_io_error)?;
        for entry in read_dir {
            let Ok(entry) = entry else {
                continue;
            };
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = entry.path();
            let metadata = fs::symlink_metadata(&path).ok();
            let file_type = metadata
                .as_ref()
                .map(|metadata| metadata.file_type())
                .or_else(|| entry.file_type().ok());
            let kind = match file_type {
                Some(file_type) if file_type.is_symlink() => RepositoryFileKind::Symlink,
                Some(file_type) if file_type.is_file() => RepositoryFileKind::File,
                Some(file_type) if file_type.is_dir() => RepositoryFileKind::Directory,
                _ => RepositoryFileKind::Special,
            };
            let size = (kind == RepositoryFileKind::File)
                .then(|| metadata.as_ref().map(|metadata| metadata.len()))
                .flatten();
            let mode = (kind == RepositoryFileKind::File)
                .then(|| metadata.as_ref().map(file_mode))
                .flatten();
            entries.push(RepositoryDirectoryEntry {
                name,
                path: path.to_string_lossy().into_owned(),
                kind,
                traversable: file_type.is_some_and(|file_type| file_type.is_dir()),
                editable: kind == RepositoryFileKind::File
                    && size.is_some_and(|size| size <= self.max_file_bytes),
                size,
                mode,
            });
        }
        entries.sort_by(|left, right| left.name.cmp(&right.name));
        Ok(entries)
    }

    fn directory_snapshot(&self, directory: &Path) -> Result<String, RepositoryOperationError> {
        Ok(directory_version(&self.entries_for(directory)?))
    }

    fn assert_snapshot(
        &self,
        directory: &Path,
        expected: &str,
    ) -> Result<(), RepositoryOperationError> {
        if self.directory_snapshot(directory)? != expected {
            return Err(RepositoryOperationError::new(
                "RUNTIME_FILES_STATE_STALE",
                "Directory changed after the file list was loaded.",
            ));
        }
        Ok(())
    }
}

pub fn runtime_file_drives() -> RuntimeFileDrives {
    runtime_file_drives_for(cfg!(windows), accessible_directory)
}

pub fn runtime_file_drives_for<F>(windows: bool, is_accessible: F) -> RuntimeFileDrives
where
    F: Fn(&Path) -> bool,
{
    if !windows {
        return RuntimeFileDrives {
            drives: vec![RuntimeFileDrive {
                name: "/".to_string(),
                path: "/".to_string(),
            }],
        };
    }
    let drives = (b'A'..=b'Z')
        .filter_map(|letter| {
            let name = format!("{}:", letter as char);
            let root = format!("{name}\\");
            is_accessible(Path::new(&root)).then(|| RuntimeFileDrive {
                path: format!("{name}/"),
                name,
            })
        })
        .collect();
    RuntimeFileDrives { drives }
}

fn accessible_directory(directory: &Path) -> bool {
    fs::read_dir(directory).is_ok()
}

fn root_runtime_file_drive(directory: &Path) -> RuntimeFileDrive {
    let normalized = directory.to_string_lossy().replace('\\', "/");
    let bytes = normalized.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        let name = format!("{}:", &normalized[..1]);
        return RuntimeFileDrive {
            path: format!("{name}/"),
            name,
        };
    }
    RuntimeFileDrive {
        name: "/".to_string(),
        path: "/".to_string(),
    }
}

fn runtime_path_error(error: RuntimePathError) -> RepositoryOperationError {
    RepositoryOperationError::new(error.code, error.message)
}

fn parent_missing() -> RepositoryOperationError {
    RepositoryOperationError::new(
        "RUNTIME_FILES_PARENT_MISSING",
        "Parent directory does not exist.",
    )
}

fn nearest_existing_ancestor(absolute: &Path) -> Result<PathBuf, RepositoryOperationError> {
    let mut current = absolute.parent().ok_or_else(parent_missing)?.to_path_buf();
    loop {
        match fs::symlink_metadata(&current) {
            Ok(metadata) => {
                if !metadata.is_dir() {
                    return Err(parent_missing());
                }
                return Ok(current);
            }
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
                ) =>
            {
                let Some(parent) = current.parent().map(Path::to_path_buf) else {
                    return Err(parent_missing());
                };
                if parent == current {
                    return Err(parent_missing());
                }
                current = parent;
            }
            Err(error) => return Err(file_io_error(error)),
        }
    }
}

fn atomic_write(absolute: &Path, buffer: &[u8], mode: u32) -> Result<(), RepositoryOperationError> {
    #[cfg(not(unix))]
    let _ = mode;
    let parent = absolute.parent().ok_or_else(parent_missing)?;
    if !parent.is_dir() {
        return Err(parent_missing());
    }
    let name = absolute.file_name().unwrap_or_default().to_string_lossy();
    let temporary = parent.join(format!(
        ".{name}.{}.{}.tmp",
        std::process::id(),
        uuid::Uuid::new_v4()
    ));
    let result = (|| -> Result<(), std::io::Error> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        options.mode(0o600);
        let mut file = options.open(&temporary)?;
        file.write_all(buffer)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temporary, absolute)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(absolute, fs::Permissions::from_mode(mode))?;
        }
        Ok(())
    })();
    let _ = fs::remove_file(&temporary);
    result.map_err(file_io_error)
}

fn file_permissions(metadata: &fs::Metadata) -> u32 {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o777
    }
    #[cfg(not(unix))]
    {
        let _ = metadata;
        0o600
    }
}

fn text_buffer(content: &str, max_bytes: u64) -> Result<Vec<u8>, RepositoryOperationError> {
    if content.contains('\0') {
        return Err(RepositoryOperationError::new(
            "RUNTIME_FILES_FILE_BINARY",
            "Text content cannot contain NUL bytes.",
        ));
    }
    let bytes = content.as_bytes().to_vec();
    if bytes.len() as u64 > max_bytes {
        return Err(RepositoryOperationError::new(
            "RUNTIME_FILES_FILE_TOO_LARGE",
            format!("File exceeds {max_bytes} bytes."),
        ));
    }
    Ok(bytes)
}

fn file_mode(metadata: &fs::Metadata) -> RepositoryFileMode {
    #[cfg(unix)]
    let executable = {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o111 != 0
    };
    #[cfg(not(unix))]
    let executable = {
        let _ = metadata;
        false
    };
    RepositoryFileMode {
        executable,
        git_mode: Some(if executable { "100755" } else { "100644" }.to_string()),
    }
}

fn file_version(buffer: &[u8], metadata: &fs::Metadata) -> String {
    #[cfg(unix)]
    let mode = {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o777
    };
    #[cfg(not(unix))]
    let mode = {
        let _ = metadata;
        0
    };
    let mut hasher = Sha256::new();
    hasher.update(buffer);
    hasher.update(mode.to_string());
    format!("version:{:x}", hasher.finalize())
}

fn directory_version(entries: &[RepositoryDirectoryEntry]) -> String {
    let serialized = serde_json::to_vec(entries).unwrap_or_default();
    let mut hasher = Sha256::new();
    hasher.update(serialized);
    format!("snapshot:{:x}", hasher.finalize())
}

fn file_io_error(error: std::io::Error) -> RepositoryOperationError {
    let code = match error.kind() {
        std::io::ErrorKind::NotFound => "RUNTIME_FILES_FILE_NOT_FOUND",
        std::io::ErrorKind::PermissionDenied => "RUNTIME_FILES_PATH_INACCESSIBLE",
        _ => "RUNTIME_FILES_OPERATION_FAILED",
    };
    RepositoryOperationError::new(code, error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use controlled_instance_protocol::{
        RuntimeFileCreateRequest, RuntimeFileDeleteRequest, RuntimeFileRenameRequest,
        RuntimeFileWriteRequest,
    };

    #[test]
    fn runtime_files_support_absolute_paths_outside_the_session_workspace() {
        let base = tempfile::tempdir().expect("base");
        let outside = tempfile::tempdir().expect("outside");
        let service = RuntimeFileService::new(base.path()).expect("service");
        let outside_path = outside.path().to_string_lossy().into_owned();
        fs::create_dir(outside.path().join(".git")).expect("git directory");
        let listing = service.list(&outside_path).expect("list outside");
        assert_eq!(
            listing.path,
            fs::canonicalize(outside.path())
                .expect("canonical outside")
                .to_string_lossy()
        );
        assert!(listing.entries.iter().any(|entry| entry.name == ".git"));

        let target = outside.path().join("note.txt");
        let created = service
            .create(&RuntimeFileCreateRequest {
                path: target.to_string_lossy().into_owned(),
                content: "first".to_string(),
                expected_snapshot_id: listing.snapshot_id,
            })
            .expect("create");
        let created_file = created.file.expect("created file");
        assert_eq!(created_file.content, "first");

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&target, fs::Permissions::from_mode(0o755)).expect("chmod");
        }
        let executable = service
            .read(target.to_string_lossy().as_ref())
            .expect("read executable");
        let executable_listing = service.list(&outside_path).expect("list executable");
        let written = service
            .write(&RuntimeFileWriteRequest {
                path: target.to_string_lossy().into_owned(),
                content: "second".to_string(),
                expected_version: executable.version,
                expected_snapshot_id: executable_listing.snapshot_id,
            })
            .expect("write");
        let written_file = written.file.expect("written file");
        assert_eq!(written_file.content, "second");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&target)
                    .expect("metadata")
                    .permissions()
                    .mode()
                    & 0o777,
                0o755
            );
        }

        let renamed_path = outside.path().join("renamed.txt");
        let renamed = service
            .rename(&RuntimeFileRenameRequest {
                path: target.to_string_lossy().into_owned(),
                destination: renamed_path.to_string_lossy().into_owned(),
                expected_version: written_file.version,
                expected_snapshot_id: service
                    .list(&outside_path)
                    .expect("list before rename")
                    .snapshot_id,
            })
            .expect("rename");
        let renamed_file = renamed.file.expect("renamed file");
        assert_eq!(
            renamed_file.path,
            fs::canonicalize(&renamed_path)
                .expect("canonical renamed")
                .to_string_lossy()
        );

        service
            .delete(&RuntimeFileDeleteRequest {
                path: renamed_path.to_string_lossy().into_owned(),
                expected_version: renamed_file.version,
                expected_snapshot_id: service
                    .list(&outside_path)
                    .expect("list before delete")
                    .snapshot_id,
                confirm: true,
            })
            .expect("delete");
        assert!(!renamed_path.exists());
    }

    #[test]
    fn runtime_file_drives_enumerate_accessible_windows_roots() {
        let drives = runtime_file_drives_for(true, |path| {
            path == Path::new("C:\\") || path == Path::new("E:\\")
        });
        assert_eq!(
            drives.drives,
            vec![
                RuntimeFileDrive {
                    name: "C:".to_string(),
                    path: "C:/".to_string(),
                },
                RuntimeFileDrive {
                    name: "E:".to_string(),
                    path: "E:/".to_string(),
                },
            ]
        );
        let posix = runtime_file_drives_for(false, |_| true);
        assert_eq!(
            posix.drives,
            vec![RuntimeFileDrive {
                name: "/".to_string(),
                path: "/".to_string(),
            }]
        );
    }

    #[test]
    fn create_recursively_creates_missing_parent_directories() {
        let base = tempfile::tempdir().expect("base");
        let service = RuntimeFileService::new(base.path()).expect("service");
        let base_path = base.path().to_string_lossy().into_owned();
        let root = service.list(&base_path).expect("root listing");

        let target = base.path().join("nested").join("deep").join("new.txt");
        let created = service
            .create(&RuntimeFileCreateRequest {
                path: target.to_string_lossy().into_owned(),
                content: "nested".to_string(),
                expected_snapshot_id: root.snapshot_id.clone(),
            })
            .expect("create nested");
        assert_eq!(created.file.as_ref().expect("file").content, "nested");
        assert_eq!(fs::read_to_string(&target).expect("read"), "nested");
        let parent = target.parent().expect("parent");
        let parent_listing = service
            .list(parent.to_string_lossy().as_ref())
            .expect("parent listing");
        assert_eq!(created.snapshot_id, parent_listing.snapshot_id);

        let duplicate = service
            .create(&RuntimeFileCreateRequest {
                path: target.to_string_lossy().into_owned(),
                content: "duplicate".to_string(),
                expected_snapshot_id: parent_listing.snapshot_id,
            })
            .expect_err("duplicate file");
        assert_eq!(duplicate.code, "RUNTIME_FILES_FILE_EXISTS");

        let stale = service
            .create(&RuntimeFileCreateRequest {
                path: base
                    .path()
                    .join("stale")
                    .join("new.txt")
                    .to_string_lossy()
                    .into_owned(),
                content: String::new(),
                expected_snapshot_id: root.snapshot_id,
            })
            .expect_err("stale ancestor snapshot");
        assert_eq!(stale.code, "RUNTIME_FILES_STATE_STALE");
        assert!(!base.path().join("stale").exists());

        fs::write(base.path().join("file.txt"), "existing").expect("existing file");
        let with_file = service.list(&base_path).expect("listing with file");
        let missing_parent = service
            .create(&RuntimeFileCreateRequest {
                path: base
                    .path()
                    .join("file.txt")
                    .join("child.txt")
                    .to_string_lossy()
                    .into_owned(),
                content: String::new(),
                expected_snapshot_id: with_file.snapshot_id,
            })
            .expect_err("file ancestor is not a directory");
        assert_eq!(missing_parent.code, "RUNTIME_FILES_PARENT_MISSING");
    }

    #[cfg(unix)]
    #[test]
    fn listing_keeps_children_whose_metadata_cannot_be_inspected() {
        use std::os::unix::fs::PermissionsExt;
        if unsafe { libc::geteuid() } == 0 {
            return;
        }
        let base = tempfile::tempdir().expect("base");
        let directory = base.path().join("restricted");
        fs::create_dir(&directory).expect("directory");
        fs::write(directory.join("hidden.txt"), "secret").expect("file");
        fs::set_permissions(&directory, fs::Permissions::from_mode(0o400)).expect("chmod");
        let service = RuntimeFileService::new(base.path()).expect("service");
        let result = service.list(directory.to_string_lossy().as_ref());
        let _ = fs::set_permissions(&directory, fs::Permissions::from_mode(0o700));
        let listing = result.expect("listing should tolerate metadata failures");
        let entry = listing
            .entries
            .iter()
            .find(|entry| entry.name == "hidden.txt")
            .expect("entry should remain visible");
        assert!(!entry.editable);
        assert_eq!(entry.size, None);
    }

    #[cfg(unix)]
    #[test]
    fn listing_maps_unreadable_directory_to_path_inaccessible() {
        use std::os::unix::fs::PermissionsExt;
        if unsafe { libc::geteuid() } == 0 {
            return;
        }
        let base = tempfile::tempdir().expect("base");
        let directory = base.path().join("unreadable");
        fs::create_dir(&directory).expect("directory");
        fs::set_permissions(&directory, fs::Permissions::from_mode(0o111)).expect("chmod");
        let service = RuntimeFileService::new(base.path()).expect("service");
        let result = service.list(directory.to_string_lossy().as_ref());
        let _ = fs::set_permissions(&directory, fs::Permissions::from_mode(0o700));
        let error = result.expect_err("unreadable directory should fail");
        assert_eq!(error.code, "RUNTIME_FILES_PATH_INACCESSIBLE");
    }
}
