#!/usr/bin/env python3
"""Migrate a legacy (schema v2) MultiAnno project_meta.json to schema v3.

MultiAnno 4.0 no longer reads v2 project files. This script converts:

    folders / labelFolders / "folder id" / labelSource

into:

    images / labels / imageId / labelSourceIds / editLabelSourceId

Usage:
    python scripts/migrate_project_meta_v3.py <project_meta.json> [--in-place]

Without --in-place the converted JSON is printed to stdout.
With --in-place the original file is backed up next to itself as
<name>.v2.bak before being overwritten.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path


def _pick(source: dict, *keys, default=None):
    for key in keys:
        if key in source and source[key] is not None:
            return source[key]
    return default


def _migrate_image(raw: dict, index: int) -> dict:
    raw_id = _pick(raw, "id", "Id", default=index + 1)
    try:
        image_id = int(raw_id)
    except (TypeError, ValueError):
        image_id = index + 1
    meta = _pick(raw, "imageMeta", "image meta", default={}) or {}
    image = {
        "id": image_id,
        "path": raw.get("path", ""),
        "suffix": raw.get("suffix", "") or "",
        "extension": raw.get("extension", "") or "",
        "filesInSceneGroups": _pick(raw, "filesInSceneGroups", "files in sceneGroups", default=0) or 0,
        "filesSkipped": _pick(raw, "filesSkipped", "files Skipped", default=0) or 0,
        "filesTotal": _pick(raw, "filesTotal", "files total", default=0) or 0,
    }
    if meta:
        image["imageMeta"] = {
            "width": _pick(meta, "width", default=0) or 0,
            "height": _pick(meta, "height", default=0) or 0,
            "bands": _pick(meta, "bands", default=1) or 1,
            "dataType": _pick(meta, "dataType", "data type", default="uint8") or "uint8",
        }
    raw_profile = _pick(raw, "rawProfile")
    if raw_profile:
        image["rawProfile"] = raw_profile
    return image


def _path_key(value: str) -> str:
    return value.strip().replace("\\", "/").rstrip("/").lower()


def migrate(meta: dict) -> dict:
    if meta.get("schemaVersion") == 3 and isinstance(meta.get("images"), list):
        raise SystemExit("File is already schema v3; nothing to do.")

    images = [_migrate_image(raw, i) for i, raw in enumerate(meta.get("folders") or [])]
    image_ids = [image["id"] for image in images]

    workspace_path = meta.get("workspacePath") or ""
    workspace_key = _path_key(workspace_path)
    label_paths = []
    for path in meta.get("labelFolders") or []:
        if path and path != "workspace" and path != "none" and path not in label_paths:
            label_paths.append(path)
    # Views may reference label folders that were never added to labelFolders.
    for raw in meta.get("views") or []:
        path = raw.get("labelSource")
        if path and path not in ("workspace", "none") and path not in label_paths:
            label_paths.append(path)

    labels = []
    path_to_label_id = {}
    for i, path in enumerate(label_paths):
        label_id = f"ls_{i + 1}"
        path_to_label_id[path] = label_id
        labels.append(
            {
                "id": label_id,
                "name": os.path.basename(path.rstrip("/\\")) or path,
                "path": path,
                "format": "multianno",
                "suffix": "",
                "extension": ".json",
                "readOnly": bool(workspace_key) and _path_key(path) != workspace_key,
            }
        )

    views = []
    for raw in meta.get("views") or []:
        raw_image_id = _pick(raw, "imageId", "folder id", "folderId")
        try:
            image_id = int(raw_image_id)
        except (TypeError, ValueError):
            image_id = image_ids[0] if image_ids else 1

        source_path = raw.get("labelSource")
        if source_path == "none":
            edit_label_source_id = "none"
        elif not source_path or source_path == "workspace" or _path_key(source_path) == workspace_key:
            edit_label_source_id = "workspace"
        else:
            edit_label_source_id = path_to_label_id.get(source_path)
            if edit_label_source_id is None:
                edit_label_source_id = "workspace"

        view = {
            "id": raw.get("id", f"view {len(views) + 1}"),
            "imageId": image_id,
            "labelSourceIds": [edit_label_source_id]
            if edit_label_source_id not in ("workspace", "none")
            else [],
            "editLabelSourceId": edit_label_source_id,
            "bands": raw.get("bands") or [1],
            "renderMode": raw.get("renderMode") or "gray",
            "isMain": bool(raw.get("isMain", len(views) == 0)),
            "transform": raw.get("transform")
            or {"scaleX": 1, "scaleY": 1, "offsetX": 0, "offsetY": 0},
            "crop": raw.get("crop") or {"t": 0, "r": 100, "b": 100, "l": 0},
        }
        if raw.get("settings") is not None:
            view["settings"] = raw["settings"]
        views.append(view)

    migrated = {
        "schemaVersion": 3,
        "projectName": meta.get("projectName") or "",
        "workspacePath": workspace_path,
    }
    if meta.get("activeWorkspacePath"):
        migrated["activeWorkspacePath"] = meta["activeWorkspacePath"]
    migrated["images"] = images
    migrated["labels"] = labels
    if meta.get("sceneGroups") is not None:
        migrated["sceneGroups"] = meta["sceneGroups"]
    if isinstance(meta.get("taxonomyClasses"), list) and meta["taxonomyClasses"]:
        migrated["taxonomyClasses"] = meta["taxonomyClasses"]
    if isinstance(meta.get("classOrder"), list) and meta["classOrder"]:
        migrated["classOrder"] = meta["classOrder"]
    if isinstance(meta.get("taxonomyAttributes"), list) and meta["taxonomyAttributes"]:
        migrated["taxonomyAttributes"] = meta["taxonomyAttributes"]
    migrated["views"] = views
    return migrated


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("meta_file", help="Path to project_meta.json")
    parser.add_argument("--in-place", action="store_true", help="Overwrite the file (creates a .v2.bak backup)")
    args = parser.parse_args()

    path = Path(args.meta_file)
    with path.open("r", encoding="utf-8") as handle:
        original = json.load(handle)
    migrated = migrate(original)
    text = json.dumps(migrated, indent=2, ensure_ascii=False) + "\n"

    if not args.in_place:
        sys.stdout.write(text)
        return 0

    backup = path.with_suffix(path.suffix + ".v2.bak")
    backup.write_text(path.read_text(encoding="utf-8"), encoding="utf-8")
    path.write_text(text, encoding="utf-8", newline="\n")
    print(f"Migrated {path} -> schema v3 (backup: {backup})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
