import { useEffect, useLayoutEffect, useRef } from 'react';

import { hashUnit } from './format';

export interface GlobeNode {
  id: string;
  label: string;
  online: boolean;
}

interface PulseGlobeProps {
  nodes: GlobeNode[];
  clients: number;
  isDark: boolean;
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

const DOTS = 2600;
const MAX_CLIENT_SPARKS = 56;
const HUB = { lat: 0.12, lon: 0.1 };
const TILT = -0.22;

function fromLatLon(lat: number, lon: number): Vec3 {
  return { x: Math.cos(lat) * Math.sin(lon), y: Math.sin(lat), z: Math.cos(lat) * Math.cos(lon) };
}

function rotate(p: Vec3, yaw: number): Vec3 {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const x = p.x * cy + p.z * sy;
  const z = -p.x * sy + p.z * cy;
  const ct = Math.cos(TILT);
  const st = Math.sin(TILT);
  return { x, y: p.y * ct - z * st, z: p.y * st + z * ct };
}

const SPHERE: Vec3[] = (() => {
  const pts: Vec3[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < DOTS; i++) {
    const y = 1 - (i / (DOTS - 1)) * 2;
    const r = Math.sqrt(1 - y * y);
    const theta = golden * i;
    pts.push({ x: Math.cos(theta) * r, y, z: Math.sin(theta) * r });
  }
  return pts;
})();

export default function PulseGlobe({ nodes, clients, isDark }: PulseGlobeProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef({ nodes, clients, isDark });
  const redrawRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let width = 0;
    let height = 0;
    let frame = 0;
    let drift = 0;
    let last = performance.now();

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = rect.width;
      height = rect.height;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const draw = (now: number) => {
      const { nodes: list, clients: clientCount, isDark: dark } = stateRef.current;
      const dt = Math.min(now - last, 64);
      last = now;
      if (!reduceMotion) drift += dt * 0.00012;
      // A slow sway keeps the hub and nodes on the visible face instead of spinning them away.
      const yaw = -0.1 + Math.sin(drift) * 0.45;

      ctx.clearRect(0, 0, width, height);
      const radius = Math.min(width * 0.52, height * 0.62);
      const cx = width * 0.6;
      const cy = height * 0.5;
      const project = (p: Vec3) => ({ x: cx + p.x * radius, y: cy - p.y * radius, z: p.z });
      const dotRGB = dark ? '160, 176, 214' : '70, 84, 120';
      const accent = dark ? '96, 132, 255' : '47, 92, 240';
      const danger = '255, 77, 94';
      const spark = dark ? '255, 255, 255' : '20, 26, 44';

      const halo = ctx.createRadialGradient(cx, cy, radius * 0.2, cx, cy, radius * 1.05);
      halo.addColorStop(0, `rgba(${accent}, ${dark ? 0.1 : 0.06})`);
      halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(cx, cy, radius * 1.05, 0, Math.PI * 2);
      ctx.fill();

      for (const base of SPHERE) {
        const p = project(rotate(base, yaw));
        if (p.z <= 0.02) continue;
        ctx.fillStyle = `rgba(${dotRGB}, ${0.12 + p.z * 0.5})`;
        ctx.fillRect(p.x - 0.8, p.y - 0.8, 1.7, 1.7);
      }

      const hub = project(rotate(fromLatLon(HUB.lat, HUB.lon), yaw));
      const sparks = Math.min(MAX_CLIENT_SPARKS, Math.max(0, Math.round(clientCount)));
      for (let i = 0; i < sparks; i++) {
        const lat = HUB.lat + (hashUnit(`c${i}`, 1) - 0.5) * 0.7;
        const lon = HUB.lon + (hashUnit(`c${i}`, 2) - 0.5) * 0.9;
        const p = project(rotate(fromLatLon(lat, lon), yaw));
        if (p.z <= 0) continue;
        ctx.strokeStyle = `rgba(${accent}, ${0.1 + p.z * 0.25})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(hub.x, hub.y);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
        const twinkle = reduceMotion ? 1 : 0.6 + 0.4 * Math.sin(now / 700 + i);
        ctx.fillStyle = `rgba(${spark}, ${(0.45 + p.z * 0.5) * twinkle})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.font = "700 12px 'Manrope Variable', sans-serif";
      for (const node of list) {
        const lat = HUB.lat + (hashUnit(node.id, 3) - 0.5) * 1.6;
        const lon = HUB.lon + (hashUnit(node.id, 4) - 0.5) * 2.2;
        const p = project(rotate(fromLatLon(lat, lon), yaw));
        const front = p.z > 0;
        const alpha = front ? 0.35 + p.z * 0.65 : 0.12;
        const tone = node.online ? accent : danger;
        ctx.strokeStyle = `rgba(${tone}, ${alpha * (node.online ? 0.75 : 0.55)})`;
        ctx.lineWidth = node.online ? 1.3 : 1;
        ctx.setLineDash(node.online ? [] : [4, 5]);
        ctx.beginPath();
        ctx.moveTo(hub.x, hub.y);
        const mx = (hub.x + p.x) / 2;
        const my = (hub.y + p.y) / 2 - radius * 0.08;
        ctx.quadraticCurveTo(mx, my, p.x, p.y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = `rgba(${tone}, ${alpha})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, node.online ? 3.2 : 3.6, 0, Math.PI * 2);
        ctx.fill();
        if (!node.online && front) {
          const pulse = reduceMotion ? 0 : (now / 1400) % 1;
          ctx.strokeStyle = `rgba(${danger}, ${0.7 * (1 - pulse)})`;
          ctx.beginPath();
          ctx.arc(p.x, p.y, 7 + pulse * 10, 0, Math.PI * 2);
          ctx.stroke();
          ctx.fillStyle = `rgba(${danger}, 0.95)`;
          ctx.fillText(node.label, p.x + 13, p.y + 4);
        }
      }

      ctx.fillStyle = `rgba(${spark}, 0.95)`;
      ctx.beginPath();
      ctx.arc(hub.x, hub.y, 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(${accent}, 0.8)`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(hub.x, hub.y, 9, 0, Math.PI * 2);
      ctx.stroke();

      if (!reduceMotion && !document.hidden) frame = requestAnimationFrame(draw);
    };

    redrawRef.current = reduceMotion ? () => draw(performance.now()) : null;
    resize();
    const observer = new ResizeObserver(() => {
      resize();
      if (reduceMotion) draw(performance.now());
    });
    observer.observe(canvas);
    const onVisibility = () => {
      if (!document.hidden && !reduceMotion) {
        cancelAnimationFrame(frame);
        last = performance.now();
        frame = requestAnimationFrame(draw);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      redrawRef.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    stateRef.current = { nodes, clients, isDark };
    redrawRef.current?.();
  }, [nodes, clients, isDark]);

  return <canvas ref={canvasRef} className="pulse-globe" aria-hidden />;
}
