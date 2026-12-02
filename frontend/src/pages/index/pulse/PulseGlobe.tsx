import { useEffect, useLayoutEffect, useRef } from 'react';

import { hashUnit } from './format';
import { COUNTRY_CENTERS } from './countryCenters';
import { LAND_MASK, LAND_POINTS } from './landMask';

export interface GlobeNode {
  id: string;
  label: string;
  online: boolean;
  country?: string;
}

interface PulseGlobeProps {
  nodes: GlobeNode[];
  clients: number;
  hubCountry?: string;
  isDark: boolean;
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

const MAX_CLIENT_SPARKS = 56;
const AUTO_SPIN = 0.00006;
const DRAG_SPEED = 0.0055;
const PITCH_LIMIT = 1.1;

// The same Fibonacci lattice the land mask was rasterised on, split into land and sea.
const { LAND, SEA } = (() => {
  const bits = Uint8Array.from(atob(LAND_MASK), (c) => c.charCodeAt(0));
  const land: Vec3[] = [];
  const sea: Vec3[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < LAND_POINTS; i++) {
    const y = 1 - (i / (LAND_POINTS - 1)) * 2;
    const r = Math.sqrt(1 - y * y);
    const theta = golden * i;
    const p = { x: Math.cos(theta) * r, y, z: Math.sin(theta) * r };
    if (bits[i >> 3] & (1 << (i & 7))) land.push(p);
    else if (i % 5 === 0) sea.push(p);
  }
  return { LAND: land, SEA: sea };
})();

function landPoint(seed: string, salt: number): Vec3 {
  return LAND[Math.floor(hashUnit(seed, salt) * LAND.length)];
}

// Same axes the land mask was rasterised with: lng 0 faces +z, lng 90 faces +x.
function latLngPoint(lat: number, lng: number): Vec3 {
  const phi = (lat * Math.PI) / 180;
  const lambda = (lng * Math.PI) / 180;
  return {
    x: Math.cos(phi) * Math.sin(lambda),
    y: Math.sin(phi),
    z: Math.cos(phi) * Math.cos(lambda),
  };
}

// A small per-node offset keeps several nodes in one country from stacking on one dot.
function countryPoint(country: string | undefined, seed: string): Vec3 | null {
  const center = country ? COUNTRY_CENTERS[country.toUpperCase()] : undefined;
  if (!center) return null;
  const spread = 1.6;
  return latLngPoint(
    center[0] + (hashUnit(seed, 11) - 0.5) * spread,
    center[1] + (hashUnit(seed, 13) - 0.5) * spread,
  );
}

function rotate(p: Vec3, yaw: number, pitch: number): Vec3 {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const x = p.x * cy + p.z * sy;
  const z = -p.x * sy + p.z * cy;
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  return { x, y: p.y * cp - z * sp, z: p.y * sp + z * cp };
}

// Lifted great-circle midpoint, so links arc over the surface instead of cutting through it.
function arcMid(a: Vec3, b: Vec3): Vec3 {
  const m = { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
  const len = Math.hypot(m.x, m.y, m.z) || 1;
  const lift = 1.18;
  return { x: (m.x / len) * lift, y: (m.y / len) * lift, z: (m.z / len) * lift };
}

export default function PulseGlobe({ nodes, clients, hubCountry = '', isDark }: PulseGlobeProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef({ nodes, clients, hubCountry, isDark });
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
    let last = performance.now();
    // Start over Europe (yaw = -longitude, pitch = latitude); the user can spin it anywhere.
    let yaw = -0.3;
    let pitch = 0.6;
    let velocity = { yaw: 0, pitch: 0 };
    let drag: { x: number; y: number; id: number } | null = null;
    let aimed = false;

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
      const {
        nodes: list,
        clients: clientCount,
        hubCountry: home,
        isDark: dark,
      } = stateRef.current;
      const homeCenter = COUNTRY_CENTERS[home.toUpperCase()];
      // Turn to the panel's own country once it is known, unless the user already spun the globe.
      if (!aimed && homeCenter) {
        aimed = true;
        yaw = (-homeCenter[1] * Math.PI) / 180;
        pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, (homeCenter[0] * Math.PI) / 180));
      }
      const dt = Math.min(now - last, 64);
      last = now;
      if (!drag) {
        yaw += velocity.yaw;
        pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, pitch + velocity.pitch));
        velocity = { yaw: velocity.yaw * 0.94, pitch: velocity.pitch * 0.94 };
        if (!reduceMotion && Math.abs(velocity.yaw) < 0.0005) yaw += dt * AUTO_SPIN;
      }

      ctx.clearRect(0, 0, width, height);
      const radius = Math.min(width * 0.46, height * 0.58);
      const cx = width * 0.6;
      const cy = height * 0.5;
      const project = (p: Vec3) => {
        const r = rotate(p, yaw, pitch);
        return { x: cx + r.x * radius, y: cy - r.y * radius, z: r.z };
      };
      const landRGB = dark ? '178, 194, 232' : '58, 72, 110';
      const seaRGB = dark ? '120, 136, 180' : '110, 122, 160';
      const accent = dark ? '96, 132, 255' : '47, 92, 240';
      const danger = '255, 77, 94';
      const spark = dark ? '255, 255, 255' : '20, 26, 44';

      const halo = ctx.createRadialGradient(cx, cy, radius * 0.6, cx, cy, radius * 1.18);
      halo.addColorStop(0, `rgba(${accent}, 0)`);
      halo.addColorStop(0.82, `rgba(${accent}, ${dark ? 0.16 : 0.1})`);
      halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(cx, cy, radius * 1.18, 0, Math.PI * 2);
      ctx.fill();

      const body = ctx.createRadialGradient(
        cx - radius * 0.35,
        cy - radius * 0.4,
        radius * 0.1,
        cx,
        cy,
        radius,
      );
      body.addColorStop(0, dark ? 'rgba(40, 52, 90, 0.55)' : 'rgba(255, 255, 255, 0.9)');
      body.addColorStop(1, dark ? 'rgba(8, 10, 18, 0.9)' : 'rgba(222, 228, 242, 0.9)');
      ctx.fillStyle = body;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.fill();

      for (const base of SEA) {
        const p = project(base);
        if (p.z <= 0) continue;
        ctx.fillStyle = `rgba(${seaRGB}, ${0.05 + p.z * 0.12})`;
        ctx.fillRect(p.x - 0.6, p.y - 0.6, 1.2, 1.2);
      }
      for (const base of LAND) {
        const p = project(base);
        if (p.z <= 0) continue;
        ctx.fillStyle = `rgba(${landRGB}, ${0.18 + p.z * 0.7})`;
        ctx.fillRect(p.x - 0.9, p.y - 0.9, 1.8, 1.8);
      }

      const hubBase = homeCenter
        ? latLngPoint(homeCenter[0], homeCenter[1])
        : landPoint('panel-hub', 7);
      const hub = project(hubBase);
      const sparks = Math.min(MAX_CLIENT_SPARKS, Math.max(0, Math.round(clientCount)));
      for (let i = 0; i < sparks; i++) {
        const p = project(landPoint(`c${i}`, 1));
        if (p.z <= 0) continue;
        const twinkle = reduceMotion ? 1 : 0.55 + 0.45 * Math.sin(now / 650 + i);
        ctx.fillStyle = `rgba(${spark}, ${(0.4 + p.z * 0.55) * twinkle})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 1.9, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.font = "700 12px 'Manrope Variable', sans-serif";
      for (const node of list) {
        const base = countryPoint(node.country, node.id) ?? landPoint(node.id, 3);
        const p = project(base);
        const mid = project(arcMid(hubBase, base));
        const front = p.z > 0;
        const tone = node.online ? accent : danger;
        if (hub.z > -0.2 && p.z > -0.2) {
          ctx.strokeStyle = `rgba(${tone}, ${node.online ? 0.55 : 0.45})`;
          ctx.lineWidth = node.online ? 1.3 : 1;
          ctx.setLineDash(node.online ? [] : [4, 5]);
          ctx.beginPath();
          ctx.moveTo(hub.x, hub.y);
          ctx.quadraticCurveTo(
            2 * mid.x - (hub.x + p.x) / 2,
            2 * mid.y - (hub.y + p.y) / 2,
            p.x,
            p.y,
          );
          ctx.stroke();
          ctx.setLineDash([]);
        }
        if (!front) continue;
        ctx.fillStyle = `rgba(${tone}, ${0.45 + p.z * 0.55})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, node.online ? 3.4 : 3.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = node.online ? `rgba(${landRGB}, 0.9)` : `rgba(${danger}, 0.95)`;
        ctx.fillText(node.label, p.x + 9, p.y + 4);
        if (!node.online && !reduceMotion) {
          const pulse = (now / 1400) % 1;
          ctx.strokeStyle = `rgba(${danger}, ${0.7 * (1 - pulse)})`;
          ctx.beginPath();
          ctx.arc(p.x, p.y, 7 + pulse * 10, 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      if (hub.z > 0) {
        ctx.fillStyle = `rgba(${spark}, 0.95)`;
        ctx.beginPath();
        ctx.arc(hub.x, hub.y, 4.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = `rgba(${accent}, 0.85)`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(hub.x, hub.y, 9, 0, Math.PI * 2);
        ctx.stroke();
      }

      const moving = drag || Math.abs(velocity.yaw) + Math.abs(velocity.pitch) > 0.0001;
      if ((!reduceMotion || moving) && !document.hidden) frame = requestAnimationFrame(draw);
    };

    const kick = () => {
      cancelAnimationFrame(frame);
      last = performance.now();
      frame = requestAnimationFrame(draw);
    };

    const onDown = (event: PointerEvent) => {
      aimed = true;
      drag = { x: event.clientX, y: event.clientY, id: event.pointerId };
      velocity = { yaw: 0, pitch: 0 };
      canvas.setPointerCapture(event.pointerId);
      canvas.classList.add('is-dragging');
      kick();
    };
    const onMove = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id) return;
      const dYaw = (event.clientX - drag.x) * DRAG_SPEED;
      const dPitch = (event.clientY - drag.y) * DRAG_SPEED;
      yaw += dYaw;
      pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, pitch + dPitch));
      velocity = { yaw: dYaw, pitch: dPitch };
      drag = { ...drag, x: event.clientX, y: event.clientY };
    };
    const onUp = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id) return;
      drag = null;
      canvas.classList.remove('is-dragging');
      kick();
    };
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);

    redrawRef.current = reduceMotion ? () => draw(performance.now()) : null;
    resize();
    const observer = new ResizeObserver(() => {
      resize();
      if (reduceMotion) draw(performance.now());
    });
    observer.observe(canvas);
    const onVisibility = () => {
      if (!document.hidden) kick();
    };
    document.addEventListener('visibilitychange', onVisibility);
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      redrawRef.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    stateRef.current = { nodes, clients, hubCountry, isDark };
    redrawRef.current?.();
  }, [nodes, clients, hubCountry, isDark]);

  return <canvas ref={canvasRef} className="pulse-globe" aria-hidden />;
}
