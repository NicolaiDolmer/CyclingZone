import {
  Color, MeshBasicNodeMaterial, NoToneMapping, OrthographicCamera, Scene,
  SRGBColorSpace, Vector3, WebGPURenderer,
} from 'three/webgpu';
import { dot, float, mix, normalWorld, smoothstep, step, texture, uniform, uv, vec3, vec4 } from 'three/tsl';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const toWorld = ([x, y, z]) => [x, z, -y];

function styleMaterial(source, recipe, age, light, genome) {
  const name = source.name.split('.')[0];
  const base = source.color?.clone() ?? new Color('#ffffff');
  if (name === 'temples') base.lerp(new Color('#d3cdc7'), age.grey);
  if (name === 'wrinkles') base.set(genome.skin).lerp(new Color('#6a4137'), age.wrinkles * .52);
  const surface = source.map ? texture(source.map, uv()) : vec4(uniform(base), 1);
  const incidence = dot(normalWorld, vec3(...light));
  const mask = recipe.softness
    ? smoothstep(recipe.threshold - recipe.softness, recipe.threshold + recipe.softness, incidence)
    : step(recipe.threshold, incidence);
  const material = new MeshBasicNodeMaterial({ side: source.side });
  material.colorNode = vec4(surface.rgb.mul(mix(float(recipe.shade), float(1), mask)), surface.a);
  return material;
}

export async function makeView(canvas, setup, forceWebGL) {
  const { study, genome, camera: coordinates } = setup;
  const renderer = new WebGPURenderer({ canvas, forceWebGL, antialias: true, alpha: true });
  renderer.setSize(study.size, study.size, false);
  renderer.setPixelRatio(1);
  renderer.setClearColor(0, 0);
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = NoToneMapping;
  await renderer.init();
  const scene = new Scene();
  const radius = coordinates.ortho / 2;
  const camera = new OrthographicCamera(-radius, radius, radius, -radius, .01, 10);
  camera.position.set(...toWorld(coordinates.position));
  camera.lookAt(...toWorld(coordinates.target));
  const light = new Vector3(...toWorld(study.light)).normalize().toArray();
  const adapter = renderer.backend.adapter?.info;
  const driver = { backend: renderer.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL2' };
  if (adapter) for (const key of ['vendor', 'architecture', 'device', 'description']) driver[key] = adapter[key];
  if (renderer.backend.isWebGLBackend) {
    const gl = renderer.backend.gl;
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    if (debug) driver.description = gl.getParameter(debug.UNMASKED_RENDERER_WEBGL);
  }
  let previous;
  let previousLivery;
  const meshStates = [];
  function releaseModel() {
    if (previous) scene.remove(previous);
    const geometries = new Set();
    const materials = new Set();
    const textures = new Set();
    for (const {mesh, sources, generated} of meshStates) {
      geometries.add(mesh.geometry);
      for (const material of [...sources, ...generated]) materials.add(material);
      for (const source of sources) if (source.map) textures.add(source.map);
    }
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
    for (const map of textures) map.dispose();
    meshStates.length = 0;
  }
  return {
    driver,
    async draw(entry) {
      const age = study.ages.find(candidate => candidate.age === entry.age);
      const recipe = study.styles.find(candidate => candidate.id === entry.style);
      const loadStarted = performance.now();
      if (previousLivery !== entry.livery) {
        releaseModel();
        previous = (await new GLTFLoader().loadAsync('/model/' + entry.livery + '.glb')).scene;
        previousLivery = entry.livery;
        previous.traverse(mesh => {
          if (mesh.isMesh) meshStates.push({ mesh, sources: [].concat(mesh.material), generated: [] });
        });
        if (!meshStates.some(({ mesh }) => Object.keys(mesh.morphTargetDictionary ?? {}).includes('face-fat'))) {
          throw new Error('Age shape key missing after GLB load');
        }
        scene.add(previous);
      }
      const loadMs = performance.now() - loadStarted;
      const start = performance.now();
      for (const state of meshStates) {
        for (const old of state.generated) old.dispose();
        state.generated = state.sources.map(source => styleMaterial(source, recipe, age, light, genome));
        state.mesh.material = state.generated.length === 1 ? state.generated[0] : state.generated;
        for (const [name, position] of Object.entries(state.mesh.morphTargetDictionary ?? {})) {
          state.mesh.morphTargetInfluences[position] = age[name] ?? genome.face[name]?.weight ?? 0;
        }
      }
      renderer.render(scene, camera);
      if (renderer.backend.isWebGPUBackend) await renderer.backend.device.queue.onSubmittedWorkDone();
      else renderer.backend.gl.finish();
      return { renderMs: performance.now() - start, loadMs };
    },
    shutdown() { releaseModel(); return renderer.dispose(); },
  };
}
