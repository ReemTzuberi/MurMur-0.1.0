// A holographic talking head for Jarvis, built from a sphere: no model files to download.
// Faceted (flat-shaded) like a low-poly scan, with glowing eyes and a jaw that moves with the voice.
import * as THREE from "three";

const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const g = (x: number, c: number, w: number) => Math.exp(-((x - c) * (x - c)) / (w * w));

/** Unit-sphere point (y up, z towards the viewer) → head surface. `m` opens the mouth (0–1). */
export function headPoint(x: number, y: number, z: number, m: number): [number, number, number] {
  let X = x * 0.74, Y = y * 0.98, Z = z * 0.86;
  if (z < 0) Z *= 1.1; // fuller back of the skull
  const low = ss(0.08, -1, y); // 0 above the cheeks → 1 at the chin
  X *= 1 - 0.3 * low + 0.06 * g(y, -0.5, 0.18); // narrower towards the chin, but a real jaw angle
  if (z > 0) Z *= 1 - 0.1 * low;
  Y -= 0.06 * low * low;
  if (y > 0.35 && z > 0) Z *= 1 - 0.07 * ss(0.35, 0.95, y); // forehead slopes back
  X *= 1 - 0.05 * g(y, 0.22, 0.12); // temples

  const front = ss(0.25, 0.75, z);
  const ax = Math.abs(x);
  // nose: ridge, tip and wings
  Z += front * (0.15 * g(x, 0, 0.075) * g(y, -0.1, 0.19) + 0.09 * g(x, 0, 0.1) * g(y, -0.29, 0.07) + 0.035 * g(ax, 0.1, 0.05) * g(y, -0.3, 0.05));
  // eye sockets and brow
  Z -= front * 0.075 * g(ax, 0.29, 0.12) * g(y, 0.1, 0.085);
  Z += front * 0.04 * g(y, 0.235, 0.05) * ss(0.62, 0.1, ax);
  // cheekbones
  Z += front * 0.03 * g(ax, 0.42, 0.12) * g(y, -0.08, 0.12);
  // lips, groove between them and the chin
  const lip = front * g(x, 0, 0.17);
  Z += 0.04 * g(y, -0.465, 0.035) * lip + 0.045 * g(y, -0.575, 0.04) * lip - 0.03 * g(y, -0.52, 0.016) * lip;
  Z += front * 0.045 * g(y, -0.84, 0.08) * g(x, 0, 0.22);
  // jaw: everything below the mouth line swings down and back
  const jaw = ss(-0.5, -0.56, y) * ss(0.48, 0.16, ax) * ss(-0.3, 0.35, z);
  Y -= m * 0.12 * jaw;
  Z -= m * 0.035 * jaw;
  Y += m * 0.012 * g(y, -0.465, 0.03) * lip;
  return [X, Y, Z];
}

const VERT = /* glsl */ `
varying vec3 vN; varying vec3 vObj;
void main() {
  vN = normalize(normalMatrix * normal);
  vObj = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const FRAG = /* glsl */ `
uniform vec3 uColor; uniform float uTime; uniform float uGlow;
varying vec3 vN; varying vec3 vObj;
void main() {
  vec3 n = normalize(vN);
  float fres = pow(1.0 - abs(n.z), 2.2);
  float diff = max(dot(n, normalize(vec3(-0.35, 0.45, 0.82))), 0.0);
  float rim = max(dot(n, normalize(vec3(0.7, 0.1, 0.3))), 0.0);
  float scan = 0.95 + 0.05 * sin(vObj.y * 220.0 - uTime * 5.0);
  float sweep = smoothstep(0.06, 0.0, abs(fract(vObj.y * 0.35 - uTime * 0.18) - 0.5));
  vec3 col = uColor * (0.28 + diff * 0.95 + rim * 0.3) * scan;
  col += vec3(0.55, 0.85, 1.0) * fres * 0.7 * uGlow + uColor * sweep * 0.35;
  gl_FragColor = vec4(col, 0.96);
}`;

export interface Head {
  group: THREE.Group;
  /** t in ms; mouth 0–1; look in -1…1 screen space; accent as "r,g,b". */
  update(t: number, mouth: number, look: [number, number], glow: number): void;
  setColor(rgb: string): void;
}

export function buildHead(rgb: string): Head {
  const group = new THREE.Group();
  const head = new THREE.Group();
  group.add(head);

  const uniforms = { uColor: { value: new THREE.Color(`rgb(${rgb})`) }, uTime: { value: 0 }, uGlow: { value: 1 } };
  const mat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms, transparent: true });

  // Faceted surface: non-indexed so every triangle gets its own flat normal.
  const sphere = new THREE.SphereGeometry(1, 72, 56).toNonIndexed();
  sphere.rotateY(-Math.PI / 2); // put the sphere's seam at the back
  const base = Float32Array.from(sphere.getAttribute("position").array as Float32Array);
  const pos = sphere.getAttribute("position") as THREE.BufferAttribute;
  const nrm = () => sphere.getAttribute("normal") as THREE.BufferAttribute;
  const a = pos.array as Float32Array;
  for (let i = 0; i < base.length; i += 3) {
    const [X, Y, Z] = headPoint(base[i], base[i + 1], base[i + 2], 0);
    a[i] = X; a[i + 1] = Y; a[i + 2] = Z;
  }
  sphere.computeVertexNormals();
  // Only the lips and jaw move when it talks: remember those triangles and redo just them.
  const moving: number[] = [];
  for (let t = 0; t < base.length / 9; t++) {
    for (let v = 0; v < 3; v++) {
      const i = t * 9 + v * 3;
      if (base[i + 1] < -0.33 && base[i + 2] > -0.35 && Math.abs(base[i]) < 0.62) { moving.push(t); break; }
    }
  }
  let lastMouth = 0;
  const ab = new THREE.Vector3(), ac = new THREE.Vector3();
  const shape = (m: number) => {
    const n = nrm().array as Float32Array;
    for (const t of moving) {
      const o = t * 9;
      for (let v = 0; v < 3; v++) {
        const i = o + v * 3;
        const [X, Y, Z] = headPoint(base[i], base[i + 1], base[i + 2], m);
        a[i] = X; a[i + 1] = Y; a[i + 2] = Z;
      }
      ab.set(a[o + 3] - a[o], a[o + 4] - a[o + 1], a[o + 5] - a[o + 2]);
      ac.set(a[o + 6] - a[o], a[o + 7] - a[o + 1], a[o + 8] - a[o + 2]);
      ab.cross(ac).normalize();
      for (let v = 0; v < 3; v++) { n[o + v * 3] = ab.x; n[o + v * 3 + 1] = ab.y; n[o + v * 3 + 2] = ab.z; }
    }
    pos.needsUpdate = true;
    nrm().needsUpdate = true;
    lastMouth = m;
  };
  const face = new THREE.Mesh(sphere, mat);
  head.add(face);

  // neck and the striped base it stands on
  const neckGeo = new THREE.CylinderGeometry(0.3, 0.36, 0.75, 40, 6, true).toNonIndexed();
  neckGeo.computeVertexNormals();
  const neck = new THREE.Mesh(neckGeo, mat);
  neck.position.set(0, -1.12, -0.12);
  group.add(neck);
  const lineMat = new THREE.LineBasicMaterial({ color: new THREE.Color(`rgb(${rgb})`), transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false });
  for (let i = 0; i < 7; i++) {
    const r = 0.38 + i * 0.045;
    const pts = new THREE.EllipseCurve(0, 0, r, r * 0.32, 0, Math.PI * 2).getPoints(64).map((p) => new THREE.Vector3(p.x, 0, p.y));
    const ring = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), lineMat);
    ring.position.set(0, -1.5 - i * 0.035, -0.12);
    group.add(ring);
  }

  // glowing eyes, sitting in the sockets
  const eyeMat = new THREE.MeshBasicMaterial({ color: new THREE.Color("rgb(255,170,60)") });
  const glowTex = (() => {
    const c = document.createElement("canvas"); c.width = c.height = 64;
    const x = c.getContext("2d")!; const gr = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, "rgba(255,200,120,1)"); gr.addColorStop(0.3, "rgba(255,150,40,.55)"); gr.addColorStop(1, "rgba(255,120,0,0)");
    x.fillStyle = gr; x.fillRect(0, 0, 64, 64); return new THREE.CanvasTexture(c);
  })();
  const eyes: THREE.Group[] = [];
  for (const sx of [-1, 1]) {
    const ex = sx * 0.29, ey = 0.1, ez = Math.sqrt(1 - ex * ex - ey * ey);
    const [X, Y, Z] = headPoint(ex, ey, ez, 0);
    const eye = new THREE.Group();
    eye.position.set(X, Y, Z + 0.01);
    eye.add(new THREE.Mesh(new THREE.SphereGeometry(0.042, 16, 12), eyeMat));
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    glow.scale.set(0.26, 0.26, 1);
    glow.position.z = 0.03;
    eye.add(glow);
    head.add(eye);
    eyes.push(eye);
  }

  let nextBlink = 2500, blinkAt = -1;
  const look = { x: 0, y: 0 };
  return {
    group,
    setColor(c: string) {
      uniforms.uColor.value = new THREE.Color(`rgb(${c})`);
      lineMat.color = new THREE.Color(`rgb(${c})`);
    },
    update(t, mouth, target, glow) {
      uniforms.uTime.value = t / 1000;
      uniforms.uGlow.value = glow;
      if (Math.abs(mouth - lastMouth) > 0.02 || (mouth === 0 && lastMouth !== 0)) shape(mouth);
      // follow the pointer, with a slow idle drift on top
      look.x += (target[0] - look.x) * 0.06;
      look.y += (target[1] - look.y) * 0.06;
      head.rotation.y = look.x * 0.55 + Math.sin(t / 3100) * 0.06;
      head.rotation.x = -look.y * 0.3 + Math.sin(t / 2300) * 0.03 + mouth * 0.04;
      head.rotation.z = Math.sin(t / 4100) * 0.025;
      // blink every few seconds
      if (t > nextBlink && blinkAt < 0) { blinkAt = t; nextBlink = t + 2500 + Math.random() * 3500; }
      let open = 1;
      if (blinkAt >= 0) { const k = (t - blinkAt) / 160; open = k < 1 ? Math.abs(1 - 2 * k) : 1; if (k >= 1) blinkAt = -1; }
      for (const e of eyes) e.scale.y = Math.max(0.08, open);
    },
  };
}
