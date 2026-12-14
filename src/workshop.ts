// The WORKSHOP tab: design inventions. A 3D holographic model space (open STL/OBJ/GLB, or let
// the CAD assistant build and change a model from parts), blueprints (orthographic views of the
// model, and block diagrams / schematics from a description), a materials database, simple
// engineering simulations (beams, circuits, your own data) and a parts & tools inventory.
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { STLExporter } from "three/examples/jsm/exporters/STLExporter.js";
import { call, on } from "./api";
import { h, card, subtabs, field, plot, fmtNum, download, esc, toggle } from "./xui";
import type { InvItem } from "./command";

export interface Part { name: string; shape: "box" | "cylinder" | "sphere" | "cone" | "torus"; size: [number, number, number]; pos: [number, number, number]; rot: [number, number, number]; color: string; material?: string }
export interface Model { name: string; parts: Part[]; notes?: string }
interface DNode { id: string; label: string; type: string; detail?: string }
interface Diagram { title: string; kind: string; nodes: DNode[]; edges: { from: string; to: string; label?: string }[]; notes?: string }

export interface Material { name: string; cat: string; density: number; tensile: number; modulus: number; maxT: number; cost: number; make: string }
// Typical values (they vary by grade and supplier): density g/cm³, tensile strength MPa, Young's modulus GPa, max service °C, rough $/kg.
export const MATERIALS: Material[] = [
  { name: "PLA", cat: "3D print", density: 1.24, tensile: 50, modulus: 3.5, maxT: 55, cost: 20, make: "FDM print" },
  { name: "PETG", cat: "3D print", density: 1.27, tensile: 50, modulus: 2.1, maxT: 75, cost: 22, make: "FDM print" },
  { name: "ABS", cat: "3D print", density: 1.04, tensile: 40, modulus: 2.2, maxT: 90, cost: 22, make: "FDM print, injection" },
  { name: "ASA", cat: "3D print", density: 1.07, tensile: 45, modulus: 2.0, maxT: 95, cost: 28, make: "FDM print (outdoor)" },
  { name: "Nylon PA12", cat: "3D print", density: 1.01, tensile: 50, modulus: 1.7, maxT: 110, cost: 60, make: "FDM, SLS" },
  { name: "Carbon-fibre nylon", cat: "3D print", density: 1.15, tensile: 85, modulus: 7.5, maxT: 140, cost: 90, make: "FDM (hardened nozzle)" },
  { name: "TPU 95A", cat: "3D print", density: 1.21, tensile: 30, modulus: 0.03, maxT: 80, cost: 35, make: "FDM (flexible)" },
  { name: "Standard resin", cat: "3D print", density: 1.15, tensile: 55, modulus: 2.5, maxT: 60, cost: 45, make: "SLA/MSLA" },
  { name: "Polycarbonate", cat: "Plastic", density: 1.2, tensile: 65, modulus: 2.4, maxT: 120, cost: 6, make: "Sheet, CNC, print" },
  { name: "Acrylic (PMMA)", cat: "Plastic", density: 1.18, tensile: 70, modulus: 3.0, maxT: 80, cost: 5, make: "Laser cut, CNC" },
  { name: "HDPE", cat: "Plastic", density: 0.95, tensile: 25, modulus: 1.0, maxT: 80, cost: 3, make: "CNC, hand tools" },
  { name: "POM (Delrin)", cat: "Plastic", density: 1.41, tensile: 70, modulus: 3.0, maxT: 100, cost: 8, make: "CNC (gears, bushings)" },
  { name: "Aluminium 6061-T6", cat: "Metal", density: 2.7, tensile: 310, modulus: 69, maxT: 170, cost: 6, make: "CNC, extrusion" },
  { name: "Aluminium 7075-T6", cat: "Metal", density: 2.81, tensile: 570, modulus: 72, maxT: 120, cost: 12, make: "CNC" },
  { name: "Mild steel", cat: "Metal", density: 7.85, tensile: 400, modulus: 200, maxT: 400, cost: 1.5, make: "Weld, CNC, bend" },
  { name: "Stainless 304", cat: "Metal", density: 8.0, tensile: 515, modulus: 193, maxT: 800, cost: 4, make: "CNC, weld" },
  { name: "Titanium Ti-6Al-4V", cat: "Metal", density: 4.43, tensile: 950, modulus: 114, maxT: 400, cost: 40, make: "CNC, metal print" },
  { name: "Brass", cat: "Metal", density: 8.5, tensile: 350, modulus: 100, maxT: 300, cost: 8, make: "CNC, cast" },
  { name: "Copper", cat: "Metal", density: 8.96, tensile: 220, modulus: 117, maxT: 200, cost: 10, make: "CNC (conductors)" },
  { name: "Carbon fibre (CFRP)", cat: "Composite", density: 1.6, tensile: 600, modulus: 70, maxT: 120, cost: 40, make: "Sheet, tube, layup" },
  { name: "Fibreglass (GFRP)", cat: "Composite", density: 1.9, tensile: 300, modulus: 25, maxT: 120, cost: 10, make: "Layup, sheet" },
  { name: "Plywood (birch)", cat: "Wood", density: 0.68, tensile: 40, modulus: 9, maxT: 100, cost: 2, make: "Laser, saw, CNC" },
  { name: "MDF", cat: "Wood", density: 0.75, tensile: 18, modulus: 3.5, maxT: 100, cost: 1, make: "Laser, saw, CNC" },
  { name: "Pine", cat: "Wood", density: 0.5, tensile: 40, modulus: 9, maxT: 100, cost: 1.5, make: "Hand tools, saw" },
  { name: "Silicone rubber", cat: "Elastomer", density: 1.1, tensile: 7, modulus: 0.005, maxT: 200, cost: 15, make: "Cast, mould" },
];

type Sub = "model" | "blueprint" | "materials" | "simulate" | "inventory";
const SUBS: [Sub, string][] = [["model", "3D MODEL"], ["blueprint", "BLUEPRINTS"], ["materials", "MATERIALS"], ["simulate", "SIMULATE"], ["inventory", "WORKSHOP MANAGER"]];
const MODEL_STORE = "murmur-workshop-model";
const NODE_COL: Record<string, string> = { power: "#ff7a3d", controller: "#5ad8ff", sensor: "#40ffa0", actuator: "#ffb040", io: "#c08bff", process: "#5ad8ff", storage: "#ffd65a", user: "#ff7ad9", service: "#7dffef", component: "#9fb8c8" };

interface Opts { root: HTMLElement; soft: boolean; log: (m: string) => void; openMinds: (mode: string, prompt: string, context?: string) => void }

const vol = (p: Part) => {
  const [x, y, z] = p.size.map((v) => Math.abs(v));
  switch (p.shape) {
    case "box": return x * y * z;
    case "cylinder": return Math.PI * (x / 2) * (z / 2) * y;
    case "cone": return (Math.PI * (x / 2) * (z / 2) * y) / 3;
    case "sphere": return (4 / 3) * Math.PI * (x / 2) * (y / 2) * (z / 2);
    case "torus": { const R = (x - y) / 2, r = y / 2; return 2 * Math.PI * Math.PI * Math.max(R, 0) * r * r; }
  }
  return 0;
};

/** Pull a usable model out of whatever the AI returned (clamping silly numbers). */
export function cleanModel(v: any): Model | null {
  if (!v || !Array.isArray(v.parts)) return null;
  const num = (a: any, d: number) => (Number.isFinite(+a) ? Math.max(-5000, Math.min(5000, +a)) : d);
  const tri = (a: any, d: number): [number, number, number] => (Array.isArray(a) ? [num(a[0], d), num(a[1], d), num(a[2], d)] : [d, d, d]);
  const shapes = ["box", "cylinder", "sphere", "cone", "torus"];
  const parts: Part[] = v.parts.slice(0, 60).filter((p: any) => p && typeof p === "object").map((p: any, i: number) => ({
    name: String(p.name ?? `part ${i + 1}`).slice(0, 40),
    shape: (shapes.includes(p.shape) ? p.shape : "box") as Part["shape"],
    size: tri(p.size, 20).map((x) => Math.max(0.5, Math.abs(x))) as [number, number, number],
    pos: tri(p.pos, 0), rot: tri(p.rot, 0),
    color: /^#[0-9a-f]{6}$/i.test(p.color) ? p.color : "#8fd3ff",
    material: typeof p.material === "string" ? p.material : undefined,
  }));
  return parts.length ? { name: String(v.name ?? "Model").slice(0, 60), parts, notes: typeof v.notes === "string" ? v.notes : "" } : null;
}

/** Arrange a diagram in columns by how far each node is from the inputs. */
export function layoutDiagram(d: Diagram) {
  const ids = d.nodes.map((n) => n.id);
  const inc = new Map(ids.map((id) => [id, 0]));
  for (const e of d.edges) if (inc.has(e.to) && e.from !== e.to) inc.set(e.to, (inc.get(e.to) ?? 0) + 1);
  const layer = new Map<string, number>();
  const queue = ids.filter((id) => !inc.get(id));
  if (!queue.length && ids.length) queue.push(ids[0]);
  queue.forEach((id) => layer.set(id, 0));
  for (let guard = 0; queue.length && guard < 500; guard++) {
    const id = queue.shift()!;
    for (const e of d.edges.filter((x) => x.from === id)) {
      if (!ids.includes(e.to)) continue;
      const L = (layer.get(id) ?? 0) + 1;
      if ((layer.get(e.to) ?? -1) < L && L < ids.length) { layer.set(e.to, L); queue.push(e.to); }
    }
  }
  ids.forEach((id) => { if (!layer.has(id)) layer.set(id, 0); });
  const cols = new Map<number, string[]>();
  for (const id of ids) { const L = layer.get(id)!; cols.set(L, [...(cols.get(L) ?? []), id]); }
  const W = 190, Hh = 64, GX = 90, GY = 34;
  const pos = new Map<string, { x: number; y: number }>();
  const maxRows = Math.max(1, ...[...cols.values()].map((c) => c.length));
  for (const [L, list] of cols) list.forEach((id, i) => pos.set(id, { x: 40 + L * (W + GX), y: 60 + (i + (maxRows - list.length) / 2) * (Hh + GY) }));
  const width = 80 + (Math.max(0, ...cols.keys()) + 1) * (W + GX) - GX, height = 100 + maxRows * (Hh + GY);
  return { pos, W, Hh, width, height };
}

/** Three.js geometry for one part (shared with the Holo Desk hologram). */
export function partGeometry(p: Part): THREE.BufferGeometry {
  const [x, y, z] = p.size;
  switch (p.shape) {
    case "cylinder": { const g = new THREE.CylinderGeometry(x / 2, x / 2, y, 40); g.scale(1, 1, z / Math.max(x, 0.01)); return g; }
    case "cone": { const g = new THREE.ConeGeometry(x / 2, y, 40); g.scale(1, 1, z / Math.max(x, 0.01)); return g; }
    case "sphere": { const g = new THREE.SphereGeometry(0.5, 32, 20); g.scale(x, y, z); return g; }
    case "torus": { const g = new THREE.TorusGeometry(Math.max((x - y) / 2, 0.5), y / 2, 16, 48); g.rotateX(Math.PI / 2); return g; }
    default: return new THREE.BoxGeometry(x, y, z);
  }
}

export function createWorkshop(o: Opts) {
  const root = h("div", { class: "xview xshop", "data-x": "workshop" });
  o.root.append(root);
  let sub: Sub = (localStorage.getItem("murmur-shop-sub") as Sub) || "model";
  let active = false;
  let model: Model | null = null;
  try { model = cleanModel(JSON.parse(localStorage.getItem(MODEL_STORE) ?? "null")); } catch { model = null; }
  let imported: { name: string; object: THREE.Object3D } | null = null;
  let selPart = -1;
  let holoLook = true;
  let matName = "PLA";
  let cadBusy = false, cadErr = "";
  let diagram: Diagram | null = null, diagBusy = false, diagErr = "";
  let inventory: InvItem[] = [];
  let invFilter = "";
  const compare = new Set<string>(["PLA", "PETG", "Aluminium 6061-T6"]);
  let sortKey: keyof Material = "name";

  const tabsEl = h("div");
  const body = h("div", { class: "xbody" });
  root.append(tabsEl, body);

  // ── 3D ──
  const canvas = h("canvas", { class: "xshop3d", "aria-label": "3D model. Drag to orbit, right-drag to pan, scroll to zoom." }) as HTMLCanvasElement;
  let renderer: THREE.WebGLRenderer | null = null, scene: THREE.Scene, camera: THREE.PerspectiveCamera, controls: OrbitControls;
  const group = new THREE.Group();
  let grid: THREE.GridHelper;

  function init3d() {
    if (renderer) return;
    renderer = new THREE.WebGLRenderer({ canvas, antialias: !o.soft, alpha: true, preserveDrawingBuffer: false });
    renderer.setPixelRatio(o.soft ? 0.8 : Math.min(devicePixelRatio, 1.5));
    renderer.setClearColor(0x000000, 0);
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(40, 1, 1, 50000);
    camera.position.set(220, 180, 260);
    controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true;
    scene.add(new THREE.HemisphereLight(0xcfefff, 0x0a1a26, 1.6));
    const d = new THREE.DirectionalLight(0xffffff, 1.6); d.position.set(300, 500, 200); scene.add(d);
    grid = new THREE.GridHelper(1000, 50, 0x2a8fb8, 0x123548);
    (grid.material as THREE.Material).transparent = true; (grid.material as THREE.Material).opacity = 0.5;
    scene.add(grid, group);
    canvas.addEventListener("click", pick);
    new ResizeObserver(() => resize()).observe(canvas);
  }
  function resize() {
    if (!renderer) return;
    const w = canvas.clientWidth, hh = canvas.clientHeight;
    if (!w || !hh) return;
    renderer.setSize(w, hh, false);
    camera.aspect = w / hh; camera.updateProjectionMatrix();
  }
  const geo = partGeometry;
  function material(color: string, selected: boolean): THREE.Material {
    if (holoLook) return new THREE.MeshBasicMaterial({ color: selected ? 0xffb040 : new THREE.Color(color).lerp(new THREE.Color(0x5ad8ff), 0.6), transparent: true, opacity: selected ? 0.45 : 0.22, depthWrite: false });
    return new THREE.MeshStandardMaterial({ color: selected ? 0xffb040 : color, roughness: 0.55, metalness: 0.15 });
  }
  function rebuild(fit = false) {
    init3d();
    for (const c of [...group.children]) { group.remove(c); c.traverse((x) => { const m = x as THREE.Mesh; m.geometry?.dispose?.(); }); }
    if (imported) {
      const obj = imported.object;
      obj.traverse((x) => { const m = x as THREE.Mesh; if (m.isMesh) m.material = material("#8fd3ff", false); });
      group.add(obj);
      if (holoLook) obj.traverse((x) => { const m = x as THREE.Mesh; if (m.isMesh) { const e = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry, 25), new THREE.LineBasicMaterial({ color: 0x5ad8ff, transparent: true, opacity: 0.8 })); m.add(e); } });
    } else if (model) {
      model.parts.forEach((p, i) => {
        const g = geo(p);
        const m = new THREE.Mesh(g, material(p.color, i === selPart));
        m.position.set(...p.pos); m.rotation.set(...(p.rot.map((r) => (r * Math.PI) / 180) as [number, number, number]));
        m.userData.index = i;
        if (holoLook) m.add(new THREE.LineSegments(new THREE.EdgesGeometry(g, 20), new THREE.LineBasicMaterial({ color: i === selPart ? 0xffb040 : 0x5ad8ff, transparent: true, opacity: 0.9 })));
        group.add(m);
      });
    }
    if (fit) fitView();
  }
  function bounds() { return new THREE.Box3().setFromObject(group); }
  function fitView() {
    const b = bounds();
    if (b.isEmpty()) return;
    const size = b.getSize(new THREE.Vector3()), c = b.getCenter(new THREE.Vector3());
    const r = Math.max(size.x, size.y, size.z) || 100;
    controls.target.copy(c);
    camera.position.copy(c).add(new THREE.Vector3(r * 1.1, r * 0.9, r * 1.3));
    camera.near = r / 100; camera.far = r * 100; camera.updateProjectionMatrix();
    grid.scale.setScalar(Math.max(0.2, r / 400));
    grid.position.y = b.min.y;
  }
  function pick(e: MouseEvent) {
    if (!model || imported) return;
    const r = canvas.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    const hit = ray.intersectObjects(group.children, false)[0];
    selPart = hit ? (hit.object.userData.index as number) : -1;
    rebuild(); paintParts();
  }

  function saveModel() { if (model) localStorage.setItem(MODEL_STORE, JSON.stringify(model)); }

  async function cad(prompt: string, modify: boolean) {
    cadBusy = true; cadErr = ""; render();
    try {
      const v = await call<unknown>("mind_json", { kind: "cad", prompt, current: modify && model ? model : null });
      const m = cleanModel(v);
      if (!m) throw new Error("The model's answer had no parts. Try describing it differently.");
      model = m; imported = null; selPart = -1; saveModel();
    } catch (e) { cadErr = String(e); }
    cadBusy = false;
    if (sub !== "model") setSub("model"); else render();
    rebuild(true);
  }

  function importFile(f: File) {
    const ext = f.name.split(".").pop()?.toLowerCase() ?? "";
    const rd = new FileReader();
    rd.onload = () => {
      try {
        const done = (obj: THREE.Object3D) => { imported = { name: f.name, object: obj }; selPart = -1; render(); rebuild(true); };
        if (ext === "stl") { const g = new STLLoader().parse(rd.result as ArrayBuffer); g.rotateX(-Math.PI / 2); done(new THREE.Mesh(g)); }
        else if (ext === "obj") done(new OBJLoader().parse(new TextDecoder().decode(rd.result as ArrayBuffer)));
        else if (ext === "glb" || ext === "gltf") new GLTFLoader().parse(rd.result as ArrayBuffer, "", (g) => done(g.scene), (err) => { cadErr = String(err); render(); });
        else { cadErr = "Open an .stl, .obj or .glb file."; render(); }
      } catch (e) { cadErr = `Couldn't read that file: ${e}`; render(); }
    };
    rd.readAsArrayBuffer(f);
  }

  function exportStl() {
    const plain = group.clone(true);
    plain.traverse((x) => { if ((x as THREE.LineSegments).isLineSegments) x.removeFromParent(); });
    const data = new STLExporter().parse(plain, { binary: true }) as DataView;
    download(`${(imported?.name ?? model?.name ?? "model").replace(/[^\w.-]+/g, "_").replace(/\.\w+$/, "")}.stl`, data.buffer as ArrayBuffer, "model/stl");
  }

  const partsEl = h("div", { class: "xparts" });
  function paintParts() {
    if (!model || imported) { partsEl.replaceChildren(); return; }
    partsEl.replaceChildren(...model.parts.map((p, i) => {
      const numIn = (arr: "size" | "pos" | "rot", k: number, label: string) => h("input", { class: "hinput xs", type: "number", step: arr === "rot" ? "5" : "1", value: String(Math.round(p[arr][k] * 10) / 10), "aria-label": `${p.name} ${arr} ${label}`, onchange: (e: Event) => { p[arr][k] = Number((e.target as HTMLInputElement).value) || 0; if (arr === "size") p.size[k] = Math.max(0.5, Math.abs(p.size[k])); saveModel(); rebuild(); paintStats(); } });
      return h("div", { class: "xpart" + (i === selPart ? " sel" : "") },
        h("button", { class: "xpart-name", onclick: () => { selPart = i === selPart ? -1 : i; rebuild(); paintParts(); } }, h("i", { style: `background:${p.color}` }), `${p.name} · ${p.shape}`),
        i === selPart ? h("div", { class: "xpart-edit" },
          h("span", {}, "SIZE"), numIn("size", 0, "x"), numIn("size", 1, "y"), numIn("size", 2, "z"),
          h("span", {}, "POS"), numIn("pos", 0, "x"), numIn("pos", 1, "y"), numIn("pos", 2, "z"),
          h("span", {}, "ROT°"), numIn("rot", 0, "x"), numIn("rot", 1, "y"), numIn("rot", 2, "z"),
          h("input", { type: "color", value: p.color, "aria-label": `${p.name} colour`, onchange: (e: Event) => { p.color = (e.target as HTMLInputElement).value; saveModel(); rebuild(); paintParts(); } }),
          h("button", { class: "xx", "aria-label": `Duplicate ${p.name}`, onclick: () => { model!.parts.push({ ...structuredClone(p), name: p.name + " copy", pos: [p.pos[0] + p.size[0] * 1.2, p.pos[1], p.pos[2]] }); saveModel(); rebuild(); paintParts(); } }, "⧉"),
          h("button", { class: "xx", "aria-label": `Delete ${p.name}`, onclick: () => { model!.parts.splice(i, 1); selPart = -1; saveModel(); rebuild(); paintParts(); paintStats(); } }, "✕")) : null);
    }), h("div", { class: "xrow" }, ...(["box", "cylinder", "sphere", "cone", "torus"] as Part["shape"][]).map((s) => h("button", { class: "xchip sm", onclick: () => { model ??= { name: "New model", parts: [] }; model.parts.push({ name: s, shape: s, size: [40, 40, 40], pos: [0, 20, 0], rot: [0, 0, 0], color: "#8fd3ff" }); selPart = model.parts.length - 1; saveModel(); rebuild(true); paintParts(); paintStats(); } }, `+ ${s}`))));
  }
  const statsEl = h("div", { class: "kv" });
  function paintStats() {
    const b = bounds();
    const size = b.isEmpty() ? new THREE.Vector3() : b.getSize(new THREE.Vector3());
    const m = MATERIALS.find((x) => x.name === matName)!;
    const volMm3 = model && !imported ? model.parts.reduce((s, p) => s + vol(p), 0) : 0;
    statsEl.replaceChildren(
      h("span", {}, "SIZE"), h("span", {}, `${size.x.toFixed(0)} × ${size.y.toFixed(0)} × ${size.z.toFixed(0)} mm`),
      ...(volMm3 ? [h("span", {}, "VOLUME"), h("span", {}, `${(volMm3 / 1000).toFixed(1)} cm³`), h("span", {}, "MASS"), h("span", {}, `${((volMm3 / 1000) * m.density).toFixed(0)} g in ${m.name}`), h("span", {}, "MATERIAL COST"), h("span", {}, `≈ $${(((volMm3 / 1000) * m.density) / 1000 * m.cost).toFixed(2)}`)] : []),
      h("span", {}, "PARTS"), h("span", {}, imported ? imported.name : String(model?.parts.length ?? 0)));
  }

  function viewModel(): HTMLElement {
    const prompt = h("input", { class: "hinput", placeholder: model ? "Change it — e.g. make the base 10 mm thicker and add 4 screw holes" : "Describe it — e.g. a phone stand with a cable slot", "aria-label": "Describe the model" }) as HTMLInputElement;
    const modify = h("input", { type: "checkbox", checked: !!model && !imported, "aria-label": "Change the current model" }) as HTMLInputElement;
    prompt.addEventListener("keydown", (e) => { if (e.key === "Enter" && prompt.value.trim()) void cad(prompt.value.trim(), modify.checked); });
    const file = h("input", { type: "file", accept: ".stl,.obj,.glb,.gltf", class: "sr-only", id: "xshop-file", "aria-label": "Open a 3D file", tabindex: "-1", onchange: (e: Event) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) importFile(f); } });
    const matSel = h("select", { class: "hinput sm", "aria-label": "Material", onchange: (e: Event) => { matName = (e.target as HTMLSelectElement).value; paintStats(); } }, MATERIALS.map((m) => h("option", { value: m.name, selected: m.name === matName ? "" : undefined }, m.name)));
    setTimeout(() => { resize(); rebuild(true); paintParts(); paintStats(); }, 0);
    return h("div", { class: "xgrid shop" },
      h("div", { class: "xcol wide2 xviewport" }, canvas,
        h("div", { class: "xvp-bar" },
          toggle("Hologram look", holoLook, (v) => { holoLook = v; rebuild(); }),
          h("button", { class: "xchip sm", onclick: () => fitView() }, "FIT"),
          h("label", { class: "xchip sm", for: "xshop-file", tabindex: "0", role: "button", onkeydown: (e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); (document.getElementById("xshop-file") as HTMLInputElement).click(); } } }, "OPEN FILE"), file,
          h("button", { class: "xchip sm", disabled: model || imported ? undefined : "", onclick: exportStl }, "EXPORT STL"),
          h("button", { class: "xchip sm", disabled: model && !imported ? undefined : "", onclick: () => model && download(`${model.name.replace(/\W+/g, "_")}.json`, JSON.stringify(model, null, 2), "application/json") }, "SAVE JSON")),
        !model && !imported ? h("div", { class: "xempty over" }, h("b", {}, "Empty workbench"), h("p", {}, "Describe something to model, open an STL/OBJ/GLB file, or add shapes on the right.")) : null),
      h("div", { class: "xcol" },
        card("CAD ASSISTANT", prompt, h("div", { class: "xrow" }, h("label", { class: "xcheck" }, modify, "change current model"), h("button", { class: "hbtn-wide", disabled: cadBusy ? "" : undefined, onclick: () => prompt.value.trim() && void cad(prompt.value.trim(), modify.checked) }, cadBusy ? "MODELLING…" : "BUILD")),
          cadBusy ? h("p", { class: "xstatus" }, h("i", { class: "xspin" }), "The model is designing the parts (this can take a minute on the processor)…") : null,
          cadErr ? h("p", { class: "xwarn" }, cadErr) : null,
          model?.notes && !imported ? h("p", { class: "xmuted" }, model.notes) : null),
        card(imported ? "IMPORTED MODEL" : (model?.name ?? "PARTS").toUpperCase(), partsEl),
        card("DESIGN DATA", h("div", { class: "xrow" }, h("span", { class: "xmuted" }, "Material"), matSel), statsEl,
          h("button", { class: "hbtn-wide ghost", disabled: model || imported ? undefined : "", onclick: () => o.openMinds("analyzer", `Find weaknesses in my design "${model?.name ?? imported?.name}" made of ${matName}.`, model && !imported ? JSON.stringify(model) : `Imported mesh ${imported?.name}`) }, "ANALYZE DESIGN"),
          h("button", { class: "hbtn-wide ghost", onclick: () => setSub("blueprint") }, "TECHNICAL DRAWING →"))));
  }

  // ── blueprints ──
  function orthoSvg(): string {
    if (!model || imported || !model.parts.length) return "";
    // project each part's (rotated) box corners onto the three planes
    const views: [string, (v: THREE.Vector3) => [number, number]][] = [["FRONT", (v) => [v.x, -v.y]], ["TOP", (v) => [v.x, v.z]], ["SIDE", (v) => [v.z, -v.y]]];
    const shapes = model.parts.map((p) => {
      const half = new THREE.Vector3(...p.size).multiplyScalar(0.5);
      const e = new THREE.Euler(...(p.rot.map((r) => (r * Math.PI) / 180) as [number, number, number]));
      const pts: THREE.Vector3[] = [];
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) pts.push(new THREE.Vector3(sx * half.x, sy * half.y, sz * half.z).applyEuler(e).add(new THREE.Vector3(...p.pos)));
      return { p, pts };
    });
    const all = shapes.flatMap((s) => s.pts);
    const cell = 320, pad = 46;
    let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${cell * 3 + pad} ${cell + 70}" class="xblue"><defs><pattern id="g" width="16" height="16" patternUnits="userSpaceOnUse"><path d="M16 0H0V16" fill="none" stroke="#2a6f96" stroke-width=".4"/></pattern></defs><rect width="100%" height="100%" fill="#06223a"/><rect width="100%" height="100%" fill="url(#g)"/>`;
    views.forEach(([name, proj], k) => {
      const P = all.map(proj);
      const minX = Math.min(...P.map((q) => q[0])), maxX = Math.max(...P.map((q) => q[0])), minY = Math.min(...P.map((q) => q[1])), maxY = Math.max(...P.map((q) => q[1]));
      const s = Math.min((cell - pad * 1.6) / Math.max(1, maxX - minX), (cell - pad * 1.6) / Math.max(1, maxY - minY));
      const ox = k * cell + pad / 2 + (cell - (maxX - minX) * s) / 2, oy = 40 + (cell - (maxY - minY) * s) / 2 - 10;
      const T = (q: [number, number]) => [ox + (q[0] - minX) * s, oy + (q[1] - minY) * s];
      svg += `<text x="${k * cell + cell / 2}" y="24" fill="#bfe9ff" font-family="monospace" font-size="13" text-anchor="middle" letter-spacing="3">${name}</text>`;
      for (const sh of shapes) {
        const q = sh.pts.map(proj).map(T);
        const x0 = Math.min(...q.map((a) => a[0])), x1 = Math.max(...q.map((a) => a[0])), y0 = Math.min(...q.map((a) => a[1])), y1 = Math.max(...q.map((a) => a[1]));
        const round = sh.p.shape !== "box";
        svg += round ? `<ellipse cx="${(x0 + x1) / 2}" cy="${(y0 + y1) / 2}" rx="${(x1 - x0) / 2}" ry="${(y1 - y0) / 2}" fill="none" stroke="#e8f7ff" stroke-width="1"/>` : `<rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" fill="none" stroke="#e8f7ff" stroke-width="1"/>`;
      }
      const [a, b] = [T([minX, maxY]), T([maxX, maxY])];
      svg += `<line x1="${a[0]}" y1="${a[1] + 16}" x2="${b[0]}" y2="${b[1] + 16}" stroke="#ffd65a" stroke-width=".8" marker-start="" /><text x="${(a[0] + b[0]) / 2}" y="${a[1] + 30}" fill="#ffd65a" font-family="monospace" font-size="11" text-anchor="middle">${fmtNum(maxX - minX)} mm</text>`;
      const [c, d] = [T([maxX, minY]), T([maxX, maxY])];
      svg += `<line x1="${c[0] + 14}" y1="${c[1]}" x2="${d[0] + 14}" y2="${d[1]}" stroke="#ffd65a" stroke-width=".8"/><text x="${c[0] + 20}" y="${(c[1] + d[1]) / 2}" fill="#ffd65a" font-family="monospace" font-size="11">${fmtNum(maxY - minY)}</text>`;
    });
    svg += `<text x="${cell * 3 + pad - 12}" y="${cell + 58}" fill="#8fc7e6" font-family="monospace" font-size="11" text-anchor="end">${esc(model.name)} · ${model.parts.length} parts · units mm · MURMUR WORKSHOP</text></svg>`;
    return svg;
  }

  function diagramSvg(d: Diagram): string {
    const L = layoutDiagram(d);
    let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${L.width} ${L.height}" class="xblue"><defs><pattern id="g2" width="16" height="16" patternUnits="userSpaceOnUse"><path d="M16 0H0V16" fill="none" stroke="#2a6f96" stroke-width=".4"/></pattern><marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="#bfe9ff"/></marker></defs><rect width="100%" height="100%" fill="#06223a"/><rect width="100%" height="100%" fill="url(#g2)"/>`;
    s += `<text x="40" y="34" fill="#e8f7ff" font-family="monospace" font-size="16" letter-spacing="2">${esc(d.title.toUpperCase())}</text>`;
    for (const e of d.edges) {
      const a = L.pos.get(e.from), b = L.pos.get(e.to);
      if (!a || !b) continue;
      const x1 = a.x + L.W, y1 = a.y + L.Hh / 2, x2 = b.x, y2 = b.y + L.Hh / 2;
      const back = x2 <= x1;
      const path = back ? `M${a.x + L.W / 2} ${a.y + L.Hh} C ${a.x + L.W / 2} ${a.y + L.Hh + 60}, ${b.x + L.W / 2} ${b.y + L.Hh + 60}, ${b.x + L.W / 2} ${b.y + L.Hh}` : `M${x1} ${y1} C ${x1 + 45} ${y1}, ${x2 - 45} ${y2}, ${x2} ${y2}`;
      s += `<path d="${path}" fill="none" stroke="#bfe9ff" stroke-width="1.3" marker-end="url(#arr)"/>`;
      if (e.label) s += `<text x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 - 6}" fill="#ffd65a" font-family="monospace" font-size="10.5" text-anchor="middle">${esc(e.label.slice(0, 24))}</text>`;
    }
    for (const n of d.nodes) {
      const p = L.pos.get(n.id)!;
      const col = NODE_COL[n.type] ?? NODE_COL.component;
      s += `<g><rect x="${p.x}" y="${p.y}" width="${L.W}" height="${L.Hh}" rx="4" fill="#0a2f4d" stroke="${col}" stroke-width="1.5"/><rect x="${p.x}" y="${p.y}" width="5" height="${L.Hh}" fill="${col}"/><text x="${p.x + 16}" y="${p.y + 25}" fill="#f2fbff" font-family="monospace" font-size="13">${esc(n.label.slice(0, 22))}</text><text x="${p.x + 16}" y="${p.y + 45}" fill="${col}" font-family="monospace" font-size="10" letter-spacing="1">${esc((n.type || "").toUpperCase())}${n.detail ? " · " + esc(n.detail.slice(0, 16)) : ""}</text></g>`;
    }
    return s + "</svg>";
  }

  async function makeDiagram(prompt: string) {
    diagBusy = true; diagErr = ""; render();
    try {
      const v = await call<any>("mind_json", { kind: "diagram", prompt });
      const nodes: DNode[] = (v?.nodes ?? []).filter((n: any) => n && n.id != null).slice(0, 24).map((n: any) => ({ id: String(n.id), label: String(n.label ?? n.id), type: String(n.type ?? "component"), detail: n.detail ? String(n.detail) : "" }));
      if (!nodes.length) throw new Error("The answer had no parts. Try again with more detail.");
      diagram = { title: String(v.title ?? prompt).slice(0, 60), kind: String(v.kind ?? "block"), nodes, edges: (v.edges ?? []).filter((e: any) => e && e.from != null && e.to != null).map((e: any) => ({ from: String(e.from), to: String(e.to), label: e.label ? String(e.label) : "" })), notes: v.notes ? String(v.notes) : "" };
      localStorage.setItem("murmur-workshop-diagram", JSON.stringify(diagram));
    } catch (e) { diagErr = String(e); }
    diagBusy = false;
    if (sub !== "blueprint") setSub("blueprint"); else render();
  }
  try { diagram = JSON.parse(localStorage.getItem("murmur-workshop-diagram") ?? "null"); } catch { diagram = null; }

  function viewBlueprint(): HTMLElement {
    const prompt = h("input", { class: "hinput", placeholder: "Describe it — e.g. ESP32 plant waterer with soil sensor, pump and battery", "aria-label": "Describe the diagram" }) as HTMLInputElement;
    prompt.addEventListener("keydown", (e) => { if (e.key === "Enter" && prompt.value.trim()) void makeDiagram(prompt.value.trim()); });
    const ortho = orthoSvg();
    const dsvg = diagram ? diagramSvg(diagram) : "";
    return h("div", { class: "xgrid one" },
      card("BLUEPRINT GENERATOR", h("div", { class: "xrow" }, prompt, h("button", { class: "hbtn-wide", disabled: diagBusy ? "" : undefined, onclick: () => prompt.value.trim() && void makeDiagram(prompt.value.trim()) }, diagBusy ? "DRAWING…" : "GENERATE")),
        diagErr ? h("p", { class: "xwarn" }, diagErr) : null,
        dsvg ? h("div", { class: "xsvg", html: dsvg }) : h("p", { class: "xmuted" }, "Block diagrams, schematics and system maps. Say \"draw a schematic for…\" too."),
        diagram?.notes ? h("p", { class: "xmuted" }, diagram.notes) : null,
        dsvg ? h("div", { class: "xrow" }, h("button", { class: "hbtn-wide ghost sm", onclick: () => download(`${diagram!.title.replace(/\W+/g, "_")}.svg`, dsvg, "image/svg+xml") }, "DOWNLOAD SVG"), h("button", { class: "hbtn-wide ghost sm", onclick: () => o.openMinds("engineer", `Review and detail this design: ${diagram!.title}`, JSON.stringify(diagram)) }, "DETAIL WITH AI ENGINEER")) : null),
      card("TECHNICAL DRAWING OF THE MODEL", ortho ? h("div", { class: "xsvg", html: ortho }) : h("p", { class: "xmuted" }, imported ? "Technical drawings are made from parts built in the workshop (not imported meshes)." : "Build a model in 3D MODEL first."),
        ortho ? h("button", { class: "hbtn-wide ghost sm", onclick: () => download(`${model!.name.replace(/\W+/g, "_")}_drawing.svg`, ortho, "image/svg+xml") }, "DOWNLOAD SVG") : null));
  }

  // ── materials ──
  function viewMaterials(): HTMLElement {
    const cols: [keyof Material, string, string][] = [["name", "MATERIAL", ""], ["cat", "TYPE", ""], ["density", "DENSITY", "g/cm³"], ["tensile", "STRENGTH", "MPa"], ["modulus", "STIFFNESS", "GPa"], ["maxT", "MAX TEMP", "°C"], ["cost", "COST", "$/kg"]];
    const rows = MATERIALS.slice().sort((a, b) => (typeof a[sortKey] === "number" ? (b[sortKey] as number) - (a[sortKey] as number) : String(a[sortKey]).localeCompare(String(b[sortKey]))));
    const sel = MATERIALS.filter((m) => compare.has(m.name));
    const bars = (key: keyof Material, label: string, unit: string, better: "high" | "low") => {
      const max = Math.max(...sel.map((m) => m[key] as number), 1e-9);
      return h("div", { class: "xcmp" }, h("b", {}, `${label} (${unit})${better === "low" ? " — lower is better" : ""}`), sel.map((m) => h("div", { class: "xbar" }, h("span", {}, m.name), h("div", { class: "meter" }, h("i", { style: `width:${((m[key] as number) / max) * 100}%` })), h("em", {}, fmtNum(m[key] as number)))));
    };
    const use = h("input", { class: "hinput", placeholder: "What's it for? e.g. outdoor drone arm", "aria-label": "What the material is for" }) as HTMLInputElement;
    return h("div", { class: "xgrid two" },
      h("div", { class: "xcol wide2" }, card("MATERIALS DATABASE", h("p", { class: "xmuted" }, "Typical values; real ones vary by grade. Tick up to 5 to compare. Click a heading to sort."),
        h("div", { class: "xtable mats" },
          h("div", { class: "xtr head" }, h("span", {}), cols.map(([k, l, u]) => h("button", { class: sortKey === k ? "on" : "", onclick: () => { sortKey = k; render(); } }, l, u ? h("small", {}, u) : null))),
          rows.map((m) => h("label", { class: "xtr" + (compare.has(m.name) ? " sel" : "") },
            h("input", { type: "checkbox", checked: compare.has(m.name), "aria-label": `Compare ${m.name}`, onchange: () => { if (compare.has(m.name)) compare.delete(m.name); else if (compare.size < 5) compare.add(m.name); render(); } }),
            h("span", {}, m.name), h("span", {}, m.cat), h("span", {}, fmtNum(m.density)), h("span", {}, fmtNum(m.tensile)), h("span", {}, fmtNum(m.modulus)), h("span", {}, fmtNum(m.maxT)), h("span", {}, fmtNum(m.cost))))))),
      h("div", { class: "xcol" }, card("COMPARE", sel.length ? h("div", {}, bars("tensile", "Strength", "MPa", "high"), bars("modulus", "Stiffness", "GPa", "high"), bars("density", "Density", "g/cm³", "low"), bars("maxT", "Max temperature", "°C", "high"), bars("cost", "Cost", "$/kg", "low"),
        h("div", { class: "xcmp" }, h("b", {}, "Strength per weight (specific strength)"), sel.map((m) => h("div", { class: "xbar" }, h("span", {}, m.name), h("em", {}, `${fmtNum(m.tensile / m.density)} kN·m/kg`)))),
        h("div", { class: "xcmp" }, h("b", {}, "How to make it"), sel.map((m) => h("div", { class: "xbar" }, h("span", {}, m.name), h("em", {}, m.make))))) : h("p", { class: "xmuted" }, "Tick materials to compare.")),
        card("MATERIAL RESEARCH", use, h("button", { class: "hbtn-wide", onclick: () => use.value.trim() && o.openMinds("materials", use.value.trim(), `Candidates I'm considering: ${sel.map((m) => m.name).join(", ")}`) }, "ASK AI"))));
  }

  // ── simulations ──
  const beam = { type: "cantilever", L: 200, P: 50, sec: "rect", b: 20, hgt: 10, d: 12, mat: "Aluminium 6061-T6" };
  const elec = { V: 5, R: 10000, C: 100, Vs: 5, Vf: 2, I: 20, mAh: 2000, mA: 150 };
  let csv = "", csvStats: { name: string; min: number; max: number; mean: number }[] = [], csvRows: number[][] = [], csvHead: string[] = [];

  function beamCalc() {
    const m = MATERIALS.find((x) => x.name === beam.mat)!;
    const E = m.modulus * 1000; // MPa
    const I = beam.sec === "rect" ? (beam.b * beam.hgt ** 3) / 12 : (Math.PI * beam.d ** 4) / 64;
    const c = beam.sec === "rect" ? beam.hgt / 2 : beam.d / 2;
    const L = beam.L, P = beam.P, w = P / L;
    const xs = Array.from({ length: 41 }, (_, i) => (L * i) / 40);
    let defl: number[], Mmax: number;
    if (beam.type === "cantilever") { defl = xs.map((x) => (P * x * x * (3 * L - x)) / (6 * E * I)); Mmax = P * L; }
    else if (beam.type === "center") { defl = xs.map((x) => { const a = x <= L / 2 ? x : L - x; return (P * a * (3 * L * L - 4 * a * a)) / (48 * E * I); }); Mmax = (P * L) / 4; }
    else { defl = xs.map((x) => (w * x * (L ** 3 - 2 * L * x * x + x ** 3)) / (24 * E * I)); Mmax = (w * L * L) / 8; }
    const stress = (Mmax * c) / I;
    return { xs, defl, max: Math.max(...defl), stress, sf: m.tensile / stress, m };
  }

  function viewSimulate(): HTMLElement {
    const num = (obj: any, k: string, label: string, unit: string) => field(`${label} (${unit})`, h("input", { class: "hinput sm", type: "number", value: String(obj[k]), onchange: (e: Event) => { obj[k] = Number((e.target as HTMLInputElement).value) || 0; render(); } }));
    const r = beamCalc();
    const beamCv = h("canvas", { class: "xplot", role: "img", "aria-label": "Beam deflection along its length" }) as HTMLCanvasElement;
    const rcCv = h("canvas", { class: "xplot", role: "img", "aria-label": "Capacitor charging curve" }) as HTMLCanvasElement;
    const csvCv = h("canvas", { class: "xplot", role: "img", "aria-label": "Your data plotted" }) as HTMLCanvasElement;
    const tau = (elec.R * elec.C) / 1e6;
    const ts = Array.from({ length: 60 }, (_, i) => (5 * tau * i) / 59);
    setTimeout(() => {
      plot(beamCv, r.xs, [r.defl.map((d) => -d)], { xl: "position along beam (mm)", yl: "deflection (mm)", colors: ["#5ad8ff"] });
      plot(rcCv, ts, [ts.map((t) => elec.V * (1 - Math.exp(-t / tau)))], { xl: "time (s)", yl: "capacitor voltage (V)", colors: ["#ffb040"] });
      if (csvRows.length && csvHead.length > 1) plot(csvCv, csvRows.map((row, i) => (Number.isFinite(row[0]) ? row[0] : i)), csvHead.slice(1, 4).map((_, k) => csvRows.map((row) => row[k + 1])), { xl: csvHead[0], yl: "value", colors: ["#5ad8ff", "#ffb040", "#40ffa0"], names: csvHead.slice(1, 4) });
      else if (csvRows.length) plot(csvCv, csvRows.map((_, i) => i), [csvRows.map((row) => row[0])], { xl: "row", yl: csvHead[0] ?? "value", colors: ["#5ad8ff"] });
    }, 0);
    const parseCsv = () => {
      const lines = csv.trim().split(/\r?\n/).filter(Boolean);
      if (lines.length < 2) { csvStats = []; csvRows = []; render(); return; }
      const sep = lines[0].includes("\t") ? "\t" : lines[0].includes(";") ? ";" : ",";
      const first = lines[0].split(sep);
      const hasHead = first.some((x) => isNaN(Number(x)));
      csvHead = hasHead ? first.map((x) => x.trim()) : first.map((_, i) => `col ${i + 1}`);
      csvRows = lines.slice(hasHead ? 1 : 0, 5001).map((l) => l.split(sep).map((x) => Number(x.trim())));
      csvStats = csvHead.map((name, k) => { const v = csvRows.map((r2) => r2[k]).filter(Number.isFinite); return { name, min: Math.min(...v), max: Math.max(...v), mean: v.reduce((a, b) => a + b, 0) / Math.max(1, v.length) }; }).filter((s) => Number.isFinite(s.mean));
      render();
    };
    const csvIn = h("textarea", { class: "hinput mono", rows: "5", placeholder: "Paste CSV or tab-separated data (first row can be headings)", "aria-label": "Simulation or test data", oninput: (e: Event) => { csv = (e.target as HTMLTextAreaElement).value; } }, csv);
    const ledR = (elec.Vs - elec.Vf) / (elec.I / 1000);
    return h("div", { class: "xgrid three" },
      h("div", { class: "xcol" }, card("BEAM / BRACKET",
        field("Support", h("select", { class: "hinput sm", onchange: (e: Event) => { beam.type = (e.target as HTMLSelectElement).value; render(); } }, [["cantilever", "Fixed one end, load at tip"], ["center", "Supported both ends, load in middle"], ["uniform", "Supported both ends, spread load"]].map(([v, l]) => h("option", { value: v, selected: v === beam.type ? "" : undefined }, l)))),
        num(beam, "L", "Length", "mm"), num(beam, "P", "Load", "N"),
        field("Cross-section", h("select", { class: "hinput sm", onchange: (e: Event) => { beam.sec = (e.target as HTMLSelectElement).value; render(); } }, h("option", { value: "rect", selected: beam.sec === "rect" ? "" : undefined }, "Rectangle"), h("option", { value: "round", selected: beam.sec === "round" ? "" : undefined }, "Round rod"))),
        beam.sec === "rect" ? h("div", { class: "xrow" }, num(beam, "b", "Width", "mm"), num(beam, "hgt", "Height", "mm")) : num(beam, "d", "Diameter", "mm"),
        field("Material", h("select", { class: "hinput sm", onchange: (e: Event) => { beam.mat = (e.target as HTMLSelectElement).value; render(); } }, MATERIALS.map((m) => h("option", { value: m.name, selected: m.name === beam.mat ? "" : undefined }, m.name)))),
        h("small", { class: "xmuted" }, "1 kg weighs about 9.8 N."))),
      h("div", { class: "xcol" }, card("BEAM RESULT", beamCv,
        h("div", { class: "kv" }, h("span", {}, "MAX BEND"), h("span", {}, `${fmtNum(r.max)} mm`), h("span", {}, "MAX STRESS"), h("span", {}, `${fmtNum(r.stress)} MPa`), h("span", {}, "SAFETY FACTOR"), h("span", { class: r.sf < 1.5 ? "xwarn" : "" }, `${fmtNum(r.sf)} ${r.sf < 1 ? "— WILL FAIL" : r.sf < 1.5 ? "— too close" : r.sf < 3 ? "— OK" : "— strong"}`)),
        h("small", { class: "xmuted" }, "Simple beam theory for solid sections. 3D prints are weaker across layers; aim for a safety factor of 3+ there."),
        h("button", { class: "hbtn-wide ghost", onclick: () => o.openMinds("simulation", "Explain this beam result and how to improve the design.", `Beam ${beam.type}, L=${beam.L} mm, load ${beam.P} N, ${beam.sec === "rect" ? `${beam.b}×${beam.hgt} mm rectangle` : `${beam.d} mm rod`}, ${beam.mat}. Max deflection ${fmtNum(r.max)} mm, max stress ${fmtNum(r.stress)} MPa, safety factor ${fmtNum(r.sf)}.`) }, "EXPLAIN WITH AI")),
        card("ELECTRONICS", h("div", { class: "xrow" }, num(elec, "V", "Supply", "V"), num(elec, "R", "R", "Ω"), num(elec, "C", "C", "µF")), rcCv,
          h("div", { class: "kv" }, h("span", {}, "TIME CONSTANT τ"), h("span", {}, `${fmtNum(tau)} s`), h("span", {}, "99% CHARGED"), h("span", {}, `${fmtNum(tau * 5)} s`)),
          h("div", { class: "xrow" }, num(elec, "Vs", "LED supply", "V"), num(elec, "Vf", "LED Vf", "V"), num(elec, "I", "Current", "mA")),
          h("div", { class: "kv" }, h("span", {}, "LED RESISTOR"), h("span", {}, ledR > 0 ? `${fmtNum(ledR)} Ω, ${fmtNum((elec.I / 1000) ** 2 * ledR)} W` : "supply too low")),
          h("div", { class: "xrow" }, num(elec, "mAh", "Battery", "mAh"), num(elec, "mA", "Draw", "mA")),
          h("div", { class: "kv" }, h("span", {}, "RUNTIME"), h("span", {}, `${fmtNum((elec.mAh / Math.max(1, elec.mA)) * 0.85)} h (85% usable)`)))),
      h("div", { class: "xcol" }, card("YOUR SIMULATION DATA", csvIn, h("button", { class: "hbtn-wide", onclick: parseCsv }, "ANALYZE"),
        csvStats.length ? h("div", {}, csvCv, h("div", { class: "xtable" }, h("div", { class: "xtr head" }, h("span", {}, "COLUMN"), h("span", {}, "MIN"), h("span", {}, "MAX"), h("span", {}, "MEAN")), csvStats.map((s) => h("div", { class: "xtr" }, h("span", {}, s.name), h("span", {}, fmtNum(s.min)), h("span", {}, fmtNum(s.max)), h("span", {}, fmtNum(s.mean))))),
          h("button", { class: "hbtn-wide ghost", onclick: () => o.openMinds("simulation", "What does this simulation/test data show?", `${csvRows.length} rows. Columns: ${csvStats.map((s) => `${s.name} (min ${fmtNum(s.min)}, max ${fmtNum(s.max)}, mean ${fmtNum(s.mean)})`).join("; ")}\nFirst rows:\n${csv.trim().split(/\r?\n/).slice(0, 25).join("\n")}`) }, "EXPLAIN WITH AI")) : null)));
  }

  // ── inventory ──
  async function loadInv() { try { inventory = (await call<{ inventory: InvItem[] }>("brain_get")).inventory; } catch { inventory = []; } if (sub === "inventory") render(); }
  function viewInventory(): HTMLElement {
    const nm = h("input", { class: "hinput", placeholder: "Name — e.g. MG996R servo", "aria-label": "Item name" }) as HTMLInputElement;
    const kind = h("select", { class: "hinput sm", "aria-label": "Kind" }, ["component", "part", "tool", "material"].map((k) => h("option", { value: k }, k))) as HTMLSelectElement;
    const qty = h("input", { class: "hinput sm", type: "number", value: "1", "aria-label": "Quantity" }) as HTMLInputElement;
    const loc = h("input", { class: "hinput sm", placeholder: "Where", "aria-label": "Location" }) as HTMLInputElement;
    const proj = h("input", { class: "hinput sm", placeholder: "Project", "aria-label": "Project" }) as HTMLInputElement;
    const add = async () => { if (!nm.value.trim()) return; await call("brain_put", { kind: "item", item: { name: nm.value.trim(), kind: kind.value, qty: Number(qty.value) || 0, unit: "", location: loc.value.trim(), project: proj.value.trim(), notes: "" } }); await loadInv(); };
    const f = invFilter.toLowerCase();
    const list = inventory.filter((i) => !f || `${i.name} ${i.kind} ${i.location} ${i.project}`.toLowerCase().includes(f));
    const save = (i: InvItem) => void call("brain_put", { kind: "item", item: i }).then(loadInv);
    return h("div", { class: "xgrid one" }, card("PARTS, COMPONENTS & TOOLS",
      h("div", { class: "xrow" }, nm, kind, qty, loc, proj, h("button", { class: "hbtn-wide", onclick: () => void add() }, "ADD")),
      h("input", { class: "hinput", placeholder: "Filter", "aria-label": "Filter inventory", value: invFilter, oninput: (e: Event) => { invFilter = (e.target as HTMLInputElement).value; render(); (body.querySelector("input[aria-label='Filter inventory']") as HTMLInputElement)?.focus(); } }),
      list.length ? h("div", { class: "xtable inv" }, h("div", { class: "xtr head" }, h("span", {}, "ITEM"), h("span", {}, "KIND"), h("span", {}, "QTY"), h("span", {}, "WHERE"), h("span", {}, "PROJECT"), h("span", {})),
        list.map((i) => h("div", { class: "xtr" + (i.qty <= 0 && i.kind !== "tool" ? " low" : "") }, h("span", {}, i.name), h("span", {}, i.kind),
          h("span", { class: "xqty" }, h("button", { class: "xx", "aria-label": `One less ${i.name}`, onclick: () => save({ ...i, qty: Math.max(0, i.qty - 1) }) }, "−"), String(i.qty), h("button", { class: "xx", "aria-label": `One more ${i.name}`, onclick: () => save({ ...i, qty: i.qty + 1 }) }, "+")),
          h("span", {}, i.location), h("span", {}, i.project), h("button", { class: "xx", "aria-label": `Delete ${i.name}`, onclick: () => void call("brain_delete", { kind: "item", id: i.id }).then(loadInv) }, "✕")))) : h("p", { class: "xmuted" }, "Track what you have and where it is. Items at 0 are flagged so you know what to reorder.")));
  }

  function setSub(s: Sub) { sub = s; localStorage.setItem("murmur-shop-sub", s); if (s === "inventory") void loadInv(); render(); }
  function render() {
    tabsEl.replaceChildren(subtabs(SUBS, sub, (id) => setSub(id as Sub), "Workshop sections"));
    const v: Record<Sub, () => HTMLElement> = { model: viewModel, blueprint: viewBlueprint, materials: viewMaterials, simulate: viewSimulate, inventory: viewInventory };
    body.replaceChildren(v[sub]());
  }

  void on<{ action: string; prompt: string }>("workshop", (w) => { if (w.action === "cad") void cad(w.prompt, false); else if (w.action === "diagram") void makeDiagram(w.prompt); });

  return {
    show() { active = true; render(); },
    hide() { active = false; },
    step() {
      if (!active || sub !== "model" || !renderer) return;
      controls.update();
      renderer.render(scene, camera);
    },
  };
}
