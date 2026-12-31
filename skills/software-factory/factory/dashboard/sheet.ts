/* The factory floor: one taut sheet of cloth behind everything. Things on it have weight. The cursor, a busy worker,
   the review gate and every task that travels press it down, and the rails printed on it bend with it.
   Seen from straight above, so a flat sheet lines up with the page pixel for pixel. Drawn only while something moves. */

const COLS = 230;
const ROWS = 128;
const MAX = 10;
const RING_MS = 1500;

const VERTEX = `
precision highp float;
attribute vec2 at;
uniform vec2 size;
uniform vec4 box[${MAX}];
uniform float depth[${MAX}];
uniform vec4 ring[3];
varying vec2 p;
varying vec3 n;
varying float z;
// A stretched sheet under a load sinks as a logarithm: steep at the edge of the load, then a long taut skirt.
float press(vec2 q, vec4 b, float d) {
  float r = length(max(abs(q - b.xy) - b.zw, 0.)), R = 250., a = 20.;
  if (d == 0. || r >= R) return 0.;
  float k = 1. - r * r / (R * R);
  return d * log((r * r + a * a) / (R * R + a * a)) / log(a * a / (R * R + a * a)) * k * k;
}
float height(vec2 q) {
  float h = 0.;
  for (int i = 0; i < ${MAX}; i++) h -= press(q, box[i], depth[i]);
  for (int i = 0; i < 3; i++) if (ring[i].w != 0.) {
    float far = (length(q - ring[i].xy) - ring[i].z) / 46.;
    h += ring[i].w * exp(-far * far) * cos(far * 2.4);
  }
  return h;
}
void main() {
  p = (at * .56 + .5) * size; // a little larger than the page, so its edges never lift into view
  z = height(p);
  float e = 5.;
  n = normalize(vec3(z - height(p + vec2(e, 0.)), z - height(p + vec2(0., e)), e * .8));
  vec2 q = p;
  for (int i = 0; i < ${MAX}; i++) q += (box[i].xy - p) * press(p, box[i], depth[i]) * .0028 * step(box[i].z, 40.);
  vec2 c = q / size * 2. - 1.;
  gl_Position = vec4(c.x, -c.y, 0., 1. - z / 2600.);
}`;

const FRAGMENT = `
precision highp float;
uniform sampler2D print;
uniform vec2 size;
varying vec2 p;
varying vec3 n;
varying float z;
void main() {
  vec3 m = normalize(n), key = normalize(vec3(-.45, -.62, .8));
  float shade = clamp(1. + (dot(m, key) / key.z - 1.) * .55, .5, 1.1) - .0042 * max(-z, 0.);
  vec3 cloth = vec3(.941, .949, .961);
  vec3 c = mix(vec3(.60, .64, .76), cloth, clamp(shade, 0., 1.)) + max(shade - 1., 0.) * .55;
  // The threads: almost invisible when flat, clear where the cloth is stretched.
  vec2 g = abs(fract(p / 26.) - .5) * 26.;
  float thread = max(smoothstep(12.2, 13., g.x), smoothstep(12.2, 13., g.y));
  float bend = smoothstep(.0, .12, 1. - m.z);
  c -= thread * (.017 + .11 * bend) * vec3(1., .96, .82);
  vec4 ink = texture2D(print, p / size);
  gl_FragColor = vec4(c * (1. - ink.a) + ink.rgb, 1.);
}`;

interface Weight { x: number; y: number; hw: number; hh: number; tx: number; ty: number; depth: number; v: number; target: number; loose: boolean }
export interface Load { x: number; y: number; w?: number; h?: number; depth: number }

export class Sheet {
  ok = false;
  private canvas: HTMLCanvasElement;
  private gl!: WebGLRenderingContext;
  private u: Record<string, WebGLUniformLocation | null> = {};
  private weights = new Map<string, Weight>();
  private rings: { x: number; y: number; t: number; power: number }[] = [];
  private frame = 0;
  private last = 0;
  private still = matchMedia("(prefers-reduced-motion: reduce)");
  private art: (g: CanvasRenderingContext2D) => void = () => {};

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl", { antialias: true, alpha: false });
    if (!gl) return;
    this.gl = gl;
    const program = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) { console.warn(gl.getShaderInfoLog(shader)); return; }
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { console.warn(gl.getProgramInfoLog(program)); return; }
    gl.useProgram(program);

    const at = new Float32Array((COLS + 1) * (ROWS + 1) * 2);
    const index = new Uint16Array(COLS * ROWS * 6);
    for (let j = 0, k = 0; j <= ROWS; j++) for (let i = 0; i <= COLS; i++) { at[k++] = (i / COLS) * 2 - 1; at[k++] = (j / ROWS) * 2 - 1; }
    for (let j = 0, k = 0; j < ROWS; j++) for (let i = 0; i < COLS; i++, k += 6) {
      const a = j * (COLS + 1) + i, b = a + COLS + 1;
      index.set([a, a + 1, b, a + 1, b + 1, b], k);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, at, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
    const slot = gl.getAttribLocation(program, "at");
    gl.enableVertexAttribArray(slot);
    gl.vertexAttribPointer(slot, 2, gl.FLOAT, false, 0, 0);
    for (const name of ["size", "box", "depth", "ring"]) this.u[name] = gl.getUniformLocation(program, name);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [k, v] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    this.ok = true;

    canvas.addEventListener("webglcontextlost", () => { this.ok = false; canvas.hidden = true; document.body.classList.add("no-sheet"); });
    new ResizeObserver(() => this.fit()).observe(canvas);
    addEventListener("pointermove", (e) => { if (e.pointerType === "mouse") this.put("cursor", { x: e.clientX, y: e.clientY, depth: 34 }, true); }, { passive: true });
    document.documentElement.addEventListener("pointerleave", () => this.lift("cursor"));
    addEventListener("pointerdown", (e) => { if (e.pointerType === "mouse") this.push("cursor", 420); this.ring(e.clientX, e.clientY, 7); });
  }

  private fit() {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (!this.ok || !w || !h) return;
    const scale = Math.min(devicePixelRatio || 1, 2);
    this.canvas.width = w * scale;
    this.canvas.height = h * scale;
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    this.gl.uniform2f(this.u.size, w, h);
    this.print(this.art);
  }

  /** Draw on the cloth itself, in page pixels. */
  print(art: (g: CanvasRenderingContext2D) => void) {
    this.art = art;
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (!this.ok || !w || !h) return;
    const scale = Math.min(devicePixelRatio || 1, 2);
    const page = Object.assign(document.createElement("canvas"), { width: w * scale, height: h * scale });
    const g = page.getContext("2d")!;
    g.scale(scale, scale);
    art(g);
    this.gl.texImage2D(this.gl.TEXTURE_2D, 0, this.gl.RGBA, this.gl.RGBA, this.gl.UNSIGNED_BYTE, page);
    this.wake();
  }

  /** Put a weight on the sheet, or move it. `trail` lets the dent follow a moment behind. */
  put(name: string, load: Load, trail = false) {
    const hw = (load.w ?? 0) / 2, hh = (load.h ?? 0) / 2;
    let w = this.weights.get(name);
    if (!w) {
      if (this.weights.size >= MAX) return;
      w = { x: load.x, y: load.y, hw, hh, tx: load.x, ty: load.y, depth: 0, v: 0, target: 0, loose: trail };
      this.weights.set(name, w);
    }
    if (Math.abs(w.depth) < 0.5 && trail) { w.x = load.x; w.y = load.y; }
    Object.assign(w, { tx: load.x, ty: load.y, hw, hh, target: load.depth });
    if (!trail) { w.x = load.x; w.y = load.y; }
    if (this.still.matches) { w.depth = name === "cursor" ? 0 : w.target; w.v = 0; }
    this.wake();
  }

  lift(name: string) {
    const w = this.weights.get(name);
    if (w) { w.target = 0; if (this.still.matches) w.depth = 0; this.wake(); }
  }

  push(name: string, speed: number) {
    const w = this.weights.get(name);
    if (w && !this.still.matches) { w.v += speed; this.wake(); }
  }

  ring(x: number, y: number, power: number) {
    if (this.still.matches) return;
    this.rings = [...this.rings.slice(-2), { x, y, t: performance.now(), power }];
    this.wake();
  }

  private wake() {
    if (!this.ok || this.frame) return;
    const now = performance.now();
    if (now - this.last > 100) this.last = now - 8;
    this.frame = requestAnimationFrame((t) => { this.frame = 0; if (this.draw(t)) this.wake(); });
  }

  private draw(now: number): boolean {
    let left = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    while (left > 0) {
      const dt = Math.min(left, 1 / 120);
      left -= dt;
      for (const w of this.weights.values()) {
        if (this.still.matches) continue;
        w.v += ((w.target - w.depth) * 210 - w.v * 11) * dt;
        w.depth += w.v * dt;
        const follow = 1 - Math.exp(-dt * 17);
        w.x += (w.tx - w.x) * follow;
        w.y += (w.ty - w.y) * follow;
      }
    }
    this.rings = this.rings.filter((r) => now - r.t < RING_MS);
    let moving = this.rings.length > 0;
    const box = new Float32Array(MAX * 4), depth = new Float32Array(MAX), ring = new Float32Array(12);
    let i = 0;
    for (const [name, w] of this.weights) {
      const busy = Math.abs(w.target - w.depth) + Math.abs(w.v) * 0.05 + Math.abs(w.tx - w.x) + Math.abs(w.ty - w.y) > 0.15;
      if (busy && !this.still.matches) moving = true;
      else if (!w.target) { this.weights.delete(name); continue; }
      box.set([w.x, w.y, w.hw, w.hh], i * 4);
      depth[i++] = w.depth;
    }
    this.rings.forEach((r, k) => { const age = (now - r.t) / RING_MS; ring.set([r.x, r.y, 20 + age * 900, r.power * (1 - age) ** 2], k * 4); });
    this.gl.uniform4fv(this.u.box, box);
    this.gl.uniform1fv(this.u.depth, depth);
    this.gl.uniform4fv(this.u.ring, ring);
    this.gl.drawElements(this.gl.TRIANGLES, COLS * ROWS * 6, this.gl.UNSIGNED_SHORT, 0);
    return moving;
  }
}
