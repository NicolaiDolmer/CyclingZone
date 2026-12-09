"""Re-import the exact GLBs consumed by Three.js and render using Cycles OptiX."""
import argparse
from math import cos, radians, sin
from pathlib import Path
import json
import sys
import time

import bpy
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
from author import color
from study import ages, fixtures, read_inputs


def configure(study):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = "OPTIX"
    prefs.refresh_devices()
    for device in prefs.devices:
        device.use = device.type == "OPTIX" and "RTX 5070 Ti" in device.name
    gpus = [device.name for device in prefs.devices if device.use]
    if not gpus:
        raise RuntimeError("The requested RTX 5070 Ti OptiX device is unavailable")
    scene.cycles.device = "GPU"
    scene.cycles.samples = 32
    scene.cycles.use_denoising = False
    scene.render.film_transparent = True
    scene.render.resolution_x = scene.render.resolution_y = study["size"]
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    camera = bpy.data.cameras.new("Portrait")
    camera.type = "ORTHO"
    camera.ortho_scale = study["camera"]["ortho"]
    scene.camera = bpy.data.objects.new("Portrait", camera)
    scene.collection.objects.link(scene.camera)
    azimuth = radians(study["camera"]["azimuth"])
    elevation = radians(study["camera"]["elevation"])
    target = Vector((0, -.040, .708))
    scene.camera.location = target + Vector((sin(azimuth), -cos(azimuth), sin(elevation)))
    scene.camera.rotation_euler = (target - scene.camera.location).to_track_quat("-Z", "Y").to_euler()
    return scene, gpus, target


def source_material(mat):
    tree = mat.node_tree
    bsdf = next((node for node in tree.nodes if node.type == "BSDF_PRINCIPLED"), None)
    if bsdf is None:
        return color("#ffffff"), None
    socket = bsdf.inputs["Base Color"]
    link = socket.links[0].from_node if socket.is_linked else None
    return tuple(socket.default_value), link.image if link and link.type == "TEX_IMAGE" else None


def mix(left, right, amount):
    return tuple(a * (1-amount) + b * amount for a,b in zip(left,right))


def toon(mat, reference, age, style, light, genome):
    base, image = reference
    if mat.name.split(".")[0] == "temples":
        base = mix(base, color("#d3cdc7"), age["grey"])
    if mat.name.split(".")[0] == "wrinkles":
        base = mix(color(genome["skin"]), color("#6a4137"), age["wrinkles"] * .52)
    tree = mat.node_tree
    tree.nodes.clear()
    link = tree.links.new
    output = tree.nodes.new("ShaderNodeOutputMaterial")
    emit = tree.nodes.new("ShaderNodeEmission")
    normals = tree.nodes.new("ShaderNodeNewGeometry")
    dot = tree.nodes.new("ShaderNodeVectorMath")
    dot.operation = "DOT_PRODUCT"
    dot.inputs[1].default_value = light
    link(normals.outputs["Normal"], dot.inputs[0])
    band = tree.nodes.new("ShaderNodeMapRange")
    band.clamp = True
    if style["softness"] == 0:
        hard = tree.nodes.new("ShaderNodeMath")
        hard.operation = "GREATER_THAN"
        hard.inputs[1].default_value = style["threshold"]
        link(dot.outputs["Value"], hard.inputs[0])
        link(hard.outputs[0], band.inputs["Value"])
    else:
        band.interpolation_type = "SMOOTHSTEP"
        band.inputs["From Min"].default_value = style["threshold"] - style["softness"]
        band.inputs["From Max"].default_value = style["threshold"] + style["softness"]
        link(dot.outputs["Value"], band.inputs["Value"])
    band.inputs["To Min"].default_value = style["shade"]
    band.inputs["To Max"].default_value = 1
    link(band.outputs[0], emit.inputs["Strength"])
    if image:
        texture = tree.nodes.new("ShaderNodeTexImage")
        texture.image = image
        link(texture.outputs["Color"], emit.inputs["Color"])
    else:
        emit.inputs["Color"].default_value = base
    link(emit.outputs[0], output.inputs["Surface"])


def load_model(scene, filepath):
    initial = set(scene.objects)
    bpy.ops.import_scene.gltf(filepath=str(filepath))
    imported = set(scene.objects) - initial
    mats = {mat for obj in imported if obj.type == "MESH" for mat in obj.data.materials}
    if not mats or not any(obj.data.shape_keys for obj in imported if obj.type == "MESH"):
        raise RuntimeError("Expected GLB with mesh materials and shape keys: " + str(filepath))
    return imported, {mat: source_material(mat) for mat in mats}


def render(study, genome, out, smoke):
    render_dir = out / "blender"
    render_dir.mkdir()
    scene, gpus, target = configure(study)
    camera = {"position": list(scene.camera.location), "target": list(target), "ortho": scene.camera.data.ortho_scale}
    (out / "camera.json").write_text(json.dumps(camera), encoding="utf-8")
    print("CYCLES_OPTIX", gpus, "CPU disabled", flush=True)
    age_by_number = ages(study)
    styles = {style["id"]: style for style in study["styles"]}
    cases = fixtures(study)
    if smoke:
        cases = [case for case in cases if case["id"] in {"cel-25-north", "cel-60-coach"}]
    results = {}
    light = Vector(study["light"]).normalized()
    for kit in study["liveries"]:
        group = [case for case in cases if case["livery"] == kit["id"]]
        if not group:
            continue
        model, mats = load_model(scene, out / f'{kit["id"]}.glb')
        for case in group:
            age = age_by_number[case["age"]]
            for obj in model:
                if obj.type == "MESH" and obj.data.shape_keys:
                    for key in obj.data.shape_keys.key_blocks[1:]:
                        key.value = age.get(key.name, facial_weight(genome, key.name))
            for mat, ref in mats.items():
                toon(mat, ref, age, styles[case["style"]], light, genome)
            bpy.context.view_layer.update()
            scene.render.filepath = str(render_dir / (case["id"] + ".png"))
            start = time.perf_counter()
            bpy.ops.render.render(write_still=True)
            results[case["id"]] = round((time.perf_counter()-start)*1000, 1)
            print("CYCLES_FRAME", case["id"], results[case["id"]], "ms", flush=True)
        bpy.data.batch_remove(ids=model)
        bpy.data.batch_remove(ids=[mat for mat in mats if mat.users == 0])
    (out / "blender-metrics.json").write_text(
        json.dumps({"blender": bpy.app.version_string, "devices": gpus,
                    "cpuEnabled": False, "ms": results}, indent=2), encoding="utf-8")


def facial_weight(genome, name):
    return genome["face"].get(name, {}).get("weight", 0)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--smoke", action="store_true")
    args = parser.parse_args(sys.argv[sys.argv.index("--")+1:])
    genome, study = read_inputs()
    render(study, genome, args.out.resolve(), args.smoke)
