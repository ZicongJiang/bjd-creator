"""Turn a quad control cage (OBJ, Y up, face +Z) into the web head package.

  python3 tools/build_rig.py assets/cage.obj tools/qinglan.regions.json web/public/assets/heads/qinglan.rig.json

The region file is in the cage's own units and describes the doll's left side:
center is seen from the front (x to the left side, z up); the ends of the two
control lines are surface distances from that center (outward, up).
"""
import json
import math
import sys


def read_obj(path):
    points, quads = [], []
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            parts = line.split()
            if not parts:
                continue
            if parts[0] == "v":
                x, y, z = map(float, parts[1:4])
                points.append((x, -z, y))  # to Z up, face -Y
            elif parts[0] == "f":
                corners = [int(p.split("/")[0]) - 1 for p in parts[1:]]
                if len(corners) != 4:
                    raise ValueError("the control cage must contain quads only")
                quads.append(corners)
    return points, quads


def vertex_normals(points, quads):
    normals = [[0.0, 0.0, 0.0] for _ in points]
    for quad in quads:
        a, b, c, d = (points[i] for i in quad)
        u = [c[k] - a[k] for k in range(3)]
        v = [d[k] - b[k] for k in range(3)]
        n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
        for i in quad:
            for k in range(3):
                normals[i][k] += n[k]
    return normals


def locked_vertices(points, quads):
    """The inner wall and the rims of its openings. They must keep their shape to fit."""
    normals = vertex_normals(points, quads)
    neighbours = [set() for _ in points]
    for quad in quads:
        for k in range(4):
            neighbours[quad[k]].update((quad[k - 1], quad[(k + 1) % 4]))
    cy = sum(p[1] for p in points) / len(points)
    inward = {i for i, (p, n) in enumerate(zip(points, normals)) if p[0] * n[0] + (p[1] - cy) * n[1] < 0}
    # Nose and ears have inward-facing spots too. The inner wall is the largest patch.
    wall = set()
    while inward:
        patch, stack = set(), [inward.pop()]
        while stack:
            i = stack.pop()
            patch.add(i)
            found = neighbours[i] & inward
            inward -= found
            stack.extend(found)
        wall = max(wall, patch, key=len)
    for _ in range(2):
        wall |= {n for i in wall for n in neighbours[i]}
    return sorted(wall)


def front_anchor(points, quads, x, z):
    """Frontmost [quad, u, v] at a front-view position."""
    best = None
    for index, quad in enumerate(quads):
        a, b, c, d = (points[i] for i in quad)
        if not min(p[0] for p in (a, b, c, d)) <= x <= max(p[0] for p in (a, b, c, d)):
            continue
        u = v = 0.5
        for _ in range(20):
            w = ((1 - u) * (1 - v), u * (1 - v), u * v, (1 - u) * v)
            px, pz = (sum(wi * p[k] for wi, p in zip(w, (a, b, c, d))) for k in (0, 2))
            du = [(1 - v) * (b[k] - a[k]) + v * (c[k] - d[k]) for k in (0, 2)]
            dv = [(1 - u) * (d[k] - a[k]) + u * (c[k] - b[k]) for k in (0, 2)]
            det = du[0] * dv[1] - du[1] * dv[0]
            if abs(det) < 1e-12:
                break
            ex, ez = x - px, z - pz
            u += (ex * dv[1] - ez * dv[0]) / det
            v += (du[0] * ez - du[1] * ex) / det
        else:
            if -1e-9 <= u <= 1 + 1e-9 and -1e-9 <= v <= 1 + 1e-9:
                w = ((1 - u) * (1 - v), u * (1 - v), u * v, (1 - u) * v)
                y = sum(wi * p[1] for wi, p in zip(w, (a, b, c, d)))
                if best is None or y < best[0]:
                    best = (y, [index, round(u, 6), round(v, 6)])
    if best is None:
        raise ValueError(f"no skin at x={x}, z={z}")
    return best[1]


def main():
    cage, config_path, out = sys.argv[1:]
    points, quads = read_obj(cage)
    with open(config_path, encoding="utf-8") as fh:
        config = json.load(fh)
    for region in config["regions"].values():
        region["center"] = front_anchor(points, quads, *region["center"])
        for line in (region["h"], region["v"]):
            if any(math.hypot(*end) == 0 for end in line["ends"]):
                raise ValueError("a control line end sits on the center")
    rig = {
        "format": "bjd-head-rig", "version": 2, "id": config["id"], "nameZh": config["nameZh"],
        "axes": "Z up, face -Y", "defaultHeightMm": config["defaultHeightMm"],
        "vertices": [round(c, 6) + 0.0 for p in points for c in p],
        "quads": [i for q in quads for i in q],
        "locked": locked_vertices(points, quads), "guard": config["guard"], "regions": config["regions"],
    }
    with open(out, "w", encoding="utf-8") as fh:
        json.dump(rig, fh, ensure_ascii=False, separators=(",", ":"))
        fh.write("\n")
    print(len(points), "vertices,", len(quads), "quads,", len(rig["locked"]), "locked,", rig["regions"])


if __name__ == "__main__":
    main()
