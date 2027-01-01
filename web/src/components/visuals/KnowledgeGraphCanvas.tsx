import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  Focus,
  Maximize2,
  Minus,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tag } from "@/components/ui/status";
import { QuickFeedbackBar, type UiFeedbackSurface } from "@/features/feedback";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

export type KnowledgeGraphNodeKind =
  | "file"
  | "gate"
  | "memory"
  | "dataset"
  | "paper"
  | "run"
  | "project"
  | "tag";

export interface KnowledgeGraphNode {
  id: string;
  kind: KnowledgeGraphNodeKind;
  label: string;
  subtitle?: string;
  group?: string;
  href?: string;
  meta?: Record<string, unknown>;
}

export interface KnowledgeGraphEdge {
  id: string;
  source: string;
  target: string;
  relation: string;
  weight?: number;
}

export interface KnowledgeGraphCanvasProps {
  nodes: KnowledgeGraphNode[];
  edges: KnowledgeGraphEdge[];
  initialSelectedId?: string | null;
  activeLabel?: string;
  emptyMessage?: string;
  activateLabel?: (node: KnowledgeGraphNode) => string;
  onActivateNode?: (node: KnowledgeGraphNode) => void;
  className?: string;
  testId?: string;
  feedbackSurface?: UiFeedbackSurface;
}

interface SimNode extends KnowledgeGraphNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  degree: number;
  radius: number;
}

interface PhysicsParams {
  repelStrength: number;
  linkDistance: number;
  centerForce: number;
}

const DEFAULT_PHYSICS: PhysicsParams = {
  repelStrength: 4200,
  linkDistance: 106,
  centerForce: 0.018,
};

const KIND_META: Record<
  KnowledgeGraphNodeKind,
  { label: string; darkColor: string; lightColor: string }
> = {
  file: { label: "Files", darkColor: "#60a5fa", lightColor: "#2563eb" },
  gate: { label: "Gates", darkColor: "#34d399", lightColor: "#059669" },
  memory: { label: "Memory", darkColor: "#c084fc", lightColor: "#7c3aed" },
  dataset: { label: "Datasets", darkColor: "#fbbf24", lightColor: "#d97706" },
  paper: { label: "Papers", darkColor: "#22d3ee", lightColor: "#0891b2" },
  run: { label: "Runs", darkColor: "#fb7185", lightColor: "#e11d48" },
  project: { label: "Hubs", darkColor: "#818cf8", lightColor: "#4f46e5" },
  tag: { label: "Tags", darkColor: "#94a3b8", lightColor: "#475569" },
};

const KIND_ORDER: KnowledgeGraphNodeKind[] = [
  "gate",
  "project",
  "memory",
  "file",
  "paper",
  "dataset",
  "run",
  "tag",
];

function hashStr(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function truncateText(text: string, maxLen: number): string {
  const clean = (text || "").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function nodeColor(kind: KnowledgeGraphNodeKind, isDark: boolean): string {
  const meta = KIND_META[kind] ?? KIND_META.file;
  return isDark ? meta.darkColor : meta.lightColor;
}

function buildInitialSimNodes(
  rawNodes: KnowledgeGraphNode[],
  rawEdges: KnowledgeGraphEdge[]
): SimNode[] {
  const degreeMap = new Map<string, number>();
  for (const n of rawNodes) degreeMap.set(n.id, 0);
  for (const e of rawEdges) {
    if (degreeMap.has(e.source) && degreeMap.has(e.target)) {
      degreeMap.set(e.source, (degreeMap.get(e.source) ?? 0) + 1);
      degreeMap.set(e.target, (degreeMap.get(e.target) ?? 0) + 1);
    }
  }

  const groups = Array.from(new Set(rawNodes.map((n) => n.group || n.kind))).sort();
  const groupAngle = new Map<string, number>();
  groups.forEach((g, idx) => {
    groupAngle.set(g, (idx / Math.max(1, groups.length)) * Math.PI * 2);
  });

  return rawNodes.map((n) => {
    const h = hashStr(n.id);
    const deg = degreeMap.get(n.id) ?? 0;
    const baseAngle = groupAngle.get(n.group || n.kind) ?? 0;
    const jitterA = ((h & 0xff) / 255 - 0.5) * 0.95;
    const ringR =
      deg === 0
        ? 300 + ((h >> 8) & 0x7f) * 1.15
        : n.kind === "project" || n.kind === "gate"
          ? 70 + ((h >> 8) & 0x3f) * 1.1
          : 145 + ((h >> 8) & 0xff) * 0.65;
    const radius = Math.min(
      14,
      (n.kind === "project" ? 9.5 : n.kind === "gate" ? 8 : n.kind === "tag" ? 5 : 5.8) +
        Math.sqrt(deg) * 1.5
    );
    return {
      ...n,
      x: Math.cos(baseAngle + jitterA) * ringR,
      y: Math.sin(baseAngle + jitterA) * ringR,
      vx: 0,
      vy: 0,
      degree: deg,
      radius,
    };
  });
}

function stepPhysicsTick(
  simNodes: SimNode[],
  edgePairs: Array<{ a: SimNode; b: SimNode; w: number }>,
  params: PhysicsParams,
  alpha: number,
  pinnedId: string | null,
  damping = 0.78
): number {
  const nCount = simNodes.length;
  if (nCount === 0) return 0;

  const repel = params.repelStrength;
  const targetLenBase = params.linkDistance;
  const centerK = params.centerForce;
  const orphanTargetR = Math.max(270, 210 + Math.sqrt(nCount) * 16);

  // Center pull for connected core; soft outer halo ring for orphans
  for (let i = 0; i < nCount; i++) {
    const a = simNodes[i];
    if (a.id === pinnedId) {
      a.vx = 0;
      a.vy = 0;
      continue;
    }
    if (a.degree > 0) {
      a.vx -= a.x * centerK;
      a.vy -= a.y * centerK;
    } else {
      const dist = Math.hypot(a.x, a.y) || 1;
      const radialDelta = dist - orphanTargetR;
      const pull = radialDelta * 0.015;
      a.vx -= (a.x / dist) * pull;
      a.vy -= (a.y / dist) * pull;
    }
  }

  // Pairwise repulsion + collision cushion
  for (let i = 0; i < nCount; i++) {
    const a = simNodes[i];
    for (let j = i + 1; j < nCount; j++) {
      const b = simNodes[j];
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      let d2 = dx * dx + dy * dy;
      if (d2 < 16) {
        dx = ((i + j) % 2 === 0 ? 1 : -1) * 4;
        dy = ((i - j) % 3 === 0 ? 1 : -1) * 4;
        d2 = 32;
      }
      if (d2 > 280000) continue;
      const d = Math.sqrt(d2);
      const minDist = a.radius + b.radius + 16;
      const collide = d < minDist ? (minDist - d) * 0.42 : 0;
      const force = (repel / d2) * Math.max(0.28, alpha) + collide;
      const fx = (dx / d) * force;
      const fy = (dy / d) * force;
      if (a.id !== pinnedId) {
        a.vx -= fx;
        a.vy -= fy;
      }
      if (b.id !== pinnedId) {
        b.vx += fx;
        b.vy += fy;
      }
    }
  }

  // Elastic Hookean springs along semantic edges
  for (let i = 0; i < edgePairs.length; i++) {
    const { a, b, w } = edgePairs[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const d = Math.hypot(dx, dy) || 1;
    const targetLen = targetLenBase + (a.radius + b.radius) * 1.45;
    const stiffness = 0.088 * Math.min(1.6, w);
    const pull = (d - targetLen) * stiffness;
    const fx = (dx / d) * pull;
    const fy = (dy / d) * pull;
    if (a.id !== pinnedId) {
      a.vx += fx;
      a.vy += fy;
    }
    if (b.id !== pinnedId) {
      b.vx -= fx;
      b.vy -= fy;
    }
  }

  // Integrate velocity with smooth elastic damping
  let maxSpeed = 0;
  const maxStep = 26;
  for (let i = 0; i < nCount; i++) {
    const n = simNodes[i];
    if (n.id === pinnedId) continue;
    n.vx *= damping;
    n.vy *= damping;
    const spd = Math.hypot(n.vx, n.vy);
    if (spd > maxStep) {
      n.vx = (n.vx / spd) * maxStep;
      n.vy = (n.vy / spd) * maxStep;
    }
    n.x += n.vx;
    n.y += n.vy;
    const finalSpd = Math.hypot(n.vx, n.vy);
    if (finalSpd > maxSpeed) maxSpeed = finalSpd;
  }

  return maxSpeed;
}

function quadPoint(
  x0: number,
  y0: number,
  cx: number,
  cy: number,
  x1: number,
  y1: number,
  t: number
): [number, number] {
  const mt = 1 - t;
  return [
    mt * mt * x0 + 2 * mt * t * cx + t * t * x1,
    mt * mt * y0 + 2 * mt * t * cy + t * t * y1,
  ];
}

function curveControlPoint(
  a: { id: string; x: number; y: number },
  b: { id: string; x: number; y: number }
): [number, number] {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d = Math.hypot(dx, dy) || 1;
  const sign = (hashStr(a.id + b.id) & 1) === 0 ? 1 : -1;
  const offset = Math.min(18, d * 0.085) * sign;
  return [mx + (-dy / d) * offset, my + (dx / d) * offset];
}

/**
 * Obsidian-style living, elastic force-directed HTML5 Canvas knowledge graph.
 * Dragging any node stretches connected neighbors like elastic springs and
 * snaps back smoothly into equilibrium on release. Auto-sleeps at rest (0% idle CPU).
 */
export function KnowledgeGraphCanvas({
  nodes: rawNodes,
  edges: rawEdges,
  initialSelectedId = null,
  activeLabel,
  emptyMessage = "No connected items yet.",
  activateLabel,
  onActivateNode,
  className,
  testId = "knowledge-graph",
  feedbackSurface,
}: KnowledgeGraphCanvasProps) {
  const { theme } = useTheme();
  const isDark = theme === "dark";

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const simNodesRef = useRef<SimNode[]>([]);
  const edgePairsRef = useRef<Array<{ a: SimNode; b: SimNode; w: number; id: string; relation: string }>>([]);
  const camRef = useRef<{ x: number; y: number; zoom: number }>({ x: 0, y: 0, zoom: 1 });
  const camTargetRef = useRef<{ x: number; y: number; zoom: number } | null>(null);
  const alphaRef = useRef<number>(0);
  const pulsePhaseRef = useRef<number>(0);
  const rafRef = useRef<number>(0);
  const lastFrameRef = useRef<number>(0);
  const reducedMotionRef = useRef<boolean>(false);
  const pinnedNodeRef = useRef<string | null>(null);
  const dragRef = useRef<
    | { kind: "pan"; startX: number; startY: number; camX: number; camY: number; moved: boolean }
    | { kind: "node"; nodeId: string; moved: boolean }
    | null
  >(null);

  const [search, setSearch] = useState("");
  const [hiddenKinds, setHiddenKinds] = useState<Set<KnowledgeGraphNodeKind>>(new Set());
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [userFocused, setUserFocused] = useState(false);
  const [oneHopFocus, setOneHopFocus] = useState(false);
  const [showOrphans, setShowOrphans] = useState(true);
  const [showArrows, setShowArrows] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [physics, setPhysics] = useState<PhysicsParams>(DEFAULT_PHYSICS);
  const physicsRef = useRef<PhysicsParams>(DEFAULT_PHYSICS);
  physicsRef.current = physics;

  const [layoutVersion, setLayoutVersion] = useState(0);

  useEffect(() => {
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      reducedMotionRef.current = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    }
  }, []);

  const kindCounts = useMemo(() => {
    const map = new Map<KnowledgeGraphNodeKind, number>();
    for (const n of rawNodes) map.set(n.kind, (map.get(n.kind) ?? 0) + 1);
    return map;
  }, [rawNodes]);

  const degreeById = useMemo(() => {
    const map = new Map<string, number>();
    for (const n of rawNodes) map.set(n.id, 0);
    for (const e of rawEdges) {
      if (map.has(e.source) && map.has(e.target)) {
        map.set(e.source, (map.get(e.source) ?? 0) + 1);
        map.set(e.target, (map.get(e.target) ?? 0) + 1);
      }
    }
    return map;
  }, [rawNodes, rawEdges]);

  const orphanCount = useMemo(
    () => rawNodes.filter((n) => (degreeById.get(n.id) ?? 0) === 0).length,
    [rawNodes, degreeById]
  );

  const presentKinds = useMemo(
    () => KIND_ORDER.filter((k) => (kindCounts.get(k) ?? 0) > 0),
    [kindCounts]
  );

  const { visibleNodes, visibleEdges, neighborsById } = useMemo(() => {
    const q = search.trim().toLowerCase();
    const baseVisible = rawNodes.filter((n) => {
      if (hiddenKinds.has(n.kind)) return false;
      if (!showOrphans && (degreeById.get(n.id) ?? 0) === 0) return false;
      if (!q) return true;
      return (
        n.label.toLowerCase().includes(q) ||
        (n.subtitle ?? "").toLowerCase().includes(q) ||
        (n.group ?? "").toLowerCase().includes(q)
      );
    });
    const baseIds = new Set(baseVisible.map((n) => n.id));
    const baseEdges = rawEdges.filter((e) => baseIds.has(e.source) && baseIds.has(e.target));

    const nbrs = new Map<string, Set<string>>();
    for (const n of baseVisible) nbrs.set(n.id, new Set());
    for (const e of baseEdges) {
      nbrs.get(e.source)?.add(e.target);
      nbrs.get(e.target)?.add(e.source);
    }

    if (oneHopFocus && selectedId && baseIds.has(selectedId)) {
      const keep = new Set<string>([selectedId, ...(nbrs.get(selectedId) ?? [])]);
      return {
        visibleNodes: baseVisible.filter((n) => keep.has(n.id)),
        visibleEdges: baseEdges.filter((e) => keep.has(e.source) && keep.has(e.target)),
        neighborsById: nbrs,
      };
    }

    return { visibleNodes: baseVisible, visibleEdges: baseEdges, neighborsById: nbrs };
  }, [rawNodes, rawEdges, hiddenKinds, showOrphans, degreeById, search, oneHopFocus, selectedId]);

  // Keep refs for animation loop without tearing down rAF
  const renderStateRef = useRef({
    isDark,
    visibleNodes,
    visibleEdges,
    hoveredId,
    selectedId,
    userFocused,
    neighborsById,
    showArrows,
  });
  renderStateRef.current = {
    isDark,
    visibleNodes,
    visibleEdges,
    hoveredId,
    selectedId,
    userFocused,
    neighborsById,
    showArrows,
  };

  useEffect(() => {
    const deg = (id: string) => degreeById.get(id) ?? 0;
    if (selectedId && rawNodes.some((n) => n.id === selectedId)) {
      if (userFocused || deg(selectedId) > 0) return;
    }
    if (initialSelectedId && rawNodes.some((n) => n.id === initialSelectedId) && deg(initialSelectedId) > 0) {
      setSelectedId(initialSelectedId);
      return;
    }
    const best = [...rawNodes].sort((a, b) => deg(b.id) - deg(a.id))[0];
    setSelectedId(best?.id ?? null);
  }, [rawNodes, degreeById, initialSelectedId, selectedId, userFocused]);

  const rebuildSimulation = useCallback(() => {
    const built = buildInitialSimNodes(rawNodes, rawEdges);
    const byId = new Map<string, SimNode>();
    for (const n of built) byId.set(n.id, n);
    const pairs = rawEdges
      .map((e) => {
        const a = byId.get(e.source);
        const b = byId.get(e.target);
        return a && b ? { a, b, w: e.weight ?? 1, id: e.id, relation: e.relation } : null;
      })
      .filter((x): x is { a: SimNode; b: SimNode; w: number; id: string; relation: string } => Boolean(x));

    // Synchronously pre-warm ~110 ticks so frame 0 is immediately settled & organic
    const warmTicks = built.length > 140 ? 75 : 110;
    for (let i = 0; i < warmTicks; i++) {
      const a = 1 - i / (warmTicks + 10);
      stepPhysicsTick(built, pairs, physicsRef.current, a, null, 0.74);
    }
    for (const n of built) {
      n.vx = 0;
      n.vy = 0;
    }
    simNodesRef.current = built;
    edgePairsRef.current = pairs;
    alphaRef.current = 0;
    setLayoutVersion((v) => v + 1);
  }, [rawNodes, rawEdges]);

  useEffect(() => {
    rebuildSimulation();
  }, [rebuildSimulation]);

  const drawGraph = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext("2d");
    } catch {
      return;
    }
    if (!ctx) return;

    const st = renderStateRef.current;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(240, Math.round(rect.width || 720));
    const h = Math.max(220, Math.round(rect.height || 480));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Subtle Obsidian radial vignette & dot matrix
    const bgGrad = ctx.createRadialGradient(w * 0.5, h * 0.5, 40, w * 0.5, h * 0.5, Math.max(w, h) * 0.65);
    if (st.isDark) {
      bgGrad.addColorStop(0, "rgba(30,41,59,0.22)");
      bgGrad.addColorStop(1, "rgba(2,6,23,0.32)");
    } else {
      bgGrad.addColorStop(0, "rgba(248,250,252,0.18)");
      bgGrad.addColorStop(1, "rgba(226,232,240,0.28)");
    }
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = st.isDark ? "rgba(148,163,184,0.08)" : "rgba(15,23,42,0.055)";
    const gridGap = 30;
    for (let gx = (w / 2) % gridGap; gx < w; gx += gridGap) {
      for (let gy = (h / 2) % gridGap; gy < h; gy += gridGap) {
        ctx.fillRect(gx, gy, 1.15, 1.15);
      }
    }

    const cam = camRef.current;
    const visIds = new Set(st.visibleNodes.map((n) => n.id));
    const simById = new Map<string, SimNode>();
    for (const n of simNodesRef.current) {
      if (visIds.has(n.id)) simById.set(n.id, n);
    }

    const candidate =
      st.hoveredId && simById.has(st.hoveredId)
        ? st.hoveredId
        : st.userFocused && st.selectedId && simById.has(st.selectedId)
          ? st.selectedId
          : null;
    const focusNbrs = candidate ? st.neighborsById.get(candidate) ?? new Set<string>() : null;
    const focusId = candidate && (focusNbrs?.size ?? 0) > 0 ? candidate : null;

    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);

    // 1. Curved organic Bezier edges + optional arrowheads + living pulse dot
    const pulseT = pulsePhaseRef.current % 1;
    for (const e of st.visibleEdges) {
      const a = simById.get(e.source);
      const b = simById.get(e.target);
      if (!a || !b) continue;

      const touchesFocus = Boolean(focusId && (e.source === focusId || e.target === focusId));
      const dimmed = Boolean(focusId && !touchesFocus);
      const [cx, cy] = curveControlPoint(a, b);
      const focusColor = touchesFocus
        ? nodeColor(a.id === focusId ? a.kind : b.kind, st.isDark)
        : "";

      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo(cx, cy, b.x, b.y);
      if (touchesFocus) {
        ctx.strokeStyle = focusColor;
        ctx.globalAlpha = st.isDark ? 0.82 : 0.72;
        ctx.lineWidth = Math.max(1.25, 1.85 / Math.sqrt(cam.zoom));
      } else {
        ctx.strokeStyle = st.isDark ? "#94a3b8" : "#64748b";
        ctx.globalAlpha = dimmed ? 0.065 : st.isDark ? 0.28 : 0.24;
        ctx.lineWidth = Math.max(0.7, 0.95 / Math.sqrt(cam.zoom));
      }
      ctx.stroke();
      ctx.globalAlpha = 1;

      // Directional arrowhead near target node rim
      if ((st.showArrows || touchesFocus) && !dimmed) {
        const d = Math.hypot(b.x - cx, b.y - cy) || 1;
        const tipOffset = b.radius + 3;
        const tx = b.x - ((b.x - cx) / d) * tipOffset;
        const ty = b.y - ((b.y - cy) / d) * tipOffset;
        const angle = Math.atan2(b.y - cy, b.x - cx);
        const headLen = Math.max(5.5, 7 / Math.sqrt(cam.zoom));
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(tx - headLen * Math.cos(angle - 0.42), ty - headLen * Math.sin(angle - 0.42));
        ctx.lineTo(tx - headLen * Math.cos(angle + 0.42), ty - headLen * Math.sin(angle + 0.42));
        ctx.closePath();
        ctx.fillStyle = touchesFocus ? focusColor : st.isDark ? "rgba(148,163,184,0.55)" : "rgba(71,85,105,0.5)";
        ctx.fill();
      }

      // Subtle living pulse traveling along spotlighted edges
      if (touchesFocus && !reducedMotionRef.current) {
        const forward = e.source === focusId;
        const tPos = forward ? pulseT : 1 - pulseT;
        const [px, py] = quadPoint(a.x, a.y, cx, cy, b.x, b.y, tPos);
        ctx.beginPath();
        ctx.arc(px, py, Math.max(2.1, 2.7 / Math.sqrt(cam.zoom)), 0, Math.PI * 2);
        ctx.fillStyle = st.isDark ? "#f8fafc" : focusColor;
        ctx.globalAlpha = 0.85;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    }

    // 2. Luminous nodes (glow aura + core + specular rim)
    const drawOrder = Array.from(simById.values()).sort((a, b) => {
      const fa = a.id === focusId ? 3 : a.id === st.selectedId ? 2 : focusNbrs?.has(a.id) ? 1 : 0;
      const fb = b.id === focusId ? 3 : b.id === st.selectedId ? 2 : focusNbrs?.has(b.id) ? 1 : 0;
      return fa - fb || a.degree - b.degree;
    });

    for (const n of drawOrder) {
      const isFocus = n.id === focusId;
      const isHovered = n.id === st.hoveredId;
      const isSelected = n.id === st.selectedId;
      const isNbr = Boolean(focusNbrs?.has(n.id));
      const dimmed = Boolean(focusId && !isFocus && !isNbr);
      const col = nodeColor(n.kind, st.isDark);
      const renderR = n.radius * (isHovered ? 1.24 : isFocus || isSelected ? 1.14 : 1);

      // Soft ambient glow halo on hubs, gates, high-degree, hovered, or selected nodes
      if (!dimmed && (isFocus || isHovered || isSelected || n.kind === "project" || n.kind === "gate" || n.degree >= 4)) {
        const glowR = renderR * (isFocus || isHovered ? 3.1 : 2.35);
        const grad = ctx.createRadialGradient(n.x, n.y, renderR * 0.4, n.x, n.y, glowR);
        grad.addColorStop(0, `${col}${st.isDark ? "55" : "38"}`);
        grad.addColorStop(1, `${col}00`);
        ctx.beginPath();
        ctx.arc(n.x, n.y, glowR, 0, Math.PI * 2);
        ctx.fillStyle = grad;
        ctx.fill();
      }

      // Selection / hover ring
      if (isFocus || isHovered || isSelected) {
        ctx.beginPath();
        ctx.arc(n.x, n.y, renderR + 4.5, 0, Math.PI * 2);
        ctx.strokeStyle = col;
        ctx.globalAlpha = 0.85;
        ctx.lineWidth = 1.6 / Math.sqrt(cam.zoom);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      // Open comment amber warning ring for files
      const openComments = Number(n.meta?.open_comments ?? 0);
      if (openComments > 0 && !isFocus && !isHovered) {
        ctx.beginPath();
        ctx.arc(n.x, n.y, renderR + 2.8, 0, Math.PI * 2);
        ctx.strokeStyle = "#f59e0b";
        ctx.lineWidth = 1.35 / Math.sqrt(cam.zoom);
        ctx.stroke();
      }

      // Core celestial node body
      ctx.beginPath();
      ctx.arc(n.x, n.y, renderR, 0, Math.PI * 2);
      ctx.globalAlpha = dimmed ? 0.22 : n.degree === 0 ? 0.72 : 0.98;
      ctx.fillStyle = col;
      ctx.fill();
      ctx.strokeStyle = st.isDark ? "rgba(15,23,42,0.9)" : "rgba(255,255,255,0.95)";
      ctx.lineWidth = 1.25 / Math.sqrt(cam.zoom);
      ctx.stroke();
      ctx.globalAlpha = 1;

      // 3. Obsidian haloed typography (hide dimmed ghost labels & prevent resting zoom clutter)
      const showLabel =
        !dimmed &&
        (isFocus ||
          isHovered ||
          isSelected ||
          isNbr ||
          n.kind === "project" ||
          (n.kind === "gate" && !focusId) ||
          cam.zoom >= 1.9);

      if (showLabel) {
        const fontSize = Math.max(
          9.5,
          Math.min(12.5, (isFocus || isHovered ? 12 : 10.2) / Math.pow(cam.zoom, 0.35))
        );
        ctx.font = `${isFocus || isHovered || n.kind === "project" ? "600" : "500"} ${fontSize}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
        const text = truncateText(n.label, isFocus || isHovered ? 34 : 18);
        const lx = n.x;
        const ly = n.y + renderR + fontSize + 3.5;

        if (isFocus || isHovered) {
          const tw = ctx.measureText(text).width;
          ctx.fillStyle = st.isDark ? "rgba(15,23,42,0.88)" : "rgba(255,255,255,0.94)";
          ctx.strokeStyle = `${col}99`;
          ctx.lineWidth = 1 / Math.sqrt(cam.zoom);
          const rx = lx - tw / 2 - 6;
          const ry = ly - fontSize - 1.5;
          const rw = tw + 12;
          const rh = fontSize + 6;
          ctx.beginPath();
          ctx.roundRect(rx, ry, rw, rh, 6);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = st.isDark ? "#f8fafc" : "#0f172a";
          ctx.textAlign = "center";
          ctx.textBaseline = "alphabetic";
          ctx.fillText(text, lx, ly);
        } else {
          ctx.globalAlpha = dimmed ? 0.18 : 0.88;
          ctx.textAlign = "center";
          ctx.textBaseline = "alphabetic";
          ctx.lineJoin = "round";
          ctx.lineWidth = 3.4 / Math.sqrt(cam.zoom);
          ctx.strokeStyle = st.isDark ? "rgba(2,6,23,0.85)" : "rgba(255,255,255,0.92)";
          ctx.strokeText(text, lx, ly);
          ctx.fillStyle = st.isDark ? "#cbd5e1" : "#1e293b";
          ctx.fillText(text, lx, ly);
          ctx.globalAlpha = 1;
        }
      }
    }

    ctx.restore();
  }, []);

  // Unified auto-sleeping animation loop (elastic physics + smooth camera glide + spotlight pulse)
  const ensureLoop = useCallback(() => {
    if (reducedMotionRef.current) {
      drawGraph();
      return;
    }
    if (rafRef.current) return;
    lastFrameRef.current = performance.now();

    const loop = (now: number) => {
      rafRef.current = 0;
      const dt = Math.min(0.05, Math.max(0.008, (now - lastFrameRef.current) / 1000));
      lastFrameRef.current = now;

      let keepRunning = false;

      // 1. Elastic spring-damper physics step
      const pinned = pinnedNodeRef.current;
      if (pinned || alphaRef.current > 0.004) {
        const effAlpha = pinned ? Math.max(alphaRef.current, 0.55) : alphaRef.current;
        const maxSpd = stepPhysicsTick(
          simNodesRef.current,
          edgePairsRef.current,
          physicsRef.current,
          effAlpha,
          pinned,
          pinned ? 0.72 : 0.8
        );
        if (!pinned) {
          alphaRef.current *= Math.pow(0.28, dt);
          if (alphaRef.current < 0.004 && maxSpd < 0.04) {
            alphaRef.current = 0;
          } else {
            keepRunning = true;
          }
        } else {
          keepRunning = true;
        }
      }

      // 2. Smooth camera glide when clicking connections in Inspector
      const target = camTargetRef.current;
      if (target) {
        const cam = camRef.current;
        const ease = 1 - Math.pow(0.001, dt);
        cam.x += (target.x - cam.x) * ease;
        cam.y += (target.y - cam.y) * ease;
        cam.zoom += (target.zoom - cam.zoom) * ease;
        if (
          Math.abs(target.x - cam.x) < 0.4 &&
          Math.abs(target.y - cam.y) < 0.4 &&
          Math.abs(target.zoom - cam.zoom) < 0.004
        ) {
          camRef.current = { ...target };
          camTargetRef.current = null;
        } else {
          keepRunning = true;
        }
      }

      // 3. Living pulse along spotlighted edges while hovering / explicitly focusing
      const st = renderStateRef.current;
      if (st.hoveredId || (st.userFocused && st.selectedId)) {
        pulsePhaseRef.current = (pulsePhaseRef.current + dt * 0.65) % 1;
        keepRunning = true;
      }

      drawGraph();

      if (keepRunning) {
        rafRef.current = window.requestAnimationFrame(loop);
      }
    };

    rafRef.current = window.requestAnimationFrame(loop);
  }, [drawGraph]);

  const reheat = useCallback(
    (energy = 0.75) => {
      if (reducedMotionRef.current) {
        for (let i = 0; i < 45; i++) {
          stepPhysicsTick(simNodesRef.current, edgePairsRef.current, physicsRef.current, 0.7, null, 0.74);
        }
        drawGraph();
        return;
      }
      alphaRef.current = Math.max(alphaRef.current, energy);
      ensureLoop();
    },
    [drawGraph, ensureLoop]
  );

  const fitView = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(240, rect.width || 720);
    const h = Math.max(220, rect.height || 480);
    const visIds = new Set(visibleNodes.map((n) => n.id));
    const list = simNodesRef.current.filter((n) => visIds.has(n.id));
    if (list.length === 0) {
      camRef.current = { x: 0, y: 0, zoom: 1 };
      camTargetRef.current = null;
      return;
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of list) {
      minX = Math.min(minX, n.x - n.radius - 26);
      maxX = Math.max(maxX, n.x + n.radius + 26);
      minY = Math.min(minY, n.y - n.radius - 24);
      maxY = Math.max(maxY, n.y + n.radius + 24);
    }
    const spanX = Math.max(180, maxX - minX);
    const spanY = Math.max(160, maxY - minY);
    const zoom = Math.max(0.32, Math.min(1.18, Math.min((w - 84) / spanX, (h - 84) / spanY)));
    camRef.current = { x: (minX + maxX) / 2, y: (minY + maxY) / 2, zoom };
    camTargetRef.current = null;
  }, [visibleNodes]);

  useEffect(() => {
    fitView();
    drawGraph();
  }, [layoutVersion, showOrphans, fitView, drawGraph]);

  useEffect(() => {
    drawGraph();
    if (hoveredId || (userFocused && selectedId)) {
      ensureLoop();
    }
  }, [isDark, visibleNodes, visibleEdges, hoveredId, selectedId, userFocused, showArrows, drawGraph, ensureLoop]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => drawGraph());
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [drawGraph]);

  useEffect(() => {
    return () => {
      if (rafRef.current) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, []);

  const screenToWorld = (clientX: number, clientY: number): { x: number; y: number } => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const sx = clientX - rect.left - rect.width / 2;
    const sy = clientY - rect.top - rect.height / 2;
    const cam = camRef.current;
    return { x: sx / cam.zoom + cam.x, y: sy / cam.zoom + cam.y };
  };

  const hitTestNode = (wx: number, wy: number): SimNode | null => {
    const visIds = new Set(visibleNodes.map((n) => n.id));
    let best: SimNode | null = null;
    let bestDist = Infinity;
    for (const n of simNodesRef.current) {
      if (!visIds.has(n.id)) continue;
      const d = Math.hypot(wx - n.x, wy - n.y);
      const hitR = n.radius + 8 / Math.max(0.5, camRef.current.zoom);
      if (d <= hitR && d < bestDist) {
        best = n;
        bestDist = d;
      }
    }
    return best;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    camTargetRef.current = null;
    const { x, y } = screenToWorld(e.clientX, e.clientY);
    const hit = hitTestNode(x, y);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* jsdom safety */
    }
    if (hit) {
      dragRef.current = { kind: "node", nodeId: hit.id, moved: false };
      pinnedNodeRef.current = hit.id;
      setHoveredId(hit.id);
      if (canvasRef.current) canvasRef.current.style.cursor = "grabbing";
      reheat(0.65);
    } else {
      dragRef.current = {
        kind: "pan",
        startX: e.clientX,
        startY: e.clientY,
        camX: camRef.current.x,
        camY: camRef.current.y,
        moved: false,
      };
      if (canvasRef.current) canvasRef.current.style.cursor = "grabbing";
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (drag?.kind === "node") {
      const { x, y } = screenToWorld(e.clientX, e.clientY);
      const target = simNodesRef.current.find((n) => n.id === drag.nodeId);
      if (target) {
        target.x = x;
        target.y = y;
        target.vx = 0;
        target.vy = 0;
        drag.moved = true;
        reheat(0.6);
      }
      return;
    }
    if (drag?.kind === "pan") {
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      if (Math.hypot(dx, dy) > 3) drag.moved = true;
      camRef.current.x = drag.camX - dx / camRef.current.zoom;
      camRef.current.y = drag.camY - dy / camRef.current.zoom;
      drawGraph();
      return;
    }
    const { x, y } = screenToWorld(e.clientX, e.clientY);
    const hit = hitTestNode(x, y);
    const nextHover = hit?.id ?? null;
    if (nextHover !== hoveredId) {
      setHoveredId(nextHover);
      if (canvasRef.current) {
        canvasRef.current.style.cursor = nextHover ? "pointer" : "grab";
      }
      if (nextHover) ensureLoop();
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    if (drag?.kind === "node") {
      // Unpin & trigger elastic spring rebound back into equilibrium!
      pinnedNodeRef.current = null;
      setSelectedId(drag.nodeId);
      setUserFocused(true);
      if (canvasRef.current) canvasRef.current.style.cursor = "pointer";
      reheat(0.75);
    } else if (drag?.kind === "pan") {
      if (canvasRef.current) canvasRef.current.style.cursor = "grab";
      if (!drag.moved) {
        setSelectedId(null);
        setUserFocused(false);
      }
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const { x, y } = screenToWorld(e.clientX, e.clientY);
    const hit = hitTestNode(x, y);
    if (hit && onActivateNode) onActivateNode(hit);
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    camTargetRef.current = null;
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    camRef.current.zoom = Math.max(0.28, Math.min(3.2, camRef.current.zoom * factor));
    drawGraph();
  };

  const toggleKind = (kind: KnowledgeGraphNodeKind) => {
    setHiddenKinds((prev) => {
      const next = new Set(prev);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      return next;
    });
  };

  const focusAndGlideToNode = (nodeId: string) => {
    setSelectedId(nodeId);
    setUserFocused(true);
    const target = simNodesRef.current.find((n) => n.id === nodeId);
    if (target) {
      camTargetRef.current = {
        x: target.x,
        y: target.y,
        zoom: Math.max(camRef.current.zoom, 1.05),
      };
      reheat(0.32);
    }
  };

  const updatePhysics = (patch: Partial<PhysicsParams>) => {
    setPhysics((prev) => {
      const next = { ...prev, ...patch };
      physicsRef.current = next;
      return next;
    });
    reheat(0.8);
  };

  const selectedNode = useMemo(
    () => rawNodes.find((n) => n.id === selectedId) ?? null,
    [rawNodes, selectedId]
  );

  const selectedConnections = useMemo(() => {
    if (!selectedNode) return [];
    const mapById = new Map(rawNodes.map((n) => [n.id, n]));
    const out: Array<{ node: KnowledgeGraphNode; relation: string; direction: "out" | "in" }> = [];
    for (const e of rawEdges) {
      if (e.source === selectedNode.id) {
        const other = mapById.get(e.target);
        if (other) out.push({ node: other, relation: e.relation, direction: "out" });
      } else if (e.target === selectedNode.id) {
        const other = mapById.get(e.source);
        if (other) out.push({ node: other, relation: e.relation, direction: "in" });
      }
    }
    return out;
  }, [selectedNode, rawNodes, rawEdges]);

  return (
    <div
      data-testid={testId}
      className={cn(
        "flex min-h-[460px] flex-1 flex-col overflow-hidden rounded-lg border border-border bg-card",
        className
      )}
    >
      {/* Compact toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter nodes..."
              aria-label="Filter graph nodes"
              className="h-7 w-40 pl-7 pr-6 text-xs"
            />
            {search && (
              <button
                type="button"
                aria-label="Clear node filter"
                onClick={() => setSearch("")}
                className="absolute top-1/2 right-1.5 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
          </div>

          <div
            className="flex flex-wrap items-center gap-1"
            role="group"
            aria-label="Filter graph node kinds"
          >
            {presentKinds.map((kind) => {
              const hidden = hiddenKinds.has(kind);
              const meta = KIND_META[kind];
              const col = nodeColor(kind, isDark);
              return (
                <button
                  key={kind}
                  type="button"
                  data-testid={`${testId}-filter-${kind}`}
                  aria-pressed={!hidden}
                  onClick={() => toggleKind(kind)}
                  className={cn(
                    "inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] font-medium transition-colors",
                    hidden
                      ? "border-border bg-background text-muted-foreground opacity-55"
                      : "border-border bg-background text-foreground hover:bg-muted"
                  )}
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: col }}
                    aria-hidden="true"
                  />
                  <span>{meta.label}</span>
                  <span className="tabular-nums opacity-70">{kindCounts.get(kind)}</span>
                </button>
              );
            })}
            {orphanCount > 0 && (
              <button
                type="button"
                data-testid={`${testId}-toggle-orphans`}
                aria-pressed={showOrphans}
                title="Show or hide unconnected orphan nodes"
                onClick={() => setShowOrphans((v) => !v)}
                className={cn(
                  "inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] font-medium transition-colors",
                  showOrphans
                    ? "border-border bg-background text-foreground hover:bg-muted"
                    : "border-primary/45 bg-primary/10 text-primary"
                )}
              >
                <span>Orphans</span>
                <span className="tabular-nums opacity-70">{orphanCount}</span>
              </button>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {activeLabel && (
            <span className="mr-1 hidden max-w-[160px] truncate text-[11px] text-muted-foreground xl:inline">
              {activeLabel}
            </span>
          )}
          <span className="mr-1 text-[11px] text-muted-foreground tabular-nums">
            {visibleNodes.length}n · {visibleEdges.length}e
          </span>
          <button
            type="button"
            aria-pressed={oneHopFocus}
            title="Show only selected node and its 1-hop neighbors"
            onClick={() => setOneHopFocus((v) => !v)}
            className={cn(
              "inline-flex h-6 items-center gap-1 rounded border px-1.5 text-[11px] font-medium transition-colors",
              oneHopFocus
                ? "border-primary/50 bg-primary/15 text-primary"
                : "border-border bg-background text-muted-foreground hover:text-foreground"
            )}
          >
            <Focus className="h-3 w-3" aria-hidden="true" />
            <span>1-hop</span>
          </button>
          <button
            type="button"
            data-testid={`${testId}-settings-btn`}
            aria-expanded={settingsOpen}
            aria-label="Graph display and physics settings"
            title="Display & elastic physics settings"
            onClick={() => setSettingsOpen((o) => !o)}
            className={cn(
              "inline-flex h-6 w-6 items-center justify-center rounded border transition-colors",
              settingsOpen
                ? "border-primary/50 bg-primary/15 text-primary"
                : "border-border bg-background text-muted-foreground hover:text-foreground"
            )}
          >
            <SlidersHorizontal className="h-3 w-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            title="Zoom in"
            aria-label="Zoom in graph"
            onClick={() => {
              camTargetRef.current = null;
              camRef.current.zoom = Math.min(3.2, camRef.current.zoom * 1.2);
              drawGraph();
            }}
            className="inline-flex h-6 w-6 items-center justify-center rounded border border-border bg-background text-muted-foreground hover:text-foreground"
          >
            <Plus className="h-3 w-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            title="Zoom out"
            aria-label="Zoom out graph"
            onClick={() => {
              camTargetRef.current = null;
              camRef.current.zoom = Math.max(0.28, camRef.current.zoom * 0.82);
              drawGraph();
            }}
            className="inline-flex h-6 w-6 items-center justify-center rounded border border-border bg-background text-muted-foreground hover:text-foreground"
          >
            <Minus className="h-3 w-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            title="Fit graph to view"
            aria-label="Fit graph to view"
            onClick={() => {
              fitView();
              drawGraph();
            }}
            className="inline-flex h-6 w-6 items-center justify-center rounded border border-border bg-background text-muted-foreground hover:text-foreground"
          >
            <Maximize2 className="h-3 w-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            title="Reset layout & physics"
            aria-label="Reset graph layout"
            onClick={() => {
              setSearch("");
              setHiddenKinds(new Set());
              setOneHopFocus(false);
              setShowOrphans(true);
              setUserFocused(false);
              setPhysics(DEFAULT_PHYSICS);
              physicsRef.current = DEFAULT_PHYSICS;
              rebuildSimulation();
            }}
            className="inline-flex h-6 w-6 items-center justify-center rounded border border-border bg-background text-muted-foreground hover:text-foreground"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Main canvas + Inspector split */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div
          className={cn(
            "relative min-h-[380px] flex-1 overflow-hidden",
            isDark ? "bg-[#090d16]" : "bg-[#f8fafc]"
          )}
        >
          {visibleNodes.length === 0 ? (
            <div className="flex h-full items-center justify-center p-6 text-center text-xs text-muted-foreground">
              {emptyMessage}
            </div>
          ) : (
            <canvas
              ref={canvasRef}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              onDoubleClick={handleDoubleClick}
              onWheel={handleWheel}
              className="block h-full w-full touch-none select-none"
            />
          )}

          {/* Obsidian-style floating Display & Physics Popover */}
          {settingsOpen && (
            <div
              data-testid={`${testId}-settings-popover`}
              className="absolute top-3 right-3 z-10 w-60 space-y-3 rounded-lg border border-border bg-popover/95 p-3 text-xs text-popover-foreground shadow-lg backdrop-blur-sm"
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold uppercase tracking-wider text-[11px] text-muted-foreground">
                  Display &amp; Forces
                </span>
                <button
                  type="button"
                  aria-label="Close graph settings"
                  onClick={() => setSettingsOpen(false)}
                  className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>

              <div className="space-y-1.5">
                <label className="flex cursor-pointer items-center justify-between gap-2">
                  <span>Show orphans</span>
                  <input
                    type="checkbox"
                    checked={showOrphans}
                    onChange={(e) => setShowOrphans(e.target.checked)}
                    className="h-3.5 w-3.5 accent-primary"
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-2">
                  <span>Directional arrows</span>
                  <input
                    type="checkbox"
                    checked={showArrows}
                    onChange={(e) => setShowArrows(e.target.checked)}
                    className="h-3.5 w-3.5 accent-primary"
                  />
                </label>
              </div>

              <div className="space-y-2 border-t border-border/70 pt-2">
                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-muted-foreground">
                    <span>Repel force</span>
                    <span className="tabular-nums">{physics.repelStrength}</span>
                  </div>
                  <input
                    type="range"
                    min={1500}
                    max={9000}
                    step={300}
                    value={physics.repelStrength}
                    onChange={(e) => updatePhysics({ repelStrength: Number(e.target.value) })}
                    className="w-full accent-primary"
                  />
                </label>
                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-muted-foreground">
                    <span>Link distance</span>
                    <span className="tabular-nums">{physics.linkDistance}px</span>
                  </div>
                  <input
                    type="range"
                    min={55}
                    max={210}
                    step={5}
                    value={physics.linkDistance}
                    onChange={(e) => updatePhysics({ linkDistance: Number(e.target.value) })}
                    className="w-full accent-primary"
                  />
                </label>
                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-muted-foreground">
                    <span>Center pull</span>
                    <span className="tabular-nums">{physics.centerForce.toFixed(3)}</span>
                  </div>
                  <input
                    type="range"
                    min={0.005}
                    max={0.06}
                    step={0.003}
                    value={physics.centerForce}
                    onChange={(e) => updatePhysics({ centerForce: Number(e.target.value) })}
                    className="w-full accent-primary"
                  />
                </label>
              </div>

              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 w-full text-xs"
                onClick={() => {
                  setPhysics(DEFAULT_PHYSICS);
                  physicsRef.current = DEFAULT_PHYSICS;
                  reheat(0.9);
                }}
              >
                Re-heat &amp; Reset Forces
              </Button>
            </div>
          )}

          <div className="pointer-events-none absolute right-2.5 bottom-2 left-2.5 z-10 flex flex-wrap items-center justify-end gap-2 sm:justify-between">
            <div className="hidden rounded-full border border-border/70 bg-background/80 px-2.5 py-0.5 text-[10.5px] text-muted-foreground backdrop-blur-xs sm:inline-block">
              Drag any node to stretch elastically · Release to rebound · Scroll to zoom · Double-click to open
            </div>
            {feedbackSurface && (
              <div className="pointer-events-auto">
                <QuickFeedbackBar surface={feedbackSurface} label="Graph helpful?" className="bg-background/90 backdrop-blur-xs" />
              </div>
            )}
          </div>
        </div>

        {/* Right-side Node Inspector */}
        <aside
          aria-label="Selected graph node inspector"
          data-testid={`${testId}-inspector`}
          className="flex w-full shrink-0 flex-col gap-3 border-t border-border bg-card/90 p-3.5 text-xs lg:w-[290px] lg:border-t-0 lg:border-l"
        >
          {selectedNode ? (
            <>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    <span
                      className="h-2.5 w-2.5 rounded-full"
                      style={{ backgroundColor: nodeColor(selectedNode.kind, isDark) }}
                      aria-hidden="true"
                    />
                    {KIND_META[selectedNode.kind]?.label ?? selectedNode.kind}
                  </span>
                  {selectedNode.group && selectedNode.group !== selectedNode.kind && (
                    <Tag>{selectedNode.group}</Tag>
                  )}
                </div>
                <h3 className="break-words text-sm font-semibold leading-snug text-foreground">
                  {selectedNode.label}
                </h3>
                {selectedNode.subtitle && (
                  <p className="break-all text-xs text-muted-foreground">{selectedNode.subtitle}</p>
                )}
              </div>

              {onActivateNode &&
                (selectedNode.href || selectedNode.kind === "memory" || selectedNode.kind === "file") && (
                  <Button
                    type="button"
                    size="sm"
                    className="h-8 w-full justify-between text-xs"
                    data-testid={`${testId}-open-node`}
                    onClick={() => onActivateNode(selectedNode)}
                  >
                    <span>{activateLabel ? activateLabel(selectedNode) : "Open Item"}</span>
                    <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                )}

              <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-hidden">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Connections ({selectedConnections.length})
                </div>
                {selectedConnections.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No direct links recorded for this node yet.
                  </p>
                ) : (
                  <div className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-1">
                    {selectedConnections.map((conn, idx) => (
                      <button
                        key={`${conn.node.id}-${conn.relation}-${idx}`}
                        type="button"
                        onClick={() => focusAndGlideToNode(conn.node.id)}
                        className="flex w-full items-center justify-between gap-2 rounded-md border border-transparent bg-muted/35 px-2 py-1.5 text-left transition-colors hover:border-border hover:bg-muted/70"
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: nodeColor(conn.node.kind, isDark) }}
                            aria-hidden="true"
                          />
                          <span className="truncate font-medium text-foreground">
                            {conn.node.label}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                          {conn.relation.replace(/_/g, " ")}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="flex flex-1 items-center justify-center text-center text-xs text-muted-foreground">
              Click any node to inspect its connections and glide directly to it.
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
