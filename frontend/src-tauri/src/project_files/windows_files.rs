use super::{Format, Kind, Preview, Source};
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{ImageDecoder, ImageFormat, ImageReader};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    mem::size_of,
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle},
    },
    path::{Component, Path, PathBuf, Prefix},
    ptr::{null, null_mut},
};
use tauri::WebviewWindow;
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;
use windows_sys::{
    Wdk::{
        Foundation::OBJECT_ATTRIBUTES,
        Storage::FileSystem::{
            NtCreateFile, FILE_NON_DIRECTORY_FILE, FILE_OPEN, FILE_SYNCHRONOUS_IO_NONALERT,
        },
    },
    Win32::{
        Foundation::{HANDLE, OBJ_CASE_INSENSITIVE, OBJ_DONT_REPARSE, UNICODE_STRING},
        Storage::FileSystem::{
            GetDriveTypeW, GetFileInformationByHandle, GetFileType, GetFinalPathNameByHandleW,
            BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT, FILE_GENERIC_READ,
            FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_TYPE_DISK, VOLUME_NAME_GUID,
        },
        System::{
            WindowsProgramming::{DRIVE_FIXED, DRIVE_REMOVABLE},
            IO::IO_STATUS_BLOCK,
        },
    },
};

const DOCUMENTS: &[&str] = &[
    "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp",
];
const IMAGES: &[&str] = &["jpg", "jpeg", "png"];
const MAX_IMAGE: u64 = 16 * 1024 * 1024;
const MAX_BYTES: u64 = 512 * 1024;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Binding {
    project_id: String,
    reference_id: String,
    path: String,
    final_path: String,
}

pub(super) async fn pick(window: &WebviewWindow) -> Result<Option<PathBuf>, &'static str> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    window
        .dialog()
        .file()
        .set_parent(window)
        .set_title("Attach a project file")
        .add_filter(
            "Supported files",
            &[&["md", "markdown", "txt"][..], IMAGES, DOCUMENTS].concat(),
        )
        .add_filter("Images", IMAGES)
        .add_filter("Documents", DOCUMENTS)
        .add_filter("Markdown and text", &["md", "markdown", "txt"])
        .pick_file(move |selection| {
            let _ = sender.send(selection);
        });
    receiver
        .await
        .map_err(|_| "unavailable")?
        .map(|selection| selection.into_path().map_err(|_| "unsupported"))
        .transpose()
}

pub(super) fn prepare(
    path: PathBuf,
    binding_id: Uuid,
    project_id: String,
    reference_id: String,
) -> Result<(Source, Binding), &'static str> {
    let (filename, format) = file_format(&path)?;
    let (file, final_path) = open_document(&path)?;
    if !matches!(format, Format::External) {
        read_document(file, format)?;
    }
    let binding = Binding {
        project_id,
        reference_id,
        path: path
            .into_os_string()
            .into_string()
            .map_err(|_| "unsupported")?,
        final_path,
    };
    Ok((
        Source {
            kind: Kind::LocalFile,
            binding_id,
            filename,
        },
        binding,
    ))
}

pub(super) fn save(
    directory: PathBuf,
    binding_id: Uuid,
    binding: Binding,
) -> Result<(), &'static str> {
    fs::create_dir_all(&directory).map_err(|_| "unavailable")?;
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(binding_path(&directory, binding_id))
        .map_err(|_| "unavailable")?;
    // Publish the handle to the renderer only after the immutable entry is durable.
    let bytes = serde_json::to_vec(&binding).map_err(|_| "unavailable")?;
    file.write_all(&bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| "unavailable")
}

// A grant write must not recreate the sidecar after a successful retirement.
static GRANT_WRITES: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub(super) fn retire(directory: &Path, project: &str, id: Uuid) -> bool {
    let Ok(_guard) = GRANT_WRITES.lock() else {
        return false;
    };
    let path = binding_path(directory, id);
    match fs::read(&path) {
        Ok(bytes) => match serde_json::from_slice::<Binding>(&bytes) {
            Ok(binding) if binding.project_id == project => {}
            _ => return false,
        },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return false,
    }
    // Keep the ownership record until the grant is gone. A lost acknowledgement
    // can replay the same cleanup after either file has already been removed.
    let remove = |path| match fs::remove_file(path) {
        Ok(()) => true,
        Err(error) => error.kind() == std::io::ErrorKind::NotFound,
    };
    remove(directory.join(format!("{id}.lynx"))) && remove(path)
}

fn binding_path(directory: &Path, id: Uuid) -> PathBuf {
    directory.join(format!("{id}.json"))
}

pub(super) fn preview(
    directory: PathBuf,
    project_id: &str,
    reference_id: &str,
    source: &Source,
) -> Result<Preview, &'static str> {
    let (file, format, _) = resolve(directory, project_id, reference_id, source, false)?;
    read_document(file, format)
}

fn resolve(
    directory: PathBuf,
    project_id: &str,
    reference_id: &str,
    source: &Source,
    launching: bool,
) -> Result<(File, Format, PathBuf), &'static str> {
    let mut bytes = Vec::new();
    File::open(binding_path(&directory, source.binding_id))
        .map_err(|_| "missing")?
        .take(512 * 1024)
        .read_to_end(&mut bytes)
        .map_err(|_| "missing")?;
    let binding: Binding = serde_json::from_slice(&bytes).map_err(|_| "missing")?;
    if binding.project_id != project_id || binding.reference_id != reference_id {
        return Err("missing");
    }
    let path = Path::new(&binding.path);
    let (filename, format) = file_format(path)?;
    if launching && !matches!(format, Format::External) {
        return Err("unsupported");
    }
    let (file, final_path) = open_checked(path, launching)?;
    if filename != source.filename || final_path != binding.final_path {
        return Err("missing");
    }
    Ok((file, format, path.to_owned()))
}

pub(super) struct ExternalDocument {
    file: File,
    path: PathBuf,
}

pub(super) fn external(
    directory: PathBuf,
    project_id: &str,
    reference_id: &str,
    source: &Source,
) -> Result<ExternalDocument, &'static str> {
    let (file, _, path) = resolve(directory, project_id, reference_id, source, true)?;
    Ok(ExternalDocument { file, path })
}

impl ExternalDocument {
    fn launch(
        self,
        open: impl FnOnce(&Path) -> Result<(), &'static str>,
    ) -> Result<(), &'static str> {
        // Use the normalized DOS name from the held handle. Reject short aliases
        // and paths the shell could normalize differently from the native open.
        let mut name = vec![0u16; 32768];
        // SAFETY: The file owns the live handle and name is a writable buffer.
        let len = unsafe {
            GetFinalPathNameByHandleW(
                self.file.as_raw_handle(),
                name.as_mut_ptr(),
                name.len() as u32,
                0,
            )
        } as usize;
        if len == 0 || len >= name.len() {
            return Err("missing");
        }
        let name = String::from_utf16(&name[..len]).map_err(|_| "unsupported")?;
        let dos = name.strip_prefix(r"\\?\").ok_or("unsupported")?;
        let raw = self.path.to_str().ok_or("unsupported")?;
        if !dos.eq_ignore_ascii_case(raw.strip_prefix(r"\\?\").unwrap_or(raw))
            || dos.split('\\').any(|part| part.ends_with([' ', '.']))
        {
            return Err("unsupported");
        }
        open(Path::new(dos))
    }

    pub(super) fn open(self) -> Result<(), &'static str> {
        self.launch(|path| {
            use windows_sys::Win32::UI::{
                Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL,
            };
            let name: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
            // SAFETY: Both strings are terminated and live through the call. No
            // parameters or shell command are accepted from the webview.
            let result = unsafe {
                ShellExecuteW(
                    null_mut(),
                    windows_sys::w!("open"),
                    name.as_ptr(),
                    null(),
                    null(),
                    SW_SHOWNORMAL,
                )
            };
            if result as isize <= 32 {
                Err("association")
            } else {
                Ok(())
            }
        })
    }
}

fn file_format(path: &Path) -> Result<(String, Format), &'static str> {
    let filename = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("unsupported")?;
    if filename.chars().count() > 255 || filename.chars().any(|char| {
        char.is_control() || "<>:\"/\\|?*".contains(char) || matches!(char,
            '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
    }) {
        return Err("unsupported");
    }
    let format = match filename
        .rsplit_once('.')
        .map(|(_, extension)| extension.to_ascii_lowercase())
        .as_deref()
    {
        Some("md" | "markdown") => Format::Markdown,
        Some("txt") => Format::Text,
        Some(ext) if IMAGES.contains(&ext) => Format::Image,
        Some(ext) if DOCUMENTS.contains(&ext) => Format::External,
        _ => return Err("unsupported"),
    };
    Ok((filename.to_owned(), format))
}

fn open_document(path: &Path) -> Result<(File, String), &'static str> {
    open_checked(path, false)
}

fn open_checked(path: &Path, launching: bool) -> Result<(File, String), &'static str> {
    let mut components = path.components();
    let Some(Component::Prefix(prefix)) = components.next() else {
        return Err("unsupported");
    };
    let (Prefix::Disk(drive) | Prefix::VerbatimDisk(drive)) = prefix.kind() else {
        return Err("unsupported");
    };
    if components.next() != Some(Component::RootDir) {
        return Err("unsupported");
    }
    let mut name: Vec<u16> = format!("\\??\\{}:", char::from(drive))
        .encode_utf16()
        .collect();
    for component in components {
        let Component::Normal(part) = component else {
            return Err("unsupported");
        };
        let segment: Vec<u16> = part.encode_wide().collect();
        if segment
            .iter()
            .any(|&ch| [0, u16::from(b':'), u16::from(b'/'), u16::from(b'\\')].contains(&ch))
            || segment == [u16::from(b'.')]
            || segment == [u16::from(b'.'), u16::from(b'.')]
        {
            return Err("unsupported");
        }
        name.push(u16::from(b'\\'));
        name.extend(segment);
    }
    let length = u16::try_from(name.len() * 2).map_err(|_| "unsupported")?;
    let mut filename = UNICODE_STRING {
        Length: length,
        MaximumLength: length,
        Buffer: name.as_mut_ptr(),
    };
    let mut handle: HANDLE = null_mut();
    let root = [u16::from(drive), u16::from(b':'), u16::from(b'\\'), 0];
    // SAFETY: All pointers remain live for the calls. NtCreateFile gives ownership of
    // one synchronous disk handle on success. OBJ_DONT_REPARSE rejects redirects in
    // parent components as well as at the leaf before the bytes can be opened.
    let file = unsafe {
        if !matches!(GetDriveTypeW(root.as_ptr()), DRIVE_FIXED | DRIVE_REMOVABLE) {
            return Err("unsupported");
        }
        let attrs = OBJECT_ATTRIBUTES {
            Length: size_of::<OBJECT_ATTRIBUTES>() as u32,
            RootDirectory: null_mut(),
            ObjectName: &mut filename,
            Attributes: OBJ_CASE_INSENSITIVE | OBJ_DONT_REPARSE,
            SecurityDescriptor: null_mut(),
            SecurityQualityOfService: null_mut(),
        };
        let mut status = IO_STATUS_BLOCK::default();
        let result = NtCreateFile(
            &mut handle,
            FILE_GENERIC_READ,
            &attrs,
            &mut status,
            null(),
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | if launching { 0 } else { FILE_SHARE_DELETE },
            FILE_OPEN,
            FILE_NON_DIRECTORY_FILE | FILE_SYNCHRONOUS_IO_NONALERT,
            null(),
            0,
        );
        if result < 0 || handle.is_null() {
            return Err("missing");
        }
        File::from_raw_handle(handle)
    };
    let handle = file.as_raw_handle();
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    let mut final_path = vec![0u16; 32768];
    // SAFETY: The file owns the handle and both output buffers are writable.
    let final_len = unsafe {
        if GetFileType(handle) != FILE_TYPE_DISK
            || GetFileInformationByHandle(handle, &mut info) == 0
            || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
            || info.nNumberOfLinks != 1
        {
            return Err("unsupported");
        }
        GetFinalPathNameByHandleW(
            handle,
            final_path.as_mut_ptr(),
            final_path.len() as u32,
            VOLUME_NAME_GUID,
        ) as usize
    };
    if final_len == 0 || final_len >= final_path.len() {
        return Err("unsupported");
    }
    let final_path = String::from_utf16(&final_path[..final_len]).map_err(|_| "unsupported")?;
    Ok((file, final_path))
}

fn image_preview(bytes: Vec<u8>) -> Result<Preview, &'static str> {
    use std::io::Cursor;
    let format = image::guess_format(&bytes).map_err(|_| "unsupported")?;
    if !matches!(format, ImageFormat::Jpeg | ImageFormat::Png) {
        return Err("unsupported");
    }
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(128 * 1024 * 1024);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().map_err(|_| "unsupported")?;
    let (w, h) = decoder.dimensions();
    if w.max(h) > 8192
        || u64::from(w) * u64::from(h) > 20_000_000
        || decoder.total_bytes() > 96 * 1024 * 1024
    {
        return Err("oversized");
    }
    let orientation = decoder.orientation().map_err(|_| "unsupported")?;
    let mut image = image::DynamicImage::from_decoder(decoder).map_err(|_| "unsupported")?;
    image.apply_orientation(orientation);
    if image.width().max(image.height()) > 2048 {
        image = image.thumbnail(2048, 2048);
    }
    let mut output = Cursor::new(Vec::new());
    image
        .to_rgba8()
        .write_to(&mut output, ImageFormat::Png)
        .map_err(|_| "unsupported")?;
    Ok(Preview {
        format: Format::Image,
        text: STANDARD.encode(output.into_inner()),
    })
}

fn read_document(file: File, format: Format) -> Result<Preview, &'static str> {
    let limit = match format {
        Format::External => return Err("unsupported"),
        Format::Image => MAX_IMAGE,
        _ => MAX_BYTES,
    };
    if file.metadata().map_err(|_| "missing")?.len() > limit {
        return Err("oversized");
    }
    let mut bytes = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "missing")?;
    if bytes.len() as u64 > limit {
        return Err("oversized");
    }
    if matches!(format, Format::Image) {
        return image_preview(bytes);
    }
    let text = String::from_utf8(bytes).map_err(|_| "unsupported")?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    if text.contains('\0') {
        return Err("unsupported");
    }
    Ok(Preview {
        format,
        text: text.to_owned(),
    })
}

// A path can be reused after a replacement. Grant access to the file object
// opened through the saved binding, never to the pathname alone.
fn identity(file: &File) -> Result<[u32; 5], &'static str> {
    let mut info = std::mem::MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::uninit();
    // SAFETY: file owns a live handle and the API initializes info on success.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) } == 0 {
        return Err("missing");
    }
    let info = unsafe { info.assume_init() };
    if info.nFileIndexHigh == 0 && info.nFileIndexLow == 0 {
        return Err("unsupported");
    }
    Ok([
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow,
        info.ftCreationTime.dwHighDateTime,
        info.ftCreationTime.dwLowDateTime,
    ])
}

pub(super) fn permission(
    dir: &Path,
    project: &str,
    reference: &str,
    source: &Source,
    allow: Option<bool>,
) -> Result<bool, &'static str> {
    let _guard = GRANT_WRITES.lock().map_err(|_| "unavailable")?;
    let key = dir.join(format!("{}.lynx", source.binding_id));
    if allow == Some(false) {
        return match fs::remove_file(key) {
            Ok(_) => Ok(false),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
            _ => Err("unavailable"),
        };
    }
    if allow.is_none() && !key.exists() {
        return Ok(false);
    }
    let (file, format, _) = resolve(dir.to_owned(), project, reference, source, false)?;
    if !matches!(format, Format::Text | Format::Markdown) {
        return Err("unsupported");
    }
    let bytes = serde_json::to_vec(&(project, reference, source, identity(&file)?))
        .map_err(|_| "missing")?;
    if allow == Some(true) {
        fs::write(&key, &bytes).map_err(|_| "unavailable")?;
    }
    Ok(fs::read(key).map_err(|_| "missing")? == bytes)
}

pub(super) fn excerpt(
    dir: &Path,
    project: &str,
    reference: &str,
    source: &Source,
    query: &str,
) -> Result<Option<String>, &'static str> {
    let (file, format, _) = resolve(dir.to_owned(), project, reference, source, false)?;
    let held = identity(&file)?;
    let key = dir.join(format!("{}.lynx", source.binding_id));
    let expected =
        serde_json::to_vec(&(project, reference, source, held)).map_err(|_| "missing")?;
    let valid = || -> Result<bool, &'static str> {
        let (current, _, _) = resolve(dir.to_owned(), project, reference, source, false)?;
        Ok(identity(&current)? == held && fs::read(&key).is_ok_and(|value| value == expected))
    };
    if !valid()? {
        return Ok(None);
    }
    let text = read_document(file, format)?.text;
    if !valid()? {
        return Ok(None);
    }
    let folded = text.to_lowercase();
    let Some(offset) = folded.find(&query.to_lowercase()) else {
        return Ok(None);
    };
    let start = folded[..offset].chars().count().saturating_sub(50);
    Ok(Some(text.chars().skip(start).take(2500).collect()))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("apex-project-file-{}", Uuid::new_v4()));
            fs::create_dir(&root).unwrap();
            Self(root)
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_failed_grant_removal_keeps_the_binding_for_retry() {
        let fixture = Fixture::new();
        let dir = &fixture.0;
        let original = dir.join("Note.md");
        fs::write(&original, "Text").unwrap();
        let id = Uuid::new_v4();
        let (_, binding) = prepare(original, id, "p".into(), "r".into()).unwrap();
        save(dir.clone(), id, binding).unwrap();
        let grant = dir.join(format!("{id}.lynx"));
        fs::create_dir(&grant).unwrap();
        assert!(!retire(dir, "p", id));
        assert!(binding_path(dir, id).exists());
        fs::remove_dir(&grant).unwrap();
        assert!(retire(dir, "p", id));
        assert!(retire(dir, "p", id));
        assert!(!binding_path(dir, id).exists());
    }

    #[test]
    fn lynx_requires_a_separate_grant_and_rejects_same_path_replacement() {
        let fixture = Fixture::new();
        let original = fixture.0.join("Plan.md");
        fs::write(&original, "First version").unwrap();
        let dir = fixture.0.join("profile");
        let id = Uuid::new_v4();
        let (source, binding) = prepare(original.clone(), id, "p".into(), "r".into()).unwrap();
        save(dir.clone(), id, binding).unwrap();
        let read = || excerpt(&dir, "p", "r", &source, "version").unwrap();
        let grant = |enabled| permission(&dir, "p", "r", &source, Some(enabled)).unwrap();
        assert!(read().is_none());
        assert!(grant(true));
        assert_eq!(read().as_deref(), Some("First version"));
        assert!(excerpt(&dir, "p", "other", &source, "").is_err());
        assert!(!grant(false));
        assert!(read().is_none());
        assert!(grant(true));
        let new_file = fixture.0.join("replacement.md");
        fs::write(&new_file, "Private version").unwrap();
        fs::rename(new_file, &original).unwrap();
        assert!(read().is_none());
        assert!(!permission(&dir, "p", "r", &source, None).unwrap());
    }

    #[test]
    fn preview_reopens_the_selected_location_and_requires_its_profile_and_reference() {
        let fixture = Fixture::new();
        let original = fixture.0.join("Plan résumé.md");
        fs::write(&original, "# First version").unwrap();
        let directory = fixture.0.join("profile-a");
        let id = Uuid::new_v4();
        let (source, binding) =
            prepare(original.clone(), id, "project".into(), "reference".into()).unwrap();
        save(directory.clone(), id, binding).unwrap();
        assert_eq!(
            preview(directory.clone(), "project", "reference", &source)
                .unwrap()
                .text,
            "# First version"
        );

        let new_file = fixture.0.join("edited.md");
        fs::write(&new_file, "# Edited version").unwrap();
        fs::rename(new_file, &original).unwrap();
        assert_eq!(
            preview(directory.clone(), "project", "reference", &source)
                .unwrap()
                .text,
            "# Edited version"
        );
        assert_eq!(
            preview(directory.clone(), "other", "reference", &source).err(),
            Some("missing")
        );
        assert_eq!(
            preview(directory.clone(), "project", "other", &source).err(),
            Some("missing")
        );
        assert_eq!(
            preview(fixture.0.join("profile-b"), "project", "reference", &source).err(),
            Some("missing")
        );
        fs::rename(original, fixture.0.join("Moved plan.txt")).unwrap();
        assert_eq!(
            preview(directory, "project", "reference", &source).err(),
            Some("missing")
        );
    }

    #[test]
    fn decodes_fresh_image_pixels_and_rejects_invalid_or_oversized_sources() {
        let fixture = Fixture::new();
        let path = fixture.0.join("Frame.jpg");
        let id = Uuid::new_v4();
        image::RgbImage::new(2400, 120).save(&path).unwrap();
        let (source, binding) = prepare(path.clone(), id, "p".into(), "r".into()).unwrap();
        save(fixture.0.clone(), id, binding).unwrap();
        let read = || preview(fixture.0.clone(), "p", "r", &source);
        let first = read().unwrap();
        assert!(matches!(first.format, Format::Image));
        let decoded = image::load_from_memory(&STANDARD.decode(first.text).unwrap()).unwrap();
        assert_eq!(decoded.width(), 2048);
        assert!(external(fixture.0.clone(), "p", "r", &source).is_err());
        fs::write(&path, b"invalid").unwrap();
        assert_eq!(read().err(), Some("unsupported"));
        image::RgbImage::new(8193, 1)
            .save_with_format(&path, ImageFormat::Png)
            .unwrap();
        assert_eq!(read().err(), Some("oversized"));
        image::RgbImage::new(20, 40)
            .save_with_format(&path, ImageFormat::Png)
            .unwrap();
        assert_eq!(
            image::load_from_memory(&STANDARD.decode(read().unwrap().text).unwrap())
                .unwrap()
                .height(),
            40
        );
        assert!(path.is_file());
    }

    #[test]
    fn external_dispatch_requires_the_original_bound_document_and_releases_it() {
        let fixture = Fixture::new();
        // Windows runners can give TEMP an 8.3 alias, which launch deliberately rejects.
        let path = fs::canonicalize(&fixture.0).unwrap().join("Page notes.pdf");
        fs::write(&path, b"%PDF-1.7").unwrap();
        let id = Uuid::new_v4();
        let (mut source, binding) = prepare(path.clone(), id, "p".into(), "r".into()).unwrap();
        save(fixture.0.clone(), id, binding).unwrap();
        assert!(external(fixture.0.clone(), "other", "r", &source).is_err());
        assert!(external(fixture.0.clone(), "p", "other", &source).is_err());
        assert_eq!(
            preview(fixture.0.clone(), "p", "r", &source).err(),
            Some("unsupported")
        );
        let moved = fixture.0.join("Moved.pdf");
        external(fixture.0.clone(), "p", "r", &source)
            .unwrap()
            .launch(|resolved| {
                assert_eq!(
                    fs::canonicalize(resolved).unwrap(),
                    fs::canonicalize(&path).unwrap()
                );
                assert!(fs::rename(&path, &moved).is_err());
                Ok(())
            })
            .unwrap();
        source.filename = "other.pdf".into();
        assert!(external(fixture.0.clone(), "p", "r", &source).is_err());
        fs::rename(&path, &moved).unwrap();
        assert_eq!(fs::read(moved).unwrap(), b"%PDF-1.7");
        for name in ["a.exe", "a.pdf.lnk", "a.url", "a.svg", "a.docm"] {
            assert!(file_format(&fixture.0.join(name)).is_err());
        }
    }

    #[test]
    fn rejects_unsupported_oversize_and_linked_files_before_exposing_a_preview() {
        let fixture = Fixture::new();
        let text = fixture.0.join("plan.txt");
        fs::write(&text, "fixture").unwrap();
        let hardlink = fixture.0.join("copy.txt");
        fs::hard_link(&text, &hardlink).unwrap();
        assert_eq!(open_document(&hardlink).err(), Some("unsupported"));
        fs::remove_file(hardlink).unwrap();
        let junction = fixture.0.join("junction");
        let target_dir = fixture.0.join("target");
        fs::create_dir(&target_dir).unwrap();
        fs::write(target_dir.join("plan.txt"), "redirected fixture").unwrap();
        assert!(std::process::Command::new("cmd.exe")
            .args(["/d", "/c", "mklink", "/J"])
            .arg(&junction)
            .arg(&target_dir)
            .output()
            .unwrap()
            .status
            .success());
        assert!(open_document(&junction.join("plan.txt")).is_err());
        assert!(open_document(Path::new(r"\\synthetic.invalid\share\plan.txt")).is_err());
        assert!(open_document(Path::new(&format!("{}:stream", text.display()))).is_err());
        File::options()
            .write(true)
            .open(&text)
            .unwrap()
            .set_len(MAX_BYTES + 1)
            .unwrap();
        let (file, _) = open_document(&text).unwrap();
        assert_eq!(read_document(file, Format::Text).err(), Some("oversized"));
        assert!(file_format(&fixture.0.join("sample.html")).is_err());
    }
}
