// =====================================================================
// arMode.js – WebXR 'immersive-ar' on Android Chrome.
//
//  1. HIT-TEST: every frame we cast a ray from the phone into the real
//     world; the device returns where it hits a detected surface. We show
//     a ring "reticle" there.
//  2. Tap → place the body (scaled to ~45 cm) at the reticle.
//  3. Tap the body → raycast from the tap ray → select organ + info panel.
//  4. Buttons and two-finger pinch/twist scale & rotate the model.
//
// The HTML UI is shown on top of the camera using the "dom-overlay" feature.
// =====================================================================
import * as THREE from 'three';

const AR_SCALE = 0.25; // 1.8 m body → 45 cm on the table

export class ARMode {
  constructor({ renderer, scene, rig, camera, body, ui, overlay, pickOrgan, onOrganPicked, onEnd }) {
    Object.assign(this, { renderer, scene, rig, camera, body, ui, overlay, pickOrgan, onOrganPicked, onEnd });
    this.session = null;
    this.hitTestSource = null;
    this.placed = false;

    // Reticle: a flat ring. matrixAutoUpdate=false because we copy the
    // full pose matrix from the hit-test result each frame.
    this.reticle = new THREE.Mesh(
      new THREE.RingGeometry(0.035, 0.05, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: '#2ee6d6' })
    );
    this.reticle.matrixAutoUpdate = false;
    this.reticle.visible = false;

    // "controller 0" in handheld AR = the ray of the screen tap
    this.controller = renderer.xr.getController(0);
    this.controller.addEventListener('select', () => this._onSelect());

    this._ray = new THREE.Ray();
    this._m = new THREE.Matrix4();

    // Don't let taps on HTML buttons/panels also count as XR "select"
    overlay.addEventListener('beforexrselect', (e) => {
      if (e.target.closest('button, .panel')) e.preventDefault();
    });

    ui.on('ar', (action) => this._onButton(action));
    this._setupPinch();
  }

  static async isSupported() {
    if (!navigator.xr) return false;
    try { return await navigator.xr.isSessionSupported('immersive-ar'); } catch { return false; }
  }

  async start() {
    const session = await navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: ['hit-test'],
      optionalFeatures: ['dom-overlay'],
      domOverlay: { root: this.overlay },
    });
    this.session = session;

    // Save the desktop transform so we can restore it afterwards
    this.saved = {
      pos: this.body.group.position.clone(),
      rot: this.body.group.rotation.clone(),
      scale: this.body.group.scale.clone(),
    };

    this.scene.background = null; // transparent → camera feed visible
    this.rig.position.set(0, 0, 0);
    this.rig.quaternion.identity();
    this.scene.add(this.reticle, this.controller);
    this.body.group.visible = false;
    this.placed = false;
    this.ui.setARHint('Move your phone slowly to find a surface, then tap to place the body.');

    this.renderer.xr.setReferenceSpaceType('local');
    await this.renderer.xr.setSession(session);

    // Hit-test source: rays cast from the 'viewer' (= the phone itself)
    const viewerSpace = await session.requestReferenceSpace('viewer');
    this.hitTestSource = await session.requestHitTestSource({ space: viewerSpace });

    session.addEventListener('end', () => this._onEnd(), { once: true });
  }

  // Called every frame from the main render loop
  update(frame) {
    if (!frame || !this.hitTestSource) return;
    if (this.placed) { this.reticle.visible = false; return; }

    const results = frame.getHitTestResults(this.hitTestSource);
    if (results.length) {
      const pose = results[0].getPose(this.renderer.xr.getReferenceSpace());
      this.reticle.visible = true;
      this.reticle.matrix.fromArray(pose.transform.matrix);
      this.ui.setARHint('Surface found – tap to place the body.');
    } else {
      this.reticle.visible = false;
    }
  }

  _onSelect() {
    if (!this.placed) {
      if (!this.reticle.visible) return;
      // Place: copy reticle position, scale down, turn to face the user
      const g = this.body.group;
      g.position.setFromMatrixPosition(this.reticle.matrix);
      g.scale.setScalar(AR_SCALE);
      const camPos = new THREE.Vector3();
      this.renderer.xr.getCamera().getWorldPosition(camPos);
      g.rotation.set(0, Math.atan2(camPos.x - g.position.x, camPos.z - g.position.z), 0);
      g.visible = true;
      this.placed = true;
      this.ui.setARHint('Tap an organ to learn about it. Pinch to scale, twist to rotate.');
      return;
    }
    // Already placed → build a ray from the controller (tap) pose and pick
    this._m.identity().extractRotation(this.controller.matrixWorld);
    this._ray.origin.setFromMatrixPosition(this.controller.matrixWorld);
    this._ray.direction.set(0, 0, -1).applyMatrix4(this._m);
    const id = this.pickOrgan(this._ray);
    if (id) this.onOrganPicked(id);
  }

  _onButton(action) {
    const g = this.body.group;
    switch (action) {
      case 'scale-up': g.scale.multiplyScalar(1.2); break;
      case 'scale-down': g.scale.multiplyScalar(1 / 1.2); break;
      case 'rot-left': g.rotation.y += Math.PI / 8; break;
      case 'rot-right': g.rotation.y -= Math.PI / 8; break;
      case 'move':
        this.placed = false;
        g.visible = false;
        this.ui.setARHint('Find a surface and tap to place the body again.');
        break;
      case 'exit': this.session?.end(); break;
    }
    g.scale.clampScalar(0.04, 1.5);
  }

  // Two-finger gestures on the DOM overlay: pinch = scale, twist = rotate
  _setupPinch() {
    let start = null;
    const info = (t) => {
      const dx = t[1].clientX - t[0].clientX, dy = t[1].clientY - t[0].clientY;
      return { dist: Math.hypot(dx, dy), angle: Math.atan2(dy, dx) };
    };
    this.overlay.addEventListener('touchstart', (e) => {
      if (!this.session || e.touches.length !== 2) return;
      start = { ...info(e.touches), scale: this.body.group.scale.x, rotY: this.body.group.rotation.y };
    }, { passive: true });
    this.overlay.addEventListener('touchmove', (e) => {
      if (!start || e.touches.length !== 2) return;
      const now = info(e.touches);
      const s = THREE.MathUtils.clamp(start.scale * (now.dist / start.dist), 0.04, 1.5);
      this.body.group.scale.setScalar(s);
      this.body.group.rotation.y = start.rotY - (now.angle - start.angle);
    }, { passive: true });
    this.overlay.addEventListener('touchend', () => (start = null));
  }

  _onEnd() {
    this.hitTestSource?.cancel();
    this.hitTestSource = null;
    this.session = null;
    this.scene.remove(this.reticle, this.controller);
    const g = this.body.group;
    g.position.copy(this.saved.pos);
    g.rotation.copy(this.saved.rot);
    g.scale.copy(this.saved.scale);
    g.visible = true;
    this.onEnd();
  }
}
