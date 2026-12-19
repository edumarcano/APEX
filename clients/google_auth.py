from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import InstalledAppFlow
from googleapiclient.discovery import build

from core.runtime_paths import get_runtime_paths, initialize_environment

SCOPES = ["https://www.googleapis.com/auth/calendar.readonly"]


def _calendar_only(creds: Credentials) -> bool:
    return list(creds.scopes or ()) == SCOPES and (
        creds.granted_scopes is None or list(creds.granted_scopes) == SCOPES
    )


def get_service(api_name: str, api_version: str) -> Any:
    """Authorize only an opted-in Calendar service."""
    from core.settings import get_settings_store

    if api_name != "calendar" or not get_settings_store().get_snapshot().features.calendar:
        raise PermissionError("Google service is disabled.")
    initialize_environment()
    paths = get_runtime_paths()
    creds = None
    if paths.google_token_path.exists():
        # Passing SCOPES here would mask a persisted shared Gmail/Calendar grant.
        saved = Credentials.from_authorized_user_file(str(paths.google_token_path))
        if _calendar_only(saved):
            creds = saved

    if not creds or not creds.valid:
        if creds and creds.expired and creds.refresh_token:
            creds.refresh(Request())
        else:
            flow = InstalledAppFlow.from_client_secrets_file(
                str(paths.google_credentials_path), SCOPES
            )
            creds = flow.run_local_server(port=0, prompt="consent")

        if not _calendar_only(creds):
            raise PermissionError("Calendar-only authorization is required.")
        paths.google_token_path.parent.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=paths.google_token_path.parent) as directory:
            token = Path(directory) / "token.json"
            token.write_text(creds.to_json(), encoding="utf-8")
            token.replace(paths.google_token_path)
    return build(api_name, api_version, credentials=creds)
