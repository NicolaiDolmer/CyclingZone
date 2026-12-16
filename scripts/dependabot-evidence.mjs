// Beviser for at en Dependabot-PR kun opdaterer det, den siger (#9373, dommen over #9375).
//
// Lockfilen sammenlignes som parset JSON, pakke for pakke, mellem PR'ens merge-base og HEAD.
// Et linjetjek af diffen kan omgaas (escapede JSON-noegler, fjernet `integrity`, `resolved`
// til en anden pakke), og en diff fra GitHub kan mangle. Hver Action slaas op: den nye SHA
// skal vaere praecis den commit, taggets kommentar peger paa.
// Alle funktioner her er rene og fail-closed: tvivl giver en aarsag (= ejer-go).

import { isDeepStrictEqual } from 'node:util';

// "v7" (workflow-kommentar), "1.2" og "1.2.3-rc.1" godtages; manglende dele er 0.
const VERSION_RE = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseVersion(text) {
  const m = VERSION_RE.exec(String(text ?? '').trim());
  return m ? [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0), m[4] ?? ''] : null;
}

/** 'major' | 'minor' | 'patch' | 'same' | 'downgrade' | 'prerelease' | null (ukendt). */
export function versionBumpKind(from, to) {
  const a = parseVersion(from);
  const b = parseVersion(to);
  if (!a || !b) return null;
  if (a[0] !== b[0]) return 'major';
  // 0.x: et minor-skift er brydende under caret-reglen, saa det regnes som major (fail-closed).
  if (a[0] === 0 && a[1] !== b[1]) return 'major';
  if (a[3] !== b[3]) return 'prerelease';
  if (b[1] < a[1] || (b[1] === a[1] && b[2] < a[2])) return 'downgrade';
  if (a[1] !== b[1]) return 'minor';
  return a[2] !== b[2] ? 'patch' : 'same';
}

/** Er `to` et lavere versionsnummer end `from`? */
function isLower(from, to) {
  const a = parseVersion(from);
  const b = parseVersion(to);
  const i = a && b ? [0, 1, 2].find((n) => a[n] !== b[n]) : undefined;
  return i !== undefined && b[i] < a[i];
}

const isUpdate = (kind) => kind === 'minor' || kind === 'patch';

const DEP_MAPS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const INTEGRITY_RE = /^sha512-[A-Za-z0-9+/]{86}==$/;
const RANGE_RE = /^(\^|~|)(\S+)$/;

/** "node_modules/a/node_modules/@s/b" -> "@s/b" */
function nameFromPath(path) {
  const at = path.lastIndexOf('node_modules/');
  const name = at < 0 ? '' : path.slice(at + 'node_modules/'.length);
  return /^(@[^/]+\/)?[^/]+$/.test(name) ? name : null;
}

const without = (obj, keys) => Object.fromEntries(Object.entries(obj ?? {}).filter(([k]) => !keys.includes(k)));

/** Samme pakker foer og efter i roden; kun versionen maa vaere loeftet minor/patch. */
function rootProblem(before, after) {
  if (!isDeepStrictEqual(without(before, DEP_MAPS), without(after, DEP_MAPS))) return 'rodens metadata er aendret';
  for (const map of DEP_MAPS) {
    const a = before?.[map] ?? {};
    const b = after?.[map] ?? {};
    if (!isDeepStrictEqual(Object.keys(a).sort(), Object.keys(b).sort())) return `direkte pakker tilfoejet eller fjernet i ${map}`;
    for (const name of Object.keys(b)) {
      if (a[name] === b[name]) continue;
      const from = RANGE_RE.exec(String(a[name]));
      const to = RANGE_RE.exec(String(b[name]));
      const kind = from && to && from[1] === to[1] ? versionBumpKind(from[2], to[2]) : null;
      if (!isUpdate(kind)) return `${name}: ${kind ?? 'range aendret'} (${a[name]} -> ${b[name]})`;
    }
  }
  return null;
}

/** package.json foer/efter (raa tekst): kun minor/patch af de samme direkte pakker. null = ok. */
export function manifestProblem(beforeText, afterText) {
  try {
    return rootProblem(JSON.parse(beforeText), JSON.parse(afterText));
  } catch {
    return 'filen mangler eller kan ikke laeses som JSON';
  }
}

/** Ligger pakken inde i en anden pakkes tarball, er den daekket af dens integrity. */
function bundledByVerifiedParent(path, packages) {
  for (let at = path.lastIndexOf('/node_modules/'); at > 0; at = path.lastIndexOf('/node_modules/', at - 1)) {
    const parent = packages[path.slice(0, at)];
    if (parent && !parent.inBundle) return INTEGRITY_RE.test(String(parent.integrity ?? ''));
  }
  return false;
}

/**
 * Sammenligner to package-lock.json (raa tekst). null = kun minor/patch af kendte direkte
 * pakker, alt nyt kommer fra npm-registret under sit eget navn, med integrity og uden nye
 * install-scripts. Ellers en aarsag.
 */
export function lockfileProblem(beforeText, afterText) {
  if (typeof beforeText !== 'string' || typeof afterText !== 'string' || !beforeText || !afterText) return 'lockfilens indhold mangler';
  let before;
  let after;
  try {
    before = JSON.parse(beforeText);
    after = JSON.parse(afterText);
  } catch {
    return 'lockfilen kan ikke laeses som JSON';
  }
  if (before?.lockfileVersion !== 3 || after?.lockfileVersion !== 3) return 'lockfileVersion er ikke 3';
  if (!isDeepStrictEqual(without(before, ['packages']), without(after, ['packages']))) return 'felter uden for packages er aendret';
  const a = before.packages;
  const b = after.packages;
  if (!a?.[''] || !b?.['']) return 'rodpakken mangler';
  const root = rootProblem(a[''], b['']);
  if (root) return root;

  const direct = new Set(DEP_MAPS.flatMap((map) => Object.keys(b[''][map] ?? {})));
  // En pakke, der kun peger paa sig selv, er ikke brugt af nogen.
  const wanted = new Set(Object.entries(b).flatMap(([p, v]) => DEP_MAPS.flatMap((map) => Object.keys(v?.[map] ?? {})).filter((n) => n !== nameFromPath(p))));
  const known = new Map();
  for (const [p, v] of Object.entries(a)) if (p) known.set(v?.name ?? nameFromPath(p), [...(known.get(v?.name ?? nameFromPath(p)) ?? []), v?.version]);
  const scripted = new Set(Object.entries(a).filter(([, v]) => v?.hasInstallScript).map(([p, v]) => v.name ?? nameFromPath(p)));
  for (const path of Object.keys(a)) {
    if (!(path in b) && direct.has(path.replace(/^node_modules\//, ''))) return `direkte pakke fjernet: ${path}`;
  }
  for (const [path, entry] of Object.entries(b)) {
    const old = Object.hasOwn(a, path) ? a[path] : null;
    if (path === '' || (old && isDeepStrictEqual(old, entry))) continue;
    const alias = nameFromPath(path);
    if (!/^node_modules\//.test(path) || path.includes('..') || !alias || !entry || typeof entry !== 'object') return `ukendt post: ${path.slice(0, 80)}`;
    if (!old && !wanted.has(alias)) return `${alias}: ny pakke, som ingen anden pakke bruger`;
    if (entry.link || old?.link) return `${alias}: link er aendret`;
    // Et alias (npm:andet-navn) maa ikke opstaa eller skifte maal.
    if (entry.name !== undefined && entry.name !== alias && entry.name !== old?.name) return `${alias}: alias til ${entry.name}`;
    if (old?.name !== undefined && entry.name !== old.name) return `${alias}: alias aendret`;
    const name = entry.name ?? alias;
    if (!parseVersion(entry.version)) return `${name}: ukendt version ${String(entry.version).slice(0, 40)}`;
    if (entry.hasInstallScript && !scripted.has(name)) return `${name}: nyt install-script`;
    if (entry.inBundle) {
      if (entry.resolved !== undefined || entry.integrity !== undefined || entry.hasInstallScript) return `${name}: ugyldig inBundle-post`;
      if (!bundledByVerifiedParent(path, b)) return `${name}: inBundle uden verificeret pakke omkring`;
      continue;
    }
    const tarball = `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${entry.version}.tgz`;
    if (entry.resolved !== tarball) return `${name}@${entry.version}: resolved er ikke pakkens egen adresse i npm-registret`;
    if (!INTEGRITY_RE.test(String(entry.integrity ?? ''))) return `${name}@${entry.version}: integrity mangler`;
    if (!old) {
      // En ny placering maa ikke smugle en aeldre version ind end dem, der allerede er i brug.
      const versions = known.get(name) ?? [];
      if (versions.length && versions.every((v) => isLower(v, entry.version))) return `${name}: downgrade i ny placering (${versions[0]} -> ${entry.version})`;
      continue;
    }
    if (old.version === entry.version) {
      // Kun npm's egne maerker om placering maa skifte, naar versionen er den samme.
      const marks = ['dev', 'optional', 'devOptional', 'peer', 'extraneous'];
      if (!isDeepStrictEqual(without(old, marks), without(entry, marks))) return `${name}@${entry.version}: samme version, andet indhold`;
      continue;
    }
    if (isLower(old.version, entry.version)) return `${name}: downgrade (${old.version} -> ${entry.version})`;
    if (direct.has(path.replace(/^node_modules\//, ''))) {
      const kind = versionBumpKind(old.version, entry.version);
      if (!isUpdate(kind)) return `${name}: ${kind ?? 'ukendt'} (${old.version} -> ${entry.version})`;
    }
  }
  return null;
}

const SHA_RE = /^[0-9a-f]{40}$/;
export const USES_LINE_RE = /^(\s*(?:-\s+)?uses:\s*)([^@\s]+)@(\S+)(?:\s+#\s*(\S+).*)?$/;

/** Opslag for en uses-linje: "owner/repo@tag" (stien efter repo'et hoerer ikke med), ellers null. */
export function actionTagKey(line) {
  const m = USES_LINE_RE.exec(String(line));
  const repo = m && /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)(?:\/[^\s]*)?$/.exec(m[2])?.[1];
  return repo && parseVersion(m[4]) ? `${repo}@${m[4]}` : null;
}

/**
 * En aendret uses-linje: samme action, SHA-pinnet foer og efter, minor/patch (eller samme
 * major-kommentar som "# v7"), og den nye SHA er praecis taggets commit.
 * @param {Map<string,string>} tagShas opslag fra actionTagKey -> commit-SHA
 */
export function usesProblem(removed, added, tagShas) {
  const before = USES_LINE_RE.exec(removed);
  const after = USES_LINE_RE.exec(added);
  if (!before || !after) return `ikke en uses-linje: ${(before ? added : removed).trim().slice(0, 60)}`;
  if (before[1] !== after[1] || before[2] !== after[2]) return `action aendret: ${before[2]}`;
  if (!SHA_RE.test(before[3]) || !SHA_RE.test(after[3])) return `${before[2]}: ikke pinnet til en SHA`;
  const kind = versionBumpKind(before[4], after[4]);
  if (!isUpdate(kind) && kind !== 'same') return `${before[2]}: ${kind ?? 'version ukendt'}`;
  // "# v7" flytter sig med vilje; et fuldt versionsnummer goer aldrig (kapret tag).
  if (kind === 'same' && before[3] !== after[3] && /^v?\d+\.\d+\.\d+/.test(after[4])) return `${before[2]}: ${after[4]} har faaet nyt indhold`;
  const key = actionTagKey(added);
  if (!key || tagShas?.get(key) !== after[3]) return `${before[2]}: SHA'en er ikke den, ${after[4]} peger paa`;
  return null;
}
