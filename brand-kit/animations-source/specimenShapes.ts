export interface SpecimenGeometry {
  positions: Float32Array;
  normals: Float32Array;
  shade: Float32Array;
}

export interface SpecimenMeta {
  id: string;
  name: string;
  fieldLabel: string;
  domainPacks: string[];
  /** [yaw, pitch, zoom] */
  view: [number, number, number];
  /** Radians per second gentle turntable speed */
  turn: number;
  build: (count: number) => SpecimenGeometry;
}

type Rng = () => number;

function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSeed(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function safeNorm(
  nx: number,
  ny: number,
  nz: number
): [number, number, number] {
  const len = Math.hypot(nx, ny, nz);
  if (!Number.isFinite(len) || len < 1e-6) return [0, 0.2, 0.98];
  return [nx / len, ny / len, nz / len];
}

function makeGeometry(
  count: number,
  seed: number,
  sample: (
    rng: Rng,
    i: number,
    n: number
  ) => [number, number, number, number, number, number, number]
): SpecimenGeometry {
  const rng = mulberry32(seed);
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const shade = new Float32Array(count);

  let maxR = 0;
  for (let i = 0; i < count; i++) {
    const [px, py, pz, nx, ny, nz, sh] = sample(rng, i, count);
    const x = Number.isFinite(px) ? px : 0;
    const y = Number.isFinite(py) ? py : 0;
    const z = Number.isFinite(pz) ? pz : 0;
    const r = Math.hypot(x, y, z);
    if (r > maxR) maxR = r;
    const [unx, uny, unz] = safeNorm(nx, ny, nz);
    const o = i * 3;
    positions[o] = x;
    positions[o + 1] = y;
    positions[o + 2] = z;
    normals[o] = unx;
    normals[o + 1] = uny;
    normals[o + 2] = unz;
    shade[i] = Number.isFinite(sh) ? clamp(sh, 0, 1) : 0.5;
  }

  // Normalize so every specimen fills the viewport cleanly without clipping
  const inv = maxR > 1e-4 ? 0.96 / maxR : 1;
  for (let i = 0; i < positions.length; i++) {
    positions[i] *= inv;
  }

  return { positions, normals, shade };
}

function sphereShell(rng: Rng, r: number): [number, number, number] {
  const u = rng() * 2 - 1;
  const a = rng() * Math.PI * 2;
  const s = Math.sqrt(Math.max(0, 1 - u * u));
  return [s * Math.cos(a) * r, u * r, s * Math.sin(a) * r];
}

function sampleSegment(
  a: [number, number, number],
  b: [number, number, number],
  t: number,
  rng: Rng,
  tubeR: number
): [number, number, number, number, number, number] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const dz = b[2] - a[2];
  const [ox, oy, oz] = tubeR > 0 ? sphereShell(rng, tubeR) : [0, 0, 0];
  const px = a[0] + dx * t + ox;
  const py = a[1] + dy * t + oy;
  const pz = a[2] + dz * t + oz;
  const [nx, ny, nz] = safeNorm(ox || px, oy || py, oz || pz + 0.5);
  return [px, py, pz, nx, ny, nz];
}

// 1. Tetrahedral Gate Hub (echoes OpenResearchStudio logo core)
const buildTetraHub = (count: number) => {
  const hexVerts: Array<[number, number, number]> = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 - Math.PI / 2;
    hexVerts.push([Math.cos(a) * 0.96, Math.sin(a) * 0.96, 0]);
  }
  const tetra: Array<[number, number, number]> = [
    [0, 0.62, 0.24],
    [-0.54, -0.34, 0.24],
    [0.54, -0.34, 0.24],
    [0, -0.02, -0.58],
  ];
  const edges: Array<[number, number]> = [
    [0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3],
  ];
  return makeGeometry(count, hashSeed("tetra_hub"), (rng) => {
    const p = rng();
    if (p < 0.44) {
      const e = Math.floor(rng() * 6);
      const [px, py, pz, nx, ny, nz] = sampleSegment(hexVerts[e], hexVerts[(e + 1) % 6], rng(), rng, 0.024);
      return [px, py, pz, nx, ny, nz, e === 0 ? 0.98 : 0.66];
    }
    if (p < 0.86) {
      const [i0, i1] = edges[Math.floor(rng() * edges.length)];
      const [px, py, pz, nx, ny, nz] = sampleSegment(tetra[i0], tetra[i1], rng(), rng, 0.02);
      return [px, py, pz, nx, ny, nz, 0.84];
    }
    const [ox, oy, oz] = sphereShell(rng, 0.12);
    return [ox, oy, oz, ox, oy, oz, 1.0];
  });
};

// 2. DNA Double Helix
const buildDna = (count: number) =>
  makeGeometry(count, hashSeed("dna"), (rng) => {
    const part = rng();
    const turns = 1.9;
    const R = 0.54;
    if (part < 0.62) {
      const strand = rng() < 0.5 ? 0 : Math.PI;
      const t = rng() * 2 - 1;
      const theta = t * turns * Math.PI + strand;
      const cx = Math.cos(theta) * R;
      const cy = t * 1.1;
      const cz = Math.sin(theta) * R;
      const phi = rng() * Math.PI * 2;
      const tubeR = 0.052;
      const nx = Math.cos(theta) * Math.cos(phi);
      const nz = Math.sin(theta) * Math.cos(phi);
      const ny = Math.sin(phi);
      return [
        cx + nx * tubeR,
        cy + ny * tubeR,
        cz + nz * tubeR,
        nx,
        ny,
        nz,
        strand === 0 ? 0.88 : 0.52,
      ];
    }
    const rungIdx = Math.floor(rng() * 13);
    const t = -0.88 + (rungIdx / 12) * 1.76;
    const theta = t * turns * Math.PI;
    const side = rng() < 0.5 ? -1 : 1;
    // Leave crisp H-bond gap in the middle of each rung
    const u = side * (0.08 + rng() * 0.88);
    const x = Math.cos(theta) * R * u;
    const z = Math.sin(theta) * R * u;
    const [ox, oy, oz] = sphereShell(rng, 0.014);
    return [x + ox, t * 1.1 + oy, z + oz, -Math.sin(theta), 0.3, Math.cos(theta), side > 0 ? 0.92 : 0.58];
  });

// 3. RNA Stem-Loop (Hairpin) — crisp connected twin stem, sharp rungs, smooth apical loop + beads
const buildRnaHairpin = (count: number) =>
  makeGeometry(count, hashSeed("rna_hairpin"), (rng) => {
    const p = rng();
    const stemX = 0.32;
    const yBottom = -0.96;
    const yJoin = 0.24;
    const loopR = stemX; // Tangent join with both stem strands!

    if (p < 0.44) {
      // Twin antiparallel stem strands with gentle helical ribbon twist
      const s = rng();
      const strand = rng() < 0.5 ? 0 : 1;
      const twist = s * Math.PI * 1.15;
      const sign = strand === 0 ? -1 : 1;
      const cx = sign * stemX * Math.cos(twist);
      const cz = sign * stemX * Math.sin(twist) * 0.48;
      const cy = yBottom + s * (yJoin - yBottom);
      const [ox, oy, oz] = sphereShell(rng, 0.028);
      return [cx + ox, cy + oy, cz + oz, sign * Math.cos(twist), 0.12, Math.sin(twist), strand === 0 ? 0.92 : 0.58];
    }
    if (p < 0.68) {
      // Crisp apical hairpin loop joined cleanly at yJoin with matching twist end angle
      const t = rng(); // 0..1 goes from left stem top over apex to right stem top
      const a = Math.PI * (1 - t); // pi -> 0
      const endTwist = Math.PI * 1.15;
      const loopArch = Math.sin(a);
      const lx = Math.cos(a) * loopR * 1.24;
      const ly = yJoin + loopArch * 0.56;
      const lz = Math.cos(a) * Math.sin(endTwist) * 0.15 + Math.sin(a * 2) * 0.04;
      const [ox, oy, oz] = sphereShell(rng, 0.028);
      return [lx + ox, ly + oy, lz + oz, Math.cos(a), Math.sin(a), 0.3, 0.95];
    }
    if (p < 0.78) {
      // Distinct nucleotide beads along the apical loop
      const b = Math.floor(rng() * 5);
      const t = (b + 0.5) / 5;
      const a = Math.PI * (1 - t);
      const lx = Math.cos(a) * loopR * 1.24;
      const ly = yJoin + Math.sin(a) * 0.56;
      const lz = Math.sin(a * 2) * 0.04;
      const [ox, oy, oz] = sphereShell(rng, 0.068);
      return [lx + ox, ly + oy, lz + oz, ox, oy, oz, 1.0];
    }
    // 8 sharp horizontal stem base-pair rungs
    const k = Math.floor(rng() * 8);
    const s = 0.08 + (k / 7) * 0.84;
    const twist = s * Math.PI * 1.15;
    const u = rng() * 2 - 1;
    const cx = stemX * Math.cos(twist) * u;
    const cz = stemX * Math.sin(twist) * 0.48 * u;
    const cy = yBottom + s * (yJoin - yBottom);
    const [ox, oy, oz] = sphereShell(rng, 0.012);
    return [cx + ox, cy + oy, cz + oz, -Math.sin(twist), 0.25, Math.cos(twist), 0.72];
  });

// 4. Cortical Neuron — crisp pyramidal soma, bifurcating dendrites, segmented myelin axon, terminal arbor
const buildNeuron = (count: number) => {
  const somaCenter: [number, number, number] = [-0.46, 0.0, 0.0];
  const dendBranches: Array<Array<[number, number, number]>> = [
    [[-0.46, 0.2, 0.0], [-0.52, 0.56, 0.08], [-0.38, 0.84, 0.16]],
    [[-0.52, 0.56, 0.08], [-0.72, 0.82, -0.06]],
    [[-0.6, 0.1, 0.1], [-0.88, 0.34, 0.24], [-1.05, 0.48, 0.32]],
    [[-0.6, -0.1, -0.08], [-0.86, -0.36, -0.2], [-1.04, -0.52, -0.28]],
    [[-0.56, -0.16, 0.12], [-0.74, -0.52, 0.28], [-0.84, -0.74, 0.38]],
    [[-0.36, 0.16, -0.14], [-0.42, 0.48, -0.38], [-0.46, 0.72, -0.52]],
    [[-0.38, -0.16, -0.12], [-0.44, -0.46, -0.36]],
  ];
  const terminalBranches: Array<[[number, number, number], [number, number, number]]> = [
    [[0.78, -0.02, 0.0], [1.02, 0.28, 0.16]],
    [[0.78, -0.02, 0.0], [1.06, -0.04, -0.14]],
    [[0.78, -0.02, 0.0], [0.98, -0.3, 0.12]],
  ];
  return makeGeometry(count, hashSeed("neuron"), (rng) => {
    const p = rng();
    if (p < 0.24) {
      // Crisp pyramidal soma shell
      const [ox, oy, oz] = sphereShell(rng, 0.2);
      const yStretch = oy > 0 ? oy * 1.25 : oy * 0.9;
      return [somaCenter[0] + ox, somaCenter[1] + yStretch, somaCenter[2] + oz, ox, yStretch, oz, 0.96];
    }
    if (p < 0.56) {
      // Branching dendritic tree
      const chain = dendBranches[Math.floor(rng() * dendBranches.length)];
      const segIdx = Math.floor(rng() * (chain.length - 1));
      const t = rng();
      const [px, py, pz, nx, ny, nz] = sampleSegment(chain[segIdx], chain[segIdx + 1], t, rng, 0.014);
      return [px, py, pz, nx, ny, nz, 0.85 - segIdx * 0.18];
    }
    if (p < 0.88) {
      // Sweeping myelinated axon with 5 crisp plump myelin sheaths
      const t = rng();
      const x = -0.26 + t * 1.04;
      const y = Math.sin(t * 4.4) * 0.09 - 0.02;
      const z = Math.cos(t * 3.2) * 0.07;
      const seg = t * 5;
      const frac = seg - Math.floor(seg);
      const inSheath = frac > 0.14 && frac < 0.86;
      const r = inSheath ? 0.062 : 0.015;
      const phi = rng() * Math.PI * 2;
      return [
        x,
        y + Math.cos(phi) * r,
        z + Math.sin(phi) * r,
        0.15,
        Math.cos(phi),
        Math.sin(phi),
        inSheath ? 0.95 : 0.42,
      ];
    }
    // Terminal synaptic arbor fork + boutons
    const [a, b] = terminalBranches[Math.floor(rng() * terminalBranches.length)];
    const t = rng();
    if (t > 0.9) {
      const [ox, oy, oz] = sphereShell(rng, 0.042);
      return [b[0] + ox, b[1] + oy, b[2] + oz, ox, oy, oz, 1.0];
    }
    const [px, py, pz, nx, ny, nz] = sampleSegment(a, b, t, rng, 0.013);
    return [px, py, pz, nx, ny, nz, 0.78];
  });
};

// 5. Neural Wavefield — 8 crisp stacked multi-channel EEG ribbon traces
const buildEegWave = (count: number) =>
  makeGeometry(count, hashSeed("eeg_wave"), (rng) => {
    const channels = 8;
    const ch = Math.floor(rng() * channels);
    const cz = ((ch / (channels - 1)) * 2 - 1) * 0.78;
    const x = (rng() * 2 - 1) * 1.02;
    const phase = ch * 0.85;
    const burst = Math.exp(-Math.pow((x - ((ch % 3) - 1) * 0.35) * 2.2, 2));
    const y =
      (Math.sin(x * 8.5 + phase) * 0.11 +
        Math.sin(x * 19.0 - phase * 1.4) * 0.07 * burst +
        Math.cos(x * 5.2 + ch * 0.5) * 0.05) +
      ((ch - (channels - 1) / 2) * 0.04);
    const [ox, oy, oz] = sphereShell(rng, 0.012);
    const isBaseline = rng() < 0.16;
    return [
      x + ox,
      (isBaseline ? (ch - (channels - 1) / 2) * 0.04 : y) + oy,
      cz + oz,
      0,
      0.85,
      0.52,
      isBaseline ? 0.34 : clamp(0.6 + burst * 0.4, 0.55, 1.0),
    ];
  });

// 6. Attention Torus Knot (3, 5) — crisp braided tube
const buildAttention = (count: number) =>
  makeGeometry(count, hashSeed("attention"), (rng) => {
    const t = rng() * Math.PI * 2;
    const p = 3;
    const q = 5;
    const r = 0.56 + 0.25 * Math.cos(q * t);
    const cx = r * Math.cos(p * t);
    const cy = r * Math.sin(p * t);
    const cz = 0.32 * Math.sin(q * t);
    const [ox, oy, oz] = sphereShell(rng, 0.04);
    return [cx + ox, cy + oy, cz + oz, cx, cy, cz + 0.35, 0.5 + 0.45 * (0.5 + 0.5 * Math.sin(q * t))];
  });

// 7. Optimization Loss Landscape — crisp 13×13 saddle contour wireframe + gradient path
const buildSaddle = (count: number) =>
  makeGeometry(count, hashSeed("saddle"), (rng) => {
    const saddleY = (x: number, z: number) => (x * x - z * z) * 0.56;
    const p = rng();
    if (p < 0.86) {
      const gridLines = 11;
      const alongX = rng() < 0.5;
      const idx = Math.floor(rng() * gridLines);
      const fixed = (idx / (gridLines - 1)) * 2 - 1;
      const vary = rng() * 2 - 1;
      const x = alongX ? vary : fixed;
      const z = alongX ? fixed : vary;
      const y = saddleY(x, z);
      const [ox, oy, oz] = sphereShell(rng, 0.01);
      return [
        x * 0.88 + ox,
        y + oy,
        z * 0.88 + oz,
        -x * 0.8,
        1,
        z * 0.8,
        alongX ? 0.82 : 0.56,
      ];
    }
    // Crisp gradient-descent trajectory curve passing near saddle point
    const t = rng() * 2 - 1;
    const x = t * 0.86;
    const z = Math.sin(t * 2.2) * 0.24;
    const y = saddleY(x, z) + 0.04;
    const [ox, oy, oz] = sphereShell(rng, 0.022);
    return [x + ox, y + oy, z + oz, 0, 1, 0.2, 1.0];
  });

// 8. Klein Bottle (figure-8 immersion) — crisp meridional & longitudinal structural rings
const buildKlein = (count: number) =>
  makeGeometry(count, hashSeed("klein"), (rng) => {
    const useMeridian = rng() < 0.55;
    let u: number;
    let v: number;
    if (useMeridian) {
      const ring = Math.floor(rng() * 14);
      u = (ring / 14) * Math.PI * 2;
      v = rng() * Math.PI * 2;
    } else {
      const ring = Math.floor(rng() * 10);
      v = (ring / 10) * Math.PI * 2;
      u = rng() * Math.PI * 2;
    }
    const r = 1.68;
    const cu2 = Math.cos(u / 2);
    const su2 = Math.sin(u / 2);
    const sv = Math.sin(v);
    const s2v = Math.sin(2 * v);
    const rad = r + cu2 * sv - su2 * s2v * 0.5;
    const x = rad * Math.cos(u) * 0.48;
    const y = rad * Math.sin(u) * 0.48;
    const z = (su2 * sv + cu2 * s2v * 0.5) * 0.58;
    const [ox, oy, oz] = sphereShell(rng, 0.01);
    return [
      x + ox,
      y + oy,
      z + oz,
      Math.cos(u) * Math.cos(v),
      Math.sin(u) * Math.cos(v),
      Math.sin(v),
      useMeridian ? 0.88 : 0.56,
    ];
  });

// 9. Lorenz Attractor — crisp twin butterfly spirals
const buildLorenz = (count: number) => {
  const rng = mulberry32(hashSeed("lorenz"));
  const sigma = 10;
  const rho = 28;
  const beta = 8 / 3;
  const dt = 0.0055;
  let x = 0.1;
  let y = 0.0;
  let z = 0.0;
  for (let i = 0; i < 700; i++) {
    const dx = sigma * (y - x);
    const dy = x * (rho - z) - y;
    const dz = x * y - beta * z;
    x += dx * dt;
    y += dy * dt;
    z += dz * dt;
  }
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const shade = new Float32Array(count);
  let maxR = 0;
  for (let i = 0; i < count; i++) {
    const dx = sigma * (y - x);
    const dy = x * (rho - z) - y;
    const dz = x * y - beta * z;
    x += dx * dt;
    y += dy * dt;
    z += dz * dt;
    const [ox, oy, oz] = sphereShell(rng, 0.008);
    const rx = x * 0.048 + ox;
    const ry = (z - 25) * 0.046 + oy;
    const rz = y * 0.042 + oz;
    const r = Math.hypot(rx, ry, rz);
    if (r > maxR) maxR = r;
    const [nx, ny, nz] = safeNorm(dx, dz, dy);
    const o = i * 3;
    positions[o] = rx;
    positions[o + 1] = ry;
    positions[o + 2] = rz;
    normals[o] = nx;
    normals[o + 1] = ny;
    normals[o + 2] = nz;
    shade[i] = clamp(0.45 + Math.abs(x) / 24, 0.35, 1.0);
  }
  const inv = maxR > 1e-4 ? 0.96 / maxR : 1;
  for (let i = 0; i < positions.length; i++) positions[i] *= inv;
  return { positions, normals, shade };
};

// 10. Möbius Strip — crisp continuous single edge + transverse ruling ribs
const buildMobius = (count: number) =>
  makeGeometry(count, hashSeed("mobius"), (rng) => {
    const p = rng();
    let u: number;
    let v: number;
    let sh: number;
    if (p < 0.45) {
      // Sharp continuous boundary edge
      u = rng() * Math.PI * 2;
      v = rng() < 0.5 ? 0.42 : -0.42;
      sh = 0.98;
    } else if (p < 0.85) {
      // Transverse ruling ribs
      const rib = Math.floor(rng() * 28);
      u = (rib / 28) * Math.PI * 2;
      v = (rng() * 2 - 1) * 0.42;
      sh = 0.62;
    } else {
      // Centerline spine
      u = rng() * Math.PI * 2;
      v = 0;
      sh = 0.8;
    }
    const R = 0.84;
    const c2 = Math.cos(u / 2);
    const s2 = Math.sin(u / 2);
    const x = (R + v * c2) * Math.cos(u);
    const z = (R + v * c2) * Math.sin(u);
    const y = v * s2 * 1.15;
    const [ox, oy, oz] = sphereShell(rng, 0.01);
    return [x + ox, y + oy, z + oz, -s2 * Math.cos(u), c2, -s2 * Math.sin(u), sh];
  });

// 11. Precision Gearbox — meshing pair of hollow-spoked 3D extruded spur gears
const buildGearbox = (count: number) =>
  makeGeometry(count, hashSeed("gearbox"), (rng) => {
    const isBig = rng() < 0.6;
    const cx = isBig ? -0.32 : 0.52;
    const cy = isBig ? -0.06 : 0.14;
    const teeth = isBig ? 12 : 8;
    const pitchR = isBig ? 0.52 : 0.34;
    const toothH = 0.095;
    const innerRimR = pitchR * 0.72;
    const hubR = pitchR * 0.25;
    const thickness = 0.14;
    const spokes = 5;
    const phase = isBig ? 0 : Math.PI / teeth;

    const p = rng();
    if (p < 0.54) {
      // Sharp square/trapezoidal involute tooth rim (front, back, and extruded walls)
      const a = rng() * Math.PI * 2;
      const toothPhase = ((a - phase) * teeth) / (Math.PI * 2);
      const frac = toothPhase - Math.floor(toothPhase);
      const r = frac < 0.42 ? pitchR + toothH : pitchR - toothH * 0.35;
      const zEdge = rng();
      const z = zEdge < 0.25 ? -thickness : zEdge < 0.5 ? thickness : (rng() * 2 - 1) * thickness;
      return [cx + Math.cos(a) * r, cy + Math.sin(a) * r, z, Math.cos(a), Math.sin(a), zEdge < 0.5 ? Math.sign(z || 1) : 0, 0.96];
    }
    if (p < 0.7) {
      // Inner rim ring
      const a = rng() * Math.PI * 2;
      const z = rng() < 0.5 ? thickness : -thickness;
      return [cx + Math.cos(a) * innerRimR, cy + Math.sin(a) * innerRimR, z, Math.cos(a), Math.sin(a), Math.sign(z), 0.76];
    }
    if (p < 0.86) {
      // 5 distinct radial spokes (leaving hollow cutouts between spokes)
      const sp = Math.floor(rng() * spokes);
      const a = (sp / spokes) * Math.PI * 2 + phase * 0.5;
      const r = hubR + rng() * (innerRimR - hubR);
      const z = (rng() * 2 - 1) * thickness;
      return [cx + Math.cos(a) * r, cy + Math.sin(a) * r, z, -Math.sin(a), Math.cos(a), 0.35, 0.7];
    }
    // Protruding central hub axle cylinder
    const a = rng() * Math.PI * 2;
    const z = (rng() * 2 - 1) * (thickness + 0.12);
    return [cx + Math.cos(a) * hubR, cy + Math.sin(a) * hubR, z, Math.cos(a), Math.sin(a), 0.25, 1.0];
  });

// 12. 3d_z² Quantum Orbital — crisp thin shell lobes + equatorial torus + nucleus
const buildOrbital = (count: number) =>
  makeGeometry(count, hashSeed("orbital"), (rng) => {
    const p = rng();
    if (p < 0.08) {
      // Bright glowing central nucleus
      const [ox, oy, oz] = sphereShell(rng, 0.08);
      return [ox, oy, oz, ox, oy, oz, 1.0];
    }
    if (p < 0.56) {
      // Crisp polar teardrop lobe shells (structured meridian rings)
      const sign = rng() < 0.5 ? 1 : -1;
      const useRing = rng() < 0.55;
      const theta = useRing
        ? (Math.floor(rng() * 7) / 7) * 0.36 * Math.PI + 0.08
        : rng() * 0.4 * Math.PI;
      const phi = useRing
        ? rng() * Math.PI * 2
        : (Math.floor(rng() * 10) / 10) * Math.PI * 2;
      const r = 0.25 + 0.78 * Math.pow(Math.cos(theta), 2);
      const x = r * Math.sin(theta) * Math.cos(phi);
      const y = sign * r * Math.cos(theta);
      const z = r * Math.sin(theta) * Math.sin(phi);
      return [x, y, z, x, y, z, 0.92];
    }
    if (p < 0.92) {
      // Crisp equatorial torus wireframe shell
      const useMajor = rng() < 0.55;
      const u = useMajor ? rng() * Math.PI * 2 : (Math.floor(rng() * 14) / 14) * Math.PI * 2;
      const v = useMajor ? (Math.floor(rng() * 8) / 8) * Math.PI * 2 : rng() * Math.PI * 2;
      const R = 0.54;
      const tube = 0.14;
      const x = (R + tube * Math.cos(v)) * Math.cos(u);
      const z = (R + tube * Math.cos(v)) * Math.sin(u);
      const y = tube * Math.sin(v);
      return [x, y, z, Math.cos(u) * Math.cos(v), Math.sin(v), Math.sin(u) * Math.cos(v), 0.72];
    }
    // Subtle vertical z-axis spine
    const y = (rng() * 2 - 1) * 1.02;
    return [0, y, 0, 1, 0, 0, 0.5];
  });

// 13. Magnetic Dipole Field Lines — crisp nested dipole shells
const buildDipole = (count: number) =>
  makeGeometry(count, hashSeed("dipole"), (rng) => {
    if (rng() < 0.14) {
      const [ox, oy, oz] = sphereShell(rng, 0.19);
      return [ox, oy, oz, ox, oy, oz, 1.0];
    }
    const lineIdx = Math.floor(rng() * 12);
    const phi = (lineIdx / 12) * Math.PI * 2;
    const shellL = lineIdx % 2 === 0 ? 1.05 : 0.72;
    const theta = 0.18 + rng() * (Math.PI - 0.36);
    const s = Math.sin(theta);
    const r = shellL * s * s;
    const x = r * s * Math.cos(phi);
    const y = r * Math.cos(theta);
    const z = r * s * Math.sin(phi);
    const [ox, oy, oz] = sphereShell(rng, 0.008);
    return [x + ox, y + oy, z + oz, x, y * 0.45, z, shellL > 0.9 ? 0.9 : 0.62];
  });

// 14. BCC Crystal Lattice — crisp wireframe cube edges + body-centered atoms
const buildLattice = (count: number) => {
  const atoms: Array<[number, number, number]> = [];
  for (let ix = -1; ix <= 1; ix += 2) {
    for (let iy = -1; iy <= 1; iy += 2) {
      for (let iz = -1; iz <= 1; iz += 2) {
        atoms.push([ix * 0.58, iy * 0.58, iz * 0.58]);
      }
    }
  }
  const centerAtom: [number, number, number] = [0, 0, 0];
  const cubeEdges: Array<[[number, number, number], [number, number, number]]> = [];
  for (let i = 0; i < atoms.length; i++) {
    for (let j = i + 1; j < atoms.length; j++) {
      const d = Math.hypot(
        atoms[i][0] - atoms[j][0],
        atoms[i][1] - atoms[j][1],
        atoms[i][2] - atoms[j][2]
      );
      if (d < 1.25) cubeEdges.push([atoms[i], atoms[j]]);
    }
  }
  return makeGeometry(count, hashSeed("lattice"), (rng) => {
    const p = rng();
    if (p < 0.36) {
      const atom = rng() < 0.2 ? centerAtom : atoms[Math.floor(rng() * atoms.length)];
      const [ox, oy, oz] = sphereShell(rng, atom === centerAtom ? 0.14 : 0.1);
      return [atom[0] + ox, atom[1] + oy, atom[2] + oz, ox, oy, oz, 1.0];
    }
    if (p < 0.72) {
      const [a, b] = cubeEdges[Math.floor(rng() * cubeEdges.length)];
      const [px, py, pz, nx, ny, nz] = sampleSegment(a, b, rng(), rng, 0.012);
      return [px, py, pz, nx, ny, nz, 0.76];
    }
    // Body diagonals linking center atom to corners
    const corner = atoms[Math.floor(rng() * atoms.length)];
    const [px, py, pz, nx, ny, nz] = sampleSegment(centerAtom, corner, rng(), rng, 0.01);
    return [px, py, pz, nx, ny, nz, 0.58];
  });
};

// 15. C60 Fullerene — authentic truncated icosahedron wireframe cage + 60 carbon beads
const buildFullerene = (count: number) => {
  const phi = (1 + Math.sqrt(5)) / 2;
  const icoVerts: Array<[number, number, number]> = [
    [0, 1, phi], [0, -1, phi], [0, 1, -phi], [0, -1, -phi],
    [1, phi, 0], [-1, phi, 0], [1, -phi, 0], [-1, -phi, 0],
    [phi, 0, 1], [-phi, 0, 1], [phi, 0, -1], [-phi, 0, -1],
  ];
  // Build the 60 truncated-icosahedron vertices at 1/3 along every icosahedral edge
  const verts: Array<[number, number, number]> = [];
  for (let i = 0; i < icoVerts.length; i++) {
    for (let j = 0; j < icoVerts.length; j++) {
      if (i === j) continue;
      const d = Math.hypot(
        icoVerts[i][0] - icoVerts[j][0],
        icoVerts[i][1] - icoVerts[j][1],
        icoVerts[i][2] - icoVerts[j][2]
      );
      if (d < 2.1) {
        const vx = icoVerts[i][0] + (icoVerts[j][0] - icoVerts[i][0]) / 3;
        const vy = icoVerts[i][1] + (icoVerts[j][1] - icoVerts[i][1]) / 3;
        const vz = icoVerts[i][2] + (icoVerts[j][2] - icoVerts[i][2]) / 3;
        const [nx, ny, nz] = safeNorm(vx, vy, vz);
        verts.push([nx * 0.94, ny * 0.94, nz * 0.94]);
      }
    }
  }
  const bonds: Array<[[number, number, number], [number, number, number]]> = [];
  for (let i = 0; i < verts.length; i++) {
    for (let j = i + 1; j < verts.length; j++) {
      const d = Math.hypot(
        verts[i][0] - verts[j][0],
        verts[i][1] - verts[j][1],
        verts[i][2] - verts[j][2]
      );
      if (d < 0.43) bonds.push([verts[i], verts[j]]);
    }
  }
  return makeGeometry(count, hashSeed("fullerene"), (rng) => {
    if (rng() < 0.34) {
      const v = verts[Math.floor(rng() * verts.length)];
      const [ox, oy, oz] = sphereShell(rng, 0.042);
      return [v[0] + ox, v[1] + oy, v[2] + oz, v[0], v[1], v[2], 1.0];
    }
    const [a, b] = bonds[Math.floor(rng() * bonds.length)];
    const [px, py, pz, nx, ny, nz] = sampleSegment(a, b, rng(), rng, 0.01);
    return [px, py, pz, nx, ny, nz, 0.72];
  });
};

// 16. Spectral Manifold — crisp bimodal Gaussian density grid + iso-contour rings
const buildGaussian = (count: number) =>
  makeGeometry(count, hashSeed("gaussian"), (rng) => {
    const heightAt = (x: number, z: number) => {
      const g1 = Math.exp(-((x + 0.34) ** 2 + (z + 0.16) ** 2) * 5.8);
      const g2 = 0.78 * Math.exp(-((x - 0.36) ** 2 + (z - 0.2) ** 2) * 5.0);
      return (g1 + g2) * 0.96 - 0.36;
    };
    const p = rng();
    if (p < 0.72) {
      const lines = 12;
      const alongX = rng() < 0.5;
      const fixed = (Math.floor(rng() * lines) / (lines - 1)) * 2 - 1;
      const vary = rng() * 2 - 1;
      const x = alongX ? vary : fixed;
      const z = alongX ? fixed : vary;
      const y = heightAt(x, z);
      const [ox, oy, oz] = sphereShell(rng, 0.008);
      return [x * 0.94 + ox, y + oy, z * 0.94 + oz, -x * 0.35, 1, -z * 0.35, clamp(0.45 + (y + 0.36) * 0.65, 0.42, 0.98)];
    }
    // Concentric iso-density contour rings around both Gaussian peaks
    const peak1 = rng() < 0.55;
    const cx = peak1 ? -0.34 : 0.36;
    const cz = peak1 ? -0.16 : 0.2;
    const ringIdx = Math.floor(rng() * 3);
    const rr = 0.14 + ringIdx * 0.13;
    const a = rng() * Math.PI * 2;
    const x = cx + Math.cos(a) * rr;
    const z = cz + Math.sin(a) * rr;
    const y = heightAt(x, z);
    return [x * 0.94, y + 0.01, z * 0.94, 0, 1, 0, 1.0];
  });

export const SPECIMEN_SHAPES: readonly SpecimenMeta[] = [
  { id: "tetra_hub", name: "Tetrahedral Gate", fieldLabel: "OpenResearchStudio Core", domainPacks: ["general", "computer-science-ai", "mathematics"], view: [0.22, 0.12, 1.0], turn: 0.26, build: buildTetraHub },
  { id: "dna", name: "DNA Double Helix", fieldLabel: "Biomedical & Genetics", domainPacks: ["biomedical-engineering", "life-sciences", "biology"], view: [0.4, 0.18, 0.98], turn: 0.36, build: buildDna },
  { id: "neuron", name: "Cortical Neuron", fieldLabel: "Neuroscience & AI", domainPacks: ["biomedical-engineering", "neuroscience", "psychology"], view: [0.18, 0.12, 1.02], turn: 0.22, build: buildNeuron },
  { id: "eeg_wave", name: "Neural Wavefield", fieldLabel: "Electrophysiology & Signals", domainPacks: ["biomedical-engineering", "neuroscience", "signal-processing"], view: [0.38, 0.42, 1.02], turn: 0.2, build: buildEegWave },
  { id: "rna_hairpin", name: "RNA Stem-Loop", fieldLabel: "Molecular Biology", domainPacks: ["biomedical-engineering", "chemistry", "biology"], view: [0.24, 0.1, 1.02], turn: 0.3, build: buildRnaHairpin },
  { id: "attention", name: "Attention Torus Knot", fieldLabel: "CS & Machine Learning", domainPacks: ["computer-science-ai", "data-science"], view: [0.3, 0.28, 0.98], turn: 0.34, build: buildAttention },
  { id: "saddle", name: "Loss Landscape", fieldLabel: "Optimization & Theory", domainPacks: ["computer-science-ai", "mathematics", "economics"], view: [0.58, 0.46, 1.02], turn: 0.22, build: buildSaddle },
  { id: "klein", name: "Klein Bottle", fieldLabel: "Topology & Geometry", domainPacks: ["mathematics", "physics-and-engineering"], view: [0.4, 0.34, 0.98], turn: 0.28, build: buildKlein },
  { id: "lorenz", name: "Lorenz Attractor", fieldLabel: "Chaos & Dynamics", domainPacks: ["mathematics", "physics-and-engineering", "climate-earth"], view: [0.35, 0.2, 1.0], turn: 0.3, build: buildLorenz },
  { id: "mobius", name: "Möbius Strip", fieldLabel: "Pure Mathematics", domainPacks: ["mathematics", "computer-science-ai"], view: [0.2, 0.48, 1.0], turn: 0.28, build: buildMobius },
  { id: "gearbox", name: "Precision Gearbox", fieldLabel: "Mechanical Engineering", domainPacks: ["physics-and-engineering", "mechanical-engineering", "robotics"], view: [0.22, 0.2, 1.04], turn: 0.28, build: buildGearbox },
  { id: "orbital", name: "3d Orbital Cloud", fieldLabel: "Quantum Physics", domainPacks: ["physics-and-engineering", "chemistry", "materials-science"], view: [0.3, 0.22, 1.02], turn: 0.32, build: buildOrbital },
  { id: "dipole", name: "Magnetic Dipole", fieldLabel: "Electromagnetism & Astro", domainPacks: ["physics-and-engineering", "astronomy-astrophysics"], view: [0.2, 0.26, 1.0], turn: 0.28, build: buildDipole },
  { id: "lattice", name: "BCC Crystal Lattice", fieldLabel: "Materials Science", domainPacks: ["materials-science", "chemistry", "physics-and-engineering"], view: [0.46, 0.4, 0.98], turn: 0.26, build: buildLattice },
  { id: "fullerene", name: "C60 Fullerene", fieldLabel: "Chemistry & Nanomaterials", domainPacks: ["chemistry", "materials-science", "biomedical-engineering"], view: [0.3, 0.22, 1.0], turn: 0.28, build: buildFullerene },
  { id: "gaussian", name: "Spectral Manifold", fieldLabel: "Statistics & Inference", domainPacks: ["general", "statistics", "social-sciences"], view: [0.55, 0.48, 1.02], turn: 0.22, build: buildGaussian },
];

export function orderSpecimensForDomains(activeDomainPacks: string[]): SpecimenMeta[] {
  if (!activeDomainPacks || activeDomainPacks.length === 0) {
    return [...SPECIMEN_SHAPES];
  }
  const active = new Set(activeDomainPacks.map((d) => d.trim().toLowerCase()).filter(Boolean));
  const matched: SpecimenMeta[] = [];
  const rest: SpecimenMeta[] = [];
  for (const spec of SPECIMEN_SHAPES) {
    if (spec.domainPacks.some((dp) => active.has(dp))) {
      matched.push(spec);
    } else {
      rest.push(spec);
    }
  }
  return [...matched, ...rest];
}

export function findSpecimenIndexForDomain(
  list: readonly SpecimenMeta[],
  domainPack: string | null | undefined
): number {
  if (!domainPack) return -1;
  const target = domainPack.trim().toLowerCase();
  return list.findIndex((spec) => spec.domainPacks.includes(target));
}
