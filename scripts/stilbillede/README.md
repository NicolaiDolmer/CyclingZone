# Stilbillede, fase A (#5113)

Prototype uden for spillet. Ét genom, tre aldre (16/30/60), to tegnede stile, Three.js som eneste renderer.

## Kør

```powershell
$env:BLENDER_USER_RESOURCES = '<profil med MPFB 2.0.18 + MakeHuman CC0-systemaktiver>'
pwsh -File scripts/verify-lock.ps1 -Max 2 -- blender --background --python-exit-code 1 --python scripts/stilbillede/author.py -- <stage> scripts/stilbillede/genome.json <MC-SkinSuit_2022.mhclo>
node scripts/stilbillede/run.mjs <stage> <three+esbuild-værktøj> <node_modules med playwright+sharp> <MPFB data/skins> [<review-mappe>]
```

`run.mjs` skriver kun ark til review-mappen, når hele gaten er grøn (`gate.json`).

## Gate

1. Aldersforskel: pixelændring i ansigtsboksen (512 px) mellem hvert alderspar.
2. Læsbarhed ved 40 px (hovedbeskæring): begge øjne mørkere end kinden.
3. Identitet: ansigtet pixel-identisk ved trøjeskift, trøjen ændret.
4. Mesh: 0 krydsende trekantpar mellem trøje og synlig hud for hver alder (BVH i `author.py`).

## Aktiver (kun godkendte værter, CC0)

| Aktiv | Kilde | SHA-256 |
|---|---|---|
| MPFB 2.0.18 (basemesh, targets, aldersmakro) | extensions.blender.org | se #5113 kommentar 7518453911 |
| MakeHuman-systemaktiver (hud, hår `short02`, bryn, vipper, øjne) | files.makehumancommunity.org | se #5113 kommentar 7518526556 |
| `MC-SkinSuit_2022.mhclo` (MatCreator, CC0, asset 2991) | files.makehumancommunity.org/sites/default/files/clothes/6487/1208412213/ | `60c1345be4e819043a6e8c18f9a9ea52ae54c9cc7256e13c163f141b8fe681d1` |
| `MC-SkinSuit_2022.obj` | …/clothes/6487/1022915654/ | `a03aee5c1348f4287862334dca611346b78ed9149fa6efdf26004f1f5f1c034d` |

Trøjen er MakeHuman-communityets CC0-bodysuit (afledt af MPFB's tights-helper), bundet til basemeshet via MHCLO. Den følger derfor aldersmakroen, og dens `delete_verts` skjuler huden nedenunder. Krave, lynlås og brystbånd er livery-farver i shaderen, ikke geometri.

Ingen hjelm i portrættet: ejerbeslutning 8/12 ("Portræt uden hjelm", #5113). Ansigt, hår, hårgrænse og grå tindinger viser alderen. Hjelmen hører til race-replay og kommer, når der findes et rigtigt aktiv (der findes ingen CC0-landevejshjelm på de godkendte værter). Trøjen `MC-SkinSuit_2022` er ejergodkendt. Mint- og tevy-aktiverne fra Codex-forsøget er ikke brugt.
