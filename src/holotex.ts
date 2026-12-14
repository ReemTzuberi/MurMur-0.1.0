// Real-looking surfaces for the Holo Desk models: every texture is drawn here on a small
// canvas (no downloads), so it works offline and stays light on a PC without a graphics card.
// Also: little pictures of each kind of hardware part, and floating name labels for 3D models.
import * as THREE from "three";

export type Finish = "steel" | "aluminium" | "copper" | "brass" | "carbon" | "pcb" | "plastic" | "rubber" | "glass" | "wood" | "magnet" | "coil" | "titanium";

const cache = new Map<string, THREE.CanvasTexture>();
function rnd(seed: number) { let s = seed >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

function paint(key: string, size: number, draw: (g: CanvasRenderingContext2D, n: number, r: () => number) => void) {
  const hit = cache.get(key); if (hit) return hit;
  const c = document.createElement("canvas"); c.width = c.height = size;
  const g = c.getContext("2d")!;
  draw(g, size, rnd(key.length * 7919 + size));
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  cache.set(key, t); return t;
}
function brushed(g: CanvasRenderingContext2D, n: number, r: () => number, base: [number, number, number], spread: number) {
  g.fillStyle = `rgb(${base.join(",")})`; g.fillRect(0, 0, n, n);
  for (let y = 0; y < n; y++) {
    const v = (r() - 0.5) * spread;
    g.fillStyle = `rgba(${v > 0 ? "255,255,255" : "0,0,0"},${Math.abs(v) / 255})`;
    g.fillRect(0, y, n, 1);
  }
  for (let i = 0; i < n * 2; i++) { g.fillStyle = `rgba(255,255,255,${r() * 0.08})`; g.fillRect(r() * n, r() * n, r() * n * 0.4, 1); }
}

/** A colour picture of a surface finish (wraps around a part). */
export function finishTexture(f: Finish): THREE.CanvasTexture {
  return paint("f-" + f, 256, (g, n, r) => {
    switch (f) {
      case "steel": brushed(g, n, r, [150, 156, 164], 34); break;
      case "titanium": brushed(g, n, r, [128, 130, 140], 30); g.fillStyle = "rgba(120,110,180,.12)"; g.fillRect(0, 0, n, n); break;
      case "aluminium": brushed(g, n, r, [196, 202, 210], 22); break;
      case "brass": brushed(g, n, r, [190, 150, 70], 30); break;
      case "copper": brushed(g, n, r, [184, 108, 62], 34); break;
      case "magnet": brushed(g, n, r, [70, 72, 78], 18); g.fillStyle = "rgba(200,40,40,.5)"; g.fillRect(0, 0, n, n / 2); break;
      case "coil": {
        g.fillStyle = "#6b3416"; g.fillRect(0, 0, n, n);
        for (let y = 0; y < n; y += 4) {
          const gr = g.createLinearGradient(0, y, 0, y + 4);
          gr.addColorStop(0, "#5a2a10"); gr.addColorStop(0.45, "#f0a868"); gr.addColorStop(1, "#5a2a10");
          g.fillStyle = gr; g.fillRect(0, y, n, 4);
        }
        break;
      }
      case "carbon": {
        g.fillStyle = "#16181c"; g.fillRect(0, 0, n, n);
        const s = 16;
        for (let y = 0; y < n; y += s) for (let x = 0; x < n; x += s) {
          const along = ((x + y) / s) % 2 === 0;
          const gr = along ? g.createLinearGradient(x, y, x + s, y) : g.createLinearGradient(x, y, x, y + s);
          gr.addColorStop(0, "#202329"); gr.addColorStop(0.5, "#4a505a"); gr.addColorStop(1, "#202329");
          g.fillStyle = gr; g.fillRect(x + 1, y + 1, s - 2, s - 2);
        }
        break;
      }
      case "pcb": {
        g.fillStyle = "#0f5132"; g.fillRect(0, 0, n, n);
        g.strokeStyle = "rgba(210,180,90,.85)"; g.lineWidth = 2;
        for (let i = 0; i < 34; i++) {
          let x = Math.round(r() * n / 8) * 8, y = Math.round(r() * n / 8) * 8;
          g.beginPath(); g.moveTo(x, y);
          for (let k = 0; k < 4; k++) { if (r() < 0.5) x += (r() < 0.5 ? -1 : 1) * 24; else y += (r() < 0.5 ? -1 : 1) * 24; g.lineTo(x, y); }
          g.stroke(); g.fillStyle = "#d8c27a"; g.beginPath(); g.arc(x, y, 3, 0, 7); g.fill();
        }
        for (let i = 0; i < 5; i++) { // chips
          const w = 24 + r() * 30, x = r() * (n - w), y = r() * (n - w);
          g.fillStyle = "#15171a"; g.fillRect(x, y, w, w * 0.8);
          g.fillStyle = "#c9c9c9"; for (let p = 4; p < w - 2; p += 5) { g.fillRect(x + p, y - 3, 2, 3); g.fillRect(x + p, y + w * 0.8, 2, 3); }
          g.fillStyle = "rgba(255,255,255,.35)"; g.font = "7px monospace"; g.fillText("IC" + Math.floor(r() * 90 + 10), x + 3, y + 10);
        }
        break;
      }
      case "plastic": g.fillStyle = "#2b2f36"; g.fillRect(0, 0, n, n); for (let i = 0; i < 4000; i++) { g.fillStyle = `rgba(255,255,255,${r() * 0.05})`; g.fillRect(r() * n, r() * n, 1.5, 1.5); } break;
      case "rubber": g.fillStyle = "#1c1d20"; g.fillRect(0, 0, n, n); for (let i = 0; i < 3000; i++) { g.fillStyle = `rgba(0,0,0,${r() * 0.3})`; g.fillRect(r() * n, r() * n, 2, 2); } break;
      case "glass": { const gr = g.createLinearGradient(0, 0, n, n); gr.addColorStop(0, "#9fd8ff"); gr.addColorStop(0.5, "#e8f7ff"); gr.addColorStop(1, "#7cc0ea"); g.fillStyle = gr; g.fillRect(0, 0, n, n); break; }
      case "wood": {
        g.fillStyle = "#a0723f"; g.fillRect(0, 0, n, n);
        for (let y = 0; y < n; y += 2) { g.fillStyle = `rgba(70,40,15,${0.08 + 0.18 * Math.abs(Math.sin(y * 0.09 + Math.sin(y * 0.013) * 4))})`; g.fillRect(0, y, n, 2); }
        break;
      }
    }
  });
}

/** Which finish a Workshop part gets, from its material and name. */
export function finishFor(material = "", name = "", color = ""): Finish {
  const s = `${material} ${name}`.toLowerCase();
  if (/carbon/.test(s)) return "carbon";
  if (/pcb|fr-?4|board|circuit|controller board|esp32|arduino/.test(s)) return "pcb";
  if (/coil|winding|stator/.test(s)) return "coil";
  if (/magnet|neodym/.test(s)) return "magnet";
  if (/copper/.test(s)) return "copper";
  if (/brass|bronze/.test(s)) return "brass";
  if (/titan/.test(s)) return "titanium";
  if (/alu/.test(s)) return "aluminium";
  if (/steel|iron|bolt|screw|shaft|bearing|metal|nut/.test(s)) return "steel";
  if (/rubber|tpu|tyre|tire|silicone|grip/.test(s)) return "rubber";
  if (/glass|acrylic|lens|polycarb|window|screen/.test(s)) return "glass";
  if (/wood|plywood|mdf|oak|pine/.test(s)) return "wood";
  if (/pla|abs|petg|nylon|plastic|resin|case|housing|shell/.test(s)) return "plastic";
  return color && /^#?(?:[89a-f][0-9a-f]){3}$/i.test(color) ? "aluminium" : "plastic";
}

const SHINE: Record<Finish, [number, number]> = { // [shininess, how metallic the highlight is]
  steel: [70, 0.9], titanium: [60, 0.8], aluminium: [90, 0.9], brass: [80, 0.9], copper: [80, 0.9], magnet: [30, 0.5], coil: [90, 0.9],
  carbon: [100, 0.6], pcb: [40, 0.3], plastic: [25, 0.2], rubber: [5, 0.05], glass: [140, 1], wood: [10, 0.05],
};
/** A lit material with a real surface, plus a faint hologram glow in the accent colour. */
export function finishMaterial(f: Finish, accent: THREE.Color, opts: { tint?: string; repeat?: number } = {}) {
  const map = finishTexture(f).clone(); map.needsUpdate = true;
  const rep = opts.repeat ?? 1; map.repeat.set(rep, rep);
  const [shininess, metal] = SHINE[f];
  return new THREE.MeshPhongMaterial({
    map, bumpMap: map, bumpScale: f === "rubber" || f === "carbon" || f === "coil" ? 0.03 : 0.012,
    color: opts.tint ? new THREE.Color(opts.tint).lerp(new THREE.Color("#ffffff"), 0.55) : 0xffffff,
    shininess, specular: new THREE.Color(0xffffff).multiplyScalar(0.25 + metal * 0.6),
    emissive: accent.clone().multiplyScalar(0.09),
    transparent: f === "glass", opacity: f === "glass" ? 0.55 : 1,
  });
}

/** A floating name label (always faces you) with a line down to the part. */
export function label(text: string, accent: THREE.Color, sub = ""): THREE.Sprite {
  const c = document.createElement("canvas"); const w = 512, h = sub ? 140 : 96; c.width = w; c.height = h;
  const g = c.getContext("2d")!;
  const a = `rgb(${Math.round(accent.r * 255)},${Math.round(accent.g * 255)},${Math.round(accent.b * 255)})`;
  g.fillStyle = "rgba(4,14,24,.82)"; g.strokeStyle = a; g.lineWidth = 3;
  g.beginPath(); g.roundRect(4, 4, w - 8, h - 8, 14); g.fill(); g.stroke();
  g.fillStyle = a; g.fillRect(4, 18, 8, h - 36);
  g.fillStyle = "#f2fbff"; g.font = "600 40px 'Segoe UI', system-ui, sans-serif"; g.fillText(text, 28, 60);
  if (sub) { g.fillStyle = "rgba(223,246,255,.7)"; g.font = "30px 'Segoe UI', system-ui, sans-serif"; g.fillText(sub, 28, 110); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, depthTest: false, depthWrite: false }));
  s.scale.set(0.9, (0.9 * h) / w, 1); s.renderOrder = 10;
  return s;
}

// ───────── pictures of hardware parts (for the parts bench) ─────────
const PIC: [RegExp, string][] = [
  [/batter|cell|li-?ion|lipo|aa\b/, `<rect x="14" y="10" width="36" height="46" rx="5" fill="#2d3a45" stroke="#9fd8ff"/><rect x="25" y="5" width="14" height="6" rx="2" fill="#c9c9c9"/><rect x="18" y="16" width="28" height="12" fill="#3ccf7a"/><rect x="18" y="30" width="28" height="12" fill="#3ccf7a" opacity=".7"/><text x="32" y="53" font-size="8" fill="#fff" text-anchor="middle">+  −</text>`],
  [/motor|haptic|vibrat|fan/, `<circle cx="32" cy="32" r="20" fill="#8a929c" stroke="#dfe6ee"/><circle cx="32" cy="32" r="13" fill="#b5642e"/><circle cx="32" cy="32" r="4" fill="#dfe6ee"/><rect x="46" y="29" width="14" height="6" fill="#c9c9c9"/><path d="M20 20 l24 24 M44 20 l-24 24" stroke="#5a2a10" stroke-width="2"/>`],
  [/camera|lens|image sensor|cmos/, `<rect x="8" y="16" width="48" height="34" rx="6" fill="#20252c" stroke="#9fd8ff"/><circle cx="32" cy="33" r="12" fill="#0d1218" stroke="#c9c9c9" stroke-width="2"/><circle cx="32" cy="33" r="6" fill="#3a6ea8"/><circle cx="29" cy="30" r="2" fill="#fff"/>`],
  [/speaker|buzzer|audio|mic/, `<circle cx="32" cy="32" r="22" fill="#262b31" stroke="#c9c9c9"/><circle cx="32" cy="32" r="14" fill="#3b4048"/><circle cx="32" cy="32" r="5" fill="#8a929c"/>`],
  [/led|light|infrared|ir /, `<path d="M22 40 v-14 a10 10 0 0 1 20 0 v14z" fill="#ff5b6e" opacity=".85" stroke="#ffd0d6"/><rect x="20" y="40" width="24" height="4" fill="#c9c9c9"/><path d="M27 44 v14 M37 44 v10" stroke="#c9c9c9" stroke-width="2"/><path d="M10 18 l6 4 M54 18 l-6 4 M32 6 v6" stroke="#ffd0d6" stroke-width="2"/>`],
  [/antenna|bluetooth|wi-?fi|radio|wireless/, `<rect x="29" y="26" width="6" height="30" fill="#c9c9c9"/><path d="M20 22 a16 16 0 0 1 24 0 M14 15 a25 25 0 0 1 36 0" stroke="#9fd8ff" stroke-width="3" fill="none"/>`],
  [/stick|joystick|thumb/, `<rect x="10" y="34" width="44" height="20" rx="4" fill="#2d3a45" stroke="#9fd8ff"/><rect x="29" y="16" width="6" height="20" fill="#8a929c"/><ellipse cx="32" cy="14" rx="13" ry="6" fill="#1c1d20" stroke="#c9c9c9"/>`],
  [/button|switch|trigger|key/, `<rect x="12" y="30" width="40" height="20" rx="4" fill="#2d3a45" stroke="#9fd8ff"/><rect x="22" y="18" width="20" height="14" rx="4" fill="#ff9c4a"/><path d="M16 50 v8 M48 50 v8" stroke="#c9c9c9" stroke-width="2"/>`],
  [/screw|bolt|fastener|torx/, `<rect x="27" y="22" width="10" height="34" fill="#a8b0ba"/><path d="M27 28h10M27 34h10M27 40h10M27 46h10" stroke="#5f6670"/><rect x="18" y="12" width="28" height="10" rx="3" fill="#c9d0d8"/><path d="M32 13 v8 M28 17 h8" stroke="#3b4048" stroke-width="2"/>`],
  [/connector|cable|usb|port|flex|ribbon|wire/, `<rect x="8" y="24" width="22" height="16" rx="3" fill="#c9c9c9"/><rect x="11" y="28" width="16" height="8" fill="#2d3a45"/><path d="M30 32 C42 32 40 18 56 18" stroke="#ff9c4a" stroke-width="4" fill="none"/><path d="M30 32 C44 34 42 48 56 48" stroke="#9fd8ff" stroke-width="4" fill="none"/>`],
  [/sensor|imu|gyro|acceler|hall|touch|proximity/, `<rect x="16" y="16" width="32" height="32" rx="3" fill="#15171a" stroke="#c9c9c9"/><circle cx="21" cy="21" r="2" fill="#c9c9c9"/><path d="M32 22 v20 M22 32 h20" stroke="#9fd8ff" stroke-width="2"/><circle cx="32" cy="32" r="5" fill="none" stroke="#3ccf7a" stroke-width="2"/>`],
  [/display|screen|lcd|oled/, `<rect x="6" y="12" width="52" height="36" rx="4" fill="#0d1218" stroke="#c9c9c9" stroke-width="2"/><rect x="10" y="16" width="44" height="28" fill="#1f5f9a"/><path d="M14 38 l10-10 8 6 10-12 8 8" stroke="#9fd8ff" stroke-width="2" fill="none"/><rect x="26" y="50" width="12" height="4" fill="#c9c9c9"/>`],
  [/chip|micro|processor|soc|mcu|ic\b|controller|memory|flash|driver|regulator|charger/, `<rect x="16" y="16" width="32" height="32" rx="2" fill="#15171a" stroke="#8a929c"/>${[20, 26, 32, 38, 44].map((p) => `<rect x="${p - 1}" y="10" width="2" height="6" fill="#c9c9c9"/><rect x="${p - 1}" y="48" width="2" height="6" fill="#c9c9c9"/><rect x="10" y="${p - 1}" width="6" height="2" fill="#c9c9c9"/><rect x="48" y="${p - 1}" width="6" height="2" fill="#c9c9c9"/>`).join("")}<circle cx="21" cy="21" r="2" fill="#8a929c"/>`],
  [/board|pcb|mainboard|logic/, `<rect x="6" y="12" width="52" height="40" rx="3" fill="#0f5132" stroke="#3ccf7a"/><path d="M12 20 h16 v10 h12 M12 44 h20 v-8 h18 M44 18 v12" stroke="#d8c27a" stroke-width="2" fill="none"/><rect x="34" y="34" width="14" height="12" fill="#15171a"/><circle cx="12" cy="18" r="2" fill="#d8c27a"/>`],
  [/spring|clip/, `<path d="M18 10 ${Array.from({ length: 7 }, (_, i) => `L46 ${14 + i * 6} L18 ${17 + i * 6}`).join(" ")}" stroke="#c9d0d8" stroke-width="3" fill="none"/>`],
  [/case|shell|housing|cover|plastic|frame|lid/, `<path d="M10 22 l22-12 22 12 v22 l-22 12 -22-12z" fill="#2b2f36" stroke="#9fd8ff"/><path d="M10 22 l22 12 22-12 M32 34 v22" stroke="#9fd8ff" opacity=".6"/>`],
];
/** A small drawing of a hardware part, picked from its name and group, as an <img> data URL. */
export function partPicture(name: string, group = ""): string {
  const s = `${name} ${group}`.toLowerCase();
  const body = (PIC.find(([re]) => re.test(s)) ?? PIC[PIC.length - 1])[1];
  return "data:image/svg+xml;utf8," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" font-family="sans-serif">${body}</svg>`);
}
