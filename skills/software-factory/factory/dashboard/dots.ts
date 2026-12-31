/* A field of dots on springs, from the dotted wordmark on cleanseal.in. The pointer pushes them aside, a ring
   sends a wave through them. Nothing is drawn while nothing moves, and under reduced motion it is a still picture. */
const still = matchMedia("(prefers-reduced-motion: reduce)");
const N = 7; // x, y, vx, vy, home x, home y, radius
const RING_MS = 1300;

interface Look { ink: number[]; hot: number[]; alpha: number; reach: number }
type Layout = (width: number, height: number) => number[];

export class Dots {
  private canvas: HTMLCanvasElement;
  private g: CanvasRenderingContext2D;
  private layout: Layout;
  private look: Look;
  private d = new Float32Array(0);
  private width = 0;
  private height = 0;
  private pointer = [-1e5, -1e5];
  private rings: { x: number; y: number; t: number; power: number }[] = [];
  private frame = 0;
  private scattered: boolean;

  constructor(canvas: HTMLCanvasElement, layout: Layout, look: Look, scattered = false) {
    this.canvas = canvas;
    this.g = canvas.getContext("2d")!;
    this.layout = layout;
    this.look = look;
    this.scattered = scattered && !still.matches;
    new ResizeObserver(() => { if (canvas.clientWidth !== this.width || canvas.clientHeight !== this.height) this.build(); }).observe(canvas);
    addEventListener("pointermove", (e) => { this.pointer = this.at(e.clientX, e.clientY); this.wake(); }, { passive: true });
    document.addEventListener("pointerleave", () => { this.pointer = [-1e5, -1e5]; this.wake(); });
  }

  private at(x: number, y: number) {
    const r = this.canvas.getBoundingClientRect();
    return [x - r.left, y - r.top];
  }

  build() {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (!w || !h) return;
    const scale = Math.min(devicePixelRatio || 1, 2);
    this.width = w;
    this.height = h;
    this.canvas.width = w * scale;
    this.canvas.height = h * scale;
    this.g.setTransform(scale, 0, 0, scale, 0, 0);
    const homes = this.layout(w, h);
    this.d = new Float32Array((homes.length / 3) * N);
    for (let i = 0, k = 0; i < homes.length; i += 3, k += N) {
      const [x, y, r] = [homes[i], homes[i + 1], homes[i + 2]];
      const far = this.scattered ? 0.6 + Math.random() : 0;
      const angle = Math.random() * 6.2832;
      this.d.set([x + Math.cos(angle) * far * w * 0.5, y + Math.sin(angle) * far * h, 0, 0, x, y, r], k);
    }
    if (homes.length) this.scattered = false;
    this.draw(performance.now());
    this.wake();
  }

  /** A wave from a point on the screen. A large power throws the dots right off it. */
  ring(clientX: number, clientY: number, power = 1) {
    if (still.matches) return;
    const [x, y] = this.at(clientX, clientY);
    this.rings = [...this.rings.slice(-2), { x, y, t: performance.now(), power }];
    this.wake();
  }

  private wake() {
    if (!this.frame && !still.matches) this.frame = requestAnimationFrame((t) => { this.frame = 0; if (this.draw(t)) this.wake(); });
  }

  private draw(now: number): boolean {
    const { g, d, look, pointer: [mx, my] } = this;
    g.clearRect(0, 0, this.width, this.height);
    this.rings = this.rings.filter((r) => now - r.t < RING_MS);
    let moving = this.rings.length > 0;
    const quiet = new Path2D();
    for (let k = 0; k < d.length; k += N) {
      const hx = d[k + 4], hy = d[k + 5];
      let x = d[k], y = d[k + 1], vx = d[k + 2], vy = d[k + 3];
      const dx = x - mx, dy = y - my, near = Math.hypot(dx, dy) + 0.001;
      if (near < look.reach) {
        const f = (1 - near / look.reach) ** 2 * 2.4;
        vx += (dx / near) * f; vy += (dy / near) * f;
      }
      for (const r of this.rings) {
        const age = now - r.t, ex = hx - r.x, ey = hy - r.y, e = Math.hypot(ex, ey) + 0.001;
        const w = 1 - Math.abs(e - age * 0.95) / 44;
        if (w > 0) { const f = w * 3 * r.power * (1 - age / RING_MS); vx += (ex / e) * f; vy += (ey / e) * f; }
      }
      vx = (vx + (hx - x) * 0.05) * 0.84; vy = (vy + (hy - y) * 0.05) * 0.84;
      x += vx; y += vy;
      const off = Math.abs(x - hx) + Math.abs(y - hy);
      if (off + Math.abs(vx) + Math.abs(vy) > 0.06) moving = true; else { x = hx; y = hy; vx = vy = 0; }
      d[k] = x; d[k + 1] = y; d[k + 2] = vx; d[k + 3] = vy;
      const r = d[k + 6];
      if (off < 0.6) { quiet.moveTo(x + r, y); quiet.arc(x, y, r, 0, 6.2832); continue; }
      const heat = Math.min(1, off / 16);
      const c = look.ink.map((v, i) => Math.round(v + (look.hot[i] - v) * heat));
      g.fillStyle = `rgb(${c.join(" ")} / ${look.alpha + (1 - look.alpha) * heat})`;
      g.beginPath(); g.arc(x, y, r * (1 + heat * 0.4), 0, 6.2832); g.fill();
    }
    g.fillStyle = `rgb(${look.ink.join(" ")} / ${look.alpha})`;
    g.fill(quiet);
    return moving;
  }
}

/** Lines of text as dots inside `box`, sized by how much of each cell the letters cover. The canvas may be larger, so the dots have room to fly. */
export const textLayout = (lines: () => string[], box: () => DOMRect): Layout => () => {
  const text = lines();
  if (!text.length) return [];
  const { left, top, width: w, height: h } = box();
  const page = Object.assign(document.createElement("canvas"), { width: Math.ceil(w), height: Math.ceil(h) });
  const c = page.getContext("2d", { willReadFrequently: true })!;
  const font = (size: number) => { c.font = `600 ${size}px Manrope, sans-serif`; c.letterSpacing = `${-size * 0.045}px`; };
  font(100);
  const size = Math.min(((w * 0.92) / Math.max(...text.map((t) => c.measureText(t).width))) * 100, (h / text.length) * 0.86);
  font(size);
  c.textAlign = "center";
  c.textBaseline = "middle";
  text.forEach((t, i) => c.fillText(t, w / 2, (h / text.length) * (i + 0.5)));
  const pixels = c.getImageData(0, 0, page.width, page.height).data;
  const gap = Math.max(2.6, size / 27);
  const out: number[] = [];
  for (let y = gap / 2; y < h; y += gap) for (let x = gap / 2; x < w; x += gap) {
    let cover = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const px = Math.min(page.width - 1, Math.max(0, Math.round(x + (i * gap) / 3))), py = Math.min(page.height - 1, Math.max(0, Math.round(y + (j * gap) / 3)));
      cover += pixels[(py * page.width + px) * 4 + 3];
    }
    cover /= 9 * 255;
    if (cover > 0.08) out.push(left + x, top + y, gap * 0.5 * Math.sqrt(cover) * 0.96);
  }
  return out;
};
