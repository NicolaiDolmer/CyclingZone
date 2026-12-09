"""Author the #5113 phase-A style frame in Blender 5.3 with MPFB 2.0.18.

Blender is the authoring tool only. Three.js renders (see run.mjs/view.mjs).

Usage (headless):
  set BLENDER_USER_RESOURCES=<profile with MPFB + MakeHuman CC0 system assets>
  blender --background --python-exit-code 1 --python author.py -- <stage> <genome.json> <jersey.mhclo>

What it does
  * Builds the stored genome three times with MPFB's own age macro
    (MakeHuman scale: 11 y = 0.1875, 25 y = 0.5, 90 y = 1.0) and bakes the
    results into ONE mesh per part with shape keys age-16 / age-30 / age-60.
  * Hair, eyebrows, eyelashes and eyes are MakeHuman CC0 MHCLO proxies.
  * The jersey is the CC0 MHCLO "MC-SkinSuit_2022" (MatCreator), fitted by
    MakeHuman's own proxy binding. Its delete_verts hide the skin under it.
    Nothing is modelled in code.
  * Mesh gate: counts intersecting triangle pairs between the jersey and the
    visible skin for every age (BVH overlap). Written to meta.json.

Asset provenance: #5113 comments 7518453911 (MPFB), 7518526556 (system
assets) and the stilbillede hand-off (MC-SkinSuit_2022 SHA-256).
"""
import json
import sys
from pathlib import Path

import addon_utils
import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

stage, genome_file, jersey_file = map(Path, sys.argv[sys.argv.index("--") + 1:])
stage.mkdir(parents=True, exist_ok=True)
genome = json.loads(genome_file.read_text())


def age_macro(years):
    """MakeHuman age slider from years (piecewise linear, MPFB convention)."""
    if years <= 25:
        return .1875 + (years - 11) * (.5 - .1875) / (25 - 11)
    return .5 + (years - 25) * .5 / (90 - 25)


AGES = (16, 30, 60)
BASIS = 30
mpfb = "bl_ext.user_default.mpfb"
if not bpy.context.preferences.addons.get(mpfb):
    if not addon_utils.enable(mpfb, default_set=True):
        raise RuntimeError("Enable MPFB in the render profile")
from bl_ext.user_default.mpfb import __file__ as extension  # noqa: E402
from bl_ext.user_default.mpfb.services.humanservice import HumanService  # noqa: E402
from bl_ext.user_default.mpfb.services.targetservice import TargetService  # noqa: E402

bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.delete()
assets = Path(bpy.utils.extension_path_user(mpfb)) / "data"
targets = Path(extension).parent / "data" / "targets"


def material(name, image_path=None):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    if image_path:
        node = m.node_tree.nodes.new("ShaderNodeTexImage")
        node.image = bpy.data.images.load(str(image_path), check_existing=True)
        surface = m.node_tree.nodes.get("Principled BSDF")
        m.node_tree.links.new(node.outputs["Color"], surface.inputs["Base Color"])
        m.node_tree.links.new(node.outputs["Alpha"], surface.inputs["Alpha"])
    return m


def bake(obj, name):
    graph = bpy.context.evaluated_depsgraph_get()
    mesh = bpy.data.meshes.new_from_object(obj.evaluated_get(graph), preserve_all_data_layers=True, depsgraph=graph)
    result = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(result)
    result.matrix_world = obj.matrix_world
    for polygon in mesh.polygons:
        polygon.use_smooth = True
    return result


PROXIES = {
    "eyes": ("eyes/low-poly/low-poly.mhclo", f"eyes/materials/{genome['eyes']}_eye.png"),
    "hair": (f"hair/{genome['hairStyle']}/{genome['hairStyle']}.mhclo", f"hair/{genome['hairStyle']}/{genome['hairStyle']}_diffuse.png"),
    "eyebrows": (f"eyebrows/{genome['eyebrows']}/{genome['eyebrows']}.mhclo", f"eyebrows/{genome['eyebrows']}/{genome['eyebrows']}.png"),
    "eyelashes": ("eyelashes/eyelashes04/eyelashes04.mhclo", "eyelashes/eyelashes04/eyelashes04.png"),
}


def make_age(years):
    macro = TargetService.get_default_macro_info_dict()
    macro.update(gender=1, age=age_macro(years), muscle=genome["body"]["muscle"], weight=genome["body"]["weight"])
    if "race" in genome:
        macro["race"] = genome["race"]
    body = HumanService.create_human(mask_helpers=True, feet_on_ground=False, macro_detail_dict=macro)
    for name, spec in genome["face"].items():
        target = TargetService.load_target(body, str(targets / spec["target"]), name=name)
        target.value = spec["weight"]
    body.data.materials.clear()
    body.data.materials.append(material(f"skin-{years}", assets / "skins" / genome.get("skins", {}).get("young", "young_caucasian_male/young_lightskinned_male_diffuse.png")))
    loaded = {"head": body}
    for kind, (mhclo, image) in PROXIES.items():
        proxy = HumanService.add_mhclo_asset(str(assets / mhclo), body, asset_type=kind, subdiv_levels=0,
                                             material_type="NONE", set_up_rigging=False)
        proxy.data.materials.clear()
        proxy.data.materials.append(material(f"{kind}-{years}", assets / image))
        loaded[kind] = proxy
    jersey = HumanService.add_mhclo_asset(str(jersey_file), body, asset_type="Clothes", subdiv_levels=0,
                                          material_type="NONE", set_up_rigging=False)
    jersey.data.materials.clear()
    jersey.data.materials.append(material(f"jersey-{years}"))
    loaded["jersey"] = jersey
    bpy.context.view_layer.update()
    baked = {kind: bake(obj, f"{kind}-{years}") for kind, obj in loaded.items()}
    for obj in reversed(tuple(loaded.values())):
        bpy.data.objects.remove(obj, do_unlink=True)
    return baked


def world(obj):
    return [obj.matrix_world @ v.co for v in obj.data.vertices]


def collisions(skin, cloth):
    """Intersecting triangle pairs between two baked meshes (world space)."""
    def tree(obj):
        return BVHTree.FromPolygons(world(obj), [tuple(p.vertices) for p in obj.data.polygons], all_triangles=False)
    return len(tree(skin).overlap(tree(cloth)))


def average(points):
    return sum(points, Vector()) / len(points)


characters = {years: make_age(years) for years in AGES}
meta = {"ages": {}, "genome": genome["id"], "ageMacro": {y: round(age_macro(y), 4) for y in AGES}}
for years, parts in characters.items():
    head = world(parts["head"])
    eyes = world(parts["eyes"])
    crown = max(v.z for v in head)
    centres = []
    for side in (-1, 1):
        half = [v for v in eyes if side * v.x > 0]
        front = min(v.y for v in half)
        centre = average([v for v in half if v.y < front + .007])
        centres.append([centre.x, centre.z, -centre.y])  # Blender Z-up -> glTF Y-up
    eye_mid = average(eyes)
    chin = min(v.z for v in head if abs(v.x) < .02 and v.y < eye_mid.y - .02 and v.z > crown - .30)
    jersey = world(parts["jersey"])
    neck_ring = [v for v in jersey if abs(v.x) < .03 and v.y > 0]  # back of the collar, Blender -Y is front
    meta["ages"][years] = {
        "collarTop": max(v.z for v in jersey if abs(v.x) < .06),
        "collarBack": max(v.z for v in neck_ring) if neck_ring else None,
        "jerseySkinTriangles": collisions(parts["head"], parts["jersey"]),
        "hairSkinTriangles": collisions(parts["head"], parts["hair"]),
        "eyeCenters": centres,
        "crown": crown, "chin": chin,
        "faceCenter": [0, eye_mid.z - .03, -(eye_mid.y + .03)],
        "cameraTarget": [0, crown - .17, -eye_mid.y * .4],
    }
    print("AGE", years, meta["ages"][years], flush=True)

# One object per part, shape keys age-16/30/60 (basis = 30 years).
export = []
for kind in characters[BASIS]:
    obj = characters[BASIS][kind]
    obj.name = kind
    obj.shape_key_add(name="Basis")
    for years in AGES:
        ref = characters[years][kind]
        if len(ref.data.vertices) != len(obj.data.vertices):
            raise ValueError(f"{kind}: topology differs at {years}")
        key = obj.shape_key_add(name=f"age-{years}", from_mix=False)
        key.value = 0
        key.data.foreach_set("co", [c for v in ref.data.vertices for c in v.co])
    export.append(obj)
for years in AGES:
    if years != BASIS:
        for obj in characters[years].values():
            bpy.data.objects.remove(obj, do_unlink=True)

bpy.ops.object.select_all(action="DESELECT")
for obj in export:
    obj.select_set(True)
bpy.ops.export_scene.gltf(filepath=str(stage / "portrait.glb"), use_selection=True, export_yup=True,
                          export_animations=False, export_morph=True, export_morph_normal=True)
(stage / "meta.json").write_text(json.dumps(meta, indent=2))
print("DONE", stage / "portrait.glb", flush=True)
