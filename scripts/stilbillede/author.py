"""Author the #5113 phase-A portrait in Blender 5.3 with MPFB 2.0.18.

Set BLENDER_USER_RESOURCES to the profile with MPFB and its official CC0
system assets. Put the extracted Tevy OBJ components in a scratch directory.
Run extract-jersey.mjs <pinned tevy GLB> <output OBJ> <Three toolkit> [helmet].
Run Blender in background mode with --python author.py -- <stage> <genome.json>.
After Blender exits, run run.mjs <stage> <three/esbuild toolkit> <Playwright/Sharp modules>
[<review directory>]. It renders with Three.js on hardware and writes review sheets
only if the automated gate passes.

Stock asset provenance: #5113 comments 7518526556, 7519386832, 7519422899.
"""
import json
import sys
from pathlib import Path
import math
import addon_utils
import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

output, genome_file = map(Path, sys.argv[sys.argv.index("--") + 1:])
genome = json.loads(genome_file.read_text())
ages = {16: .1875 + (16 - 11) * (.5 - .1875) / (25 - 11),
        30: .5 + (30 - 25) * .5 / (90 - 25),
        60: .5 + (60 - 25) * .5 / (90 - 25)}
mpfb = "bl_ext.user_default.mpfb"
if not bpy.context.preferences.addons.get(mpfb):
    if not addon_utils.enable(mpfb, default_set=True):
        raise RuntimeError("Enable MPFB in the render profile")
from bl_ext.user_default.mpfb import __file__ as extension
from bl_ext.user_default.mpfb.services.humanservice import HumanService
from bl_ext.user_default.mpfb.services.targetservice import TargetService

bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.delete()
assets = Path(bpy.utils.extension_path_user(mpfb)) / "data"
targets = Path(extension).parent / "data" / "targets"

def material(name, texture=None, mask=False):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    if texture:
        n = m.node_tree.nodes.new("ShaderNodeTexImage")
        n.image = bpy.data.images.load(str(assets / texture), check_existing=True)
        surface = m.node_tree.nodes.get("Principled BSDF")
        m.node_tree.links.new(n.outputs["Color"], surface.inputs["Base Color"])
        if mask:
            m.node_tree.links.new(n.outputs["Alpha"], surface.inputs["Alpha"])
    return m

def bake(obj, name):
    graph = bpy.context.evaluated_depsgraph_get()
    evaluated = obj.evaluated_get(graph)
    mesh = bpy.data.meshes.new_from_object(evaluated, preserve_all_data_layers=True, depsgraph=graph)
    result = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(result)
    result.matrix_world = obj.matrix_world
    for polygon in mesh.polygons:
        polygon.use_smooth = True
    return result

def make_age(age, slider):
    macro = TargetService.get_default_macro_info_dict()
    macro.update(gender=1, age=slider, muscle=.58, weight=.38)
    source = HumanService.create_human(mask_helpers=True, feet_on_ground=False, macro_detail_dict=macro)
    for name, spec in genome["face"].items():
        target = TargetService.load_target(source, str(targets / spec["target"]), name=name)
        target.value = spec["weight"]
    skin_name = "old" if age == 60 else "young"
    skin = f"skins/{skin_name}_caucasian_male/{skin_name}_lightskinned_male_diffuse.png"
    source.data.materials.clear()
    source.data.materials.append(material(f"skin-{age}", skin))
    proxies = {
        "eyes": ("eyes/low-poly/low-poly", f"eyes/materials/{genome['eyes']}_eye.png", False),
        "hair": ("hair/short01/short01", "hair/short01/short01_diffuse.png", True),
        "eyebrows": ("eyebrows/eyebrow001/eyebrow001", "eyebrows/eyebrow001/eyebrow001.png", True),
        "eyelashes": ("eyelashes/eyelashes04/eyelashes04", "eyelashes/eyelashes04/eyelashes04.png", True),
    }
    loaded = {"head": source}
    for kind, (asset, image, mask) in proxies.items():
        proxy = HumanService.add_mhclo_asset(str(assets / f"{asset}.mhclo"), source, asset_type=kind,
                                             subdiv_levels=0, material_type="NONE", set_up_rigging=False)
        proxy.data.materials.clear()
        proxy.data.materials.append(material(f"{kind}-{age}", image, mask))
        loaded[kind] = proxy
    bpy.context.view_layer.update()
    result = {kind: bake(obj, f"{kind}-{age}") for kind, obj in loaded.items()}
    for obj in reversed(tuple(loaded.values())):
        bpy.data.objects.remove(obj, do_unlink=True)
    return result

def bounds(points):
    return [[round(reducer(v[j] for v in points), 6) for j in range(3)] for reducer in (min, max)]

def coords(obj):
    return [obj.matrix_world @ vertex.co for vertex in obj.data.vertices]

characters = {age: make_age(age, slider) for age, slider in ages.items()}
for age, parts in characters.items():
    vertices = coords(parts["head"])
    crown = max(v.z for v in vertices)
    print("FIT-BOUNDS", age, "head", bounds([v for v in vertices if v.z > crown - .23]),
          "eyes", bounds(coords(parts["eyes"])), "brows", bounds(coords(parts["eyebrows"])), flush=True)
for age, parts in characters.items():
    for kind, obj in parts.items():
        base = obj.shape_key_add(name="Basis")
        for sample, sample_parts in characters.items():
            ref = sample_parts[kind]
            if len(ref.data.vertices) != len(base.data):
                raise ValueError(f"{kind} topology changes at {sample}")
            key = obj.shape_key_add(name=f"age-{sample}", from_mix=False)
            key.value = 0
            key.data.foreach_set("co", [value for vert in ref.data.vertices for value in vert.co])
bpy.ops.wm.save_as_mainfile(filepath=str(output / "fit-input.blend"))

import runpy
runpy.run_path(str(Path(__file__).with_name("fit.py")), run_name="__main__")
