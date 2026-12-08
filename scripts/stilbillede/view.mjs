import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OutlineEffect } from 'three/addons/effects/OutlineEffect.js';

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.debug.onShaderError = (context, program, vertex, fragment) => {
  throw new Error([context.getProgramInfoLog(program), context.getShaderInfoLog(vertex),
    context.getShaderInfoLog(fragment)].filter(Boolean).join('\n'));
};
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
document.body.appendChild(renderer.domElement);
const gl = renderer.getContext();
const debug = gl.getExtension('WEBGL_debug_renderer_info');
const gpu = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : 'unavailable';
if (/swiftshader|llvmpipe|software/i.test(gpu) || gpu === 'unavailable') {
  throw new Error('Hardware GPU unavailable: ' + gpu);
}

const model = await new GLTFLoader().loadAsync('/portrait.glb');
const fitResponse = await fetch('/fit.json');
if (!fitResponse.ok) throw new Error('Cannot read Blender export metadata');
const data = await fitResponse.json();
const styles = {
  'sports-card': {
    ink: 0x292840, rim: 0xffcb8b, backdrop: 0xeee9dc, jersey: 0x2a8589,
    inkWidth: .0029, fill: .42, main: 1.6, rimStrength: .19, tones: [.21, .53, .91],
    skin: [1, .91, .87], paperSkin: 0xc98d68,
  },
  'screen-print': {
    ink: 0x181228, rim: 0xf29778, backdrop: 0xe9c5a1, jersey: 0x4535a3,
    inkWidth: .0075, fill: .34, main: 1.74, rimStrength: .36, tones: [.11, .38, 1],
    skin: [1, .83, .77], paperSkin: 0xd8956e,
  },
};
function ramp(levels) {
  const values = new Uint8Array(256);
  for (let i=0; i<values.length; i++) {
    const x = i / 255;
    values[i] = Math.round(255 * (levels[0]
      + (levels[1]-levels[0]) * THREE.MathUtils.smoothstep(x, .52, .57)
      + (levels[2]-levels[1]) * THREE.MathUtils.smoothstep(x, .72, .78)));
  }
  const texture = new THREE.DataTexture(values, 256, 1, THREE.RedFormat);
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
for (const style of Object.values(styles)) style.ramp = ramp(style.tones);

const effect = new OutlineEffect(renderer, { defaultKeepAlive: false });
const scene = new THREE.Scene();
const fill = new THREE.AmbientLight(0xffe6dc);
const key = new THREE.DirectionalLight(0xfff0da);
key.position.set(-2, 4, 3);
scene.add(fill, key, model.scene);
const meshes = [];
const projectedEyes = new Map();
model.scene.traverse(mesh => {
  if (mesh.isMesh) {
    meshes.push(mesh);
    mesh.userData.sourceMaterial = mesh.material;
    mesh.userData.styleMaterials = new Map();
  }
});

function material(mesh, style, age, alternate) {
  const type = mesh.name.split('_')[0];
  const old = age === 60;
  const skin = type === 'head';
  const hair = type === 'hair';
  const name = [style, age, alternate].join('/');
  if (mesh.userData.styleMaterials.has(name)) return mesh.userData.styleMaterials.get(name);
  const preset = styles[style];
  const source = mesh.userData.sourceMaterial;
  const colors = {
    head: new THREE.Color().setRGB(...preset.skin),
    eyes: new THREE.Color(0xffffff),
    eyebrows: new THREE.Color(old ? 0x9f887e : 0x623b32),
    eyelashes: new THREE.Color(0x65443f),
    hair: new THREE.Color(old ? 0xd3c0ae : 0x794f3f),
    helmet: new THREE.Color(style === 'sports-card' ? 0x68828f : 0x33394d),
    jersey: new THREE.Color(alternate ? 0xbb354e : preset.jersey),
  };
  if (!colors[type]) throw new Error('Unexpected mesh ' + mesh.name);
  const masked = ['eyebrows', 'eyelashes', 'hair'].includes(type);
  const tooth = new THREE.MeshToonMaterial({
    color: colors[type], map: source.map, gradientMap: preset.ramp,
    alphaTest: masked ? .30 : 0,
    alphaToCoverage: masked,
    side: masked ? THREE.DoubleSide : THREE.FrontSide,
  });
  tooth.userData.outlineParameters = {
    thickness: preset.inkWidth, color: new THREE.Color(preset.ink).toArray(),
    visible: !masked && type !== 'eyes',
  };
  tooth.customProgramCacheKey = () => skin ? 'ellipsoid-face' : hair ? 'hairline' : 'regular-surface';
  tooth.onBeforeCompile = shader => {
    shader.uniforms.uRim = { value: new THREE.Color(preset.rim) };
    shader.uniforms.uRimStrength = { value: preset.rimStrength };
    shader.fragmentShader = 'uniform vec3 uRim; uniform float uRimStrength;\n' + shader.fragmentShader;
    if (hair) {
      const [,y,z] = data[age].normalCenter;
      shader.uniforms.uHairOrigin = {value: new THREE.Vector3(0,z,-y)};
      shader.uniforms.uYears = {value: age};
      shader.vertexShader = 'uniform vec3 uHairOrigin; varying vec3 vHairPoint;\n' + shader.vertexShader;
      shader.fragmentShader = 'uniform float uYears; varying vec3 vHairPoint;\n' + shader.fragmentShader;
      shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>',
        'vHairPoint = transformed - uHairOrigin;\n#include <project_vertex>');
      shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>',
        '#include <map_fragment>\n' +
        'float temples = smoothstep(0.030, 0.065, abs(vHairPoint.x));\n' +
        'float low = 1.0 - smoothstep(0.082, 0.122, vHairPoint.y);\n' +
        'float fronts = smoothstep(0.015, 0.066, vHairPoint.z);\n' +
        'float silver = smoothstep(36.0, 60.0, uYears) * temples * low;\n' +
        'diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.35, 0.29, 0.27), silver * 0.72);\n' +
        'float hairline = 0.024 + 0.017 * smoothstep(25.0, 60.0, uYears) * temples;\n' +
        'diffuseColor.a *= mix(1.0, smoothstep(hairline, hairline + 0.009, vHairPoint.y), fronts);');
    }
    if (skin) {
      shader.uniforms.uPaperSkin = { value: new THREE.Color(preset.paperSkin) };
      shader.uniforms.uSkinDetail = { value: old ? .62 : .46 };
      const [x,y,z] = data[age].normalCenter;
      shader.uniforms.uFaceOrigin = {value: new THREE.Vector3(x, z, -y)};
      shader.vertexShader = 'uniform vec3 uFaceOrigin; varying vec3 vFaceNormal; varying float vFaceBlend;\n' + shader.vertexShader;
      shader.fragmentShader = 'uniform vec3 uPaperSkin; uniform float uSkinDetail; varying vec3 vFaceNormal; varying float vFaceBlend;\n' + shader.fragmentShader;
      shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>',
        '#include <map_fragment>\n' +
        'diffuseColor.rgb = mix(uPaperSkin, diffuseColor.rgb, uSkinDetail);');
      shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>',
        'vec3 faceDelta = transformed - uFaceOrigin;\n' +
        'vFaceNormal = normalize(normalMatrix * normalize(faceDelta / vec3(0.0058, 0.012, 0.009)));\n' +
        'vFaceBlend = smoothstep(-0.078, -0.035, faceDelta.y) * smoothstep(0.0, 0.035, faceDelta.z);\n' +
        '#include <project_vertex>');
      shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>',
        '#include <normal_fragment_begin>\nnormal = normalize(mix(normal, normalize(vFaceNormal), vFaceBlend * 0.91));');
    }
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>',
      'float rim = smoothstep(0.75, 0.96, 1.0 - max(0.0, dot(normal, normalize(vViewPosition))));\n' +
      'outgoingLight = mix(outgoingLight, uRim, uRimStrength * rim * smoothstep(-0.1, 0.8, normal.x));\n' +
      '#include <opaque_fragment>');
  };
  mesh.userData.styleMaterials.set(name, tooth);
  return tooth;
}

function render({age, style, size, alternate = false}) {
  const preset = styles[style];
  const target = new THREE.Vector3(...data[age].cameraTarget);
  fill.intensity = preset.fill + (size === 40 ? .14 : 0);
  key.intensity = preset.main;
  scene.background = new THREE.Color(preset.backdrop);
  for (const mesh of meshes) {
    mesh.visible = mesh.name.endsWith('_' + age);
    if (!mesh.visible) continue;
    mesh.material = material(mesh, style, age, alternate);
    if (mesh.morphTargetDictionary) {
      mesh.morphTargetInfluences.fill(0);
      mesh.morphTargetInfluences[mesh.morphTargetDictionary['age-' + age]] = 1;
    }
  }
  const frame = .224;
  const camera = new THREE.OrthographicCamera(-frame, frame, frame, -frame, .05, 5);
  camera.position.copy(target).add(new THREE.Vector3(.17, .055, 1.25));
  camera.lookAt(target);
  camera.updateMatrixWorld();
  projectedEyes.set(age, data[age].eyeCenters.map(point => {
    const ndc = new THREE.Vector3(...point).project(camera);
    return [(ndc.x + 1) * .5, (1 - ndc.y) * .5];
  }));
  renderer.setSize(size, size, false);
  effect.render(scene, camera);
  return renderer.domElement.toDataURL('image/png').split(',')[1];
}
globalThis.portrait = {render, gpu, projectedEyes};
