# Human Body Explorer — WebAR + WebVR (Three.js)

Explore human anatomy in the browser, with nothing to install:

| Mode | Device | What you do |
|---|---|---|
| **3D** | Any browser | Orbit/zoom, click organs, layers, exploded view, quiz |
| **AR (WebXR)** | Android Chrome (ARCore) | Place a 45 cm body on a real table, tap organs, pinch/twist |
| **AR (camera body tracking)** | Mac + iPhone Continuity Camera, any webcam, iPhone Safari | Point the camera at a real person and the organs are fitted onto their body live |
| **VR (WebXR)** | Quest / Android Cardboard / any WebXR headset | **Guided body tour** of every organ with labels and info cards, then ride a blood vessel from the arm into the beating heart |
| **VR (in-browser)** | Any browser, iPhone included | Same journey with mouse/touch/gyro look and a 👓 Cardboard split-screen option |

**Enter AR** and **Enter VR** pick the right version automatically: WebXR if the device supports it, otherwise the camera AR or the in-browser VR.

Everything is **procedural geometry** (no downloaded models), so it loads instantly and stays low-poly for 60 fps on a mid-range phone.

---

## 1. Run locally

Requires Node 18+.

```bash
npm install
npm run dev
```

Vite prints two addresses, for example:

```
➜  Local:   https://localhost:5173/
➜  Network: https://192.168.1.23:5173/
```

Open the **Local** one on your laptop. The certificate is self-signed, so click **Advanced → Proceed**.

Shortcuts for testing: `https://localhost:5173/?mode=desktop` and `?mode=vr-preview` (the VR journey on desktop: drag to look, Space = pause, F = speed, R = restart, Esc = exit).

## 2. Test on an Android phone

WebXR only works on **HTTPS** ("secure context"). Pick one of these:

### Option A: same Wi-Fi (quickest)
1. Phone and laptop on the **same Wi-Fi**.
2. On the phone, open **Chrome** and go to the **Network** URL, e.g. `https://192.168.1.23:5173`.
3. At the certificate warning, tap **Advanced → Proceed**.
4. Make sure **Google Play Services for AR** (ARCore) is installed and up to date.
5. Tap **Enter AR**, allow camera access, move the phone slowly over a table until the teal ring appears, then tap.

> If Chrome still disables AR with a self-signed certificate, use Option B.

### Option B: ngrok (a real, trusted HTTPS certificate)
```bash
npm run dev                         # keep this running
ngrok http https://localhost:5173   # in a 2nd terminal
```
Open the `https://xxxx.ngrok-free.app` URL on the phone. `vite.config.js` already allows tunnel host names (`allowedHosts: true`).

### Option C: USB port-forwarding (no certificate warnings)
Enable USB debugging, plug in the phone, open `chrome://inspect/#devices` on the laptop → **Port forwarding** → `5173 → localhost:5173`. On the phone, open `https://localhost:5173`.

### Camera body-tracking AR (Mac + iPhone Continuity Camera)
1. iPhone and Mac signed in to the same Apple ID, with Wi-Fi and Bluetooth on. Mount the iPhone (landscape) near the Mac, **rear camera facing the person**.
2. Open `https://localhost:5173` in Chrome or Safari on the Mac → **Enter AR** → allow camera access.
3. The app picks the iPhone automatically when it shows up as a camera; otherwise choose it in the camera dropdown. **⇋ Mirror** flips the selfie view (it is on by default for the built-in webcam and off for the iPhone).
4. Stand so the **head to hips** are in view. The scanning line disappears and the organs pop onto the body. They follow the person as they move, lean and turn. Tap an organ for info; Explode, Quiz and the layer buttons all work.

The pose model (`public/models/pose_landmarker_lite.task`) and the MediaPipe WASM files (`public/mediapipe/`) are served locally, so this works offline.

### VR
- **Quest:** open the Network/ngrok URL in the Quest Browser → **Enter VR**. Trigger = press a button / pause, grip = change speed.
- **No headset / iPhone:** **Enter VR** starts the in-browser journey. On a phone, tap **📱 Gyro look** to look around by moving the phone, or **👓 Cardboard** for split-screen stereo (look at a button for 1.5 s, or tap the screen, to press it).
- **Cardboard (Android WebXR):** Android Chrome → **Enter VR** → put the phone in the viewer. Look at a 3D button for 1.5 s (gaze dwell) to press it, or tap the screen to pause.

## 3. Project structure

```
index.html            start screen + all HTML UI (also the AR DOM overlay)
vite.config.js        HTTPS dev server (basic-ssl) reachable on the LAN
src/
  main.js             renderer, scene, lights, camera rig, desktop mode, raycasting, mode switching
  body.js             procedural body: layers, organs, explode, heartbeat, breathing, labels, glow
  arMode.js           immersive-ar: hit-test reticle, placement, tap-to-select, pinch/twist
  camAR.js            camera AR: webcam/Continuity Camera + MediaPipe Pose → organs fitted onto a real person
  vrMode.js           immersive-vr: stages (tour → vessel → heart), instanced blood cells, heart interior, gaze/controllers
  vrTour.js           VR guided body tour: giant body, camera flies organ to organ, sub-part labels, info card
  ui.js               info panel, layer buttons, quiz, toasts (pure DOM, no Three.js)
  style.css           white/teal medical theme, mobile layout
  shaders/glow.glsl   custom fresnel glow shader (vertex + fragment)
  data/organs.json    names, systems, colours, functions, 3 facts per organ
```

## 4. Computer graphics concepts (for the viva)

| Concept | Where | How it works |
|---|---|---|
| **Hierarchical transformations** | `body.js` (`Body` constructor, `_makeOrgan`) | Scene graph: `body → layer (skin/muscles/skeleton/organs) → system (digestive…) → organ group → mesh → glow`. Each node's world matrix = parent world × local. AR scales and rotates **only** the `body` group and everything follows. The heartbeat scales a pivot inside the heart group, and the glow (a child) pulses with it for free. VR valve leaflets: `valve → hinge pivot → leaflet`. |
| **Raycasting / picking** | `main.js` `pickOrgan()`, `arMode.js` `_onSelect()`, `vrMode.js` `_raycastButtons()` | Desktop: mouse → NDC (−1…1) → `raycaster.setFromCamera` → ray–triangle tests → nearest hit. AR: the ray comes from the tap's `targetRaySpace` (controller `matrixWorld`). VR: controller ray or the gaze ray from the head. `organFromObject()` walks up the parents to find the organ id and skips hidden layers (the raycaster ignores `.visible`). |
| **PBR shading** | every `MeshStandardMaterial` | Metalness/roughness model (Cook-Torrance BRDF). Wet organs (heart, liver) have low roughness, lungs and bone high roughness. ACES tone mapping in `main.js`. |
| **Transparency & depth sorting** | `body.js` `_buildSkin`, `_buildMuscles` | Transparent meshes are drawn **after** opaque ones, sorted back to front. `depthWrite:false` keeps the skin from hiding organs behind it. `renderOrder` (muscles 1, skin 2) fixes the order between the two layers. `FrontSide` only, so a shell doesn't blend its inside faces twice. |
| **Custom GLSL shader** | `shaders/glow.glsl`, `body.js` `glowMaterial` | Fresnel rim: `pow(1 − dot(N, V), power)`. Vertex stage inflates along the normal. Fragment stage uses additive blending and pulses with `uTime`. Selected organ meshes get a glow child mesh with this material. |
| **Instanced rendering** | `vrMode.js` `_buildCells` / `_updateCells`, `body.js` spine | 500 red blood cells = 1 geometry + 1 material + 500 matrices → **one draw call**. Matrices are updated each frame (`DynamicDrawUsage`), with a per-instance colour (`setColorAt`). The 24 vertebrae use the same idea. |
| **Camera path along a spline** | `vrMode.js` `_buildVessel`, `_placeRigOnCurve` | `CatmullRomCurve3` passes through its control points. Arc-length sampling (`getSpacedPoints`) gives constant speed. `Matrix4.lookAt(pos, ahead, up)` gives the orientation, and `slerp` smooths the turns. The rig moves; the headset adds head rotation on top. |
| **Sweep surfaces** | `TubeGeometry` (vessel, stomach, intestines), `LatheGeometry` (blood cells) | Tube = a circle swept along a curve using Frenet frames. Lathe = a 2D profile revolved around Y (biconcave disc). The vessel uses `side: BackSide` so you see it from inside. |
| **Frenet frames** | `vrMode.js` `_updateCells` | Tangent, normal and binormal at each curve sample place cells at (angle, radius) inside the vessel's cross-section. |
| **Lighting** | `main.js` (hemisphere + 2 directional), `vrMode.js` (head-lamp point light, heart point light) | Hemisphere = sky/ground ambient. Directional = key + fill. A point light inside the heart pulses with ventricular systole. A rig-attached point light lights the nearby vessel walls (inverse-square decay). |
| **Fog** | `vrMode.js` `start()` | `FogExp2` blends distant fragments into the background, which hides the end of the tube and gives depth. |
| **Billboarding** | `body.js` `createLabel()` | `THREE.Sprite` replaces its rotation with the camera's every frame, so labels always face the viewer. `depthTest:false` keeps them readable through the skin. |
| **Procedural modelling** | `body.js` brain | Vertex displacement with a product of sines makes the brain folds. Normals are recomputed afterwards. |
| **Animation** | `body.js` `update()`, `vrMode.js` `_updateHeart()` | Heart: 72 bpm = 1.2 Hz, with two Gaussian bumps for "lub-dub". Lungs: 0.25 Hz cosine. Explode: exponential smoothing plus smoothstep easing of `home + dir·d`. VR heart: full cardiac cycle (atrial systole → ventricular systole → diastole) driving chamber scale and valve open/close. |
| **Keyframed camera animation (VR tour)** | `vrTour.js` `goTo`, `update` | Each stop's viewpoint = organ centre (body-local → world via `localToWorld`) + view direction × distance; the orientation comes from `Matrix4.lookAt`. The rig flies between stops with position LERP and rotation SLERP on a smoothstep curve. |
| **Material swapping / ghosting** | `vrTour.js` `_setFocus`, `_ghost` | Non-focused organs swap to cached transparent clones of their materials (opacity 0.14, `depthWrite:false`), so the focused organ stands out. |
| **Text → texture** | `vrTour.js` `_drawCard` | The info card is drawn (with word wrap) on a 2D canvas and uploaded as a `CanvasTexture` on a plane attached to the camera rig, so it is always in view. |
| **Affine transform from landmarks** | `camAR.js` `_fit`, `_applyMatrix` | The body's model matrix is built straight from tracked joints: `M = T(torso centre) · [X Y Z] · T(−model pivot)`. X = right→left shoulder vector / model shoulder width, Y = hip→shoulder vector / model torso height. A mirrored camera image gives det(M) < 0, which reflects the organs so the liver stays on the person's right (Three.js flips the triangle winding for negative determinants). |
| **Inverse transform** | `camAR.js` `_applyMatrix` | The ear midpoint (world) × M⁻¹ gives the head position in body-local space, which places the brain inside the real head even when the head tilts away from the torso axis. |
| **Orthographic projection / video see-through AR** | `camAR.js` `_fitCamera` | 1 world unit = video height, and the ortho frustum reproduces CSS `object-fit: cover`, so 2D landmarks (0–1) map exactly onto the live video behind the transparent canvas. |
| **Temporal filtering** | `camAR.js` `_smoothed` | An exponential moving average on the landmarks removes jitter. The "pop-in" scale uses an ease-out-back curve. |
| **Stereo rendering** | `vrMode.js` `setStereo` | `StereoEffect` renders the scene twice from two cameras 64 mm apart (binocular disparity → depth) for Cardboard on devices without WebXR. |
| **Sensor → rotation** | `vrMode.js` `_applyGyro` | Device-orientation Euler angles (α, β, γ) → quaternion, rotated −90° about X (camera looks out of the back of the phone), then compensated for screen rotation. |
| **WebXR** | `arMode.js`, `vrMode.js` | `immersive-ar` with `hit-test` and `dom-overlay`; `immersive-vr` with a `local` reference space. Uses `renderer.xr.setSession`, `setAnimationLoop`, controller `select`/`squeeze` events and foveated rendering. |

## 5. Performance notes (60 fps on mid-range Android)
- Every mesh is low-poly (spheres 14–32 segments, tubes 6–14 radial segments). The whole body is only a few thousand triangles.
- Blood cells and vertebrae are instanced (one draw call each).
- Pixel ratio is capped at 2, there are no shadow maps, and textures are tiny canvas textures (64–128 px).
- VR uses foveated rendering and pre-sampled curve points, so no curve maths runs per cell per frame.
- Three.js is bundled by Vite (npm package rather than a CDN), so the app also works offline on the LAN.

## 6. Controls summary
- **3D:** drag = orbit, scroll/pinch = zoom, click = select organ, toolbar = layers / explode / labels / quiz.
- **AR:** tap = place, tap an organ = info, pinch = scale, two-finger twist = rotate. Buttons: ± scale, ⟲⟳ rotate, 📍 move, Exit AR.
- **VR tour (first stage):** 10 stops: overview → brain → lungs → heart → liver → stomach → kidneys → intestines → skeleton → "Into the bloodstream". Buttons: ◀ Prev, ⏸/▶ Auto (auto-advance every 15 s), Next ▶, 🩸 Journey, ✕ Exit. Point the controller at (or click) any organ to jump to it. Desktop keys: ← → stops, J journey, T tour.
- **VR journey:** trigger/tap = press a button (or pause if not pointing at one), grip = speed (1×/2×/4×), 1.5 s gaze = press (Cardboard). Buttons: Pause, Speed, Restart, 🧍 Tour, Exit.
