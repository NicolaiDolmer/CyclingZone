"""Build the one-genome MPFB bust and export three age-adjustable GLB assets."""
import argparse
from math import cos, pi, sin
from pathlib import Path
import random
import sys

import addon_utils
import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

sys.path.insert(0, str(Path(__file__).resolve().parent))
from study import facial, read_inputs

MPFB = "bl_ext.user_default.mpfb"


def linear(channel):
    channel /= 255
    return channel / 12.92 if channel <= .04045 else ((channel + .055) / 1.055) ** 2.4


def color(code):
    return (*[linear(int(code[index:index + 2], 16)) for index in (1, 3, 5)], 1)


def material(name, tint, texture=None):
    value = bpy.data.materials.new(name)
    value.use_nodes = True
    value.diffuse_color = color(tint)
    bsdf = value.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = value.diffuse_color
    bsdf.inputs["Roughness"].default_value = .95
    if texture:
        image = value.node_tree.nodes.new("ShaderNodeTexImage")
        image.image = bpy.data.images.load(str(texture), check_existing=True)
        value.node_tree.links.new(image.outputs["Color"], bsdf.inputs["Base Color"])
    return value


def mesh(name, coords, faces, mat, smooth=True):
    data = bpy.data.meshes.new(name)
    data.from_pydata(coords, [], faces)
    data.update()
    obj = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(obj)
    data.materials.append(mat)
    for polygon in data.polygons:
        polygon.use_smooth = smooth
    return obj


def bones(source):
    return {group.name: {vertex.index for vertex in source.data.vertices
            if any(item.group == group.index for item in vertex.groups)}
            for group in source.vertex_groups
            if group.name in {"body", "helper-l-eye", "helper-r-eye"}}


def crop(source, accepted, coords, mat, height):
    # Clip the neck to one plane while retaining the same interpolation for each morph.
    faces, points, recipes = [], [], []
    indices = {}

    def add(a, b=None):
        a,b = sorted((a, a if b is None else b))
        if (a,b) not in indices:
            weight = 0 if a == b else (height - coords[a].z) / (coords[b].z - coords[a].z)
            indices[(a,b)] = len(points)
            points.append(coords[a].lerp(coords[b], weight))
            recipes.append((a,b,weight))
        return indices[(a,b)]

    for polygon in source.data.polygons:
        face = tuple(polygon.vertices)
        if not all(index in accepted for index in face) or not any(coords[index].z > height for index in face):
            continue
        shape = []
        previous = face[-1]
        for current in face:
            enters = (coords[current].z > height) != (coords[previous].z > height)
            if enters:
                shape.append(add(previous, current))
            if coords[current].z > height:
                shape.append(add(current))
            previous = current
        if len(shape) >= 3:
            faces.append(shape)
    return mesh("mpfb-face", points, faces, mat), points, recipes


def add_keys(obj, targets):
    obj.shape_key_add(name="Basis")
    for name, points in targets.items():
        key = obj.shape_key_add(name=name)
        key.data.foreach_set("co", [value for point in points for value in point])


def character(genome):
    if not bpy.context.preferences.addons.get(MPFB):
        if not addon_utils.enable(MPFB, default_set=True):
            raise RuntimeError("Enable official MPFB in the prototype Blender profile")
    from bl_ext.user_default.mpfb import __file__ as extension
    from bl_ext.user_default.mpfb.services.humanservice import HumanService
    from bl_ext.user_default.mpfb.services.targetservice import TargetService

    macro = TargetService.get_default_macro_info_dict()
    builds = {"climber": (.58, .38), "sprinter": (.78, .51)}
    muscle, weight = builds[genome["bodyType"]]
    macro.update(gender=1, age=.5, muscle=muscle, weight=weight)
    source = HumanService.create_human(mask_helpers=False, feet_on_ground=False, macro_detail_dict=macro)
    bpy.context.view_layer.update()
    evaluated = source.evaluated_get(bpy.context.evaluated_depsgraph_get())
    baseline = [vertex.co.copy() for vertex in evaluated.data.vertices]
    root = Path(extension).parent / "data" / "targets"
    detail_keys = {
        name: TargetService.load_target(source, str(root / spec["target"]), name=name)
        for name, spec in genome["face"].items()
    }
    detail_keys["face-fat"] = TargetService.load_target(
        source, str(root / "head/head-fat-incr.target.gz"), name="face-fat")
    skin = material("skin", genome["skin"])
    groups = bones(source)
    bust, points, recipes = crop(source, groups["body"], baseline, skin, .632)
    original_basis = source.data.shape_keys.key_blocks[0]
    add_keys(bust, {
        name: [point + (key.data[a].co - original_basis.data[a].co).lerp(
            key.data[b].co - original_basis.data[b].co, weight)
            for point, (a,b,weight) in zip(points, recipes)]
        for name, key in detail_keys.items()
    })
    for name, amount in facial(genome).items():
        bust.data.shape_keys.key_blocks[name].value = amount

    # Place eyebrows and hair from the morphed face. The face sliders are fixed for this genome.
    bpy.context.view_layer.update()
    eval_bust = bust.evaluated_get(bpy.context.evaluated_depsgraph_get())
    tree = BVHTree.FromPolygons([vertex.co for vertex in eval_bust.data.vertices],
                               [face.vertices[:] for face in eval_bust.data.polygons])
    for name in facial(genome):
        detail_keys[name].value = facial(genome)[name]
    bpy.context.view_layer.update()
    assets = Path(bpy.utils.extension_path_user(MPFB)) / "data"
    eyes = HumanService.add_mhclo_asset(
        str(assets / "eyes/low-poly/low-poly.mhclo"), source, asset_type="eyes",
        subdiv_levels=0, material_type="NONE", set_up_rigging=False)
    eyes.parent = None
    eyes.name = "makehuman-low-poly-eyes"
    eyes.data.materials.clear()
    eyes.data.materials.append(material("makehuman-brown-eye-map", "#ffffff",
                               assets / "eyes/materials" / f'{genome["eyes"]}_eye.png'))
    for side in ("l", "r"):
        points = [baseline[index] for index in groups["helper-" + side + "-eye"]]
        x = sum(v.x for v in points) / len(points)
        z = sum(v.z for v in points) / len(points)
        brow_path = projected(tree, [(x + dx, z + dz) for dx, dz in
                                     [(-.015,.014),(-.007,.019),(.001,.019),(.012,.015)]])
        tubing("brow-"+side, brow_path, .0018, material("brow-"+side, genome["hair"]))
    bpy.data.objects.remove(source, do_unlink=True)
    scalp(tree, genome)
    wrinkles(tree, genome)
    return tree


def scalp(tree, genome):
    rng = random.Random(genome["seed"])
    center = Vector((0, -.047, .757))
    rings, segments = 8, 30
    waves = [rng.uniform(-.09, .09) for _ in range(segments)]
    vertices, older, faces = [], [], []
    for row in range(rings + 1):
        for section in range(segments):
            theta = section / segments * 2 * pi
            front = max(0, cos(theta))
            max_angle = 1.72 - .62 * front + .11 * sin(theta) + waves[section]
            for result, recession in ((vertices, 0), (older, .34)):
                polar = .012 + row / rings * (max_angle - recession * front)
                ray = Vector((sin(theta)*sin(polar), -cos(theta)*sin(polar), cos(polar)))
                hit, _, _, _ = tree.ray_cast(center, ray, .18)
                point = hit if hit is not None else center + ray * .075
                thickness = .004 + .008 * (1 - row / rings) + .002 * sin(theta * 9 + row)
                result.append(point + ray * thickness)
            if row < rings:
                a = row * segments + section
                b = row * segments + (section + 1) % segments
                faces.append((a, a + segments, b + segments, b))
    hair = mesh("hair", vertices, faces, material("hair", genome["hair"]))
    hair.data.materials.append(material("temples", genome["hair"]))
    for face in hair.data.polygons:
        ring, section = divmod(face.index, segments)
        if ring >= 4 and 4 <= min(section, segments - section) <= 11:
            face.material_index = 1
    add_keys(hair, {"hairline": older})


def projected(tree, path):
    points = []
    for x, z in path:
        hit, _, _, _ = tree.ray_cast((x, -.35, z), (0, 1, 0), .32)
        if hit is not None:
            points.append(hit + Vector((0,-.00075,0)))
    return points


def tubing(name, points, radius, mat):
    if len(points) < 2:
        return None
    vertices, faces = [], []
    for index, point in enumerate(points):
        tangent = (points[min(index + 1, len(points) - 1)] - points[max(index - 1, 0)]).normalized()
        forward = Vector((0,-1,0))
        around = tangent.cross(forward).normalized()
        for side in range(6):
            angle = side / 6 * 2 * pi
            vertices.append(point + radius * (around * cos(angle) + forward * sin(angle)))
            if index < len(points) - 1:
                a = index * 6 + side
                b = index * 6 + (side + 1) % 6
                faces.append((a, b, b + 6, a + 6))
    return mesh(name, vertices, faces, mat)


def wrinkles(tree, genome):
    mat = material("wrinkles", genome["skin"])
    for side in (-1, 1):
        for offset in (0, .003):
            positions = [(side*x, z+offset) for x,z in [(.043,.731),(.049,.729),(.056,.7285)]]
            points = projected(tree, positions)
            obj = tubing(f"wrinkle-{side}-{offset}", points, .00039, mat)
            if obj:
                end = [vertex.co.copy() for vertex in obj.data.vertices]
                for vertex in obj.data.vertices:
                    vertex.co = points[0]
                add_keys(obj, {"wrinkles": end})


def jersey(livery, texture):
    rings = [(.43,.171,.094,-.020),(.50,.199,.100,-.021),(.55,.193,.094,-.024),
             (.575,.164,.079,-.027),(.595,.102,.056,-.033),(.617,.064,.050,-.035),
             (.641,.060,.048,-.040)]
    n = 48
    coords, faces = [], []
    for row, (z, width, depth, y) in enumerate(rings):
        for j in range(n):
            angle = (j / n - .5) * 2 * pi
            coords.append((sin(angle)*width, y-cos(angle)*depth, z))
            if row < len(rings)-1:
                a = row*n+j
                b = row*n+(j+1)%n
                faces.append((a,b,b+n,a+n))
    obj = mesh("UV-jersey", coords, faces, material("jersey-"+livery["id"], "#ffffff", texture))
    uv = obj.data.uv_layers.new(name="LiveryUV")
    for face in obj.data.polygons:
        row,j = divmod(face.index,n)
        for index, (s,t) in zip(face.loop_indices, [(j,row),(j+1,row),(j+1,row+1),(j,row+1)]):
            uv.data[index].uv = (s / n, t / (len(rings)-1))
    return obj


def helmet(livery, tree):
    rings, segments = 10, 40
    vertices, faces = [], []
    center = Vector((0,-.047,.757))
    base = material("shell-"+livery["id"], livery["base"])
    trim = material("trim-"+livery["id"], livery["accent"])
    liner = material("liner-"+livery["id"], "#283039")
    for row in range(rings+1):
        for col in range(segments):
            azimuth = (col / segments - .5) * 2 * pi
            front = max(0,cos(azimuth))
            polar = .007 + row / rings * (1.66 - .60 * front)
            direction = Vector((sin(azimuth)*sin(polar), -cos(azimuth)*sin(polar), cos(polar)))
            hit, _, _, _ = tree.ray_cast(center, direction, .20)
            skin = hit if hit is not None else center + direction * .085
            vertices.append(skin + direction * (.012 + .008*(1-row/rings)))
            if row == rings or (3 <= row <= 7 and col-segments//2 in {-8,-4,0,4,8}):
                continue
            a = row*segments+col
            b = row*segments+(col+1)%segments
            faces.append((a,a+segments,b+segments,b))
    obj = mesh("vented-road-helmet", vertices, faces, base)
    obj.data.materials.append(trim)
    for face in obj.data.polygons:
        if all(index//segments >= rings-1 for index in face.vertices):
            face.material_index = 1
    inner_faces = []
    for row in range(rings):
        for col in range(segments):
            a = row*segments+col
            b = row*segments+(col+1)%segments
            inner_faces.append((a,a+segments,b+segments,b))
    mesh("helmet-foam", [center + (point-center) * .955
                         for point in vertices], inner_faces, liner)
    for side in (-1,1):
        tubing(f"helmet-strap-{side}", [Vector(p) for p in [(side*.082,-.056,.780),
            (side*.073,-.073,.711),(side*.047,-.099,.662),(0,-.108,.654)]], .0014, liner)


def glb(filepath):
    options = dict(filepath=str(filepath), export_format="GLB", export_extras=True,
                   export_yup=True, use_selection=True, export_animations=False, export_morph=True, export_morph_normal=True)
    if "export_apply" in bpy.ops.export_scene.gltf.get_rna_type().properties:
        options["export_apply"] = False
    for obj in bpy.context.scene.objects:
        obj.select_set(not obj.get("exclude-race-hair", False))
    bpy.ops.export_scene.gltf(**options)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args(sys.argv[sys.argv.index("--")+1:])
    out = args.out.resolve()
    genome, study = read_inputs()
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    tree = character(genome)
    shared = set(bpy.context.scene.objects)
    for kit in study["liveries"]:
        jersey(kit, out / "livery" / f'{kit["id"]}.png')
        if kit["helmet"]:
            helmet(kit, tree)
        bpy.data.objects["hair"]["exclude-race-hair"] = kit["helmet"]
        glb(out / f'{kit["id"]}.glb')
        bpy.data.batch_remove(ids=set(bpy.context.scene.objects) - shared)


if __name__ == "__main__":
    main()
