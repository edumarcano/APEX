"""Translate Python package metadata to the version used by the desktop protocol."""

import re


PACKAGE_VERSION_PATTERN = re.compile(
    r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(alpha|beta|rc)\.(0|[1-9]\d*))?"
)


def desktop_version(version: str) -> str:
    match = re.fullmatch(r"(\d+\.\d+\.\d+)(a|b|rc)(\d+)", version)
    if not match:
        return version
    base, stage, number = match.groups()
    label = {"a": "alpha", "b": "beta", "rc": "rc"}[stage]
    return f"{base}-{label}.{number}"
