"""Independent check of exported parts with Blender's own mesh code.

Usage: python blender/inspect_stl.py -- face.stl cap.stl
Prints JSON with open edges, bounds and the number of crossing triangle pairs.
"""
import json
import sys

import bpy  # first: the pip package registers bmesh and mathutils
import bmesh
from mathutils.bvhtree import BVHTree


def load(path):
    before = set(bpy.data.objects)
    bpy.ops.wm.stl_import(filepath=path, global_scale=1.0, use_scene_unit=False, forward_axis="Y", up_axis="Z")
    obj = next(o for o in bpy.data.objects if o not in before)
    mesh = bmesh.new()
    mesh.from_mesh(obj.data)
    return mesh


def describe(mesh):
    axes = [[v.co[i] for v in mesh.verts] for i in range(3)]
    return {
        "nonManifoldEdges": sum(1 for e in mesh.edges if not e.is_manifold),
        "volume": mesh.calc_volume(signed=True),
        "min": [min(a) for a in axes],
        "max": [max(a) for a in axes],
    }


def main():
    paths = sys.argv[sys.argv.index("--") + 1:]
    bpy.ops.wm.read_factory_settings(use_empty=True)
    first, second = (load(p) for p in paths)
    crossing = BVHTree.FromBMesh(first).overlap(BVHTree.FromBMesh(second))
    print("RESULT " + json.dumps({"parts": [describe(first), describe(second)], "crossingPairs": len(crossing)}))


if __name__ == "__main__":
    main()
