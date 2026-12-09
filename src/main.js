// =====================================================================
// main.js – scene, renderer, lights, desktop (3D) mode, mode switching.
//
// Modes:   'start' → 'desktop' | 'ar' | 'vr'
// One renderer + one scene is shared by all modes; each mode just shows
// or hides groups and changes the camera rig.
// =====================================================================
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Body } from './body.js';
import { UI } from './ui.js';
import { ARMode } from './arMode.js';
import { VRMode } from './vrMode.js';
import { CamARMode } from './camAR.js';
import './style.css';

// ---------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }); // alpha → AR camera feed shows through
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2)); // cap for phone performance
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.xr.enabled = true;                 // allow WebXR sessions
document.body.prepend(renderer.domElement);

// ---------------------------------------------------------------------
// Scene + camera rig
// The camera lives inside a "rig" group. In VR we move the RIG along the
// blood vessel; the headset then adds head motion on top (hierarchy!).
// ---------------------------------------------------------------------
const scene = new THREE.Scene();
const BG = new THREE.Color('#eef7f7');
scene.background = BG;

const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.01, 200);
const rig = new THREE.Group();
rig.add(camera);
scene.add(rig);
const DESKTOP_CAM = new THREE.Vector3(0.6, 1.35, 2.3);
const DESKTOP_TARGET = new THREE.Vector3(0, 1.1, 0);
camera.position.copy(DESKTOP_CAM);

// ---------------------------------------------------------------------
// Lighting (CG concept): ambient-like hemisphere + directional key light
// + soft fill. The VR heart has its own point light (vrMode.js).
// ---------------------------------------------------------------------
const desktopLights = new THREE.Group();
desktopLights.add(new THREE.HemisphereLight(0xffffff, 0x8fb8b8, 1.6)); // sky / ground "ambient"
const key = new THREE.DirectionalLight(0xffffff, 2.2);
key.position.set(2, 4, 3);
const fill = new THREE.DirectionalLight(0xbfe9ff, 0.8);
fill.position.set(-3, 2, -2);
desktopLights.add(key, fill);
scene.add(desktopLights);

// Soft floor disc so the body doesn't float (desktop only)
const floor = new THREE.Mesh(
  new THREE.CircleGeometry(0.8, 40).rotateX(-Math.PI / 2),
  new THREE.MeshBasicMaterial({ color: '#cfe9e7', transparent: true, opacity: 0.6 })
);
scene.add(floor);

// ---------------------------------------------------------------------
// Body + UI
// ---------------------------------------------------------------------
const body = new Body();
scene.add(body.group);
const ui = new UI();

// Orbit controls for desktop mode
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.copy(DESKTOP_TARGET);
controls.enableDamping = true;
controls.minDistance = 0.4;
controls.maxDistance = 5;
controls.autoRotate = true;       // slow spin behind the start screen
controls.autoRotateSpeed = 0.8;
controls.update();

// ---------------------------------------------------------------------
// RAYCASTING (CG concept): shoot a ray from the camera through the mouse
// position, find the nearest organ mesh it hits.
// ---------------------------------------------------------------------
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();

// Shared by desktop (mouse ray) and AR (controller ray)
function pickOrgan(ray) {
  raycaster.ray.copy(ray);
  const hits = raycaster.intersectObjects(body.selectables, false);
  for (const h of hits) {
    const id = body.organFromObject(h.object); // null if hidden layer
    if (id) return id;
  }
  return null;
}

function onOrganPicked(id) {
  if (!id) return;
  body.select(id);
  if (ui.quiz.active) ui.answer(id);
  else ui.showInfo(id);
}

// Click = pointer up close to where it went down (so orbit drags don't select)
let downPos = null;
renderer.domElement.addEventListener('pointerdown', (e) => (downPos = { x: e.clientX, y: e.clientY }));
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!downPos || Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > 6) return;
  ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  if (mode === 'desktop' || mode === 'camar') {
    // Camera AR renders with its own orthographic camera
    raycaster.setFromCamera(ndc, mode === 'camar' ? camAR.camera : camera);
    const id = pickOrgan(raycaster.ray);
    if (id) onOrganPicked(id);
    else if (!ui.quiz.active) { body.clearSelection(); ui.hideInfo(); }
  } else if (mode === 'vr') {
    vr.clickAt(ndc); // desktop preview of the VR journey
  }
});

// ---------------------------------------------------------------------
// UI events
// ---------------------------------------------------------------------
ui.on('layer', (name, on) => body.setLayerVisible(name, on));
ui.on('explode', () => ui.setExploded(body.toggleExplode()));
ui.on('labels', (on) => body.setLabelsVisible(on));
ui.on('deselect', () => body.clearSelection());
ui.on('quiz-start', () => {
  // Make sure organs are visible, then quiz on whatever can be seen
  body.setLayerVisible('organs', true);
  ui.setLayerButton('organs', true);
  body.clearSelection();
  ui.startQuiz(body.visibleOrganIds());
});
ui.on('quiz-end', () => body.clearSelection());

// ---------------------------------------------------------------------
// MODE SWITCHING
// ---------------------------------------------------------------------
let mode = 'start';

const ar = new ARMode({
  renderer, scene, rig, camera, body, ui,
  overlay: document.getElementById('overlay'),
  pickOrgan, onOrganPicked,
  onEnd: () => enterDesktop(),
});

const vr = new VRMode({
  renderer, scene, rig, camera, body,
  hide: [body.group, desktopLights, floor],
  onEnd: () => enterDesktop(),
});

const camAR = new CamARMode({ renderer, scene, body, ui });

let vrSupported = false;
let arSupported = false;

function resetDesktopCamera() {
  rig.position.set(0, 0, 0);
  rig.quaternion.identity();
  camera.position.copy(DESKTOP_CAM);
  camera.quaternion.identity();
  controls.target.copy(DESKTOP_TARGET);
  controls.update();
}

function enterDesktop() {
  if (mode === 'camar') camAR.stop();
  mode = 'desktop';
  scene.background = BG;
  floor.visible = true;
  controls.enabled = true;
  controls.autoRotate = false;
  resetDesktopCamera();
  ui.showHUD('desktop');
}

async function start(which) {
  ui.hideInfo();
  body.clearSelection();
  if (which === 'desktop') return enterDesktop();

  // No WebXR AR on this device (e.g. a Mac / iPhone) → camera body tracking
  if (which === 'ar' && !arSupported) which = 'camar';

  if (which === 'camar') {
    try {
      controls.enabled = false;
      floor.visible = false;
      ui.showHUD('camar');
      mode = 'camar';
      await camAR.start();
    } catch (err) {
      console.error(err);
      ui.toast('Could not start the camera: ' + err.message, 'bad', 3500);
      enterDesktop();
    }
    return;
  }

  if (which === 'ar') {
    try {
      controls.enabled = false;
      floor.visible = false;
      ui.showHUD('ar');
      mode = 'ar';
      await ar.start();
    } catch (err) {
      console.error(err);
      ui.toast('Could not start AR: ' + err.message, 'bad', 3000);
      enterDesktop();
    }
    return;
  }

  // VR (headset/Cardboard) or the desktop preview of the journey
  try {
    controls.enabled = false;
    ui.endQuiz();
    mode = 'vr';
    ui.showHUD('vr');
    // No headset (WebXR VR unsupported) → run the journey in the browser
    const inBrowser = which === 'vr-preview' || !vrSupported;
    await vr.start(inBrowser);
    if (!inBrowser) document.getElementById('vr-controls').classList.add('hidden');
  } catch (err) {
    console.error(err);
    ui.toast('Could not start VR: ' + err.message, 'bad', 3000);
    enterDesktop();
  }
}

ui.on('start', start);
ui.on('cam-exit', () => enterDesktop());
ui.on('gyro', () => vr.setGyro(!vr.gyroOn));
ui.on('cardboard', () => vr.setStereo(!vr.stereoOn));
ui.on('back', () => {
  if (mode === 'vr') vr.stop();
  if (mode === 'camar') camAR.stop();
  mode = 'start';
  controls.enabled = true;
  controls.autoRotate = true;
  resetDesktopCamera();
  ui.showStart();
});

// Check XR support and enable/disable buttons
(async () => {
  const [arOK, vrOK] = await Promise.all([ARMode.isSupported(), VRMode.isSupported()]);
  arSupported = arOK;
  vrSupported = vrOK;
  ui.setSupport({ ar: arOK, vr: vrOK, camera: CamARMode.isSupported() });
})();

// ---------------------------------------------------------------------
// Resize + render loop (setAnimationLoop also drives XR frames)
// ---------------------------------------------------------------------
window.addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

const clock = new THREE.Timer(); // (THREE.Clock is deprecated)
renderer.setAnimationLoop((time, frame) => {
  clock.update(time);
  const dt = Math.min(clock.getDelta(), 0.05); // clamp big jumps (tab switch)
  const t = time / 1000;

  if (mode === 'vr') {
    vr.update(dt, t);
    vr.render(scene, camera); // normal or Cardboard split-screen
    return;
  }
  if (mode === 'camar') {
    camAR.update(dt, t);
    renderer.render(scene, camAR.camera);
    return;
  }
  {
    if (mode === 'ar') ar.update(frame);
    body.update(dt, t);
    if (controls.enabled) controls.update();
  }
  renderer.render(scene, camera);
});

// Shortcut for testing/demos: ?mode=desktop or ?mode=vr-preview starts directly
const autoMode = new URLSearchParams(location.search).get('mode');
if (['desktop', 'vr-preview', 'camar'].includes(autoMode)) start(autoMode);
