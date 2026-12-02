import * as d3 from 'd3';
import { Color2D } from '../projection_utils/2dcolormaps';

/**
 * Shared utility functions for trajectory coloring across components
 */

const normalize = (value: number, min: number, max: number): number => {
    if (!Number.isFinite(value)) return 0.5;
    if (max === min) return 0.5;
    const ratio = (value - min) / (max - min);
    return Math.min(1, Math.max(0, ratio));
};

const extent = (values: number[]): [number, number] => {
    if (values.length === 0) return [0, 1];
    let min = values[0];
    let max = values[0];
    for (let i = 1; i < values.length; i += 1) {
        const value = values[i];
        if (!Number.isFinite(value)) {
            continue;
        }
        if (value < min) min = value;
        if (value > max) max = value;
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
        return [0, 1];
    }
    return [min, max];
};

/**
 * Similarity-based color assignment using final states
 * This function computes colors based on the final positions of trajectories,
 * assigning similar colors to trajectories that end in similar states.
 */
export function computeTrajectoryColors(episodeToPaths: Map<number, number[][]>): Map<number, string> {
    const trajectoryColors = new Map<number, string>();
    const finalStates = new Map<number, [number, number]>();

    // Extract final states for each trajectory
    episodeToPaths.forEach((pathPoints, episodeIdx) => {
        if (pathPoints.length > 0) {
            const finalState = pathPoints[pathPoints.length - 1];
            finalStates.set(episodeIdx, [finalState[0], finalState[1]]);
        }
    });

    const episodes = Array.from(finalStates.keys());
    const finalStateArray = episodes.map((ep) => finalStates.get(ep)).filter(Boolean) as [number, number][];

    if (finalStateArray.length === 0) {
        return trajectoryColors;
    }

    const xs = finalStateArray.map(([x]) => x);
    const ys = finalStateArray.map(([, y]) => y);
    const [xMin, xMax] = extent(xs);
    const [yMin, yMax] = extent(ys);

    const colorMapReady = Color2D.isReady();
    if (!colorMapReady) {
        void Color2D.ensureReady();
    }

    episodes.forEach((episodeIdx, i) => {
        const finalState = finalStateArray[i];
        if (!finalState) {
            return;
        }

        const [x, y] = finalState;
        const normalizedX = normalize(x, xMin, xMax);
        const normalizedY = normalize(y, yMin, yMax);

        const color = Color2D.getColorNormalized(normalizedX, normalizedY);
        trajectoryColors.set(episodeIdx, color ?? getFallbackColor(episodeIdx));
    });

    return trajectoryColors;
}

/**
 * Fallback color function for episodes without final states
 * Uses golden angle for good color distribution
 */
export function getFallbackColor(index: number): string {
    const hue = (index * 137.508) % 360; // Golden angle for good distribution
    return `hsl(${Math.round(hue)}, 70%, 50%)`;
}

/**
 * Get color for an episode, preferring similarity-based colors with fallback
 */
export function getEpisodeColor(
    episodeIdx: number,
    trajectoryColors: Map<number, string>,
    fallbackToIndex: boolean = true
): string {
    if (episodeIdx === -1) return '#888888';
    
    // Try similarity-based color first
    const similarityColor = trajectoryColors.get(episodeIdx);
    if (similarityColor) {
        return similarityColor;
    }
    
    // Fallback to golden angle distribution
    if (fallbackToIndex) {
        return getFallbackColor(episodeIdx);
    }
    
    return '#888888';
}

export interface SimilarityOrderedEpisodes {
    orderedEpisodes: number[];
    displayIndexByEpisode: Map<number, number>;
}

/**
 * Orders episodes by visual color similarity (primary, in perceptual CIE Lab space)
 * and 2D trajectory spatial similarity (secondary tie-breaker for identical/close colors),
 * using multi-start nearest-neighbor + open-path 2-opt optimization.
 *
 * Returns both the ordered raw episode indices and a `rawEpisode -> displayIndex (0..N-1)` map
 * so UI components can display sequential labels without mutating backend episode IDs.
 */
export function orderEpisodesBySimilarity(
    episodes: number[],
    trajectoryColors?: Map<number, string> | null,
    projectionStates?: number[][] | null,
    episodeIndices?: number[] | null
): SimilarityOrderedEpisodes {
    const uniqueEpisodes = Array.from(new Set(episodes));
    const n = uniqueEpisodes.length;
    if (n <= 1) {
        const displayIndexByEpisode = new Map<number, number>();
        uniqueEpisodes.forEach((ep, idx) => displayIndexByEpisode.set(ep, idx));
        return { orderedEpisodes: uniqueEpisodes, displayIndexByEpisode };
    }

    // Extract optional 2D trajectory summary per episode (final state + mean path position)
    const rawCoordsByEp = new Map<number, { endX: number; endY: number; meanX: number; meanY: number }>();
    if (
        Array.isArray(projectionStates) &&
        Array.isArray(episodeIndices) &&
        projectionStates.length > 0 &&
        projectionStates.length === episodeIndices.length
    ) {
        const accum = new Map<number, { sumX: number; sumY: number; count: number; lastX: number; lastY: number }>();
        for (let i = 0; i < projectionStates.length; i += 1) {
            const ep = episodeIndices[i];
            const pt = projectionStates[i];
            if (!pt || pt.length < 2) continue;
            const x = Number(pt[0]);
            const y = Number(pt[1]);
            if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
            const cur = accum.get(ep);
            if (cur) {
                cur.sumX += x;
                cur.sumY += y;
                cur.count += 1;
                cur.lastX = x;
                cur.lastY = y;
            } else {
                accum.set(ep, { sumX: x, sumY: y, count: 1, lastX: x, lastY: y });
            }
        }
        accum.forEach((val, ep) => {
            if (val.count > 0) {
                rawCoordsByEp.set(ep, {
                    endX: val.lastX,
                    endY: val.lastY,
                    meanX: val.sumX / val.count,
                    meanY: val.sumY / val.count,
                });
            }
        });
    }

    const allX: number[] = [];
    const allY: number[] = [];
    rawCoordsByEp.forEach((c) => {
        allX.push(c.endX, c.meanX);
        allY.push(c.endY, c.meanY);
    });
    const [minX, maxX] = extent(allX);
    const [minY, maxY] = extent(allY);

    type EpFeature = {
        ep: number;
        l: number;
        a: number;
        b: number;
        hueSortKey: number;
        hasCoords: boolean;
        endX: number;
        endY: number;
        meanX: number;
        meanY: number;
    };

    const features: EpFeature[] = uniqueEpisodes.map((ep) => {
        const cssColor = trajectoryColors?.get(ep) || getFallbackColor(ep);
        const lab = d3.lab(cssColor);
        const hcl = d3.hcl(lab);
        const L = Number.isFinite(lab.l) ? lab.l : 50;
        const A = Number.isFinite(lab.a) ? lab.a : 0;
        const B = Number.isFinite(lab.b) ? lab.b : 0;
        // Chromatic colors sort by hue [0, 360); achromatic grays sort after chromatic colors by lightness
        const hueSortKey =
            Number.isFinite(hcl.h) && (hcl.c ?? 0) > 4
                ? ((hcl.h % 360) + 360) % 360
                : 360 + L;

        const coord = rawCoordsByEp.get(ep);
        return {
            ep,
            l: L,
            a: A,
            b: B,
            hueSortKey,
            hasCoords: Boolean(coord),
            endX: coord ? normalize(coord.endX, minX, maxX) : 0.5,
            endY: coord ? normalize(coord.endY, minY, maxY) : 0.5,
            meanX: coord ? normalize(coord.meanX, minX, maxX) : 0.5,
            meanY: coord ? normalize(coord.meanY, minY, maxY) : 0.5,
        };
    });

    // Symmetric pairwise dissimilarity matrix (color distance dominates so same colors stay together;
    // trajectory spatial distance breaks ties cleanly within similar/identical colors)
    const dist = Array.from({ length: n }, () => new Float64Array(n));
    for (let i = 0; i < n; i += 1) {
        const fi = features[i];
        for (let j = i + 1; j < n; j += 1) {
            const fj = features[j];
            const dl = fi.l - fj.l;
            const da = fi.a - fj.a;
            const db = fi.b - fj.b;
            const colorDist = Math.sqrt(dl * dl + da * da + db * db) / 100;

            let trajDist = 0;
            if (fi.hasCoords && fj.hasCoords) {
                const endDist = Math.hypot(fi.endX - fj.endX, fi.endY - fj.endY);
                const meanDist = Math.hypot(fi.meanX - fj.meanX, fi.meanY - fj.meanY);
                trajDist = endDist + 0.5 * meanDist;
            }

            const d = colorDist + 0.12 * trajDist;
            dist[i][j] = d;
            dist[j][i] = d;
        }
    }

    const computePathCost = (order: number[]): number => {
        let total = 0;
        for (let k = 0; k < order.length - 1; k += 1) {
            total += dist[order[k]][order[k + 1]];
        }
        return total;
    };

    // Multi-start greedy nearest-neighbor to seed the best open path
    let bestOrder: number[] = [];
    let bestCost = Infinity;
    const maxStarts = Math.min(n, 48);
    for (let startIdx = 0; startIdx < maxStarts; startIdx += 1) {
        const visited = new Uint8Array(n);
        const order = new Array<number>(n);
        order[0] = startIdx;
        visited[startIdx] = 1;

        for (let step = 1; step < n; step += 1) {
            const prev = order[step - 1];
            let nextNode = -1;
            let nextDist = Infinity;
            for (let cand = 0; cand < n; cand += 1) {
                if (visited[cand]) continue;
                const d = dist[prev][cand];
                if (
                    d < nextDist - 1e-12 ||
                    (Math.abs(d - nextDist) <= 1e-12 &&
                        (nextNode === -1 || features[cand].ep < features[nextNode].ep))
                ) {
                    nextDist = d;
                    nextNode = cand;
                }
            }
            order[step] = nextNode;
            visited[nextNode] = 1;
        }

        const cost = computePathCost(order);
        if (cost < bestCost - 1e-12) {
            bestCost = cost;
            bestOrder = order;
        }
    }

    // Open-path 2-opt refinement (reverses any sub-segment [a..b], including prefix or suffix)
    const reverseSubarray = (arr: number[], left: number, right: number) => {
        let l = left;
        let r = right;
        while (l < r) {
            const tmp = arr[l];
            arr[l] = arr[r];
            arr[r] = tmp;
            l += 1;
            r -= 1;
        }
    };

    let improved = true;
    let guard = 0;
    while (improved && guard < 64) {
        improved = false;
        guard += 1;
        for (let a = 0; a < n - 1; a += 1) {
            for (let b = a + 1; b < n; b += 1) {
                if (a === 0 && b === n - 1) continue;
                const oldLeft = a > 0 ? dist[bestOrder[a - 1]][bestOrder[a]] : 0;
                const oldRight = b < n - 1 ? dist[bestOrder[b]][bestOrder[b + 1]] : 0;
                const newLeft = a > 0 ? dist[bestOrder[a - 1]][bestOrder[b]] : 0;
                const newRight = b < n - 1 ? dist[bestOrder[a]][bestOrder[b + 1]] : 0;
                const delta = newLeft + newRight - (oldLeft + oldRight);
                if (delta < -1e-9) {
                    reverseSubarray(bestOrder, a, b);
                    bestCost += delta;
                    improved = true;
                }
            }
        }
    }

    // Deterministic orientation: start from the lower hue (e.g. warm red -> yellow -> green -> blue -> purple)
    const firstFeat = features[bestOrder[0]];
    const lastFeat = features[bestOrder[n - 1]];
    if (
        firstFeat.hueSortKey > lastFeat.hueSortKey + 1e-6 ||
        (Math.abs(firstFeat.hueSortKey - lastFeat.hueSortKey) <= 1e-6 && firstFeat.ep > lastFeat.ep)
    ) {
        bestOrder.reverse();
    }

    const orderedEpisodes = bestOrder.map((idx) => features[idx].ep);
    const displayIndexByEpisode = new Map<number, number>();
    orderedEpisodes.forEach((ep, displayIdx) => {
        displayIndexByEpisode.set(ep, displayIdx);
    });

    return { orderedEpisodes, displayIndexByEpisode };
}

export function getEpisodeDisplayNumber(
    episodeIdx: number,
    displayIndexByEpisode?: Map<number, number> | null
): number {
    if (!displayIndexByEpisode) return episodeIdx;
    return displayIndexByEpisode.get(episodeIdx) ?? episodeIdx;
}
