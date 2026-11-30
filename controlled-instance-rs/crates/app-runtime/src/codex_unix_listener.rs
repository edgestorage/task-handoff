use std::{fs, io, path::Path};

#[cfg(any(target_os = "linux", target_os = "macos"))]
mod platform {
    use super::*;
    use controlled_instance_core::process::process_start_identity;
    use sha2::{Digest, Sha256};
    use std::{
        os::unix::{
            ffi::OsStrExt,
            fs::{FileTypeExt, MetadataExt},
        },
        path::PathBuf,
        time::{Duration, Instant},
    };

    const STOP_TIMEOUT: Duration = Duration::from_millis(750);
    const KILL_TIMEOUT: Duration = Duration::from_secs(1);

    #[derive(PartialEq, Eq)]
    struct Owner {
        pid: u32,
        start: String,
        socket: PathBuf,
        inode: Option<u64>,
    }

    fn stat(path: &Path) -> io::Result<Option<fs::Metadata>> {
        match fs::symlink_metadata(path) {
            Ok(metadata) => Ok(Some(metadata)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    #[cfg(target_os = "linux")]
    fn linux_inode(socket: &Path) -> io::Result<Option<u64>> {
        let data = fs::read("/proc/net/unix")?;
        let mut result = None;
        for line in data.split(|byte| *byte == b'\n') {
            let mut tail = line;
            let mut fields = [&[][..]; 7];
            for field in &mut fields {
                tail = tail.trim_ascii_start();
                let end = tail
                    .iter()
                    .position(u8::is_ascii_whitespace)
                    .unwrap_or(tail.len());
                (*field, tail) = tail.split_at(end);
            }
            if fields[3..6] != [b"00010000".as_slice(), b"0001".as_slice(), b"01".as_slice()]
                || tail.trim_ascii_start() != socket.as_os_str().as_bytes()
            {
                continue;
            }
            let inode = std::str::from_utf8(fields[6])
                .ok()
                .and_then(|field| field.parse().ok())
                .ok_or_else(|| {
                    io::Error::other(format!("Invalid listener inode for {}.", socket.display()))
                })?;
            if result.is_some_and(|prior| prior != inode) {
                return Err(io::Error::other(format!(
                    "More than one listener inode for {}.",
                    socket.display()
                )));
            }
            result = Some(inode);
        }
        Ok(result)
    }

    #[cfg(target_os = "linux")]
    fn platform_owners(socket: &Path, uid: u32) -> io::Result<Vec<(u32, Option<u64>)>> {
        let Some(inode) = linux_inode(socket)? else {
            return Ok(Vec::new());
        };
        let target = format!("socket:[{inode}]");
        let mut owners = Vec::new();
        for entry in fs::read_dir("/proc")? {
            let entry = entry?;
            let Some(pid) = entry
                .file_name()
                .to_str()
                .and_then(|name| name.parse().ok())
            else {
                continue;
            };
            if !stat(&entry.path())?.is_some_and(|metadata| metadata.uid() == uid) {
                continue;
            }
            let descriptors = match fs::read_dir(entry.path().join("fd")) {
                Ok(descriptors) => descriptors,
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::NotFound | io::ErrorKind::PermissionDenied
                    ) =>
                {
                    continue;
                }
                Err(error) if error.raw_os_error() == Some(libc::ESRCH) => continue,
                Err(error) => return Err(error),
            };
            for descriptor in descriptors {
                let descriptor = descriptor?;
                match fs::read_link(descriptor.path()) {
                    Ok(link) if link == Path::new(&target) => {
                        owners.push((pid, Some(inode)));
                        break;
                    }
                    Ok(_) => {}
                    Err(error)
                        if matches!(
                            error.kind(),
                            io::ErrorKind::NotFound | io::ErrorKind::PermissionDenied
                        ) => {}
                    Err(error) if error.raw_os_error() == Some(libc::ESRCH) => {}
                    Err(error) => return Err(error),
                }
            }
        }
        match linux_inode(socket)? {
            None => return Ok(Vec::new()),
            Some(current) if current != inode => {
                return Err(io::Error::other(format!(
                    "Listener changed while inspecting {}.",
                    socket.display()
                )));
            }
            Some(_) => {}
        }
        Ok(owners)
    }

    #[cfg(target_os = "macos")]
    fn platform_owners(socket: &Path, uid: u32) -> io::Result<Vec<(u32, Option<u64>)>> {
        use std::collections::BTreeSet;
        let output = std::process::Command::new("/usr/sbin/lsof")
            .args(["-nP", "-S2", "-a", "-u", &uid.to_string(), "-U", "-F0pfn"])
            .output()?;
        if !output.status.success()
            && !(output.status.code() == Some(1)
                && output.stdout.is_empty()
                && output.stderr.is_empty())
        {
            return Err(io::Error::other(format!(
                "lsof could not inspect {}.",
                socket.display()
            )));
        }
        let mut owners = BTreeSet::new();
        let mut pid: Option<u32> = None;
        for field in output.stdout.split(|byte| *byte == 0) {
            let field = field.strip_prefix(b"\n").unwrap_or(field);
            if let Some(value) = field.strip_prefix(b"p") {
                pid = std::str::from_utf8(value)
                    .ok()
                    .and_then(|value| value.parse().ok());
            }
            if let Some(pid) =
                pid.filter(|_| field.strip_prefix(b"n") == Some(socket.as_os_str().as_bytes()))
            {
                owners.insert(pid);
            }
        }
        Ok(owners.into_iter().map(|pid| (pid, None)).collect())
    }

    fn matching_owner(sockets: &[&Path], uid: u32) -> io::Result<Option<Owner>> {
        let mut owner = None;
        for socket in sockets {
            let Some(info) = stat(socket)? else { continue };
            if !info.file_type().is_socket() || info.uid() != uid {
                return Err(io::Error::other(format!(
                    "Unsafe socket file at {}.",
                    socket.display()
                )));
            }
            for (pid, inode) in platform_owners(socket, uid)? {
                let start = process_start_identity(pid);
                let Some(start) =
                    start.filter(|_| owner.is_none() && pid > 1 && pid != std::process::id())
                else {
                    return Err(io::Error::other(format!(
                        "Cannot confirm the listener for {}.",
                        socket.display()
                    )));
                };
                owner = Some(Owner {
                    pid,
                    start,
                    socket: socket.to_path_buf(),
                    inode,
                });
            }
        }
        if owner.is_none() {
            if let Some(socket) = sockets.iter().find(|socket| {
                stat(socket)
                    .ok()
                    .flatten()
                    .is_some_and(|info| info.file_type().is_socket())
                    && std::os::unix::net::UnixStream::connect(socket).is_ok()
            }) {
                return Err(io::Error::other(format!(
                    "Cannot identify the listener for {}.",
                    socket.display()
                )));
            }
        }
        Ok(owner)
    }

    fn confirm_owner(sockets: &[&Path], uid: u32, owner: &Owner) -> io::Result<bool> {
        match matching_owner(sockets, uid)? {
            None => Ok(false),
            Some(current) if current == *owner => Ok(true),
            Some(_) => Err(io::Error::other(format!(
                "Listener changed while reclaiming {}.",
                owner.socket.display()
            ))),
        }
    }

    fn signal_owner(
        sockets: &[&Path],
        uid: u32,
        owner: &Owner,
        signal: libc::c_int,
    ) -> io::Result<()> {
        if confirm_owner(sockets, uid, owner)?
            && unsafe { libc::kill(owner.pid as libc::pid_t, signal) } != 0
        {
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(libc::ESRCH) {
                return Err(error);
            }
        }
        Ok(())
    }

    fn wait_for_release(
        sockets: &[&Path],
        uid: u32,
        owner: &Owner,
        timeout: Duration,
    ) -> io::Result<bool> {
        let deadline = Instant::now() + timeout;
        while confirm_owner(sockets, uid, owner)? {
            if Instant::now() >= deadline {
                return Ok(false);
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        Ok(true)
    }

    fn remove_if_unchanged(path: &Path, expected: &fs::Metadata) -> io::Result<()> {
        let Some(current) = stat(path)? else {
            return Ok(());
        };
        if current.ino() != expected.ino() || current.dev() != expected.dev() {
            return Err(io::Error::other(format!(
                "Socket path changed while reclaiming {}.",
                path.display()
            )));
        }
        remove_alias(path)
    }

    fn remove_stale_backing(
        backing: &Path,
        uid: u32,
        expected: Option<&fs::Metadata>,
    ) -> io::Result<()> {
        let Some(current) = stat(backing)? else {
            return Ok(());
        };
        if !expected.is_some_and(|expected| {
            current.ino() == expected.ino() && current.dev() == expected.dev()
        }) {
            return Err(io::Error::other(format!(
                "Socket path changed while reclaiming {}.",
                backing.display()
            )));
        }
        if !current.file_type().is_socket() || current.uid() != uid {
            return Err(io::Error::other(format!(
                "Unsafe socket file at {}.",
                backing.display()
            )));
        }
        remove_if_unchanged(backing, &current)
    }

    pub(super) fn prepare(socket: &Path) -> io::Result<()> {
        let uid = unsafe { libc::geteuid() };
        let directory = fs::canonicalize(socket.parent().expect("socket directory"))?;
        let parent = fs::metadata(&directory)?;
        if parent.uid() != uid || parent.mode() & 0o022 != 0 {
            return Err(io::Error::other(format!(
                "Unsafe Codex socket directory: {}.",
                directory.display()
            )));
        }
        let alias = directory.join(socket.file_name().expect("socket filename"));
        let daemon_dir = fs::canonicalize("/tmp")?.join(format!("codex-daemon-{uid}"));
        let backing = daemon_dir.join(hex::encode(Sha256::digest(alias.as_os_str().as_bytes())));
        if stat(&daemon_dir)?
            .is_some_and(|info| !info.is_dir() || info.uid() != uid || info.mode() & 0o777 != 0o700)
        {
            return Err(io::Error::other(format!(
                "Unsafe Codex socket directory: {}.",
                daemon_dir.display()
            )));
        }
        let backing_entry = stat(&backing)?;
        let entry = stat(&alias)?;
        if entry.as_ref().is_some_and(fs::Metadata::is_dir) {
            return Err(io::Error::other(format!(
                "Unsafe Codex socket path at {}.",
                alias.display()
            )));
        }
        if entry.as_ref().is_some_and(|info| info.is_symlink()) && fs::read_link(&alias)? != backing
        {
            return Err(io::Error::other(format!(
                "Unexpected Codex socket link at {}.",
                alias.display()
            )));
        }
        let mut sockets = vec![backing.as_path()];
        if entry
            .as_ref()
            .is_some_and(|info| info.file_type().is_socket())
        {
            sockets.push(alias.as_path());
        }
        let owner = matching_owner(&sockets, uid)?;
        if let Some(owner) = &owner {
            signal_owner(&sockets, uid, owner, libc::SIGTERM)?;
            if !wait_for_release(&sockets, uid, owner, STOP_TIMEOUT)? {
                signal_owner(&sockets, uid, owner, libc::SIGKILL)?;
                if !wait_for_release(&sockets, uid, owner, KILL_TIMEOUT)? {
                    return Err(io::Error::other(format!(
                        "Listener did not release {}.",
                        owner.socket.display()
                    )));
                }
            }
        }
        if let Some(entry) = entry {
            remove_if_unchanged(&alias, &entry)?;
        } else if stat(&alias)?.is_some() {
            return Err(io::Error::other(format!(
                "Socket path changed while reclaiming {}.",
                alias.display()
            )));
        }
        remove_stale_backing(&backing, uid, backing_entry.as_ref())?;
        Ok(())
    }
}

fn remove_alias(socket: &Path) -> io::Result<()> {
    match fs::remove_file(socket) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        rest => rest,
    }
}

pub(crate) fn prepare(socket: &Path) -> io::Result<()> {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    return platform::prepare(socket);
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    return remove_alias(socket);
}

#[cfg(all(test, any(target_os = "linux", target_os = "macos")))]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::{
        io::{BufRead, BufReader},
        os::unix::{ffi::OsStrExt, fs::PermissionsExt, process::ExitStatusExt},
        path::{Path, PathBuf},
        process::{Child, Command, Stdio},
        time::{Duration, Instant},
    };
    use tempfile::TempDir;

    const LISTENER_SCRIPT: &str = r#"import signal,socket,sys,time
if sys.argv[2] == "ignore-term":
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
listener = socket.socket(socket.AF_UNIX)
listener.bind(sys.argv[1])
listener.listen()
print("READY", flush=True)
time.sleep(60)
"#;

    struct Listener {
        child: Child,
    }

    impl Listener {
        fn start(socket: &Path, mode: &str) -> Self {
            let mut child = Command::new("python3")
                .args(["-c", LISTENER_SCRIPT])
                .arg(socket)
                .arg(mode)
                .stdout(Stdio::piped())
                .spawn()
                .expect("spawn Unix listener");
            let stdout = child.stdout.take().expect("listener stdout");
            let mut line = String::new();
            BufReader::new(stdout)
                .read_line(&mut line)
                .expect("read listener readiness");
            assert_eq!(line.trim(), "READY");
            Self { child }
        }

        fn is_running(&mut self) -> bool {
            self.child.try_wait().expect("inspect listener").is_none()
        }
    }

    impl Drop for Listener {
        fn drop(&mut self) {
            if self.child.try_wait().ok().flatten().is_none() {
                let _ = self.child.kill();
                let _ = self.child.wait();
            }
        }
    }

    fn fixture_directory() -> TempDir {
        let directory = tempfile::Builder::new()
            .prefix("task-handoff-codex-reclaim-")
            .tempdir_in(fs::canonicalize("/tmp").expect("canonical temporary directory"))
            .expect("temporary socket directory");
        fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o700))
            .expect("private socket directory");
        directory
    }

    fn backing_path(alias: &Path) -> PathBuf {
        let uid = unsafe { libc::geteuid() };
        let daemon = fs::canonicalize("/tmp")
            .expect("canonical temporary directory")
            .join(format!("codex-daemon-{uid}"));
        match fs::create_dir(&daemon) {
            Ok(()) => {
                fs::set_permissions(&daemon, fs::Permissions::from_mode(0o700))
                    .expect("private daemon directory");
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => panic!("daemon directory: {error}"),
        }
        daemon.join(hex::encode(Sha256::digest(alias.as_os_str().as_bytes())))
    }

    struct SocketCleanup(PathBuf);

    impl Drop for SocketCleanup {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.0);
        }
    }

    fn wait_for_exit(listener: &mut Listener) -> std::process::ExitStatus {
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            if let Some(status) = listener.child.try_wait().expect("inspect listener") {
                return status;
            }
            assert!(Instant::now() < deadline, "listener did not exit");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn reclaims_a_listener_bound_directly_at_the_alias() {
        let directory = fixture_directory();
        let alias = directory.path().join("app-server.sock");
        let mut listener = Listener::start(&alias, "default");

        prepare(&alias).expect("reclaim alias listener");

        assert!(!alias.exists());
        assert!(wait_for_exit(&mut listener).signal().is_some());
        let mut replacement = Listener::start(&alias, "default");
        assert!(replacement.is_running());
    }

    #[test]
    fn finds_the_backing_listener_after_the_alias_is_removed() {
        let directory = fixture_directory();
        let alias = directory.path().join("app-server.sock");
        let backing = backing_path(&alias);
        let _cleanup = SocketCleanup(backing.clone());
        let mut listener = Listener::start(&backing, "default");
        std::os::unix::fs::symlink(&backing, &alias).expect("advertised alias");
        fs::remove_file(&alias).expect("remove advertised alias");

        prepare(&alias).expect("reclaim backing listener");

        assert!(!backing.exists());
        assert!(!alias.exists());
        assert!(wait_for_exit(&mut listener).signal().is_some());
        let mut replacement = Listener::start(&backing, "default");
        assert!(replacement.is_running());
    }

    #[test]
    fn escalates_to_sigkill_when_the_owner_ignores_sigterm() {
        let directory = fixture_directory();
        let alias = directory.path().join("app-server.sock");
        let mut listener = Listener::start(&alias, "ignore-term");

        prepare(&alias).expect("reclaim stubborn listener");

        let status = wait_for_exit(&mut listener);
        assert_eq!(status.signal(), Some(libc::SIGKILL));
        assert!(!alias.exists());
    }

    #[test]
    fn leaves_an_adjacent_listener_untouched() {
        let directory = fixture_directory();
        let target = directory.path().join("app-server.sock");
        let adjacent = directory.path().join("other-app-server.sock");
        let mut target_listener = Listener::start(&target, "default");
        let mut adjacent_listener = Listener::start(&adjacent, "default");

        prepare(&target).expect("reclaim target listener");

        assert!(wait_for_exit(&mut target_listener).signal().is_some());
        assert!(adjacent_listener.is_running());
        assert!(adjacent.exists());
    }

    #[test]
    fn refuses_a_mismatched_alias_symlink_without_signaling_its_target() {
        let directory = fixture_directory();
        let alias = directory.path().join("app-server.sock");
        let listener_path = directory.path().join("unrelated.sock");
        let mut listener = Listener::start(&listener_path, "default");
        std::os::unix::fs::symlink(&listener_path, &alias).expect("mismatched alias");

        let error = prepare(&alias).expect_err("mismatched alias must fail");

        assert!(error.to_string().contains("Unexpected Codex socket link"));
        assert!(listener.is_running());
        assert!(listener_path.exists());
        assert!(alias.is_symlink());
        let _ = fs::remove_file(alias);
    }
}
