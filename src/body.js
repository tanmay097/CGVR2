// =====================================================================
// body.js – builds the procedural human body, its layers and organs.
//
// CG CONCEPTS IN THIS FILE
//  • Hierarchical transformations: body → layer → system → organ → mesh.
//    Moving/scaling the parent (e.g. in AR) moves every child with it.
//  • PBR shading (MeshStandardMaterial = metalness/roughness model).
//  • Transparency & depth sorting for the skin + muscle layers.
//  • Custom GLSL fresnel glow on the selected organ.
//  • Billboarded labels (THREE.Sprite always faces the camera).
//  • Instanced rendering for the vertebrae (InstancedMesh).
//
// Everything is procedural (no downloads) and LOW-POLY so it runs at
// 60 fps on a mid-range phone. Units are metres: the body is ~1.8 m tall,
// standing on y = 0, facing +Z (towards the default camera).
// =====================================================================
import * as THREE from 'three';
import organData from './data/organs.json';
import glowSrc from './shaders/glow.glsl?raw';

// Split the single shader file into vertex + fragment stages
const [GLOW_VERT, GLOW_FRAG] = glowSrc.split('//#FRAGMENT');

// One shared glow material: all selected meshes use the same shader program.
const glowMaterial = new THREE.ShaderMaterial({
  vertexShader: GLOW_VERT,
  fragmentShader: GLOW_FRAG,
  uniforms: {
    uColor: { value: new THREE.Color('#2ee6d6') }, // teal glow
    uPower: { value: 2.0 },
    uIntensity: { value: 1.6 },
    uInflate: { value: 0.004 },
    uTime: { value: 0 },
  },
  transparent: true,
  blending: THREE.AdditiveBlending, // light ADDS to what's behind it
  depthWrite: false,                // glow must not hide anything
});

// ---------------------------------------------------------------------
// Billboard label (CG concept: billboarding)
// A Sprite is a quad whose rotation is replaced every frame by the
// inverse of the camera rotation, so it always faces the viewer.
// We draw the text into a <canvas> and use it as a texture.
// ---------------------------------------------------------------------
export function createLabel(text, { width = 0.16, bg = 'rgba(0,128,128,0.88)', fg = '#fff' } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(6, 6, 500, 116, 58);
  ctx.fill();
  ctx.fillStyle = fg;
  ctx.font = '600 60px system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 256, 68);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({
    map: tex,
    depthTest: false, // labels stay readable even behind the skin
    transparent: true,
    fog: false,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(width, width / 4, 1);
  sprite.renderOrder = 10; // draw after everything else
  return sprite;
}

// Small helper: a PBR material for an organ
function organMat(color, opts = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.0, ...opts });
}

// A canvas texture with stripes – looks like muscle fibres
function makeStripeTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = '#b5352f';
  g.fillRect(0, 0, 64, 64);
  for (let x = 0; x < 64; x += 4) {
    g.fillStyle = x % 8 ? '#9c2a26' : '#cf4a40';
    g.fillRect(x, 0, 2, 64);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(6, 2);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class Body {
  constructor() {
    // ROOT of the hierarchy. In AR we only transform THIS group.
    this.group = new THREE.Group();
    this.group.name = 'body';

    // Layer groups (2nd level of the hierarchy). Toggling .visible on a
    // parent hides all its descendants – that's the layer system.
    this.layers = {
      skin: new THREE.Group(),
      muscles: new THREE.Group(),
      skeleton: new THREE.Group(),
      organs: new THREE.Group(),
    };
    for (const [name, g] of Object.entries(this.layers)) {
      g.name = name;
      this.group.add(g);
    }

    this.organs = {};      // id -> { group, meshes, data, home, dir, label }
    this.selectables = []; // meshes that the raycaster tests
    this.selectedId = null;
    this.glowMeshes = [];

    // Exploded view state: t = 0 (assembled) … 1 (exploded)
    this.explodeT = 0;
    this.explodeGoal = 0;

    this._buildSkin();
    this._buildMuscles();
    this._buildSkeleton();
    this._buildOrgans();

    this.layers.muscles.visible = false;
    this.layers.skeleton.visible = false;
  }

  // ------------------------------------------------------------------
  // SKIN LAYER – translucent shell made of capsules and spheres.
  // TRANSPARENCY & DEPTH SORTING:
  //  - transparent objects are drawn AFTER opaque ones, sorted back→front
  //  - depthWrite:false so the skin never blocks organs behind it
  //  - renderOrder forces skin to be drawn last (after muscles)
  //  - FrontSide only, so we don't blend the inside faces twice
  // ------------------------------------------------------------------
  _buildSkin() {
    const mat = new THREE.MeshStandardMaterial({
      color: '#f3c7a9',
      roughness: 0.45,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
    });
    this._buildShell(this.layers.skin, mat, 1.0, 2);
  }

  // MUSCLE LAYER – a slightly smaller shell with a striped texture
  _buildMuscles() {
    const mat = new THREE.MeshStandardMaterial({
      map: makeStripeTexture(),
      roughness: 0.7,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
    });
    this._buildShell(this.layers.muscles, mat, 0.9, 1);
  }

  // Builds a body-shaped shell; k shrinks it (muscles sit inside the skin)
  _buildShell(parent, mat, k, renderOrder) {
    const add = (geo, x, y, z, sx = 1, sy = 1, sz = 1, rz = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.scale.set(sx, sy, sz);
      m.rotation.z = rz;
      m.renderOrder = renderOrder;
      parent.add(m);
      return m;
    };
    // CapsuleGeometry(radius, height, capSegments, radialSegments) – low poly
    add(new THREE.SphereGeometry(0.11 * k, 16, 12), 0, 1.65, 0, 0.85, 1, 0.95);                  // head
    add(new THREE.CylinderGeometry(0.045 * k, 0.05 * k, 0.1, 10), 0, 1.52, 0);                  // neck
    add(new THREE.CapsuleGeometry(0.15 * k, 0.45, 4, 16), 0, 1.16, 0, 1.15, 1, 0.65);          // torso
    for (const s of [-1, 1]) {
      add(new THREE.CapsuleGeometry(0.04 * k, 0.55, 3, 8), s * 0.235, 1.15, 0, 1, 1, 1, s * 0.08); // arm
      add(new THREE.CapsuleGeometry(0.065 * k, 0.72, 3, 10), s * 0.09, 0.43, 0);                    // leg
    }
  }

  // ------------------------------------------------------------------
  // SKELETON – one selectable "organ" made of many bones
  // ------------------------------------------------------------------
  _buildSkeleton() {
    const bone = organMat('#f1ead8', { roughness: 0.75 });
    const g = new THREE.Group(); // organ group for "skeleton"
    const meshes = [];
    const add = (geo, x, y, z) => {
      const m = new THREE.Mesh(geo, bone);
      m.position.set(x, y, z);
      g.add(m);
      meshes.push(m);
      return m;
    };

    // Skull: only the back half of a sphere, so the brain stays visible
    // (SphereGeometry phiStart = π, phiLength = π  → the z < 0 half)
    const skull = add(new THREE.SphereGeometry(0.098, 16, 10, Math.PI, Math.PI), 0, 1.66, 0);
    skull.material = bone.clone();
    skull.material.side = THREE.DoubleSide;
    skull.scale.set(0.9, 1, 1);
    add(new THREE.BoxGeometry(0.08, 0.03, 0.06), 0, 1.56, 0.04); // jaw

    // Spine: 24 vertebrae drawn with ONE draw call (InstancedMesh)
    const vert = new THREE.InstancedMesh(new THREE.BoxGeometry(0.032, 0.018, 0.03), bone, 24);
    const m4 = new THREE.Matrix4();
    for (let i = 0; i < 24; i++) {
      const y = 0.9 + i * 0.027;
      m4.makeTranslation(0, y, -0.07 + Math.sin(i / 23 * Math.PI) * 0.015);
      vert.setMatrixAt(i, m4);
    }
    g.add(vert);
    meshes.push(vert);

    // Ribs: 10 open rings. Euler XYZ applies Z first: spin the arc so the
    // gap is at the front (+Z), then rotate X by 90° to lie flat.
    const ribs = new THREE.Group();
    ribs.scale.set(1.05, 1, 0.62);
    const gap = 0.7;
    for (let i = 0; i < 10; i++) {
      const r = 0.105 + Math.sin((i + 2) / 12 * Math.PI) * 0.045;
      const rib = new THREE.Mesh(new THREE.TorusGeometry(r, 0.0055, 4, 18, Math.PI * 2 - gap), bone);
      rib.rotation.set(Math.PI / 2, 0, Math.PI / 2 + gap / 2);
      rib.position.y = 1.43 - i * 0.033;
      ribs.add(rib);
      meshes.push(rib);
    }
    g.add(ribs);
    add(new THREE.BoxGeometry(0.025, 0.16, 0.01), 0, 1.33, 0.095); // sternum

    // Pelvis: a flattened torus
    const pelvis = add(new THREE.TorusGeometry(0.085, 0.022, 6, 16), 0, 0.88, -0.01);
    pelvis.rotation.x = Math.PI / 2;
    pelvis.scale.set(1.15, 0.7, 1);

    // Limb bones (cylinders between two points)
    const limb = (a, b, r) => {
      const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b);
      const len = A.distanceTo(B);
      const m = add(new THREE.CylinderGeometry(r, r * 0.85, len, 6), 0, 0, 0);
      m.position.copy(A).add(B).multiplyScalar(0.5);
      // rotate the cylinder's +Y axis onto the bone direction
      m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), B.clone().sub(A).normalize());
    };
    for (const s of [-1, 1]) {
      limb([s * 0.02, 1.47, 0.03], [s * 0.18, 1.45, 0.0], 0.008);       // clavicle
      limb([s * 0.21, 1.44, 0], [s * 0.235, 1.15, 0], 0.014);          // humerus
      limb([s * 0.235, 1.15, 0], [s * 0.26, 0.87, 0], 0.011);          // forearm
      add(new THREE.BoxGeometry(0.035, 0.07, 0.015), s * 0.265, 0.82, 0); // hand
      limb([s * 0.08, 0.86, 0], [s * 0.09, 0.46, 0], 0.018);           // femur
      limb([s * 0.09, 0.45, 0], [s * 0.09, 0.05, 0], 0.014);           // tibia
      add(new THREE.BoxGeometry(0.05, 0.02, 0.1), s * 0.09, 0.02, 0.03); // foot
    }

    this.layers.skeleton.add(g);
    this._registerOrgan('skeleton', g, meshes, new THREE.Vector3(0.2, 1.62, 0));
  }

  // ------------------------------------------------------------------
  // ORGANS – grouped by body system (3rd level of the hierarchy)
  // ------------------------------------------------------------------
  _buildOrgans() {
    const systems = {};
    const sys = (name) => {
      if (!systems[name]) {
        systems[name] = new THREE.Group();
        systems[name].name = name;
        this.layers.organs.add(systems[name]);
      }
      return systems[name];
    };
    const C = (id) => organData[id].color;

    // ---- Brain: sphere with procedural "folds" (vertex displacement)
    {
      const geo = new THREE.SphereGeometry(0.085, 32, 24);
      const p = geo.attributes.position, v = new THREE.Vector3();
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i);
        const n = v.clone().normalize();
        const bump = 1 + 0.035 * Math.sin(n.x * 22) * Math.sin(n.y * 19) * Math.sin(n.z * 24);
        // Central groove between the two hemispheres
        const groove = 1 - 0.12 * Math.exp(-(n.x * n.x) * 300) * Math.max(n.y, 0);
        v.multiplyScalar(bump * groove);
        p.setXYZ(i, v.x, v.y, v.z);
      }
      geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, organMat(C('brain'), { roughness: 0.65 }));
      m.scale.set(0.95, 0.8, 1.15);
      this._makeOrgan('brain', sys('nervous'), [m], [0, 1.675, 0], [0.16, 0.06, 0]);
    }

    // ---- Heart: a squashed, tilted sphere + two vessels on top
    {
      const g = new THREE.Group(); // "beat" pivot – we scale this
      const mat = organMat(C('heart'), { roughness: 0.4 });
      const body = new THREE.Mesh(new THREE.SphereGeometry(0.05, 20, 16), mat);
      body.scale.set(1, 1.2, 0.9);
      body.rotation.z = 0.45;
      const aorta = new THREE.Mesh(new THREE.TorusGeometry(0.022, 0.009, 6, 12, Math.PI), mat);
      aorta.position.set(0.0, 0.05, 0);
      const vena = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.05, 6), organMat('#4a5fc1'));
      vena.position.set(-0.03, 0.05, 0);
      g.add(body, aorta, vena);
      this.heartBeat = g;
      this._makeOrgan('heart', sys('circulatory'), [body, aorta, vena], [0.025, 1.27, 0.04], [-0.17, 0.0, 0.05], g);
    }

    // ---- Lungs: two tall ellipsoids; the left one is smaller (heart notch)
    {
      const g = new THREE.Group(); // "breathe" pivot
      const mat = organMat(C('lungs'), { roughness: 0.8 });
      const L = new THREE.Mesh(new THREE.SphereGeometry(0.075, 18, 14), mat);
      L.position.set(-0.085, 0, 0);
      L.scale.set(0.75, 1.45, 0.85);
      const R = new THREE.Mesh(new THREE.SphereGeometry(0.07, 18, 14), mat);
      R.position.set(0.09, 0.005, -0.01);
      R.scale.set(0.7, 1.4, 0.85);
      const trachea = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.09, 8), organMat('#e9c4c4'));
      trachea.position.set(0, 0.13, 0);
      g.add(L, R, trachea);
      this.lungBreath = g;
      this._makeOrgan('lungs', sys('respiratory'), [L, R, trachea], [0, 1.29, 0], [0.19, 0.08, 0], g);
    }

    // ---- Liver: big wedge on the person's RIGHT side (= −X, body faces +Z)
    {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.07, 18, 12), organMat(C('liver'), { roughness: 0.35 }));
      m.scale.set(1.5, 0.6, 0.9);
      m.rotation.z = -0.25;
      this._makeOrgan('liver', sys('digestive'), [m], [-0.05, 1.115, 0.03], [-0.19, 0, 0.05]);
    }

    // ---- Stomach: a J-shaped tube along a spline
    {
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-0.01, 0.06, 0),
        new THREE.Vector3(0.03, 0.04, 0),
        new THREE.Vector3(0.04, -0.01, 0),
        new THREE.Vector3(0.0, -0.04, 0.01),
        new THREE.Vector3(-0.05, -0.025, 0.01),
      ]);
      const m = new THREE.Mesh(new THREE.TubeGeometry(curve, 24, 0.028, 10), organMat(C('stomach')));
      this._makeOrgan('stomach', sys('digestive'), [m], [0.06, 1.085, 0.04], [0.18, 0.02, 0.05]);
    }

    // ---- Kidneys: two bean-ish ellipsoids at the back
    {
      const mat = organMat(C('kidneys'), { roughness: 0.4 });
      const a = new THREE.Mesh(new THREE.SphereGeometry(0.035, 14, 10), mat);
      a.scale.set(0.65, 1.1, 0.55);
      a.position.x = -0.075;
      const b = a.clone();
      b.position.x = 0.075;
      this._makeOrgan('kidneys', sys('urinary'), [a, b], [0, 1.02, -0.06], [0.19, -0.03, 0]);
    }

    // ---- Intestines: small intestine = random winding tube,
    //      large intestine = an upside-down "U" frame around it
    {
      const pts = [];
      for (let i = 0; i < 26; i++) {
        const a = i * 1.9;
        const r = 0.035 + (i % 3) * 0.012;
        pts.push(new THREE.Vector3(Math.cos(a) * r * 1.4, 0.04 - i * 0.0032, 0.012 + Math.sin(a) * r * 0.5));
      }
      const small = new THREE.Mesh(
        new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 160, 0.011, 6),
        organMat(C('intestines'))
      );
      const largePath = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-0.09, -0.06, 0), new THREE.Vector3(-0.1, 0.06, 0),
        new THREE.Vector3(0, 0.075, 0.01), new THREE.Vector3(0.1, 0.06, 0),
        new THREE.Vector3(0.09, -0.06, 0), new THREE.Vector3(0.02, -0.08, -0.01),
      ]);
      const large = new THREE.Mesh(new THREE.TubeGeometry(largePath, 60, 0.018, 8), organMat('#c98d74'));
      this._makeOrgan('intestines', sys('digestive'), [small, large], [0, 0.94, 0.035], [0.0, -0.12, 0.08]);
    }

    // Each organ explodes along the vector from the torso centre to itself
    const centre = new THREE.Vector3(0, 1.15, 0);
    for (const id of Object.keys(this.organs)) {
      const o = this.organs[id];
      if (id === 'skeleton') continue;
      o.dir = o.home.clone().sub(centre);
      if (o.dir.lengthSq() < 1e-4) o.dir.set(0, 0, 1);
      o.dir.normalize();
      if (id === 'kidneys') o.dir.set(0, -0.2, -1).normalize();
      if (id === 'lungs') o.dir.set(0, 0.6, 0.8).normalize();
    }
  }

  // Creates the organ group, adds meshes and a label, registers it
  _makeOrgan(id, systemGroup, meshes, pos, labelOffset, pivot = null) {
    const g = new THREE.Group();
    g.name = id;
    g.position.set(...pos);
    if (pivot) g.add(pivot);
    else meshes.forEach((m) => g.add(m));
    systemGroup.add(g);
    this._registerOrgan(id, g, meshes, new THREE.Vector3(...labelOffset));
  }

  _registerOrgan(id, group, meshes, labelOffset) {
    const label = createLabel(organData[id].name);
    label.position.copy(labelOffset);
    group.add(label);
    meshes.forEach((m) => {
      m.userData.organId = id; // the raycaster reads this back
      this.selectables.push(m);
    });
    this.organs[id] = {
      id, group, meshes, label,
      data: organData[id],
      home: group.position.clone(),
      dir: new THREE.Vector3(),
    };
  }

  // ------------------------------------------------------------------
  // PUBLIC API
  // ------------------------------------------------------------------
  setLayerVisible(name, visible) {
    this.layers[name].visible = visible;
    if (!visible && this.selectedId && this._organLayer(this.selectedId) === name) this.clearSelection();
  }

  _organLayer(id) {
    return id === 'skeleton' ? 'skeleton' : 'organs';
  }

  toggleExplode() {
    this.explodeGoal = this.explodeGoal ? 0 : 1;
    return this.explodeGoal === 1;
  }

  setLabelsVisible(v) {
    Object.values(this.organs).forEach((o) => (o.label.visible = v));
  }

  // Organs that can currently be seen (used by the quiz)
  visibleOrganIds() {
    return Object.keys(this.organs).filter((id) => this.layers[this._organLayer(id)].visible);
  }

  // Walk up the parent chain to find which organ a mesh belongs to,
  // and make sure no ancestor is hidden (raycaster ignores .visible!)
  organFromObject(obj) {
    let id = null;
    for (let o = obj; o; o = o.parent) {
      if (!o.visible) return null;
      if (!id && o.userData.organId) id = o.userData.organId;
    }
    return id;
  }

  // Selection = add a fresnel glow shell as a CHILD of each organ mesh.
  // Being a child means it inherits the heartbeat/breathing scale for free.
  select(id) {
    this.clearSelection();
    const organ = this.organs[id];
    if (!organ) return;
    this.selectedId = id;
    for (const m of organ.meshes) {
      const glow = m.isInstancedMesh
        ? new THREE.InstancedMesh(m.geometry, glowMaterial, m.count)
        : new THREE.Mesh(m.geometry, glowMaterial);
      if (m.isInstancedMesh) glow.instanceMatrix = m.instanceMatrix;
      glow.renderOrder = 5;
      glow.raycast = () => {}; // glow is not clickable
      m.add(glow);
      this.glowMeshes.push(glow);
    }
  }

  clearSelection() {
    this.glowMeshes.forEach((g) => g.parent && g.parent.remove(g));
    this.glowMeshes = [];
    this.selectedId = null;
  }

  // Called every frame
  update(dt, t) {
    glowMaterial.uniforms.uTime.value = t;

    // Heartbeat ≈ 72 bpm = 1.2 beats per second. Two gaussian bumps
    // give a "lub-dub" double pulse each beat.
    const ph = (t * 1.2) % 1;
    const pulse = Math.exp(-120 * (ph - 0.1) ** 2) + 0.55 * Math.exp(-120 * (ph - 0.32) ** 2);
    this.heartBeat.scale.setScalar(1 + 0.09 * pulse);

    // Breathing ≈ 15 breaths/min = 0.25 Hz, smooth cosine
    const b = 0.5 - 0.5 * Math.cos(t * Math.PI * 2 * 0.25);
    this.lungBreath.scale.set(1 + 0.05 * b, 1 + 0.08 * b, 1 + 0.06 * b);

    // Exploded view: ease t towards the goal (exponential smoothing),
    // then position = home + dir * distance * smoothstep(t)
    this.explodeT += (this.explodeGoal - this.explodeT) * Math.min(1, dt * 3.5);
    const e = this.explodeT * this.explodeT * (3 - 2 * this.explodeT);
    for (const o of Object.values(this.organs)) {
      if (o.id === 'skeleton') continue;
      o.group.position.copy(o.home).addScaledVector(o.dir, 0.28 * e);
    }
    // Skin/muscles fade out while exploded so organs are not "outside" the body
    this.layers.skin.children.forEach((m) => (m.material.opacity = 0.22 * (1 - e)));
  }
}
