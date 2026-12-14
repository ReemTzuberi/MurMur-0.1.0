// The World tab: a satellite Earth with live layers (planes, earthquakes, volcanoes, fires,
// storms, ice, accidents in the news), country search with news and sharp close-ups, and a
// button that opens the same globe in a VR headset.
import * as THREE from "three";
import { call } from "./api";
import {
  BASES, Globe, closeupBox, countryAt, countryInText, eventGroup, EVENT_STYLE, findCountry, searchCountries,
  type BaseId, type Country, type Feed, type News, type Plane, type Pick,
} from "./worldglobe";

type Kids = (Node | string | null | undefined | false)[];
function h(tag: string, props: Record<string, any> = {}, ...kids: Kids): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, String(v));
  }
  for (const c of kids) if (c) el.append(c);
  return el;
}
const ago = (t: number) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const fmtPop = (n: number) => n >= 1e9 ? `${(n / 1e9).toFixed(2)} billion` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} million` : `${Math.round(n / 1000)} thousand`;
const open = (url: string) => void call("launch_target", { target: url }).catch(() => {});
const hash = (s: string) => { let x = 2166136261; for (const c of s) x = Math.imul(x ^ c.charCodeAt(0), 16777619); return ((x >>> 0) % 10000) / 10000; };

interface Opts { stage: HTMLElement; left: HTMLElement; right: HTMLElement; soft: boolean; log: (m: string) => void; banner: (t: string) => void }
interface Item { layer: string; title: string; sub: string; lat: number; lon: number; url: string; time?: number; extra?: [string, string][] }

const LAYER_ORDER = ["planes", "quakes", "volcanoes", "wildfires", "severeStorms", "floods", "seaLakeIce", "incidents", "other"];
const STORE = "murmur-world-layers";

export function createWorld(o: Opts) {
  const canvas = h("canvas", { class: "layer world-canvas", "aria-label": "Globe. Drag to turn, scroll to zoom, click a country or a marker." }) as HTMLCanvasElement;
  const tip = h("div", { class: "wtip", role: "status" });
  o.stage.append(canvas, tip);

  let renderer: THREE.WebGLRenderer | null = null;
  let scene: THREE.Scene, camera: THREE.PerspectiveCamera, globe: Globe;
  let active = false;
  const view = { yaw: -1.2, pitch: 0.45, dist: 2.9, tyaw: -1.2, tpitch: 0.45, tdist: 2.9, spin: 0, idleSince: 0 };
  let layersOn: Record<string, boolean> = { planes: true, quakes: true, volcanoes: true, wildfires: true, severeStorms: true, floods: true, seaLakeIce: false, incidents: true, other: false };
  try { Object.assign(layersOn, JSON.parse(localStorage.getItem(STORE) ?? "{}")); } catch { /* defaults */ }
  let base: BaseId = "satellite";
  let borders = true;
  const items = new Map<string, Item[]>();
  let feed: Feed | null = null, feedAt = 0, feedErr = "";
  let planes: Plane[] = [], planesAt = 0, planesWide = true, planesErr = "", planesBusy = false;
  let selected: Country | null = null, detail: Item | null = null;
  let news: News[] = [], newsState: "idle" | "loading" | "error" = "idle";
  let vr: { running: boolean; url: string; code: string; ip: string } | null = null;

  function init() {
    if (renderer) return;
    renderer = new THREE.WebGLRenderer({ canvas, antialias: !o.soft, alpha: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(o.soft ? 0.75 : Math.min(devicePixelRatio, 1.5));
    renderer.setClearColor(0x000000, 0);
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(38, 1, 0.01, 100);
    globe = new Globe({ texSize: o.soft ? 2048 : 4096 });
    scene.add(globe.group);
    // stars
    const sp: number[] = [];
    for (let i = 0; i < 1600; i++) { const v = new THREE.Vector3().randomDirection().multiplyScalar(30 + Math.random() * 20); sp.push(v.x, v.y, v.z); }
    const sg = new THREE.BufferGeometry(); sg.setAttribute("position", new THREE.Float32BufferAttribute(sp, 3));
    scene.add(new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xbfdfff, size: 1.3, sizeAttenuation: false, transparent: true, opacity: 0.7 })));
    controls();
    resize();
  }

  function resize() {
    if (!renderer) return;
    const r = o.stage.getBoundingClientRect();
    if (r.width < 10) return;
    renderer.setSize(r.width, r.height, false);
    camera.aspect = r.width / r.height;
    // keep the globe centred between the side panels
    const lw = o.left.offsetWidth, rw = o.right.offsetWidth;
    camera.setViewOffset(r.width, r.height, (rw - lw) / 2 * 0, 0, r.width, r.height);
    camera.updateProjectionMatrix();
  }

  // ───── mouse ─────
  function controls() {
    let drag: { x: number; y: number; moved: number } | null = null;
    canvas.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY, moved: 0 }; canvas.setPointerCapture(e.pointerId); view.spin = 0; });
    canvas.addEventListener("pointermove", (e) => {
      if (drag) {
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        drag.moved += Math.abs(dx) + Math.abs(dy);
        const k = 0.0045 * (view.dist - 0.95);
        view.tyaw += dx * k; view.tpitch = Math.max(-1.4, Math.min(1.4, view.tpitch + dy * k));
        view.spin = dx * k * 0.6;
        drag.x = e.clientX; drag.y = e.clientY;
        view.idleSince = performance.now();
      } else hover(e);
    });
    canvas.addEventListener("pointerup", (e) => { const d = drag; drag = null; if (d && d.moved < 6) click(e); });
    canvas.addEventListener("wheel", (e) => { e.preventDefault(); view.tdist = Math.max(1.12, Math.min(4.2, view.tdist * (e.deltaY > 0 ? 1.12 : 0.89))); view.idleSince = performance.now(); }, { passive: false });
    canvas.addEventListener("pointerleave", () => { tip.classList.remove("on"); });
  }
  const ray = new THREE.Raycaster();
  function rayAt(e: PointerEvent) {
    const r = canvas.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    return globe.pick(ray);
  }
  let hoverAt = 0;
  function hover(e: PointerEvent) {
    const t = performance.now(); if (t - hoverAt < 70 || !renderer) return; hoverAt = t;
    const { pick, point } = rayAt(e);
    const it = pick ? itemOf(pick) : null;
    const c = !it && point ? countryAt(point[0], point[1]) : null;
    const text = it ? `${it.title}` : c ? c.n : "";
    if (!text) { tip.classList.remove("on"); canvas.style.cursor = "grab"; return; }
    canvas.style.cursor = "pointer";
    const r = o.stage.getBoundingClientRect();
    tip.textContent = text;
    tip.style.left = `${e.clientX - r.left + 14}px`; tip.style.top = `${e.clientY - r.top + 12}px`;
    tip.classList.add("on");
  }
  function click(e: PointerEvent) {
    const { pick, point } = rayAt(e);
    const it = pick ? itemOf(pick) : null;
    if (it) { detail = it; paintRight(); return; }
    if (point) { const c = countryAt(point[0], point[1]); if (c) selectCountry(c, false); }
  }
  function itemOf(p: Pick): Item | null {
    if (p.layer === "planes") {
      const pl = globe.planeAt(p.index); if (!pl) return null;
      return { layer: "planes", title: pl.call || pl.id.toUpperCase(), sub: [pl.model, pl.origin].filter(Boolean).join(" · ") || "Aircraft", lat: pl.lat, lon: pl.lon, url: `https://adsb.lol/?icao=${pl.id}`,
        extra: [["ALTITUDE", `${Math.round(pl.alt_ft).toLocaleString()} ft`], ["SPEED", `${Math.round(pl.speed_kt)} kt`], ["HEADING", `${Math.round(pl.heading)}°`]] };
    }
    return items.get(p.layer)?.[p.index] ?? null;
  }

  // ───── flying ─────
  function flyTo(lat: number, lon: number, dist?: number) {
    const f = Globe.facing(lat, lon);
    // shortest way round
    let dy = f.yaw - view.yaw; dy = ((dy + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
    view.tyaw = view.yaw + dy; view.tpitch = f.pitch;
    if (dist) view.tdist = dist;
    view.spin = 0; view.idleSince = performance.now();
  }
  async function selectCountry(c: Country, fly = true) {
    selected = c; detail = null;
    globe.select(c);
    const [s, w, n, e] = c.b;
    const span = Math.max(n - s, (e - w) * Math.cos(((n + s) / 2) * Math.PI / 180));
    if (fly) flyTo(c.c[0], c.c[1], Math.max(1.18, Math.min(2.6, 1.08 + span / 38)));
    else flyTo(c.c[0], c.c[1], Math.min(view.tdist, Math.max(1.18, Math.min(2.6, 1.08 + span / 38))));
    news = []; newsState = "loading";
    paintRight();
    setTimeout(() => void loadPlanes(), 1400); // planes near the country once the camera is there
    // sharp satellite picture of the country, and its news
    const box = closeupBox(c);
    call<string>("world_image", { s: box[0], w: box[1], n: box[2], e: box[3], px: o.soft ? 1024 : 2048 })
      .then((url) => { if (selected === c) globe.setCloseup(url, box); })
      .catch((err) => o.log(`closeup: ${String(err)}`));
    try { news = await call<News[]>("world_news", { query: c.n }); newsState = "idle"; }
    catch { newsState = "error"; }
    if (selected === c) paintRight();
  }
  function clearSelection() { selected = null; detail = null; globe?.select(null); globe?.setCloseup(null); paintRight(); }

  // ───── data ─────
  async function loadFeed() {
    try { feed = await call<Feed>("world_feed"); feedErr = feed.errors.join(" · "); feedAt = performance.now(); }
    catch (e) { feedErr = String(e); return; }
    items.clear();
    const add = (layer: string, it: Item) => { if (!items.has(layer)) items.set(layer, []); items.get(layer)!.push(it); };
    for (const q of feed.quakes) add("quakes", { layer: "quakes", title: `M${q.mag.toFixed(1)} earthquake`, sub: q.place, lat: q.lat, lon: q.lon, url: q.url, time: q.time, extra: [["MAGNITUDE", q.mag.toFixed(1)], ["DEPTH", `${q.depth_km.toFixed(0)} km`]] });
    for (const e of feed.events) { const g = eventGroup(e.kind); add(g, { layer: g, title: e.title, sub: EVENT_STYLE[g].label, lat: e.lat, lon: e.lon, url: e.url, time: Date.parse(e.date) || undefined }); }
    for (const n of feed.incidents) {
      const c = countryInText(n.title); if (!c) continue;
      const j = hash(n.title);
      add("incidents", { layer: "incidents", title: n.title, sub: `${c.n} · ${n.source}`, lat: c.c[0] + (j - 0.5) * 1.6, lon: c.c[1] + (hash(n.link) - 0.5) * 1.6, url: n.link, time: Date.parse(n.published) || undefined });
    }
    for (const layer of LAYER_ORDER) {
      if (layer === "planes") continue;
      const list = items.get(layer) ?? [];
      const color = EVENT_STYLE[layer].color;
      globe.setDots(layer, list.map((it) => ({ lat: it.lat, lon: it.lon, color, size: layer === "quakes" ? 5 + Number(it.extra?.[0]?.[1] ?? 3) * 3.2 : layer === "incidents" ? 9 : 8 })), layersOn[layer]);
    }
    globe.setPulses((feed.quakes).filter((q) => q.mag >= 5).sort((a, b) => b.mag - a.mag).map((q) => ({ lat: q.lat, lon: q.lon, color: EVENT_STYLE.quakes.color })));
    paintLeft(); if (!selected && !detail) paintRight();
  }
  /** Where the camera is looking on the globe. */
  function lookingAt(): [number, number] {
    const toCam = camera.position.clone().normalize();
    const local = globe.group.worldToLocal(toCam.add(globe.group.position)).normalize();
    const lat = 90 - Math.acos(local.y) * 180 / Math.PI;
    let lon = Math.atan2(local.z, -local.x) * 180 / Math.PI - 180; if (lon < -180) lon += 360;
    return [lat, lon];
  }
  async function loadPlanes() {
    if (!layersOn.planes || planesBusy) return;
    planesBusy = true;
    const wide = view.dist > 2.0;
    const [lat, lon] = lookingAt();
    try {
      planes = await call<Plane[]>("world_planes", { lat, lon, global: wide });
      planesWide = wide; planesErr = ""; planesAt = performance.now();
      globe.setPlanes(planes, planeSize(), layersOn.planes);
    } catch (e) { planesErr = String(e).replace(/^Error: /, ""); }
    planesBusy = false;
    paintLeft();
  }
  const planeSize = () => 0.0032 * Math.max(0.35, view.dist - 0.7);

  // ───── panels ─────
  function paintLeft() {
    if (!active) return;
    const baseBtns = h("div", { class: "wbases", role: "radiogroup", "aria-label": "Map style" }, ...BASES.map((b) =>
      h("button", { role: "radio", "aria-checked": String(base === b.id), class: base === b.id ? "on" : "", onclick: () => { base = b.id; void globe.setBase(b.id); paintLeft(); } }, h("b", {}, b.label), b.note ? h("small", {}, b.note) : null)));
    const count = (l: string) => l === "planes" ? planes.length : (items.get(l)?.length ?? 0);
    const rows = LAYER_ORDER.map((l) => {
      const st = l === "planes" ? { label: "Planes", color: "#ffe08a" } : EVENT_STYLE[l];
      const input = h("input", { type: "checkbox", checked: layersOn[l] || undefined, "aria-label": st.label }) as HTMLInputElement;
      input.onchange = () => { layersOn[l] = input.checked; try { localStorage.setItem(STORE, JSON.stringify(layersOn)); } catch { /* fine */ } globe.setVisible(l, input.checked); if (l === "planes" && input.checked) void loadPlanes(); };
      return h("label", { class: "wlayer" }, input, h("i", { style: `background:${st.color}` }), h("span", {}, st.label), h("em", {}, l === "planes" && planesErr ? "!" : String(count(l))));
    });
    const bInput = h("input", { type: "checkbox", checked: borders || undefined, "aria-label": "Country borders" }) as HTMLInputElement;
    bInput.onchange = () => { borders = bInput.checked; globe.setBorders(borders); };
    o.left.replaceChildren(
      h("div", { class: "card" }, h("h3", {}, "MAP"), baseBtns, h("label", { class: "wlayer", style: "margin-top:8px" }, bInput, h("i", { style: "background:#fff" }), h("span", {}, "Country borders"))),
      h("div", { class: "card wlayers" }, h("h3", {}, h("span", {}, "LIVE LAYERS"), h("span", {}, feed ? `UPDATED ${ago(Date.now() - (performance.now() - feedAt))}`.toUpperCase() : "LOADING…")), ...rows,
        h("p", { class: "note" }, planesErr ? `Planes: ${planesErr}` : layersOn.planes ? (planesWide ? "Planes: worldwide sample. Zoom in for every plane nearby." : "Planes: everything within ~450 km of the middle of the view.") : ""),
        feedErr ? h("p", { class: "note bad" }, feedErr) : null),
      h("p", { class: "note wsrc" }, "USGS · NASA EONET · OpenSky · adsb.lol · Google News. Imagery: NASA GIBS; close-ups © Esri, Maxar, Earthstar Geographics."));
  }

  const search = h("input", { class: "hinput", placeholder: "Search a country…", "aria-label": "Search a country", autocomplete: "off" }) as HTMLInputElement;
  const sugg = h("div", { class: "wsugg", role: "listbox", "aria-label": "Countries" });
  search.addEventListener("input", () => {
    const list = searchCountries(search.value);
    sugg.replaceChildren(...list.map((c) => h("button", { role: "option", onclick: () => { search.value = ""; sugg.replaceChildren(); void selectCountry(c); } }, c.n, h("small", {}, c.cont))));
  });
  search.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { const c = findCountry(search.value); if (c) { search.value = ""; sugg.replaceChildren(); void selectCountry(c); } else o.banner("NO COUNTRY BY THAT NAME"); }
    if (e.key === "Escape") { search.value = ""; sugg.replaceChildren(); }
  });

  function eventsIn(c: Country) {
    const [s, w, n, e] = c.b;
    const list: Item[] = [];
    for (const [layer, arr] of items) if (layer !== "incidents") for (const it of arr) if (it.lat >= s && it.lat <= n && it.lon >= w && it.lon <= e && countryAt(it.lat, it.lon) === c) list.push(it);
    return list;
  }
  function paintRight() {
    if (!active) return;
    const cards: HTMLElement[] = [h("div", { class: "card" }, search, sugg)];
    if (detail) {
      const d = detail;
      const color = d.layer === "planes" ? "#ffe08a" : EVENT_STYLE[d.layer]?.color ?? "#fff";
      cards.push(h("div", { class: "card wdetail" },
        h("h3", {}, h("span", { style: `color:${color}` }, (d.layer === "planes" ? "AIRCRAFT" : EVENT_STYLE[d.layer]?.label ?? "EVENT").toUpperCase()), h("button", { class: "wx", "aria-label": "Close", onclick: () => { detail = null; paintRight(); } }, "✕")),
        h("b", { class: "wtitle" }, d.title), h("p", { class: "note" }, d.sub),
        h("div", { class: "kv" }, ...(d.extra ?? []).flatMap(([k, v]) => [h("span", {}, k), h("span", {}, v)]),
          d.time ? h("span", {}, "WHEN") : null, d.time ? h("span", {}, ago(d.time)) : null,
          h("span", {}, "WHERE"), h("span", {}, `${d.lat.toFixed(2)}°, ${d.lon.toFixed(2)}°`)),
        h("div", { class: "wbtns" },
          h("button", { class: "hbtn-wide", onclick: () => flyTo(d.lat, d.lon, 1.25) }, "FLY HERE"),
          d.url ? h("button", { class: "hbtn-wide ghost", onclick: () => open(d.url) }, d.layer === "planes" ? "LIVE TRACK" : "SOURCE") : null)));
    }
    if (selected) {
      const c = selected;
      const here = eventsIn(c);
      cards.push(h("div", { class: "card fill wcountry" },
        h("h3", {}, h("span", {}, c.n.toUpperCase()), h("button", { class: "wx", "aria-label": "Clear selection", onclick: clearSelection }, "✕")),
        h("div", { class: "kv" }, h("span", {}, "CONTINENT"), h("span", {}, c.cont), h("span", {}, "PEOPLE"), h("span", {}, fmtPop(c.pop)), h("span", {}, "LIVE EVENTS"), h("span", {}, String(here.length))),
        here.length ? h("div", { class: "where" }, ...here.slice(0, 6).map((it) => h("button", { onclick: () => { detail = it; flyTo(it.lat, it.lon); paintRight(); } }, h("i", { style: `background:${EVENT_STYLE[it.layer]?.color}` }), it.title))) : null,
        h("small", { class: "sec" }, "LATEST NEWS"),
        newsState === "loading" ? h("p", { class: "note" }, "Loading news…") : newsState === "error" ? h("p", { class: "note bad" }, "Couldn't load the news.") : null,
        h("div", { class: "wnews" }, ...news.slice(0, 12).map((n) => h("button", { onclick: () => open(n.link) }, h("b", {}, n.title), h("small", {}, `${n.source}${n.published ? " · " + ago(Date.parse(n.published)) : ""}`))))));
    } else if (!detail) {
      const inc = items.get("incidents") ?? [];
      const unplaced = (feed?.incidents ?? []).filter((n) => !countryInText(n.title));
      cards.push(h("div", { class: "card fill" }, h("h3", {}, h("span", {}, "ACCIDENTS & INCIDENTS"), h("span", {}, "24 H")),
        h("div", { class: "wnews" }, ...inc.slice(0, 14).map((it) => h("button", { onclick: () => { detail = it; flyTo(it.lat, it.lon, 1.6); paintRight(); } }, h("b", {}, it.title), h("small", {}, it.sub))),
          ...unplaced.slice(0, 6).map((n) => h("button", { onclick: () => open(n.link) }, h("b", {}, n.title), h("small", {}, `${n.source} · place unknown`)))),
        !feed ? h("p", { class: "note" }, "Loading…") : null));
    }
    cards.push(vrCard());
    o.right.replaceChildren(...cards);
  }

  function vrCard(): HTMLElement {
    if (!vr?.running) {
      return h("div", { class: "card wvr" }, h("h3", {}, "VR HEADSET"),
        h("p", { class: "note" }, "Hold this globe in VR: spin it with your hands, pinch markers and countries."),
        h("button", { class: "hbtn-wide", onclick: async () => { try { vr = await call("vr_start"); } catch (e) { o.banner(String(e).toUpperCase().slice(0, 60)); } paintRight(); } }, "OPEN IN VR"));
    }
    return h("div", { class: "card wvr on" }, h("h3", {}, h("span", {}, "VR LINK ON"), h("span", {}, `CODE ${vr.code}`)),
      h("p", { class: "note" }, "In your headset's browser, go to:"),
      h("b", { class: "wurl" }, vr.url.replace(/#.*/, "")), h("small", { class: "sec" }, `then enter code ${vr.code} on the page`),
      h("ol", { class: "wsteps" }, h("li", {}, "The browser warns the page isn't private: tap Advanced, then Proceed (it's your own PC)."), h("li", {}, "Press ENTER VR."), h("li", {}, "If Windows asks, allow Murmur on private networks.")),
      h("button", { class: "hbtn-wide ghost", onclick: async () => { vr = await call("vr_stop"); paintRight(); } }, "STOP VR LINK"));
  }

  // ───── loop ─────
  let feedTimer = 0, planeTimer = 0;
  function step(now: number) {
    if (!active || !renderer) return;
    // ease towards targets; idle spin when nothing is selected
    if (!selected && !detail && now - view.idleSince > 6000) view.tyaw += 0.0007;
    view.tyaw += view.spin; view.spin *= 0.93;
    view.yaw += (view.tyaw - view.yaw) * 0.12; view.pitch += (view.tpitch - view.pitch) * 0.12;
    const before = view.dist;
    view.dist += (view.tdist - view.dist) * 0.12;
    globe.group.rotation.set(view.pitch, view.yaw, 0, "XYZ");
    camera.position.set(0, 0, view.dist);
    camera.lookAt(0, 0, 0);
    const r = canvas.clientHeight || 600;
    void r;
    globe.update(camera.position, now, renderer.getPixelRatio());
    if (Math.abs(before - view.dist) > 0.01 && planes.length && now - planesAt > 400) { globe.setPlanes(planes, planeSize(), layersOn.planes); planesAt = now; }
    renderer.render(scene, camera);
  }

  return {
    show() {
      init();
      active = true;
      canvas.classList.add("on");
      resize();
      paintLeft(); paintRight();
      if (!feed || performance.now() - feedAt > 110000) void loadFeed();
      void loadPlanes();
      void call<typeof vr>("vr_status").then((v) => { vr = v; paintRight(); }).catch(() => {});
      clearInterval(feedTimer); clearInterval(planeTimer);
      feedTimer = window.setInterval(() => void loadFeed(), 120000);
      planeTimer = window.setInterval(() => void loadPlanes(), 15000);
    },
    hide() {
      active = false;
      canvas.classList.remove("on"); tip.classList.remove("on");
      clearInterval(feedTimer); clearInterval(planeTimer);
    },
    step,
    resize,
    focus(name: string) {
      const c = findCountry(name);
      if (c) void selectCountry(c); else o.banner(`I CAN'T FIND ${name.toUpperCase()} ON THE MAP`);
    },
  };
}
export type World = ReturnType<typeof createWorld>;
