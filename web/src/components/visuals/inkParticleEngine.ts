import type { SpecimenGeometry, SpecimenMeta } from "./specimenShapes";

export interface InkParticleEngineOptions {
  canvas: HTMLCanvasElement;
  specimens: readonly SpecimenMeta[];
  points?: number;
  holdSeconds?: number;
  morphSeconds?: number;
  isDark?: boolean;
  onIndexChange?: (index: number) => void;
}

const VERTEX_SHADER = `
attribute vec3 pa, na, pb, nb;
attribute float sa, sb;
attribute vec2 q;
uniform vec2 res;
uniform float m, dpr, scale, boost;
uniform vec3 va, vb;
varying float vA;
varying float vGlow;

mat3 ry(float a){ float c = cos(a), s = sin(a); return mat3(c, 0., -s, 0., 1., 0., s, 0., c); }
mat3 rx(float a){ float c = cos(a), s = sin(a); return mat3(1., 0., 0., 0., c, s, 0., -s, c); }

void main() {
  mat3 Ma = rx(va.y) * ry(va.x);
  vec3 p = Ma * pa * va.z;
  vec3 n = Ma * na;
  float s = sa;

  float e = clamp(m * 1.45 - q.x * 0.45, 0., 1.);
  e = e * e * (3. - 2. * e);

  if (m > 0.001) {
    mat3 Mb = rx(vb.y) * ry(vb.x);
    vec3 p2 = Mb * pb * vb.z;
    vec3 n2 = Mb * nb;
    p = mix(p, p2, e);
    float burst = sin(e * 3.14159265);
    p += burst * 0.14 * vec3(
      sin(q.y * 41. + p.y * 3.2),
      cos(q.y * 57. + p.x * 3.2),
      sin(q.y * 89. + p.z * 2.4)
    );
    n = normalize(mix(n, n2, e) + vec3(0., 0., burst * 0.55));
    s = mix(s, sb, e);
  }

  float lam = clamp(dot(normalize(n), normalize(vec3(-0.45, 0.62, 0.65))), 0., 1.);
  float shade = 1. - lam;
  float ink = clamp(0.18 + shade * shade * 0.56 + s * 0.58 + boost * 0.14, 0.12, 1.15);
  float face = 0.45 + 0.55 * smoothstep(-0.35, 0.4, n.z);

  float d = 3.4 - p.z;
  vec2 xy = p.xy * 3.4 / d * scale;
  gl_Position = vec4(xy / res * 2., (d - 1.4) / 5. * 2. - 1., 1.);

  float sz = (1.1 + ink * 2.15) * (scale / 115.) * (3.4 / d) * dpr;
  gl_PointSize = max(sz, 1.35 * dpr);
  vA = face * clamp(0.42 + ink * 0.58, 0., 1.);
  vGlow = s;
}
`;

const FRAGMENT_SHADER = `
precision mediump float;
uniform vec3 col;
uniform vec3 colAccent;
varying float vA;
varying float vGlow;

void main() {
  float r = length(gl_PointCoord - 0.5);
  if (r > 0.5) discard;
  vec3 c = mix(col, colAccent, clamp(vGlow * 0.65, 0., 1.));
  gl_FragColor = vec4(c, vA * smoothstep(0.5, 0.24, r));
}
`;

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function buildJitterAttribute(count: number): Float32Array {
  const q = new Float32Array(count * 2);
  let seed = 133791;
  for (let i = 0; i < count; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    q[i * 2] = seed / 4294967296;
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    q[i * 2 + 1] = seed / 4294967296;
  }
  return q;
}

function rotatePoint(
  x: number,
  y: number,
  z: number,
  yaw: number,
  pitch: number,
  zoom: number
): [number, number, number] {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const x1 = x * cy + z * sy;
  const z1 = -x * sy + z * cy;
  const cx = Math.cos(pitch);
  const sx = Math.sin(pitch);
  const y2 = y * cx - z1 * sx;
  const z2 = y * sx + z1 * cx;
  return [x1 * zoom, y2 * zoom, z2 * zoom];
}

/**
 * Zero-dependency stippled-ink 3D point-cloud morphing engine inspired by
 * Samosa AI's InkEngine. Renders via WebGL 1.0 when available and falls back
 * seamlessly to Canvas 2D using the same 3D projection and morph math.
 */
export class InkParticleEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly specimens: readonly SpecimenMeta[];
  private readonly count: number;
  private readonly holdSeconds: number;
  private readonly morphSeconds: number;
  private readonly onIndexChange?: (index: number) => void;

  private readonly cache = new Map<string, SpecimenGeometry>();
  private readonly qAttr: Float32Array;

  private gl: WebGLRenderingContext | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private program: WebGLProgram | null = null;
  private buffers: Record<string, WebGLBuffer | null> = {};
  private attribs: Record<string, number> = {};
  private uniforms: Record<string, WebGLUniformLocation | null> = {};

  private destroyed = false;
  private paused = false;
  private reducedMotion = false;
  private isDark: boolean;
  private activeBoost = false;

  private fromIdx = 0;
  private toIdx = 0;
  private morphT = 0;
  private clock = 0;
  private morphAnnounced = false;
  private holdElapsed = 0;
  private mx = 0;
  private my = 0;
  private sx = 0;
  private sy = 0;

  private width = 300;
  private height = 176;
  private dpr = 1;
  private raf = 0;
  private inTick = false;
  private lastTs = 0;
  private ro: ResizeObserver | null = null;

  constructor(options: InkParticleEngineOptions) {
    this.canvas = options.canvas;
    this.specimens = options.specimens;
    this.count = options.points ?? 2600;
    this.holdSeconds = options.holdSeconds ?? 6.5;
    this.morphSeconds = options.morphSeconds ?? 1.45;
    this.isDark = Boolean(options.isDark);
    this.onIndexChange = options.onIndexChange;
    this.qAttr = buildJitterAttribute(this.count);

    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      this.reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    }

    this.initRenderer();
    this.resize();
    this.uploadPair(0, 0);
    // Draw frame 0 synchronously so static/headless captures immediately show particles.
    this.renderFrame();

    this.bindEvents();
    if (!this.reducedMotion && this.specimens.length > 0 && (this.gl || this.ctx2d)) {
      this.lastTs = performance.now();
      this.raf = window.requestAnimationFrame(this.tick);
    }
  }

  private getGeometry(index: number): SpecimenGeometry {
    const spec = this.specimens[index % Math.max(1, this.specimens.length)];
    const hit = this.cache.get(spec.id);
    if (hit) return hit;
    const built = spec.build(this.count);
    this.cache.set(spec.id, built);
    return built;
  }

  private initRenderer(): void {
    try {
      const gl = this.canvas.getContext("webgl", {
        alpha: true,
        antialias: true,
        premultipliedAlpha: true,
        preserveDrawingBuffer: true,
      });
      if (gl) {
        const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
        const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
        if (vs && fs) {
          const prog = gl.createProgram();
          if (prog) {
            gl.attachShader(prog, vs);
            gl.attachShader(prog, fs);
            gl.linkProgram(prog);
            gl.deleteShader(vs);
            gl.deleteShader(fs);
            if (gl.getProgramParameter(prog, gl.LINK_STATUS)) {
              this.gl = gl;
              this.program = prog;
              gl.useProgram(prog);
              gl.enable(gl.BLEND);
              gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
              for (const name of ["pa", "na", "pb", "nb", "sa", "sb", "q"]) {
                this.attribs[name] = gl.getAttribLocation(prog, name);
                this.buffers[name] = gl.createBuffer();
              }
              for (const name of ["res", "m", "dpr", "scale", "boost", "va", "vb", "col", "colAccent"]) {
                this.uniforms[name] = gl.getUniformLocation(prog, name);
              }
              gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.q);
              gl.bufferData(gl.ARRAY_BUFFER, this.qAttr, gl.STATIC_DRAW);
              return;
            }
            gl.deleteProgram(prog);
          }
        }
      }
    } catch {
      /* fallback to 2D canvas */
    }

    try {
      this.ctx2d = this.canvas.getContext("2d");
    } catch {
      this.ctx2d = null;
    }
  }

  private bindBuffer(name: string, data: Float32Array, size: number): void {
    const gl = this.gl;
    if (!gl) return;
    const loc = this.attribs[name];
    const buf = this.buffers[name];
    if (loc === undefined || loc < 0 || !buf) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
  }

  private uploadPair(fromIdx: number, toIdx: number): void {
    if (!this.gl || this.specimens.length === 0) return;
    const a = this.getGeometry(fromIdx);
    const b = this.getGeometry(toIdx);
    this.bindBuffer("pa", a.positions, 3);
    this.bindBuffer("na", a.normals, 3);
    this.bindBuffer("sa", a.shade, 1);
    this.bindBuffer("pb", b.positions, 3);
    this.bindBuffer("nb", b.normals, 3);
    this.bindBuffer("sb", b.shade, 1);
    const qLoc = this.attribs.q;
    if (qLoc !== undefined && qLoc >= 0 && this.buffers.q) {
      this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.buffers.q);
      this.gl.enableVertexAttribArray(qLoc);
      this.gl.vertexAttribPointer(qLoc, 2, this.gl.FLOAT, false, 0, 0);
    }
  }

  private resize = (): void => {
    if (this.destroyed) return;
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(120, Math.round(rect.width || 300));
    const h = Math.max(100, Math.round(rect.height || 176));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = w;
    this.height = h;
    this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    if (this.gl) {
      this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    }
    this.renderFrame();
  };

  private onPointerMove = (e: PointerEvent): void => {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    this.mx = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
    this.my = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
  };

  private onPointerLeave = (): void => {
    this.mx = 0;
    this.my = 0;
  };

  private onVisibilityChange = (): void => {
    if (document.hidden) {
      this.stopLoop();
    } else {
      this.ensureLoop();
    }
  };

  private bindEvents(): void {
    this.canvas.addEventListener("pointermove", this.onPointerMove);
    this.canvas.addEventListener("pointerleave", this.onPointerLeave);
    document.addEventListener("visibilitychange", this.onVisibilityChange);
    if (typeof ResizeObserver !== "undefined") {
      this.ro = new ResizeObserver(this.resize);
      this.ro.observe(this.canvas);
    }
  }

  private stopLoop(): void {
    if (this.raf) {
      window.cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
  }

  private ensureLoop(): void {
    if (this.destroyed || this.paused || this.reducedMotion || document.hidden || this.inTick || this.raf) return;
    if (!this.gl && !this.ctx2d) return;
    this.lastTs = performance.now();
    this.raf = window.requestAnimationFrame(this.tick);
  }

  private tick = (now: number): void => {
    this.raf = 0;
    if (this.destroyed || this.paused || document.hidden) return;
    const rawDt = (now - this.lastTs) / 1000;
    const dt = rawDt > 0 ? Math.min(0.05, rawDt) : 0;
    this.lastTs = now;

    this.inTick = true;
    try {
      const speedMult = this.activeBoost ? 1.85 : 1;
      this.clock = (this.clock + dt * speedMult) % (Math.PI * 2000);
      this.sx += (this.mx - this.sx) * Math.min(1, dt * 6);
      this.sy += (this.my - this.sy) * Math.min(1, dt * 6);

      if (this.morphT > 0) {
        this.morphT += dt / this.morphSeconds;
        if (!this.morphAnnounced && this.morphT >= 0.55) {
          this.morphAnnounced = true;
          this.onIndexChange?.(this.toIdx);
        }
        if (this.morphT >= 1) {
          this.fromIdx = this.toIdx;
          this.morphT = 0;
          this.morphAnnounced = false;
          this.holdElapsed = 0;
          this.uploadPair(this.fromIdx, this.fromIdx);
        }
      } else if (this.specimens.length > 1) {
        this.holdElapsed += dt;
        if (this.holdElapsed >= this.holdSeconds) {
          this.morphTo((this.fromIdx + 1) % this.specimens.length);
        }
      }

      this.renderFrame();
    } finally {
      this.inTick = false;
    }

    if (!this.raf && !this.destroyed && !this.paused && !document.hidden) {
      this.raf = window.requestAnimationFrame(this.tick);
    }
  };

  public morphTo(targetIndex: number): void {
    if (this.destroyed || this.specimens.length === 0) return;
    const safeIdx = ((targetIndex % this.specimens.length) + this.specimens.length) % this.specimens.length;
    if (safeIdx === this.toIdx && this.morphT > 0) return;
    if (safeIdx === this.fromIdx && this.morphT === 0) return;

    if (this.reducedMotion || (!this.gl && !this.ctx2d)) {
      this.fromIdx = safeIdx;
      this.toIdx = safeIdx;
      this.morphT = 0;
      this.holdElapsed = 0;
      this.uploadPair(safeIdx, safeIdx);
      this.onIndexChange?.(safeIdx);
      this.renderFrame();
      return;
    }

    this.toIdx = safeIdx;
    this.morphT = 0.002;
    this.morphAnnounced = false;
    this.holdElapsed = 0;
    this.uploadPair(this.fromIdx, this.toIdx);
    this.ensureLoop();
  }

  public next(): void {
    const base = this.morphT > 0 ? this.toIdx : this.fromIdx;
    this.morphTo((base + 1) % Math.max(1, this.specimens.length));
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) {
      this.stopLoop();
    } else {
      this.ensureLoop();
    }
  }

  public setTheme(isDark: boolean): void {
    if (this.isDark === isDark) return;
    this.isDark = isDark;
    this.renderFrame();
  }

  public setActiveBoost(running: boolean): void {
    if (this.activeBoost === running) return;
    this.activeBoost = running;
    this.renderFrame();
  }

  private renderFrame(): void {
    if (this.destroyed || this.specimens.length === 0) return;
    const specA = this.specimens[this.fromIdx % this.specimens.length];
    const specB = this.specimens[this.toIdx % this.specimens.length];
    const scale = Math.min(this.width * 0.42, this.height * 0.44);

    const va: [number, number, number] = [
      specA.view[0] + this.clock * specA.turn + this.sx * 0.45,
      specA.view[1] + this.sy * 0.28,
      specA.view[2],
    ];
    const vb: [number, number, number] = [
      specB.view[0] + this.clock * specB.turn + this.sx * 0.45,
      specB.view[1] + this.sy * 0.28,
      specB.view[2],
    ];

    if (this.gl && this.program) {
      const gl = this.gl;
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(this.program);
      gl.uniform2f(this.uniforms.res, this.width, this.height);
      gl.uniform1f(this.uniforms.m, this.morphT);
      gl.uniform1f(this.uniforms.dpr, this.dpr);
      gl.uniform1f(this.uniforms.scale, scale);
      gl.uniform1f(this.uniforms.boost, this.activeBoost ? 1 : 0);
      gl.uniform3f(this.uniforms.va, va[0], va[1], va[2]);
      gl.uniform3f(this.uniforms.vb, vb[0], vb[1], vb[2]);
      if (this.isDark) {
        // Luminous sky-indigo -> cyan stipples
        gl.uniform3f(this.uniforms.col, 0.45, 0.56, 0.98);
        gl.uniform3f(this.uniforms.colAccent, 0.22, 0.85, 0.96);
      } else {
        // Crisp slate-indigo -> teal ink stipples
        gl.uniform3f(this.uniforms.col, 0.16, 0.22, 0.48);
        gl.uniform3f(this.uniforms.colAccent, 0.05, 0.52, 0.62);
      }
      gl.drawArrays(gl.POINTS, 0, this.count);
      return;
    }

    // Canvas 2D fallback using identical 3D projection & morph swirl math
    const ctx = this.ctx2d;
    if (!ctx) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);

    const a = this.getGeometry(this.fromIdx);
    const b = this.morphT > 0 ? this.getGeometry(this.toIdx) : a;
    const cx = this.width / 2;
    const cy = this.height / 2;
    const baseRgb = this.isDark ? [129, 165, 255] : [45, 58, 128];
    const accRgb = this.isDark ? [56, 218, 246] : [13, 134, 158];

    const step = this.count > 1400 ? 2 : 1;
    for (let i = 0; i < this.count; i += step) {
      const o = i * 3;
      const [ax, ay, az] = rotatePoint(
        a.positions[o],
        a.positions[o + 1],
        a.positions[o + 2],
        va[0],
        va[1],
        va[2]
      );
      const [anx, any, anz] = rotatePoint(
        a.normals[o],
        a.normals[o + 1],
        a.normals[o + 2],
        va[0],
        va[1],
        va[2]
      );

      let px = ax;
      let py = ay;
      let pz = az;
      let nz = anz;
      let sh = a.shade[i];
      let nx = anx;
      let ny = any;

      if (this.morphT > 0.001) {
        const q0 = this.qAttr[i * 2];
        const q1 = this.qAttr[i * 2 + 1];
        let e = Math.min(1, Math.max(0, this.morphT * 1.45 - q0 * 0.45));
        e = e * e * (3 - 2 * e);
        const [bx, by, bz] = rotatePoint(
          b.positions[o],
          b.positions[o + 1],
          b.positions[o + 2],
          vb[0],
          vb[1],
          vb[2]
        );
        const burst = Math.sin(e * Math.PI) * 0.14;
        px = ax + (bx - ax) * e + burst * Math.sin(q1 * 41 + ay * 3);
        py = ay + (by - ay) * e + burst * Math.cos(q1 * 57 + ax * 3);
        pz = az + (bz - az) * e;
        sh = a.shade[i] + (b.shade[i] - a.shade[i]) * e;
        const [bnx, bny, bnz] = rotatePoint(
          b.normals[o],
          b.normals[o + 1],
          b.normals[o + 2],
          vb[0],
          vb[1],
          vb[2]
        );
        nx = anx + (bnx - anx) * e;
        ny = any + (bny - any) * e;
        nz = anz + (bnz - anz) * e;
      }

      const d = Math.max(1.2, 3.4 - pz);
      const sx = cx + (px * 3.4 / d) * scale;
      const sy = cy - (py * 3.4 / d) * scale;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      const lam = Math.max(0, (-0.45 * nx + 0.62 * ny + 0.65 * nz) / nLen);
      const ink = Math.min(1, 0.22 + (1 - lam) * 0.48 + sh * 0.48);
      const radius = Math.max(0.85, (0.85 + ink * 1.15) * (3.2 / d));
      const mix = Math.min(1, sh * 0.7);
      const r = Math.round(baseRgb[0] + (accRgb[0] - baseRgb[0]) * mix);
      const g = Math.round(baseRgb[1] + (accRgb[1] - baseRgb[1]) * mix);
      const bl = Math.round(baseRgb[2] + (accRgb[2] - baseRgb[2]) * mix);
      const alpha = Math.min(0.95, 0.34 + ink * 0.62) * (0.5 + 0.5 * Math.min(1, Math.max(0, (nz / nLen + 0.5))));
      ctx.fillStyle = `rgba(${r},${g},${bl},${alpha.toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(sx, sy, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  public destroy(): void {
    this.destroyed = true;
    this.stopLoop();
    this.canvas.removeEventListener("pointermove", this.onPointerMove);
    this.canvas.removeEventListener("pointerleave", this.onPointerLeave);
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    if (this.ro) {
      this.ro.disconnect();
      this.ro = null;
    }
    if (this.gl) {
      for (const buf of Object.values(this.buffers)) {
        if (buf) this.gl.deleteBuffer(buf);
      }
      if (this.program) {
        this.gl.deleteProgram(this.program);
      }
    }
    this.buffers = {};
    this.program = null;
    this.gl = null;
    this.ctx2d = null;
  }
}
