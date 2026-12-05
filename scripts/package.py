#!/usr/bin/env python3
"""Build a clean, reproducible distributable ZIP package for Chrome / Edge."""

import hashlib
import json
import os
import zipfile

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST_DIR = os.path.join(ROOT_DIR, "dist")

RUNTIME_FILES = (
    "manifest.json",
    "shared.js",
    "page-hook.js",
    "content.js",
    "background.js",
    "popup.html",
    "popup.css",
    "popup.js",
    "icons/icon16.png",
    "icons/icon48.png",
    "icons/icon128.png",
)


def main():
    with open(os.path.join(ROOT_DIR, "manifest.json"), "r", encoding="utf-8") as f:
        manifest = json.load(f)

    version = manifest["version"]
    os.makedirs(DIST_DIR, exist_ok=True)
    archive_name = f"video-speed-controller-v{version}.zip"
    archive_path = os.path.join(DIST_DIR, archive_name)

    with zipfile.ZipFile(archive_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for rel_path in sorted(RUNTIME_FILES):
            full_path = os.path.join(ROOT_DIR, rel_path)
            if not os.path.isfile(full_path):
                raise FileNotFoundError(f"Missing runtime file required for package: {rel_path}")
            # Normalize timestamps for reproducible archive checksums
            info = zipfile.ZipInfo(filename=rel_path, date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            with open(full_path, "rb") as src:
                zf.writestr(info, src.read())

    sha256 = hashlib.sha256()
    with open(archive_path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            sha256.update(chunk)

    size = os.path.getsize(archive_path)
    print(f"[PASS] Packaged {len(RUNTIME_FILES)} files -> dist/{archive_name} ({size:,} bytes)")
    print(f"       SHA-256: {sha256.hexdigest()}")


if __name__ == "__main__":
    main()
