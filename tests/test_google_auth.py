"""Runtime-profile paths used by Google OAuth persistence."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from clients import google_auth


class GoogleAuthRuntimePathTests(unittest.TestCase):
    def setUp(self) -> None:
        store = self.enterContext(patch("core.settings.get_settings_store"))
        self.features = store.return_value.get_snapshot.return_value.features
        self.features.calendar = True

    def test_disabled_services_never_access_credentials(self) -> None:
        with patch.object(google_auth, "get_runtime_paths") as paths:
            with self.assertRaises(PermissionError):
                google_auth.get_service("gmail", "v1")
            self.features.calendar = False
            with self.assertRaises(PermissionError):
                google_auth.get_service("calendar", "v3")
            paths.assert_not_called()

    def test_shared_token_requires_new_consent_before_replacement(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            paths = SimpleNamespace(
                google_token_path=Path(directory) / "token.json",
                google_credentials_path=Path(directory) / "credentials.json",
            )
            old = json.dumps({
                "client_id": "fixture", "client_secret": "fixture", "refresh_token": "old",
                "scopes": [*google_auth.SCOPES, "https://www.googleapis.com/auth/gmail.readonly"],
            })
            paths.google_token_path.write_text(old, encoding="utf-8")
            with (
                patch.object(google_auth, "get_runtime_paths", return_value=paths),
                patch.object(google_auth, "initialize_environment"),
                patch.object(google_auth.Credentials, "refresh") as refresh,
                patch.object(google_auth.InstalledAppFlow, "from_client_secrets_file") as create,
                patch.object(google_auth, "build") as build,
            ):
                authorize = create.return_value.run_local_server
                authorize.side_effect = [
                    RuntimeError("cancelled"),
                    Mock(scopes=google_auth.SCOPES, granted_scopes=json.loads(old)["scopes"]),
                    Mock(scopes=google_auth.SCOPES, granted_scopes=None, to_json=lambda: "new"),
                ]
                for error in (RuntimeError, PermissionError):
                    with self.assertRaises(error):
                        google_auth.get_service("calendar", "v3")
                    self.assertEqual(paths.google_token_path.read_text(encoding="utf-8"), old)
                    build.assert_not_called()
                google_auth.get_service("calendar", "v3")
                refresh.assert_not_called()
                self.assertEqual(paths.google_token_path.read_text(encoding="utf-8"), "new")
                build.assert_called_once()

    def test_refresh_reads_and_writes_token_under_selected_data_root(self) -> None:
        with tempfile.TemporaryDirectory(prefix="apex-google-auth-") as temporary:
            root = Path(temporary) / "managed-data"
            paths = SimpleNamespace(
                google_token_path=root / "token.json",
                google_credentials_path=root / "credentials.json",
            )
            root.mkdir(parents=True)
            paths.google_token_path.touch()
            credentials = Mock(scopes=google_auth.SCOPES, granted_scopes=None, valid=False, expired=True, refresh_token="refresh")
            credentials.to_json.return_value = '{"token":"refreshed"}'
            with patch.object(google_auth, "get_runtime_paths", return_value=paths), patch.object(
                google_auth, "initialize_environment"
            ), patch.object(
                google_auth.Credentials,
                "from_authorized_user_file",
                return_value=credentials,
            ) as load_credentials, patch.object(
                google_auth, "Request"
            ) as request, patch.object(google_auth, "build", return_value="service"):
                service = google_auth.get_service("calendar", "v3")

            self.assertEqual(service, "service")
            load_credentials.assert_called_once_with(str(paths.google_token_path))
            credentials.refresh.assert_called_once_with(request.return_value)
            self.assertEqual(paths.google_token_path.read_text(encoding="utf-8"), '{"token":"refreshed"}')

    def test_interactive_auth_uses_selected_credentials_and_token_paths(self) -> None:
        with tempfile.TemporaryDirectory(prefix="apex-google-auth-") as temporary:
            root = Path(temporary) / "managed-data"
            paths = SimpleNamespace(
                google_token_path=root / "token.json",
                google_credentials_path=root / "credentials.json",
            )
            flow = Mock()
            credentials = Mock(scopes=google_auth.SCOPES, granted_scopes=None, valid=True, expired=False, refresh_token=None)
            credentials.to_json.return_value = '{"token":"new"}'
            flow.run_local_server.return_value = credentials
            with patch.object(google_auth, "get_runtime_paths", return_value=paths), patch.object(
                google_auth, "initialize_environment"
            ), patch.object(
                google_auth, "Credentials"
            ) as credentials_type, patch.object(
                google_auth.InstalledAppFlow,
                "from_client_secrets_file",
                return_value=flow,
            ) as create_flow, patch.object(google_auth, "build", return_value="service"):
                credentials_type.from_authorized_user_file.side_effect = FileNotFoundError
                service = google_auth.get_service("calendar", "v3")

            self.assertEqual(service, "service")
            create_flow.assert_called_once_with(str(paths.google_credentials_path), ["https://www.googleapis.com/auth/calendar.readonly"])
            self.assertEqual(paths.google_token_path.read_text(encoding="utf-8"), '{"token":"new"}')


if __name__ == "__main__":
    unittest.main()
