use std::path::{Path, PathBuf};
use tokio::{
    fs::{self, File, OpenOptions},
    io::{AsyncReadExt, AsyncSeekExt},
};

pub(super) async fn open(image_path: &str, cwd: Option<&str>) -> Option<(&'static str, u64, File)> {
    let cwd = cwd.map(Path::new).filter(|path| path.is_absolute());
    let image_path = Path::new(image_path);
    let image_path = if image_path.is_absolute() {
        image_path.to_owned()
    } else {
        cwd?.join(image_path)
    };
    let canonical = fs::canonicalize(image_path).await.ok()?;
    let mut allowed = false;
    for root in cwd
        .map(Path::to_owned)
        .into_iter()
        .chain([std::env::temp_dir(), PathBuf::from("/tmp")])
        .filter(|path| path.is_absolute())
    {
        if let Ok(root) = fs::canonicalize(root).await {
            if canonical.starts_with(&root) && canonical != root {
                allowed = true;
                break;
            }
        }
    }
    if !allowed {
        return None;
    }
    let expected = fs::symlink_metadata(&canonical).await.ok()?;
    if !expected.is_file() {
        return None;
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    let mut file = options.open(&canonical).await.ok()?;
    let stat = file.metadata().await.ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if stat.dev() != expected.dev() || stat.ino() != expected.ino() {
            return None;
        }
    }
    let size = stat.len();
    if !stat.is_file()
        || !(12..=controlled_instance_protocol::AI_SESSION_MAX_ATTACHMENT_BYTES).contains(&size)
        || fs::canonicalize(&canonical).await.ok()? != canonical
    {
        return None;
    }
    let mut header = [0; 12];
    file.read_exact(&mut header).await.ok()?;
    let mime = match &header {
        header if header.starts_with(b"\x89PNG\r\n\x1a\n") => "image/png",
        header if header.starts_with(b"\xff\xd8\xff") => "image/jpeg",
        header if header.starts_with(b"GIF87a") || header.starts_with(b"GIF89a") => "image/gif",
        header if header.starts_with(b"RIFF") && &header[8..] == b"WEBP" => "image/webp",
        header if header.starts_with(b"BM") => "image/bmp",
        _ => return None,
    };
    file.rewind().await.ok()?;
    Some((mime, size, file))
}
