// #5113 phase A: Three.js is the only renderer. Loaded by run.mjs in headless Chromium.
// Two drawn styles on one genome: A "Sportskort" (soft 3-tone) and B "Tegneserie" (ink + halftone).
// Both use: smooth normals, 3-tone gradientMap (MeshToonMaterial), inverted-hull outline
// (own hull that follows the age morph; three's OutlineEffect keeps stale morphs), rim light and ellipsoid-transferred face normals.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: false });
renderer.setPixelRatio(1);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
renderer.debug.onShaderError = (gl, program, vs, fs) => {
  throw new Error([gl.getProgramInfoLog(program), gl.getShaderInfoLog(vs), gl.getShaderInfoLog(fs)].filter(Boolean).join('\n'));
};
document.body.appendChild(renderer.domElement);
const gl = renderer.getContext();
const info = gl.getExtension('WEBGL_debug_renderer_info');
const gpu = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unavailable';
if (/swiftshader|llvmpipe|software/i.test(gpu) || gpu === 'unavailable') throw new Error('Hardware GPU unavailable: ' + gpu);

const [gltf, meta, genome, oldSkin, midSkin] = await Promise.all([
  new GLTFLoader().loadAsync('/portrait.glb'),
  fetch('/meta.json').then(r => r.json()),
  fetch('/genome.json').then(r => r.json()),
  new THREE.TextureLoader().loadAsync('/skin-old.png'),
  new THREE.TextureLoader().loadAsync('/skin-mid.png'),
]);
for (const t of [oldSkin, midSkin]) { t.colorSpace = THREE.SRGBColorSpace; t.flipY = false; }

// Age-driven parameters (no geometry modelled here; these only shade existing meshes).
function ageLook(years) {
  const t = THREE.MathUtils.clamp((years - 25) / 40, 0, 1);
  return {
    grey: THREE.MathUtils.smoothstep(years, 38, 62),          // share of grey hair
    recession: THREE.MathUtils.smoothstep(years, 24, 60),     // hairline recession
    wrinkles: THREE.MathUtils.smoothstep(years, 40, 62),      // old-skin decal share (wrinkles)
    mid: THREE.MathUtils.smoothstep(years, 18, 30),           // middle-age decal share (beard shadow, folds)
    youth: 1 - THREE.MathUtils.smoothstep(years, 16, 24),     // smoother, rounder at 16
    t,
  };
}

const STYLES = {
  'sportskort': {
    label: 'A · Sportskort',
    backdrop: ['#f3efe6', '#e4dccb'], ink: '#2b2738', inkWidth: .0032,
    tones: [.34, .66, 1.0], soft: .06, rim: '#fff1d6', rimStrength: .42, halftone: 0,
    key: 1.55, fill: .55, jersey: '#1f7a7c', alternate: '#c8364b', accent: '#f2c14e', accentAlt: '#ffffff',
  },
  'tegneserie': {
    label: 'B · Tegneserie',
    backdrop: ['#ffd84a', '#f5b934'], ink: '#14111f', inkWidth: .0068,
    tones: [.30, .30, 1.0], soft: .012, rim: '#7fe3ff', rimStrength: .55, halftone: 1,
    key: 1.7, fill: .42, jersey: '#2b3aa8', alternate: '#d23a3a', accent: '#ffffff', accentAlt: '#ffd84a',
  },
};

function ramp(levels, soft) {
  const data = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    const v = levels[0]
      + (levels[1] - levels[0]) * THREE.MathUtils.smoothstep(x, .40 - soft, .40 + soft)
      + (levels[2] - levels[1]) * THREE.MathUtils.smoothstep(x, .70 - soft, .70 + soft);
    data[i] = Math.round(255 * v);
  }
  const tex = new THREE.DataTexture(data, 256, 1, THREE.RedFormat);
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}
for (const s of Object.values(STYLES)) s.ramp = ramp(s.tones, s.soft);

const scene = new THREE.Scene();
const ambient = new THREE.AmbientLight(0xffffff);
const key = new THREE.DirectionalLight(0xfff4e6);
key.position.set(-1.6, 2.2, 2.4);
scene.add(ambient, key, gltf.scene);

const meshes = {};
gltf.scene.traverse(o => { if (o.isMesh) { meshes[o.name.split('.')[0]] = o; o.userData.source = o.material; } });
for (const need of ['head', 'eyes', 'hair', 'eyebrows', 'eyelashes', 'jersey']) {
  if (!meshes[need]) throw new Error('Missing mesh ' + need + ' in ' + Object.keys(meshes));
}

// Inverted-hull outline: back faces pushed out along the (morphed) normal, drawn in ink.
const inkUniforms = { uInk: { value: new THREE.Color() }, uInkWidth: { value: .003 } };
function hullMaterial(scale) {
  const m = new THREE.MeshBasicMaterial({ side: THREE.BackSide });
  m.customProgramCacheKey = () => 'hull';
  m.onBeforeCompile = shader => {
    shader.uniforms.uInk = inkUniforms.uInk;
    shader.uniforms.uFace = uniformsShared.uFace;
    shader.uniforms.uInkWidth = { get value() { return inkUniforms.uInkWidth.value * scale; } };
    shader.vertexShader = 'uniform float uInkWidth; varying vec3 vHull;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
      vec3 objectNormal = vec3(normal);
      #include <morphnormal_vertex>
      #include <begin_vertex>`).replace('#include <project_vertex>', `
      vHull = transformed;
      transformed += normalize(objectNormal) * uInkWidth;
      #include <project_vertex>`);
    shader.fragmentShader = 'uniform vec3 uInk; uniform vec3 uFace; varying vec3 vHull;\n' + shader.fragmentShader.replace('vec4 diffuseColor = vec4( diffuse, opacity );', `
      vec3 q = vHull - uFace;
      if (abs(q.x) < 0.04 && q.y < -0.035 && q.y > -0.085 && q.z > -0.005) discard;
      vec4 diffuseColor = vec4( uInk, 1.0 );`);
  };
  return m;
}
const hulls = [];
for (const [kind, scale] of [['head', 1], ['jersey', 1.25], ['hair', .8]]) {
  const src = meshes[kind];
  const hull = new THREE.Mesh(src.geometry, hullMaterial(scale));
  hull.morphTargetInfluences = src.morphTargetInfluences;
  hull.morphTargetDictionary = src.morphTargetDictionary;
  hull.name = 'hull-' + kind;
  hull.renderOrder = -1;
  src.add(hull);
  hulls.push(hull);
}

const HAIR = new THREE.Color(genome.hair);
const SKIN = new THREE.Color(genome.skin);

const uniformsShared = { uYears: { value: 30 }, uFace: { value: new THREE.Vector3() }, uHalftone: { value: 0 },
  uRim: { value: new THREE.Color() }, uRimStrength: { value: 0 }, uLook: { value: new THREE.Vector4() },
  uResolution: { value: 512 }, uCollar: { value: 0 }, uAccent: { value: new THREE.Color() }, uMid: { value: 0 } };

function toon(kind, style, jerseyColor) {
  const s = STYLES[style];
  const src = meshes[kind].userData.source;
  const masked = ['hair', 'eyebrows', 'eyelashes'].includes(kind);
  const colour = {
    head: SKIN, eyes: new THREE.Color('#ffffff'), hair: HAIR, eyebrows: HAIR.clone().multiplyScalar(.55),
    eyelashes: new THREE.Color('#120c0a'), jersey: new THREE.Color(jerseyColor),
  }[kind];
  const m = new THREE.MeshToonMaterial({
    color: colour, gradientMap: s.ramp,
    map: kind === 'head' || kind === 'eyes' || masked ? src.map : null,
    alphaTest: masked ? .35 : 0, transparent: false,
    side: masked ? THREE.DoubleSide : THREE.FrontSide,
  });
  m.customProgramCacheKey = () => style + kind;
  m.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniformsShared, { uOldSkin: { value: oldSkin }, uMidSkin: { value: midSkin } });
    shader.vertexShader = 'uniform vec3 uFace; varying vec3 vObj; varying vec3 vFaceN;\n' + shader.vertexShader
      .replace('#include <project_vertex>', `
        vObj = transformed;
        vec3 fd = transformed - uFace;
        vFaceN = normalize(normalMatrix * normalize(fd / vec3(0.075, 0.105, 0.085)));
        #include <project_vertex>`);
    let fs = 'uniform float uYears; uniform vec3 uFace; uniform float uHalftone; uniform vec3 uRim; uniform float uRimStrength;\n'
      + 'uniform vec4 uLook; uniform float uResolution; uniform sampler2D uOldSkin; uniform sampler2D uMidSkin; uniform float uMid; uniform float uCollar; uniform vec3 uAccent; varying vec3 vObj; varying vec3 vFaceN; float vFeatureInk = 0.0;\n'
      + 'float luma(vec3 c){return dot(c, vec3(.2126,.7152,.0722));}\n' + shader.fragmentShader;
    if (kind === 'head') {
      // Skin: flat genome colour; texture only contributes luminance detail. Wrinkles = old-skin decal by age.
      fs = fs.replace('#include <map_fragment>', `
        float yd = luma(texture2D(map, vMapUv).rgb) / 0.55;
        float md = luma(texture2D(uMidSkin, vMapUv).rgb) / 0.53;
        float od = luma(texture2D(uOldSkin, vMapUv).rgb) / 0.52;
        float detail = mix(mix(yd, md, uMid), od, uLook.z);
        float amt = 0.12 + 0.22 * uMid + 0.26 * uLook.z;
        diffuseColor.rgb *= clamp(mix(1.0, detail, amt), 0.55, 1.15);
        vec3 ty = texture2D(map, vMapUv).rgb;
        vec3 tb = texture2D(map, vMapUv, 3.5).rgb;
        vec3 ob = texture2D(uOldSkin, vMapUv, 3.5).rgb;
        vec3 to = texture2D(uOldSkin, vMapUv).rgb;
        float hp = mix(luma(tb) - luma(ty), luma(ob) - luma(to), uLook.z);
        float featureInk = smoothstep(0.045, 0.11, hp) * (0.55 + 0.35 * uLook.z);
        float red = clamp((ty.r - ty.g) - (tb.r - tb.g), 0.0, 0.2) * 3.0;
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.08, 0.82, 0.8), red);
        vFeatureInk = featureInk;`)
        .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
        vec3 fd = vObj - uFace;
        float faceW = smoothstep(-0.03, 0.02, fd.z) * (1.0 - smoothstep(0.07, 0.11, abs(fd.x)))
                    * (1.0 - smoothstep(0.08, 0.13, abs(fd.y)));
        normal = normalize(mix(normal, normalize(vFaceN), 0.85 * faceW));`);
    } else if (kind === 'hair' || kind === 'eyebrows') {
      // Grey by age; hairline recession by age (discard at the front/temples).
      fs = fs.replace('#include <map_fragment>', `#include <map_fragment>
        vec3 greyHair = vec3(0.80, 0.79, 0.77) * (0.65 + 0.5 * luma(texture2D(map, vMapUv).rgb));
        diffuseColor.rgb = mix(diffuseColor.rgb, greyHair, uLook.x);
        diffuseColor.a = texture2D(map, vMapUv).a;`);
      if (kind === 'hair') fs = fs.replace('#include <alphatest_fragment>', `
        vec3 hp = vObj - uFace;
        float front = smoothstep(0.0, 0.05, hp.z);
        float temple = smoothstep(0.02, 0.06, abs(hp.x));
        float line = uFace.y + 0.075 + uLook.y * (0.012 + 0.045 * temple);
        float zone = front * (1.0 - smoothstep(line - 0.03, line + 0.004, vObj.y)) * smoothstep(0.0, 0.2, uLook.y);
        if (diffuseColor.a < mix(alphaTest, 1.02, zone)) discard;
        #include <alphatest_fragment>`);
    } else if (kind === 'jersey') {
      // Livery read as a cycling jersey: collar trim, front zip, chest band (object space, team colours).
      fs = fs.replace('#include <map_fragment>', `#include <map_fragment>
        float collar = smoothstep(uCollar - 0.016, uCollar - 0.013, vObj.y);
        float band = smoothstep(uCollar - 0.150, uCollar - 0.147, vObj.y) * (1.0 - smoothstep(uCollar - 0.118, uCollar - 0.115, vObj.y));
        float front = smoothstep(0.0, 0.03, vObj.z);
        float zip = (1.0 - smoothstep(0.0016, 0.0026, abs(vObj.x))) * front * step(uCollar - 0.30, vObj.y);
        diffuseColor.rgb = mix(diffuseColor.rgb, uAccent, max(collar, band));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.07, 0.06, 0.09), zip);`);
    } else if (kind === 'eyes') {
      fs = fs.replace('#include <map_fragment>', '#include <map_fragment>\n diffuseColor.rgb = pow(diffuseColor.rgb, vec3(1.25));');
    }
    // Rim light and optional halftone in the shadow tone.
    fs = fs.replace('#include <opaque_fragment>', `
      float ndv = 1.0 - max(0.0, dot(normal, normalize(vViewPosition)));
      float rim = smoothstep(0.62, 0.92, ndv) * smoothstep(-0.2, 0.6, -normal.x + 0.2) * smoothstep(uCollar - 0.2, uCollar - 0.12, vObj.y) * ${kind === 'head' ? 'smoothstep(uCollar + 0.02, uCollar + 0.05, vObj.y)' : '1.0'};
      outgoingLight = mix(outgoingLight, uRim, uRimStrength * rim);
      outgoingLight = mix(outgoingLight, outgoingLight * 0.38, vFeatureInk);
      if (uHalftone > 0.5) {
        float lit = luma(outgoingLight) / max(0.001, luma(diffuseColor.rgb));
        vec2 g = gl_FragCoord.xy / (uResolution / 96.0);
        mat2 rot = mat2(0.7071, -0.7071, 0.7071, 0.7071);
        vec2 cell = fract(rot * g) - 0.5;
        float dotR = (1.0 - smoothstep(0.30, 0.58, lit)) * ${kind === 'head' ? '0.30' : '0.42'};
        float ink = 1.0 - smoothstep(dotR - 0.06, dotR + 0.06, length(cell));
        outgoingLight = mix(outgoingLight, outgoingLight * 0.55, ink * ${kind === 'eyes' ? '0.0' : '1.0'});
      }
      #include <opaque_fragment>`);
    shader.fragmentShader = fs;
  };
  return m;
}

const materialCache = new Map();
function apply(style, years, jerseyColor) {
  for (const [kind, mesh] of Object.entries(meshes)) {
    if (kind.startsWith('hull')) continue;
    const id = [style, kind, jerseyColor].join('/');
    if (!materialCache.has(id)) materialCache.set(id, toon(kind, style, jerseyColor));
    mesh.material = materialCache.get(id);
    if (mesh.morphTargetDictionary) {
      mesh.morphTargetInfluences.fill(0);
      mesh.morphTargetInfluences[mesh.morphTargetDictionary['age-' + years]] = 1;
    }
  }
}

function backdrop(style, size) {
  const [a, b] = STYLES[style].backdrop;
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(size * .42, size * .36, size * .05, size * .5, size * .5, size * .75);
  grad.addColorStop(0, a); grad.addColorStop(1, b);
  g.fillStyle = grad; g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const backdrops = new Map();
const projectedEyes = new Map();

function render({ age, style, size, jersey = 'main', frame = 'bust', outline = true }) {
  const s = STYLES[style];
  const a = meta.ages[age];
  const look = ageLook(age);
  apply(style, age, jersey === 'main' ? s.jersey : s.alternate);
  uniformsShared.uYears.value = age;
  uniformsShared.uFace.value.set(...a.faceCenter);
  uniformsShared.uHalftone.value = s.halftone;
  uniformsShared.uRim.value.set(s.rim);
  uniformsShared.uRimStrength.value = s.rimStrength;
  uniformsShared.uLook.value.set(look.grey, look.recession, look.wrinkles, look.youth);
  uniformsShared.uMid.value = look.mid;
  uniformsShared.uResolution.value = size;
  uniformsShared.uCollar.value = a.collarTop;
  uniformsShared.uAccent.value.set(jersey === 'main' ? s.accent : s.accentAlt);
  ambient.intensity = s.fill + (size <= 64 ? .12 : 0);
  key.intensity = s.key;
  const bk = style + size;
  if (!backdrops.has(bk)) backdrops.set(bk, backdrop(style, size));
  scene.background = backdrops.get(bk);
  // Bust framing relative to this age's head (16-year-olds are shorter: MPFB age macro changes stature).
  const headH = meta.ages[30].crown - meta.ages[30].chin;
  const half = frame === 'bust' ? headH * 1.2 : headH * .74;
  const target = new THREE.Vector3(0, a.crown - headH * (frame === 'bust' ? 1.0 : .52), a.faceCenter[2] * .3);
  const cam = new THREE.OrthographicCamera(-half, half, half, -half, .05, 10);
  cam.position.copy(target).add(new THREE.Vector3(.55, .12, 1.6));
  cam.lookAt(target);
  cam.updateMatrixWorld();
  projectedEyes.set(age, a.eyeCenters.map(p => {
    const n = new THREE.Vector3(...p).project(cam);
    return [(n.x + 1) / 2, (1 - n.y) / 2];
  }));
  renderer.setSize(size, size, false);
  inkUniforms.uInk.value.set(s.ink);
  inkUniforms.uInkWidth.value = outline ? s.inkWidth * (2 * half) / .5 : 0;
  for (const h of hulls) h.visible = outline;
  renderer.render(scene, cam);
  return renderer.domElement.toDataURL('image/png').split(',')[1];
}

globalThis.portrait = { render, gpu, projectedEyes, styles: Object.fromEntries(Object.entries(STYLES).map(([k, v]) => [k, v.label])) };
