// The Earth used by the World view and the VR globe: real satellite pictures from NASA,
// a day/night shade from the real sun position, country borders, live markers, and sharp
// satellite close-ups of a selected country.
import * as THREE from "three";
import COUNTRIES from "./countries.json";
import { LAND_B64, LAND_H, LAND_W } from "./landmask";

export interface Country { n: string; iso: string; c: [number, number]; b: [number, number, number, number]; r: number[][][]; pop: number; cont: string }
export const countries = COUNTRIES as unknown as Country[];

export interface Quake { lat: number; lon: number; mag: number; depth_km: number; place: string; time: number; url: string }
export interface WEvent { id: string; kind: string; title: string; lat: number; lon: number; date: string; url: string }
export interface Plane { id: string; call: string; lat: number; lon: number; alt_ft: number; speed_kt: number; heading: number; model: string; origin: string }
export interface News { title: string; source: string; link: string; published: string }
export interface Feed { quakes: Quake[]; events: WEvent[]; incidents: News[]; errors: string[] }

const D = Math.PI / 180;
/** Latitude/longitude → point on a sphere (y up; longitude 0 faces +x… same as three's SphereGeometry UVs). */
export function ll(lat: number, lon: number, r = 1): THREE.Vector3 {
  const phi = (90 - lat) * D, th = (lon + 180) * D;
  return new THREE.Vector3(-r * Math.sin(phi) * Math.cos(th), r * Math.cos(phi), r * Math.sin(phi) * Math.sin(th));
}
export function toLatLon(v: THREE.Vector3): [number, number] {
  const n = v.clone().normalize();
  const lat = 90 - Math.acos(Math.max(-1, Math.min(1, n.y))) / D;
  let lon = Math.atan2(n.z, -n.x) / D - 180;
  if (lon < -180) lon += 360;
  return [lat, lon];
}

// ───────── countries ─────────
const ALIASES: Record<string, string> = {
  usa: "United States", us: "United States", america: "United States", "united states of america": "United States", uk: "United Kingdom", britain: "United Kingdom",
  england: "United Kingdom", scotland: "United Kingdom", "great britain": "United Kingdom", holland: "Netherlands", "the netherlands": "Netherlands",
  "south korea": "South Korea", korea: "South Korea", "north korea": "North Korea", russia: "Russia", "czech republic": "Czechia", czech: "Czechia",
  uae: "United Arab Emirates", emirates: "United Arab Emirates", drc: "DR Congo", congo: "Congo", burma: "Myanmar", "ivory coast": "Ivory Coast",
  persia: "Iran", swaziland: "Eswatini", "east timor": "Timor-Leste", palestine: "Palestine", "gaza": "Palestine", "west bank": "Palestine",
  ksa: "Saudi Arabia", "new zealand": "New Zealand", nz: "New Zealand", "south africa": "South Africa", "bosnia": "Bosnia and Herzegovina",
};
const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z ]/g, "").trim();
export function findCountry(q: string): Country | null {
  const n = norm(q).replace(/^the /, "");
  if (!n) return null;
  const alias = ALIASES[n];
  const exact = countries.find((c) => norm(c.n) === norm(alias ?? n) || c.iso.toLowerCase() === n);
  if (exact) return exact;
  return countries.find((c) => norm(c.n).startsWith(n)) ?? countries.find((c) => norm(c.n).includes(n)) ?? null;
}
export function searchCountries(q: string, max = 7): Country[] {
  const n = norm(q);
  if (!n) return [];
  const hits = countries.filter((c) => norm(c.n).includes(n) || c.iso.toLowerCase() === n);
  const a = ALIASES[n] ? countries.find((c) => c.n === ALIASES[n]) : null;
  const list = [...(a ? [a] : []), ...hits.sort((x, y) => Number(!norm(x.n).startsWith(n)) - Number(!norm(y.n).startsWith(n)) || y.pop - x.pop)];
  return [...new Set(list)].slice(0, max);
}
function inRing(lat: number, lon: number, ring: number[][]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export function countryAt(lat: number, lon: number): Country | null {
  for (const c of countries) {
    const [s, w, n, e] = c.b;
    if (lat < s - 0.5 || lat > n + 0.5 || lon < w - 0.5 || lon > e + 0.5) continue;
    if (c.r.some((ring) => inRing(lat, lon, ring))) return c;
  }
  return null;
}
/** Which country a headline is about (by name or a well-known alias), for placing news on the map. */
export function countryInText(text: string): Country | null {
  const t = ` ${norm(text)} `;
  let best: Country | null = null, bestLen = 0;
  for (const c of countries) {
    const k = norm(c.n);
    if (k.length > bestLen && t.includes(` ${k} `)) { best = c; bestLen = k.length; }
  }
  if (best) return best;
  for (const [alias, name] of Object.entries(ALIASES)) if (alias.length > 3 && t.includes(` ${alias} `)) return countries.find((c) => c.n === name) ?? null;
  for (const [demonym, name] of DEMONYMS) if (t.includes(` ${demonym} `)) return countries.find((c) => c.n === name) ?? null;
  return null;
}
const DEMONYMS: [string, string][] = [["american", "United States"], ["british", "United Kingdom"], ["chinese", "China"], ["indian", "India"], ["japanese", "Japan"], ["french", "France"], ["german", "Germany"],
  ["italian", "Italy"], ["spanish", "Spain"], ["russian", "Russia"], ["ukrainian", "Ukraine"], ["israeli", "Israel"], ["turkish", "Turkey"], ["brazilian", "Brazil"], ["mexican", "Mexico"],
  ["canadian", "Canada"], ["australian", "Australia"], ["iranian", "Iran"], ["pakistani", "Pakistan"], ["nigerian", "Nigeria"], ["egyptian", "Egypt"], ["indonesian", "Indonesia"], ["korean", "South Korea"]];

// ───────── base maps (NASA GIBS: free, open to apps) ─────────
export type BaseId = "satellite" | "clouds" | "night" | "holo";
export const BASES: { id: BaseId; label: string; note: string }[] = [
  { id: "satellite", label: "Satellite", note: "NASA Blue Marble" },
  { id: "clouds", label: "Today from orbit", note: "NASA NOAA-20, yesterday" },
  { id: "night", label: "Night lights", note: "NASA Black Marble" },
  { id: "holo", label: "Hologram", note: "" },
];
const GIBS = "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&CRS=EPSG:4326&BBOX=-90,-180,90,180&FORMAT=image/jpeg";
async function baseUrl(id: BaseId, w: number): Promise<string> {
  const size = `&WIDTH=${w}&HEIGHT=${w / 2}`;
  if (id === "satellite") return `${GIBS}${size}&LAYERS=BlueMarble_NextGeneration`;
  if (id === "night") return `${GIBS}${size}&LAYERS=VIIRS_Black_Marble`;
  // a daily picture can be missing for the newest day: try a few days back
  for (let back = 1; back <= 4; back++) {
    const d = new Date(Date.now() - back * 86400000).toISOString().slice(0, 10);
    const url = `${GIBS}${size}&LAYERS=VIIRS_NOAA20_CorrectedReflectance_TrueColor&TIME=${d}`;
    try {
      const b = await (await fetch(url)).blob();
      if (b.size > w * 20) return URL.createObjectURL(b);
    } catch { /* try the day before */ }
  }
  return `${GIBS}${size}&LAYERS=BlueMarble_NextGeneration`;
}

// ───────── shaders ─────────
const EARTH_V = `varying vec2 vUv; varying vec3 vN; varying vec3 vW;
void main(){ vUv = uv; vN = normalize(mat3(modelMatrix) * normal); vW = (modelMatrix * vec4(position,1.)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vW,1.); }`;
const EARTH_F = `uniform sampler2D uMap; uniform vec3 uSun; uniform float uShade; uniform float uHolo; uniform vec3 uTint; uniform vec3 uCam;
varying vec2 vUv; varying vec3 vN; varying vec3 vW;
void main(){
  vec3 n = normalize(vN);
  float day = smoothstep(-0.08, 0.18, dot(n, uSun));
  vec3 col = texture2D(uMap, vUv).rgb;
  col *= mix(1.0 - uShade * 0.78, 1.0, day);
  float rim = pow(1.0 - max(dot(n, normalize(uCam - vW)), 0.0), 3.0);
  vec3 holo = uTint * (0.05 + rim * 0.9);
  gl_FragColor = vec4(mix(col + uTint * rim * 0.35, holo, uHolo), 1.0);
}`;
const ATM_F = `uniform vec3 uTint; uniform vec3 uCam; varying vec3 vN; varying vec3 vW;
void main(){ float f = pow(1.0 - abs(dot(normalize(vN), normalize(uCam - vW))), 2.4); gl_FragColor = vec4(uTint, f * 0.75); }`;
const ATM_V = `varying vec3 vN; varying vec3 vW; void main(){ vN = normalize(mat3(modelMatrix) * normal); vW = (modelMatrix * vec4(position,1.)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vW,1.); }`;
const DOT_V = `attribute float size; attribute vec3 color; varying vec3 vC; uniform float uScale;
void main(){ vC = color; vec4 mv = modelViewMatrix * vec4(position,1.); gl_PointSize = size * uScale * clamp(2.4 / -mv.z, 0.75, 1.7); gl_Position = projectionMatrix * mv; }`;
const DOT_F = `varying vec3 vC; void main(){ vec2 p = gl_PointCoord - 0.5; float d = length(p); if (d > 0.5) discard;
  float core = smoothstep(0.5, 0.18, d); float ring = smoothstep(0.5, 0.42, d) * smoothstep(0.30, 0.40, d);
  gl_FragColor = vec4(vC * (0.55 + core * 0.7) + ring * 0.4, max(core * 0.95, ring)); }`;

/** Where the sun is overhead right now (for the day/night line). */
export function sunDirection(date = new Date()): THREE.Vector3 {
  const day = (Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) - Date.UTC(date.getUTCFullYear(), 0, 0)) / 86400000;
  const decl = -23.44 * Math.cos((2 * Math.PI / 365) * (day + 10));
  const hours = date.getUTCHours() + date.getUTCMinutes() / 60;
  return ll(decl, (12 - hours) * 15).normalize();
}

export interface Layer { id: string; label: string; color: string; count: number; visible: boolean }
export interface Pick { layer: string; index: number }

export class Globe {
  readonly group = new THREE.Group(); // spins with the Earth
  private earthMat: THREE.ShaderMaterial;
  private atmMat: THREE.ShaderMaterial;
  readonly earth: THREE.Mesh;
  private dots = new Map<string, THREE.Points>();
  private planes: THREE.InstancedMesh | null = null;
  private planeData: Plane[] = [];
  private borders: THREE.LineSegments;
  private outline: THREE.Group = new THREE.Group();
  private closeup: THREE.Mesh | null = null;
  private landDots: THREE.Points;
  private pulses: { mesh: THREE.Mesh; born: number }[] = [];
  base: BaseId = "satellite";
  private texSize: number;
  private loader = new THREE.TextureLoader();
  tint: THREE.Color;

  constructor(opts: { texSize?: number; tint?: string } = {}) {
    this.texSize = opts.texSize ?? 4096;
    this.tint = new THREE.Color(`rgb(${opts.tint ?? "90,216,255"})`);
    this.loader.setCrossOrigin("anonymous");
    const blank = new THREE.DataTexture(new Uint8Array([10, 30, 50, 255]), 1, 1); blank.needsUpdate = true;
    this.earthMat = new THREE.ShaderMaterial({
      vertexShader: EARTH_V, fragmentShader: EARTH_F,
      uniforms: { uMap: { value: blank }, uSun: { value: new THREE.Vector3(1, 0, 0) }, uShade: { value: 1 }, uHolo: { value: 0 }, uTint: { value: this.tint }, uCam: { value: new THREE.Vector3(0, 0, 3) } },
    });
    this.earth = new THREE.Mesh(new THREE.SphereGeometry(1, 128, 96), this.earthMat);
    this.group.add(this.earth);
    this.atmMat = new THREE.ShaderMaterial({ vertexShader: ATM_V, fragmentShader: ATM_F, uniforms: { uTint: { value: this.tint }, uCam: { value: new THREE.Vector3(0, 0, 3) } }, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.BackSide });
    const atm = new THREE.Mesh(new THREE.SphereGeometry(1.06, 96, 64), this.atmMat);
    this.group.add(atm);
    this.borders = this.makeBorders();
    this.group.add(this.borders, this.outline);
    this.landDots = this.makeLandDots();
    this.group.add(this.landDots);
    void this.setBase("satellite");
  }

  /** Called each frame with the camera position (in globe space it's fine to pass world space). */
  /** pixelScale: screen pixels per marker unit (the renderer's pixel ratio). */
  update(camPos: THREE.Vector3, now: number, pixelScale: number) {
    const zoom = Math.max(0.15, (camPos.length() - 0.98) * 0.55);
    const local = this.group.worldToLocal(camPos.clone());
    this.earthMat.uniforms.uCam.value.copy(local);
    this.atmMat.uniforms.uCam.value.copy(local);
    for (const p of this.dots.values()) (p.material as THREE.ShaderMaterial).uniforms.uScale.value = pixelScale;
    for (let i = this.pulses.length - 1; i >= 0; i--) {
      const p = this.pulses[i]; const k = ((now - p.born) % 2200) / 2200;
      p.mesh.scale.setScalar((1 + k * 2.5) * zoom); (p.mesh.material as THREE.MeshBasicMaterial).opacity = 0.8 * (1 - k);
    }
    // the sun is fixed in Earth coordinates; the shader works in world space
    if (now - this.sunAt > 60000) { this.sunLocal = sunDirection(); this.sunAt = now; }
    this.earthMat.uniforms.uSun.value.copy(this.sunLocal).applyQuaternion(this.group.getWorldQuaternion(this.q)).normalize();
  }
  private sunLocal = sunDirection();
  private sunAt = 0;
  private q = new THREE.Quaternion();

  async setBase(id: BaseId) {
    this.base = id;
    const holo = id === "holo";
    this.earthMat.uniforms.uHolo.value = holo ? 1 : 0;
    this.earthMat.uniforms.uShade.value = id === "satellite" || id === "clouds" ? 1 : 0;
    this.landDots.visible = holo;
    if (holo) return;
    const url = await baseUrl(id, this.texSize);
    if (this.base !== id) return;
    this.loader.load(url, (tex) => {
      if (this.base !== id) return;
      tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
      const old = this.earthMat.uniforms.uMap.value as THREE.Texture;
      this.earthMat.uniforms.uMap.value = tex;
      old.dispose();
    });
  }

  private makeBorders() {
    const pts: number[] = [];
    for (const c of countries) for (const ring of c.r) for (let i = 0; i < ring.length - 1; i++) {
      const a = ll(ring[i][1], ring[i][0], 1.0015), b = ll(ring[i + 1][1], ring[i + 1][0], 1.0015);
      pts.push(a.x, a.y, a.z, b.x, b.y, b.z);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.22, depthWrite: false }));
  }
  private makeLandDots() {
    const bits = Uint8Array.from(atob(LAND_B64), (c) => c.charCodeAt(0));
    const land = (lat: number, lon: number) => { const r = Math.min(LAND_H - 1, Math.max(0, Math.floor(90 - lat))), c = Math.min(LAND_W - 1, Math.max(0, Math.floor(lon + 180))); const i = r * LAND_W + c; return (bits[i >> 3] >> (i & 7)) & 1; };
    const p: number[] = [];
    for (let lat = -88; lat <= 88; lat += 1.1) { const step = 1.1 / Math.max(0.12, Math.cos(lat * D)); for (let lon = -180; lon < 180; lon += step) if (land(lat, lon)) { const v = ll(lat, lon, 1.002); p.push(v.x, v.y, v.z); } }
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
    const pts = new THREE.Points(g, new THREE.PointsMaterial({ color: this.tint, size: 2, sizeAttenuation: false, transparent: true, opacity: 0.9, depthWrite: false }));
    pts.visible = false;
    return pts;
  }

  setBorders(on: boolean) { this.borders.visible = on; }

  /** A set of glowing dots (one layer: earthquakes, fires, volcanoes…). */
  setDots(id: string, items: { lat: number; lon: number; size: number; color: string }[], visible = true) {
    const old = this.dots.get(id);
    if (old) { this.group.remove(old); old.geometry.dispose(); }
    const pos: number[] = [], col: number[] = [], size: number[] = [];
    const c = new THREE.Color();
    for (const it of items) { const v = ll(it.lat, it.lon, 1.006); pos.push(v.x, v.y, v.z); c.set(it.color); col.push(c.r, c.g, c.b); size.push(it.size); }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute("size", new THREE.Float32BufferAttribute(size, 1));
    const m = new THREE.ShaderMaterial({ vertexShader: DOT_V, fragmentShader: DOT_F, uniforms: { uScale: { value: 300 } }, transparent: true, depthWrite: false });
    const p = new THREE.Points(g, m);
    p.visible = visible; p.renderOrder = 3; p.userData.layer = id;
    this.dots.set(id, p);
    this.group.add(p);
  }
  setVisible(id: string, on: boolean) {
    if (id === "planes") { if (this.planes) this.planes.visible = on; return; }
    const d = this.dots.get(id); if (d) d.visible = on;
  }
  /** Pulsing rings for the strongest earthquakes. */
  setPulses(items: { lat: number; lon: number; color: string }[]) {
    for (const p of this.pulses) { this.group.remove(p.mesh); p.mesh.geometry.dispose(); }
    this.pulses = items.slice(0, 12).map((it, i) => {
      const m = new THREE.Mesh(new THREE.RingGeometry(0.012, 0.016, 32), new THREE.MeshBasicMaterial({ color: it.color, transparent: true, side: THREE.DoubleSide, depthWrite: false }));
      const v = ll(it.lat, it.lon, 1.007); m.position.copy(v); m.lookAt(v.clone().multiplyScalar(2));
      this.group.add(m);
      return { mesh: m, born: performance.now() - i * 300 };
    });
  }

  /** Planes as small arrows pointing where they fly. */
  setPlanes(list: Plane[], size = 0.011, visible = true) {
    if (this.planes) { this.group.remove(this.planes); this.planes.geometry.dispose(); }
    this.planeData = list;
    const shape = new THREE.Shape(); shape.moveTo(0, 1); shape.lineTo(0.62, -0.8); shape.lineTo(0, -0.4); shape.lineTo(-0.62, -0.8); shape.closePath();
    const geo = new THREE.ShapeGeometry(shape);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false });
    const inst = new THREE.InstancedMesh(geo, mat, Math.max(1, list.length));
    inst.count = list.length;
    const m = new THREE.Matrix4(), up = new THREE.Vector3(0, 1, 0);
    list.forEach((p, i) => {
      const pos = ll(p.lat, p.lon, 1.012 + Math.min(p.alt_ft, 45000) / 45000 * 0.004);
      const n = pos.clone().normalize();
      const east = new THREE.Vector3().crossVectors(up, n).normalize();
      const north = new THREE.Vector3().crossVectors(n, east).normalize();
      const h = p.heading * D;
      const fwd = north.clone().multiplyScalar(Math.cos(h)).add(east.clone().multiplyScalar(Math.sin(h)));
      const side = new THREE.Vector3().crossVectors(fwd, n);
      m.makeBasis(side.multiplyScalar(size), fwd.multiplyScalar(size), n.multiplyScalar(size)).setPosition(pos);
      inst.setMatrixAt(i, m);
    });
    inst.instanceMatrix.needsUpdate = true;
    inst.visible = visible; inst.renderOrder = 4; inst.userData.layer = "planes";
    this.planes = inst;
    this.group.add(inst);
  }
  planeAt(i: number) { return this.planeData[i]; }

  /** What's under a ray: a marker first, else the Earth's surface. */
  pick(ray: THREE.Raycaster): { pick?: Pick; point?: [number, number] } {
    ray.params.Points = { threshold: 0.012 };
    const targets: THREE.Object3D[] = [...[...this.dots.values()].filter((d) => d.visible)];
    if (this.planes?.visible) targets.push(this.planes);
    const earthHit = ray.intersectObject(this.earth, false)[0];
    const hits = ray.intersectObjects(targets, false).filter((h) => !earthHit || h.distance < earthHit.distance + 0.02);
    if (hits[0]) {
      const h = hits[0];
      const idx = h.instanceId ?? h.index ?? 0;
      return { pick: { layer: h.object.userData.layer, index: idx } };
    }
    if (earthHit) return { point: toLatLon(this.group.worldToLocal(earthHit.point.clone())) };
    return {};
  }

  /** Highlight one country's outline. */
  select(c: Country | null) {
    this.outline.clear();
    if (!c) return;
    const mat = new THREE.LineBasicMaterial({ color: 0xffb040, transparent: true, opacity: 1, depthWrite: false });
    for (const ring of c.r) this.outline.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(ring.map(([lon, lat]) => ll(lat, lon, 1.003))), mat));
  }

  /** A sharp satellite picture laid over one box of the globe (from a data: or http URL). */
  setCloseup(url: string | null, box?: [number, number, number, number]) {
    if (this.closeup) { this.group.remove(this.closeup); (this.closeup.material as THREE.MeshBasicMaterial).map?.dispose(); this.closeup.geometry.dispose(); this.closeup = null; }
    if (!url || !box) return;
    const [s, w, n, e] = box;
    this.loader.load(url, (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
      const geo = new THREE.SphereGeometry(1.0012, 96, 96, (w + 180) * D, (e - w) * D, (90 - n) * D, (n - s) * D);
      const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0 }));
      mesh.renderOrder = 1;
      this.closeup = mesh;
      this.group.add(mesh);
      const t0 = performance.now();
      const fade = () => { const k = Math.min(1, (performance.now() - t0) / 700); (mesh.material as THREE.MeshBasicMaterial).opacity = k; if (k < 1 && this.closeup === mesh) requestAnimationFrame(fade); };
      fade();
    });
  }

  /** Rotation that brings a lat/lon to face +z (the camera). */
  static facing(lat: number, lon: number): { yaw: number; pitch: number } {
    const p = ll(lat, lon);
    const yaw = -Math.atan2(p.x, p.z);
    const zr = -p.x * Math.sin(yaw) + p.z * Math.cos(yaw);
    return { yaw, pitch: Math.atan2(p.y, zr) };
  }
}

/** Padded box around a country for its close-up (not too thin, not the whole planet). */
export function closeupBox(c: Country): [number, number, number, number] {
  let [s, w, n, e] = c.b;
  const pad = Math.max(0.6, Math.max(n - s, e - w) * 0.12);
  s -= pad; n += pad; w -= pad; e += pad;
  const span = Math.max(n - s, e - w);
  if (span > 45) { const cx = c.c[1], cy = c.c[0]; s = cy - 22; n = cy + 22; w = cx - 30; e = cx + 30; } // giants: the middle of the country
  return [Math.max(-85, s), Math.max(-180, w), Math.min(85, n), Math.min(180, e)];
}

export const EVENT_STYLE: Record<string, { label: string; color: string }> = {
  quakes: { label: "Earthquakes", color: "#ff7a3d" },
  volcanoes: { label: "Volcanoes", color: "#ff3b3b" },
  wildfires: { label: "Wildfires", color: "#ffb02e" },
  severeStorms: { label: "Storms", color: "#a67bff" },
  floods: { label: "Floods", color: "#3da5ff" },
  seaLakeIce: { label: "Icebergs", color: "#bff4ff" },
  incidents: { label: "Accidents & incidents", color: "#ff4fa3" },
  other: { label: "Other events", color: "#7dffb0" },
};
export const eventGroup = (kind: string) => (EVENT_STYLE[kind] ? kind : kind === "earthquakes" ? "quakes" : "other");
