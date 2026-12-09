// =====================================================================
// vrTour.js – guided VR "Body Tour": a giant body (5× scale) and a camera
// that flies from one body part to the next, with clear labels and a
// floating info card at every stop.
//
// CG CONCEPTS IN THIS FILE
//  • Keyframed camera animation: the rig interpolates between viewpoints
//    (position LERP + rotation SLERP with ease-in-out timing).
//  • Viewpoint computation: each stop's camera position = organ centre +
//    view direction × distance, orientation from Matrix4.lookAt.
//  • Local → world transforms: organ centres are stored in body-local space
//    and converted with body.group.localToWorld() after scaling.
//  • Billboard labels (sprites) for every organ and its sub-parts.
//  • Canvas-generated textures for the info card (text rendered to a texture).
// =====================================================================
import * as THREE from 'three';
import organData from './data/organs.json';
import { createLabel } from './body.js';

export const TOUR_POS = new THREE.Vector3(0, 0, 400); // far from the vessel/heart scenes
const SCALE = 5;          // 1.8 m body → 9 m giant
const FLY_TIME = 2.2;     // seconds to fly between stops
const AUTO_TIME = 15;     // seconds per stop in auto mode
const FULL_CENTRE = new THREE.Vector3(0, 0.95, 0); // body-local centre of the whole body

// Camera viewpoint per organ: distance (m, world) and view direction
// (body-local; +Z = in front of the body, −Z = behind it).
const VIEWS = {
  brain:      { dist: 2.4, dir: [0.35, 0.25, 1] },
  lungs:      { dist: 3.4, dir: [0.25, 0.1, 1] },
  heart:      { dist: 2.1, dir: [0.3, 0.1, 1] },
  liver:      { dist: 2.4, dir: [-0.45, 0.15, 1] },
  stomach:    { dist: 2.2, dir: [0.45, 0.15, 1] },
  kidneys:    { dist: 2.6, dir: [0.3, 0.15, -1] },  // kidneys sit at the back
  intestines: { dist: 2.6, dir: [0.2, 0.3, 1] },
  skeleton:   { dist: 11, dir: [0.2, 0.08, 1], centre: new THREE.Vector3(0, 0.9, 0) },
};

// Sub-part labels (body-local positions, label width in body units)
const PARTS = {
  brain: [['Cerebrum', 0, 1.75, 0.05], ['Cerebellum', 0.06, 1.62, -0.08], ['Brain stem', -0.05, 1.58, -0.02]],
  lungs: [['Right lung', -0.11, 1.33, 0.07], ['Left lung', 0.12, 1.33, 0.07], ['Trachea', 0, 1.44, 0.03], ['Diaphragm', 0, 1.17, 0.07]],
  heart: [['Aorta', 0.06, 1.345, 0.06], ['Vena cava', -0.04, 1.345, 0.06], ['Right ventricle', -0.025, 1.235, 0.1], ['Left ventricle', 0.07, 1.235, 0.1]],
  liver: [['Right lobe', -0.11, 1.15, 0.08], ['Left lobe', 0.0, 1.16, 0.08], ['Gallbladder', -0.06, 1.07, 0.09]],
  stomach: [['Oesophagus', 0.04, 1.17, 0.06], ['Body of stomach', 0.12, 1.08, 0.09], ['Pylorus', 0.0, 1.04, 0.09]],
  kidneys: [['Left kidney', 0.09, 1.0, -0.11], ['Right kidney', -0.09, 1.0, -0.11], ['Adrenal gland', 0.075, 1.075, -0.1], ['Ureter', -0.07, 0.94, -0.1]],
  intestines: [['Small intestine', 0.0, 0.915, 0.085], ['Large intestine (colon)', -0.12, 1.0, 0.07], ['Appendix', -0.1, 0.865, 0.07], ['Rectum', 0.03, 0.85, 0.05]],
  skeleton: [['Skull', -0.2, 1.68, 0.05], ['Clavicle', 0.13, 1.5, 0.06], ['Ribs', 0.17, 1.37, 0.06], ['Spine', -0.13, 1.15, -0.05],
    ['Humerus', 0.42, 1.22, 0], ['Radius & ulna', -0.42, 0.98, 0], ['Pelvis', 0.15, 0.9, 0.05], ['Femur', 0.17, 0.66, 0], ['Tibia', 0.16, 0.26, 0]],
};

const INTRO = {
  title: 'The Human Body', chip: 'Guided tour · start',
  text: 'Welcome to the body tour! We will visit each major body part. At every stop it glows, its parts are labelled, and this card explains what it does.',
  facts: ['Press ▶ Next (or look at it for 1.5 s) to move on.', 'Point at or click any organ to jump straight to it.', 'Auto mode moves on every 15 seconds.'],
};
const OUTRO = {
  title: 'Into the Bloodstream', chip: 'Guided tour · finish',
  text: 'Now shrink to the size of a blood cell and travel through a vein in the arm, along with the red blood cells, all the way into the beating heart.',
  facts: ['Blood makes a full lap of the body in about 1 minute.', 'Red blood cells carry oxygen using haemoglobin.', 'Press ▶ Next to begin the journey.'],
};

export class BodyTour {
  constructor({ scene, rig, body }) {
    Object.assign(this, { scene, rig, body });

    // Stops: intro → each organ → skeleton → outro
    const order = ['brain', 'lungs', 'heart', 'liver', 'stomach', 'kidneys', 'intestines', 'skeleton'];
    this.stops = [
      { ...INTRO, id: null, view: { dist: 13, dir: [0.15, 0.08, 1], centre: FULL_CENTRE }, layers: { skin: true, organs: true } },
      ...order.map((id) => ({
        id,
        title: organData[id].name,
        chip: organData[id].system,
        text: organData[id].function,
        facts: organData[id].facts,
        view: VIEWS[id],
        layers: id === 'skeleton' ? { skeleton: true } : { organs: true },
      })),
      { ...OUTRO, id: null, view: { dist: 3.2, dir: [-0.6, 0.1, 1], centre: new THREE.Vector3(-0.24, 1.0, 0) }, layers: { skin: true, organs: true } },
    ];

    // Environment for the tour: its own lights, floor and grid
    this.group = new THREE.Group();
    this.group.position.copy(TOUR_POS);
    this.group.visible = false;
    this.group.add(new THREE.HemisphereLight(0xffffff, 0x2a5560, 1.5));
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(6, 12, 10);
    const target = new THREE.Object3D();
    this.group.add(sun, target);
    sun.target = target; // light points at the body, not at the world origin
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(7, 48).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: '#16424c', roughness: 0.9 })
    );
    const grid = new THREE.PolarGridHelper(7, 12, 6, 48, '#2ee6d6', '#1f6f73');
    grid.position.y = 0.01;
    this.group.add(floor, grid);
    scene.add(this.group);

    this._buildPartLabels();
    this._buildCard();

    this.index = 0;
    this.auto = true;
    this.timer = 0;
    this.fly = null;
  }

  // Sub-part labels live inside the body hierarchy (body-local coordinates)
  _buildPartLabels() {
    this.partGroups = {};
    this.partsRoot = new THREE.Group();
    this.partsRoot.visible = false;
    this.body.group.add(this.partsRoot);
    for (const [id, parts] of Object.entries(PARTS)) {
      const g = new THREE.Group();
      g.visible = false;
      const w = id === 'skeleton' ? 0.22 : 0.075;
      for (const [text, x, y, z] of parts) {
        const l = createLabel(text, { width: w, bg: 'rgba(255,255,255,0.95)', fg: '#0a6e6a' });
        l.position.set(x, y, z);
        g.add(l);
      }
      this.partsRoot.add(g);
      this.partGroups[id] = g;
    }
  }

  // Info card: a canvas texture on a plane attached to the rig (always in view)
  _buildCard() {
    this.cardCanvas = document.createElement('canvas');
    this.cardCanvas.width = 1024;
    this.cardCanvas.height = 720;
    this.cardTex = new THREE.CanvasTexture(this.cardCanvas);
    this.cardTex.colorSpace = THREE.SRGBColorSpace;
    this.cardTex.anisotropy = 4;
    this.card = new THREE.Mesh(
      new THREE.PlaneGeometry(1.4, 0.984),
      new THREE.MeshBasicMaterial({ map: this.cardTex, transparent: true, fog: false, depthTest: false })
    );
    this.card.renderOrder = 20;
    this.card.visible = false;
    this.rig.add(this.card);
  }

  _drawCard() {
    const s = this.stops[this.index];
    const g = this.cardCanvas.getContext('2d');
    const W = 1024, H = 720;
    g.clearRect(0, 0, W, H);
    g.fillStyle = 'rgba(255,255,255,0.96)';
    g.beginPath(); g.roundRect(8, 8, W - 16, H - 16, 40); g.fill();
    g.fillStyle = '#0f8f8a';
    g.beginPath(); g.roundRect(8, 8, W - 16, 150, [40, 40, 0, 0]); g.fill();

    g.fillStyle = '#bff3ef';
    g.font = '700 30px system-ui, sans-serif';
    g.fillText(s.chip.toUpperCase(), 48, 62);
    g.fillStyle = '#ffffff';
    g.font = '800 68px system-ui, sans-serif';
    g.fillText(s.title, 48, 135);
    g.font = '600 30px system-ui, sans-serif';
    g.textAlign = 'right';
    g.fillText(`${this.index + 1} / ${this.stops.length}`, W - 48, 62);
    g.textAlign = 'left';

    // Word-wrapped body text
    const wrap = (text, x, y, maxW, lh) => {
      let line = '';
      for (const word of text.split(' ')) {
        const test = line ? line + ' ' + word : word;
        if (g.measureText(test).width > maxW && line) { g.fillText(line, x, y); y += lh; line = word; }
        else line = test;
      }
      g.fillText(line, x, y);
      return y + lh;
    };
    g.fillStyle = '#16323a';
    g.font = '500 38px system-ui, sans-serif';
    let y = wrap(s.text, 48, 215, W - 96, 48);
    y += 14;
    g.fillStyle = '#5d7880';
    g.font = '800 26px system-ui, sans-serif';
    g.fillText('QUICK FACTS', 48, y);
    y += 44;
    g.font = '500 35px system-ui, sans-serif';
    for (const f of s.facts) {
      g.fillStyle = '#0f8f8a';
      g.fillText('●', 48, y);
      g.fillStyle = '#16323a';
      y = wrap(f, 88, y, W - 140, 44) + 6;
    }

    // Auto-advance progress bar
    if (this.auto) {
      g.fillStyle = '#e3f5f4';
      g.fillRect(48, H - 44, W - 96, 10);
      g.fillStyle = '#2ee6d6';
      g.fillRect(48, H - 44, (W - 96) * Math.min(1, this.timer / AUTO_TIME), 10);
    }
    this.cardTex.needsUpdate = true;
  }

  // ------------------------------------------------------------------
  enter(preview, index = 0) {
    const b = this.body;
    this.saved = {
      pos: b.group.position.clone(), rot: b.group.rotation.clone(), scale: b.group.scale.clone(),
      layers: Object.fromEntries(Object.entries(b.layers).map(([k, g]) => [k, g.visible])),
      labels: b.organs.brain.label.visible,
      explode: b.explodeGoal,
    };
    // Giant body standing on the tour floor
    b.group.position.copy(TOUR_POS);
    b.group.rotation.set(0, 0, 0);
    b.group.scale.setScalar(SCALE);
    b.group.visible = true;
    b.explodeGoal = 0;
    b.explodeT = 0;
    b.setLabelsVisible(true);
    b.group.updateMatrixWorld(true);

    this.group.visible = true;
    this.partsRoot.visible = true;
    this.card.visible = true;
    // Card to the right of the view; smaller in the narrow desktop preview
    this.card.position.set(preview ? 0.68 : 0.95, preview ? 0.12 : 0.05, -2.3);
    this.card.rotation.y = preview ? -0.25 : -0.38;
    this.card.scale.setScalar(preview ? 0.74 : 1);
    this.scene.background = new THREE.Color('#0b2530');
    this.scene.fog = null;
    this.active = true;
    this.goTo(index, true);
  }

  leave() {
    if (!this.active) return;
    this.active = false;
    const b = this.body;
    this._setFocus(null);
    b.group.position.copy(this.saved.pos);
    b.group.rotation.copy(this.saved.rot);
    b.group.scale.copy(this.saved.scale);
    for (const [k, v] of Object.entries(this.saved.layers)) b.setLayerVisible(k, v);
    b.setLabelsVisible(this.saved.labels);
    b.explodeGoal = this.saved.explode;
    this.group.visible = false;
    this.partsRoot.visible = false;
    this.card.visible = false;
  }

  // Highlight one organ: glow + its sub-part labels. All OTHER organs are
  // "ghosted" (swapped to a transparent copy of their material) and their
  // labels hidden, so the focused organ is unmistakable.
  _setFocus(id) {
    const b = this.body;
    if (this.focusLabel) this.focusLabel.scale.copy(this.focusLabelScale);
    this.focusLabel = null;
    Object.values(this.partGroups).forEach((g) => (g.visible = false));
    b.clearSelection();
    for (const o of Object.values(b.organs)) {
      const ghost = !!id && o.id !== id && o.id !== 'skeleton';
      o.meshes.forEach((m) => this._ghost(m, ghost));
      o.label.visible = !ghost;
    }
    if (!id) return;
    b.select(id);
    this.focusLabel = b.organs[id].label;
    this.focusLabelScale = this.focusLabel.scale.clone();
    this.focusLabel.scale.multiplyScalar(id === 'skeleton' ? 1.6 : 0.6); // far view → bigger, close-up → smaller
    if (this.partGroups[id]) this.partGroups[id].visible = true;
  }

  _ghost(mesh, on) {
    if (on && !mesh.userData.realMat) {
      mesh.userData.realMat = mesh.material;
      this.ghostMats ||= new Map();
      if (!this.ghostMats.has(mesh.material)) {
        const g = mesh.material.clone();
        Object.assign(g, { transparent: true, opacity: 0.14, depthWrite: false });
        this.ghostMats.set(mesh.material, g);
      }
      mesh.material = this.ghostMats.get(mesh.material);
    } else if (!on && mesh.userData.realMat) {
      mesh.material = mesh.userData.realMat;
      delete mesh.userData.realMat;
    }
  }

  goTo(i, snap = false) {
    this.index = THREE.MathUtils.clamp(i, 0, this.stops.length - 1);
    const s = this.stops[this.index];
    const b = this.body;
    for (const k of Object.keys(b.layers)) b.setLayerVisible(k, !!s.layers[k]);
    this._setFocus(s.id);
    this.timer = 0;
    this._drawCard();

    // Camera viewpoint: centre (local → world) + direction × distance
    const centreLocal = s.view.centre ? s.view.centre.clone() : b.organs[s.id].home.clone();
    const centre = b.group.localToWorld(centreLocal);
    const dir = new THREE.Vector3(...s.view.dir).normalize();
    const camPos = centre.clone().addScaledVector(dir, s.view.dist);
    // Aim slightly to the right of the organ so the card doesn't cover it
    const right = new THREE.Vector3(0, 1, 0).cross(dir).normalize(); // camera's right
    const aim = centre.clone().addScaledVector(right, s.view.dist * 0.18);
    const q = new THREE.Quaternion().setFromRotationMatrix(
      new THREE.Matrix4().lookAt(camPos, aim, new THREE.Vector3(0, 1, 0))
    );
    if (snap) {
      this.rig.position.copy(camPos);
      this.rig.quaternion.copy(q);
      this.fly = null;
    } else {
      this.fly = { p0: this.rig.position.clone(), q0: this.rig.quaternion.clone(), p1: camPos, q1: q, t: 0 };
    }
  }

  next() {
    if (this.index >= this.stops.length - 1) return false; // tour finished
    this.goTo(this.index + 1);
    return true;
  }

  prev() { this.goTo(this.index - 1); }

  toggleAuto() {
    this.auto = !this.auto;
    this.timer = 0;
    this._drawCard();
  }

  // Click/point at an organ → jump to its stop
  pick(raycaster) {
    const hits = raycaster.intersectObjects(this.body.selectables, false);
    for (const h of hits) {
      const id = this.body.organFromObject(h.object);
      if (id) {
        const i = this.stops.findIndex((s) => s.id === id);
        if (i >= 0 && i !== this.index) this.goTo(i);
        return true;
      }
    }
    return false;
  }

  // Returns 'journey' when auto mode reaches the end
  update(dt, t, paused) {
    this.body.update(dt, t); // heartbeat, breathing, glow pulse

    // Keyframed flight: LERP position, SLERP rotation, smoothstep easing
    if (this.fly) {
      const f = this.fly;
      f.t = Math.min(1, f.t + dt / FLY_TIME);
      const e = f.t * f.t * (3 - 2 * f.t);
      this.rig.position.lerpVectors(f.p0, f.p1, e);
      this.rig.quaternion.slerpQuaternions(f.q0, f.q1, e);
      if (f.t >= 1) this.fly = null;
    }

    if (this.auto && !this.fly && !paused) {
      const before = Math.floor(this.timer * 4);
      this.timer += dt;
      if (Math.floor(this.timer * 4) !== before) this._drawCard(); // redraw bar 4×/s
      if (this.timer >= AUTO_TIME && !this.next()) return 'journey';
    }
    return null;
  }
}
