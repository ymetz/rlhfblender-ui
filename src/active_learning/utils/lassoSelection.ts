/**
 * Pure 2D polygon & polyline-segment geometry utilities for freehand Lasso Cluster Selection.
 */

export type Point2D = [number, number];

/**
 * Downsample consecutive freehand pointer samples closer than `minDist` so SVG path updates
 * and polygon intersection checks stay fast during long drags.
 */
export function simplifyLassoPoints(points: Point2D[], minDist = 2.5): Point2D[] {
    if (points.length <= 2) return points.slice();
    const minDistSq = minDist * minDist;
    const out: Point2D[] = [points[0]];
    for (let i = 1; i < points.length; i += 1) {
        const prev = out[out.length - 1];
        const cur = points[i];
        const dx = cur[0] - prev[0];
        const dy = cur[1] - prev[1];
        if (dx * dx + dy * dy >= minDistSq) {
            out.push(cur);
        }
    }
    return out;
}

/**
 * Standard even-odd ray-casting point-in-polygon test (handles concave & freehand loops).
 */
export function isPointInPolygon(pt: Point2D, polygon: Point2D[]): boolean {
    const n = polygon.length;
    if (n < 3) return false;
    const x = pt[0];
    const y = pt[1];
    let inside = false;
    for (let i = 0, j = n - 1; i < n; j = i++) {
        const xi = polygon[i][0];
        const yi = polygon[i][1];
        const xj = polygon[j][0];
        const yj = polygon[j][1];

        const intersects =
            yi > y !== yj > y &&
            x < ((xj - xi) * (y - yi)) / (yj - yi + 0.0) + xi;
        if (intersects) {
            inside = !inside;
        }
    }
    return inside;
}

function cross2D(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
    return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function onSegment(ax: number, ay: number, bx: number, by: number, px: number, py: number): boolean {
    return (
        px >= Math.min(ax, bx) - 1e-9 &&
        px <= Math.max(ax, bx) + 1e-9 &&
        py >= Math.min(ay, by) - 1e-9 &&
        py <= Math.max(ay, by) + 1e-9
    );
}

/**
 * Exact 2D line-segment intersection test between `a0->a1` and `b0->b1`.
 */
export function segmentsIntersect(a0: Point2D, a1: Point2D, b0: Point2D, b1: Point2D): boolean {
    const [ax0, ay0] = a0;
    const [ax1, ay1] = a1;
    const [bx0, by0] = b0;
    const [bx1, by1] = b1;

    if (
        Math.max(ax0, ax1) < Math.min(bx0, bx1) ||
        Math.min(ax0, ax1) > Math.max(bx0, bx1) ||
        Math.max(ay0, ay1) < Math.min(by0, by1) ||
        Math.min(ay0, ay1) > Math.max(by0, by1)
    ) {
        return false;
    }

    const d1 = cross2D(ax0, ay0, ax1, ay1, bx0, by0);
    const d2 = cross2D(ax0, ay0, ax1, ay1, bx1, by1);
    const d3 = cross2D(bx0, by0, bx1, by1, ax0, ay0);
    const d4 = cross2D(bx0, by0, bx1, by1, ax1, ay1);

    if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
        return true;
    }
    if (Math.abs(d1) <= 1e-9 && onSegment(ax0, ay0, ax1, ay1, bx0, by0)) return true;
    if (Math.abs(d2) <= 1e-9 && onSegment(ax0, ay0, ax1, ay1, bx1, by1)) return true;
    if (Math.abs(d3) <= 1e-9 && onSegment(bx0, by0, bx1, by1, ax0, ay0)) return true;
    if (Math.abs(d4) <= 1e-9 && onSegment(bx0, by0, bx1, by1, ax1, ay1)) return true;
    return false;
}

export interface PolygonBounds {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
}

export function computePolygonBounds(polygon: Point2D[]): PolygonBounds {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < polygon.length; i += 1) {
        const [x, y] = polygon[i];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
    }
    return { minX, maxX, minY, maxY };
}

export function doesSegmentCrossPolygonBoundary(
    p0: Point2D,
    p1: Point2D,
    polygon: Point2D[],
    bounds: PolygonBounds
): boolean {
    if (
        Math.max(p0[0], p1[0]) < bounds.minX ||
        Math.min(p0[0], p1[0]) > bounds.maxX ||
        Math.max(p0[1], p1[1]) < bounds.minY ||
        Math.min(p0[1], p1[1]) > bounds.maxY
    ) {
        return false;
    }
    const n = polygon.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
        if (segmentsIntersect(p0, p1, polygon[j], polygon[i])) {
            return true;
        }
    }
    return false;
}

/**
 * Return sorted unique global state indices for all states inside `lassoPolygon`
 * AND all outgoing transitions `(s_t -> s_{t+1})` whose segment passes through `lassoPolygon`.
 */
export function computeLassoSelectedStateIndices(
    lassoPolygon: Point2D[],
    episodeToScaledPaths: Map<number, number[][]>,
    episodeGlobalIndices: Map<number, number[]>
): number[] {
    if (!lassoPolygon || lassoPolygon.length < 3) return [];

    const bounds = computePolygonBounds(lassoPolygon);
    const matched = new Set<number>();

    episodeToScaledPaths.forEach((scaledPts, episodeIdx) => {
        const gIdxs = episodeGlobalIndices.get(episodeIdx);
        if (!scaledPts || !gIdxs || scaledPts.length === 0) return;

        const len = Math.min(scaledPts.length, gIdxs.length);
        const insideFlags = new Array<boolean>(len);

        for (let k = 0; k < len; k += 1) {
            const pt = scaledPts[k];
            const x = pt[0];
            const y = pt[1];
            const inBbox =
                x >= bounds.minX &&
                x <= bounds.maxX &&
                y >= bounds.minY &&
                y <= bounds.maxY;
            const inside = inBbox && isPointInPolygon([x, y], lassoPolygon);
            insideFlags[k] = inside;
            if (inside) {
                matched.add(gIdxs[k]);
            }
        }

        // Also select transitions `(s_k -> s_{k+1})` that slice across the lasso even if endpoints lie outside
        for (let k = 0; k < len - 1; k += 1) {
            if (insideFlags[k]) continue;
            const p0: Point2D = [scaledPts[k][0], scaledPts[k][1]];
            const p1: Point2D = [scaledPts[k + 1][0], scaledPts[k + 1][1]];
            if (doesSegmentCrossPolygonBoundary(p0, p1, lassoPolygon, bounds)) {
                matched.add(gIdxs[k]);
            }
        }
    });

    return Array.from(matched).sort((a, b) => a - b);
}
