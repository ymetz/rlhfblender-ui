import * as d3 from 'd3';
import { StartStateInfo } from '../../types';

export type SpatialEnvKind = 'lunarlander' | 'metaworld' | 'intersection' | 'dash';

export interface SpatialEnvSpec {
    kind: SpatialEnvKind;
    label: string;
    shortLabel: string;
    xRange: [number, number];
    yRange: [number, number];
    displayAspect: number;
    xAxisLabel: string;
    yAxisLabel: string;
}

export const ENV_MAP_METHOD = 'EnvMap';

export const SPATIAL_ENV_SPECS: Record<SpatialEnvKind, SpatialEnvSpec> = {
    lunarlander: {
        kind: 'lunarlander',
        label: '2D Lander Position Map',
        shortLabel: '2D Map',
        xRange: [-1.0, 1.0],
        yRange: [-0.59, 1.41],
        displayAspect: 1.5, // 20.0 m / 13.3333 m (600x400 viewport)
        xAxisLabel: 'Horizontal Position (x)',
        yAxisLabel: 'Altitude (y)',
    },
    metaworld: {
        kind: 'metaworld',
        label: '2D End-Effector Tabletop Map',
        shortLabel: '2D Map',
        xRange: [-0.74, 0.74],
        yRange: [-0.06, 1.04],
        displayAspect: 1.48 / 1.10, // Isotropic 1:1 meters; full 1.40m x 0.80m (1.75:1) MuJoCo table
        xAxisLabel: 'Tabletop X (m)',
        yAxisLabel: 'Tabletop Reach Y (m)',
    },
    intersection: {
        kind: 'intersection',
        label: '2D Tactical Intersection Map',
        shortLabel: '2D Map',
        xRange: [-46.0, 46.0],
        yRange: [-58.0, 42.0],
        displayAspect: 0.92,
        xAxisLabel: 'East–West Position (m)',
        yAxisLabel: 'South–North Position (m)',
    },
    dash: {
        kind: 'dash',
        label: '2D Top-View Road Map',
        shortLabel: '2D Map',
        xRange: [-41.0, 121.0],
        yRange: [-108.0, 68.0],
        displayAspect: 162.0 / 176.0,
        xAxisLabel: 'Top-Down Lateral Z (m)',
        yAxisLabel: 'Top-Down Forward X (m)',
    },
};

export function isEnvMapMethod(method?: string | null): boolean {
    const normalized = String(method || '')
        .trim()
        .toLowerCase();
    return (
        normalized === 'envmap' ||
        normalized === 'env_map' ||
        normalized === 'position2d' ||
        normalized === '2d_map'
    );
}

export function getSpatialEnvSpec(environmentId?: string | null): SpatialEnvSpec | null {
    const slug = String(environmentId || '')
        .toLowerCase()
        .replace(/[_-]/g, '');
    if (slug.includes('lunarlander')) return SPATIAL_ENV_SPECS.lunarlander;
    if (slug.includes('metaworld')) return SPATIAL_ENV_SPECS.metaworld;
    if (slug.includes('intersection')) return SPATIAL_ENV_SPECS.intersection;
    if (slug.includes('dash')) return SPATIAL_ENV_SPECS.dash;
    return null;
}

export function hasSpatialEnvMap(environmentId?: string | null): boolean {
    return getSpatialEnvSpec(environmentId) !== null;
}

export function isSpatialEnvMapActive(
    environmentId?: string | null,
    embeddingMethod?: string | null,
): boolean {
    return hasSpatialEnvMap(environmentId) && isEnvMapMethod(embeddingMethod);
}

// Deterministic Mulberry32 PRNG for reproducible Monte-Carlo terrain/scene averaging
function createSeededRng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6d2b79f5) | 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// Exact Catmull-Rom road spline & static obstacles from `dash-rl-env/js/simulator/examples.js` ("Rough road")
const DASH_ROUGH_ROAD_ANCHORS: Array<[number, number]> = [
    [-102.46078, 26.38513],
    [-68.69821, 25.79776],
    [-55.94913, 19.50427],
    [-25.32284, 12.6183],
    [-16.6024, 10.7739],
    [-6.708, 11.78013],
    [31.36054, 12.11554],
    [47.04057, 14.7988],
    [56.85048, 23.26776],
    [56.84979, 35.25828],
    [46.95511, 43.89463],
    [25.48979, 43.55924],
    [8.13326, 52.2799],
    [-15.34437, 64.10242],
];

const DASH_ROUGH_ROAD_OBSTACLES: Array<{ x: number; y: number; r: number; w: number; h: number }> = [
    { x: -54.96429, y: 21.2553, r: -0.27612, w: 2.7671, h: 1.67703 },
    { x: -36.09254, y: 12.36963, r: 0.14726, w: 3.43791, h: 1.84475 },
    { x: -13.41625, y: 14.2537, r: 0.11658, w: 4.69568, h: 1.42549 },
    { x: 44.00931, y: 18.38166, r: 0.25771, w: 4.94713, h: 4.27642 },
    { x: 62.74669, y: 29.41331, r: 0.0, w: 4.10855, h: 5.86952 },
    { x: 46.71119, y: 38.74469, r: 1.14742, w: 4.52775, h: 6.70794 },
    { x: -14.26275, y: 63.60006, r: 2.67526, w: 10.14584, h: 12.24173 },
    { x: 19.7351, y: 9.40621, r: 0.65041, w: 1.97177, h: 1.07553 },
    { x: 28.99679, y: 9.71727, r: 0.20862, w: 1.97175, h: 1.03072 },
    { x: 24.15205, y: 9.93872, r: -0.31907, w: 1.25476, h: 0.9859 },
];

const DASH_HALF_LANE_WIDTH = 3.7;

interface DashRoadGeometry {
    // All points stored in overhead `(map_x = world_y, map_y = world_x)` meters
    centerline: Array<[number, number]>;
    leftBoundary: Array<[number, number]>;
    rightBoundary: Array<[number, number]>;
    obstaclePolygons: Array<Array<[number, number]>>;
}

let cachedDashRoadGeometry: DashRoadGeometry | null = null;

function catmullRomScalar(t: number, p0: number, p1: number, p2: number, p3: number): number {
    const v0 = (p2 - p0) * 0.5;
    const v1 = (p3 - p1) * 0.5;
    const t2 = t * t;
    const t3 = t * t2;
    return (
        (2 * p1 - 2 * p2 + v0 + v1) * t3 +
        (-3 * p1 + 3 * p2 - 2 * v0 - v1) * t2 +
        v0 * t +
        p1
    );
}

function getDashRoadGeometry(): DashRoadGeometry {
    if (cachedDashRoadGeometry) return cachedDashRoadGeometry;

    const centerline: Array<[number, number]> = [];
    const leftBoundary: Array<[number, number]> = [];
    const rightBoundary: Array<[number, number]> = [];
    const n = DASH_ROUGH_ROAD_ANCHORS.length;
    const delta = 1e-4;

    for (let segIdx = 0; segIdx < n - 1; segIdx += 1) {
        const p0 = segIdx === 0 ? DASH_ROUGH_ROAD_ANCHORS[0] : DASH_ROUGH_ROAD_ANCHORS[segIdx - 1];
        const p1 = DASH_ROUGH_ROAD_ANCHORS[segIdx];
        const p2 = DASH_ROUGH_ROAD_ANCHORS[segIdx + 1];
        const p3 = segIdx + 2 < n ? DASH_ROUGH_ROAD_ANCHORS[segIdx + 2] : p2;

        const chord = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
        const ptsPerSeg = Math.max(12, Math.ceil(chord * 1.5));
        const numPts = segIdx === n - 2 ? ptsPerSeg + 1 : ptsPerSeg;

        for (let i = 0; i < numPts; i += 1) {
            const t = i / ptsPerSeg;
            const wx = catmullRomScalar(t, p0[0], p1[0], p2[0], p3[0]);
            const wy = catmullRomScalar(t, p0[1], p1[1], p2[1], p3[1]);

            const t1 = Math.max(0, t - delta);
            const t2 = Math.min(1, t + delta);
            const x1 = catmullRomScalar(t1, p0[0], p1[0], p2[0], p3[0]);
            const y1 = catmullRomScalar(t1, p0[1], p1[1], p2[1], p3[1]);
            const x2 = catmullRomScalar(t2, p0[0], p1[0], p2[0], p3[0]);
            const y2 = catmullRomScalar(t2, p0[1], p1[1], p2[1], p3[1]);
            const dx = x2 - x1;
            const dy = y2 - y1;
            const norm = Math.hypot(dx, dy) || 1.0;
            const tx = dx / norm;
            const ty = dy / norm;

            // LanePath.js normal = (-ty, +tx); left = -halfLaneWidth, right = +halfLaneWidth
            const nx = -ty;
            const ny = tx;
            const lx = wx - nx * DASH_HALF_LANE_WIDTH;
            const ly = wy - ny * DASH_HALF_LANE_WIDTH;
            const rx = wx + nx * DASH_HALF_LANE_WIDTH;
            const ry = wy + ny * DASH_HALF_LANE_WIDTH;

            // Store in driver-aligned overhead `(map_x = world_y, map_y = world_x)`
            centerline.push([wy, wx]);
            leftBoundary.push([ly, lx]);
            rightBoundary.push([ry, rx]);
        }
    }

    const obstaclePolygons = DASH_ROUGH_ROAD_OBSTACLES.map((obs) => {
        const hw = obs.w * 0.5;
        const hh = obs.h * 0.5;
        const c = Math.cos(obs.r);
        const s = Math.sin(obs.r);
        // Simulator.js oriented rect axes in (world_x, world_y): u_w = (cos r, sin r), u_h = (-sin r, cos r)
        const localCorners: Array<[number, number]> = [
            [-hw, -hh],
            [hw, -hh],
            [hw, hh],
            [-hw, hh],
        ];
        return localCorners.map(([lx, ly]): [number, number] => {
            const wx = obs.x + lx * c - ly * s;
            const wy = obs.y + lx * s + ly * c;
            return [wy, wx];
        });
    });

    cachedDashRoadGeometry = { centerline, leftBoundary, rightBoundary, obstaclePolygons };
    return cachedDashRoadGeometry;
}

const backdropCanvasCache = new Map<string, HTMLCanvasElement>();

function getOrBuildLunarTerrainCanvas(hasVsup: boolean): HTMLCanvasElement | null {
    if (typeof document === 'undefined') return null;
    const cacheKey = hasVsup ? 'lunarlander_terrain_vsup_v3' : 'lunarlander_terrain_standalone_v3';
    const existing = backdropCanvasCache.get(cacheKey);
    if (existing) return existing;

    const W_PX = 600;
    const H_PX = 400;
    const canvas = document.createElement('canvas');
    canvas.width = W_PX;
    canvas.height = H_PX;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    // When VSUP is active underneath, keep empty lunar sky completely transparent (alpha = 0)
    // so high-uncertainty VSUP regions render bright white (#ffffff) instead of dark!
    // When standalone (no VSUP loaded), use Gymnasium LunarLander's pure dark sky (no stars).
    if (!hasVsup) {
        ctx.fillStyle = '#090d16';
        ctx.fillRect(0, 0, W_PX, H_PX);
    }

    // Monte-Carlo expectation over 280 Gymnasium LunarLander terrain realizations + Gaussian blur
    const W_M = 20.0;
    const H_M = 400.0 / 30.0;
    const helipadY = H_M / 4.0;
    const CHUNKS = 11;
    const N_SAMPLES = 280;

    const toPxX = (wx: number) => (wx / W_M) * W_PX;
    const toPxY = (wy: number) => H_PX - (wy / H_M) * H_PX;

    const terrainLayer = document.createElement('canvas');
    terrainLayer.width = W_PX;
    terrainLayer.height = H_PX;
    const tCtx = terrainLayer.getContext('2d');
    if (tCtx) {
        const rng = createSeededRng(20261201);
        tCtx.fillStyle = hasVsup
            ? `rgba(30, 41, 59, ${(0.82 / N_SAMPLES).toFixed(5)})`
            : `rgba(248, 250, 252, ${(1.55 / N_SAMPLES).toFixed(5)})`;

        for (let s = 0; s < N_SAMPLES; s += 1) {
            const rawH = new Array<number>(CHUNKS + 1);
            for (let i = 0; i <= CHUNKS; i += 1) {
                rawH[i] = rng() * (H_M / 2.0);
            }
            const mid = Math.floor(CHUNKS / 2);
            for (let i = mid - 2; i <= mid + 2; i += 1) {
                rawH[i] = helipadY;
            }
            tCtx.beginPath();
            for (let i = 0; i < CHUNKS; i += 1) {
                const wx = (W_M / (CHUNKS - 1)) * i;
                const hp = rawH[(i - 1 + rawH.length) % rawH.length];
                const hc = rawH[i];
                const hn = rawH[(i + 1) % rawH.length];
                const sy = 0.33 * (hp + hc + hn);
                const px = toPxX(wx);
                const py = toPxY(sy);
                if (i === 0) tCtx.moveTo(px, py);
                else tCtx.lineTo(px, py);
            }
            tCtx.lineTo(W_PX, H_PX);
            tCtx.lineTo(0, H_PX);
            tCtx.closePath();
            tCtx.fill();
        }

        ctx.save();
        ctx.filter = 'blur(8px)';
        ctx.drawImage(terrainLayer, 0, 0);
        ctx.restore();

        ctx.save();
        ctx.globalAlpha = hasVsup ? 0.38 : 0.55;
        ctx.filter = 'blur(2.5px)';
        ctx.drawImage(terrainLayer, 0, 0);
        ctx.restore();
    }

    // Carve crisp deterministic flat landing pad [x = 8m..12m, y = helipad_y] so terrain blur never spills above the pad
    const padX1 = toPxX(8.0);
    const padX2 = toPxX(12.0);
    const padY = toPxY(helipadY);
    if (hasVsup) {
        ctx.clearRect(padX1 - 2, 0, padX2 - padX1 + 4, padY);
        ctx.fillStyle = 'rgba(30, 41, 59, 0.44)';
        ctx.fillRect(padX1, padY, padX2 - padX1, H_PX - padY);
    } else {
        ctx.fillStyle = '#090d16';
        ctx.fillRect(padX1 - 2, 0, padX2 - padX1 + 4, padY);
        ctx.fillStyle = 'rgba(248, 250, 252, 0.96)';
        ctx.fillRect(padX1, padY, padX2 - padX1, H_PX - padY);
    }

    backdropCanvasCache.set(cacheKey, canvas);
    return canvas;
}

function getOrBuildMetaWorldCanvas(hasVsup: boolean): HTMLCanvasElement | null {
    if (typeof document === 'undefined') return null;
    const cacheKey = hasVsup ? 'metaworld_vsup_v5' : 'metaworld_standalone_v5';
    const existing = backdropCanvasCache.get(cacheKey);
    if (existing) return existing;

    const spec = SPATIAL_ENV_SPECS.metaworld;
    const W_PX = 640;
    const H_PX = Math.round(W_PX / spec.displayAspect);
    const canvas = document.createElement('canvas');
    canvas.width = W_PX;
    canvas.height = H_PX;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const toPxX = (x: number) => ((x - spec.xRange[0]) / (spec.xRange[1] - spec.xRange[0])) * W_PX;
    const toPxY = (y: number) => ((spec.yRange[1] - y) / (spec.yRange[1] - spec.yRange[0])) * H_PX;

    if (!hasVsup) {
        ctx.fillStyle = '#eef2f6';
        ctx.fillRect(0, 0, W_PX, H_PX);
    }

    // Exact MuJoCo `tablelink` surface from `basic_scene_b.xml`: x in [-0.70, +0.70] (1.40m wide), y in [0.20, 1.00] (0.80m deep)
    const tx0 = toPxX(-0.70);
    const tx1 = toPxX(0.70);
    const tyTop = toPxY(1.00);
    const tyBot = toPxY(0.20);
    ctx.fillStyle = hasVsup ? 'rgba(214, 198, 176, 0.18)' : '#f5efe6';
    ctx.beginPath();
    ctx.roundRect(tx0, tyTop, tx1 - tx0, tyBot - tyTop, 6);
    ctx.fill();

    // Subtle 10cm physical tabletop grid lines across the full 1.40m x 0.80m table
    ctx.strokeStyle = hasVsup ? 'rgba(100, 116, 139, 0.14)' : 'rgba(120, 113, 108, 0.16)';
    ctx.lineWidth = 1;
    for (const gx of [-0.6, -0.5, -0.4, -0.3, -0.2, -0.1, 0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6]) {
        const px = toPxX(gx);
        ctx.beginPath();
        ctx.moveTo(px, tyTop);
        ctx.lineTo(px, tyBot);
        ctx.stroke();
    }
    for (const gy of [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) {
        const py = toPxY(gy);
        ctx.beginPath();
        ctx.moveTo(tx0, py);
        ctx.lineTo(tx1, py);
        ctx.stroke();
    }

    // Gaussian-blurred object spawn distribution in [-0.10, +0.10] x [0.60, 0.70]
    const blurLayer = document.createElement('canvas');
    blurLayer.width = W_PX;
    blurLayer.height = H_PX;
    const bCtx = blurLayer.getContext('2d');
    if (bCtx) {
        const rng = createSeededRng(9001);
        bCtx.fillStyle = 'rgba(217, 119, 6, 0.035)';
        for (let i = 0; i < 150; i += 1) {
            const ox = (rng() * 2 - 1) * 0.10;
            const oy = 0.60 + rng() * 0.10;
            bCtx.beginPath();
            bCtx.arc(toPxX(ox), toPxY(oy), 10, 0, Math.PI * 2);
            bCtx.fill();
        }
        ctx.save();
        ctx.filter = 'blur(10px)';
        ctx.drawImage(blurLayer, 0, 0);
        ctx.restore();
    }

    // Exact MuJoCo recessed square goal hole: 0.16m x 0.16m in [-0.08, +0.08] x [0.76, 0.92] centered at (0.0, 0.84)
    const hx0 = toPxX(-0.08);
    const hx1 = toPxX(0.08);
    const hyTop = toPxY(0.92);
    const hyBot = toPxY(0.76);
    ctx.fillStyle = hasVsup ? 'rgba(22, 163, 74, 0.20)' : 'rgba(22, 163, 74, 0.24)';
    ctx.fillRect(hx0, hyTop, hx1 - hx0, hyBot - hyTop);

    ctx.fillStyle = 'rgba(21, 128, 61, 0.28)';
    ctx.beginPath();
    ctx.arc(toPxX(0.0), toPxY(0.84), Math.abs(toPxX(0.022) - toPxX(0.0)), 0, Math.PI * 2);
    ctx.fill();

    backdropCanvasCache.set(cacheKey, canvas);
    return canvas;
}

function getOrBuildIntersectionCanvas(hasVsup: boolean): HTMLCanvasElement | null {
    if (typeof document === 'undefined') return null;
    const cacheKey = hasVsup ? 'intersection_vsup_v3' : 'intersection_standalone_v3';
    const existing = backdropCanvasCache.get(cacheKey);
    if (existing) return existing;

    const spec = SPATIAL_ENV_SPECS.intersection;
    const W_PX = 520;
    const H_PX = Math.round(W_PX / spec.displayAspect);
    const canvas = document.createElement('canvas');
    canvas.width = W_PX;
    canvas.height = H_PX;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const toPxX = (x: number) => ((x - spec.xRange[0]) / (spec.xRange[1] - spec.xRange[0])) * W_PX;
    const toPxY = (y: number) => ((spec.yRange[1] - y) / (spec.yRange[1] - spec.yRange[0])) * H_PX;

    // Python `highway_env` RoadGraphics.display fills WorldSurface with `surface.GREY = rgb(100, 100, 100)` (#646464).
    // When composited above white-matted VSUP, keep a light neutral wash so high-uncertainty stays bright white!
    ctx.fillStyle = hasVsup ? 'rgba(100, 100, 100, 0.14)' : '#646464';
    ctx.fillRect(0, 0, W_PX, H_PX);

    // Exact 4-way 2-lane road surface from `IntersectionEnv._make_road()` (`[-4m, +4m]` arms + `7m`-radius corner fillets at `(±11, ±11)`)
    ctx.fillStyle = hasVsup ? 'rgba(51, 65, 85, 0.18)' : 'rgba(82, 82, 88, 0.42)';
    ctx.beginPath();
    ctx.moveTo(toPxX(-4), toPxY(spec.yRange[1]));
    ctx.lineTo(toPxX(4), toPxY(spec.yRange[1]));
    ctx.lineTo(toPxX(4), toPxY(11));
    ctx.quadraticCurveTo(toPxX(4), toPxY(4), toPxX(11), toPxY(4));
    ctx.lineTo(toPxX(spec.xRange[1]), toPxY(4));
    ctx.lineTo(toPxX(spec.xRange[1]), toPxY(-4));
    ctx.lineTo(toPxX(11), toPxY(-4));
    ctx.quadraticCurveTo(toPxX(4), toPxY(-4), toPxX(4), toPxY(-11));
    ctx.lineTo(toPxX(4), toPxY(spec.yRange[0]));
    ctx.lineTo(toPxX(-4), toPxY(spec.yRange[0]));
    ctx.lineTo(toPxX(-4), toPxY(-11));
    ctx.quadraticCurveTo(toPxX(-4), toPxY(-4), toPxX(-11), toPxY(-4));
    ctx.lineTo(toPxX(spec.xRange[0]), toPxY(-4));
    ctx.lineTo(toPxX(spec.xRange[0]), toPxY(4));
    ctx.lineTo(toPxX(-11), toPxY(4));
    ctx.quadraticCurveTo(toPxX(-4), toPxY(4), toPxX(-4), toPxY(11));
    ctx.closePath();
    ctx.fill();

    backdropCanvasCache.set(cacheKey, canvas);
    return canvas;
}

function getOrBuildDashCanvas(hasVsup: boolean): HTMLCanvasElement | null {
    if (typeof document === 'undefined') return null;
    const cacheKey = hasVsup ? 'dash_vsup_v3' : 'dash_standalone_v3';
    const existing = backdropCanvasCache.get(cacheKey);
    if (existing) return existing;

    const spec = SPATIAL_ENV_SPECS.dash;
    const W_PX = 540;
    const H_PX = Math.round(W_PX / spec.displayAspect);
    const canvas = document.createElement('canvas');
    canvas.width = W_PX;
    canvas.height = H_PX;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const toPxX = (x: number) => ((x - spec.xRange[0]) / (spec.xRange[1] - spec.xRange[0])) * W_PX;
    const toPxY = (y: number) => ((spec.yRange[1] - y) / (spec.yRange[1] - spec.yRange[0])) * H_PX;

    if (!hasVsup) {
        ctx.fillStyle = '#111111';
        ctx.fillRect(0, 0, W_PX, H_PX);
    }

    // Simulator `MapObject.js` 10m x 10m floor grid
    ctx.strokeStyle = hasVsup ? 'rgba(71, 85, 105, 0.13)' : '#2b2b2b';
    ctx.lineWidth = 1;
    const gxStart = Math.ceil(spec.xRange[0] / 10) * 10;
    const gyStart = Math.ceil(spec.yRange[0] / 10) * 10;
    ctx.beginPath();
    for (let gx = gxStart; gx <= spec.xRange[1]; gx += 10) {
        const px = toPxX(gx);
        ctx.moveTo(px, 0);
        ctx.lineTo(px, H_PX);
    }
    for (let gy = gyStart; gy <= spec.yRange[1]; gy += 10) {
        const py = toPxY(gy);
        ctx.moveTo(0, py);
        ctx.lineTo(W_PX, py);
    }
    ctx.stroke();

    // Curved `Rough road` corridor ribbon (`[-3.7m, +3.7m]` around Catmull-Rom spline)
    const geom = getDashRoadGeometry();
    if (geom.leftBoundary.length > 1 && geom.rightBoundary.length > 1) {
        ctx.fillStyle = hasVsup ? 'rgba(15, 23, 42, 0.16)' : '#1d222b';
        ctx.beginPath();
        geom.leftBoundary.forEach(([mx, my], idx) => {
            const px = toPxX(mx);
            const py = toPxY(my);
            if (idx === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        });
        for (let idx = geom.rightBoundary.length - 1; idx >= 0; idx -= 1) {
            const [mx, my] = geom.rightBoundary[idx];
            ctx.lineTo(toPxX(mx), toPxY(my));
        }
        ctx.closePath();
        ctx.fill();
    }

    backdropCanvasCache.set(cacheKey, canvas);
    return canvas;
}

function getBackdropCanvasForKind(kind: SpatialEnvKind, hasVsup: boolean): HTMLCanvasElement | null {
    switch (kind) {
        case 'lunarlander':
            return getOrBuildLunarTerrainCanvas(hasVsup);
        case 'metaworld':
            return getOrBuildMetaWorldCanvas(hasVsup);
        case 'intersection':
            return getOrBuildIntersectionCanvas(hasVsup);
        case 'dash':
            return getOrBuildDashCanvas(hasVsup);
        default:
            return null;
    }
}

/**
 * Draw the 2D physical environment backdrop harmoniously over the white-matted VSUP surface
 * (so high uncertainty always stays bright white while terrain/road structure remains clear).
 */
export function drawSpatialEnvironmentBackdrop(
    ctx: CanvasRenderingContext2D | null,
    spec: SpatialEnvSpec,
    xScale: d3.ScaleLinear<number, number>,
    yScale: d3.ScaleLinear<number, number>,
    transform: d3.ZoomTransform,
    shouldDimBackground: boolean,
    hasVsup = true,
): void {
    if (!ctx) return;
    const bgCanvas = getBackdropCanvasForKind(spec.kind, hasVsup);
    if (!bgCanvas) return;

    const vx0 = xScale(spec.xRange[0]);
    const vx1 = xScale(spec.xRange[1]);
    const vyTop = yScale(spec.yRange[1]);
    const vyBot = yScale(spec.yRange[0]);

    ctx.save();
    ctx.translate(transform.x, transform.y);
    ctx.scale(transform.k, transform.k);
    ctx.globalAlpha = shouldDimBackground ? 0.68 : 0.96;
    ctx.drawImage(bgCanvas, vx0, vyTop, vx1 - vx0, vyBot - vyTop);
    ctx.restore();
}

/**
 * Draw crisp physical environment landmarks directly beneath trajectories (no artificial dashed guide lines):
 * - LunarLander: flat landing pad + two yellow flags
 * - MetaWorld: tabletop border, solid goal ring, and Sawyer robot arm at bottom center
 * - Intersection: exact `highway_env` white continuous curbs + `3.0m / 4.33m` white painted lane stripes
 * - Dash-Driving: exact curved magenta road borders, solid blue centerline, and 10 red static obstacle boxes
 */
export function drawSpatialEnvironmentOverlayOutlines(
    ctx: CanvasRenderingContext2D | null,
    spec: SpatialEnvSpec,
    xScale: d3.ScaleLinear<number, number>,
    yScale: d3.ScaleLinear<number, number>,
    transform: d3.ZoomTransform,
    activeStartState?: (StartStateInfo & Record<string, any>) | null,
    firstEpisodeStartXY?: [number, number] | null,
): void {
    if (!ctx) return;
    const invK = 1.0 / Math.max(transform.k, 0.2);
    const vx0 = xScale(spec.xRange[0]);
    const vx1 = xScale(spec.xRange[1]);
    const vyTop = yScale(spec.yRange[1]);
    const vyBot = yScale(spec.yRange[0]);

    ctx.save();
    ctx.beginPath();
    ctx.rect(vx0, vyTop, vx1 - vx0, vyBot - vyTop);
    ctx.clip();

    if (spec.kind === 'lunarlander') {
        const W_M = 20.0;
        const H_M = 400.0 / 30.0;
        const LEG_DOWN_M = 18.0 / 30.0;
        const helipadY = Number(activeStartState?.helipad_y ?? H_M / 4.0);
        const helipadX1M = Number(activeStartState?.helipad_x1 ?? 8.0);
        const helipadX2M = Number(activeStartState?.helipad_x2 ?? 12.0);
        const toObsX = (bx: number) => (bx - W_M / 2.0) / (W_M / 2.0);
        const toObsY = (by: number) => (by - (helipadY + LEG_DOWN_M)) / (H_M / 2.0);

        const padX1 = xScale(toObsX(helipadX1M));
        const padX2 = xScale(toObsX(helipadX2M));
        const padSurfaceY = yScale(toObsY(helipadY));

        // Crisp flat landing pad bar + two yellow Gymnasium LunarLander flags (zero dashed lines)
        ctx.beginPath();
        ctx.moveTo(padX1, padSurfaceY);
        ctx.lineTo(padX2, padSurfaceY);
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.75)';
        ctx.lineWidth = 4.0 * invK;
        ctx.stroke();
        ctx.strokeStyle = 'rgba(250, 204, 21, 0.96)';
        ctx.lineWidth = 2.4 * invK;
        ctx.stroke();

        const flagTopY = yScale(toObsY(helipadY + 2.04));
        const flagMidY = yScale(toObsY(helipadY + 1.54));
        const flagBannerDx = Math.abs(xScale(toObsX(helipadX1M + 0.85)) - padX1);
        for (const poleX of [padX1, padX2]) {
            ctx.beginPath();
            ctx.moveTo(poleX, padSurfaceY);
            ctx.lineTo(poleX, flagTopY);
            ctx.strokeStyle = 'rgba(30, 41, 59, 0.85)';
            ctx.lineWidth = 2.6 * invK;
            ctx.stroke();
            ctx.strokeStyle = 'rgba(248, 250, 252, 0.96)';
            ctx.lineWidth = 1.4 * invK;
            ctx.stroke();

            ctx.beginPath();
            ctx.moveTo(poleX, flagTopY);
            ctx.lineTo(poleX + flagBannerDx, (flagTopY + flagMidY) * 0.5);
            ctx.lineTo(poleX, flagMidY);
            ctx.closePath();
            ctx.fillStyle = 'rgba(250, 204, 21, 0.95)';
            ctx.fill();
            ctx.strokeStyle = 'rgba(146, 64, 14, 0.85)';
            ctx.lineWidth = 0.9 * invK;
            ctx.stroke();
        }
    } else if (spec.kind === 'metaworld') {
        // Exact MuJoCo tabletop outline: x in [-0.70, +0.70] (1.40m wide), y in [0.20, 1.00] (0.80m deep)
        const tx0 = xScale(-0.70);
        const tx1 = xScale(0.70);
        const tyTop = yScale(1.00);
        const tyBot = yScale(0.20);
        ctx.strokeStyle = 'rgba(71, 85, 105, 0.52)';
        ctx.lineWidth = 1.4 * invK;
        ctx.strokeRect(tx0, tyTop, tx1 - tx0, tyBot - tyTop);

        // Exact MuJoCo 0.16m x 0.16m recessed square goal hole [-0.08, +0.08] x [0.76, 0.92] centered at (0.0, 0.84)
        const hx0 = xScale(-0.08);
        const hx1 = xScale(0.08);
        const hyTop = yScale(0.92);
        const hyBot = yScale(0.76);
        ctx.strokeStyle = 'rgba(21, 128, 61, 0.92)';
        ctx.lineWidth = 2.0 * invK;
        ctx.strokeRect(hx0, hyTop, hx1 - hx0, hyBot - hyTop);

        const gx = xScale(0.0);
        const gy = yScale(0.84);
        const rInner = Math.abs(xScale(0.022) - gx);
        ctx.lineWidth = 1.4 * invK;
        ctx.beginPath();
        ctx.arc(gx, gy, rInner, 0, Math.PI * 2);
        ctx.stroke();

        // Rethink Sawyer base pedestal at MuJoCo world origin (0.0, 0.0), 0.20m in front of the table edge y = 0.20
        const baseX = xScale(0.0);
        const baseY = yScale(0.0);
        const shoulderX = xScale(-0.11);
        const shoulderY = yScale(0.09);
        const forearmX = xScale(-0.035);
        const forearmY = yScale(0.20);

        ctx.fillStyle = 'rgba(30, 41, 59, 0.88)';
        ctx.beginPath();
        ctx.roundRect(baseX - 18 * invK, baseY - 8 * invK, 36 * invK, 16 * invK, 5 * invK);
        ctx.fill();

        ctx.strokeStyle = 'rgba(185, 28, 28, 0.86)';
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.lineWidth = 6.2 * invK;
        ctx.beginPath();
        ctx.moveTo(baseX, baseY);
        ctx.lineTo(shoulderX, shoulderY);
        ctx.lineTo(forearmX, forearmY);
        ctx.stroke();

        for (const [jx, jy, jr] of [
            [baseX, baseY, 6.2 * invK],
            [shoulderX, shoulderY, 4.4 * invK],
            [forearmX, forearmY, 3.8 * invK],
        ]) {
            ctx.fillStyle = '#334155';
            ctx.beginPath();
            ctx.arc(jx, jy, jr, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = '#e2e8f0';
            ctx.lineWidth = 1.0 * invK;
            ctx.stroke();
        }
    } else if (spec.kind === 'intersection') {
        // Exact `highway_env` IntersectionEnv white road markings:
        //   - Continuous white outer curbs along [-4m, +4m] arms stopping at +/-11m + 7m-radius corner arcs centered at (+/-11, +/-11)
        //   - Painted white lane stripes (`STRIPE_LENGTH = 3.0m`, `STRIPE_SPACING = 4.33m`) along x = 0 and y = 0
        const traceOuterCurbs = () => {
            ctx.beginPath();
            // North-West curb: (-4, yMax) -> (-4, 11) -> arc to (-11, 4) -> (xMin, 4)
            ctx.moveTo(xScale(-4), yScale(spec.yRange[1]));
            ctx.lineTo(xScale(-4), yScale(11));
            for (let k = 1; k <= 12; k += 1) {
                const ang = -Math.PI * 0.5 * (k / 12);
                ctx.lineTo(xScale(-11 + 7 * Math.cos(ang)), yScale(11 + 7 * Math.sin(ang)));
            }
            ctx.lineTo(xScale(spec.xRange[0]), yScale(4));

            // North-East curb: (4, yMax) -> (4, 11) -> arc to (11, 4) -> (xMax, 4)
            ctx.moveTo(xScale(4), yScale(spec.yRange[1]));
            ctx.lineTo(xScale(4), yScale(11));
            for (let k = 1; k <= 12; k += 1) {
                const ang = Math.PI + Math.PI * 0.5 * (k / 12);
                ctx.lineTo(xScale(11 + 7 * Math.cos(ang)), yScale(11 + 7 * Math.sin(ang)));
            }
            ctx.lineTo(xScale(spec.xRange[1]), yScale(4));

            // South-East curb: (xMax, -4) -> (11, -4) -> arc to (4, -11) -> (4, yMin)
            ctx.moveTo(xScale(spec.xRange[1]), yScale(-4));
            ctx.lineTo(xScale(11), yScale(-4));
            for (let k = 1; k <= 12; k += 1) {
                const ang = Math.PI * 0.5 + Math.PI * 0.5 * (k / 12);
                ctx.lineTo(xScale(11 + 7 * Math.cos(ang)), yScale(-11 + 7 * Math.sin(ang)));
            }
            ctx.lineTo(xScale(4), yScale(spec.yRange[0]));

            // South-West curb: (xMin, -4) -> (-11, -4) -> arc to (-4, -11) -> (-4, yMin)
            ctx.moveTo(xScale(spec.xRange[0]), yScale(-4));
            ctx.lineTo(xScale(-11), yScale(-4));
            for (let k = 1; k <= 12; k += 1) {
                const ang = Math.PI * 0.5 * (1 - k / 12);
                ctx.lineTo(xScale(-11 + 7 * Math.cos(ang)), yScale(-11 + 7 * Math.sin(ang)));
            }
            ctx.lineTo(xScale(-4), yScale(spec.yRange[0]));
        };

        // Subtle dark under-casing so white `highway_env` markings stay legible over bright white VSUP areas
        ctx.lineCap = 'butt';
        traceOuterCurbs();
        ctx.strokeStyle = 'rgba(51, 65, 85, 0.55)';
        ctx.lineWidth = 2.8 * invK;
        ctx.stroke();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.96)';
        ctx.lineWidth = 1.6 * invK;
        ctx.stroke();

        // Exact `LaneGraphics` painted white stripes (`STRIPE_LENGTH = 3.0m`, `STRIPE_SPACING = 4.33m`)
        const traceCenterStripes = () => {
            ctx.beginPath();
            for (let s = Math.ceil(spec.yRange[0] / 4.33) * 4.33; s < spec.yRange[1]; s += 4.33) {
                const sEnd = Math.min(s + 3.0, spec.yRange[1]);
                ctx.moveTo(xScale(0), yScale(s));
                ctx.lineTo(xScale(0), yScale(sEnd));
            }
            for (let s = Math.ceil(spec.xRange[0] / 4.33) * 4.33; s < spec.xRange[1]; s += 4.33) {
                const sEnd = Math.min(s + 3.0, spec.xRange[1]);
                ctx.moveTo(xScale(s), yScale(0));
                ctx.lineTo(xScale(sEnd), yScale(0));
            }
        };
        traceCenterStripes();
        ctx.strokeStyle = 'rgba(51, 65, 85, 0.48)';
        ctx.lineWidth = 2.5 * invK;
        ctx.stroke();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.94)';
        ctx.lineWidth = 1.4 * invK;
        ctx.stroke();
    } else if (spec.kind === 'dash') {
        // Exact top-view `Rough road` from `dash-rl-env`:
        //   - 10 oriented red static obstacle boxes (`0xdd0000`)
        //   - Solid blue centerline (`0x004488`)
        //   - Solid magenta left & right road boundaries (`0xff40ff`)
        const geom = getDashRoadGeometry();

        // 1. Red static obstacle boxes
        for (const poly of geom.obstaclePolygons) {
            ctx.beginPath();
            poly.forEach(([mx, my], idx) => {
                const px = xScale(mx);
                const py = yScale(my);
                if (idx === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
            });
            ctx.closePath();
            ctx.fillStyle = 'rgba(220, 38, 38, 0.54)';
            ctx.fill();
            ctx.strokeStyle = 'rgba(153, 27, 27, 0.92)';
            ctx.lineWidth = 1.2 * invK;
            ctx.stroke();
        }

        const strokePolyline = (
            pts: Array<[number, number]>,
            haloColor: string,
            haloW: number,
            fgColor: string,
            fgW: number,
        ) => {
            if (pts.length < 2) return;
            ctx.beginPath();
            pts.forEach(([mx, my], idx) => {
                const px = xScale(mx);
                const py = yScale(my);
                if (idx === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
            });
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.strokeStyle = haloColor;
            ctx.lineWidth = haloW;
            ctx.stroke();
            ctx.strokeStyle = fgColor;
            ctx.lineWidth = fgW;
            ctx.stroke();
        };

        // 2. Solid blue centerline (`Editor.js` 0x004488 -> #005bb5)
        strokePolyline(
            geom.centerline,
            'rgba(15, 23, 42, 0.42)',
            3.0 * invK,
            'rgba(0, 96, 192, 0.88)',
            1.8 * invK,
        );

        // 3. Solid magenta left & right road boundaries (`Editor.js` 0xff40ff)
        strokePolyline(
            geom.leftBoundary,
            'rgba(30, 41, 59, 0.45)',
            2.8 * invK,
            'rgba(228, 52, 235, 0.92)',
            1.65 * invK,
        );
        strokePolyline(
            geom.rightBoundary,
            'rgba(30, 41, 59, 0.45)',
            2.8 * invK,
            'rgba(228, 52, 235, 0.92)',
            1.65 * invK,
        );
    }

    // Shared starting position ring at step 0
    let startXY: [number, number] | null = null;
    if (Array.isArray(activeStartState?.start_xy) && activeStartState.start_xy.length >= 2) {
        startXY = [Number(activeStartState.start_xy[0]), Number(activeStartState.start_xy[1])];
    } else if (firstEpisodeStartXY) {
        startXY = firstEpisodeStartXY;
    }
    if (startXY && Number.isFinite(startXY[0]) && Number.isFinite(startXY[1])) {
        const sx = xScale(startXY[0]);
        const sy = yScale(startXY[1]);
        ctx.beginPath();
        ctx.arc(sx, sy, 5.2 * invK, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(56, 189, 248, 0.25)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(14, 165, 233, 0.92)';
        ctx.lineWidth = 1.5 * invK;
        ctx.stroke();
    }

    ctx.restore();

    // Outer viewport border
    ctx.save();
    ctx.strokeStyle = 'rgba(100, 116, 139, 0.45)';
    ctx.lineWidth = 1.0 * invK;
    ctx.strokeRect(vx0, vyTop, vx1 - vx0, vyBot - vyTop);
    ctx.restore();
}
