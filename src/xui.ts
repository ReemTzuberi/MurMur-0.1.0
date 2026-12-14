// Small shared helpers for the Command, Minds, Workshop and Vision tabs.

type Kid = Node | string | number | null | undefined | false;
export function h(tag: string, props: Record<string, any> = {}, ...kids: (Kid | Kid[])[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v;
    else if (k === "text") el.textContent = v;
    else if (k === "value") (el as HTMLInputElement).value = v;
    else if (k === "checked") (el as HTMLInputElement).checked = !!v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) el.append(typeof c === "number" ? String(c) : c);
  return el;
}

/** replaceChildren that skips null/false kids. */
export function fill(el: Element, ...kids: (Node | string | null | undefined | false)[]) {
  el.replaceChildren(...(kids.filter((k) => k !== null && k !== undefined && k !== false) as (Node | string)[]));
}

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

export const ago = (t: number) => {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
export const dur = (s: number) => (s >= 86400 ? `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h` : s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : `${Math.max(0, Math.round(s / 60))}m`);
export const gb = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)} TB` : n >= 10 ? `${n.toFixed(0)} GB` : `${n.toFixed(1)} GB`);
export const bytes = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${(n / 1e3).toFixed(0)} KB` : `${n} B`);
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

/** Markdown → HTML for the reports (headings, lists, tables, code, bold/italic, links). Escapes first. */
export function md(src: string): string {
  const lines = esc(src.replace(/\r/g, "")).split("\n");
  const out: string[] = [];
  let list: "ul" | "ol" | null = null;
  let code = false;
  let table: string[][] = [];
  const inline = (s: string) =>
    s
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
      .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, "$1<i>$2</i>")
      .replace(/\[(\d+)\]/g, '<sup class="cite">[$1]</sup>')
      .replace(/(https?:\/\/[^\s<)]+)/g, '<a href="$1" data-ext>$1</a>');
  const flushList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  const flushTable = () => {
    if (!table.length) return;
    const [head, ...rows] = table;
    out.push(`<div class="mdt"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
    table = [];
  };
  for (const raw of lines) {
    const l = raw.trimEnd();
    if (l.startsWith("```")) { flushList(); flushTable(); out.push(code ? "</code></pre>" : "<pre><code>"); code = !code; continue; }
    if (code) { out.push(l + "\n"); continue; }
    if (/^\s*\|.*\|\s*$/.test(l)) {
      flushList();
      const cells = l.trim().slice(1, -1).split("|").map((c) => c.trim());
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
      table.push(cells);
      continue;
    } else flushTable();
    let m: RegExpMatchArray | null;
    if ((m = l.match(/^(#{1,4})\s+(.*)/))) { flushList(); const n = Math.min(4, m[1].length + 1); out.push(`<h${n}>${inline(m[2])}</h${n}>`); continue; }
    if ((m = l.match(/^\s*[-*•]\s+(.*)/))) { if (list !== "ul") { flushList(); out.push("<ul>"); list = "ul"; } out.push(`<li>${inline(m[1])}</li>`); continue; }
    if ((m = l.match(/^\s*\d+[.)]\s+(.*)/))) { if (list !== "ol") { flushList(); out.push("<ol>"); list = "ol"; } out.push(`<li>${inline(m[1])}</li>`); continue; }
    flushList();
    if (!l.trim()) continue;
    out.push(`<p>${inline(l)}</p>`);
  }
  flushList(); flushTable();
  if (code) out.push("</code></pre>");
  return out.join("");
}

/** A labelled on/off switch (a real checkbox for screen readers). */
export function toggle(label: string, on: boolean, change: (v: boolean) => void, hint = ""): HTMLElement {
  const input = h("input", { type: "checkbox", checked: on, onchange: (e: Event) => change((e.target as HTMLInputElement).checked) }) as HTMLInputElement;
  return h("label", { class: "xtoggle" }, input, h("i", { "aria-hidden": "true" }), h("span", {}, label, hint ? h("small", {}, hint) : null));
}

export function card(title: string, ...kids: (Kid | Kid[])[]): HTMLElement {
  return h("section", { class: "xcard" }, h("h3", {}, title), ...kids);
}

/** Sub-tabs inside a view. */
export function subtabs(names: [string, string][], current: string, pick: (id: string) => void, label: string): HTMLElement {
  return h("div", { class: "xsub", role: "tablist", "aria-label": label },
    names.map(([id, name]) => h("button", { role: "tab", "aria-selected": String(id === current), onclick: () => pick(id) }, name)));
}

export function field(label: string, input: HTMLElement): HTMLElement {
  return h("label", { class: "xfield" }, h("span", {}, label), input);
}

/** Draw a simple line chart into a canvas (values left to right). */
export function sparkline(cv: HTMLCanvasElement, series: { values: number[]; color: string }[], max?: number) {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = cv.clientWidth, hgt = cv.clientHeight;
  if (!w || !hgt) return;
  if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(hgt * dpr); }
  const g = cv.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, hgt);
  const top = max ?? Math.max(1, ...series.flatMap((s) => s.values));
  for (const s of series) {
    if (s.values.length < 2) continue;
    g.beginPath();
    s.values.forEach((v, i) => { const x = (i / (s.values.length - 1)) * w, y = hgt - 2 - (v / top) * (hgt - 4); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
    g.strokeStyle = s.color; g.lineWidth = 1.6; g.stroke();
    g.lineTo(w, hgt); g.lineTo(0, hgt); g.closePath();
    g.globalAlpha = 0.12; g.fillStyle = s.color; g.fill(); g.globalAlpha = 1;
  }
}

/** Plot y(x) with axes and labels. */
export function plot(cv: HTMLCanvasElement, xs: number[], ys: number[][], opts: { xl: string; yl: string; colors: string[]; names?: string[] }) {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = cv.clientWidth, hgt = cv.clientHeight;
  if (!w || !hgt || !xs.length) return;
  cv.width = Math.round(w * dpr); cv.height = Math.round(hgt * dpr);
  const g = cv.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, hgt);
  const L = 54, B = 30, T = 12, R = 12;
  const all = ys.flat().filter(Number.isFinite);
  let lo = Math.min(0, ...all), hi = Math.max(...all);
  if (hi === lo) hi = lo + 1;
  const x0 = xs[0], x1 = xs[xs.length - 1] === x0 ? x0 + 1 : xs[xs.length - 1];
  const X = (x: number) => L + ((x - x0) / (x1 - x0)) * (w - L - R);
  const Y = (y: number) => T + (1 - (y - lo) / (hi - lo)) * (hgt - T - B);
  g.strokeStyle = "rgba(140,200,230,.25)"; g.fillStyle = "rgba(190,230,250,.7)"; g.font = "10px ui-monospace, Consolas, monospace"; g.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const yv = lo + ((hi - lo) * i) / 4, py = Y(yv);
    g.beginPath(); g.moveTo(L, py); g.lineTo(w - R, py); g.stroke();
    g.textAlign = "right"; g.fillText(fmtNum(yv), L - 6, py + 3);
    const xv = x0 + ((x1 - x0) * i) / 4;
    g.textAlign = "center"; g.fillText(fmtNum(xv), X(xv), hgt - B + 14);
  }
  g.textAlign = "center"; g.fillText(opts.xl, (L + w - R) / 2, hgt - 4);
  g.save(); g.translate(11, (T + hgt - B) / 2); g.rotate(-Math.PI / 2); g.fillText(opts.yl, 0, 0); g.restore();
  ys.forEach((ser, k) => {
    g.beginPath();
    ser.forEach((y, i) => { const px = X(xs[i]), py = Y(y); if (i) g.lineTo(px, py); else g.moveTo(px, py); });
    g.strokeStyle = opts.colors[k % opts.colors.length]; g.lineWidth = 2; g.stroke();
  });
  if (opts.names) opts.names.forEach((n, k) => { g.fillStyle = opts.colors[k % opts.colors.length]; g.textAlign = "left"; g.fillText("■ " + n, L + 8 + k * 120, T + 10); });
}

export function fmtNum(v: number): string {
  const a = Math.abs(v);
  if (a === 0) return "0";
  if (a >= 1e6 || a < 1e-3) return v.toExponential(1);
  if (a >= 100) return v.toFixed(0);
  if (a >= 1) return v.toFixed(2).replace(/\.?0+$/, "");
  return v.toPrecision(2);
}

export function download(name: string, data: BlobPart, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
