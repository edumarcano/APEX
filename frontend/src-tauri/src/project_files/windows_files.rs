use super::{Format, Kind, Preview, Source};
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
        .set_title("Attach a Markdown or text file")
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
    read_document(file, format)?;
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

fn binding_path(directory: &Path, id: Uuid) -> PathBuf {
    directory.join(format!("{id}.json"))
}

pub(super) fn preview(
    directory: PathBuf,
    project_id: &str,
    reference_id: &str,
    source: &Source,
) -> Result<Preview, &'static str> {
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
    let (file, final_path) = open_document(path)?;
    if filename != source.filename || final_path != binding.final_path {
        return Err("missing");
    }
    read_document(file, format)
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
        _ => return Err("unsupported"),
    };
    Ok((filename.to_owned(), format))
}

fn open_document(path: &Path) -> Result<(File, String), &'static str> {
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
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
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

fn read_document(file: File, format: Format) -> Result<Preview, &'static str> {
    if file.metadata().map_err(|_| "missing")?.len() > MAX_BYTES {
        return Err("oversized");
    }
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "missing")?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("oversized");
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
