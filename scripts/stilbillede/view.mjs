// #5113 phase A: Three.js is the only renderer. Loaded by run.mjs in headless Chromium.
// Target look = A2 "Blød 3D" (owner choice 8/12, taste round 2): soft, matte, sculpted 3D, restrained
// shadow, three-quarter from the left (nose toward image right), head and shoulders, navy zip jersey
// with one white stripe. Rendered on a transparent background; run.mjs puts it in the sportscard frame.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const S = 1024;
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: true });
renderer.setPixelRatio(1);
renderer.setSize(S, S, false);
renderer.setClearColor(0x000000, 0);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.AgXToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.debug.onShaderError = (gl, program, vs, fs) => {
  throw new Error([gl.getProgramInfoLog(program), gl.getShaderInfoLog(vs), gl.getShaderInfoLog(fs)].filter(Boolean).join('\n'));
};
document.body.appendChild(renderer.domElement);
const gl = renderer.getContext();
const info = gl.getExtension('WEBGL_debug_renderer_info');
const gpu = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unavailable';
if (/swiftshader|llvmpipe|software/i.test(gpu) || gpu === 'unavailable') throw new Error('Hardware GPU unavailable: ' + gpu);

const tex = url => new THREE.TextureLoader().loadAsync(url).then(t => { t.colorSpace = THREE.SRGBColorSpace; t.flipY = false; return t; });
const [gltf, meta, genome, midSkin, oldSkin] = await Promise.all([
  new GLTFLoader().loadAsync('/portrait.glb'),
  fetch('/meta.json').then(r => r.json()),
  fetch('/genome.json').then(r => r.json()),
  tex('/skin-mid.png'), tex('/skin-old.png'),
]);

const scene = new THREE.Scene();
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), .04).texture;
scene.environmentIntensity = .55;
// Soft warm key from the upper left of the image, weak cool fill, no rim glow.
const key = new THREE.DirectionalLight(0xfff0e0, 2.1);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
key.shadow.radius = 6;
key.shadow.bias = -.0004;
key.shadow.normalBias = .004;
Object.assign(key.shadow.camera, { left: -.35, right: .35, top: .35, bottom: -.35, near: .1, far: 6 });
const fill = new THREE.DirectionalLight(0xdfe6ff, .35);
fill.position.set(1.5, .4, 1.0);
scene.add(key, key.target, fill, gltf.scene);

const meshes = {};
gltf.scene.traverse(o => { if (o.isMesh) { meshes[o.name.split('.')[0]] = o; o.userData.source = o.material; o.castShadow = o.receiveShadow = true; } });
for (const need of ['head', 'eyes', 'hair', 'eyebrows', 'eyelashes', 'jersey']) {
  if (!meshes[need]) throw new Error('Missing mesh ' + need + ' in ' + Object.keys(meshes));
}
meshes.eyes.castShadow = meshes.eyelashes.castShadow = meshes.eyebrows.castShadow = false;

const U = { uFace: { value: new THREE.Vector3() }, uLook: { value: new THREE.Vector4() }, uCollar: { value: 0 } };
function ageLook(years) {
  return {
    grey: THREE.MathUtils.smoothstep(years, 38, 62),
    recession: THREE.MathUtils.smoothstep(years, 24, 60),
    mid: THREE.MathUtils.smoothstep(years, 18, 30),
    old: THREE.MathUtils.smoothstep(years, 40, 62),
  };
}
const HAIR = new THREE.Color(genome.hair), GREY = new THREE.Color('#b9b2a8');

const mats = {
  // Matte skin: MakeHuman CC0 skin textures by age (young -> middle-age -> old), no gloss.
  head: new THREE.MeshPhysicalMaterial({ map: meshes.head.userData.source.map, color: genome.skinTint ? new THREE.Color(genome.skinTint) : new THREE.Color(genome.skin).lerp(new THREE.Color('#ffffff'), .45), roughness: .62, sheen: .25, sheenRoughness: .8, sheenColor: new THREE.Color('#ffc9a8') }),
  eyes: new THREE.MeshPhysicalMaterial({ map: meshes.eyes.userData.source.map, roughness: .15, clearcoat: .6 }),
  hair: new THREE.MeshStandardMaterial({ map: meshes.hair.userData.source.map, color: HAIR, roughness: .7, alphaTest: .45, side: THREE.DoubleSide, alphaToCoverage: true }),
  eyebrows: new THREE.MeshStandardMaterial({ map: meshes.eyebrows.userData.source.map, color: HAIR.clone().multiplyScalar(.7), roughness: .8, alphaTest: .3, side: THREE.DoubleSide, alphaToCoverage: true }),
  eyelashes: new THREE.MeshStandardMaterial({ map: meshes.eyelashes.userData.source.map, color: new THREE.Color('#1c130e'), roughness: .8, alphaTest: .4, side: THREE.DoubleSide }),
  jersey: new THREE.MeshStandardMaterial({ color: new THREE.Color('#1b1f3b'), roughness: .78 }),
};
mats.head.onBeforeCompile = shader => {
  Object.assign(shader.uniforms, U, { uMid: { value: midSkin }, uOld: { value: oldSkin } });
  shader.fragmentShader = 'uniform sampler2D uMid; uniform sampler2D uOld; uniform vec4 uLook;\n' + shader.fragmentShader
    .replace('#include <map_fragment>', `
      vec4 sy = texture2D(map, vMapUv), sm = texture2D(uMid, vMapUv), so = texture2D(uOld, vMapUv);
      diffuseColor *= mix(mix(sy, sm, uLook.z * 0.6), so, uLook.w * 0.85);`);
};
mats.hair.onBeforeCompile = shader => {
  Object.assign(shader.uniforms, U, { uGrey: { value: GREY } });
  shader.vertexShader = 'varying vec3 vObj;\n' + shader.vertexShader.replace('#include <project_vertex>', 'vObj = transformed;\n#include <project_vertex>');
  shader.fragmentShader = 'uniform vec3 uFace; uniform vec4 uLook; uniform vec3 uGrey; varying vec3 vObj;\n' + shader.fragmentShader
    .replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.rgb = mix(diffuseColor.rgb, uGrey * (0.6 + 0.6 * texture2D(map, vMapUv).g), uLook.x);`)
    .replace('#include <alphatest_fragment>', `
      // Hairline recession by age: strands thin out toward a receding line at the front and temples.
      vec3 hp = vObj - uFace;
      float front = smoothstep(0.0, 0.05, hp.z), temple = smoothstep(0.02, 0.06, abs(hp.x));
      float line = uFace.y + 0.075 + uLook.y * (0.012 + 0.045 * temple);
      float zone = front * (1.0 - smoothstep(line - 0.03, line + 0.004, vObj.y)) * smoothstep(0.0, 0.2, uLook.y);
      if (diffuseColor.a < mix(alphaTest, 1.02, zone)) discard;
      #include <alphatest_fragment>`);
};
mats.jersey.onBeforeCompile = shader => {
  Object.assign(shader.uniforms, U);
  shader.vertexShader = 'varying vec3 vObj;\n' + shader.vertexShader.replace('#include <project_vertex>', 'vObj = transformed;\n#include <project_vertex>');
  shader.fragmentShader = 'uniform float uCollar; varying vec3 vObj;\n' + shader.fragmentShader
    .replace('#include <map_fragment>', `
      // One white stripe low across the chest; dark zip line down the front.
      float y = uCollar - vObj.y;
      float stripe = smoothstep(0.178, 0.180, y) * (1.0 - smoothstep(0.196, 0.198, y));
      float zip = (1.0 - smoothstep(0.0018, 0.0028, abs(vObj.x))) * step(0.02, vObj.z) * step(0.0, y);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.86, 0.88), stripe * (1.0 - zip));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.03, 0.03, 0.04), zip);`);
};
for (const [kind, mesh] of Object.entries(meshes)) mesh.material = mats[kind];

const projected = new Map();
function render({ age }) {
  const a = meta.ages[age], look = ageLook(age);
  for (const mesh of Object.values(meshes)) if (mesh.morphTargetDictionary) {
    mesh.morphTargetInfluences.fill(0);
    mesh.morphTargetInfluences[mesh.morphTargetDictionary['age-' + age]] = 1;
  }
  U.uFace.value.set(...a.faceCenter);
  U.uLook.value.set(look.grey, look.recession, look.mid, look.old);
  U.uCollar.value = a.collarTop;
  // A2 framing: three-quarter from the left (camera on the rider's right, nose toward image right),
  // eye level, hair near the top edge, shoulders at the bottom. Fixed world scale from the 30-year head,
  // so the 16-year-old reads smaller; every age is centred on its own face.
  const a30 = meta.ages[30], headH = a30.crown - a30.chin;
  const turn = THREE.MathUtils.degToRad(-32);
  const top = a30.crown + .025, bottom = a30.collarTop - .205;
  const aim = new THREE.Vector3(0, a.chin + ((top + bottom) / 2 - a30.chin), a.faceCenter[2] * .4);
  const cam = new THREE.PerspectiveCamera(16, 1, .1, 20);
  const dist = (top - bottom) / 2 / Math.tan(THREE.MathUtils.degToRad(8));
  cam.position.copy(aim).add(new THREE.Vector3(Math.sin(turn) * dist, headH * .05, Math.cos(turn) * dist));
  cam.lookAt(aim);
  cam.updateMatrixWorld();
  key.target.position.copy(aim);
  key.position.copy(aim).add(new THREE.Vector3(-1.5, 1.7, 1.1));
  projected.set(age, a.eyeCenters.map(p => { const n = new THREE.Vector3(...p).project(cam); return [(n.x + 1) / 2, (1 - n.y) / 2]; }));
  renderer.render(scene, cam);
  return renderer.domElement.toDataURL('image/png').split(',')[1];
}

globalThis.portrait = { render, gpu, projected };
