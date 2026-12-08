import { useEffect, useRef, useState } from 'react';

export const DEFAULT_BG_THEME = 'christmas-newyear';

export const THEME_PRESETS = [
  {
    id: 'christmas-newyear',
    name: 'Christmas & New Year',
    subtitle: 'Falling Christmas Stars, 3D Snow & 2027 Fireworks',
    swatch: 'from-red-500 via-emerald-400 to-amber-300',
    dotClass: 'bg-amber-400',
    baseBg: 'bg-[#070b0a]',
    auraTop: 'from-rose-600/24 via-amber-400/16 to-transparent',
    auraMid: 'from-emerald-600/22 via-amber-300/14 to-transparent',
    auraBot: 'from-amber-500/18 via-rose-600/12 to-transparent',
  },
  {
    id: 'royal-violet',
    name: 'Royal Violet',
    subtitle: '3D Wave Terrain & Starlight Polyhedron',
    swatch: 'from-violet-500 via-fuchsia-500 to-amber-300',
    dotClass: 'bg-violet-400',
    baseBg: 'bg-[#070414]',
    auraTop: 'from-violet-600/24 via-fuchsia-500/14 to-transparent',
    auraMid: 'from-amber-400/14 via-purple-500/12 to-transparent',
    auraBot: 'from-indigo-700/18 via-pink-500/10 to-transparent',
  },
  {
    id: 'emerald-gold',
    name: 'Emerald Gold',
    subtitle: '3D Fibonacci Helix & Golden Towers',
    swatch: 'from-emerald-400 via-teal-400 to-amber-400',
    dotClass: 'bg-emerald-400',
    baseBg: 'bg-[#030c0a]',
    auraTop: 'from-emerald-500/22 via-teal-500/14 to-transparent',
    auraMid: 'from-amber-500/16 via-emerald-500/10 to-transparent',
    auraBot: 'from-emerald-700/18 via-amber-400/10 to-transparent',
  },
  {
    id: 'crimson-vortex',
    name: 'Crimson Vortex',
    subtitle: '3D Shockwave Funnel & Comet Flow',
    swatch: 'from-rose-500 via-red-500 to-amber-400',
    dotClass: 'bg-rose-400',
    baseBg: 'bg-[#0d0408]',
    auraTop: 'from-rose-600/22 via-orange-500/12 to-transparent',
    auraMid: 'from-amber-500/16 via-rose-500/12 to-transparent',
    auraBot: 'from-rose-800/18 via-orange-400/10 to-transparent',
  },
  {
    id: 'electric-blue',
    name: 'Electric Blue',
    subtitle: '3D Gann Gyro & Quant Grid',
    swatch: 'from-blue-500 via-cyan-400 to-indigo-500',
    dotClass: 'bg-cyan-400',
    baseBg: 'bg-[#040714]',
    auraTop: 'from-blue-600/20 via-cyan-500/12 to-transparent',
    auraMid: 'from-indigo-600/18 via-cyan-400/10 to-transparent',
    auraBot: 'from-blue-700/16 via-sky-500/10 to-transparent',
  },
];

function projectPoint(x, y, z, width, height, fov = 560) {
  const scale = fov / Math.max(40, fov + z);
  return {
    x: width * 0.5 + x * scale,
    y: height * 0.5 + y * scale,
    scale,
  };
}

function rotate3D(x, y, z, rx, ry, rz = 0) {
  const cosX = Math.cos(rx);
  const sinX = Math.sin(rx);
  const y1 = y * cosX - z * sinX;
  const z1 = y * sinX + z * cosX;

  const cosY = Math.cos(ry);
  const sinY = Math.sin(ry);
  const x2 = x * cosY + z1 * sinY;
  const z2 = -x * sinY + z1 * cosY;

  if (!rz) return { x: x2, y: y1, z: z2 };
  const cosZ = Math.cos(rz);
  const sinZ = Math.sin(rz);
  return {
    x: x2 * cosZ - y1 * sinZ,
    y: x2 * sinZ + y1 * cosZ,
    z: z2,
  };
}

export default function MarketBackground3D({
  theme = DEFAULT_BG_THEME,
  biasMood = 'NEUTRAL',
}) {
  const canvasRef = useRef(null);
  const themeRef = useRef(theme);
  const moodRef = useRef(biasMood);
  themeRef.current = theme;
  moodRef.current = biasMood;
  const [reduceMotionOverride, setReduceMotionOverride] = useState(() =>
    typeof document !== 'undefined' &&
    document.documentElement.classList.contains('a11y-reduce-motion')
  );

  useEffect(() => {
    const onA11yChange = (e) => {
      setReduceMotionOverride(Boolean(e?.detail?.reduceMotion));
    };
    window.addEventListener('gt:a11y-change', onA11yChange);
    return () => window.removeEventListener('gt:a11y-change', onA11yChange);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    const prefersReduced =
      reduceMotionOverride ||
      (typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    window.addEventListener('resize', resize);

    const pointer = { targetX: 0, targetY: 0, curX: 0, curY: 0 };
    let scrollY = window.scrollY || 0;

    const onPointerMove = (e) => {
      pointer.targetX = (e.clientX / Math.max(1, width) - 0.5) * 2;
      pointer.targetY = (e.clientY / Math.max(1, height) - 0.5) * 2;
    };
    const onScroll = () => {
      scrollY = window.scrollY || 0;
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });

    // Shared 3D Warp Stars / Liquidity Sparks
    const stars = Array.from({ length: 65 }, () => ({
      x: (Math.random() - 0.5) * 1600,
      y: (Math.random() - 0.5) * 950,
      z: 40 + Math.random() * 880,
      speed: 1.4 + Math.random() * 2.2,
      size: 1.1 + Math.random() * 1.9,
      gold: Math.random() > 0.55,
    }));

    // 3D Skyline Towers (for Emerald Gold)
    const towers = Array.from({ length: 24 }, (_, idx) => {
      const col = (idx % 12) - 5.5;
      const row = Math.floor(idx / 12);
      return {
        x: col * 155 + (row === 1 ? 65 : 0),
        z: 180 + row * 240,
        baseH: 70 + ((idx * 37) % 135),
        phase: idx * 0.65,
        isGold: idx % 4 === 0,
      };
    });

    // 3D Falling Christmas Stars & Winter Snowflakes (for Christmas & New Year)
    const snowflakes = Array.from({ length: 65 }, () => ({
      x: (Math.random() - 0.5) * 1650,
      y: (Math.random() - 0.5) * 1000,
      z: 40 + Math.random() * 820,
      fallSpeed: 0.65 + Math.random() * 1.15,
      swayOffset: Math.random() * Math.PI * 2,
      size: 1.2 + Math.random() * 2.0,
      warmGold: Math.random() > 0.7,
    }));

    const fallingChristmasStars = Array.from({ length: 42 }, (_, idx) => {
      const palette = ['253, 224, 71', '251, 191, 36', '255, 255, 255', '251, 113, 133'];
      return {
        x: (Math.random() - 0.5) * 1680,
        y: (Math.random() - 0.5) * 1040,
        z: 40 + Math.random() * 740,
        fallSpeed: 0.95 + Math.random() * 1.65,
        swayOffset: Math.random() * Math.PI * 2,
        rot: Math.random() * Math.PI * 2,
        rotSpeed: (Math.random() > 0.5 ? 1 : -1) * (0.008 + Math.random() * 0.018),
        outerRadius: 5.5 + Math.random() * 6.5,
        points: idx % 3 === 0 ? 4 : 5,
        colorRgb: palette[idx % palette.length],
        twinkleOffset: Math.random() * Math.PI * 2,
      };
    });

    const shootingChristmasStars = Array.from({ length: 4 }, (_, idx) => ({
      x: -700 + Math.random() * 1200,
      y: -480 + Math.random() * 260,
      z: 120 + idx * 110,
      vx: 3.2 + Math.random() * 2.4,
      vy: 2.2 + Math.random() * 1.8,
      tailLen: 46 + Math.random() * 34,
      delayFrames: idx * 140,
    }));

    // 3D Candles & Crystal Geometry (for Electric Blue / Violet)
    const candles = Array.from({ length: 16 }, (_, i) => ({
      x: ((i % 8) - 3.5) * 210 + (Math.random() - 0.5) * 60,
      y: (Math.floor(i / 8) === 0 ? -1 : 1) * 115 + (Math.random() - 0.5) * 110,
      z: 80 + i * 42,
      bodyH: 36 + Math.random() * 48,
      wickH: 72 + Math.random() * 62,
      halfW: 8 + Math.random() * 5,
      isBull: i % 3 !== 1,
      speedZ: 0.3 + Math.random() * 0.3,
      phase: Math.random() * Math.PI * 2,
    }));

    const octaVertices = [
      [0, -1, 0], [1, 0, 0], [0, 0, 1], [-1, 0, 0], [0, 0, -1], [0, 1, 0],
    ];
    const octaEdges = [
      [0, 1], [0, 2], [0, 3], [0, 4],
      [5, 1], [5, 2], [5, 3], [5, 4],
      [1, 2], [2, 3], [3, 4], [4, 1],
    ];
    const cubeVertices = [
      [-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1],
      [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1],
    ];
    const cubeEdges = [
      [0, 1], [1, 2], [2, 3], [3, 0],
      [4, 5], [5, 6], [6, 7], [7, 4],
      [0, 4], [1, 5], [2, 6], [3, 7],
    ];

    let rafId = 0;
    let time = 0;

    const renderStars = (primaryRgb, accentRgb, camX, camY, tiltY) => {
      for (const s of stars) {
        const prevZ = s.z;
        if (!prefersReduced) {
          s.z -= s.speed;
          if (s.z < 10) {
            s.z = 900;
            s.x = (Math.random() - 0.5) * 1600;
            s.y = (Math.random() - 0.5) * 950;
          }
        }
        const sx = s.x + camX * -65;
        const sy = s.y + camY * -40 - tiltY * 0.3;
        const pNow = projectPoint(sx, sy, s.z, width, height, 520);
        const pPrev = projectPoint(sx, sy, Math.min(920, prevZ + 18), width, height, 520);
        const alpha = Math.max(0.08, Math.min(0.75, 1 - s.z / 920));
        const rgb = s.gold ? accentRgb : primaryRgb;

        ctx.strokeStyle = `rgba(${rgb}, ${alpha * 0.45})`;
        ctx.lineWidth = Math.max(0.7, s.size * pNow.scale);
        ctx.beginPath();
        ctx.moveTo(pPrev.x, pPrev.y);
        ctx.lineTo(pNow.x, pNow.y);
        ctx.stroke();

        ctx.fillStyle = `rgba(${rgb}, ${alpha})`;
        ctx.beginPath();
        ctx.arc(pNow.x, pNow.y, Math.max(0.8, s.size * pNow.scale), 0, Math.PI * 2);
        ctx.fill();
      }
    };

    // THEME 1: SOVEREIGN EMERALD GOLD — 3D Fibonacci Double Helix + Golden Horizon Towers
    const renderEmeraldGold = (camX, camY, camYaw, camPitch, scrollTilt) => {
      renderStars('16, 185, 129', '251, 191, 36', camX, camY, scrollTilt);

      // 1A. 3D Extruded Market Skyline Towers near horizon
      const baseFloorY = 275 - scrollTilt * 0.28;
      for (const t of towers) {
        const wave = Math.sin(time * 1.4 + t.phase) * 26;
        const topY = baseFloorY - (t.baseH + wave);
        const tx = t.x + camX * -55;
        const barW = 28;
        const topP = projectPoint(tx, topY, t.z, width, height, 520);
        const botP = projectPoint(tx, baseFloorY, t.z, width, height, 520);
        const rightTop = projectPoint(tx + barW, topY, t.z, width, height, 520);
        const sideShift = 10 * topP.scale;
        const w = Math.max(6, rightTop.x - topP.x);
        const h = Math.max(10, botP.y - topP.y);
        const fade = Math.max(0.08, 0.34 - t.z / 2000);
        const rgb = t.isGold ? '251, 191, 36' : '16, 185, 129';

        const grad = ctx.createLinearGradient(topP.x, topP.y, topP.x, botP.y);
        grad.addColorStop(0, `rgba(${rgb}, ${fade * 0.95})`);
        grad.addColorStop(1, `rgba(${rgb}, 0.02)`);

        ctx.fillStyle = grad;
        ctx.strokeStyle = `rgba(${rgb}, ${fade * 1.4})`;
        ctx.lineWidth = 1;
        ctx.fillRect(topP.x, topP.y, w, h);
        ctx.strokeRect(topP.x, topP.y, w, h);

        // 3D isometric side facet
        ctx.fillStyle = `rgba(${rgb}, ${fade * 0.32})`;
        ctx.beginPath();
        ctx.moveTo(topP.x + w, topP.y);
        ctx.lineTo(topP.x + w + sideShift, topP.y - sideShift * 0.55);
        ctx.lineTo(topP.x + w + sideShift, botP.y - sideShift * 0.55);
        ctx.lineTo(topP.x + w, botP.y);
        ctx.closePath();
        ctx.fill();
      }

      // 1B. 3D Dual Fibonacci Volatility Helix sweeping diagonally across viewport
      const steps = 64;
      const helixCenterY = -45 - scrollTilt * 0.2;
      const ptsA = [];
      const ptsB = [];

      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const angle = u * Math.PI * 3.4 - time * 1.25;
        const hx = (u - 0.5) * Math.max(900, width * 0.98) + camX * -45;
        const radius = 85 + Math.sin(u * Math.PI) * 55;

        const r1 = rotate3D(hx, Math.sin(angle) * radius, Math.cos(angle) * radius, camPitch * 0.6 + 0.2, camYaw * 0.6, -0.16);
        const r2 = rotate3D(hx, Math.sin(angle + Math.PI) * radius, Math.cos(angle + Math.PI) * radius, camPitch * 0.6 + 0.2, camYaw * 0.6, -0.16);

        ptsA.push(projectPoint(r1.x, helixCenterY + r1.y + camY * -25, 220 + r1.z, width, height, 560));
        ptsB.push(projectPoint(r2.x, helixCenterY + r2.y + camY * -25, 220 + r2.z, width, height, 560));
      }

      // Connecting DNA volatility rungs
      ctx.lineWidth = 1;
      for (let i = 0; i <= steps; i += 3) {
        const a = ptsA[i];
        const b = ptsB[i];
        ctx.strokeStyle = 'rgba(251, 191, 36, 0.2)';
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();

        ctx.fillStyle = 'rgba(52, 211, 153, 0.65)';
        ctx.beginPath();
        ctx.arc(a.x, a.y, 2.2 * a.scale, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = 'rgba(251, 191, 36, 0.65)';
        ctx.beginPath();
        ctx.arc(b.x, b.y, 2.2 * b.scale, 0, Math.PI * 2);
        ctx.fill();
      }

      // Strand A (Emerald Silk Ribbon)
      ctx.strokeStyle = 'rgba(16, 185, 129, 0.48)';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ptsA.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.stroke();

      // Strand B (Liquid Gold Ribbon)
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.45)';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ptsB.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.stroke();
    };

    // THEME 2: CRIMSON VORTEX — 3D Swirl Order-Flow Funnel & Pulse Shockwaves
    const renderCrimsonVortex = (camX, camY, camYaw, camPitch, scrollTilt) => {
      renderStars('244, 63, 94', '251, 146, 60', camX, camY, scrollTilt);

      const cx = (width > 900 ? width * 0.22 : 0) + camX * -40;
      const cy = -35 + camY * -30 - scrollTilt * 0.2;
      const ringCount = 15;

      for (let r = 0; r < ringCount; r++) {
        const progress = ((r / ringCount) + time * 0.14) % 1;
        const depth = 60 + progress * 680;
        const radius = 55 + progress * Math.min(width, height) * 0.44;
        const twist = time * 0.55 + progress * 1.6;
        const alpha = (1 - progress) * 0.36;
        const rgb = r % 3 === 0 ? '251, 146, 60' : '244, 63, 94';

        ctx.strokeStyle = `rgba(${rgb}, ${alpha})`;
        ctx.lineWidth = Math.max(0.8, (1 - progress) * 2.2);
        ctx.beginPath();
        const segs = 48;
        let sparkPt = null;

        for (let s = 0; s <= segs; s++) {
          const theta = (s / segs) * Math.PI * 2 + twist;
          const wobble = Math.sin(theta * 3 + time * 2) * 8;
          const rot = rotate3D(
            Math.cos(theta) * (radius + wobble),
            Math.sin(theta) * (radius + wobble),
            0,
            0.95 + camPitch * 0.7,
            camYaw * 0.7,
            twist * 0.35
          );
          const p = projectPoint(cx + rot.x, cy + rot.y, depth + rot.z, width, height, 520);
          if (s === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
          if (s === r * 3) sparkPt = p;
        }
        ctx.stroke();

        if (sparkPt) {
          ctx.fillStyle = `rgba(253, 186, 116, ${Math.min(0.85, alpha * 2.4)})`;
          ctx.beginPath();
          ctx.arc(sparkPt.x, sparkPt.y, 2.5 * sparkPt.scale, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    };

    // THEME 3: ROYAL VIOLET — 3D Undulating Wave Mesh Terrain & Twin Polyhedron
    const renderRoyalViolet = (camX, camY, camYaw, camPitch, scrollTilt) => {
      renderStars('168, 85, 247', '250, 204, 21', camX, camY, scrollTilt);

      // 3A. Rolling 3D Topological Wave Terrain Grid
      const cols = 22;
      const rows = 14;
      const floorY = 185 - scrollTilt * 0.25;
      const meshPts = [];

      for (let r = 0; r < rows; r++) {
        const rowPts = [];
        const wz = 40 + r * 62;
        for (let c = 0; c < cols; c++) {
          const wx = (c - (cols - 1) / 2) * 95 + camX * -45;
          const elev =
            Math.sin(c * 0.42 + time * 1.45 + r * 0.32) * 28 +
            Math.cos(r * 0.55 - time * 1.1) * 18;
          rowPts.push(projectPoint(wx, floorY + elev + camY * -18, wz, width, height, 480));
        }
        meshPts.push(rowPts);
      }

      for (let r = 0; r < rows; r++) {
        const alpha = Math.max(0.05, 0.28 - r * 0.017);
        ctx.strokeStyle = r % 2 === 0 ? `rgba(168, 85, 247, ${alpha})` : `rgba(236, 72, 153, ${alpha * 0.9})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        meshPts[r].forEach((p, c) => (c === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.stroke();
      }

      for (let c = 0; c < cols; c += 2) {
        ctx.strokeStyle = 'rgba(139, 92, 246, 0.14)';
        ctx.beginPath();
        for (let r = 0; r < rows; r++) {
          const p = meshPts[r][c];
          if (r === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();
      }

      // 3B. Floating Glowing Violet Diamond Core
      const coreR = Math.min(width, height) * 0.14;
      const cx = (width > 900 ? width * 0.22 : 0) + camX * -30;
      const cy = -height * 0.12 + camY * -25 - scrollTilt * 0.2;
      const oct = octaVertices.map(([vx, vy, vz]) => {
        const r = rotate3D(vx * coreR, vy * coreR, vz * coreR, -time * 0.4 + camPitch, time * 0.55 + camYaw, 0.35);
        return projectPoint(cx + r.x, cy + r.y, 180 + r.z, width, height);
      });
      ctx.strokeStyle = 'rgba(232, 121, 249, 0.42)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      for (const [a, b] of octaEdges) {
        ctx.moveTo(oct[a].x, oct[a].y);
        ctx.lineTo(oct[b].x, oct[b].y);
      }
      ctx.stroke();
    };

    // THEME 4: CLASSIC ELECTRIC BLUE — 3D Quant Grid + Gann Cube & Candles
    const renderElectricBlue = (camX, camY, camYaw, camPitch, scrollTilt) => {
      renderStars('56, 189, 248', '129, 140, 248', camX, camY, scrollTilt);

      const floorY = 230 - scrollTilt * 0.35;
      const gridCols = 14;
      const zMin = -180;
      const zMax = 920;
      const scrollPhase = (time * 95) % 90;

      ctx.lineWidth = 1;
      for (let i = -gridCols; i <= gridCols; i++) {
        const worldX = i * 115 + camX * -45;
        const pNear = projectPoint(worldX, floorY, zMin, width, height, 480);
        const pFar = projectPoint(worldX, floorY, zMax, width, height, 480);
        const fade = Math.max(0.03, 0.22 - Math.abs(i) * 0.012);
        const grad = ctx.createLinearGradient(pNear.x, pNear.y, pFar.x, pFar.y);
        grad.addColorStop(0, `rgba(56, 189, 248, ${fade})`);
        grad.addColorStop(1, 'rgba(59, 130, 246, 0)');
        ctx.strokeStyle = grad;
        ctx.beginPath();
        ctx.moveTo(pNear.x, pNear.y);
        ctx.lineTo(pFar.x, pFar.y);
        ctx.stroke();
      }

      for (let r = 0; r < 12; r++) {
        const z = zMax - (r * 90 + scrollPhase);
        if (z < zMin) continue;
        const alpha = Math.max(0, (1 - (z - zMin) / (zMax - zMin)) * 0.2);
        ctx.strokeStyle = `rgba(56, 189, 248, ${alpha})`;
        ctx.beginPath();
        for (let i = -gridCols; i <= gridCols; i++) {
          const wx = i * 115 + camX * -45;
          const pt = projectPoint(wx, floorY + Math.sin(i * 0.45 + time * 1.4 + r * 0.5) * 10, z, width, height, 480);
          if (i === -gridCols) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        }
        ctx.stroke();
      }

      for (const c of candles) {
        if (!prefersReduced) {
          c.z -= c.speedZ;
          if (c.z < -60) c.z = 740;
        }
      }
      const sorted = [...candles].sort((a, b) => b.z - a.z);
      for (const c of sorted) {
        const cx = c.x + camX * -55;
        const cy = c.y + Math.sin(time + c.phase) * 14 + camY * -30 - scrollTilt * 0.25;
        const depthFade = Math.max(0.05, Math.min(0.32, (1 - (c.z + 60) / 820) * 0.34));
        const topWick = projectPoint(cx, cy - c.wickH * 0.5, c.z, width, height);
        const botWick = projectPoint(cx, cy + c.wickH * 0.5, c.z, width, height);
        const topLeft = projectPoint(cx - c.halfW, cy - c.bodyH * 0.5, c.z, width, height);
        const botRight = projectPoint(cx + c.halfW, cy + c.bodyH * 0.5, c.z, width, height);
        const col = c.isBull ? '16, 185, 129' : '244, 63, 94';
        const rim = c.isBull ? '52, 211, 153' : '251, 113, 133';
        ctx.strokeStyle = `rgba(${rim}, ${depthFade})`;
        ctx.beginPath();
        ctx.moveTo(topWick.x, topWick.y);
        ctx.lineTo(botWick.x, botWick.y);
        ctx.stroke();
        ctx.fillStyle = `rgba(${col}, ${depthFade * 0.4})`;
        ctx.fillRect(topLeft.x, topLeft.y, Math.max(4, botRight.x - topLeft.x), Math.max(8, botRight.y - topLeft.y));
        ctx.strokeRect(topLeft.x, topLeft.y, Math.max(4, botRight.x - topLeft.x), Math.max(8, botRight.y - topLeft.y));
      }

      const coreRadius = Math.min(width, height) * 0.14;
      const coreCenterX = (width > 900 ? width * 0.24 : 0) + camX * -30;
      const coreCenterY = -height * 0.1 + camY * -25 - scrollTilt * 0.22;
      const projCube = cubeVertices.map(([vx, vy, vz]) => {
        const r = rotate3D(vx * coreRadius, vy * coreRadius, vz * coreRadius, time * 0.28 + camPitch, time * 0.42 + camYaw, time * 0.16);
        return projectPoint(coreCenterX + r.x, coreCenterY + r.y, 180 + r.z, width, height);
      });
      ctx.strokeStyle = 'rgba(129, 140, 248, 0.26)';
      ctx.beginPath();
      for (const [a, b] of cubeEdges) {
        ctx.moveTo(projCube[a].x, projCube[a].y);
        ctx.lineTo(projCube[b].x, projCube[b].y);
      }
      ctx.stroke();
    };

    const drawStarShape = (cx, cy, spikes, outerR, innerR, rotation = 0) => {
      let angle = -Math.PI / 2 + rotation;
      const step = Math.PI / spikes;
      ctx.beginPath();
      for (let i = 0; i < spikes * 2; i += 1) {
        const radius = i % 2 === 0 ? outerR : innerR;
        const px = cx + Math.cos(angle) * radius;
        const py = cy + Math.sin(angle) * radius;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
        angle += step;
      }
      ctx.closePath();
    };

    // THEME 5: CHRISTMAS & NEW YEAR — Falling Christmas Stars, Snow, Pine Helix & 2027 Fireworks
    const renderChristmasNewYear = (camX, camY, camYaw, camPitch, scrollTilt) => {
      renderStars('251, 191, 36', '248, 113, 113', camX, camY, scrollTilt);

      // Gentle falling 3D snow crystals
      for (const flake of snowflakes) {
        if (!prefersReduced) {
          flake.y += flake.fallSpeed;
          if (flake.y > 540) {
            flake.y = -520;
            flake.x = (Math.random() - 0.5) * 1650;
          }
        }
        const driftX = flake.x + Math.sin(time * 0.9 + flake.swayOffset) * 24 + camX * -55;
        const driftY = flake.y + camY * -32 - scrollTilt * 0.25;
        const p = projectPoint(driftX, driftY, flake.z, width, height, 520);
        const alpha = Math.max(0.14, Math.min(0.62, 1 - flake.z / 920));
        const r = Math.max(1, flake.size * p.scale);

        ctx.fillStyle = flake.warmGold
          ? `rgba(252, 211, 77, ${alpha * 0.7})`
          : `rgba(248, 250, 252, ${alpha * 0.65})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
      }

      // Falling rotating 4-point & 5-point glowing Christmas stars across viewport depth
      for (const star of fallingChristmasStars) {
        if (!prefersReduced) {
          star.y += star.fallSpeed;
          star.rot += star.rotSpeed;
          if (star.y > 560) {
            star.y = -540;
            star.x = (Math.random() - 0.5) * 1680;
          }
        }
        const sx = star.x + Math.sin(time * 1.15 + star.swayOffset) * 28 + camX * -60;
        const sy = star.y + camY * -36 - scrollTilt * 0.28;
        const p = projectPoint(sx, sy, star.z, width, height, 520);
        const twinkle = 0.72 + 0.28 * Math.sin(time * 3.1 + star.twinkleOffset);
        const alpha = Math.max(0.18, Math.min(0.88, (1 - star.z / 860) * twinkle));
        const outerR = Math.max(2.4, star.outerRadius * p.scale);
        const innerR = outerR * (star.points === 4 ? 0.34 : 0.44);

        // Soft starlight glow halo
        ctx.fillStyle = `rgba(${star.colorRgb}, ${alpha * 0.16})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, outerR * 1.75, 0, Math.PI * 2);
        ctx.fill();

        // Crisp falling star body + rim
        drawStarShape(ctx, p.x, p.y, star.points, outerR, innerR, star.rot);
        ctx.fillStyle = `rgba(${star.colorRgb}, ${alpha * 0.85})`;
        ctx.fill();
        ctx.strokeStyle = `rgba(255, 255, 255, ${alpha * 0.45})`;
        ctx.lineWidth = 0.7;
        ctx.stroke();
      }

      // Diagonal shooting Christmas stars streaking gently down
      for (const meteor of shootingChristmasStars) {
        if (!prefersReduced) {
          if (meteor.delayFrames > 0) {
            meteor.delayFrames -= 1;
          } else {
            meteor.x += meteor.vx;
            meteor.y += meteor.vy;
            if (meteor.y > 540 || meteor.x > 960) {
              meteor.x = -860 + Math.random() * 1100;
              meteor.y = -520 - Math.random() * 140;
              meteor.delayFrames = 90 + Math.floor(Math.random() * 160);
            }
          }
        }
        if (meteor.delayFrames > 0) continue;
        const mx = meteor.x + camX * -50;
        const my = meteor.y + camY * -30 - scrollTilt * 0.2;
        const pHead = projectPoint(mx, my, meteor.z, width, height, 520);
        const pTail = projectPoint(
          mx - meteor.vx * meteor.tailLen * 0.42,
          my - meteor.vy * meteor.tailLen * 0.42,
          meteor.z,
          width,
          height,
          520
        );
        const grad = ctx.createLinearGradient(pTail.x, pTail.y, pHead.x, pHead.y);
        grad.addColorStop(0, 'rgba(253, 224, 71, 0)');
        grad.addColorStop(0.65, 'rgba(251, 191, 36, 0.35)');
        grad.addColorStop(1, 'rgba(255, 255, 255, 0.92)');
        ctx.strokeStyle = grad;
        ctx.lineWidth = Math.max(1.2, 2.2 * pHead.scale);
        ctx.beginPath();
        ctx.moveTo(pTail.x, pTail.y);
        ctx.lineTo(pHead.x, pHead.y);
        ctx.stroke();

        drawStarShape(ctx, pHead.x, pHead.y, 4, Math.max(4, 7.5 * pHead.scale), Math.max(1.6, 2.8 * pHead.scale), time * 2.2);
        ctx.fillStyle = 'rgba(254, 240, 138, 0.95)';
        ctx.fill();
      }

      // Rotating 3D Golden/Emerald Christmas Tree Spiral on right horizon
      const treeX = (width > 900 ? width * 0.26 : 0) + camX * -34;
      const treeBaseY = 140 - scrollTilt * 0.2;
      const turns = 64;
      ctx.beginPath();
      for (let i = 0; i <= turns; i += 1) {
        const u = i / turns;
        const angle = u * Math.PI * 10 + time * 0.95;
        const radius = (1 - u) * 125;
        const py = treeBaseY - u * 290;
        const r = rotate3D(Math.cos(angle) * radius, py, Math.sin(angle) * radius, camPitch * 0.3, camYaw * 0.5, 0);
        const pt = projectPoint(treeX + r.x, r.y + camY * -20, 230 + r.z, width, height, 560);
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.strokeStyle = 'rgba(52, 211, 153, 0.38)';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      // Bauble ornaments & star topper along the spiral
      for (let i = 4; i < turns; i += 6) {
        const u = i / turns;
        const angle = u * Math.PI * 10 + time * 0.95;
        const radius = (1 - u) * 125;
        const py = treeBaseY - u * 290;
        const r = rotate3D(Math.cos(angle) * radius, py, Math.sin(angle) * radius, camPitch * 0.3, camYaw * 0.5, 0);
        const pt = projectPoint(treeX + r.x, r.y + camY * -20, 230 + r.z, width, height, 560);
        const isCrimson = i % 12 === 4;
        ctx.fillStyle = isCrimson ? 'rgba(244, 63, 94, 0.72)' : 'rgba(251, 191, 36, 0.8)';
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, Math.max(2, 3.8 * pt.scale), 0, Math.PI * 2);
        ctx.fill();
      }
      const crownR = rotate3D(0, treeBaseY - 308, 0, camPitch * 0.3, camYaw * 0.5, 0);
      const crownPt = projectPoint(treeX + crownR.x, crownR.y + camY * -20, 230 + crownR.z, width, height, 560);
      drawStarShape(ctx, crownPt.x, crownPt.y, 5, Math.max(7, 11 * crownPt.scale), Math.max(3, 4.8 * crownPt.scale), Math.sin(time) * 0.25);
      ctx.fillStyle = 'rgba(253, 224, 71, 0.92)';
      ctx.fill();

      // Gentle New Year starburst pulse on upper-left sky
      const burstX = (width > 900 ? -width * 0.25 : -width * 0.15) + camX * -28;
      const burstY = -height * 0.18 + camY * -18 - scrollTilt * 0.15;
      const burstCycle = (time * 0.45) % 1;
      const burstRadius = 24 + burstCycle * 115;
      const burstAlpha = (1 - burstCycle) * 0.5;
      for (let ray = 0; ray < 14; ray += 1) {
        const theta = (ray / 14) * Math.PI * 2 + time * 0.12;
        const bx = burstX + Math.cos(theta) * burstRadius;
        const by = burstY + Math.sin(theta) * burstRadius * 0.85;
        const pCenter = projectPoint(burstX, burstY, 260, width, height, 560);
        const pTip = projectPoint(bx, by, 260, width, height, 560);
        ctx.strokeStyle =
          ray % 2 === 0
            ? `rgba(251, 191, 36, ${burstAlpha})`
            : `rgba(248, 113, 113, ${burstAlpha * 0.85})`;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(pCenter.x, pCenter.y);
        ctx.lineTo(pTip.x, pTip.y);
        ctx.stroke();
      }
    };

    const drawFrame = () => {
      if (document.visibilityState === 'hidden' && !prefersReduced) {
        rafId = window.requestAnimationFrame(drawFrame);
        return;
      }

      if (!prefersReduced) time += 0.011;

      pointer.curX += (pointer.targetX - pointer.curX) * 0.05;
      pointer.curY += (pointer.targetY - pointer.curY) * 0.05;

      const camYaw = pointer.curX * 0.16;
      const camPitch = pointer.curY * 0.11;
      const scrollTilt = Math.min(180, scrollY * 0.12);

      ctx.clearRect(0, 0, width, height);

      const curTheme = themeRef.current;
      if (curTheme === 'christmas-newyear') {
        renderChristmasNewYear(pointer.curX, pointer.curY, camYaw, camPitch, scrollTilt);
      } else if (curTheme === 'crimson-vortex') {
        renderCrimsonVortex(pointer.curX, pointer.curY, camYaw, camPitch, scrollTilt);
      } else if (curTheme === 'royal-violet') {
        renderRoyalViolet(pointer.curX, pointer.curY, camYaw, camPitch, scrollTilt);
      } else if (curTheme === 'electric-blue') {
        renderElectricBlue(pointer.curX, pointer.curY, camYaw, camPitch, scrollTilt);
      } else {
        renderEmeraldGold(pointer.curX, pointer.curY, camYaw, camPitch, scrollTilt);
      }

      if (!prefersReduced) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    drawFrame();

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('scroll', onScroll);
    };
  }, [theme, reduceMotionOverride]);

  const activePreset =
    THEME_PRESETS.find((t) => t.id === theme) || THEME_PRESETS[0];

  const biasTint =
    biasMood === 'BULLISH' && theme === 'electric-blue'
      ? 'from-emerald-500/20 via-cyan-500/14 to-transparent'
      : biasMood === 'BEARISH' && theme === 'electric-blue'
        ? 'from-rose-500/18 via-indigo-500/14 to-transparent'
        : activePreset.auraTop;

  const showFallingOverlayStars = theme === 'christmas-newyear' && !reduceMotionOverride;

  const overlayFallingStars = [
    { left: '3%', size: 16, dur: '11s', delay: '-2s', sway: '14px', opacity: 0.65, gold: true },
    { left: '8%', size: 12, dur: '14s', delay: '-6s', sway: '-12px', opacity: 0.5, gold: false },
    { left: '14%', size: 18, dur: '12.5s', delay: '-9s', sway: '18px', opacity: 0.62, gold: true },
    { left: '22%', size: 11, dur: '15s', delay: '-4s', sway: '-14px', opacity: 0.42, gold: false },
    { left: '34%', size: 14, dur: '13.5s', delay: '-11s', sway: '12px', opacity: 0.45, gold: true },
    { left: '47%', size: 12, dur: '16s', delay: '-7s', sway: '-16px', opacity: 0.4, gold: false },
    { left: '61%', size: 15, dur: '12.8s', delay: '-3s', sway: '15px', opacity: 0.48, gold: true },
    { left: '74%', size: 12, dur: '14.5s', delay: '-10s', sway: '-12px', opacity: 0.45, gold: false },
    { left: '84%', size: 18, dur: '11.8s', delay: '-5s', sway: '16px', opacity: 0.65, gold: true },
    { left: '91%', size: 13, dur: '13.2s', delay: '-8s', sway: '-14px', opacity: 0.55, gold: false },
    { left: '96%', size: 17, dur: '10.6s', delay: '-1s', sway: '12px', opacity: 0.68, gold: true },
    { left: '28%', size: 15, dur: '14.2s', delay: '-13s', sway: '-15px', opacity: 0.46, gold: true },
    { left: '68%', size: 16, dur: '13s', delay: '-12s', sway: '18px', opacity: 0.52, gold: true },
    { left: '53%', size: 11, dur: '15.4s', delay: '-14s', sway: '10px', opacity: 0.38, gold: false },
  ];

  return (
    <>
      <div
        aria-hidden="true"
        data-decorative-bg="true"
        className={`pointer-events-none fixed inset-0 z-0 overflow-hidden transition-colors duration-700 ${activePreset.baseBg}`}
      >
        <div
          className={`animate-aurora-slow absolute -top-28 left-1/4 h-72 w-72 rounded-full bg-gradient-to-br blur-[100px] sm:-top-36 sm:h-[520px] sm:w-[520px] sm:blur-[120px] ${biasTint}`}
        />
        <div
          className={`animate-aurora-reverse absolute top-1/3 -right-20 h-64 w-64 rounded-full bg-gradient-to-tl blur-[105px] sm:-right-24 sm:h-[460px] sm:w-[460px] sm:blur-[130px] ${activePreset.auraMid}`}
        />
        <div
          className={`animate-aurora-slow absolute -bottom-24 left-6 h-60 w-60 rounded-full bg-gradient-to-tr blur-[100px] sm:-bottom-32 sm:left-10 sm:h-[420px] sm:w-[420px] sm:blur-[120px] ${activePreset.auraBot}`}
        />

        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_32%,rgba(2,5,12,0.58)_100%)]" />

        <canvas ref={canvasRef} className="relative block h-full w-full" />
      </div>

      {showFallingOverlayStars && (
        <div
          aria-hidden="true"
          data-decorative-stars="true"
          className="pointer-events-none fixed inset-0 z-[15] overflow-hidden"
        >
          {overlayFallingStars.map((st, idx) => (
            <svg
              key={idx}
              viewBox="0 0 24 24"
              style={{
                left: st.left,
                top: '-40px',
                width: `${st.size}px`,
                height: `${st.size}px`,
                animationDuration: st.dur,
                animationDelay: st.delay,
                '--star-sway': st.sway,
                '--star-opacity': String(st.opacity),
              }}
              className={`animate-christmas-star-fall absolute ${
                st.gold
                  ? 'text-amber-300 drop-shadow-[0_0_8px_rgba(251,191,36,0.75)]'
                  : 'text-white drop-shadow-[0_0_6px_rgba(255,255,255,0.65)]'
              }`}
              fill="currentColor"
            >
              <path d="M12 1.5l2.35 6.85L21.5 9.5l-5.7 4.4 2.05 7.1L12 17.1 6.15 21l2.05-7.1L2.5 9.5l7.15-1.15L12 1.5z" />
            </svg>
          ))}
        </div>
      )}
    </>
  );
}
