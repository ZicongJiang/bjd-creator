"""Turn the quad control cages of face and cap (OBJ, Y up, face +Z) into the web head package.

  python3 tools/build_rig.py assets/face.obj assets/cap.obj tools/qinglan.regions.json web/public/assets/heads/qinglan.rig.json

Both cages share one coordinate system and touch along identical, opposite quads.
The region file is in the cage's own units and describes the doll's left side:
openings are closed loops of face vertices where the skin turns into the inner
wall: the neck slot and both eyes. center is seen from the front (x to the left side, z up); the ends of the two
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


def mating_quads(face_points, face_quads, cap_points, cap_quads):
    """Quads where cap and face touch, as (face quads, cap quads). They must match exactly."""
    key = lambda p: tuple(round(c * 1e5) for c in p)
    ids = {key(p): i for i, p in enumerate(face_points)}
    twin = [ids.get(key(p)) for p in cap_points]
    by_corners = {frozenset(q): i for i, q in enumerate(face_quads)}
    face, cap = [], []
    for index, quad in enumerate(cap_quads):
        corners = [twin[i] for i in quad]
        if None in corners:
            continue
        match = by_corners.get(frozenset(corners))
        if match is None:
            raise ValueError("cap and face share points but not the same quads")
        start = face_quads[match].index(corners[0])
        if face_quads[match][start - 1] != corners[1]:
            raise ValueError("a mating quad faces the wrong way")
        face.append(match)
        cap.append(index)
    if len({i for i in twin if i is not None}) != len({i for q in face for i in face_quads[q]}):
        raise ValueError("cap and face also touch outside the mating quads")
    return face, cap


SNAP = 0.006  # interface points closer to the plane than this are meant to be flat
POCKET = 200  # a separate patch behind the interface with fewer quads is a magnet hole


def flatten_interface(parts, mates):
    """Close the magnet holes and make the interface one flat plane with two locating pins.

    Vertices and quads keep their numbers: the points of a hole's wall and floor
    move into the plane, spread evenly inside its rim. Returns the plane and the
    center of each hole.
    """
    pockets = [separate_patches(points, quads, mate) for (points, quads), mate in zip(parts, mates)]
    points, quads = parts[0]
    flat = {i for q in mates[0] for i in quads[q]}
    # Fit z = slope * y + offset. The head is mirrored, so the plane does not lean sideways.
    # The first fit uses every point. The second leaves out the pins.
    for _ in range(3):
        ys = [points[i][1] for i in flat]
        zs = [points[i][2] for i in flat]
        my, mz = sum(ys) / len(ys), sum(zs) / len(zs)
        slope = sum((y - my) * (z - mz) for y, z in zip(ys, zs)) / sum((y - my) ** 2 for y in ys)
        size = math.hypot(1, slope)
        normal = (0.0, -slope / size, 1 / size)
        offset = normal[1] * my + normal[2] * mz
        flat = {i for q in mates[0] for i in quads[q] if abs(height(points[i], normal, offset)) < SNAP}
    along = (0.0, normal[2], -normal[1])

    def in_plane(p):
        return p[0], along[1] * p[1] + along[2] * p[2]

    def lift(u, v):
        return u, offset * normal[1] + v * along[1], offset * normal[2] + v * along[2]

    centers = []
    for (points, quads), mate, holes in zip(parts, mates, pockets):
        for i in {i for q in mate for i in quads[q]}:
            if abs(height(points[i], normal, offset)) < SNAP:
                points[i] = lift(*in_plane(points[i]))
        rim_points = {i for q in mate for i in quads[q]}
        for hole in holes:
            inside = {i for q in hole for i in quads[q]}
            rim = inside & rim_points
            neighbours = {i: set() for i in inside}
            for q in hole:
                for k in range(4):
                    neighbours[quads[q][k]].update((quads[q][k - 1], quads[q][(k + 1) % 4]))
            at = {i: in_plane(points[i]) for i in rim}
            u, v, radius, error = fit_circle(list(at.values()))
            if points is parts[0][0]:
                centers.append(lift(0.0 if abs(u) < 1e-4 else u, v))
                print(f"magnet hole at {centers[-1]}, radius {radius:.4f} (fit within {error:.4f})")
            at.update({i: (u, v) for i in inside - rim})
            # Each inner point ends in the middle of its neighbours, which never folds inside a round rim.
            for _ in range(5000):
                for i in inside - rim:
                    near = [at[n] for n in neighbours[i]]
                    at[i] = (sum(p[0] for p in near) / len(near), sum(p[1] for p in near) / len(near))
            for i in inside - rim:
                points[i] = lift(*at[i])
    return normal, offset, centers, [{q for hole in holes for q in hole} for holes in pockets]


def height(point, normal, offset):
    return sum(a * b for a, b in zip(point, normal)) - offset


def fit_circle(at):
    """Least-squares circle: center u, center v, radius, worst distance from it."""
    mu, mv = (sum(p[k] for p in at) / len(at) for k in (0, 1))
    suu = svv = suv = su = sv = 0.0
    for u, v in at:
        u, v = u - mu, v - mv
        q = u * u + v * v
        suu, svv, suv, su, sv = suu + u * u, svv + v * v, suv + u * v, su + q * u / 2, sv + q * v / 2
    det = suu * svv - suv * suv
    cu, cv = (su * svv - sv * suv) / det + mu, (sv * suu - su * suv) / det + mv
    distances = [math.hypot(u - cu, v - cv) for u, v in at]
    radius = sum(distances) / len(distances)
    return cu, cv, radius, max(abs(d - radius) for d in distances)


def separate_patches(points, quads, mate):
    """Small quad patches that only the interface connects to the rest of the part."""
    border = {i for q in mate for i in quads[q]}
    rest = set(range(len(quads))) - set(mate)
    edges = {}
    for q in rest:
        for k in range(4):
            edges.setdefault(frozenset((quads[q][k - 1], quads[q][k])), []).append(q)
    links = {q: set() for q in rest}
    for pair in edges.values():
        if len(pair) == 2:
            links[pair[0]].add(pair[1])
            links[pair[1]].add(pair[0])
    out = []
    while rest:
        patch, stack = set(), [rest.pop()]
        while stack:
            q = stack.pop()
            patch.add(q)
            found = links[q] & rest
            rest -= found
            stack.extend(found)
        if len(patch) < POCKET and border & {i for q in patch for i in quads[q]}:
            out.append(sorted(patch))
    return sorted(out)


def opening_direction(points, quads, mate):
    """Direction in the middle plane that lifts the cap off without catching on the face."""
    normals = []
    for index in mate:
        a, b, c, d = (points[i] for i in quads[index])
        u = [c[k] - a[k] for k in range(3)]
        v = [d[k] - b[k] for k in range(3)]
        n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
        length = math.hypot(*n)
        normals.append([x / length for x in n])
    best = None
    for degree in range(0, 360):
        way = (0.0, math.cos(math.radians(degree)), math.sin(math.radians(degree)))
        worst = max(sum(x * y for x, y in zip(n, way)) for n in normals)
        if best is None or worst < best[0]:
            best = (worst, degree, way)
    print(f"cap opens {best[1]} degrees above straight back, worst contact {best[0]:.3f} (below 0 is free)")
    if best[0] > 0:
        raise ValueError("the cap catches on the face in every direction")
    return [round(x, 6) for x in best[2]]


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


def outer_quads(points, quads, mate, openings):
    """The skin that is seen from outside, up to the mating surface and the openings."""
    barrier = {frozenset(pair) for loop in openings for pair in zip(loop, loop[1:] + loop[:1])}
    skip = set(mate)
    sides = {}
    for q, quad in enumerate(quads):
        for k in range(4):
            sides.setdefault(frozenset((quad[k], quad[(k + 1) % 4])), []).append(q)
    if not barrier <= sides.keys():
        raise ValueError("an opening does not follow the edges of the cage")
    left, patches = set(range(len(quads))) - skip, []
    while left:
        stack = [left.pop()]
        patch = set(stack)
        while stack:
            quad = quads[stack.pop()]
            for k in range(4):
                edge = frozenset((quad[k], quad[(k + 1) % 4]))
                for q in sides[edge] if edge not in barrier else ():
                    if q in left:
                        left.remove(q)
                        patch.add(q)
                        stack.append(q)
        patches.append(patch)

    def size(patch):
        used = [points[i] for q in patch for i in quads[q]]
        return sum(max(p[k] for p in used) - min(p[k] for p in used) for k in range(3))

    return sorted(max(patches, key=size))


def flat(points):
    return [round(c, 6) + 0.0 for p in points for c in p]


def main():
    face_path, cap_path, config_path, out = sys.argv[1:]
    points, quads = read_obj(face_path)
    cap_points, cap_quads = read_obj(cap_path)
    mate, cap_mate = mating_quads(points, quads, cap_points, cap_quads)
    locked = set(locked_vertices(points, quads)) | {i for q in mate for i in quads[q]}
    normal, offset, anchors, pockets = flatten_interface([(points, quads), (cap_points, cap_quads)], [mate, cap_mate])
    locked |= {i for q in pockets[0] for i in quads[q]}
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
        "vertices": flat(points), "quads": [i for q in quads for i in q], "mate": mate,
        "outer": outer_quads(points, quads, mate, config["openings"]),
        "cap": {
            "vertices": flat(cap_points), "quads": [i for q in cap_quads for i in q], "mate": cap_mate,
            "outer": outer_quads(cap_points, cap_quads, cap_mate, []),
            "open": opening_direction(cap_points, cap_quads, cap_mate),
        },
        "interface": {"normal": normal, "offset": offset, "magnets": anchors},
        "locked": sorted(locked), "guard": config["guard"], "regions": config["regions"],
    }
    with open(out, "w", encoding="utf-8") as fh:
        json.dump(rig, fh, ensure_ascii=False, separators=(",", ":"))
        fh.write("\n")
    print(len(points), "vertices,", len(quads), "quads,", len(rig["locked"]), "locked,", rig["regions"])


if __name__ == "__main__":
    main()
