"""Give a quad control cage its editable regions and export a web rig.

A region is a pair of vertex groups, <name>_L and <name>_R, whose weights say
how far each vertex follows a slider (1 = full distance, 0 = not at all).

Create the groups once from a region file:
  blender -b --factory-startup --python-exit-code 1 --python blender/head_regions.py -- \
    create --cage assets/cage.obj --regions assets/regions.json --blend assets/head.blend

Repaint weights in Blender if you like, save, then export what the file holds:
  blender -b --factory-startup --python-exit-code 1 --python blender/head_regions.py -- \
    export --blend assets/head.blend --regions assets/regions.json --rig assets/head.rig.json

Coordinates in the region file use the cage's own units, seen from the front:
x to the doll's left, z up. Only the left side is described; the right mirrors it.
"""
import argparse
import json
import math
import os
import sys
from collections import deque

import bpy

CAGE = "control_cage"
OUTER_FACING = 0.05  # how far a normal must turn to the front (-Y) to be seed skin


def smootherstep(t):
    t = min(1.0, max(0.0, t))
    return t * t * t * (t * (6 * t - 15) + 10)


def curve_distance(x, z, curve):
    """Nearest point of a polyline in the front view. Returns (dx, dz, distance)."""
    best = None
    for (ax, az), (bx, bz) in zip(curve, curve[1:]):
        ux, uz = bx - ax, bz - az
        t = min(1.0, max(0.0, ((x - ax) * ux + (z - az) * uz) / (ux * ux + uz * uz)))
        dx, dz = x - (ax + t * ux), z - (az + t * uz)
        d = math.hypot(dx, dz)
        if best is None or d < best[2]:
            best = (dx, dz, d)
    return best


def region_weight(x, z, region):
    """Weight for one front-view position on the left half."""
    dx, dz, d = curve_distance(x, z, region["curve"])
    if d < 1e-9:
        return 1.0
    side = region["sideOuter"] if dx > 0 else region["sideInner"]
    height = region["above"] if dz > 0 else region["below"]
    # Blend the reach by direction, so the border is an ellipse and not a box.
    reach = 1.0 / math.hypot((dx / d) / side, (dz / d) / height)
    core = region["core"]
    return 1.0 - smootherstep((d / reach - core) / (1.0 - core))


def compute_groups(mesh, region):
    """Return {vertex: weight} for the left and right group."""
    verts = mesh.vertices
    field = [region_weight(abs(v.co.x), v.co.z, region) for v in verts]
    neighbours = [[] for _ in verts]
    for edge in mesh.edges:
        a, b = edge.vertices
        neighbours[a].append(b)
        neighbours[b].append(a)
    # Walk outward from the skin on the curve. The inner wall lies behind a ring
    # of zero weights, so the walk never reaches it.
    start = [v.index for v in verts if field[v.index] > 0.95 and v.normal.y < -OUTER_FACING
             and v.co.y < region["seedMaxY"]]
    if not start:
        raise ValueError(f"no skin found on the curve of {region['name']}")
    skin, queue = set(start), deque(start)
    while queue:
        for n in neighbours[queue.popleft()]:
            if n not in skin and field[n] > 0.0 and verts[n].co.y < region["skinMaxY"]:
                skin.add(n)
                queue.append(n)
    left, right = {}, {}
    half = region["midBlend"]
    for i in skin:
        # The two sides share the middle and always add up to the full field.
        share = smootherstep((verts[i].co.x + half) / (2 * half))
        if field[i] * share > 1e-4:
            left[i] = field[i] * share
        if field[i] * (1 - share) > 1e-4:
            right[i] = field[i] * (1 - share)
    return left, right


def load_regions(path):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def create(args):
    if os.path.exists(args.blend) and not args.replace:
        raise ValueError(f"{args.blend} exists and may hold painted weights; pass --replace to rebuild it")
    config = load_regions(args.regions)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.wm.obj_import(filepath=os.path.abspath(args.cage), forward_axis="NEGATIVE_Z", up_axis="Y")
    obj = bpy.context.selected_objects[0]
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    obj.name = obj.data.name = CAGE
    for region in config["regions"]:
        for side, weights in zip("LR", compute_groups(obj.data, region)):
            group = obj.vertex_groups.new(name=f"{region['name']}_{side}")
            for index, weight in weights.items():
                group.add([index], weight, "REPLACE")
    obj.vertex_groups.active_index = 0
    subdivision = obj.modifiers.new("preview_subdivision", "SUBSURF")
    subdivision.levels = 1
    subdivision.render_levels = 2
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(args.blend), compress=True)
    print("created", args.blend, [g.name for g in obj.vertex_groups])


def export(args):
    config = load_regions(args.regions)
    bpy.ops.wm.open_mainfile(filepath=os.path.abspath(args.blend), load_ui=False, use_scripts=False)
    obj = bpy.data.objects[CAGE]
    mesh = obj.data
    if any(len(p.vertices) != 4 for p in mesh.polygons):
        raise ValueError("the control cage must contain quads only")
    names = {g.index: g.name for g in obj.vertex_groups}
    groups = {name: [] for name in names.values()}
    for v in mesh.vertices:
        for g in v.groups:
            if g.weight > 0:
                groups[names[g.group]].append([v.index, round(g.weight, 5)])
    wanted = [f"{r['name']}_{s}" for r in config["regions"] for s in "LR"]
    missing = [n for n in wanted if not groups.get(n)]
    if missing:
        raise ValueError(f"empty or missing vertex groups: {missing}")
    rig = {
        "format": "bjd-head-rig",
        "version": 1,
        "id": config["id"],
        "nameZh": config["nameZh"],
        "axes": "Z up, face -Y",
        "defaultHeightMm": config["defaultHeightMm"],
        "vertices": [round(c, 6) for v in mesh.vertices for c in v.co],
        "quads": [i for p in mesh.polygons for i in p.vertices],
        "groups": {n: groups[n] for n in wanted},
    }
    with open(args.rig, "w", encoding="utf-8") as fh:
        json.dump(rig, fh, ensure_ascii=False, separators=(",", ":"))
    print("exported", args.rig, {n: len(g) for n, g in rig["groups"].items()})


def main():
    parser = argparse.ArgumentParser(prog="head_regions.py")
    commands = parser.add_subparsers(dest="command", required=True)
    make = commands.add_parser("create")
    make.add_argument("--cage", required=True)
    make.add_argument("--replace", action="store_true")
    out = commands.add_parser("export")
    out.add_argument("--rig", required=True)
    for sub in (make, out):
        sub.add_argument("--regions", required=True)
        sub.add_argument("--blend", required=True)
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
    {"create": create, "export": export}[args.command](args)


if __name__ == "__main__":
    main()
