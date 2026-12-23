"""Build the T02 probe: a 20 mm cube with one cut corner and four shape keys.

The cut corner sits at the doll's +X, front (-Y), top (+Z). It leaves the
20 x 20 x 20 mm bounding box intact and makes any axis swap or mirror visible.

Usage: blender -b --factory-startup --python blender/build_probe.py
"""
import hashlib
import json
import os
import sys

import bpy

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSET_ID = "T02-CUBE"
HALF = 0.010  # metres
CUT = 0.008


def main():
    with open(os.path.join(ROOT, "schemas", "assets.json"), encoding="utf-8") as fh:
        asset = json.load(fh)[ASSET_ID]
    template = os.path.join(ROOT, asset["template"])
    glb = os.path.join(ROOT, "web", "public", asset["glb"])

    bpy.ops.wm.read_factory_settings(use_empty=True)
    h, c = HALF, HALF - CUT
    verts = [
        (-h, -h, -h), (h, -h, -h), (h, h, -h), (-h, h, -h),
        (-h, -h, h), (h, h, h), (-h, h, h),
        (c, -h, h), (h, -h, c), (h, -c, h),
    ]
    faces = [
        (0, 3, 2, 1), (0, 1, 8, 7, 4), (1, 2, 5, 9, 8),
        (2, 3, 6, 5), (3, 0, 4, 6), (4, 7, 9, 5, 6), (7, 8, 9),
    ]
    mesh = bpy.data.meshes.new(ASSET_ID)
    mesh.from_pydata(verts, [], faces)
    mesh.validate()
    obj = bpy.data.objects.new(ASSET_ID, mesh)
    bpy.context.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)

    obj.shape_key_add(name="Basis", from_mix=False)
    for name, axis, factor in (
        ("width_pos", 0, 1.2), ("width_neg", 0, 0.8),
        ("front_depth_pos", 1, 1.2), ("front_depth_neg", 1, 0.8),
    ):
        # from_mix would copy the current blend, including earlier keys.
        key = obj.shape_key_add(name=name, from_mix=False)
        key.value = 0.0
        for point in key.data:
            if axis == 0 or point.co[1] < 0:  # depth moves the front half only
                point.co[axis] *= factor

    obj["assetId"] = ASSET_ID
    obj["assetVersion"] = asset["version"]
    os.makedirs(os.path.dirname(template), exist_ok=True)
    os.makedirs(os.path.dirname(glb), exist_ok=True)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=template, compress=True)
    bpy.ops.export_scene.gltf(filepath=glb, export_format="GLB", export_morph=True, export_yup=True)

    manifest = {ASSET_ID: {
        "version": asset["version"],
        "blender": bpy.app.version_string,
        "templateSha256": sha256(template),
        "glbSha256": sha256(glb),
    }}
    with open(os.path.join(ROOT, "schemas", "asset-manifest.json"), "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, indent=2)
        fh.write("\n")
    print("built", template, glb)


def sha256(path):
    with open(path, "rb") as fh:
        return hashlib.sha256(fh.read()).hexdigest()


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"build_probe failed: {exc}", file=sys.stderr)
        sys.exit(1)
