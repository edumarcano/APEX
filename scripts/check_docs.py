"""Validate public APEX documentation links and versioned contracts."""

from __future__ import annotations

import json
import os
import re
import sys
import tomllib
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Mapping
from urllib.parse import unquote


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from core.release_version import PACKAGE_VERSION_PATTERN, desktop_version

os.environ.setdefault("PYGAME_HIDE_SUPPORT_PROMPT", "1")
LINK_PATTERN = re.compile(r"!?\[[^\]]*\]\(([^)]+)\)")
HEADING_PATTERN = re.compile(r"^(#{1,6})\s+(.+?)\s*$")
EXPLICIT_ANCHOR_PATTERN = re.compile(
    r"<a\s+(?:[^>]*?\s)?id=[\"']([^\"']+)[\"'][^>]*>", re.IGNORECASE
)
ROUTE_ROW_PATTERN = re.compile(
    r"^\|\s*(GET|POST|PATCH|PUT|DELETE)\s*\|\s*`([^`]+)`\s*\|",
    re.IGNORECASE,
)
ROUTE_HEADING_PATTERN = re.compile(
    r"^#{2,6}\s+(GET|POST|PATCH|PUT|DELETE)\s+`([^`]+)`\s*$",
    re.IGNORECASE,
)
RELEASE_HEADING_PATTERN = re.compile(r"^##\s+v(\S+)\s+-\s+", re.MULTILINE)


def _version_order(version: str) -> tuple[int, int, int, int, int] | None:
    match = PACKAGE_VERSION_PATTERN.fullmatch(version)
    if not match:
        return None
    major, minor, patch, stage, number = match.groups()
    rank = {"alpha": 0, "beta": 1, "rc": 2, None: 3}[stage]
    return int(major), int(minor), int(patch), rank, int(number or 0)


@dataclass(frozen=True)
class DocumentationIssue:
    path: Path
    line: int
    target: str
    reason: str

    def format(self, root: Path = ROOT) -> str:
        try:
            display = self.path.resolve().relative_to(root.resolve())
        except ValueError:
            display = self.path
        return f"{display}:{self.line}: {self.reason}: {self.target}"


def public_document_paths(root: Path) -> list[Path]:
    paths = [
        root / "README.md",
        root / "CHANGELOG.md",
        root / ".env.example",
        root / "frontend" / "README.md",
        root / "benchmarks" / "README.md",
    ]
    paths.extend(sorted((root / "docs").rglob("*.md")))
    return [path for path in paths if path.is_file()]


def lines_outside_fences(text: str) -> Iterable[tuple[int, str]]:
    in_fence = False
    fence_marker = ""
    for line_number, line in enumerate(text.splitlines(), start=1):
        stripped = line.lstrip()
        if stripped.startswith(("```", "~~~")):
            marker = stripped[:3]
            if not in_fence:
                in_fence = True
                fence_marker = marker
            elif marker == fence_marker:
                in_fence = False
                fence_marker = ""
            continue
        if not in_fence:
            yield line_number, line


def github_slug(value: str) -> str:
    value = re.sub(r"<[^>]+>", "", value)
    value = re.sub(r"[`*_~]", "", value).strip().lower()
    value = re.sub(r"[^\w\- ]", "", value, flags=re.UNICODE)
    return value.replace(" ", "-")


def anchors_for_text(text: str) -> set[str]:
    anchors: set[str] = set()
    slug_counts: dict[str, int] = {}
    for _, line in lines_outside_fences(text):
        anchors.update(EXPLICIT_ANCHOR_PATTERN.findall(line))
        heading = HEADING_PATTERN.match(line)
        if heading is None:
            continue
        base = github_slug(heading.group(2))
        count = slug_counts.get(base, 0)
        slug_counts[base] = count + 1
        anchors.add(base if count == 0 else f"{base}-{count}")
    return anchors


def _split_link_target(raw_target: str) -> tuple[str, str | None]:
    target = raw_target.strip()
    if target.startswith("<") and target.endswith(">"):
        target = target[1:-1]
    if "#" not in target:
        return unquote(target), None
    file_part, anchor = target.split("#", 1)
    return unquote(file_part), unquote(anchor)


def check_links(
    paths: Iterable[Path],
    root: Path,
    contents: Mapping[Path, str] | None = None,
) -> list[DocumentationIssue]:
    issues: list[DocumentationIssue] = []
    anchor_cache: dict[Path, set[str]] = {}
    virtual_contents = (
        {path.resolve(): text for path, text in contents.items()}
        if contents is not None
        else {}
    )

    for source in paths:
        resolved_source = source.resolve()
        text = virtual_contents.get(resolved_source)
        if text is None:
            text = source.read_text(encoding="utf-8")
        for line_number, line in lines_outside_fences(text):
            for match in LINK_PATTERN.finditer(line):
                raw_target = match.group(1)
                if re.match(r"^(?:https?://|mailto:|data:)", raw_target, re.IGNORECASE):
                    continue
                file_part, anchor = _split_link_target(raw_target)
                target_file = source if not file_part else (source.parent / file_part)
                target_file = target_file.resolve()

                if target_file not in virtual_contents and not target_file.is_file():
                    issues.append(
                        DocumentationIssue(
                            source,
                            line_number,
                            raw_target,
                            "linked file does not exist",
                        )
                    )
                    continue

                if anchor is None:
                    continue
                if target_file not in anchor_cache:
                    target_text = virtual_contents.get(target_file)
                    if target_text is None:
                        target_text = target_file.read_text(encoding="utf-8")
                    anchor_cache[target_file] = anchors_for_text(target_text)
                if anchor not in anchor_cache[target_file]:
                    issues.append(
                        DocumentationIssue(
                            source,
                            line_number,
                            raw_target,
                            "linked anchor does not exist",
                        )
                    )
    return issues


def documented_routes(api_text: str) -> set[tuple[str, str]]:
    routes: set[tuple[str, str]] = set()
    for _, line in lines_outside_fences(api_text):
        match = ROUTE_ROW_PATTERN.match(line)
        if match is not None:
            routes.add((match.group(1).upper(), match.group(2)))
    return routes


def duplicate_route_headings(api_text: str) -> list[tuple[str, str, int]]:
    """Return duplicate route-detail headings with their first duplicate line."""
    seen: set[tuple[str, str]] = set()
    duplicates: list[tuple[str, str, int]] = []
    for line_number, line in lines_outside_fences(api_text):
        match = ROUTE_HEADING_PATTERN.match(line)
        if match is not None:
            route = (match.group(1).upper(), match.group(2))
            if route in seen:
                duplicates.append((*route, line_number))
            else:
                seen.add(route)
    return duplicates


def check_routes(
    api_path: Path,
    expected: set[tuple[str, str]],
) -> list[DocumentationIssue]:
    api_text = api_path.read_text(encoding="utf-8")
    actual = documented_routes(api_text)
    issues: list[DocumentationIssue] = []
    for method, path in sorted(expected - actual):
        issues.append(
            DocumentationIssue(api_path, 1, f"{method} {path}", "public route is undocumented")
        )
    for method, path in sorted(actual - expected):
        issues.append(
            DocumentationIssue(api_path, 1, f"{method} {path}", "documented route is not public")
        )
    for method, path, line in duplicate_route_headings(api_text):
        issues.append(
            DocumentationIssue(
                api_path,
                line,
                f"{method} {path}",
                "route detail heading is duplicated",
            )
        )
    return issues


def check_agent_profiles(
    paths: Iterable[Path],
    expected_profiles: Mapping[str, str],
    contents: Mapping[Path, str] | None = None,
) -> list[DocumentationIssue]:
    issues: list[DocumentationIssue] = []
    texts = {
        path: contents.get(path, "") if contents is not None else path.read_text(encoding="utf-8")
        for path in paths
    }
    for key, model in sorted(expected_profiles.items()):
        mapping_patterns = (
            re.compile(
                rf"\b`?{re.escape(key)}`?\s*->\s*`?{re.escape(model)}`?(?=\s|$|[,;])",
                re.IGNORECASE,
            ),
            re.compile(
                rf"^\|\s*`{re.escape(key)}`[^|]*\|[^|]*`{re.escape(model)}`",
                re.IGNORECASE | re.MULTILINE,
            ),
        )
        if not any(pattern.search(text) for pattern in mapping_patterns for text in texts.values()):
            issues.append(
                DocumentationIssue(
                    ROOT / "docs" / "configuration.md",
                    1,
                    f"{key} -> {model}",
                    "current Agent model mapping is missing",
                )
            )

    known_models = registered_model_ids()
    model_pattern = re.compile(
        r"gemini-[a-z][a-z0-9-]*|"
        r"(?:[a-z0-9-]+/)?(?:gemini|gpt|grok|glm|muse-[a-z0-9-]+)-\d+(?:\.\d+)*(?:-[a-z0-9-]+)?|"
        r"qwen\d+(?:\.\d+)?:[a-z0-9.-]+|"
        r"[a-z0-9][a-z0-9._-]*\.gguf",
        re.IGNORECASE,
    )
    for path in paths:
        for line_number, line in enumerate(
            texts[path].splitlines(), start=1
        ):
            for model in model_pattern.findall(line):
                model = model.lower()
                if model not in known_models:
                    issues.append(
                        DocumentationIssue(
                            path,
                            line_number,
                            model,
                            "model ID is not used by a current Agent",
                        )
                    )
    return issues


def check_gemini_profiles(
    paths: Iterable[Path],
    expected_profiles: Mapping[str, str],
    contents: Mapping[Path, str] | None = None,
) -> list[DocumentationIssue]:
    """Compatibility wrapper for callers of the former Gemini-only check."""
    return check_agent_profiles(paths, expected_profiles, contents)


def check_cors_example(root: Path) -> list[DocumentationIssue]:
    """Prevent .env.example from narrowing the tested localhost defaults."""
    from core.api.app import DEFAULT_ALLOWED_ORIGINS

    env_path = root / ".env.example"
    text = env_path.read_text(encoding="utf-8")
    assignments = re.findall(r"^APEX_ALLOWED_ORIGINS=(.+)$", text, re.MULTILINE)
    issues: list[DocumentationIssue] = []
    if assignments:
        configured = {
            item.strip() for item in assignments[-1].split(",") if item.strip()
        }
        if configured != set(DEFAULT_ALLOWED_ORIGINS):
            issues.append(
                DocumentationIssue(
                    env_path,
                    1,
                    assignments[-1],
                    "active CORS example must match all tested defaults",
                )
            )
    for required in ("http://127.0.0.1:5173", "http://localhost:5173"):
        if required not in DEFAULT_ALLOWED_ORIGINS:
            issues.append(
                DocumentationIssue(
                    root / "core" / "api" / "app.py",
                    1,
                    required,
                    "Vite workflow origin is missing from CORS defaults",
                )
            )
    return issues


def check_release_version(root: Path) -> list[DocumentationIssue]:
    """Require distribution metadata to agree and stay newer than the latest release."""
    pyproject_path = root / "pyproject.toml"
    uv_lock_path = root / "uv.lock"
    cargo_toml_path = root / "frontend" / "src-tauri" / "Cargo.toml"
    cargo_lock_path = root / "frontend" / "src-tauri" / "Cargo.lock"
    tauri_config_path = root / "frontend" / "src-tauri" / "tauri.conf.json"
    changelog_path = root / "CHANGELOG.md"
    sources = (
        (pyproject_path, lambda: tomllib.loads(pyproject_path.read_text(encoding="utf-8"))["project"]["version"]),
        (uv_lock_path, lambda: next(
            package["version"]
            for package in tomllib.loads(uv_lock_path.read_text(encoding="utf-8"))["package"]
            if package["name"] == "apex"
        )),
        (cargo_toml_path, lambda: tomllib.loads(cargo_toml_path.read_text(encoding="utf-8"))["package"]["version"]),
        (cargo_lock_path, lambda: next(
            package["version"]
            for package in tomllib.loads(cargo_lock_path.read_text(encoding="utf-8"))["package"]
            if package["name"] == "apex-desktop"
        )),
        (tauri_config_path, lambda: json.loads(tauri_config_path.read_text(encoding="utf-8"))["version"]),
    )
    versions: list[tuple[Path, str, tuple[int, int, int, int, int]]] = []
    issues: list[DocumentationIssue] = []
    for path, read_version in sources:
        try:
            version = read_version()
        except (KeyError, StopIteration, OSError, TypeError, tomllib.TOMLDecodeError, ValueError) as error:
            issues.append(DocumentationIssue(path, 1, "package version", f"could not read version metadata: {error}"))
            continue
        if isinstance(version, str) and path in (pyproject_path, uv_lock_path):
            version = desktop_version(version)
        ordering = _version_order(version) if isinstance(version, str) else None
        if ordering is None:
            issues.append(DocumentationIssue(path, 1, str(version), "package version is malformed"))
            continue
        versions.append((path, version, ordering))

    match = RELEASE_HEADING_PATTERN.search(changelog_path.read_text(encoding="utf-8"))
    if match is None:
        return issues + [
            DocumentationIssue(
                changelog_path,
                1,
                "latest release heading",
                "released changelog version could not be determined",
            )
        ]
    released = _version_order(match.group(1))
    if released is None:
        return issues + [DocumentationIssue(changelog_path, 1, match.group(1), "malformed release heading")]
    for path, version, ordering in versions:
        if ordering < released:
            issues.append(DocumentationIssue(path, 1, version, f"package version must not be older than latest release {match.group(1)}"))
    if versions and len(versions) == len(sources):
        expected = versions[0][1]
        for path, version, _ordering in versions[1:]:
            if version != expected:
                issues.append(DocumentationIssue(path, 1, version, f"package version differs from {pyproject_path.name} version {expected}"))
    return issues


def check_frontend_owner_names(
    root: Path,
    contents: Mapping[Path, str] | None = None,
) -> list[DocumentationIssue]:
    """Keep the frontend state ownership guidance on current hook names."""
    frontend_readme = root / "frontend" / "README.md"
    text = (
        contents.get(frontend_readme, "")
        if contents is not None
        else frontend_readme.read_text(encoding="utf-8")
    )
    issues: list[DocumentationIssue] = []
    for owner in ("useApexAssistant", "useCortexRuns"):
        if re.search(rf"\b{owner}\b", text):
            issues.append(DocumentationIssue(
                frontend_readme, 1, owner, "removed frontend owner is still documented",
            ))
    for owner in ("useLynxThread", "useLynxModel"):
        if not re.search(rf"\b{owner}\b", text):
            issues.append(DocumentationIssue(
                frontend_readme, 1, owner, "current Lynx owner is missing",
            ))
    return issues


def check_lynx_shortcuts(readme: Path) -> list[DocumentationIssue]:
    """Compare the README shortcut rows with the catalog served to the drawer."""
    from core.agent.prompting import shortcut_catalog

    catalog = shortcut_catalog()
    issues = []
    lines = readme.read_text(encoding="utf-8").splitlines()
    for scope, title in (("all", "All projects"), ("project", "One project")):
        expected = sorted(entry["label"] for entry in catalog[scope])
        for number, line in enumerate(lines, 1):
            if not line.startswith("|"):
                continue
            heading, *labels = (cell.strip() for cell in line.strip("| ").split("|"))
            if heading == title:
                if sorted(labels) != expected:
                    issues.append(DocumentationIssue(
                        readme, number, title, f"expected Lynx shortcuts {expected}",
                    ))
                break
        else:
            issues.append(DocumentationIssue(readme, 1, title, "missing Lynx shortcut row"))
    return issues


def check_briefing_history(
    root: Path,
    *,
    readme_text: str | None = None,
) -> list[DocumentationIssue]:
    """Keep the saved-session read and retired CLI boundary visible in the README."""
    path = root / "README.md"
    readme = readme_text if readme_text is not None else path.read_text(encoding="utf-8")
    issues = []
    paragraphs = [part.casefold() for part in readme.split("\n\n") if "briefing" in part.casefold()]
    if not any("read-only" in part and "evidence" in part for part in paragraphs):
        issues.append(DocumentationIssue(path, 1, "briefings", "missing read-only briefing evidence description"))
    route = "GET /api/v1/briefing-sessions"
    if not re.search(r"GET /api/v1/briefing-sessions(?![\w/-])", readme):
        issues.append(DocumentationIssue(path, 1, route, "missing saved briefing list route"))
    for line, text in enumerate(readme.splitlines(), 1):
        if re.search(r"\bapex\s+briefing\b|POST /api/v1/briefing-sessions", text):
            issues.append(DocumentationIssue(path, line, text.strip(), "retired briefing write"))
    return issues


def public_openapi_routes() -> set[tuple[str, str]]:
    from core.api.app import app

    routes: set[tuple[str, str]] = set()
    for path, operations in app.openapi()["paths"].items():
        for method in operations:
            routes.add((method.upper(), path))
    return routes


def current_agent_profiles() -> dict[str, str]:
    from core.agent.model_catalog import DEFAULT_APEX_MODEL

    return {
        "apex": DEFAULT_APEX_MODEL,
    }


def registered_model_ids() -> set[str]:
    from core.agent.model_catalog import ALL_MODEL_PROFILES

    return {model_id.lower() for model_id in ALL_MODEL_PROFILES}


def run(root: Path = ROOT) -> list[DocumentationIssue]:
    paths = public_document_paths(root)
    contract_paths = [
        root / "README.md",
        root / "frontend" / "README.md",
        root / "docs" / "api.md",
        root / "docs" / "architecture.md",
        root / "docs" / "configuration.md",
        root / "docs" / "identity-and-naming.md",
    ]
    api_path = root / "docs" / "api.md"
    issues: list[DocumentationIssue] = []
    issues.extend(check_links(paths, root))
    issues.extend(check_routes(api_path, public_openapi_routes()))
    issues.extend(check_agent_profiles(contract_paths, current_agent_profiles()))
    issues.extend(check_cors_example(root))
    issues.extend(check_release_version(root))
    issues.extend(check_frontend_owner_names(root))
    issues.extend(check_lynx_shortcuts(root / "README.md"))
    issues.extend(check_briefing_history(root))
    return issues


def main() -> int:
    issues = run()
    if issues:
        for issue in issues:
            print(issue.format(), file=sys.stderr)
        print(f"Documentation check failed with {len(issues)} issue(s).", file=sys.stderr)
        return 1
    print("Documentation check passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
