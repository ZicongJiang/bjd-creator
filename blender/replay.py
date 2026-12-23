"""Replay a web project in Blender and export a reference STL plus a report.

Usage:
  blender -b --factory-startup --disable-autoexec --python-exit-code 1 \
    --python blender/replay.py -- --project project.json --out output

Exit codes: 0 success, 2 bad project, 3 template missing or mismatched,
4 geometry failure. The project file is data only and never selects a path.
"""
import argparse
import hashlib
import json
import math
import os
import sys

import bpy

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class ReplayError(Exception):
    def __init__(self, code, kind, message):
        super().__init__(message)
        self.code, self.kind = code, kind


def load_json(*parts):
    with open(os.path.join(ROOT, *parts), encoding="utf-8") as fh:
        return json.load(fh)


def read_project(path):
    try:
        with open(path, encoding="utf-8") as fh:
            project = json.load(fh)
    except (OSError, ValueError) as exc:
        raise ReplayError(2, "project", f"cannot read project: {exc}")
    if not isinstance(project, dict) or project.get("schemaVersion") != 1 or project.get("unit") != "mm":
        raise ReplayError(2, "project", "unsupported schemaVersion or unit")
    return project


def resolve_asset(project):
    asset_id = project.get("assetId")
    asset = load_json("schemas", "assets.json").get(asset_id) if isinstance(asset_id, str) else None
    if not asset:
        raise ReplayError(2, "project", f"unknown assetId {asset_id!r}")
    if not asset["template"]:
        raise ReplayError(3, "template", f"{asset_id} has no Blender template")
    if project.get("assetVersion") != asset["version"]:
        raise ReplayError(3, "template", f"project needs {project.get('assetVersion')!r}, installed {asset['version']!r}")
    path = os.path.join(ROOT, asset["template"])
    if not os.path.isfile(path):
        raise ReplayError(3, "template", f"template file missing: {asset['template']}")
    with open(path, "rb") as fh:
        digest = hashlib.sha256(fh.read()).hexdigest()
    if digest != load_json("schemas", "asset-manifest.json")[asset_id]["templateSha256"]:
        raise ReplayError(3, "template", "template checksum does not match asset-manifest.json")
    return asset_id, asset, path


def key_weights(project, asset):
    controls = project.get("controls")
    if not isinstance(controls, dict):
        raise ReplayError(2, "project", "controls must be an object")
    weights = {}
    for name, value in controls.items():
        spec = asset["controls"].get(name)
        if spec is None:
            raise ReplayError(2, "project", f"control {name!r} is not allowed for this asset")
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) \
                or not spec["min"] <= value <= spec["max"]:
            raise ReplayError(2, "project", f"control {name!r} is out of range")
        weights[spec["pos"]] = max(value, 0.0)
        weights[spec["neg"]] = max(-value, 0.0)
    return weights


def replay(project_path, out_dir):
    project = read_project(project_path)
    asset_id, asset, template = resolve_asset(project)
    weights = key_weights(project, asset)

    bpy.ops.wm.open_mainfile(filepath=template, load_ui=False, use_scripts=False)
    obj = bpy.data.objects.get(asset_id)
    if obj is None or obj.data.shape_keys is None:
        raise ReplayError(3, "template", "template object or shape keys missing")
    for name, value in weights.items():
        block = obj.data.shape_keys.key_blocks.get(name)
        if block is None:
            raise ReplayError(3, "template", f"shape key {name!r} missing")
        block.value = value

    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.context.view_layer.update()

    os.makedirs(out_dir, exist_ok=True)
    stl = os.path.join(out_dir, f"{asset_id}.blender.stl")
    # Blender works in metres; the STL carries millimetres.
    bpy.ops.wm.stl_export(filepath=stl, export_selected_objects=True, global_scale=1000,
                          use_scene_unit=False, apply_modifiers=True, forward_axis="Y", up_axis="Z")

    # Read the file back instead of trusting the scene.
    before = set(bpy.data.objects)
    bpy.ops.wm.stl_import(filepath=stl, global_scale=1.0, use_scene_unit=False, forward_axis="Y", up_axis="Z")
    imported = next(o for o in bpy.data.objects if o not in before)
    coords = [imported.matrix_world @ v.co for v in imported.data.vertices]
    if not coords:
        raise ReplayError(4, "geometry", "exported STL is empty")
    return {
        "status": "ok",
        "assetId": asset_id,
        "assetVersion": asset["version"],
        "blender": bpy.app.version_string,
        "unit": "mm",
        "weights": weights,
        "bounds": {
            "min": [round(min(c[i] for c in coords), 6) for i in range(3)],
            "max": [round(max(c[i] for c in coords), 6) for i in range(3)],
        },
        "stl": os.path.basename(stl),
    }


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(prog="replay.py")
    parser.add_argument("--project", required=True)
    parser.add_argument("--out", required=True)
    args = parser.parse_args(argv)
    out_dir = os.path.abspath(args.out)
    code = 0
    try:
        report = replay(os.path.abspath(args.project), out_dir)
    except ReplayError as exc:
        code, report = exc.code, {"status": "failed", "kind": exc.kind, "message": str(exc)}
    except Exception as exc:
        code, report = 4, {"status": "failed", "kind": "geometry", "message": str(exc)}
    os.makedirs(out_dir, exist_ok=True)
    with open(os.path.join(out_dir, "replay-report.json"), "w", encoding="utf-8") as fh:
        json.dump(report, fh, indent=2)
    print(json.dumps(report))
    if code:
        sys.exit(code)


if __name__ == "__main__":
    main()
