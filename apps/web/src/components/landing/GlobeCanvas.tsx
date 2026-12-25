"use client";
import { useEffect, useRef } from "react";

/**
 * Canvas2D 3D-projected deployment globe — no WebGL, no three.js.
 * Rotating lat/long dot sphere, glowing environment nodes, luminous
 * Bezier packet arcs with travelling pulses. DPR-aware, pauses when
 * offscreen or tab-hidden, static single frame under reduced motion.
 */
const COLORS = ["#2563eb", "#7c3aed", "#059669", "#d97706"] as const;
type Node = { lat: number; lon: number; color: string };
const NODES: Node[] = [
  { lat: 28, lon: 77, color: COLORS[0] },
  { lat: 51, lon: 0, color: COLORS[1] },
  { lat: 37, lon: -122, color: COLORS[2] },
  { lat: 40, lon: -74, color: COLORS[0] },
  { lat: 1, lon: 104, color: COLORS[3] },
  { lat: 35, lon: 139, color: COLORS[1] },
  { lat: -33, lon: 151, color: COLORS[2] },
  { lat: 50, lon: 8, color: COLORS[3] },
  { lat: -23, lon: -46, color: COLORS[0] },
  { lat: 25, lon: 55, color: COLORS[2] },
];
const ARCS: [number, number][] = [[0, 4], [0, 1], [0, 9], [1, 3], [3, 2], [2, 5], [4, 5], [5, 6], [1, 7], [7, 9], [3, 8], [4, 6]];

export default function GlobeCanvas({ reduced }: { reduced: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const pointer = useRef({ x: 0, y: 0, tx: 0, ty: 0, inside: false });

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    let raf = 0, running = true, visible = true, w = 0, h = 0, dpr = 1;
    let yaw = -1.2, pitch = 0.32;
    const start = performance.now();

    const resize = () => {
      const r = canvas.getBoundingClientRect();
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = r.width; h = r.height;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      if (reduced) draw(start + 4000); // resizing clears the canvas: repaint the static frame
    };

    const project = (lat: number, lon: number, cx: number, cy: number, R: number) => {
      const la = (lat * Math.PI) / 180, lo = (lon * Math.PI) / 180 + yaw;
      const x = Math.cos(la) * Math.sin(lo), y0 = Math.sin(la), z0 = Math.cos(la) * Math.cos(lo);
      const y = y0 * Math.cos(pitch) - z0 * Math.sin(pitch);
      const z = y0 * Math.sin(pitch) + z0 * Math.cos(pitch);
      return { x: cx + x * R, y: cy - y * R, z };
    };

    const draw = (now: number) => {
      const t = (now - start) / 1000;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const cx = w / 2, cy = h / 2, R = Math.min(w, h) * 0.42;
      // sphere wash
      const g = ctx.createRadialGradient(cx - R * 0.4, cy - R * 0.4, R * 0.1, cx, cy, R * 1.15);
      g.addColorStop(0, "rgba(37,99,235,0.10)"); g.addColorStop(0.7, "rgba(124,58,237,0.05)"); g.addColorStop(1, "rgba(124,58,237,0)");
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, R * 1.12, 0, Math.PI * 2); ctx.fill();
      // rim
      ctx.strokeStyle = "rgba(37,99,235,0.28)"; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
      // dot matrix sphere
      for (let lat = -75; lat <= 75; lat += 7.5) {
        const step = 7.5 / Math.max(Math.cos((lat * Math.PI) / 180), 0.25);
        for (let lon = -180; lon < 180; lon += step) {
          const p = project(lat, lon, cx, cy, R);
          if (p.z <= 0.02) continue;
          const a = 0.08 + p.z * 0.5;
          ctx.fillStyle = `rgba(37,99,235,${a.toFixed(3)})`;
          ctx.beginPath(); ctx.arc(p.x, p.y, 0.7 + p.z * 1.1, 0, Math.PI * 2); ctx.fill();
        }
      }
      // graticule
      ctx.strokeStyle = "rgba(100,116,139,0.14)";
      for (const lat of [-60, -30, 0, 30, 60]) {
        ctx.beginPath(); let pen = false;
        for (let lon = -180; lon <= 180; lon += 4) {
          const p = project(lat, lon, cx, cy, R);
          if (p.z <= 0) { pen = false; continue; }
          if (!pen) { ctx.moveTo(p.x, p.y); pen = true; } else ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();
      }
      const pts = NODES.map((n) => ({ ...project(n.lat, n.lon, cx, cy, R), ...n }));
      // arcs + pulses
      ARCS.forEach(([ai, bi], i) => {
        const a = pts[ai]!, b = pts[bi]!;
        if (a.z <= -0.15 || b.z <= -0.15) return;
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        const dx = mx - cx, dy = my - cy, d = Math.hypot(dx, dy) || 1;
        const lift = R * (0.22 + Math.hypot(b.x - a.x, b.y - a.y) / (R * 4));
        const qx = mx + (dx / d) * lift, qy = my + (dy / d) * lift;
        const alpha = Math.max(0.12, Math.min(a.z, b.z) * 0.75);
        const grad = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
        grad.addColorStop(0, a.color); grad.addColorStop(1, b.color);
        ctx.strokeStyle = grad; ctx.globalAlpha = alpha; ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.quadraticCurveTo(qx, qy, b.x, b.y); ctx.stroke();
        ctx.globalAlpha = 1;
        // travelling pulse
        const u = (t * 0.22 + i * 0.37) % 1;
        const px = (1 - u) * (1 - u) * a.x + 2 * (1 - u) * u * qx + u * u * b.x;
        const py = (1 - u) * (1 - u) * a.y + 2 * (1 - u) * u * qy + u * u * b.y;
        ctx.fillStyle = b.color;
        ctx.shadowColor = b.color; ctx.shadowBlur = 8;
        ctx.beginPath(); ctx.arc(px, py, 2.2, 0, Math.PI * 2); ctx.fill();
        ctx.shadowBlur = 0;
      });
      // nodes
      pts.forEach((p, i) => {
        if (p.z <= 0) return;
        const pulse = reduced ? 0 : (Math.sin(t * 2 + i * 1.7) + 1) / 2;
        ctx.strokeStyle = p.color; ctx.globalAlpha = 0.35 - pulse * 0.2; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(p.x, p.y, 5 + pulse * 7, 0, Math.PI * 2); ctx.stroke();
        ctx.globalAlpha = 1; ctx.fillStyle = p.color;
        ctx.shadowColor = p.color; ctx.shadowBlur = 10;
        ctx.beginPath(); ctx.arc(p.x, p.y, 3, 0, Math.PI * 2); ctx.fill();
        ctx.shadowBlur = 0;
        ctx.fillStyle = "#ffffff"; ctx.beginPath(); ctx.arc(p.x, p.y, 1.2, 0, Math.PI * 2); ctx.fill();
      });
    };

    let last = performance.now();
    const loop = (now: number) => {
      raf = 0;
      if (!running || !visible) return; // truly paused: no rAF spinning offscreen/hidden
      const dt = Math.min((now - last) / 1000, 0.05); last = now;
      const p = pointer.current;
      p.x += (p.tx - p.x) * 0.05; p.y += (p.ty - p.y) * 0.05;
      yaw += dt * (0.07 + p.x * 0.25);
      pitch += ((0.32 + p.y * 0.35) - pitch) * 0.05;
      draw(now);
      raf = requestAnimationFrame(loop);
    };
    const kick = () => {
      if (!reduced && running && visible && !raf) { last = performance.now(); raf = requestAnimationFrame(loop); }
    };
    resize();
    const ro = new ResizeObserver(resize); ro.observe(canvas);
    const io = new IntersectionObserver(([e]) => { visible = !!e?.isIntersecting; kick(); }, { threshold: 0.05 });
    io.observe(canvas);
    const onVis = () => { running = !document.hidden; kick(); };
    document.addEventListener("visibilitychange", onVis);
    kick();
    return () => { cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); document.removeEventListener("visibilitychange", onVis); };
  }, [reduced]);

  return (
    <canvas ref={ref} aria-hidden="true" className="h-full w-full rounded-full bg-[radial-gradient(circle_at_35%_35%,rgba(37,99,235,.12),rgba(124,58,237,.05)_65%,transparent)]"
      onPointerMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        pointer.current.tx = ((e.clientX - r.left) / r.width - 0.5) * 2;
        pointer.current.ty = ((e.clientY - r.top) / r.height - 0.5) * 2;
        pointer.current.inside = true;
      }}
      onPointerLeave={() => { pointer.current.tx = 0; pointer.current.ty = 0; pointer.current.inside = false; }} />
  );
}
