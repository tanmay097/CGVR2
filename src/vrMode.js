// =====================================================================
// vrMode.js – "Inside the body" journey for immersive-vr (headset or
// Cardboard), plus a desktop preview for testing without a headset.
//
// CG CONCEPTS IN THIS FILE
//  • Camera path animation along a spline (CatmullRomCurve3): the camera
//    RIG is moved along the curve; the headset adds head rotation on top.
//  • TubeGeometry swept along the same spline = the blood vessel, rendered
//    from the INSIDE (side: BackSide).
//  • Instanced rendering: 500 red blood cells in ONE draw call (InstancedMesh).
//  • Fog (exponential) to hide the far end of the tube and add depth.
//  • Point light inside the heart that pulses with the heartbeat.
//  • Hierarchical valve leaflets that rotate about hinge pivots.
//  • Interaction: controller ray OR gaze-dwell (Cardboard) on 3D buttons.
//
// STAGES:  'tour' (guided body tour, vrTour.js) → 'vessel' → 'heart'
// =====================================================================
import * as THREE from 'three';
import { StereoEffect } from 'three/addons/effects/StereoEffect.js';
import { createLabel } from './body.js';
import { BodyTour } from './vrTour.js';

const CELL_COUNT = 500;
const VESSEL_RADIUS = 2.0;
const SPEEDS = [1, 2, 4];
const BASE_SPEED = 3.0;           // metres per second along the vessel
const HEART_POS = new THREE.Vector3(0, 0, -300); // heart room, far from the vessel
const DWELL_TIME = 1.5;           // seconds of gaze to "click"

export class VRMode {
  constructor({ renderer, scene, rig, camera, body, hide, onEnd }) {
    Object.assign(this, { renderer, scene, rig, camera, body, hide, onEnd });
    this.built = false;
    this.session = null;
  }

  static async isSupported() {
    if (!navigator.xr) return false;
    try { return await navigator.xr.isSessionSupported('immersive-vr'); } catch { return false; }
  }

  // ------------------------------------------------------------------
  // BUILD (lazy – only the first time VR is started)
  // ------------------------------------------------------------------
  _build() {
    this.root = new THREE.Group();
    this.root.visible = false;
    this.scene.add(this.root);

    // Dim red ambient light only for VR
    this.root.add(new THREE.HemisphereLight(0xff8877, 0x220000, 0.5));

    this._buildVessel();
    this._buildCells();
    this._buildHeart();
    this._buildButtons();
    this._buildCursorAndFade();
    this._buildControllers();
    this._setupDesktopPreviewInput();
    this.tour = new BodyTour({ scene: this.scene, rig: this.rig, body: this.body });
    this.built = true;
  }

  _buildVessel() {
    // The path: from the arm, winding towards the heart.
    // CatmullRom passes THROUGH every control point (good for camera paths).
    this.curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(80, 0, 0), new THREE.Vector3(70, 3, -6), new THREE.Vector3(58, -2, -10),
      new THREE.Vector3(46, 2, -4), new THREE.Vector3(36, 4, 6), new THREE.Vector3(26, 0, 10),
      new THREE.Vector3(16, -3, 4), new THREE.Vector3(8, 0, -4), new THREE.Vector3(0, 2, -8),
      new THREE.Vector3(-6, 0, -16),
    ]);
    this.length = this.curve.getLength();

    // Pre-sample evenly spaced points + Frenet frames (tangent/normal/binormal)
    // so per-frame lookups are just array reads (cheap on phones).
    this.samples = 1000;
    this.points = this.curve.getSpacedPoints(this.samples);
    this.frames = this.curve.computeFrenetFrames(this.samples, false);

    // Vessel wall texture: soft streaks so you can feel the motion
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    g.fillStyle = '#7a0f1c';
    g.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 40; i++) {
      g.strokeStyle = `rgba(${150 + Math.random() * 80},${20 + Math.random() * 30},40,0.5)`;
      g.lineWidth = 1 + Math.random() * 3;
      g.beginPath();
      const y = Math.random() * 128;
      g.moveTo(0, y);
      g.bezierCurveTo(40, y + 10 * Math.random(), 80, y - 10 * Math.random(), 128, y);
      g.stroke();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(60, 3);
    tex.colorSpace = THREE.SRGBColorSpace;

    // TubeGeometry sweeps a circle along the curve. 300 × 14 segments ≈ 4k verts.
    const tube = new THREE.TubeGeometry(this.curve, 300, VESSEL_RADIUS, 14, false);
    this.vessel = new THREE.Mesh(
      tube,
      new THREE.MeshStandardMaterial({
        map: tex, color: '#ffb0b0', roughness: 0.55, side: THREE.BackSide,
        emissive: '#2a0006',
      })
    );
    this.vesselGroup = new THREE.Group();
    this.vesselGroup.add(this.vessel);

    // "Headlamp": a point light attached to the rig lights nearby walls
    this.headLight = new THREE.PointLight(0xffd0c0, 20, 0, 2);
    this.root.add(this.vesselGroup);
  }

  _buildCells() {
    // Red blood cell = biconcave disc, made by spinning a 2D profile
    // around the Y axis (LatheGeometry). Only 12 radial segments.
    const prof = [
      [0, 0.1], [0.3, 0.14], [0.6, 0.22], [0.85, 0.2], [1, 0],
      [0.85, -0.2], [0.6, -0.22], [0.3, -0.14], [0, -0.1],
    ].map(([x, y]) => new THREE.Vector2(x * 0.15, y * 0.15));
    const geo = new THREE.LatheGeometry(prof, 12);
    const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.35 });

    // INSTANCED RENDERING: one geometry, one material, 500 transforms → 1 draw call
    this.cells = new THREE.InstancedMesh(geo, mat, CELL_COUNT);
    this.cells.instanceMatrix.setUsage(THREE.DynamicDrawUsage); // updated every frame
    this.cells.frustumCulled = false;

    // Per-cell state: distance ahead of the camera, position in the vessel
    // cross-section (angle + radius), tumbling speed, flow speed factor.
    this.cellState = [];
    const col = new THREE.Color();
    for (let i = 0; i < CELL_COUNT; i++) {
      this.cellState.push({
        d: -4 + Math.random() * 46,
        a: Math.random() * Math.PI * 2,
        r: 0.45 + Math.sqrt(Math.random()) * (VESSEL_RADIUS - 0.75), // keep the centre clear for the camera
        spin: new THREE.Vector3(Math.random(), Math.random(), Math.random()).multiplyScalar(2),
        v: 0.7 + Math.random() * 0.6,
      });
      col.setHSL(0.99 + Math.random() * 0.02, 0.85, 0.35 + Math.random() * 0.12);
      this.cells.setColorAt(i, col); // per-instance colour
    }
    this.vesselGroup.add(this.cells);
    this._dummy = new THREE.Object3D();
  }

  _buildHeart() {
    this.heart = new THREE.Group();
    this.heart.position.copy(HEART_POS);
    this.heart.visible = false;
    this.root.add(this.heart);

    // Outer wall seen from inside
    const wall = new THREE.Mesh(
      new THREE.SphereGeometry(24, 32, 20),
      new THREE.MeshStandardMaterial({ color: '#7a1020', side: THREE.BackSide, roughness: 0.7, emissive: '#1a0004' })
    );
    this.heart.add(wall);

    // POINT LIGHT inside the heart – intensity pulses with each beat
    this.heartLight = new THREE.PointLight(0xff6655, 40, 0, 1.4);
    this.heartLight.position.set(0, 1, -3);
    this.heart.add(this.heartLight);

    // Four chambers. Viewer looks at the heart from the front, so the
    // heart's RIGHT side (blue, deoxygenated) appears on the viewer's left.
    const chamber = (name, color, x, y, s, label) => {
      const m = new THREE.Mesh(
        new THREE.SphereGeometry(2.4, 24, 16),
        new THREE.MeshStandardMaterial({
          color, roughness: 0.35, transparent: true, opacity: 0.6, depthWrite: false,
          emissive: color, emissiveIntensity: 0.15,
        })
      );
      m.position.set(x, y, -9);
      m.scale.copy(s);
      m.userData.base = s.clone();
      const l = createLabel(label, { width: 3 });
      l.position.set(x, y + (y > 0 ? 3 : -3.4), -7);
      this.heart.add(m, l);
      return m;
    };
    const blue = '#3d63d9', red = '#d92b42';
    this.atria = [
      chamber('RA', blue, -3.4, 2.8, new THREE.Vector3(1, 0.85, 1), 'Right Atrium'),
      chamber('LA', red, 3.4, 2.8, new THREE.Vector3(1, 0.85, 1), 'Left Atrium'),
    ];
    this.ventricles = [
      chamber('RV', blue, -3.0, -2.8, new THREE.Vector3(1, 1.15, 1), 'Right Ventricle'),
      chamber('LV', red, 3.2, -3.0, new THREE.Vector3(1.15, 1.3, 1.05), 'Left Ventricle'),
    ];
    // Septum (wall between left and right)
    const septum = new THREE.Mesh(new THREE.BoxGeometry(0.4, 11, 4), new THREE.MeshStandardMaterial({ color: '#9b2433' }));
    septum.position.set(0.1, -0.2, -9.5);
    this.heart.add(septum);

    // VALVES: ring + leaflets hinged at the ring edge.
    // AV valves (tricuspid, mitral) sit between atria and ventricles;
    // semilunar valves (pulmonary, aortic) at the exits of the ventricles.
    this.avValves = [
      this._makeValve(3, new THREE.Vector3(-3.2, 0, -8), 0, 'Tricuspid valve'),
      this._makeValve(2, new THREE.Vector3(3.3, 0, -8), 0, 'Mitral valve'),
    ];
    this.slValves = [
      this._makeValve(3, new THREE.Vector3(-1.2, 3.6, -5.5), -0.5, 'Pulmonary valve', 0.7),
      this._makeValve(3, new THREE.Vector3(1.4, 3.8, -5.5), -0.5, 'Aortic valve', 0.7),
    ];
    this.avOpen = 1;
    this.slOpen = 0;

    // A few cells swirling in the heart (re-use the instanced geometry idea)
    this.heartCells = new THREE.InstancedMesh(this.cells.geometry, this.cells.material, 120);
    this.heartCells.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const col = new THREE.Color();
    this.heartCellState = [];
    for (let i = 0; i < 120; i++) {
      this.heartCellState.push({ a: Math.random() * 6.28, r: 4 + Math.random() * 8, y: -5 + Math.random() * 10, v: 0.2 + Math.random() * 0.4 });
      this.heartCells.setColorAt(i, col.setHSL(0.99, 0.85, 0.38));
    }
    this.heart.add(this.heartCells);
  }

  // Builds one valve. Hierarchy: valve group → hinge pivot → leaflet mesh.
  _makeValve(n, pos, tiltX, label, size = 1) {
    const R = 1.0 * size;
    const valve = new THREE.Group();
    valve.position.copy(pos);
    valve.rotation.x = tiltX;
    const ringMat = new THREE.MeshStandardMaterial({ color: '#f0d9c4', roughness: 0.5 });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(R, 0.12 * size, 6, 24), ringMat);
    ring.rotation.x = Math.PI / 2;
    valve.add(ring);

    const leafMat = new THREE.MeshStandardMaterial({ color: '#f6e3d3', side: THREE.DoubleSide, roughness: 0.6 });
    const pivots = [];
    for (let i = 0; i < n; i++) {
      const th0 = (i / n) * Math.PI * 2;
      const thm = th0 + Math.PI / n;
      // Sector in the XY plane → rotate to lie flat (XZ). (x,y)→(x,0,−y)
      const geo = new THREE.CircleGeometry(R * 0.98, 8, th0, (Math.PI * 2) / n).rotateX(-Math.PI / 2);
      const rim = new THREE.Vector3(Math.cos(thm) * R, 0, -Math.sin(thm) * R);
      geo.translate(-rim.x, 0, -rim.z); // hinge (pivot origin) sits on the ring edge
      const pivot = new THREE.Group();
      pivot.position.copy(rim);
      pivot.userData.axis = new THREE.Vector3(-rim.z, 0, rim.x).normalize(); // tangent to ring
      pivot.add(new THREE.Mesh(geo, leafMat));
      valve.add(pivot);
      pivots.push(pivot);
    }
    const l = createLabel(label, { width: 2.4, bg: 'rgba(255,255,255,0.9)', fg: '#0a6e6a' });
    l.position.set(0, -1.1, 0.8);
    valve.add(l);
    this.heart.add(valve);
    return pivots;
  }

  // 3D buttons attached to the rig (they travel with you)
  _buildButtons() {
    this.panel = new THREE.Group();
    this.panel.position.set(0, -0.65, -1.6);
    this.panel.rotation.x = -0.45; // tilt up towards the eyes
    this.rig.add(this.panel);
    this.panel.visible = false;

    // 5 button "slots"; their ids/labels change with the stage (tour vs journey)
    this.buttons = [];
    for (let i = 0; i < 5; i++) {
      const id = 'slot' + i, text = '';
      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 96;
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(0.5, 0.19),
        new THREE.MeshBasicMaterial({ map: tex, transparent: true, fog: false })
      );
      mesh.position.x = (i - 2) * 0.53;
      mesh.userData = { id, canvas, tex };
      this.panel.add(mesh);
      this.buttons.push(mesh);
      this._drawButton(mesh, text, false);
    }
  }

  _drawButton(mesh, text, hover) {
    const { canvas, tex } = mesh.userData;
    const g = canvas.getContext('2d');
    g.clearRect(0, 0, 256, 96);
    g.fillStyle = hover ? '#2ee6d6' : 'rgba(255,255,255,0.92)';
    g.beginPath();
    g.roundRect(4, 4, 248, 88, 30);
    g.fill();
    g.fillStyle = hover ? '#003b38' : '#0a6e6a';
    g.font = '700 40px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, 128, 50);
    tex.needsUpdate = true;
    mesh.userData.text = text;
    mesh.userData.hover = hover;
  }

  _buildCursorAndFade() {
    // Gaze cursor (for Cardboard): outer ring + inner disc that fills up
    this.cursor = new THREE.Group();
    const m = (geo, color) => {
      const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true, fog: false }));
      mesh.renderOrder = 999;
      return mesh;
    };
    this.cursor.add(m(new THREE.RingGeometry(0.018, 0.026, 24), '#ffffff'));
    this.cursorFill = m(new THREE.CircleGeometry(0.018, 24), '#2ee6d6');
    this.cursorFill.scale.setScalar(0.001);
    this.cursor.add(this.cursorFill);
    this.cursor.position.set(0, 0, -1.2);
    this.cursor.visible = false;
    this.camera.add(this.cursor);

    // Black sphere around the head used for fade transitions
    this.fade = m(new THREE.SphereGeometry(0.3, 12, 8), '#000000');
    this.fade.material.side = THREE.BackSide;
    this.fade.material.opacity = 0;
    this.fade.renderOrder = 1000;
    this.fade.visible = false;
    this.camera.add(this.fade);
  }

  _buildControllers() {
    this.controllers = [0, 1].map((i) => {
      const c = this.renderer.xr.getController(i);
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -5)]),
        new THREE.LineBasicMaterial({ color: '#2ee6d6' })
      );
      line.visible = false;
      c.add(line);
      c.addEventListener('connected', (e) => {
        c.userData.mode = e.data.targetRayMode; // 'tracked-pointer' | 'gaze' | 'screen'
        line.visible = e.data.targetRayMode === 'tracked-pointer';
      });
      c.addEventListener('disconnected', () => { c.userData.mode = null; line.visible = false; });
      c.addEventListener('select', () => this._onControllerSelect(c));
      c.addEventListener('squeeze', () => this._action('speed'));
      return c;
    });
  }

  // Desktop preview: drag to look, keyboard shortcuts
  _setupDesktopPreviewInput() {
    this.look = { yaw: 0, pitch: 0 };
    let drag = null;
    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', (e) => { if (this.preview) drag = { x: e.clientX, y: e.clientY }; });
    window.addEventListener('pointerup', () => (drag = null));
    el.addEventListener('pointermove', (e) => {
      if (!drag || !this.preview) return;
      this.look.yaw -= (e.clientX - drag.x) * 0.004;
      this.look.pitch = THREE.MathUtils.clamp(this.look.pitch - (e.clientY - drag.y) * 0.004, -1.2, 1.2);
      drag = { x: e.clientX, y: e.clientY };
    });
    window.addEventListener('keydown', (e) => {
      if (!this.active) return;
      if (e.code === 'ArrowRight') this._action('next');
      if (e.code === 'ArrowLeft') this._action('prev');
      if (e.code === 'KeyJ') this._action('journey');
      if (e.code === 'KeyT') this._action('tour');
      if (e.code === 'Space') this._action('pause');
      if (e.code === 'KeyF') this._action('speed');
      if (e.code === 'KeyR') this._action('restart');
      if (e.code === 'Escape') this._action('exit');
    });
  }

  // ------------------------------------------------------------------
  // START / STOP
  // ------------------------------------------------------------------
  async start(preview = false) {
    if (!this.built) this._build();
    this.preview = preview;
    this.stereoOn = false;
    this.gyroOn = false;

    if (!preview) {
      const session = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor'] });
      this.renderer.xr.setReferenceSpaceType('local'); // head starts at the rig origin
      await this.renderer.xr.setSession(session);
      this.renderer.xr.setFoveation?.(1); // fewer pixels in the periphery = faster
      this.session = session;
      session.addEventListener('end', () => this._onSessionEnd(), { once: true });
    }

    this.active = true;
    this.hide.forEach((o) => (o.visible = false));
    this.savedBg = this.scene.background;
    this.panel.visible = true;
    this.rig.add(this.headLight);
    this.controllers.forEach((c) => this.rig.add(c));
    this.camera.position.set(0, 0, 0);
    this.camera.quaternion.identity();
    this.look.yaw = this.look.pitch = 0;
    this.fade.visible = true;
    // Desktop preview has a narrow field of view → smaller, lower button panel
    this.panel.scale.setScalar(preview ? 0.55 : 1);
    this.panel.position.y = preview ? -0.42 : -0.65;

    this.speedIdx = 0;
    this.paused = false;
    this._startTour();
  }

  // ---- Stage 1: guided body tour
  _startTour(index = 0) {
    this.phase = 'tour';
    this.root.visible = false;
    this.headLight.visible = false;
    this.tour.enter(this.preview, index);
    this._refreshButtons();
    this._fadeTo(1, 0);
    this._fadeTo(0, 0.8);
  }

  // ---- Stage 2: shrink into the bloodstream
  _startJourney() {
    if (this.phase !== 'tour') return;
    this.phase = 'fading';
    this._fadeTo(1, 0.6, () => {
      this.tour.leave();
      this.body.group.visible = false;
      this.root.visible = true;
      this.headLight.visible = true;
      this.scene.background = new THREE.Color('#1a0004');
      this.scene.fog = new THREE.FogExp2('#2a0308', 0.045);
      this._restart();
      this._refreshButtons();
    });
  }

  // Exit button / Esc
  stop() {
    if (this.session) { this.session.end(); return; } // → _onSessionEnd
    this._cleanup();
  }

  _onSessionEnd() {
    this.session = null;
    this._cleanup();
    this.onEnd();
  }

  _cleanup() {
    if (!this.active) return;
    this.setStereo(false);
    this.setGyro(false);
    this.tour.leave(); // restores the body's desktop transform & layers
    this.active = false;
    this.root.visible = false;
    this.panel.visible = false;
    this.cursor.visible = false;
    this.fade.visible = false;
    this.rig.remove(this.headLight);
    this.controllers.forEach((c) => this.rig.remove(c));
    this.hide.forEach((o) => (o.visible = true));
    this.scene.background = this.savedBg;
    this.scene.fog = null;
  }

  _restart() {
    this.camS = 0;              // distance travelled along the vessel
    this.phase = 'vessel';       // 'vessel' → 'fading' → 'heart'
    this.heartTime = 0;
    this.vesselGroup.visible = true;
    this.heart.visible = false;
    this.scene.fog.density = 0.045;
    this._placeRigOnCurve(true);
    this._fadeTo(1, 0);          // start black…
    this._fadeTo(0, 0.8);        // …and fade in
  }

  // ------------------------------------------------------------------
  // INPUT
  // ------------------------------------------------------------------
  _action(id) {
    if (this.phase === 'fading') return;
    if (this.phase === 'tour') {
      if (id === 'next' && !this.tour.next()) id = 'journey'; // last stop → journey
      if (id === 'prev') this.tour.prev();
      if (id === 'auto' || id === 'pause') this.tour.toggleAuto();
      if (id === 'restart') this.tour.goTo(0);
      if (id === 'journey') { this._startJourney(); return; }
    } else {
      if (id === 'pause') this.paused = !this.paused;
      if (id === 'speed') this.speedIdx = (this.speedIdx + 1) % SPEEDS.length;
      if (id === 'restart') this._restart();
      if (id === 'tour') {
        this.scene.fog = null;
        this._fadeTo(1, 0.5, () => this._startTour(0));
        return;
      }
    }
    if (id === 'exit') {
      if (this.session) this.session.end();
      else { this._cleanup(); this.onEnd(); }
      return;
    }
    this._refreshButtons();
  }

  _refreshButtons() {
    const defs = this.phase === 'tour'
      ? [['prev', '◀ Prev'], ['auto', this.tour.auto ? '⏸ Auto' : '▶ Auto'], ['next', 'Next ▶'], ['journey', '🩸 Journey'], ['exit', '✕ Exit']]
      : [['pause', this.paused ? '▶ Play' : '⏸ Pause'], ['speed', `⏩ ${SPEEDS[this.speedIdx]}x`],
         ['restart', '↺ Restart'], ['tour', '🧍 Tour'], ['exit', '✕ Exit']];
    this.buttons.forEach((b, i) => {
      b.userData.id = defs[i][0];
      this._drawButton(b, defs[i][1], b.userData.hover);
    });
  }

  _raycastButtons(raycaster) {
    const hit = raycaster.intersectObjects(this.buttons, false)[0];
    return hit ? hit.object : null;
  }

  _onControllerSelect(c) {
    const rc = new THREE.Raycaster();
    const m = new THREE.Matrix4().extractRotation(c.matrixWorld);
    rc.ray.origin.setFromMatrixPosition(c.matrixWorld);
    rc.ray.direction.set(0, 0, -1).applyMatrix4(m);
    const b = this._raycastButtons(rc);
    if (b) this._action(b.userData.id);
    else if (this.phase === 'tour') this.tour.pick(rc); // point at an organ → go there
    else this._action('pause'); // tap anywhere else = pause/play
  }

  // Desktop preview mouse click
  clickAt(ndc) {
    if (this.stereoOn) { // Cardboard: a screen tap = press what you're looking at
      this._action(this.gazeTarget ? this.gazeTarget.userData.id : this.phase === 'tour' ? 'next' : 'pause');
      return;
    }
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.camera);
    const b = this._raycastButtons(rc);
    if (b) this._action(b.userData.id);
    else if (this.phase === 'tour') this.tour.pick(rc);
  }

  // ------------------------------------------------------------------
  // NO-WEBXR FALLBACK (e.g. iPhone Safari): gyro look + Cardboard stereo
  // ------------------------------------------------------------------
  // Split-screen stereo: StereoEffect renders the scene twice, from two
  // cameras offset by the eye separation (binocular disparity → depth).
  setStereo(on) {
    this.stereoOn = on;
    if (on && !this.stereo) {
      this.stereo = new StereoEffect(this.renderer);
      this.stereo.setEyeSeparation(0.064);
    }
    document.body.classList.toggle('stereo', on);
    if (on) this.setGyro(true);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }

  // Phone orientation sensor → camera rotation
  async setGyro(on) {
    if (on && typeof DeviceOrientationEvent !== 'undefined' &&
        typeof DeviceOrientationEvent.requestPermission === 'function') {
      // iOS needs explicit permission, from a user tap
      try {
        if ((await DeviceOrientationEvent.requestPermission()) !== 'granted') on = false;
      } catch { on = false; }
    }
    this.gyroOn = on;
    if (on && !this._onOrient) {
      this._onOrient = (e) => {
        if (e.alpha === null) return;
        if (this.alpha0 === undefined) this.alpha0 = e.alpha; // start facing forward
        this.orient = e;
      };
      window.addEventListener('deviceorientation', this._onOrient);
    } else if (!on && this._onOrient) {
      window.removeEventListener('deviceorientation', this._onOrient);
      this._onOrient = null;
      this.orient = null;
      this.alpha0 = undefined;
    }
    document.getElementById('btn-gyro')?.classList.toggle('on', this.gyroOn);
    document.getElementById('btn-cardboard')?.classList.toggle('on', this.stereoOn);
  }

  // Standard device-orientation → quaternion conversion (Z-X'-Y'' Euler
  // angles from the sensor, then rotate so the camera looks out of the
  // back of the phone, then compensate for screen rotation).
  _applyGyro() {
    const d = THREE.MathUtils.DEG2RAD;
    const { alpha, beta, gamma } = this.orient;
    const screenAngle = (window.screen?.orientation?.angle ?? window.orientation ?? 0) * d;
    const q = this.camera.quaternion;
    q.setFromEuler(new THREE.Euler(beta * d, (alpha - this.alpha0) * d, -gamma * d, 'YXZ'));
    q.multiply(new THREE.Quaternion(-Math.SQRT1_2, 0, 0, Math.SQRT1_2)); // −90° about X
    q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -screenAngle));
  }

  // main.js calls this instead of renderer.render
  render(scene, camera) {
    if (this.active && this.stereoOn) this.stereo.render(scene, camera);
    else this.renderer.render(scene, camera);
  }

  // ------------------------------------------------------------------
  // PER-FRAME UPDATE
  // ------------------------------------------------------------------
  update(dt, t) {
    if (!this.active) return;
    const speed = this.paused ? 0 : BASE_SPEED * SPEEDS[this.speedIdx];

    if (this.preview && this.gyroOn && this.orient) {
      this._applyGyro();
    } else if (this.preview) {
      // Mouse-look: rotate the camera inside the rig (YXZ = yaw then pitch)
      this.camera.rotation.set(this.look.pitch, this.look.yaw, 0, 'YXZ');
    }

    if (this.phase === 'tour' || (this.phase === 'fading' && this.tour.active)) {
      if (this.tour.update(dt, t, false) === 'journey') this._startJourney();
    } else if (this.phase !== 'heart') {
      // CAMERA PATH ANIMATION: advance along the spline by arc length
      this.camS = Math.min(this.camS + speed * dt, this.length);
      this._placeRigOnCurve(false, dt);
      this._updateCells(dt, speed, t);
      if (this.phase === 'vessel' && this.camS >= this.length - 2) this._arrive();
    } else {
      this._updateHeart(dt);
    }

    this._updateFade(dt);
    this._updateGaze(dt);
    this._updateHover();
  }

  // Index into the pre-sampled curve for arc length s
  _idx(s) {
    return THREE.MathUtils.clamp(Math.round((s / this.length) * this.samples), 0, this.samples);
  }

  _placeRigOnCurve(snap, dt = 0) {
    const i = this._idx(this.camS);
    const j = Math.min(i + 15, this.samples); // look a little ahead
    const pos = this.points[i];
    const ahead = this.points[j === i ? i : j];
    this.rig.position.copy(pos);
    // Matrix4.lookAt builds a rotation whose −Z axis points at the target,
    // which is exactly how cameras look. Slerp smooths the turns.
    if (j !== i) {
      const m = new THREE.Matrix4().lookAt(pos, ahead, new THREE.Vector3(0, 1, 0));
      const q = new THREE.Quaternion().setFromRotationMatrix(m);
      if (snap) this.rig.quaternion.copy(q);
      else this.rig.quaternion.slerp(q, Math.min(1, dt * 2.5));
    }
  }

  _updateCells(dt, camSpeed, t) {
    const flow = BASE_SPEED * 0.6; // blood keeps flowing even when paused
    const { normals, binormals } = this.frames;
    for (let k = 0; k < CELL_COUNT; k++) {
      const c = this.cellState[k];
      // Relative motion: d = distance ahead of the camera
      c.d += (flow * c.v - camSpeed) * dt;
      if (c.d < -4) c.d = 38 + Math.random() * 6;   // passed us → respawn ahead
      if (c.d > 44) c.d = -4 + Math.random() * 2;    // drifted too far ahead → behind
      const s = this.camS + c.d;
      const i = this._idx(s);
      const p = this.points[i];
      // Offset inside the circular cross-section using the Frenet frame
      const ca = Math.cos(c.a) * c.r, sa = Math.sin(c.a) * c.r;
      this._dummy.position.set(
        p.x + normals[i].x * ca + binormals[i].x * sa,
        p.y + normals[i].y * ca + binormals[i].y * sa,
        p.z + normals[i].z * ca + binormals[i].z * sa
      );
      this._dummy.rotation.set(t * c.spin.x, t * c.spin.y, t * c.spin.z); // tumbling
      // Hide cells beyond the ends of the vessel
      this._dummy.scale.setScalar(s < 0 || s > this.length ? 0 : 1);
      this._dummy.updateMatrix();
      this.cells.setMatrixAt(k, this._dummy.matrix);
    }
    this.cells.instanceMatrix.needsUpdate = true;
  }

  _arrive() {
    this.phase = 'fading';
    this._fadeTo(1, 0.6, () => {
      // Teleport into the heart chamber
      this.phase = 'heart';
      this.vesselGroup.visible = false;
      this.heart.visible = true;
      this.scene.fog.density = 0.012;
      this.rig.position.copy(HEART_POS).add(new THREE.Vector3(0, 0, 7));
      this.rig.quaternion.identity();
      this._fadeTo(0, 1.0);
    });
  }

  _updateHeart(dt) {
    // Paused = freeze the heart; speed button = faster heart rate
    if (!this.paused) this.heartTime += dt * SPEEDS[this.speedIdx];
    // Cardiac cycle at 72 bpm (1.2 Hz), phase p ∈ [0,1):
    //   0.00–0.15 atrial systole (atria squeeze, AV valves open)
    //   0.15–0.50 ventricular systole (ventricles squeeze, AV shut, semilunar open)
    //   0.50–1.00 diastole (everything relaxes and refills)
    const p = (this.heartTime * 1.2) % 1;
    const bump = (a, b) => (p >= a && p <= b ? Math.sin(((p - a) / (b - a)) * Math.PI) : 0);
    const aS = 1 - 0.14 * bump(0, 0.15);
    const vS = 1 - 0.16 * bump(0.15, 0.5);
    this.atria.forEach((m) => m.scale.copy(m.userData.base).multiplyScalar(aS));
    this.ventricles.forEach((m) => m.scale.copy(m.userData.base).multiplyScalar(vS));

    const avTarget = p < 0.15 || p > 0.52 ? 1 : 0;
    const slTarget = p > 0.18 && p < 0.48 ? 1 : 0;
    const k = Math.min(1, dt * 14);
    this.avOpen += (avTarget - this.avOpen) * k;
    this.slOpen += (slTarget - this.slOpen) * k;
    // Leaflets rotate about their hinge (tangent) axis – opens downward
    const q = new THREE.Quaternion();
    const setValve = (pivots, open) =>
      pivots.forEach((pv) => pv.quaternion.copy(q.setFromAxisAngle(pv.userData.axis, -open * 1.3)));
    this.avValves.forEach((v) => setValve(v, this.avOpen));
    this.slValves.forEach((v) => setValve(v, this.slOpen));

    // Point light flashes on each ventricular contraction
    this.heartLight.intensity = 30 + 50 * bump(0.15, 0.5);

    // Swirling cells
    const d = this._dummy;
    this.heartCellState.forEach((c, i) => {
      c.a += c.v * dt * (this.paused ? 0 : 1);
      d.position.set(Math.cos(c.a) * c.r, c.y + Math.sin(c.a * 2) * 0.5, -6 + Math.sin(c.a) * c.r * 0.6);
      d.rotation.set(c.a * 3, c.a * 2, 0);
      d.scale.setScalar(1.5);
      d.updateMatrix();
      this.heartCells.setMatrixAt(i, d.matrix);
    });
    this.heartCells.instanceMatrix.needsUpdate = true;
  }

  // ---- fade helper (animate opacity of the black sphere)
  _fadeTo(target, duration, done) {
    this.fadeAnim = { from: this.fade.material.opacity, to: target, t: 0, duration, done };
    if (duration === 0) { this.fade.material.opacity = target; this.fadeAnim = null; done?.(); }
  }

  _updateFade(dt) {
    const a = this.fadeAnim;
    if (!a) return;
    a.t = Math.min(1, a.t + dt / a.duration);
    this.fade.material.opacity = a.from + (a.to - a.from) * a.t;
    if (a.t >= 1) { this.fadeAnim = null; a.done?.(); }
  }

  // ---- gaze dwell (Cardboard / no controllers)
  _usingGaze() {
    if (this.preview) return this.stereoOn; // Cardboard split-screen → gaze to press
    return !this.controllers.some((c) => c.userData.mode === 'tracked-pointer');
  }

  _updateGaze(dt) {
    const gaze = this._usingGaze();
    this.cursor.visible = gaze;
    if (!gaze) return;
    const rc = new THREE.Raycaster();
    this.camera.getWorldPosition(rc.ray.origin);
    this.camera.getWorldDirection(rc.ray.direction);
    const b = this._raycastButtons(rc);
    if (b && b === this.gazeTarget) {
      this.gazeTime += dt;
      if (this.gazeTime >= DWELL_TIME) {
        this._action(b.userData.id);
        this.gazeTime = -Infinity; // must look away and back to trigger again
      }
    } else {
      this.gazeTarget = b;
      this.gazeTime = 0;
    }
    this.cursorFill.scale.setScalar(Math.max(0.001, this.gazeTime / DWELL_TIME));
  }

  // Highlight the button under any controller ray (or gaze)
  _updateHover() {
    let hovered = null;
    const rc = new THREE.Raycaster();
    if (this._usingGaze()) {
      hovered = this.gazeTarget;
    } else {
      for (const c of this.controllers) {
        if (c.userData.mode !== 'tracked-pointer') continue;
        const m = new THREE.Matrix4().extractRotation(c.matrixWorld);
        rc.ray.origin.setFromMatrixPosition(c.matrixWorld);
        rc.ray.direction.set(0, 0, -1).applyMatrix4(m);
        hovered = this._raycastButtons(rc) || hovered;
      }
    }
    this.buttons.forEach((b) => {
      const h = b === hovered;
      if (h !== b.userData.hover) this._drawButton(b, b.userData.text, h);
    });
  }
}
