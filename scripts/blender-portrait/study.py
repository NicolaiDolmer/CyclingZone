"""Offline prototype contract shared by Blender, Three.js and the contact sheets."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def read_inputs():
    return tuple(json.loads((ROOT / filename).read_text(encoding="utf-8"))
                 for filename in ("genome.json", "study.json"))


def ages(study):
    return {entry["age"]: entry for entry in study["ages"]}


def facial(genome):
    return {name: entry["weight"] for name, entry in genome["face"].items()}


def fixtures(study):
    return [
        {"id": f'{style["id"]}-{age}-{livery["id"]}', "age": age,
         "livery": livery["id"], "style": style["id"]}
        for style in study["styles"] for age in ages(study) for livery in study["liveries"]
    ]
