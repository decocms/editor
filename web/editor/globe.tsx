// The Live tab's globe: visitors by country (audience view=countries) as lime dots on a canvas sphere. No libraries and
// no network assets: an orthographic projection, a graticule, land outlines (globe-land.ts, loaded lazily) and a small
// inline table of country centroids.
import { useEffect, useRef } from "react";

/** Approximate centroids (lat, long) of ISO 3166-1 alpha-2 countries, the codes the audience countries view answers. */
const CENTROIDS_RAW =
  "AD:42.5,1.5;AE:24,54;AF:33,65;AL:41,20;AM:40,45;AO:-12.5,18.5;AR:-34,-64;AT:47.3,13.3;AU:-25,134;AZ:40.5,47.5;" +
  "BA:44,18;BD:24,90;BE:50.8,4;BG:43,25;BH:26,50.5;BO:-17,-65;BR:-14,-52;BS:24.3,-76;BY:53,28;BZ:17.3,-88.8;" +
  "CA:56,-106;CD:-2.9,23.6;CH:47,8;CI:8,-5;CL:-33,-71;CM:6,12;CN:35,105;CO:4,-72;CR:10,-84;CU:21.5,-80;CY:35,33;" +
  "CZ:49.8,15.5;DE:51,10;DK:56,10;DO:19,-70.7;DZ:28,3;EC:-2,-77.5;EE:59,26;EG:27,30;ES:40,-4;ET:8,38;FI:64,26;" +
  "FR:46,2;GB:54,-2;GE:42,43.5;GH:8,-2;GR:39,22;GT:15.5,-90.3;HK:22.3,114.2;HN:15,-86.5;HR:45.2,15.5;HU:47,20;" +
  "ID:-5,120;IE:53,-8;IL:31.5,34.8;IN:21,78;IQ:33,44;IR:32,53;IS:65,-18;IT:42,12;JM:18.1,-77.3;JO:31,36;JP:36,138;" +
  "KE:1,38;KG:41,75;KH:13,105;KR:36.5,128;KW:29.3,47.7;KZ:48,68;LB:33.8,35.8;LK:7,81;LT:55.5,24;LU:49.8,6.1;" +
  "LV:57,25;LY:25,17;MA:32,-5;MD:47,29;ME:42.5,19.3;MK:41.6,21.7;MM:22,96;MN:46,105;MO:22.2,113.5;MT:35.9,14.4;" +
  "MU:-20.3,57.6;MX:23,-102;MY:4,102;MZ:-18,35;NA:-22,17;NG:10,8;NI:13,-85;NL:52.5,5.8;NO:62,10;NP:28,84;NZ:-41,174;" +
  "OM:21,57;PA:9,-80;PE:-10,-76;PH:13,122;PK:30,70;PL:52,20;PR:18.2,-66.5;PT:39.5,-8;PY:-23,-58;QA:25.5,51.2;" +
  "RO:46,25;RS:44,21;RU:60,100;SA:25,45;SE:62,15;SG:1.35,103.8;SI:46,15;SK:48.7,19.5;SN:14,-14;SV:13.8,-88.9;" +
  "TH:15,100;TN:34,9;TR:39,35;TT:10.7,-61.2;TW:23.5,121;TZ:-6,35;UA:49,32;UG:1,32;US:39,-98;UY:-33,-56;UZ:41,64;" +
  "VE:8,-66;VN:16,106;YE:15.5,47.5;ZA:-29,24;ZM:-15,30;ZW:-19,29.8";
export const CENTROIDS: Readonly<Record<string, readonly [number, number]>> = Object.fromEntries(
  CENTROIDS_RAW.split(";").map((e) => {
    const [code, ll] = e.split(":") as [string, string];
    const [la, lo] = ll.split(",").map(Number) as [number, number];
    return [code, [la, lo] as const];
  }),
);

export interface CountryStat {
  code: string;
  name: string;
  visitors: number;
  /** Of all visitors in the answer, 0–1. */
  share: number;
  /** Null when the code has no centroid (unknown, "XX", a territory not in the table): listed, not drawn. */
  at: readonly [number, number] | null;
}

let names: Intl.DisplayNames | null | undefined;
/** A country code as a name ("BR" → "Brazil"); the code itself when the runtime has no region names. */
export function countryName(code: string): string {
  if (!/^[A-Z]{2}$/.test(code)) return code || "Unknown";
  if (names === undefined) {
    try {
      names = new Intl.DisplayNames(["en"], { type: "region" });
    } catch {
      names = null;
    }
  }
  try {
    return names?.of(code) ?? code;
  } catch {
    return code;
  }
}

/** Audience `view=countries` data (`{ view, rows: [{ key: ISO alpha-2, count: visitors }] }`, busiest first) → the
 * globe's stats: codes upper-cased and merged, empty/zero rows dropped, sorted by visitors, with shares. */
export function countryStats(data: unknown): CountryStat[] {
  const rows = (data as { rows?: unknown } | null)?.rows;
  if (!Array.isArray(rows)) return [];
  const by = new Map<string, number>();
  for (const r of rows as Array<{ key?: unknown; count?: unknown }>) {
    const n = typeof r?.count === "number" && Number.isFinite(r.count) ? r.count : Number(r?.count);
    if (!(n > 0)) continue;
    const code = typeof r?.key === "string" ? r.key.trim().toUpperCase() : "";
    by.set(code, (by.get(code) ?? 0) + n);
  }
  const total = [...by.values()].reduce((a, b) => a + b, 0);
  return [...by]
    .map(([code, visitors]) => ({ code, name: countryName(code), visitors, share: total ? visitors / total : 0, at: CENTROIDS[code] ?? null }))
    .sort((a, b) => b.visitors - a.visitors || a.code.localeCompare(b.code));
}

/** Requests in a site/data timeline (`[{ t, requests, … }]`): the sum of its buckets. */
export function timelineRequests(points: unknown): number {
  if (!Array.isArray(points)) return 0;
  return points.reduce((n: number, p: { requests?: unknown }) => n + (typeof p?.requests === "number" ? p.requests : 0), 0);
}

/** Dot radius (px) for a country: log-scaled against the busiest, 2–7. */
export const dotRadius = (visitors: number, max: number) => 2 + (5 * Math.log1p(visitors)) / Math.log1p(Math.max(1, max));

/** Orthographic projection with rotation [long, lat] in degrees → [x, y, z]; z ≤ 0 is the far side. */
export function project(lat: number, long: number, rot: readonly [number, number], R: number, cx: number, cy: number): [number, number, number] {
  const r = Math.PI / 180,
    l = (long + rot[0]) * r,
    p = lat * r,
    p0 = rot[1] * r;
  const x = Math.cos(p) * Math.sin(l);
  const y = Math.cos(p0) * Math.sin(p) - Math.sin(p0) * Math.cos(p) * Math.cos(l);
  const z = Math.sin(p0) * Math.sin(p) + Math.cos(p0) * Math.cos(p) * Math.cos(l);
  return [cx + R * x, cy - R * y, z];
}

const LIME = "208,236,26";
/** A land ring prepared once: its points, and the cap (center, angular radius) that bounds it, to skip rings on the
 * far side without projecting them. */
export interface LandRing {
  pts: Array<[number, number]>;
  center: [number, number];
  /** Visible when the projected z of the center is above this (-sin of the cap radius; -2 for caps past a hemisphere). */
  minZ: number;
}
export function prepareLand(rings: Array<Array<[number, number]>>): LandRing[] {
  const r = Math.PI / 180;
  return rings.map((pts) => {
    let X = 0, Y = 0, Z = 0;
    const v = pts.map(([lo, la]) => {
      const p = [Math.cos(la * r) * Math.cos(lo * r), Math.cos(la * r) * Math.sin(lo * r), Math.sin(la * r)] as const;
      X += p[0]; Y += p[1]; Z += p[2];
      return p;
    });
    const n = Math.hypot(X, Y, Z) || 1;
    const c = [X / n, Y / n, Z / n];
    const minDot = Math.min(...v.map((p) => p[0] * c[0]! + p[1] * c[1]! + p[2] * c[2]!));
    const radius = Math.acos(Math.max(-1, Math.min(1, minDot)));
    return { pts, center: [Math.asin(c[2]!) / r, Math.atan2(c[1]!, c[0]!) / r], minZ: radius >= Math.PI / 2 ? -2 : -Math.sin(radius) };
  });
}

let landLoad: Promise<LandRing[]> | null = null;
/** The land outlines, loaded once on first use (a separate chunk, out of the main bundle). */
const loadLand = () => (landLoad ??= import("./globe-land").then((m) => prepareLand(m.landRings())));

const PALETTE = {
  dark: { sphere: ["#2a2a2a", "#141414"], grid: "rgba(255,255,255,0.07)", land: "rgba(255,255,255,0.07)", coast: "rgba(255,255,255,0.22)", dot: `rgb(${LIME})`, halo: `rgba(${LIME},0.25)`, ring: LIME, edge: "rgba(0,0,0,0.5)" },
  light: { sphere: ["#ffffff", "#e7e7e4"], grid: "rgba(0,0,0,0.07)", land: "rgba(0,0,0,0.07)", coast: "rgba(0,0,0,0.25)", dot: `rgb(${LIME})`, halo: `rgba(${LIME},0.35)`, ring: "150,170,0", edge: "rgba(60,70,0,0.55)" },
};

/** The globe: draggable, spinning slowly unless the person prefers reduced motion; pulses at countries, more often
 * where there are more visitors. Redraws only while on screen and the page is visible. */
export function Globe({ countries, className }: { countries: CountryStat[]; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const data = useRef(countries);
  data.current = countries;
  const redraw = useRef<(() => void) | null>(null);
  useEffect(() => {
    const cv = ref.current;
    const g = cv?.getContext("2d");
    if (!cv || !g) return;
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const top = data.current.find((c) => c.at)?.at;
    const rot: [number, number] = [top ? -top[1] : 52, top ? Math.max(-60, Math.min(60, top[0])) : -14];
    let drag: [number, number, number, number] | null = null;
    let pulses: Array<{ c: CountryStat; t: number }> = [];
    let raf = 0;
    let land: LandRing[] | null = null;
    let dead = false;
    void loadLand().then((l) => {
      if (dead) return;
      land = l;
      once();
    }, () => {});
    let visible = true;
    const draw = () => {
      raf = 0;
      const dpr = window.devicePixelRatio || 1;
      const w = cv.clientWidth,
        h = cv.clientHeight;
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
        cv.width = Math.round(w * dpr);
        cv.height = Math.round(h * dpr);
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      const P = document.documentElement.classList.contains("dark") ? PALETTE.dark : PALETTE.light;
      const R = Math.min(w, h) * 0.44,
        cx = w / 2,
        cy = h / 2;
      const gr = g.createRadialGradient(cx - R * 0.3, cy - R * 0.3, R * 0.1, cx, cy, R);
      gr.addColorStop(0, P.sphere[0]!);
      gr.addColorStop(1, P.sphere[1]!);
      g.fillStyle = gr;
      g.beginPath();
      g.arc(cx, cy, R, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = P.grid;
      g.lineWidth = 0.6;
      const line = (pts: Array<[number, number]>) => {
        g.beginPath();
        let pen = false;
        for (const [la, lo] of pts) {
          const [x, y, z] = project(la, lo, rot, R, cx, cy);
          if (z > 0) {
            if (pen) g.lineTo(x, y);
            else g.moveTo(x, y);
            pen = true;
          } else pen = false;
        }
        g.stroke();
      };
      for (let la = -60; la <= 60; la += 30) line(Array.from({ length: 91 }, (_, i) => [la, -180 + i * 4]));
      // No meridians: they turn with the globe and read as lines sweeping across it. Parallels stay put while it spins.
      if (land) {
        g.fillStyle = P.land;
        g.strokeStyle = P.coast;
        g.lineWidth = 0.7;
        for (const ring of land) {
          if (project(ring.center[0], ring.center[1], rot, 1, 0, 0)[2] <= ring.minZ) continue;
          // Far-side points go to the horizon (the fill is clipped to the disc); the coast is stroked only where seen.
          const proj = ring.pts.map(([lo, la]) => project(la, lo, rot, R, cx, cy));
          g.beginPath();
          for (const [i, [x, y, z]] of proj.entries()) {
            let px = x, py = y;
            if (z <= 0) {
              const d = Math.hypot(x - cx, y - cy) || 1;
              px = cx + ((x - cx) / d) * R;
              py = cy + ((y - cy) / d) * R;
            }
            if (i) g.lineTo(px, py);
            else g.moveTo(px, py);
          }
          g.closePath();
          g.fill();
          g.beginPath();
          let pen = false;
          // Seams the source cuts at the antimeridian and the south pole aren't coast: not stroked (they'd show as a
          // straight meridian line sweeping across with the spin).
          for (const [i, [x, y, z]] of [...proj, proj[0]!].entries()) {
            const a = ring.pts[i % ring.pts.length]!,
              b = ring.pts[(i - 1 + ring.pts.length) % ring.pts.length]!;
            const seam = i > 0 && ((Math.abs(a[0]) === 180 && Math.abs(b[0]) === 180) || (a[1] <= -89.5 && b[1] <= -89.5) || Math.abs(a[0] - b[0]) > 180);
            if (seam) pen = false;
            if (z > 0) {
              if (pen) g.lineTo(x, y);
              else g.moveTo(x, y);
              pen = true;
            } else pen = false;
          }
          g.stroke();
        }
      }
      const cs = data.current.filter((c) => c.at);
      const max = cs[0]?.visitors ?? 1;
      const total = cs.reduce((n, c) => n + c.visitors, 0);
      if (!reduced && total > 0 && Math.random() < 0.25) {
        let r = Math.random() * total;
        for (const c of cs) if ((r -= c.visitors) <= 0) {
          pulses.push({ c, t: 0 });
          break;
        }
      }
      for (const c of cs) {
        const [x, y, z] = project(c.at![0], c.at![1], rot, R, cx, cy);
        if (z <= 0) continue;
        const s = dotRadius(c.visitors, max);
        g.fillStyle = P.halo;
        g.beginPath();
        g.arc(x, y, s * 2, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = P.dot;
        g.strokeStyle = P.edge;
        g.lineWidth = 0.75;
        g.beginPath();
        g.arc(x, y, s * 0.8, 0, Math.PI * 2);
        g.fill();
        g.stroke();
      }
      pulses = pulses.filter((p) => p.t < 1);
      for (const p of pulses) {
        p.t += 0.02;
        const [x, y, z] = project(p.c.at![0], p.c.at![1], rot, R, cx, cy);
        if (z <= 0) continue;
        g.strokeStyle = `rgba(${P.ring},${(1 - p.t) * 0.8})`;
        g.lineWidth = 1.5;
        g.beginPath();
        g.arc(x, y, 4 + p.t * 22, 0, Math.PI * 2);
        g.stroke();
      }
      if (!drag && !reduced) rot[0] += 0.08;
      schedule();
    };
    const schedule = () => {
      if (raf || !visible || document.hidden) return;
      // Reduced motion: no animation loop; redraw only on drag, data or theme changes.
      if (reduced && !drag) return;
      raf = requestAnimationFrame(draw);
    };
    const once = () => {
      if (!raf) raf = requestAnimationFrame(draw);
    };
    cv.onpointerdown = (e) => {
      drag = [e.clientX, e.clientY, rot[0], rot[1]];
      cv.setPointerCapture(e.pointerId);
      cv.style.cursor = "grabbing";
      once();
    };
    cv.onpointermove = (e) => {
      if (!drag) return;
      rot[0] = drag[2] + (e.clientX - drag[0]) * 0.4;
      rot[1] = Math.max(-80, Math.min(80, drag[3] + (e.clientY - drag[1]) * 0.4));
      once();
    };
    cv.onpointerup = cv.onpointercancel = () => {
      drag = null;
      cv.style.cursor = "";
      once();
    };
    const io = typeof IntersectionObserver === "function" ? new IntersectionObserver(([e]) => ((visible = !!e?.isIntersecting), visible && once())) : null;
    io?.observe(cv);
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(once) : null;
    ro?.observe(cv);
    const mo = new MutationObserver(once);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    const vis = () => !document.hidden && once();
    document.addEventListener("visibilitychange", vis);
    once();
    redraw.current = once;
    return () => {
      dead = true;
      cancelAnimationFrame(raf);
      io?.disconnect();
      ro?.disconnect();
      mo.disconnect();
      document.removeEventListener("visibilitychange", vis);
      redraw.current = null;
    };
  }, []);
  useEffect(() => redraw.current?.(), [countries]);
  return <canvas ref={ref} className={className} style={{ cursor: "grab", touchAction: "none" }} role="img" aria-label={`Globe of visitors by country: ${countries.slice(0, 5).map((c) => c.name).join(", ") || "no visitors"}`} />;
}
