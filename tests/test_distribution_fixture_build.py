"""Focused checks for the synthetic installer fixture's safe overlay behavior."""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

from scripts.build_distribution_fixture import (
    BASELINE_COMMIT,
    FixtureBuildError,
    NSIS_ATTRIBUTE_RULES,
    ROOT,
    _npm_command,
    _run,
    _apply_overlay,
    _fixture_sidecar,
    _overlay_digest,
    _validate_external_output,
    build_fixture,
)


class DistributionFixtureOverlayTests(unittest.TestCase):
    def test_npm_invocation_resolves_platform_command_file(self) -> None:
        with patch("scripts.build_distribution_fixture.os.name", "nt"), patch(
            "scripts.build_distribution_fixture.shutil.which",
            return_value=r"C:\Program Files\nodejs\npm.cmd",
        ) as which:
            self.assertEqual(
                _npm_command("ci"),
                [r"C:\Program Files\nodejs\npm.cmd", "ci"],
            )
            which.assert_called_once_with("npm.cmd")

        with patch("scripts.build_distribution_fixture.os.name", "posix"), patch(
            "scripts.build_distribution_fixture.shutil.which",
            return_value="/usr/bin/npm",
        ) as which:
            self.assertEqual(_npm_command("ci"), ["/usr/bin/npm", "ci"])
            which.assert_called_once_with("npm")

    @unittest.skipUnless(os.name == "nt" and shutil.which("npm.cmd"), "requires Windows npm.cmd")
    def test_resolved_windows_npm_command_runs(self) -> None:
        version = _run(_npm_command("--version"), cwd=ROOT, timeout=30)
        self.assertRegex(version, r"^\d+\.\d+\.\d+")

    def test_overlay_preserves_baseline_versions_and_unrelated_configuration(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "current"
            checkout = root / "baseline"
            for relative in (
                "frontend/scripts/build-desktop.mjs",
                "frontend/scripts/prepare-desktop.mjs",
                "frontend/src-tauri/nsis/installer.nsi",
                "frontend/src-tauri/nsis/installer.nsi.upstream",
                "frontend/src-tauri/nsis/PROVENANCE.md",
                "frontend/src-tauri/tauri.conf.json",
                "frontend/package.json",
                "rust-toolchain.toml",
            ):
                (source / relative).parent.mkdir(parents=True, exist_ok=True)
                (source / relative).write_text(relative, encoding="utf-8")
            (source / ".gitattributes").write_text(
                "\n".join(NSIS_ATTRIBUTE_RULES) + "\n",
                encoding="utf-8",
            )
            (checkout / ".gitattributes").parent.mkdir(parents=True, exist_ok=True)
            (checkout / ".gitattributes").write_text("*.py text eol=lf\n", encoding="utf-8")

            checkout_tauri = checkout / "frontend/src-tauri/tauri.conf.json"
            checkout_package = checkout / "frontend/package.json"
            checkout_tauri.parent.mkdir(parents=True, exist_ok=True)
            checkout_package.parent.mkdir(parents=True, exist_ok=True)
            checkout_tauri.write_text(json.dumps({
                "version": "2.0.0",
                "bundle": {"active": True, "resources": {"bundle/": "bundle/"}},
                "app": {"security": {"csp": "baseline-policy"}},
            }), encoding="utf-8")
            checkout_package.write_text(json.dumps({
                "name": "frontend",
                "scripts": {"build": "vite build"},
                "dependencies": {"react": "locked-version"},
            }), encoding="utf-8")
            (checkout / "pyproject.toml").write_text('[project]\nversion = "2.0.0"\n', encoding="utf-8")
            (checkout / "frontend/src-tauri/Cargo.toml").write_text('[package]\nname = "apex-desktop"\nversion = "2.0.0"\n', encoding="utf-8")
            (checkout / "frontend/src-tauri/Cargo.lock").write_text('[[package]]\nname = "apex-desktop"\nversion = "2.0.0"\n', encoding="utf-8")
            (checkout / "uv.lock").write_text('[[package]]\nname = "apex"\nversion = "2.0.0"\n', encoding="utf-8")

            current_tauri = json.loads(checkout_tauri.read_text(encoding="utf-8"))
            current_tauri["version"] = "2.1.0"
            current_tauri["bundle"]["windows"] = {"nsis": {"displayLanguageSelector": False}}
            (source / "frontend/src-tauri/tauri.conf.json").write_text(json.dumps(current_tauri), encoding="utf-8")
            current_package = {
                "name": "frontend",
                "scripts": {"build": "vite build", "desktop:package": "node scripts/build-desktop.mjs --package"},
                "dependencies": {"react": "newer-version-that-must-not-copy"},
            }
            (source / "frontend/package.json").write_text(json.dumps(current_package), encoding="utf-8")

            _apply_overlay(source, checkout, [
                "frontend/scripts/build-desktop.mjs",
                "frontend/scripts/prepare-desktop.mjs",
                "frontend/src-tauri/nsis/PROVENANCE.md",
                "frontend/src-tauri/nsis/installer.nsi",
                "frontend/src-tauri/nsis/installer.nsi.upstream",
                "frontend/src-tauri/tauri.conf.json",
                "frontend/package.json",
                "rust-toolchain.toml",
                ".gitattributes",
            ])

            result_tauri = json.loads(checkout_tauri.read_text(encoding="utf-8"))
            result_package = json.loads(checkout_package.read_text(encoding="utf-8"))
            self.assertEqual(result_tauri["version"], "2.0.0")
            self.assertEqual(result_tauri["app"]["security"]["csp"], "baseline-policy")
            self.assertEqual(result_tauri["bundle"]["resources"], {"bundle/": "bundle/"})
            self.assertEqual(result_tauri["bundle"]["windows"], {"nsis": {"displayLanguageSelector": False}})
            self.assertEqual(result_package["scripts"]["build"], "vite build")
            self.assertIn("desktop:package", result_package["scripts"])
            self.assertEqual(result_package["dependencies"], {"react": "locked-version"})
            baseline_attributes = (checkout / ".gitattributes").read_text(encoding="utf-8")
            self.assertIn("*.py text eol=lf", baseline_attributes)
            for rule in NSIS_ATTRIBUTE_RULES:
                self.assertIn(rule, baseline_attributes)

    def test_overlay_digest_uses_sorted_relative_paths_and_exact_bytes(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "b.txt").write_bytes(b"second")
            (root / "a.txt").write_bytes(b"first")
            first = _overlay_digest(root, ["b.txt", "a.txt"])
            self.assertEqual(first, _overlay_digest(root, ["a.txt", "b.txt"]))
            (root / "a.txt").write_bytes(b"changed")
            self.assertNotEqual(first, _overlay_digest(root, ["a.txt", "b.txt"]))

    def test_fixture_output_must_be_empty_and_outside_checkout(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            repo = root / "repo"
            repo.mkdir()
            with self.assertRaises(FixtureBuildError):
                _validate_external_output(repo / "build", repo)
            nonempty = root / "nonempty"
            nonempty.mkdir()
            (nonempty / "keep.txt").write_text("operator data", encoding="utf-8")
            with self.assertRaises(FixtureBuildError):
                _validate_external_output(nonempty, repo)
            self.assertEqual((nonempty / "keep.txt").read_text(encoding="utf-8"), "operator data")

    def test_fixture_publishes_baseline_probe_with_runtime_and_executable_digest(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary) / "previous installer"
            installer_name = "APEX_2.0.0_x64-setup.exe"

            def run(command, *, cwd, **kwargs):
                if command[:2] == ["git", "rev-parse"]:
                    return "a" * 40
                if "scripts/build_backend_bundle.py" in command:
                    self.assertIn("--with-smoke-probe", command)
                    info = cwd / "dist/backend-bundle/_internal/build-info.json"
                    info.parent.mkdir(parents=True)
                    info.write_text('{"build_id": "baseline"}', encoding="utf-8")
                    probe = cwd / "build/backend-bundle/smoke-probe"
                    (probe / "_internal").mkdir(parents=True)
                    (probe / "_internal/runtime.dll").write_bytes(b"dependency")
                    (probe / "apex-bundle-probe.exe").write_bytes(b"baseline probe")
                if "desktop:package" in command:
                    installers = cwd.parent / "build/desktop-shell/installers"
                    installers.mkdir(parents=True)
                    (installers / installer_name).write_bytes(b"installer")
                    (installers / "distribution-manifest.json").write_text(json.dumps({
                        "schema_version": 1,
                        "product": "APEX",
                        "version": "2.0.0",
                        "target": "x86_64-pc-windows-msvc",
                        "source_commit": "a" * 40,
                        "backend_build_id": "baseline",
                        "installer": installer_name,
                        "installer_sha256": hashlib.sha256(b"installer").hexdigest(),
                    }), encoding="utf-8")
                return ""

            module = "scripts.build_distribution_fixture"
            with (
                patch(f"{module}._run", side_effect=run),
                patch(f"{module}._tracked_overlay_files", return_value=[]),
                patch(f"{module}._assert_baseline_versions"),
                patch(f"{module}._apply_overlay", return_value=[]),
                patch(f"{module}.shutil.which", return_value="npm"),
            ):
                build_fixture(base_ref=BASELINE_COMMIT, output=output)

            probe = output / "previous-probe"
            self.assertEqual((probe / "_internal/runtime.dll").read_bytes(), b"dependency")
            self.assertEqual((probe / "apex-bundle-probe.exe").read_bytes(), b"baseline probe")
            sidecar = json.loads((output / f"{installer_name}.fixture.json").read_text(encoding="utf-8"))
            self.assertEqual(sidecar["previous_probe_sha256"], hashlib.sha256(b"baseline probe").hexdigest())

    def test_sidecar_records_approved_baseline_and_installer_identity(self) -> None:
        sidecar = _fixture_sidecar(
            base_commit=BASELINE_COMMIT,
            fixture_commit="a" * 40,
            overlay_sha256="b" * 64,
            backend_build_id="build-identifier",
            installer_name="APEX_2.0.0_x64-setup.exe",
            installer_sha256="c" * 64,
            previous_probe_sha256="d" * 64,
        )
        self.assertEqual(sidecar["kind"], "synthetic_upgrade_fixture")
        self.assertEqual(sidecar["app_version"], "2.0.0")
        self.assertEqual(sidecar["base_commit"], BASELINE_COMMIT)
        self.assertEqual(sidecar["installer_name"], "APEX_2.0.0_x64-setup.exe")


if __name__ == "__main__":
    unittest.main()
