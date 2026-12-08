import json
import math
import sys
from pathlib import Path
import bpy
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

stage = Path(sys.argv[sys.argv.index("--") + 1])
bpy.ops.wm.open_mainfile(filepath=str(stage / "fit-input.blend"))
bpy.ops.wm.obj_import(filepath=str(stage / "tevy-jersey.obj"), forward_axis="NEGATIVE_Z", up_axis="Y")
shirt, = [obj for obj in bpy.context.selected_objects if obj.type == "MESH"]
shirt.name = "jersey-stock"
bpy.context.view_layer.objects.active = shirt
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
shirt.data.materials.append(bpy.data.materials.new("jersey-flat"))
bpy.ops.wm.obj_import(filepath=str(stage / "tevy-helmet.obj"), forward_axis="NEGATIVE_Z", up_axis="Y")
helmet, = [obj for obj in bpy.context.selected_objects if obj.type == "MESH"]
helmet.name = "helmet-stock"
bpy.context.view_layer.objects.active = helmet
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
helmet.data.materials.append(bpy.data.materials.new("helmet-flat"))
for polygon in helmet.data.polygons:
    polygon.use_smooth = True
bpy.context.view_layer.update()
for polygon in shirt.data.polygons:
    polygon.use_smooth = True

def world(obj):
    return [obj.matrix_world @ vertex.co for vertex in obj.data.vertices]

def polygons(obj):
    return [tuple(face.vertices) for face in obj.data.polygons]

def copy(obj, name):
    distinct = obj.copy()
    distinct.name = name
    bpy.context.collection.objects.link(distinct)
    return distinct

def average(vertices):
    return sum(vertices, Vector()) / len(vertices)

def range_for(vertices, axis):
    return max(v[axis] for v in vertices) - min(v[axis] for v in vertices)

def edge_boundary(obj):
    # The extraction preserved UV-split vertices, so weld only the analysis keys.
    def key(vertex):
        return tuple(round(c, 5) for c in vertex.co)
    edges = {}
    points = {}
    for face in obj.data.polygons:
        for index in range(len(face.vertices)):
            a = obj.data.vertices[face.vertices[index]]
            b = obj.data.vertices[face.vertices[(index + 1) % len(face.vertices)]]
            keys = tuple(sorted((key(a), key(b))))
            edges[keys] = edges.get(keys, 0) + 1
            points[key(a)] = a.co
            points[key(b)] = b.co
    boundary = {key for edge, count in edges.items() if count == 1 for key in edge}
    return [points[key] for key in boundary]

def helmet_fit(head, brows, scalp, sample):
    h = copy(helmet, f"helmet_{sample}")
    width = range_for(scalp, 0)
    crown = max(v.z for v in scalp)
    brow = max(v.z for v in brows)
    front = min(v.y for v in scalp)
    rear = max(v.y for v in scalp)
    center_y = (front + rear) / 2
    mins = Vector([min(v.co[axis] for v in h.data.vertices) for axis in range(3)])
    maxs = Vector([max(v.co[axis] for v in h.data.vertices) for axis in range(3)])
    local_origin = (mins + maxs) * .5
    hx, hy, hz = (maxs - mins) * .5
    shell_vertices = [vertex.co.copy() for vertex in h.data.vertices]
    shell_faces = polygons(h)
    shell_tree = BVHTree.FromPolygons(shell_vertices, shell_faces, all_triangles=True)
    hd = world(head)
    surface = [face for face in polygons(head) if any(hd[i].z >= brow - .18 for i in face)]
    used = sorted({i for face in surface for i in face})
    remap = {i:j for j,i in enumerate(used)}
    hd = [hd[i] for i in used]
    surface = [tuple(remap[i] for i in face) for face in surface]
    scalp_center = average([v for v in scalp if v.z >= crown-.006])
    rim_points = [v for v in shell_vertices if abs(v.x-local_origin.x)<.36*hx and v.y<local_origin.y-.50*hy and v.z>local_origin.z+.05*hz]
    best = None
    for width_factor in (1.16, 1.26, 1.36, 1.46):
        for depth_factor in (1.16, 1.26, 1.36, 1.45):
            for height_factor in (.82, 1.0, 1.13):
                sx = width*width_factor/(2*hx)
                sy = (rear-front)*depth_factor/(2*hy)
                sz = (sx+sy)*.5*height_factor
                for pitch_degrees in (-4,0,4,8):
                    pitch = math.radians(pitch_degrees)
                    for setback in (-.014, -.007, 0, .007):
                        for clearance in (-.004,.003,.010,.017):
                            h.scale = (sx,sy,sz)
                            h.rotation_euler = (pitch,0,0)
                            center = Vector((0, center_y+setback, crown + .116*sz+clearance-hz*sz))
                            basis = Matrix.LocRotScale(Vector(), h.rotation_euler.to_quaternion(), h.scale)
                            h.location = center - basis @ local_origin
                            matrix = Matrix.LocRotScale(h.location, h.rotation_euler.to_quaternion(), h.scale)
                            inverse = matrix.inverted()
                            inside = BVHTree.FromPolygons([inverse @ v for v in hd], surface)
                            hit = inside.overlap(shell_tree)
                            rim_world = [matrix @ v for v in rim_points]
                            above = bool(rim_world) and min(v.z for v in rim_world) > brow+.004
                            local_center = inverse @ scalp_center
                            nearest, _, _, _ = shell_tree.find_nearest(local_center)
                            gap = (matrix @ nearest - scalp_center).length
                            obstruction = not above or bool(hit) or gap > .018
                            distortion = abs(sx/sy - 1) + abs(sz/sy - 1)
                            cost = abs(width_factor-1.28)*.06 + clearance + abs(setback)*.5 + abs(pitch)*.025 + distortion*.025
                            score = (int(obstruction), int(not above), len(hit), float(gap), cost)
                            if best is None or score < best[0]:
                                nearest, _, _, _ = shell_tree.find_nearest(local_center)
                                best = (score, h.location.copy(), h.scale.copy(), h.rotation_euler.copy(),
                                        above, len(hit), gap, hit[:50], matrix)
    _, h.location, h.scale, h.rotation_euler, above, hits, gap, sample_hit, matrix = best
    contact_points = [matrix @ shell_vertices[shell_faces[i][0]] for _,i in sample_hit]
    bounds = [[round(reducer(v[j] for v in contact_points),5) for j in range(3)]
              for reducer in (min,max)] if contact_points else []
    return h, above, hits, gap, bounds
output = {}
display = []
for age in (16,30,60):
    parts = {kind: bpy.data.objects[f"{kind}-{age}"] for kind in ("head", "eyes", "hair", "eyebrows", "eyelashes")}
    head = parts["head"]
    points = world(head)
    brows = world(parts["eyebrows"])
    eye_vertices = world(parts["eyes"])
    eyes = average(eye_vertices)
    eye_centers = []
    for side in (-1, 1):
        half = [v for v in eye_vertices if side*v.x > 0]
        front = min(v.y for v in half)
        eye_center = average([v for v in half if v.y < front + .007])
        eye_centers.append([eye_center.x, eye_center.z, -eye_center.y])
    crown = max(v.z for v in points)
    scalp = [v for v in points if v.z > crown - .105]
    h, above, checks, gap, contacts = helmet_fit(head, brows, scalp, age)

    j = copy(shirt, f"jersey_{age}")
    neck = [v for v in points if crown-.285 < v.z < crown-.267 and abs(v.x)<.085]
    neck_center = average(neck)
    boundary = edge_boundary(shirt)
    collar = [v for v in boundary if v.z > max(p.z for p in boundary) - .105]
    stock_center = average(collar)
    real_width = range_for(neck, 0)
    stock_width = range_for(collar, 0)
    j.scale = (real_width/stock_width*1.13, .59, .54)
    j.location = neck_center - Vector([a*b for a,b in zip(stock_center,j.scale)])
    j.location.z += .011
    j.location.y -= .028
    bpy.context.view_layer.update()
    neck_open = len(collar) > 40 and j.scale.x > 0
    for kind, obj in parts.items():
        obj.name = f"{kind}_{age}"
        for key in list(obj.data.shape_keys.key_blocks)[1:]:
            key.value = 0
    display.extend([*parts.values(), h, j])
    output[age] = {
        "aboveBrows": above, "headHelmetTriangles": checks, "crownGapApprox": gap, "contacts": contacts, "jersey": neck_open, "helmetSeated": gap <= .018,
        "ageKey": f"age-{age}", "normalCenter": [0, eyes.y+.027, eyes.z-.032],
        "eyeCenters": eye_centers, "cameraTarget": [0, crown-.140, -eyes.y*.35],
        "fit": {"neckCenter": list(neck_center), "collar": list(stock_center), "jerseyScale": list(j.scale),
                "helmetLocation": list(h.location), "helmetScale": list(h.scale)}
    }
    print("FIT", age, output[age], flush=True)

bpy.ops.object.select_all(action="DESELECT")
for obj in display:
    obj.select_set(True)
bpy.ops.export_scene.gltf(filepath=str(stage / "portrait.glb"), use_selection=True,
                          export_yup=True, export_animations=False, export_morph=True, export_morph_normal=True)
(stage / "fit.json").write_text(json.dumps(output,indent=2))
