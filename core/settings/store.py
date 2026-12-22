"""Process-wide runtime settings store with transactional persistence."""

from __future__ import annotations

import json
import logging
import os
import tempfile
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from core.settings.models import RuntimeSettingsSnapshot, SettingsPatch
from core.config_documents import deep_merge, read_json_object
from core.runtime_paths import get_runtime_paths
from core.settings.normalize import (
    EDITABLE_ROOT_KEYS,
    NormalizationIssues,
    normalize_layer,
    patch_to_ondisk,
    snapshot_from_merged,
)

_LOGGER = logging.getLogger(__name__)

_DEFAULT_PATHS = get_runtime_paths()
_DEFAULT_CONFIG_PATH: Path = _DEFAULT_PATHS.defaults_config_path
_DEFAULT_OPERATOR_CONFIG_PATH: Path = _DEFAULT_PATHS.operator_config_path
_DEFAULT_LOCAL_CONFIG_PATH: Path = _DEFAULT_PATHS.local_config_path

_REPLACE_MAX_ATTEMPTS = 3
_REPLACE_BACKOFF_SECONDS = (0.05, 0.1, 0.2)


class SettingsPersistenceError(RuntimeError):
    """Raised when a settings patch cannot be persisted atomically."""


class RuntimeSettingsStore:
    """
    Thread-safe settings store.

    The default store layers resource defaults, a separate data-directory
    ``config.json``, and data-directory ``config.local.json``. Explicit custom
    config/local paths retain the two-file behavior unless an operator path is
    supplied. The store publishes an immutable snapshot and persists dirty
    patches transactionally to the local file.
    """

    def __init__(
        self,
        *,
        config_path: Path | None = None,
        local_config_path: Path | None = None,
        operator_config_path: Path | None = None,
    ) -> None:
        self._config_path = config_path or _DEFAULT_CONFIG_PATH
        self._local_config_path = local_config_path or _DEFAULT_LOCAL_CONFIG_PATH
        self._custom_paths = any(
            path is not None for path in (config_path, local_config_path, operator_config_path)
        )
        self._operator_config_path = operator_config_path or (
            None if self._custom_paths else _DEFAULT_OPERATOR_CONFIG_PATH
        )
        self._lock = threading.RLock()
        self._snapshot: RuntimeSettingsSnapshot = RuntimeSettingsSnapshot()
        self._base_ondisk: dict[str, Any] = {}
        self._local_ondisk: dict[str, Any] = {}
        self._local_raw: dict[str, Any] = {}
        self._load_warning: str | None = None
        self._local_file_present = False
        self._local_override_active = False
        self.reload()

    @property
    def load_warning(self) -> str | None:
        """Diagnostic warning from the most recent load, if any."""
        with self._lock:
            return self._load_warning

    @property
    def local_file_present(self) -> bool:
        """Whether ``config.local.json`` existed at the last load or write."""
        with self._lock:
            return self._local_file_present

    @property
    def local_override_active(self) -> bool:
        """Whether the local override loaded successfully and is active."""
        with self._lock:
            return self._local_override_active

    def get_snapshot(self) -> RuntimeSettingsSnapshot:
        """Return the published immutable snapshot."""
        with self._lock:
            return self._snapshot

    def reload(self) -> RuntimeSettingsSnapshot:
        """Reload base and local layers, overlay, validate, and publish."""
        with self._lock:
            warning: str | None = None
            base_raw, base_warning = self._load_json_file(
                self._config_path, missing_ok=True
            )
            if base_warning:
                warning = base_warning
                base_raw = {}

            base_normalized = normalize_layer(base_raw, layer_name="config.json")
            self._base_ondisk = base_normalized

            if self._operator_config_path is not None and self._operator_config_path != self._config_path:
                operator_raw, operator_warning = self._load_json_file(
                    self._operator_config_path, missing_ok=True
                )
                if operator_warning:
                    warning = operator_warning
                else:
                    operator_issues = NormalizationIssues()
                    operator_normalized = normalize_layer(
                        operator_raw,
                        layer_name="config.json",
                        issues=operator_issues,
                    )
                    if operator_issues.errors:
                        warning = (
                            "Invalid operator config.json; using bundled defaults: "
                            + "; ".join(operator_issues.errors)
                        )
                        _LOGGER.warning(warning)
                    else:
                        self._base_ondisk = deep_merge(
                            self._base_ondisk, operator_normalized
                        )

            local_normalized: dict[str, Any] = {}
            local_raw: dict[str, Any] = {}
            local_present = self._local_config_path.is_file()
            local_active = False
            if local_present:
                local_raw, local_warning = self._load_json_file(
                    self._local_config_path, missing_ok=False
                )
                if local_warning:
                    warning = local_warning
                    local_normalized = {}
                    _LOGGER.warning(
                        "Discarding config.local.json and using tracked defaults: %s",
                        local_warning,
                    )
                else:
                    issues = NormalizationIssues()
                    local_normalized = normalize_layer(
                        local_raw,
                        layer_name="config.local.json",
                        issues=issues,
                    )
                    if issues.errors:
                        warning = (
                            "Invalid config.local.json; using tracked defaults: "
                            + "; ".join(issues.errors)
                        )
                        local_normalized = {}
                        _LOGGER.warning(warning)
                    else:
                        local_active = True
                        if issues.warnings:
                            warning = (
                                "Configuration warning: "
                                + "; ".join(issues.warnings)
                            )
            else:
                local_normalized = {}

            merged = deep_merge(self._base_ondisk, local_normalized)
            snapshot = snapshot_from_merged(merged)

            self._local_ondisk = local_normalized
            self._local_raw = local_raw
            self._local_file_present = self._local_config_path.is_file()
            self._local_override_active = local_active
            self._load_warning = warning
            self._snapshot = snapshot
            return snapshot

    def preview_patch(self, patch: SettingsPatch) -> RuntimeSettingsSnapshot:
        """
        Compute the snapshot that would result from ``apply_patch`` without writing.

        Raises ``SettingsPersistenceError`` when the patch would be rejected.
        """
        with self._lock:
            computed = self._compute_patch(patch)
            if computed is None:
                return self._snapshot
            next_raw, next_local, next_issues, next_snapshot = computed
            del next_raw, next_local, next_issues
            return next_snapshot

    def apply_patch(
        self, patch: SettingsPatch, *, check_precondition: Callable[[], None] | None = None
    ) -> RuntimeSettingsSnapshot:
        """
        Merge dirty fields, validate, persist to ``config.local.json``, then publish.

        The optional precondition can reject the write under the same lock as the merge.
        On permanent persistence failure the prior snapshot remains active.
        """
        with self._lock:
            if check_precondition is not None:
                check_precondition()
            current = self._snapshot

            computed = self._compute_patch(patch)
            if computed is None:
                return current

            next_raw, next_local, next_issues, next_snapshot = computed

            prior_snapshot = self._snapshot
            prior_local = copy_dict(self._local_ondisk)
            prior_raw = copy_dict(self._local_raw)
            prior_present = self._local_file_present
            prior_active = self._local_override_active
            prior_warning = self._load_warning

            try:
                self._atomic_write_local(next_raw)
            except SettingsPersistenceError:
                self._snapshot = prior_snapshot
                self._local_ondisk = prior_local
                self._local_raw = prior_raw
                self._local_file_present = prior_present
                self._local_override_active = prior_active
                self._load_warning = prior_warning
                raise

            self._local_ondisk = next_local
            self._local_raw = next_raw
            self._local_file_present = True
            self._local_override_active = True
            self._load_warning = (
                "Configuration warning: " + "; ".join(next_issues.warnings)
                if next_issues.warnings
                else None
            )
            self._snapshot = next_snapshot
            return next_snapshot

    def _compute_patch(
        self, patch: SettingsPatch
    ) -> (
        tuple[dict[str, Any], dict[str, Any], NormalizationIssues, RuntimeSettingsSnapshot]
        | None
    ):
        """Validate a patch and return the next on-disk layers and snapshot."""
        patch_ondisk = patch_to_ondisk(patch)
        if not patch_ondisk:
            return None

        latest_raw = self._load_latest_raw_for_write()
        next_raw = deep_merge(latest_raw, patch_ondisk)
        next_issues = NormalizationIssues()
        next_local = normalize_layer(
            next_raw,
            layer_name="config.local.json",
            issues=next_issues,
        )
        if next_issues.errors:
            raise SettingsPersistenceError(
                "Refusing to persist invalid settings: "
                + "; ".join(next_issues.errors)
            )
        next_merged = deep_merge(self._base_ondisk, next_local)
        llama_merged = (
            next_merged.get("llama_cpp")
            if isinstance(next_merged.get("llama_cpp"), dict)
            else {}
        )
        if llama_merged.get("managed") is True:
            executable = llama_merged.get("executable_path", "")
            preset = llama_merged.get("preset_path", "")
            if not (
                isinstance(executable, str)
                and executable.strip()
                and isinstance(preset, str)
                and preset.strip()
            ):
                raise SettingsPersistenceError(
                    "Refusing to persist invalid settings: "
                    "llama_cpp.managed requires non-empty executable_path and preset_path"
                )
        next_snapshot = snapshot_from_merged(next_merged)
        if next_snapshot.llama_cpp.managed and (
            not next_snapshot.llama_cpp.executable_path
            or not next_snapshot.llama_cpp.preset_path
        ):
            raise SettingsPersistenceError(
                "Refusing to persist invalid settings: "
                "llama_cpp.managed requires non-empty executable_path and preset_path"
            )
        return next_raw, next_local, next_issues, next_snapshot

    def _load_latest_raw_for_write(self) -> dict[str, Any]:
        """Read the latest local document while preserving only safe invalid content."""
        if not self._local_config_path.is_file():
            return {}

        raw, warning = self._load_json_file(
            self._local_config_path, missing_ok=False
        )
        if warning:
            return {}

        issues = NormalizationIssues()
        normalize_layer(
            raw,
            layer_name="config.local.json",
            issues=issues,
        )
        if not issues.errors:
            return raw

        # The invalid editable layer was never activated. Preserve unrelated
        # content, but remove all editable roots so a patch repairs the file.
        return {
            key: value
            for key, value in raw.items()
            if key not in EDITABLE_ROOT_KEYS
        }

    def _load_json_file(
        self, path: Path, *, missing_ok: bool
    ) -> tuple[dict[str, Any], str | None]:
        try:
            data = read_json_object(path, missing_ok=missing_ok)
        except FileNotFoundError:
            if missing_ok:
                return {}, None
            return {}, f"Missing configuration file: {path}"
        except (OSError, ValueError, json.JSONDecodeError) as exc:
            message = f"Unable to load configuration from {path}: {exc}"
            _LOGGER.warning(message)
            return {}, message

        return data, None

    def _atomic_write_local(self, payload: dict[str, Any]) -> None:
        directory = self._local_config_path.parent
        directory.mkdir(parents=True, exist_ok=True)
        fd: int | None = None
        temp_path: Path | None = None
        try:
            fd, temp_name = tempfile.mkstemp(
                prefix=".config.local.",
                suffix=".tmp",
                dir=str(directory),
            )
            temp_path = Path(temp_name)
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                fd = None
                json.dump(payload, handle, indent=2)
                handle.write("\n")
                handle.flush()
                os.fsync(handle.fileno())

            last_error: Exception | None = None
            for attempt in range(_REPLACE_MAX_ATTEMPTS):
                try:
                    os.replace(temp_path, self._local_config_path)
                    temp_path = None
                    return
                except PermissionError as exc:
                    last_error = exc
                    if attempt < _REPLACE_MAX_ATTEMPTS - 1:
                        time.sleep(_REPLACE_BACKOFF_SECONDS[attempt])
                        continue
                    break
                except OSError as exc:
                    last_error = exc
                    break

            raise SettingsPersistenceError(
                "Failed to persist settings to "
                f"{self._local_config_path}: {last_error}"
            ) from last_error
        except SettingsPersistenceError:
            raise
        except OSError as exc:
            raise SettingsPersistenceError(
                f"Failed to persist settings to {self._local_config_path}: {exc}"
            ) from exc
        finally:
            if fd is not None:
                try:
                    os.close(fd)
                except OSError:
                    pass
            if temp_path is not None and temp_path.exists():
                try:
                    temp_path.unlink()
                except OSError:
                    pass


def copy_dict(value: dict[str, Any]) -> dict[str, Any]:
    """Return a deep-ish copy of a JSON-compatible dict."""
    return json.loads(json.dumps(value))


_STORE: RuntimeSettingsStore | None = None
_STORE_LOCK = threading.Lock()


def get_settings_store(
    *,
    config_path: Path | None = None,
    local_config_path: Path | None = None,
    operator_config_path: Path | None = None,
    force_new: bool = False,
) -> RuntimeSettingsStore:
    """
    Return the process-wide settings store.

    When ``force_new`` is true, or custom paths are provided, construct a fresh
    store (used by tests). Otherwise reuse the singleton initialized for the
    selected runtime profile.
    """
    global _STORE
    if (
        force_new
        or config_path is not None
        or local_config_path is not None
        or operator_config_path is not None
    ):
        return RuntimeSettingsStore(
            config_path=config_path,
            local_config_path=local_config_path,
            operator_config_path=operator_config_path,
        )

    with _STORE_LOCK:
        if _STORE is None:
            _STORE = RuntimeSettingsStore()
        return _STORE


def reset_settings_store_for_tests() -> None:
    """Clear the process singleton (test helper)."""
    global _STORE
    with _STORE_LOCK:
        _STORE = None
