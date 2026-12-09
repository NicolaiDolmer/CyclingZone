# Stilbillede, fase A (#5113)

Prototype uden for spillet. Ét genom, tre aldre (16/30/60), Three.js som eneste renderer. Målstil: **A2 Blød 3D** fra smagsrunde 2 (ejervalg 8/12), med samme indramning (3/4 fra venstre, hoved og skuldre, navy zip-trøje med én hvid stribe) og sportskortrammen fra runde 1 (#11).

## Kør

```powershell
$env:BLENDER_USER_RESOURCES = '<profil med MPFB 2.0.18 + MakeHuman CC0-systemaktiver>'
pwsh -File scripts/verify-lock.ps1 -Max 2 -- blender --background --python-exit-code 1 --python scripts/stilbillede/author.py -- <stage> scripts/stilbillede/genome.json <MC-SkinSuit_2022.mhclo>
node scripts/stilbillede/run.mjs <stage> <three+esbuild-værktøj> <node_modules med playwright+sharp> <MPFB data/skins> <A2-reference.png> [<review-mappe>]
```

`run.mjs` skriver `a2-side-om-side.png` (A2-reference | 16 | 30 | 60 år, hver ved 512, 96 og 40 px) og `gate.json`. Arket skrives altid, fordi det er beviset for afstanden til A2.

## Gate (teknisk)

1. Aldersforskel: pixelændring i ansigtsboksen (512 px) mellem hvert alderspar.
2. Læsbarhed ved 40 px: begge øjne mørkere end kinden.
3. Mesh: 0 krydsende trekantpar mellem trøje og synlig hud for hver alder (BVH i `author.py`).

Ligheden med A2 er en vurdering, ikke en måling: A2 er en anden (AI-genereret) person, så pixel-IoU mod den måler ikke stilen. Vurderingen står på #5113.

## Hjelm b (klassisk med ventiler), når der findes en rigtig hjelm-mesh

Facit er `docs/design/visual-identity/svg/rider-helmet-b-vented.svg` (`helmetFront('b')` i `cz-portrait.js`): navy skal, navyShade på højre halvdel, 6 nedre og 4 øvre chalk-ventiler, guld midterkam og navy rem langs kæben. I 3D:

- **Mesh:** en CC0/kommercielt licenseret landevejshjelm (findes ikke på de godkendte værter) eller en kunstnerlavet hjelm. Den bindes til hovedet som MHCLO-proxy (`add_mhclo_asset`), så den følger aldersmakroen ligesom trøjen. Mesh-gaten tjekker 0 krydsninger mellem hjelm og hoved.
- **Livery:** hjelmens farver kommer fra holdets livery-SVG på hjelmens UV (navy skal, navyShade højre halvdel, guld kam ved x = 0). Ventilerne er rigtige huller i meshet med chalk-farvet indre. Remmen er en del af meshet og ligger langs kæben, ikke i luften.
- Ingen hjelm modelleres i kode (ejerkrav 8/12).

## Aktiver (kun godkendte værter, CC0)

| Aktiv | Kilde | SHA-256 |
|---|---|---|
| MPFB 2.0.18 (basemesh, targets, aldersmakro) | extensions.blender.org | se #5113 kommentar 7518453911 |
| MakeHuman-systemaktiver (hud ung/midaldrende/gammel, hår `short02`, bryn, vipper, øjne) | files.makehumancommunity.org | se #5113 kommentar 7518526556 |
| `MC-SkinSuit_2022.mhclo` (MatCreator, CC0, asset 2991) | files.makehumancommunity.org/sites/default/files/clothes/6487/1208412213/ | `60c1345be4e819043a6e8c18f9a9ea52ae54c9cc7256e13c163f141b8fe681d1` |
| `MC-SkinSuit_2022.obj` | …/clothes/6487/1022915654/ | `a03aee5c1348f4287862334dca611346b78ed9149fa6efdf26004f1f5f1c034d` |

Trøjen er MakeHuman-communityets CC0-bodysuit, bundet til basemeshet via MHCLO. Den har høj krave, og dens `delete_verts` fjerner halsens hud under kraven, så en lav zip-krave kræver en anden trøje-mesh. Stribe og lynlås er livery i shaderen.

Ingen hjelm i portrættet: ejerbeslutning 8/12 ("Portræt uden hjelm", #5113).
