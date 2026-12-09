import * as THREE from "three";

function material(color, more = {}) {
  return new THREE.MeshStandardMaterial({color, roughness:0.83, metalness:0, flatShading:true,...more});
}
function solid(geometry, color, position, scale, parent, name) {
  const object = new THREE.Mesh(geometry, material(color));
  object.position.set(...position);
  if(scale) object.scale.set(...scale);
  object.name=name;
  parent.add(object);
  return object;
}
function line(points, color, parent, name) {
  // glTF line primitives do not represent visible straps in Cycles.
  for (let i = 1; i < points.length; i++) {
    const start = new THREE.Vector3(...points[i - 1]);
    const end = new THREE.Vector3(...points[i]);
    const span = end.clone().sub(start);
    const radius = name.includes("strap") ? .010 : name === "helmet-rim" ? .012 : .0045;
    const tube = solid(new THREE.CylinderGeometry(radius, radius, span.length(), 5),
      color, start.addScaledVector(span, .5).toArray(), null, parent, name);
    tube.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), span.normalize());
  }
}
function faceGeometry(g) {
  const rings=[
    {y:1.65,rx:.11*g.jaw,rz:.18},
    {y:1.72,rx:.21*g.jaw,rz:.25},
    {y:1.88,rx:.27*g.faceWidth,rz:.27},
    {y:2.02,rx:.33*g.faceWidth,rz:.305},
    {y:2.14,rx:.34*g.faceWidth,rz:.3},
    {y:2.39,rx:.31*g.faceWidth,rz:.27},
    {y:2.54,rx:.18*g.faceWidth,rz:.16},
  ];
  const points=[], index=[];
  const segments=16;
  for(const ring of rings){
    for(let i=0;i<segments;i++){
      const theta=i/segments*Math.PI*2;
      const side = Math.sin(theta);
      const front = Math.cos(theta);
      const cheekbone = ring.y === 2.02 && front > 0 ? Math.abs(side) * .028 : 0;
      points.push(side * ring.rx, ring.y, front * ring.rz + cheekbone);
    }
  }
  for(let r=0;r<rings.length-1;r++){
    for(let i=0;i<segments;i++){
      const a=r*segments+i,b=r*segments+(i+1)%segments,c=(r+1)*segments+i,d=(r+1)*segments+(i+1)%segments;
      index.push(a,b,c,b,d,c);
    }
  }
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute("position",new THREE.Float32BufferAttribute(points,3));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}
function kitLabel(g) {
  const canvas=document.createElement("canvas");
  canvas.width=512;canvas.height=192;
  const ctx=canvas.getContext("2d");
  ctx.fillStyle=g.kit.secondary;ctx.fillRect(0,0,512,192);
  ctx.fillStyle=g.kit.primary;ctx.font="bold 52px Arial";
  ctx.textAlign="center";ctx.textBaseline="middle";
  ctx.fillText(g.kit.sponsor.replace("–","-"),256,99,470);
  const texture=new THREE.CanvasTexture(canvas);
  texture.colorSpace=THREE.SRGBColorSpace;
  return texture;
}
function addTorso(g,root){
  const torso = new THREE.Group();
  torso.name="jersey";
  root.add(torso);
  const shoulder=.76*g.shoulders;
  const shape=new THREE.Shape();
  shape.moveTo(-.21,1.42);
  shape.lineTo(-shoulder,1.2);
  shape.lineTo(-shoulder-.11,.7);
  shape.lineTo(shoulder+.11,.7);
  shape.lineTo(shoulder,1.2);
  shape.lineTo(.21,1.42);
  const geometry=new THREE.ExtrudeGeometry(shape,{depth:.32,bevelEnabled:true,bevelSize:.04,bevelThickness:.04,bevelSegments:1,steps:1,curveSegments:1});
  solid(geometry,g.kit.primary,[0,0,-.14],null,torso,"jersey-bust");
  for(const side of [-1,1]){
    const sleeve=solid(new THREE.CylinderGeometry(.17,.24,.49,6),g.kit.secondary,[side*shoulder,1.0,.02],null,torso,"sleeve");
    sleeve.rotation.z=side*.26;
  }
  const stripe = new THREE.Mesh(new THREE.PlaneGeometry(shoulder*2,.075),material(g.kit.accent,{side:THREE.DoubleSide}));
  stripe.position.set(0,1.11,.225);
  if (g.kit.pattern === "diagonal") stripe.rotation.z = .11;
  if (g.kit.pattern === "split") stripe.scale.set(1, 1.65, 1);
  if (g.kit.pattern === "champion") {
    const tricolor = ["#187142", "#eeeade", "#c8323e"];
    for (const [index, color] of tricolor.entries()) {
      solid(new THREE.BoxGeometry(shoulder * 1.85, .035, .006), color,
        [0, 1.16 - index * .035, .218], null, torso, "champion-stripe");
    }
  } else if (g.kit.pattern === "mountains") {
    for (const y of [.83, 1.15]) {
      for (const x of [-.51, -.34, -.17, 0, .17, .34, .51]) {
        solid(new THREE.CircleGeometry(.032, 12), g.kit.accent,
          [x, y, .225], null, torso, "mountains-dot");
      }
    }
  } else {
    torso.add(stripe);
  }
  const label=new THREE.Mesh(new THREE.PlaneGeometry(.95,.25),new THREE.MeshBasicMaterial({map:kitLabel(g),transparent:false}));
  label.position.set(0,.94,.232); label.name="sponsor-field";torso.add(label);
  // Zipper and split collar are physically separate details.
  solid(new THREE.BoxGeometry(.013,.41,.018),"#d4d0c5",[0,1.25,.246],null,torso,"zipper");
  solid(new THREE.BoxGeometry(.026,.048,.019),"#646964",[0,1.326,.257],null,torso,"zipper-pull");
  for(const side of [-1,1]){
    const collar=solid(new THREE.BoxGeometry(.24,.1,.18),g.kit.secondary,[side*.12,1.42,.12],null,torso,"collar");
    collar.rotation.z=-side*.22;
  }
}
function addCap(g,head){
  solid(new THREE.SphereGeometry(.37,12,5,0,Math.PI*2,0,Math.PI*.57),g.kit.primary,[0,2.45,0],[1,.63,1],head,"cycling-cap-shell");
  solid(new THREE.CylinderGeometry(.36,.36,.055,12,1,true),g.kit.accent,[0,2.41,0],null,head,"cycling-cap-band");
  const peak = new THREE.Shape();
  peak.moveTo(-.272, 0);
  peak.quadraticCurveTo(-.225, -.20, 0, -.215);
  peak.quadraticCurveTo(.225, -.20, .272, 0);
  const brim = solid(new THREE.ExtrudeGeometry(peak, { depth: .025, bevelEnabled: false, curveSegments: 4 }),
    g.kit.secondary, [0, 2.396, .235], null, head, "cycling-cap-peak");
  brim.rotation.x = -1.32 + .15 * g.gearStyle;
  // Vertical team-colour center panel.
  solid(new THREE.BoxGeometry(.065,.15,.013),g.kit.secondary,[0,2.57,.287],[1,1,1],head,"cap-center-panel");
}
function helmetShell(g) {
  const segments = 32;
  const rings = 10;
  const vents = [[-6, -3, 0, 3, 6], [-5, -2, 1, 4], [-4, 0, 4]][g.gearStyle];
  const positions = [];
  const indices = [];
  for (let ring = 0; ring <= rings; ring++) {
    const polar = .012 + ring * .166;
    for (let side = 0; side < segments; side++) {
      const azimuth = (side - segments / 2) * Math.PI * 2 / segments;
      const front = Math.cos(azimuth);
      const width = (.375 + g.gearStyle * .008) * g.faceWidth ** .4;
      const depth = front > 0 ? .408 : .454 + g.gearStyle * .018;
      positions.push(
        width * Math.sin(azimuth) * Math.sin(polar),
        .296 * Math.cos(polar) + .023 * front * Math.sin(polar),
        depth * front * Math.sin(polar),
      );
      if (ring === rings || (ring >= 3 && ring <= (g.gearStyle === 2 ? 6 : 8) &&
          vents.includes(side - segments / 2))) continue;
      const a = ring * segments + side;
      const b = ring * segments + (side + 1) % segments;
      const c = a + segments;
      const d = b + segments;
      indices.push(a, c, b, b, c, d);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function addHelmet(g, head) {
  solid(helmetShell(g), g.kit.primary, [0, 2.459, -.02], null, head, "vented-road-helmet-shell");
  solid(new THREE.SphereGeometry(.37, 16, 8, 0, Math.PI * 2, 0, Math.PI * .53),
    "#222b31", [0, 2.454, -.02], [.90 * g.faceWidth ** .4, .71, .97], head, "helmet-inner-foam");
  const rim = Array.from({ length: 13 }, (_, index) => {
    const angle = (index - 6) * Math.PI / 14;
    return [.373 * g.faceWidth ** .4 * Math.sin(angle), 2.451 + .015 * Math.cos(angle),
      -.02 + .406 * Math.cos(angle)];
  });
  line(rim, g.kit.accent, head, "helmet-rim");
  for (const side of [-1, 1]) {
    const anchor = side * .355 * g.faceWidth ** .4;
    line([[anchor, 2.446, .099], [side * .307, 2.037, .103],
      [side * .171, 1.746, .165], [0, 1.686, .174]], "#253139", head, "helmet-jaw-strap");
    line([[anchor, 2.436, -.074], [side * .307, 2.037, .103]], "#253139", head, "helmet-rear-strap");
  }
}

function addFace(g,head){
  solid(faceGeometry(g),g.skin[0],[0,0,0],null,head,"head");
  solid(new THREE.CylinderGeometry(.15,.18,.37,10),g.skin[1],[0,1.53,0],null,head,"neck");
  for(const side of [-1,1]){
    const ear = solid(new THREE.SphereGeometry(1, 8, 5), g.skin[0],
      [side * .33 * g.faceWidth, 2.083, .016], [.053, .105, .062], head, "ear");
    ear.rotation.z = side * -.18;
    const ex=side*.14;
    solid(new THREE.SphereGeometry(1,8,4),"#eae5d7",[ex,2.14,.287],[.061*g.eye,g.eyeHeight,.017],head,"eye-white");
    solid(new THREE.SphereGeometry(1,7,4),"#323f37",[ex,2.139,.305],[.021,.022,.008],head,"iris");
    solid(new THREE.SphereGeometry(1,6,4),"#202320",[ex,2.139,.312],[.009,.012,.004],head,"pupil");
    const brow=solid(new THREE.BoxGeometry(.128,.026,.014),g.hair[1],[ex,2.208,.3],null,head,"brow");
    brow.rotation.z=side*g.brow;

  }
  const noseWidth = .064 * g.nose;
  const nose = new THREE.BufferGeometry();
  nose.setAttribute("position", new THREE.Float32BufferAttribute([
    -.035, 2.164, .293, .035, 2.164, .293, 0, 2.14, .339,
    -noseWidth, 1.998, .276, noseWidth, 1.998, .276, 0, 2.025, .373 + .036 * g.nose,
    0, 1.982, .316,
  ], 3));
  nose.setIndex([0, 5, 2, 0, 3, 5, 2, 5, 1, 1, 5, 4, 3, 6, 5, 5, 6, 4]);
  nose.computeVertexNormals();
  solid(nose, g.skin[0], [0, 0, 0], null, head, "nose");
  const mouthWidth = .075 + .03 * (g.jaw - .9);
  const corners = 1.861 + g.brow * .024;
  line([[-mouthWidth, corners, .265], [0, 1.855, .285], [mouthWidth, corners, .265]], g.skin[1], head, "mouth");
  solid(new THREE.SphereGeometry(1, 8, 4), g.skin[1],
    [0, 1.842, .272], [.054, .009, .014], head, "lower-lip");
  if (g.beard > 0) {
    const chin = solid(new THREE.SphereGeometry(1, 10, 5), g.hair[g.beard === 2 ? 1 : 0],
      [0, 1.757, .218], [.155 * g.jaw, g.beard === 2 ? .058 : .037, .059], head, "chin-stubble");
    chin.rotation.x = -.22;
    if (g.beard === 2) {
      line([[-.082, 1.891, .287], [0, 1.909, .32], [.082, 1.891, .287]],
        g.hair[1], head, "moustache");
    }
  }
  if(g.ageMark>.15){
    // Age changes surface details while skull and build keep their identity.
    line([[-.09,1.99,.29],[-.13,1.93,.27]],g.skin[1],head,"nasolabial-left");
    line([[.09,1.99,.29],[.13,1.93,.27]],g.skin[1],head,"nasolabial-right");
  }
  // Small hair temples stay under headgear, preserving identity without extra volume.
  for(const side of [-1,1]){
    const hair = solid(new THREE.BoxGeometry(.06,.15,.08),g.hair[1],[side*.3,2.29,0],null,head,"hair-temple");
    hair.rotation.z=side*.18;
    if(g.ageMark>.43)solid(new THREE.BoxGeometry(.017,.11,.081),"#aaa18d",[side*.317,2.27,.005],null,head,"grey-temple");
  }
  if(g.glasses){
    for(const side of [-1,1]){
      const shape = new THREE.Shape();
      shape.moveTo(-.13, .046);
      shape.lineTo(.13, .058);
      shape.lineTo(.108, -.016);
      shape.lineTo(.054, -.054);
      shape.lineTo(-.075, -.045);
      const lens = solid(new THREE.ExtrudeGeometry(shape, { depth: .013, bevelEnabled: false }),
        g.gearStyle === 1 ? "#72505b" : "#1d4055", [side * .128, 2.134, .345],
        [side, 1, 1], head, "sunglasses-lens");
      lens.rotation.y = side * .17;
      line([[side * .22, 2.181, .332], [side * .32, 2.169, .285], [side * .35, 2.14, .025]],
        g.kit.secondary, head, "sunglasses-arm");
    }
    solid(new THREE.BoxGeometry(.08,.022,.025),g.kit.secondary,[0,2.15,.34],null,head,"sunglasses-bridge");
  }
}
export function createRiderPortrait(g) {
  const root=new THREE.Group();
  root.name="rider-"+g.id;
  root.userData={riderId:g.id,genomeVersion:"v3-study",technique:"low-poly",geometryVersion:"headshot-3"};
  addTorso(g,root);
  const head = new THREE.Group();
  head.name="head-and-gear";
  addFace(g,head);
  if(g.gear==="cap") addCap(g,head);else addHelmet(g,head);
  // Leave the neck base as the pivot for profile motion tests with the same GLB.
  for (const mesh of head.children) mesh.position.y -= 1.43;
  head.position.y = 1.43;
  head.scale.y = g.faceLength;
  root.add(head);
  return root;
}
