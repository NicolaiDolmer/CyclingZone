"""Render the study's GLBs on an explicitly enabled Cycles GPU."""
import argparse
import json
from pathlib import Path
import sys
import time

import bpy
from mathutils import Vector


def point_at(obj, target):
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat("-Z", "Y").to_euler()


def configure_scene(backend, size):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = backend
    prefs.refresh_devices()
    for device in prefs.devices:
        device.use = device.type == backend
    gpu_names = [device.name for device in prefs.devices if device.use]
    if not gpu_names:
        raise RuntimeError(f"No {backend} GPU found")
    scene.cycles.device = "GPU"
    scene.cycles.samples = 64
    scene.cycles.use_denoising = False
    scene.render.resolution_x = size
    scene.render.resolution_y = size
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.view_settings.view_transform = "AgX"

    world = bpy.data.worlds.new("Studio ambient")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (.78, .82, .9, 1)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = .47
    scene.world = world
    for name, location, energy, size, color in [
        ("Key", (-2.4, -3.8, 4.1), 330, 3.2, (1, .91, .81)),
        ("Fill", (2.7, -2.6, 2.7), 120, 2.8, (.78, .88, 1)),
        ("Rim", (0.8, 2.7, 3.8), 185, 2.0, (1, .92, .8)),
    ]:
        light = bpy.data.lights.new(name, "AREA")
        light.energy, light.size, light.color = energy, size, color
        obj = bpy.data.objects.new(name, light)
        scene.collection.objects.link(obj)
        obj.location = location
        point_at(obj, (0, 0, 1.94))

    camera = bpy.data.cameras.new("Portrait")
    camera.type = "ORTHO"
    camera.ortho_scale = 2.17
    scene.camera = bpy.data.objects.new("Portrait", camera)
    scene.collection.objects.link(scene.camera)
    scene.camera.location = (.67, -5, 1.87)
    point_at(scene.camera, (0, 0, 1.83))
    return scene, gpu_names


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--backend", choices=["OPTIX", "CUDA", "HIP", "METAL", "ONEAPI"], default="OPTIX")
    parser.add_argument("--size", type=int, default=512)
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    if args.size < 256:
        parser.error("--size must be at least 256")
    out = args.out.resolve()
    png = out / "render-png"
    png.mkdir()
    riders = json.loads((out / "riders.json").read_text(encoding="utf-8"))
    scene, devices = configure_scene(args.backend, args.size)
    print(f"GPU_RENDER {args.backend}, devices={devices}, CPU disabled", flush=True)
    base_objects = set(scene.objects)
    started = time.monotonic()
    durations = []
    for rider in riders:
        identifier = rider["id"]
        start = time.monotonic()
        model = out / "models" / (identifier + ".glb")
        bpy.ops.import_scene.gltf(filepath=str(model))
        imported = set(scene.objects) - base_objects
        if not any(obj.type == "MESH" for obj in imported):
            raise RuntimeError(f"GLB contains no mesh: {model}")
        scene.render.filepath = str(png / (identifier + ".png"))
        bpy.ops.render.render(write_still=True)
        durations.append(round(time.monotonic() - start, 3))
        print(f"GPU_FRAME {identifier} {durations[-1]} s", flush=True)
        bpy.data.batch_remove(ids=imported)
        for blocks in (bpy.data.meshes, bpy.data.materials, bpy.data.images):
            bpy.data.batch_remove(ids=[item for item in blocks if item.users == 0])
    report = {
        "backend": args.backend,
        "device": devices,
        "cpuEnabled": False,
        "size": args.size,
        "images": len(durations),
        "seconds": round(time.monotonic() - started, 3),
        "secondsPerRider": durations,
        "blender": bpy.app.version_string,
    }
    (out / "gpu-report.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
