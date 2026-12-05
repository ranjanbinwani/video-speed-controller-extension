#!/usr/bin/env python3
"""Static validator for manifest.json, extension assets, HTML references, and JS hygiene."""

import json
import os
import re
import struct
import sys

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SEMVER_RE = re.compile(r"^\d+(\.\d+){1,3}$")
JS_FILES = ("shared.js", "page-hook.js", "content.js", "background.js", "popup.js")
VALID_RUN_AT = {"document_start", "document_end", "document_idle"}
VALID_WORLDS = {"ISOLATED", "MAIN"}


def fail(errors, msg):
    errors.append(msg)


def check_manifest(errors):
    manifest_path = os.path.join(ROOT_DIR, "manifest.json")
    if not os.path.isfile(manifest_path):
        fail(errors, "manifest.json is missing")
        return None

    try:
        with open(manifest_path, "r", encoding="utf-8") as f:
            manifest = json.load(f)
    except json.JSONDecodeError as exc:
        fail(errors, f"manifest.json is not valid JSON: {exc}")
        return None

    if manifest.get("manifest_version") != 3:
        fail(errors, "manifest_version must be 3")

    for field in ("name", "version", "description"):
        val = manifest.get(field)
        if not isinstance(val, str) or not val.strip():
            fail(errors, f"manifest.{field} must be a non-empty string")

    version = manifest.get("version", "")
    if isinstance(version, str) and not SEMVER_RE.match(version):
        fail(errors, f"manifest.version '{version}' is not valid extension version format")

    # Background service worker
    sw = manifest.get("background", {}).get("service_worker")
    if not sw or not os.path.isfile(os.path.join(ROOT_DIR, sw)):
        fail(errors, f"Missing background.service_worker file: {sw}")

    # Popup
    popup = manifest.get("action", {}).get("default_popup")
    if not popup or not os.path.isfile(os.path.join(ROOT_DIR, popup)):
        fail(errors, f"Missing action.default_popup file: {popup}")

    # Icons
    for section_name, icon_map in (
        ("icons", manifest.get("icons", {})),
        ("action.default_icon", manifest.get("action", {}).get("default_icon", {})),
    ):
        for size_str, rel_path in icon_map.items():
            full_path = os.path.join(ROOT_DIR, rel_path)
            if not os.path.isfile(full_path):
                fail(errors, f"Missing icon in {section_name}: {rel_path}")
                continue
            try:
                expected = int(size_str)
            except ValueError:
                fail(errors, f"Non-integer icon key '{size_str}' in {section_name}")
                continue
            with open(full_path, "rb") as f:
                header = f.read(24)
            if len(header) < 24 or header[:8] != b"\x89PNG\r\n\x1a\n":
                fail(errors, f"Invalid PNG signature: {rel_path}")
                continue
            w, h = struct.unpack("!II", header[16:24])
            if (w, h) != (expected, expected):
                fail(errors, f"Icon {rel_path} is {w}x{h}, expected {expected}x{expected}")

    # Content scripts
    content_scripts = manifest.get("content_scripts", [])
    if not isinstance(content_scripts, list) or not content_scripts:
        fail(errors, "manifest.content_scripts must be a non-empty list")
    else:
        for idx, entry in enumerate(content_scripts):
            run_at = entry.get("run_at", "document_idle")
            if run_at not in VALID_RUN_AT:
                fail(errors, f"content_scripts[{idx}].run_at invalid: {run_at}")
            world = entry.get("world", "ISOLATED")
            if world not in VALID_WORLDS:
                fail(errors, f"content_scripts[{idx}].world invalid: {world}")
            for js_rel in entry.get("js", []):
                if not os.path.isfile(os.path.join(ROOT_DIR, js_rel)):
                    fail(errors, f"content_scripts[{idx}] missing JS file: {js_rel}")

    return manifest


def check_popup_references(errors):
    popup_path = os.path.join(ROOT_DIR, "popup.html")
    if not os.path.isfile(popup_path):
        fail(errors, "popup.html is missing")
        return

    with open(popup_path, "r", encoding="utf-8") as f:
        html = f.read()

    for attr in ("src", "href"):
        for match in re.finditer(rf'{attr}\s*=\s*"([^"]+)"', html):
            ref = match.group(1)
            if ref.startswith(("http://", "https://", "#", "data:")):
                continue
            if not os.path.isfile(os.path.join(ROOT_DIR, ref)):
                fail(errors, f"popup.html references missing asset: {ref}")


def check_js_hygiene(errors):
    forbidden = (
        (re.compile(r"\beval\s*\("), "Use of eval() violates MV3 CSP"),
        (re.compile(r"\bnew\s+Function\s*\("), "Use of new Function() violates MV3 CSP"),
        (re.compile(r"\bdocument\.write\s*\("), "Avoid document.write()"),
    )

    for rel in JS_FILES:
        full = os.path.join(ROOT_DIR, rel)
        if not os.path.isfile(full):
            fail(errors, f"Missing JS file: {rel}")
            continue
        try:
            with open(full, "r", encoding="utf-8") as f:
                content = f.read()
        except UnicodeDecodeError as exc:
            fail(errors, f"{rel} is not valid UTF-8: {exc}")
            continue

        if "\r\n" in content:
            fail(errors, f"{rel} contains CRLF line endings; expected LF")

        for pattern, reason in forbidden:
            if pattern.search(content):
                fail(errors, f"{rel}: {reason}")


def main():
    errors = []
    manifest = check_manifest(errors)
    check_popup_references(errors)
    check_js_hygiene(errors)

    if errors:
        print("Lint failed:", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        sys.exit(1)

    version = manifest["version"] if manifest else "unknown"
    print(f"[PASS] Lint passed (manifest v{version}, assets, HTML refs, MV3 CSP hygiene)")


if __name__ == "__main__":
    main()
