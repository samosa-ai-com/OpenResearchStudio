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

  // Normalize so every specimen fits comfortably within [-1.05, 1.05]
  const inv = maxR > 1e-4 ? 0.98 / maxR : 1;
  for (let i = 0; i < positions.length; i++) {
    positions[i] *= inv;
  }

  return { positions, normals, shade };
}

function sphereOffset(rng: Rng, r: number): [number, number, number] {
  const u = rng() * 2 - 1;
  const a = rng() * Math.PI * 2;
  const s = Math.sqrt(Math.max(0, 1 - u * u));
  return [s * Math.cos(a) * r, u * r, s * Math.sin(a) * r];
}

// 1. DNA Double Helix
const buildDna = (count: number) =>
  makeGeometry(count, hashSeed("dna"), (rng) => {
    const part = rng();
    const turns = 2.05;
    if (part < 0.62) {
      // Twin sugar-phosphate backbone tubes
      const strand = rng() < 0.5 ? 0 : Math.PI;
      const t = rng() * 2 - 1;
      const theta = t * turns * Math.PI + strand;
      const R = 0.56;
      const cx = Math.cos(theta) * R;
      const cy = t * 1.15;
      const cz = Math.sin(theta) * R;
      const phi = rng() * Math.PI * 2;
      const tubeR = 0.085;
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
        strand === 0 ? 0.72 : 0.45,
      ];
    }
    // Hydrogen-bonded base-pair rungs
    const rungIdx = Math.floor(rng() * 14);
    const t = -0.88 + (rungIdx / 13) * 1.76;
    const theta = t * turns * Math.PI;
    const u = rng() * 2 - 1;
    const R = 0.56;
    const x = Math.cos(theta) * R * u;
    const z = Math.sin(theta) * R * u;
    const jitter = (rng() - 0.5) * 0.04;
    const gap = Math.abs(u) < 0.08 ? 0.15 : 0.65;
    return [
      x,
      t * 1.15 + jitter,
      z,
      -Math.sin(theta),
      0.3,
      Math.cos(theta),
      gap + 0.25 * Math.abs(u),
    ];
  });

// 2. RNA Stem-Loop (Hairpin)
const buildRnaHairpin = (count: number) =>
  makeGeometry(count, hashSeed("rna_hairpin"), (rng) => {
    const p = rng();
    if (p < 0.55) {
      // Lower helical stem
      const s = rng();
      const y = -0.95 + s * 1.25;
      const strand = rng() < 0.5 ? 0 : Math.PI;
      const a = s * Math.PI * 2.4 + strand;
      const r = 0.36;
      const [ox, oy, oz] = sphereOffset(rng, 0.055);
      return [
        Math.cos(a) * r + ox,
        y + oy,
        Math.sin(a) * r + oz,
        Math.cos(a),
        0.15,
        Math.sin(a),
        0.55 + 0.35 * s,
      ];
    }
    if (p < 0.82) {
      // Apical hairpin loop
      const a = rng() * Math.PI;
      const lr = 0.42;
      const x = Math.cos(a) * lr;
      const y = 0.3 + Math.sin(a) * lr * 1.15;
      const z = Math.sin(a * 2) * 0.12;
      const [ox, oy, oz] = sphereOffset(rng, 0.075);
      return [x + ox, y + oy, z + oz, x, y - 0.3, z + 0.25, 0.9];
    }
    // Base-pair bars in stem
    const k = Math.floor(rng() * 8);
    const s = k / 7;
    const y = -0.88 + s * 1.12;
    const a = s * Math.PI * 2.4;
    const u = rng() * 2 - 1;
    return [
      Math.cos(a) * 0.36 * u,
      y,
      Math.sin(a) * 0.36 * u,
      -Math.sin(a),
      0.25,
      Math.cos(a),
      0.42,
    ];
  });

// 3. Cortical Neuron
const buildNeuron = (count: number) =>
  makeGeometry(count, hashSeed("neuron"), (rng) => {
    const p = rng();
    if (p < 0.32) {
      // Pyramidal soma
      const [sx, sy, sz] = sphereOffset(rng, 0.28 + rng() * 0.05);
      const yStretch = sy > 0 ? sy * 1.4 : sy * 0.85;
      return [sx - 0.25, yStretch, sz, sx, yStretch, sz, 0.92];
    }
    if (p < 0.68) {
      // Dendritic tree radiating from soma
      const branch = Math.floor(rng() * 6);
      const baseA = (branch / 6) * Math.PI * 2 + 0.25;
      const elev = (branch % 2 === 0 ? 0.55 : -0.35) + (rng() - 0.5) * 0.18;
      const t = Math.pow(rng(), 0.78);
      const fork = t > 0.45 ? (rng() < 0.5 ? 0.36 : -0.36) * (t - 0.45) : 0;
      const a = baseA + fork;
      const dist = 0.22 + t * 0.68;
      const dx = -0.25 + Math.cos(a) * dist * 0.85;
      const dy = Math.sin(elev) * dist + fork * 0.45;
      const dz = Math.sin(a) * dist * 0.72;
      const [ox, oy, oz] = sphereOffset(rng, 0.025 * (1 - t * 0.55));
      return [dx + ox, dy + oy, dz + oz, Math.cos(a), Math.sin(elev), Math.sin(a), 0.78 - t * 0.3];
    }
    // Myelinated axon + synaptic boutons
    const t = rng();
    const x = -0.1 + t * 1.2;
    const y = Math.sin(t * 5.2) * 0.14 - 0.05;
    const z = Math.cos(t * 3.8) * 0.12;
    const sheath = Math.sin(t * 22) > 0.25 ? 0.068 : 0.024;
    const phi = rng() * Math.PI * 2;
    return [
      x,
      y + Math.cos(phi) * sheath,
      z + Math.sin(phi) * sheath,
      0.2,
      Math.cos(phi),
      Math.sin(phi),
      sheath > 0.04 ? 0.84 : 0.35,
    ];
  });

// 4. Neural Wavefield (EEG multi-band harmonic surface)
const buildEegWave = (count: number) =>
  makeGeometry(count, hashSeed("eeg_wave"), (rng) => {
    const x = (rng() * 2 - 1) * 1.05;
    const z = (rng() * 2 - 1) * 0.82;
    const env = Math.exp(-x * x * 1.2 - z * z * 0.85);
    const y =
      (Math.sin(x * 7.5 + z * 3.1) * 0.45 +
        Math.cos(x * 13.5 - z * 5.0) * 0.22 +
        Math.sin(z * 10.5) * 0.18) *
      env *
      0.95;
    const dx =
      (Math.cos(x * 7.5 + z * 3.1) * 7.5 * 0.45 -
        Math.sin(x * 13.5 - z * 5.0) * 13.5 * 0.22) *
      env *
      0.16;
    const dz =
      (Math.cos(x * 7.5 + z * 3.1) * 3.1 * 0.45 +
        Math.sin(x * 13.5 - z * 5.0) * 5.0 * 0.22 +
        Math.cos(z * 10.5) * 10.5 * 0.18) *
      env *
      0.16;
    return [x, y, z, -dx, 1, -dz, clamp(0.35 + (y + 0.4) * 0.9, 0.15, 1)];
  });

// 5. Klein Bottle (figure-8 immersion)
const buildKlein = (count: number) =>
  makeGeometry(count, hashSeed("klein"), (rng) => {
    const u = rng() * Math.PI * 2;
    const v = rng() * Math.PI * 2;
    const r = 1.65;
    const cu2 = Math.cos(u / 2);
    const su2 = Math.sin(u / 2);
    const sv = Math.sin(v);
    const s2v = Math.sin(2 * v);
    const rad = r + cu2 * sv - su2 * s2v * 0.5;
    const x = rad * Math.cos(u) * 0.52;
    const y = rad * Math.sin(u) * 0.52;
    const z = (su2 * sv + cu2 * s2v * 0.5) * 0.65;
    return [x, y, z, Math.cos(u) * Math.cos(v), Math.sin(u) * Math.cos(v), Math.sin(v), 0.4 + 0.5 * Math.abs(Math.sin(u))];
  });

// 6. Lorenz Attractor
const buildLorenz = (count: number) => {
  const rng = mulberry32(hashSeed("lorenz"));
  const sigma = 10;
  const rho = 28;
  const beta = 8 / 3;
  const dt = 0.0065;
  let x = 0.1;
  let y = 0.0;
  let z = 0.0;
  // Burn-in
  for (let i = 0; i < 600; i++) {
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
    const px = x * 0.048;
    const py = (z - 25) * 0.046;
    const pz = y * 0.042;
    const [ox, oy, oz] = sphereOffset(rng, 0.014);
    const rx = px + ox;
    const ry = py + oy;
    const rz = pz + oz;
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
    shade[i] = clamp(0.28 + Math.abs(x) / 24, 0.2, 0.98);
  }
  const inv = maxR > 1e-4 ? 0.98 / maxR : 1;
  for (let i = 0; i < positions.length; i++) positions[i] *= inv;
  return { positions, normals, shade };
};

// 7. Möbius Strip
const buildMobius = (count: number) =>
  makeGeometry(count, hashSeed("mobius"), (rng) => {
    const u = rng() * Math.PI * 2;
    const v = (rng() * 2 - 1) * 0.42;
    const R = 0.85;
    const c2 = Math.cos(u / 2);
    const s2 = Math.sin(u / 2);
    const x = (R + v * c2) * Math.cos(u);
    const z = (R + v * c2) * Math.sin(u);
    const y = v * s2 * 1.15;
    const nx = -s2 * Math.cos(u);
    const nz = -s2 * Math.sin(u);
    const ny = c2;
    return [x, y, z, nx, ny, nz, 0.4 + 0.52 * (0.5 + v)];
  });

// 8. Tetrahedral Gate Hub (echoes OpenResearchStudio logo core!)
const buildTetraHub = (count: number) => {
  const hexVerts: Array<[number, number, number]> = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 - Math.PI / 2;
    hexVerts.push([Math.cos(a) * 0.95, Math.sin(a) * 0.95, 0]);
  }
  const tetra: Array<[number, number, number]> = [
    [0, 0.62, 0.22],
    [-0.54, -0.34, 0.22],
    [0.54, -0.34, 0.22],
    [0, -0.02, -0.58],
  ];
  const edges: Array<[number, number]> = [
    [0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3],
  ];
  return makeGeometry(count, hashSeed("tetra_hub"), (rng) => {
    const p = rng();
    if (p < 0.44) {
      // Outer hexagonal gate frame
      const e = Math.floor(rng() * 6);
      const a = hexVerts[e];
      const b = hexVerts[(e + 1) % 6];
      const t = rng();
      const [ox, oy, oz] = sphereOffset(rng, 0.045);
      const x = a[0] + (b[0] - a[0]) * t + ox;
      const y = a[1] + (b[1] - a[1]) * t + oy;
      const z = a[2] + (b[2] - a[2]) * t + oz;
      return [x, y, z, x, y, z + 0.6, e === 0 ? 0.95 : 0.62];
    }
    if (p < 0.86) {
      // Inner tetrahedral edges
      const [i0, i1] = edges[Math.floor(rng() * edges.length)];
      const a = tetra[i0];
      const b = tetra[i1];
      const t = rng();
      const [ox, oy, oz] = sphereOffset(rng, 0.032);
      const x = a[0] + (b[0] - a[0]) * t + ox;
      const y = a[1] + (b[1] - a[1]) * t + oy;
      const z = a[2] + (b[2] - a[2]) * t + oz;
      return [x, y, z, x, y, z + 0.45, 0.82];
    }
    // Luminous center hub node
    const [ox, oy, oz] = sphereOffset(rng, 0.14);
    return [ox, oy, oz, ox, oy, oz, 1.0];
  });
};

// 9. Precision Gearbox (meshing spur gears)
const buildGearbox = (count: number) =>
  makeGeometry(count, hashSeed("gearbox"), (rng) => {
    const isBig = rng() < 0.62;
    const cx = isBig ? -0.26 : 0.56;
    const cy = isBig ? -0.08 : 0.22;
    const baseR = isBig ? 0.56 : 0.34;
    const teeth = isBig ? 14 : 9;
    const toothH = 0.09;
    const thickness = 0.18;
    const a = rng() * Math.PI * 2 + (isBig ? 0 : Math.PI / teeth);
    const wave = Math.cos(a * teeth);
    const outerR = baseR + (wave > 0 ? toothH : -toothH * 0.35);
    const innerR = baseR * 0.28;
    const mode = rng();
    if (mode < 0.45) {
      // Outer toothed rim
      const r = outerR * (0.94 + rng() * 0.06);
      const z = (rng() * 2 - 1) * thickness;
      return [cx + Math.cos(a) * r, cy + Math.sin(a) * r, z, Math.cos(a), Math.sin(a), z > 0 ? 0.35 : -0.35, 0.78];
    }
    if (mode < 0.82) {
      // Face plate & spokes
      const r = innerR + Math.sqrt(rng()) * (baseR * 0.88 - innerR);
      const face = rng() < 0.5 ? thickness : -thickness;
      return [cx + Math.cos(a) * r, cy + Math.sin(a) * r, face, Math.cos(a) * 0.12, Math.sin(a) * 0.12, Math.sign(face), 0.52];
    }
    // Hub axle
    const z = (rng() * 2 - 1) * (thickness + 0.08);
    return [cx + Math.cos(a) * innerR, cy + Math.sin(a) * innerR, z, Math.cos(a), Math.sin(a), 0.2, 0.92];
  });

// 10. 3d Orbital Cloud (d_z2 lobe + torus probability density)
const buildOrbital = (count: number) =>
  makeGeometry(count, hashSeed("orbital"), (rng) => {
    const p = rng();
    if (p < 0.58) {
      // Polar lobes
      const sign = rng() < 0.5 ? 1 : -1;
      const theta = rng() * Math.PI * 0.42;
      const phi = rng() * Math.PI * 2;
      const r = (0.3 + 0.72 * Math.pow(Math.cos(theta), 2)) * (0.55 + rng() * 0.45);
      const x = r * Math.sin(theta) * Math.cos(phi);
      const y = sign * r * Math.cos(theta);
      const z = r * Math.sin(theta) * Math.sin(phi);
      return [x, y, z, x, y, z, 0.85];
    }
    // Equatorial donut ring
    const u = rng() * Math.PI * 2;
    const v = rng() * Math.PI * 2;
    const R = 0.56;
    const tube = 0.16 * (0.4 + rng() * 0.6);
    const x = (R + tube * Math.cos(v)) * Math.cos(u);
    const z = (R + tube * Math.cos(v)) * Math.sin(u);
    const y = tube * Math.sin(v);
    return [x, y, z, Math.cos(u) * Math.cos(v), Math.sin(v), Math.sin(u) * Math.cos(v), 0.58];
  });

// 11. Magnetic Dipole Field Lines
const buildDipole = (count: number) =>
  makeGeometry(count, hashSeed("dipole"), (rng) => {
    if (rng() < 0.18) {
      const [ox, oy, oz] = sphereOffset(rng, 0.22);
      return [ox, oy, oz, ox, oy, oz, 0.95];
    }
    const lineIdx = Math.floor(rng() * 10);
    const phi = (lineIdx / 10) * Math.PI * 2;
    const shellL = lineIdx % 2 === 0 ? 1.05 : 0.76;
    const theta = 0.22 + rng() * (Math.PI - 0.44);
    const s = Math.sin(theta);
    const r = shellL * s * s;
    const x = r * s * Math.cos(phi);
    const y = r * Math.cos(theta);
    const z = r * s * Math.sin(phi);
    const [ox, oy, oz] = sphereOffset(rng, 0.015);
    return [x + ox, y + oy, z + oz, x, y * 0.5, z, 0.42 + 0.55 * s];
  });

// 12. Crystal Lattice (BCC unit cell cluster)
const buildLattice = (count: number) => {
  const atoms: Array<[number, number, number]> = [];
  for (let ix = -1; ix <= 1; ix++) {
    for (let iy = -1; iy <= 1; iy++) {
      for (let iz = -1; iz <= 1; iz++) {
        if ((Math.abs(ix) + Math.abs(iy) + Math.abs(iz)) % 2 === 0 || (ix === 0 && iy === 0 && iz === 0)) {
          atoms.push([ix * 0.56, iy * 0.56, iz * 0.56]);
        }
      }
    }
  }
  const bonds: Array<[number, number]> = [];
  for (let i = 0; i < atoms.length; i++) {
    for (let j = i + 1; j < atoms.length; j++) {
      const d = Math.hypot(
        atoms[i][0] - atoms[j][0],
        atoms[i][1] - atoms[j][1],
        atoms[i][2] - atoms[j][2]
      );
      if (d < 0.85) bonds.push([i, j]);
    }
  }
  return makeGeometry(count, hashSeed("lattice"), (rng) => {
    if (rng() < 0.52) {
      const atom = atoms[Math.floor(rng() * atoms.length)];
      const [ox, oy, oz] = sphereOffset(rng, 0.1);
      return [atom[0] + ox, atom[1] + oy, atom[2] + oz, ox, oy, oz, 0.92];
    }
    const [i0, i1] = bonds[Math.floor(rng() * bonds.length)];
    const a = atoms[i0];
    const b = atoms[i1];
    const t = rng();
    const x = a[0] + (b[0] - a[0]) * t;
    const y = a[1] + (b[1] - a[1]) * t;
    const z = a[2] + (b[2] - a[2]) * t;
    return [x, y, z, x, y, z + 0.5, 0.4];
  });
};

// 13. Attention Torus Knot (Transformer multi-head routing)
const buildAttention = (count: number) =>
  makeGeometry(count, hashSeed("attention"), (rng) => {
    const t = rng() * Math.PI * 2;
    const p = 3;
    const q = 5;
    const r = 0.55 + 0.25 * Math.cos(q * t);
    const cx = r * Math.cos(p * t);
    const cy = r * Math.sin(p * t);
    const cz = 0.34 * Math.sin(q * t);
    const [ox, oy, oz] = sphereOffset(rng, 0.065);
    return [cx + ox, cy + oy, cz + oz, cx, cy, cz + 0.3, 0.45 + 0.5 * Math.sin(q * t) * 0.5 + 0.25];
  });

// 14. Optimization Loss Landscape (Saddle Manifold)
const buildSaddle = (count: number) =>
  makeGeometry(count, hashSeed("saddle"), (rng) => {
    const x = rng() * 2 - 1;
    const z = rng() * 2 - 1;
    const y = (x * x - z * z) * 0.52 + Math.exp(-(x * x + z * z) * 2.2) * 0.24 - 0.06;
    const dx = x * 1.04;
    const dz = -z * 1.04;
    return [x * 0.95, y, z * 0.95, -dx, 1, -dz, clamp(0.32 + (y + 0.55) * 0.72, 0.15, 1)];
  });

// 15. C60 Fullerene (Geodesic Buckyball shell)
const buildFullerene = (count: number) => {
  const phi = (1 + Math.sqrt(5)) / 2;
  const dirs: Array<[number, number, number]> = [
    [0, 1, phi], [0, -1, phi], [0, 1, -phi], [0, -1, -phi],
    [1, phi, 0], [-1, phi, 0], [1, -phi, 0], [-1, -phi, 0],
    [phi, 0, 1], [-phi, 0, 1], [phi, 0, -1], [-phi, 0, -1],
  ];
  const normDirs = dirs.map((d) => safeNorm(d[0], d[1], d[2]));
  return makeGeometry(count, hashSeed("fullerene"), (rng) => {
    const v = normDirs[Math.floor(rng() * normDirs.length)];
    // Pentagon rings around icosahedral vertices
    const u = rng() * Math.PI * 2;
    const ringR = rng() < 0.7 ? 0.36 : 0.08;
    const [tx, ty, tz] = Math.abs(v[1]) < 0.9 ? safeNorm(-v[2], 0, v[0]) : safeNorm(1, 0, 0);
    const bx = v[1] * tz - v[2] * ty;
    const by = v[2] * tx - v[0] * tz;
    const bz = v[0] * ty - v[1] * tx;
    const px = v[0] + (tx * Math.cos(u) + bx * Math.sin(u)) * ringR;
    const py = v[1] + (ty * Math.cos(u) + by * Math.sin(u)) * ringR;
    const pz = v[2] + (tz * Math.cos(u) + bz * Math.sin(u)) * ringR;
    const [nx, ny, nz] = safeNorm(px, py, pz);
    return [nx * 0.92, ny * 0.92, nz * 0.92, nx, ny, nz, ringR < 0.15 ? 1.0 : 0.62];
  });
};

// 16. Spectral Manifold (Bimodal Gaussian Mixture Density)
const buildGaussian = (count: number) =>
  makeGeometry(count, hashSeed("gaussian"), (rng) => {
    const x = rng() * 2 - 1;
    const z = rng() * 2 - 1;
    const g1 = Math.exp(-((x + 0.36) ** 2 + (z + 0.18) ** 2) * 5.2);
    const g2 = 0.76 * Math.exp(-((x - 0.38) ** 2 + (z - 0.22) ** 2) * 4.4);
    const y = (g1 + g2) * 1.1 - 0.38;
    const gridLine = Math.abs(((x + 1) * 5) % 1 - 0.5) > 0.44 || Math.abs(((z + 1) * 5) % 1 - 0.5) > 0.44;
    return [x * 0.98, y, z * 0.98, -x * 0.4, 1, -z * 0.4, gridLine ? 0.95 : clamp(0.28 + (g1 + g2) * 0.72, 0.2, 0.96)];
  });

export const SPECIMEN_SHAPES: readonly SpecimenMeta[] = [
  { id: "tetra_hub", name: "Tetrahedral Gate", fieldLabel: "OpenResearchStudio Core", domainPacks: ["general", "computer-science-ai", "mathematics"], view: [0.22, 0.12, 1.0], turn: 0.26, build: buildTetraHub },
  { id: "dna", name: "DNA Double Helix", fieldLabel: "Biomedical & Genetics", domainPacks: ["biomedical-engineering", "life-sciences", "biology"], view: [0.4, 0.18, 0.96], turn: 0.38, build: buildDna },
  { id: "neuron", name: "Cortical Neuron", fieldLabel: "Neuroscience & AI", domainPacks: ["biomedical-engineering", "neuroscience", "psychology"], view: [0.25, 0.14, 1.0], turn: 0.22, build: buildNeuron },
  { id: "eeg_wave", name: "Neural Wavefield", fieldLabel: "Electrophysiology & Signals", domainPacks: ["biomedical-engineering", "neuroscience", "signal-processing"], view: [0.35, 0.52, 1.02], turn: 0.24, build: buildEegWave },
  { id: "rna_hairpin", name: "RNA Stem-Loop", fieldLabel: "Molecular Biology", domainPacks: ["biomedical-engineering", "chemistry", "biology"], view: [0.3, 0.16, 0.98], turn: 0.32, build: buildRnaHairpin },
  { id: "attention", name: "Attention Torus Knot", fieldLabel: "CS & Machine Learning", domainPacks: ["computer-science-ai", "data-science"], view: [0.3, 0.28, 0.96], turn: 0.34, build: buildAttention },
  { id: "saddle", name: "Loss Landscape", fieldLabel: "Optimization & Theory", domainPacks: ["computer-science-ai", "mathematics", "economics"], view: [0.55, 0.5, 1.0], turn: 0.22, build: buildSaddle },
  { id: "klein", name: "Klein Bottle", fieldLabel: "Topology & Geometry", domainPacks: ["mathematics", "physics-and-engineering"], view: [0.4, 0.35, 0.96], turn: 0.28, build: buildKlein },
  { id: "lorenz", name: "Lorenz Attractor", fieldLabel: "Chaos & Dynamics", domainPacks: ["mathematics", "physics-and-engineering", "climate-earth"], view: [0.35, 0.2, 0.98], turn: 0.3, build: buildLorenz },
  { id: "mobius", name: "Möbius Strip", fieldLabel: "Pure Mathematics", domainPacks: ["mathematics", "computer-science-ai"], view: [0.2, 0.5, 0.98], turn: 0.28, build: buildMobius },
  { id: "gearbox", name: "Precision Gearbox", fieldLabel: "Mechanical Engineering", domainPacks: ["physics-and-engineering", "mechanical-engineering", "robotics"], view: [0.22, 0.24, 1.0], turn: 0.3, build: buildGearbox },
  { id: "orbital", name: "3d Orbital Cloud", fieldLabel: "Quantum Physics", domainPacks: ["physics-and-engineering", "chemistry", "materials-science"], view: [0.3, 0.24, 0.98], turn: 0.34, build: buildOrbital },
  { id: "dipole", name: "Magnetic Dipole", fieldLabel: "Electromagnetism & Astro", domainPacks: ["physics-and-engineering", "astronomy-astrophysics"], view: [0.2, 0.28, 0.98], turn: 0.28, build: buildDipole },
  { id: "lattice", name: "BCC Crystal Lattice", fieldLabel: "Materials Science", domainPacks: ["materials-science", "chemistry", "physics-and-engineering"], view: [0.48, 0.42, 0.96], turn: 0.26, build: buildLattice },
  { id: "fullerene", name: "C60 Fullerene", fieldLabel: "Chemistry & Nanomaterials", domainPacks: ["chemistry", "materials-science", "biomedical-engineering"], view: [0.3, 0.22, 0.96], turn: 0.28, build: buildFullerene },
  { id: "gaussian", name: "Spectral Manifold", fieldLabel: "Statistics & Inference", domainPacks: ["general", "statistics", "social-sciences"], view: [0.55, 0.52, 1.02], turn: 0.22, build: buildGaussian },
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
