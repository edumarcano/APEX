use crate::{state::Phase, validate_caller, verify_runtime, DesktopState};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tauri::{Manager, State, WebviewWindow};
use uuid::Uuid;

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    Production,
    Sandbox,
    Demo,
}

impl Mode {
    fn header(self) -> &'static str {
        match self {
            Self::Production => "production",
            Self::Sandbox => "sandbox",
            Self::Demo => "demo",
        }
    }
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Kind {
    LocalFile,
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Source {
    kind: Kind,
    binding_id: Uuid,
    filename: String,
}

#[derive(Deserialize)]
struct Context {
    revision: u64,
    source: Option<Source>,
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum Format {
    Markdown,
    Text,
    Image,
    External,
}

#[derive(Serialize)]
pub struct Preview {
    format: Format,
    text: String,
}

struct Session<'a> {
    state: &'a DesktopState,
    identity: crate::state::RuntimeIdentity,
    client: reqwest::Client,
    mode: Mode,
}

impl<'a> Session<'a> {
    fn new(state: &'a DesktopState, mode: Mode) -> Result<Self, &'static str> {
        let status = state.snapshot();
        let identity = status
            .runtime
            .filter(|_| status.phase == Phase::Ready)
            .ok_or("stale")?;
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(2))
            .timeout(Duration::from_secs(3))
            .build()
            .map_err(|_| "unavailable")?;
        Ok(Self {
            state,
            identity,
            client,
            mode,
        })
    }

    async fn context(
        &self,
        project_id: &str,
        reference_id: Option<&str>,
    ) -> Result<Context, &'static str> {
        let mut url = reqwest::Url::parse("http://127.0.0.1:8000/api/v1/portfolio/projects")
            .expect("valid loopback URL");
        if project_id.is_empty()
            || matches!(project_id, "." | "..")
            || project_id.contains(['/', '\\'])
        {
            return Err("stale");
        }
        url.path_segments_mut()
            .expect("hierarchical URL")
            .push(project_id)
            .push("attachment-context");
        if let Some(id) = reference_id {
            url.query_pairs_mut().append_pair("reference_id", id);
        }
        verify_runtime(&self.client, &self.identity)
            .await
            .map_err(|_| "stale")?;
        let response = self
            .client
            .get(url)
            .header("X-APEX-Portfolio-Mode", self.mode.header())
            .send()
            .await
            .map_err(|_| "unavailable")?;
        match response.status().as_u16() {
            200 => {}
            404 | 412 => return Err("stale"),
            _ => return Err("unavailable"),
        }
        let mut stream = response.bytes_stream();
        let mut bytes = Vec::new();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|_| "unavailable")?;
            if bytes.len().saturating_add(chunk.len()) > 4096 {
                return Err("unavailable");
            }
            bytes.extend_from_slice(&chunk);
        }
        let current = self.state.snapshot();
        if current.phase != Phase::Ready || current.runtime.as_ref() != Some(&self.identity) {
            return Err("stale");
        }
        serde_json::from_slice(&bytes).map_err(|_| "unavailable")
    }

    #[cfg(windows)]
    fn binding_dir(&self, window: &WebviewWindow) -> Result<std::path::PathBuf, &'static str> {
        Ok(window
            .app_handle()
            .path()
            .app_local_data_dir()
            .map_err(|_| "unavailable")?
            .join("project-file-bindings")
            .join(&self.identity.data_root_fingerprint))
    }
}

#[cfg(windows)]
static IMAGE_OR_TEXT: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

static PICKER: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[tauri::command]
pub async fn desktop_pick_project_file(
    window: WebviewWindow,
    state: State<'_, DesktopState>,
    mode: Mode,
    project_id: String,
    reference_id: Option<String>,
    expected_revision: u64,
) -> Result<Option<Source>, &'static str> {
    validate_caller(&window)?;
    let _picker = PICKER.try_lock().map_err(|_| "busy")?;
    let session = Session::new(&state, mode)?;
    let context = session
        .context(&project_id, reference_id.as_deref())
        .await?;
    if context.revision != expected_revision || (reference_id.is_some() && context.source.is_none())
    {
        return Err("stale");
    }
    let binding_id = Uuid::new_v4();
    if mode != Mode::Production {
        return Ok(Some(Source {
            kind: Kind::LocalFile,
            binding_id,
            filename: "Sample project plan.md".into(),
        }));
    }
    #[cfg(windows)]
    {
        let Some(path) = windows_files::pick(&window).await? else {
            return Ok(None);
        };
        validate_caller(&window)?;
        let directory = session.binding_dir(&window)?;
        let bound_project = project_id.clone();
        let bound_reference = reference_id
            .clone()
            .unwrap_or_else(|| binding_id.to_string());
        let (source, binding) = tokio::task::spawn_blocking(move || {
            windows_files::prepare(path, binding_id, bound_project, bound_reference)
        })
        .await
        .map_err(|_| "unavailable")??;
        if session
            .context(&project_id, reference_id.as_deref())
            .await?
            .revision
            != expected_revision
        {
            return Err("stale");
        }
        validate_caller(&window)?;
        tokio::task::spawn_blocking(move || windows_files::save(directory, binding_id, binding))
            .await
            .map_err(|_| "unavailable")??;
        if session
            .context(&project_id, reference_id.as_deref())
            .await?
            .revision
            != expected_revision
        {
            return Err("stale");
        }
        validate_caller(&window)?;
        Ok(Some(source))
    }
    #[cfg(not(windows))]
    Err("unavailable")
}

#[tauri::command]
pub async fn desktop_preview_project_file(
    window: WebviewWindow,
    state: State<'_, DesktopState>,
    mode: Mode,
    project_id: String,
    reference_id: String,
    binding_id: Uuid,
) -> Result<Preview, &'static str> {
    validate_caller(&window)?;
    let session = Session::new(&state, mode)?;
    let context = session.context(&project_id, Some(&reference_id)).await?;
    let source = context
        .source
        .filter(|source| source.binding_id == binding_id)
        .ok_or("stale")?;
    if mode != Mode::Production {
        return Ok(Preview {
            format: Format::Markdown,
            text:
                "# Sample project plan\n\n- Check the saved reference.\n- Choose a starting point."
                    .into(),
        });
    }
    #[cfg(windows)]
    {
        let directory = session.binding_dir(&window)?;
        let bound_project = project_id.clone();
        let bound_reference = reference_id.clone();
        let bound_source = source.clone();
        let guard = IMAGE_OR_TEXT.try_lock().map_err(|_| "busy")?;
        let preview = tokio::task::spawn_blocking(move || {
            let _guard = guard;
            windows_files::preview(directory, &bound_project, &bound_reference, &bound_source)
        })
        .await
        .map_err(|_| "unavailable")?;
        if session
            .context(&project_id, Some(&reference_id))
            .await?
            .source
            .as_ref()
            != Some(&source)
        {
            return Err("stale");
        }
        validate_caller(&window)?;
        preview
    }
    #[cfg(not(windows))]
    Err("unavailable")
}

#[tauri::command]
pub async fn desktop_open_project_file(
    window: WebviewWindow,
    state: State<'_, DesktopState>,
    mode: Mode,
    project_id: String,
    reference_id: String,
    binding_id: Uuid,
) -> Result<(), &'static str> {
    validate_caller(&window)?;
    if mode != Mode::Production {
        return Err("unsupported");
    }
    #[cfg(windows)]
    {
        let session = Session::new(&state, mode)?;
        let directory = session.binding_dir(&window)?;
        let source = session
            .context(&project_id, Some(&reference_id))
            .await?
            .source
            .filter(|s| s.binding_id == binding_id)
            .ok_or("stale")?;
        let ids = (project_id.clone(), reference_id.clone(), source.clone());
        let document = tokio::task::spawn_blocking(move || {
            windows_files::external(directory, &ids.0, &ids.1, &ids.2)
        })
        .await
        .map_err(|_| "unavailable")??;
        if session
            .context(&project_id, Some(&reference_id))
            .await?
            .source
            != Some(source)
        {
            return Err("stale");
        }
        validate_caller(&window)?;
        tokio::task::spawn_blocking(move || document.open())
            .await
            .map_err(|_| "unavailable")?
    }
    #[cfg(not(windows))]
    Err("unavailable")
}

#[tauri::command]
pub async fn desktop_lynx_file_permission(
    window: WebviewWindow,
    state: State<'_, DesktopState>,
    mode: Mode,
    project_id: String,
    reference_id: String,
    binding_id: Uuid,
    allow: Option<bool>,
) -> Result<bool, &'static str> {
    validate_caller(&window)?;
    if mode != Mode::Production {
        return Err("unavailable");
    }
    #[cfg(windows)]
    {
        let session = Session::new(&state, mode)?;
        let source = session
            .context(&project_id, Some(&reference_id))
            .await?
            .source
            .filter(|s| s.binding_id == binding_id)
            .ok_or("stale")?;
        let dir = session.binding_dir(&window)?;
        validate_caller(&window)?;
        let (p, r, s) = (project_id.clone(), reference_id.clone(), source.clone());
        let result =
            tokio::task::spawn_blocking(move || windows_files::permission(&dir, &p, &r, &s, allow))
                .await
                .map_err(|_| "unavailable")??;
        if session
            .context(&project_id, Some(&reference_id))
            .await?
            .source
            != Some(source)
        {
            return Err("stale");
        }
        validate_caller(&window)?;
        Ok(result)
    }
    #[cfg(not(windows))]
    Err("unavailable")
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DocumentRequest {
    pub instance_id: Uuid,
    project_id: String,
    reference_id: String,
    source: Source,
    query: String,
}

impl DocumentRequest {
    pub fn valid(&self) -> bool {
        !self.project_id.is_empty()
            && self.project_id.len() <= 512
            && !self.reference_id.is_empty()
            && self.reference_id.len() <= 512
            && self.query.chars().count() <= 500
            && self.source.filename.len() <= 1024
    }
    pub fn read(self, app: &tauri::AppHandle, fingerprint: &str) -> Option<String> {
        #[cfg(windows)]
        {
            let dir = app
                .path()
                .app_local_data_dir()
                .ok()?
                .join("project-file-bindings")
                .join(fingerprint);
            windows_files::excerpt(
                &dir,
                &self.project_id,
                &self.reference_id,
                &self.source,
                &self.query,
            )
            .ok()
            .flatten()
        }
        #[cfg(not(windows))]
        None
    }
}

pub fn retire(app: &tauri::AppHandle, fingerprint: &str, payload: &serde_json::Value) -> bool {
    #[cfg(windows)]
    if let (Ok(root), Some(project), Some(id)) = (
        app.path().app_local_data_dir(),
        payload["project_id"].as_str(),
        payload["binding_id"]
            .as_str()
            .and_then(|s| Uuid::parse_str(s).ok()),
    ) {
        return windows_files::retire(
            &root.join("project-file-bindings").join(fingerprint),
            project,
            id,
        );
    }
    false
}

#[cfg(windows)]
mod windows_files;
