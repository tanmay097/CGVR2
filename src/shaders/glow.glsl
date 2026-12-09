// =====================================================================
// FRESNEL GLOW SHADER  (CG concept: custom GLSL shader)
// One file holds both stages; body.js splits it at the FRAGMENT marker line below.
//
// Fresnel effect: surfaces seen "edge-on" (normal perpendicular to the
// view direction) glow most; surfaces facing the camera glow least.
//      fresnel = (1 - dot(N, V)) ^ power
// =====================================================================

// ----------------------------- VERTEX --------------------------------
uniform float uInflate;      // push the glow shell slightly outwards
varying vec3 vNormal;        // normal in view space
varying vec3 vViewDir;       // direction from surface to camera (view space)

void main() {
  // Inflate along the normal so the glow shell surrounds the organ
  vec3 p = position + normal * uInflate;
  vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
  vNormal  = normalize(normalMatrix * normal);
  vViewDir = normalize(-mvPosition.xyz);   // camera sits at origin in view space
  gl_Position = projectionMatrix * mvPosition;
}

//#FRAGMENT
// ---------------------------- FRAGMENT -------------------------------
uniform vec3  uColor;
uniform float uPower;      // higher = thinner rim
uniform float uIntensity;
uniform float uTime;
varying vec3 vNormal;
varying vec3 vViewDir;

void main() {
  float ndv = max(dot(normalize(vNormal), normalize(vViewDir)), 0.0);
  float fresnel = pow(1.0 - ndv, uPower);
  float pulse = 0.75 + 0.25 * sin(uTime * 4.0);      // gentle "breathing" glow
  vec3 col = uColor * fresnel * uIntensity * pulse;
  gl_FragColor = vec4(col, fresnel);                 // drawn with additive blending
}
