import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  Focus,
  Maximize2,
  Minus,
  Plus,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tag } from "@/components/ui/status";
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
}

interface SimNode extends KnowledgeGraphNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  degree: number;
  radius: number;
}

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

function buildInitialLayout(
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

  // Group nodes deterministically around a ring by kind/group so clusters form naturally
  const groups = Array.from(new Set(rawNodes.map((n) => n.group || n.kind))).sort();
  const groupAngle = new Map<string, number>();
  groups.forEach((g, idx) => {
    groupAngle.set(g, (idx / Math.max(1, groups.length)) * Math.PI * 2);
  });

  const simNodes: SimNode[] = rawNodes.map((n) => {
    const h = hashStr(n.id);
    const deg = degreeMap.get(n.id) ?? 0;
    const baseAngle = groupAngle.get(n.group || n.kind) ?? 0;
    const jitterA = ((h & 0xff) / 255 - 0.5) * 0.9;
    const ringR =
      n.kind === "project" || n.kind === "gate"
        ? 95 + ((h >> 8) & 0x3f) * 1.1
        : 165 + ((h >> 8) & 0xff) * 0.65;
    const radius = Math.min(
      14,
      (n.kind === "project" ? 9.5 : n.kind === "gate" ? 8 : n.kind === "tag" ? 5.2 : 6) +
        Math.sqrt(deg) * 1.55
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

  // Pre-warm force layout synchronously so frame 0 is settled & visually balanced
  const nodeById = new Map<string, SimNode>();
  for (const n of simNodes) nodeById.set(n.id, n);
  const activeEdges = rawEdges
    .map((e) => ({ a: nodeById.get(e.source), b: nodeById.get(e.target), w: e.weight ?? 1 }))
    .filter((e): e is { a: SimNode; b: SimNode; w: number } => Boolean(e.a && e.b));

  const nCount = simNodes.length;
  const iterations = nCount > 140 ? 60 : 105;
  const repulsion = nCount > 120 ? 3400 : 4800;

  for (let step = 0; step < iterations; step++) {
    const cool = 1 - step / (iterations + 8);
    // Gentle center pull so disconnected nodes stay grouped neatly
    for (let i = 0; i < nCount; i++) {
      const a = simNodes[i];
      a.vx -= a.x * 0.012;
      a.vy -= a.y * 0.012;
    }

    // Pairwise repulsion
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
        if (d2 > 220000) continue;
        const d = Math.sqrt(d2);
        const minDist = a.radius + b.radius + 14;
        const force = (repulsion / d2) + (d < minDist ? (minDist - d) * 0.45 : 0);
        const fx = (dx / d) * force;
        const fy = (dy / d) * force;
        a.vx -= fx;
        a.vy -= fy;
        b.vx += fx;
        b.vy += fy;
      }
    }

    // Spring attraction along semantic edges
    for (const e of activeEdges) {
      const dx = e.b.x - e.a.x;
      const dy = e.b.y - e.a.y;
      const d = Math.hypot(dx, dy) || 1;
      const targetLen = 102 + (e.a.radius + e.b.radius) * 1.9;
      const pull = (d - targetLen) * 0.044 * Math.min(1.6, e.w);
      const fx = (dx / d) * pull;
      const fy = (dy / d) * pull;
      e.a.vx += fx;
      e.a.vy += fy;
      e.b.vx -= fx;
      e.b.vy -= fy;
    }

    // Integrate with damping
    for (let i = 0; i < nCount; i++) {
      const n = simNodes[i];
      n.vx *= 0.72;
      n.vy *= 0.72;
      const maxStep = 28 * cool;
      const spd = Math.hypot(n.vx, n.vy);
      if (spd > maxStep && spd > 0) {
        n.vx = (n.vx / spd) * maxStep;
        n.vy = (n.vy / spd) * maxStep;
      }
      n.x += n.vx;
      n.y += n.vy;
    }
  }

  return simNodes;
}

/**
 * Reusable zero-dependency interactive force-directed HTML5 Canvas graph
 * with Obsidian-style hover spotlight, pan/zoom/drag, kind filters, 1-hop focus,
 * and a right-side Node Inspector panel.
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
}: KnowledgeGraphCanvasProps) {
  const { theme } = useTheme();
  const isDark = theme === "dark";

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const simNodesRef = useRef<SimNode[]>([]);
  const camRef = useRef<{ x: number; y: number; zoom: number }>({ x: 0, y: 0, zoom: 1 });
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
  const [layoutVersion, setLayoutVersion] = useState(0);

  const kindCounts = useMemo(() => {
    const map = new Map<KnowledgeGraphNodeKind, number>();
    for (const n of rawNodes) {
      map.set(n.kind, (map.get(n.kind) ?? 0) + 1);
    }
    return map;
  }, [rawNodes]);

  const presentKinds = useMemo(
    () => KIND_ORDER.filter((k) => (kindCounts.get(k) ?? 0) > 0),
    [kindCounts]
  );

  // Filter visible nodes & edges
  const { visibleNodes, visibleEdges, neighborsById } = useMemo(() => {
    const q = search.trim().toLowerCase();
    const baseVisible = rawNodes.filter((n) => {
      if (hiddenKinds.has(n.kind)) return false;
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
      const focusedNodes = baseVisible.filter((n) => keep.has(n.id));
      const focusedEdges = baseEdges.filter((e) => keep.has(e.source) && keep.has(e.target));
      return { visibleNodes: focusedNodes, visibleEdges: focusedEdges, neighborsById: nbrs };
    }

    return { visibleNodes: baseVisible, visibleEdges: baseEdges, neighborsById: nbrs };
  }, [rawNodes, rawEdges, hiddenKinds, search, oneHopFocus, selectedId]);

  // Keep selected node valid when dataset changes; prefer most connected node if initial has 0 links
  useEffect(() => {
    const degreeOf = (id: string) =>
      rawEdges.reduce((acc, e) => acc + (e.source === id || e.target === id ? 1 : 0), 0);
    if (selectedId && rawNodes.some((n) => n.id === selectedId)) {
      if (userFocused || degreeOf(selectedId) > 0) return;
    }
    if (initialSelectedId && rawNodes.some((n) => n.id === initialSelectedId) && degreeOf(initialSelectedId) > 0) {
      setSelectedId(initialSelectedId);
      return;
    }
    const best = [...rawNodes].sort((a, b) => degreeOf(b.id) - degreeOf(a.id))[0];
    setSelectedId(best?.id ?? null);
  }, [rawNodes, rawEdges, initialSelectedId, selectedId, userFocused]);

  // Compute deterministic settled layout whenever raw graph changes
  useEffect(() => {
    simNodesRef.current = buildInitialLayout(rawNodes, rawEdges);
    setLayoutVersion((v) => v + 1);
  }, [rawNodes, rawEdges]);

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
      return;
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of list) {
      minX = Math.min(minX, n.x - n.radius - 28);
      maxX = Math.max(maxX, n.x + n.radius + 28);
      minY = Math.min(minY, n.y - n.radius - 24);
      maxY = Math.max(maxY, n.y + n.radius + 24);
    }
    const spanX = Math.max(180, maxX - minX);
    const spanY = Math.max(160, maxY - minY);
    const zoom = Math.max(0.32, Math.min(1.65, Math.min((w - 56) / spanX, (h - 56) / spanY)));
    camRef.current = {
      x: (minX + maxX) / 2,
      y: (minY + maxY) / 2,
      zoom,
    };
  }, [visibleNodes]);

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

    // Subtle dot grid background
    ctx.fillStyle = isDark ? "rgba(148,163,184,0.08)" : "rgba(15,23,42,0.06)";
    const gridGap = 28;
    for (let gx = (w / 2) % gridGap; gx < w; gx += gridGap) {
      for (let gy = (h / 2) % gridGap; gy < h; gy += gridGap) {
        ctx.fillRect(gx, gy, 1.2, 1.2);
      }
    }

    const cam = camRef.current;
    const visIds = new Set(visibleNodes.map((n) => n.id));
    const simById = new Map<string, SimNode>();
    for (const n of simNodesRef.current) {
      if (visIds.has(n.id)) simById.set(n.id, n);
    }

    // Only dim unrelated nodes when hovering or after explicit user selection
    const activeFocusCandidate =
      hoveredId && simById.has(hoveredId)
        ? hoveredId
        : userFocused && selectedId && simById.has(selectedId)
          ? selectedId
          : null;
    const focusNbrs = activeFocusCandidate
      ? neighborsById.get(activeFocusCandidate) ?? new Set<string>()
      : null;
    const focusId = activeFocusCandidate && (focusNbrs?.size ?? 0) > 0 ? activeFocusCandidate : null;

    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);

    // Draw edges
    for (const e of visibleEdges) {
      const a = simById.get(e.source);
      const b = simById.get(e.target);
      if (!a || !b) continue;
      const touchesFocus = Boolean(focusId && (e.source === focusId || e.target === focusId));
      const dimmed = Boolean(focusId && !touchesFocus);

      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      if (touchesFocus) {
        ctx.strokeStyle = isDark ? "rgba(56,189,248,0.72)" : "rgba(37,99,235,0.65)";
        ctx.lineWidth = Math.max(1.2, 1.8 / Math.sqrt(cam.zoom));
      } else {
        ctx.strokeStyle = isDark
          ? `rgba(148,163,184,${dimmed ? 0.08 : 0.24})`
          : `rgba(71,85,105,${dimmed ? 0.08 : 0.22})`;
        ctx.lineWidth = Math.max(0.75, 1.0 / Math.sqrt(cam.zoom));
      }
      ctx.stroke();
    }

    // Draw nodes
    const drawOrder = Array.from(simById.values()).sort((a, b) => {
      const fa = a.id === focusId ? 2 : focusNbrs?.has(a.id) ? 1 : 0;
      const fb = b.id === focusId ? 2 : focusNbrs?.has(b.id) ? 1 : 0;
      return fa - fb || a.degree - b.degree;
    });

    for (const n of drawOrder) {
      const isFocus = n.id === focusId;
      const isSelected = n.id === selectedId;
      const isNbr = Boolean(focusNbrs?.has(n.id));
      const dimmed = Boolean(focusId && !isFocus && !isNbr);
      const col = nodeColor(n.kind, isDark);

      if (isFocus || isSelected) {
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.radius + 5.5, 0, Math.PI * 2);
        ctx.fillStyle = isDark ? `${col}33` : `${col}26`;
        ctx.fill();
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.6 / Math.sqrt(cam.zoom);
        ctx.stroke();
      }

      // Open comment warning ring for files
      const openComments = Number(n.meta?.open_comments ?? 0);
      if (openComments > 0 && !isFocus) {
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.radius + 3, 0, Math.PI * 2);
        ctx.strokeStyle = "#f59e0b";
        ctx.lineWidth = 1.4 / Math.sqrt(cam.zoom);
        ctx.stroke();
      }

      // Core node circle
      ctx.beginPath();
      ctx.arc(n.x, n.y, n.radius, 0, Math.PI * 2);
      ctx.globalAlpha = dimmed ? 0.25 : 0.96;
      ctx.fillStyle = col;
      ctx.fill();
      ctx.strokeStyle = isDark ? "#0f172a" : "#ffffff";
      ctx.lineWidth = 1.4 / Math.sqrt(cam.zoom);
      ctx.stroke();
      ctx.globalAlpha = 1;

      // Label visibility: always for focus/neighbors/hubs, selective when graph is dense
      const showLabel =
        isFocus ||
        isSelected ||
        isNbr ||
        n.kind === "project" ||
        (n.kind === "gate" && !focusId) ||
        (simById.size <= 32 && n.degree >= 1) ||
        cam.zoom >= 1.3;

      if (showLabel) {
        const fontSize = Math.max(9.5, Math.min(12.5, (isFocus ? 12 : 10.5) / Math.pow(cam.zoom, 0.35)));
        ctx.font = `${isFocus ? "600" : "500"} ${fontSize}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
        const text = truncateText(n.label, isFocus ? 32 : 22);
        const tw = ctx.measureText(text).width;
        const lx = n.x;
        const ly = n.y + n.radius + fontSize + 3;
        ctx.globalAlpha = dimmed ? 0.22 : isFocus ? 1 : 0.88;
        ctx.fillStyle = isDark ? "rgba(15,23,42,0.78)" : "rgba(255,255,255,0.86)";
        ctx.fillRect(lx - tw / 2 - 3, ly - fontSize + 1, tw + 6, fontSize + 3);
        ctx.fillStyle = isDark ? "#e2e8f0" : "#0f172a";
        ctx.textAlign = "center";
        ctx.textBaseline = "alphabetic";
        ctx.fillText(text, lx, ly);
        ctx.globalAlpha = 1;
      }
    }

    ctx.restore();
  }, [isDark, visibleNodes, visibleEdges, hoveredId, selectedId, userFocused, neighborsById]);

  useEffect(() => {
    fitView();
    drawGraph();
  }, [layoutVersion, fitView, drawGraph]);

  useEffect(() => {
    drawGraph();
  }, [drawGraph]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      drawGraph();
    });
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [drawGraph]);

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
      const hitR = n.radius + 7 / Math.max(0.5, camRef.current.zoom);
      if (d <= hitR && d < bestDist) {
        best = n;
        bestDist = d;
      }
    }
    return best;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { x, y } = screenToWorld(e.clientX, e.clientY);
    const hit = hitTestNode(x, y);
    e.currentTarget.setPointerCapture(e.pointerId);
    if (hit) {
      dragRef.current = { kind: "node", nodeId: hit.id, moved: false };
    } else {
      dragRef.current = {
        kind: "pan",
        startX: e.clientX,
        startY: e.clientY,
        camX: camRef.current.x,
        camY: camRef.current.y,
        moved: false,
      };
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
        drag.moved = true;
        drawGraph();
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
      setSelectedId(drag.nodeId);
      setUserFocused(true);
    } else if (drag?.kind === "pan" && !drag.moved) {
      setSelectedId(null);
      setUserFocused(false);
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const { x, y } = screenToWorld(e.clientX, e.clientY);
    const hit = hitTestNode(x, y);
    if (hit && onActivateNode) {
      onActivateNode(hit);
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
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
      className={cn("flex min-h-[460px] flex-1 flex-col overflow-hidden rounded-lg border border-border bg-card", className)}
    >
      {/* Compact toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter nodes..."
              aria-label="Filter graph nodes"
              className="h-7 w-44 pl-7 pr-6 text-xs"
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

          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filter graph node kinds">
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
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {activeLabel && (
            <span className="mr-1 hidden text-[11px] text-muted-foreground xl:inline">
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
            title="Zoom in"
            aria-label="Zoom in graph"
            onClick={() => {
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
            title="Reset layout"
            aria-label="Reset graph layout"
            onClick={() => {
              simNodesRef.current = buildInitialLayout(rawNodes, rawEdges);
              setSearch("");
              setHiddenKinds(new Set());
              setOneHopFocus(false);
              setLayoutVersion((v) => v + 1);
            }}
            className="inline-flex h-6 w-6 items-center justify-center rounded border border-border bg-background text-muted-foreground hover:text-foreground"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Main canvas + Inspector split */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="relative min-h-[380px] flex-1 overflow-hidden bg-gradient-to-b from-background via-background to-muted/20">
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
          <div className="pointer-events-none absolute bottom-2 left-2.5 rounded-full border border-border/70 bg-background/80 px-2.5 py-0.5 text-[10.5px] text-muted-foreground backdrop-blur-xs">
            Drag to pan · Drag nodes to arrange · Scroll to zoom · Double-click to open
          </div>
        </div>

        {/* Right-side Node Inspector */}
        <aside
          aria-label="Selected graph node inspector"
          data-testid={`${testId}-inspector`}
          className="flex w-full shrink-0 flex-col gap-3 border-t border-border bg-card/80 p-3.5 text-xs lg:w-[290px] lg:border-t-0 lg:border-l"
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

              {onActivateNode && (selectedNode.href || selectedNode.kind === "memory" || selectedNode.kind === "file") && (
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
                        onClick={() => {
                  setSelectedId(conn.node.id);
                  setUserFocused(true);
                }}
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
              Click any node to inspect its connections and jump directly to it.
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
