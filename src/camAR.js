// =====================================================================
// camAR.js – "Body Scan" AR using a normal camera (works on a Mac with an
// iPhone as Continuity Camera, a webcam, or any phone browser).
//
// Point the camera at a real person: MediaPipe Pose finds 33 body
// landmarks every frame and we fit the 3D organs onto that person.
//
// CG CONCEPTS IN THIS FILE
//  • Video see-through AR: live video behind a transparent WebGL canvas.
//  • Orthographic projection: 1 world unit = video height, so 2D
//    landmarks map straight to 3D positions.
//  • AFFINE TRANSFORM FROM LANDMARKS: we build the body's model matrix
//    directly from the shoulders and hips:
//        M = T(torsoCentre) · [X Y Z] · T(−modelPivot)
//    X = right→left shoulder vector, Y = hip→shoulder vector. A mirrored
//    (selfie) image gives a matrix with a negative determinant, which
//    reflects the organs so the liver stays on the person's RIGHT side.
//    (Three.js flips the triangle winding for negative-determinant matrices.)
//  • Inverse transform: the ear midpoint is mapped back into body-local
//    space (M⁻¹) to place the brain inside the real head.
//  • Temporal smoothing (exponential moving average) removes jitter.
// =====================================================================
import * as THREE from 'three';

// MediaPipe pose landmark indices
const NOSE = 0, L_EAR = 7, R_EAR = 8, L_SH = 11, R_SH = 12, L_HIP = 23, R_HIP = 24;

// The same reference points in OUR procedural body model (body.js units)
const MODEL_SHOULDER_W = 0.34;  // calibrated so the lungs fill a real chest
const MODEL_SHOULDER_Y = 1.43;
const MODEL_HIP_Y = 0.86;
const MODEL_TORSO_H = MODEL_SHOULDER_Y - MODEL_HIP_Y;
const MODEL_PIVOT = new THREE.Vector3(0, (MODEL_SHOULDER_Y + MODEL_HIP_Y) / 2, 0);

export class CamARMode {
  constructor({ renderer, scene, body, ui }) {
    Object.assign(this, { renderer, scene, body, ui });
    this.video = document.getElementById('cam-video');
    this.select = document.getElementById('cam-select');
    this.active = false;
    this.mirror = true;
    this.landmarker = null;

    // Orthographic camera: the video frame spans y ∈ [−0.5, 0.5]
    this.camera = new THREE.OrthographicCamera(-1, 1, 0.5, -0.5, 0.1, 100);
    this.camera.position.set(0, 0, 10);

    this.smooth = {};           // smoothed landmark positions (Vector3)
    this.appear = 0;            // 0 = hidden … 1 = fully shown (pop-in animation)
    this.lastSeen = -1e9;
    this.lastVideoTime = -1;
    this.M = new THREE.Matrix4();
    this._tmp = new THREE.Matrix4();

    this.select.onchange = () => this._openCamera(this.select.value);
    document.getElementById('cam-mirror').onclick = (e) => {
      this.mirror = !this.mirror;
      e.currentTarget.classList.toggle('on', this.mirror);
      this._applyMirror();
    };
  }

  static isSupported() {
    return !!navigator.mediaDevices?.getUserMedia;
  }

  async start() {
    this.active = true;
    this.status('Starting camera…');

    // Remember the desktop state, then switch the scene to "AR look"
    this.saved = {
      bg: this.scene.background,
      layers: Object.fromEntries(Object.entries(this.body.layers).map(([k, g]) => [k, g.visible])),
      brainHome: this.body.organs.brain.home.clone(),
    };
    this.scene.background = null; // transparent canvas → video shows through
    // The real person IS the skin, so show only the organs by default
    for (const [k, on] of Object.entries({ skin: false, muscles: false, skeleton: false, organs: true })) {
      this.body.setLayerVisible(k, on);
      this.ui.setLayerButton(k, on);
    }
    this.body.group.matrixAutoUpdate = false; // we write the matrix ourselves
    this.body.group.visible = false;
    this.appear = 0;
    this.smooth = {};

    // 1) camera permission (labels are only visible after permission)
    await this._openCamera();
    await this._listCameras();

    // 2) load the pose model (lazy import keeps the main bundle small)
    if (!this.landmarker) {
      this.status('Loading body-tracking model…');
      const { FilesetResolver, PoseLandmarker } = await import('@mediapipe/tasks-vision');
      const fileset = await FilesetResolver.forVisionTasks('/mediapipe');
      const opts = (delegate) => ({
        baseOptions: { modelAssetPath: '/models/pose_landmarker_lite.task', delegate },
        runningMode: 'VIDEO',
        numPoses: 1,
      });
      try {
        this.landmarker = await PoseLandmarker.createFromOptions(fileset, opts('GPU'));
      } catch {
        this.landmarker = await PoseLandmarker.createFromOptions(fileset, opts('CPU'));
      }
    }
    if (this.active) this.status('Point the camera at a person (head to hips in view).');
  }

  async _openCamera(deviceId) {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: deviceId
        ? { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
        : { width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    this.video.srcObject = this.stream;
    this.video.classList.remove('hidden');
    await this.video.play();

    // Default mirroring: a front webcam feels natural mirrored; an iPhone
    // (Continuity Camera rear lens) pointed at someone else should not be.
    const label = this.stream.getVideoTracks()[0]?.label || '';
    this.mirror = !/iphone|continuity|back|rear|environment/i.test(label);
    document.getElementById('cam-mirror').classList.toggle('on', this.mirror);
    this._applyMirror();
    this.smooth = {};
  }

  // Fill the dropdown and prefer the iPhone (Continuity Camera) if present
  async _listCameras() {
    const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    const current = this.stream.getVideoTracks()[0]?.getSettings().deviceId;
    this.select.innerHTML = cams
      .map((c, i) => `<option value="${c.deviceId}">${c.label || 'Camera ' + (i + 1)}</option>`)
      .join('');
    const iphone = cams.find((c) => /iphone|continuity/i.test(c.label));
    if (iphone && iphone.deviceId !== current) {
      this.select.value = iphone.deviceId;
      await this._openCamera(iphone.deviceId);
      this.ui.toast('📱 Using iPhone (Continuity Camera)');
    } else if (current) {
      this.select.value = current;
    }
  }

  _applyMirror() {
    this.video.style.transform = this.mirror ? 'scaleX(-1)' : 'none';
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.video.classList.add('hidden');
    document.body.classList.remove('scanning');

    // Restore the desktop body
    const g = this.body.group;
    g.matrixAutoUpdate = true;
    g.visible = true;
    this.body.organs.brain.home.copy(this.saved.brainHome);
    this.scene.background = this.saved.bg;
    for (const [k, on] of Object.entries(this.saved.layers)) {
      this.body.setLayerVisible(k, on);
      this.ui.setLayerButton(k, on);
    }
  }

  status(text) {
    document.getElementById('cam-status').textContent = text;
  }

  // Video aspect + "cover" fit: same crop as the CSS object-fit: cover
  _fitCamera() {
    const a = (this.video.videoWidth || 16) / (this.video.videoHeight || 9);
    const wa = window.innerWidth / window.innerHeight;
    let hw, hh;
    if (wa > a) { hw = a / 2; hh = hw / wa; } else { hh = 0.5; hw = hh * wa; }
    Object.assign(this.camera, { left: -hw, right: hw, top: hh, bottom: -hh });
    this.camera.updateProjectionMatrix();
    return a;
  }

  // Normalised image coords (0..1, y down) → orthographic world coords
  _toWorld(lm, a, out) {
    const x = (lm.x - 0.5) * a * (this.mirror ? -1 : 1);
    return out.set(x, 0.5 - lm.y, 0);
  }

  // Exponential moving average to remove jitter
  _smoothed(key, v, k = 0.45) {
    if (!this.smooth[key]) this.smooth[key] = v.clone();
    return this.smooth[key].lerp(v, k);
  }

  // Called every frame by main.js
  update(dt, t) {
    if (!this.active) return;
    const a = this._fitCamera();
    this.body.update(dt, t); // heartbeat, breathing, explode keep running

    let found = false;
    if (this.landmarker && this.video.readyState >= 2 && this.video.currentTime !== this.lastVideoTime) {
      this.lastVideoTime = this.video.currentTime;
      const res = this.landmarker.detectForVideo(this.video, performance.now());
      const lm = res.landmarks?.[0];
      if (lm && lm[L_SH].visibility > 0.5 && lm[R_SH].visibility > 0.5) {
        found = this._fit(lm, a);
      }
      if (found) this.lastSeen = t;
    }

    // Pop-in / fade-out animation
    const tracking = t - this.lastSeen < 0.6;
    this.appear += ((tracking ? 1 : 0) - this.appear) * Math.min(1, dt * 6);
    this.body.group.visible = this.appear > 0.02;
    if (this.body.group.visible) this._applyMatrix();

    document.body.classList.toggle('scanning', !tracking && !!this.landmarker);
    if (this.landmarker) {
      this.status(tracking ? '✅ Body tracked – tap an organ to learn about it' : '🔍 Looking for a person… (head to hips in view)');
    }
  }

  // Build the body matrix from the pose landmarks
  _fit(lm, a) {
    const v = new THREE.Vector3();
    const L = this._smoothed('L', this._toWorld(lm[L_SH], a, v));
    const R = this._smoothed('R', this._toWorld(lm[R_SH], a, v));
    const S = L.clone().add(R).multiplyScalar(0.5);       // shoulder midpoint
    const across = L.clone().sub(R);                       // person's right → left
    const sw = across.length();
    if (sw < 0.02) return false;

    // "Down" = perpendicular to the shoulders, pointing away from the nose
    const nose = this._toWorld(lm[NOSE], a, new THREE.Vector3());
    const down = new THREE.Vector3(across.y, -across.x, 0).normalize();
    if (down.dot(nose.clone().sub(S)) > 0) down.negate();

    // Hip midpoint: measured if visible, otherwise estimated from body ratios
    let H;
    const hipsVisible = lm[L_HIP].visibility > 0.5 && lm[R_HIP].visibility > 0.5;
    if (hipsVisible) {
      const lh = this._toWorld(lm[L_HIP], a, new THREE.Vector3());
      const rh = this._toWorld(lm[R_HIP], a, new THREE.Vector3());
      H = this._smoothed('H', lh.add(rh).multiplyScalar(0.5));
    } else {
      H = this._smoothed('H', S.clone().addScaledVector(down, sw * (MODEL_TORSO_H / MODEL_SHOULDER_W)));
    }

    // Basis vectors = model axes expressed in screen space (length = scale)
    const X = across.clone().divideScalar(MODEL_SHOULDER_W);
    const Y = S.clone().sub(H).divideScalar(MODEL_TORSO_H);
    const Z = new THREE.Vector3(0, 0, Y.length());          // depth scale ≈ height scale
    this.fitted = { X, Y, Z, C: S.clone().add(H).multiplyScalar(0.5) };

    // Head: put the brain between the ears (or above the nose), via M⁻¹
    const earsVisible = lm[L_EAR].visibility > 0.5 && lm[R_EAR].visibility > 0.5;
    const headSrc = earsVisible
      ? this._toWorld(lm[L_EAR], a, new THREE.Vector3()).add(this._toWorld(lm[R_EAR], a, new THREE.Vector3())).multiplyScalar(0.5)
      : nose;
    this.headWorld = this._smoothed('head', headSrc);
    this.headLift = earsVisible ? 0.035 : 0.07; // brain centre sits above ears / well above the nose
    return true;
  }

  _applyMatrix() {
    if (!this.fitted) return;
    const { X, Y, Z, C } = this.fitted;
    // Ease-out-back "pop" as the organs appear
    const e = this.appear;
    const s = e < 1 ? 1 - Math.pow(1 - e, 3) * (1 - 1.7 * e) : 1;
    // M = T(C) · Basis(X,Y,Z)·s · T(−pivot)
    this.M.makeBasis(X.clone().multiplyScalar(s), Y.clone().multiplyScalar(s), Z.clone().multiplyScalar(s));
    this.M.setPosition(C);
    this.M.multiply(this._tmp.makeTranslation(-MODEL_PIVOT.x, -MODEL_PIVOT.y, -MODEL_PIVOT.z));
    const g = this.body.group;
    g.matrix.copy(this.M);
    g.matrixWorldNeedsUpdate = true;

    // Brain: world → body-local using the inverse matrix
    if (this.headWorld && s > 0.5) {
      const local = this.headWorld.clone().applyMatrix4(this._tmp.copy(this.M).invert());
      // follow the real head (it can be offset/tilted from the torso axis)
      this.body.organs.brain.home.set(local.x, local.y + this.headLift, 0);
    }
  }
}
