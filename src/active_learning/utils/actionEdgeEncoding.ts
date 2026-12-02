import * as d3 from 'd3';
import {
    DEFAULT_DIVERGENCE_THRESHOLD,
    computeDivergenceVisualStrength,
    type ActionGlyphEncodingMode,
    type StepDivergenceRecord,
} from './trajectoryDifference';

export type ActionEncodingKind = 'discrete' | 'continuous_1d' | 'continuous_nd';

export type DiscreteGlyphShape =
    | 'diamond'
    | 'circle'
    | 'triangle'
    | 'square'
    | 'pentagon'
    | 'hexagon'
    | 'star';

export interface ActionSpaceSpec {
    kind: ActionEncodingKind;
    numDims: number; // Number of continuous dims D, or number of discrete actions K
    labels: string[];
    low: number[];
    high: number[];
    hasNegativeBounds: boolean;
    colors: string[];
    shapes: DiscreteGlyphShape[];
    isOneHot: boolean;
    actionTransform?: 'lunar_thrusters';
}

// Diverging Z-StarD fill colors (matching Fuchs et al. Z-StarD glyph: red outside 0-ring, blue inside 0-ring)
export const ZSTARD_POSITIVE_FILL = '#d73027';
export const ZSTARD_NEGATIVE_FILL = '#2b6cb0';
export const ZSTARD_RING_STROKE = '#1f2937';
export const DECISION_DIVERGENCE_ACCENT = '#7c3aed';

export const CONTINUOUS_DIM_COLORS: string[] = [
    '#d97706',
    '#c0392b',
    '#2563eb',
    '#15803d',
    '#7c3aed',
    '#0d9488',
    '#db2777',
    '#4f46e5',
];

export const DISCRETE_ACTION_COLORS: string[] = [
    '#0d9488', // Teal
    '#2563eb', // Royal blue
    '#d97706', // Amber gold
    '#e11d48', // Crimson rose
    '#7c3aed', // Vivid purple
    '#ea580c', // Burnt orange
    '#16a34a', // Forest green
    '#db2777', // Magenta
];

export const DISCRETE_GLYPH_SHAPES: DiscreteGlyphShape[] = [
    'diamond',
    'circle',
    'triangle',
    'square',
    'pentagon',
    'hexagon',
    'star',
];

export const NEUTRAL_TRAJECTORY_COLOR = 'rgba(22, 30, 46, 0.78)';
export const NEUTRAL_TRAJECTORY_DIMMED_COLOR = 'rgba(22, 30, 46, 0.32)';
export const CONTINUOUS_SPINE_COLOR = '#c4b59b';
export const CONTINUOUS_SPINE_CASING_COLOR = '#26292e';
export const STEP_NODE_FILL_COLOR = '#333538';

export type UnselectedTrajectoryStyle = 'light' | 'episode' | 'dark';

export const DEFAULT_UNSELECTED_TRAJECTORY_STYLE: UnselectedTrajectoryStyle = 'light';

export const UNSELECTED_TRAJECTORY_STYLE_OPTIONS: Array<{
    id: UnselectedTrajectoryStyle;
    label: string;
    description: string;
}> = [
    {
        id: 'light',
        label: 'White',
        description: 'Bright white core inside a thin dark casing (default)',
    },
    {
        id: 'episode',
        label: 'Colored',
        description: 'Colored by 2D endpoint position (matches Ep cards & end-state squares)',
    },
    {
        id: 'dark',
        label: 'Black',
        description: 'High-contrast near-black fallback line with a subtle light halo',
    },
];

export function normalizeUnselectedTrajectoryStyle(raw?: string | null): UnselectedTrajectoryStyle {
    const cleaned = (raw ?? '').trim().toLowerCase();
    if (cleaned === 'episode' || cleaned === 'color' || cleaned === 'colored' || cleaned === 'index' || cleaned === 'endpoint') {
        return 'episode';
    }
    if (cleaned === 'dark' || cleaned === 'black') {
        return 'dark';
    }
    return 'light';
}

export function getInitialUnselectedTrajectoryStyleFromUrl(search?: string): UnselectedTrajectoryStyle {
    try {
        const query =
            search !== undefined
                ? search
                : typeof window !== 'undefined'
                    ? window.location.search
                    : '';
        if (!query) return DEFAULT_UNSELECTED_TRAJECTORY_STYLE;
        const params = new URLSearchParams(query);
        const raw = params.get('trajectory_style') ?? params.get('line_style');
        if (!raw) return DEFAULT_UNSELECTED_TRAJECTORY_STYLE;
        return normalizeUnselectedTrajectoryStyle(raw);
    } catch {
        return DEFAULT_UNSELECTED_TRAJECTORY_STYLE;
    }
}

const clamp = (val: number, minVal: number, maxVal: number): number =>
    Math.min(maxVal, Math.max(minVal, val));

function extractLabelsFromInfo(
    rawLabels: any,
    fallbackLabels: string[] | undefined,
    count: number,
    prefix: string
): string[] {
    const result: string[] = [];
    const labelObj = rawLabels && typeof rawLabels === 'object' && !Array.isArray(rawLabels) ? rawLabels : null;
    const labelArr = Array.isArray(rawLabels) ? rawLabels : null;

    for (let i = 0; i < count; i++) {
        let candidate: string | undefined;
        if (labelObj && labelObj[String(i)] !== undefined) {
            candidate = String(labelObj[String(i)]);
        } else if (labelObj && labelObj[i] !== undefined) {
            candidate = String(labelObj[i]);
        } else if (labelArr && labelArr[i] !== undefined) {
            candidate = String(labelArr[i]);
        } else if (fallbackLabels && fallbackLabels[i] !== undefined && fallbackLabels[i] !== '') {
            candidate = String(fallbackLabels[i]);
        }
        result.push(candidate && candidate.trim().length > 0 ? candidate.trim() : `${prefix} ${i}`);
    }
    return result;
}

function isLikelyOneHotRow(row: number[]): boolean {
    if (!Array.isArray(row) || row.length < 2) return false;
    let sum = 0;
    let ones = 0;
    for (let i = 0; i < row.length; i++) {
        const v = Number(row[i]);
        if (!Number.isFinite(v)) return false;
        if (Math.abs(v) < 1e-5) continue;
        if (Math.abs(v - 1) < 1e-5) {
            ones += 1;
            sum += v;
        } else {
            return false;
        }
    }
    return ones === 1 && Math.abs(sum - 1) < 1e-4;
}

/**
 * Resolve action-space metadata from backend `action_space_info` + observed `actionData` fallback.
 */
export function resolveActionSpaceSpec(
    actionData: any[] = [],
    actionSpaceInfo?: any | null,
    fallbackActionLabels?: string[],
    environmentId?: string | null
): ActionSpaceSpec | null {
    const envSlug = String(environmentId || '')
        .toLowerCase()
        .replace(/[_-]/g, '');
    const rawInfoLabels =
        actionSpaceInfo?.labels && typeof actionSpaceInfo.labels === 'object'
            ? Object.values(actionSpaceInfo.labels).map((v) => String(v).toLowerCase())
            : [];
    const isLunarContinuous =
        (envSlug.includes('lunarlander') && !/discrete/i.test(String(actionSpaceInfo?.label || ''))) ||
        (rawInfoLabels.some((l) => l.includes('main_engine')) &&
            rawInfoLabels.some((l) => l.includes('lateral_thruster')));

    if (isLunarContinuous) {
        // Decompose 2D LunarLander control [main, lateral] into its 3 physical thrusters:
        //   0 (12 o'clock / Top):          Main Thruster   (action[0] > 0)
        //   1 (4 o'clock  / Bottom-Right): Right Thruster  (action[1] > +0.5)
        //   2 (8 o'clock  / Bottom-Left):  Left Thruster   (action[1] < -0.5)
        return {
            kind: 'continuous_nd',
            numDims: 3,
            labels: ['Main Thruster', 'Right Thruster', 'Left Thruster'],
            low: [0, 0, 0],
            high: [1, 1, 1],
            hasNegativeBounds: false,
            colors: [CONTINUOUS_DIM_COLORS[0], CONTINUOUS_DIM_COLORS[2], CONTINUOUS_DIM_COLORS[5]],
            shapes: [],
            isOneHot: false,
            actionTransform: 'lunar_thrusters',
        };
    }
    const validSamples: any[] = [];
    for (let i = 0; i < actionData.length && validSamples.length < 240; i++) {
        const item = actionData[i];
        if (item !== null && item !== undefined) {
            validSamples.push(item);
        }
    }

    const labelStr = String(actionSpaceInfo?.label || '');
    const dtypeStr = String(actionSpaceInfo?.dtype || '');
    const infoSaysDiscrete =
        /discrete/i.test(labelStr) ||
        (/^int/i.test(dtypeStr) && !/box/i.test(labelStr));
    const infoSaysContinuous =
        /box/i.test(labelStr) ||
        (/float/i.test(dtypeStr) && !/discrete/i.test(labelStr));

    if (validSamples.length === 0 && !actionSpaceInfo) {
        return null;
    }

    const firstSample = validSamples[0];
    const sampleIsArray = Array.isArray(firstSample);
    const sampleLen = sampleIsArray ? firstSample.length : typeof firstSample === 'number' ? 1 : 0;

    const allSamplesOneHot =
        sampleIsArray &&
        sampleLen >= 2 &&
        validSamples.length > 0 &&
        validSamples.every((row) => Array.isArray(row) && isLikelyOneHotRow(row));

    const allSamplesDiscreteInts =
        validSamples.length > 0 &&
        validSamples.every((row) => {
            const v = Array.isArray(row) ? (row.length === 1 ? Number(row[0]) : NaN) : Number(row);
            return Number.isFinite(v) && Number.isInteger(v) && v >= 0 && v < 32;
        });

    const isDiscrete =
        infoSaysDiscrete ||
        (!infoSaysContinuous && (allSamplesOneHot || allSamplesDiscreteInts));

    if (isDiscrete) {
        const isOneHot = sampleIsArray && sampleLen >= 2 && (allSamplesOneHot || infoSaysDiscrete);
        let maxObservedIdx = 0;
        for (const row of validSamples) {
            if (isOneHot && Array.isArray(row)) {
                maxObservedIdx = Math.max(maxObservedIdx, row.length - 1);
            } else {
                const v = Array.isArray(row) ? Number(row[0]) : Number(row);
                if (Number.isFinite(v) && v >= 0) {
                    maxObservedIdx = Math.max(maxObservedIdx, Math.round(v));
                }
            }
        }

        const infoLabelCount =
            actionSpaceInfo?.labels && typeof actionSpaceInfo.labels === 'object'
                ? Object.keys(actionSpaceInfo.labels).length
                : 0;
        const infoShapeCount =
            Array.isArray(actionSpaceInfo?.shape) && actionSpaceInfo.shape.length > 0
                ? Number(actionSpaceInfo.shape[0]) || 0
                : 0;
        const discreteMatch = labelStr.match(/Discrete\(\(?(\d+)/i);
        const parsedDiscreteN = discreteMatch ? parseInt(discreteMatch[1], 10) : 0;

        const numActions = Math.max(
            2,
            isOneHot ? sampleLen : 0,
            infoLabelCount,
            parsedDiscreteN,
            infoShapeCount > 1 ? infoShapeCount : 0,
            fallbackActionLabels?.length || 0,
            maxObservedIdx + 1
        );

        const labels = extractLabelsFromInfo(
            actionSpaceInfo?.labels,
            fallbackActionLabels,
            numActions,
            'Action'
        );
        const colors = Array.from(
            { length: numActions },
            (_, idx) => DISCRETE_ACTION_COLORS[idx % DISCRETE_ACTION_COLORS.length]
        );
        const shapes = Array.from(
            { length: numActions },
            (_, idx) => DISCRETE_GLYPH_SHAPES[idx % DISCRETE_GLYPH_SHAPES.length]
        );

        return {
            kind: 'discrete',
            numDims: numActions,
            labels,
            low: [0],
            high: [numActions - 1],
            hasNegativeBounds: false,
            colors,
            shapes,
            isOneHot,
        };
    }

    // Continuous action space
    const infoShapeDim =
        Array.isArray(actionSpaceInfo?.shape) && actionSpaceInfo.shape.length > 0
            ? Number(actionSpaceInfo.shape[0]) || 0
            : 0;
    const numDims = Math.max(1, sampleIsArray ? sampleLen : infoShapeDim || 1);

    const obsMin = Array.from({ length: numDims }, () => Infinity);
    const obsMax = Array.from({ length: numDims }, () => -Infinity);
    for (const row of validSamples) {
        for (let d = 0; d < numDims; d++) {
            const raw = Array.isArray(row) ? Number(row[d]) : d === 0 ? Number(row) : NaN;
            if (Number.isFinite(raw)) {
                if (raw < obsMin[d]) obsMin[d] = raw;
                if (raw > obsMax[d]) obsMax[d] = raw;
            }
        }
    }

    const low: number[] = [];
    const high: number[] = [];
    for (let d = 0; d < numDims; d++) {
        const rawLow = Array.isArray(actionSpaceInfo?.low) ? Number(actionSpaceInfo.low[d]) : NaN;
        const rawHigh = Array.isArray(actionSpaceInfo?.high) ? Number(actionSpaceInfo.high[d]) : NaN;

        const validInfoBounds =
            Number.isFinite(rawLow) &&
            Number.isFinite(rawHigh) &&
            Math.abs(rawLow) < 1e6 &&
            Math.abs(rawHigh) < 1e6 &&
            rawHigh > rawLow;

        if (validInfoBounds) {
            low.push(rawLow);
            high.push(rawHigh);
        } else if (Number.isFinite(obsMin[d]) && Number.isFinite(obsMax[d])) {
            if (obsMin[d] >= -1.05 && obsMax[d] <= 1.05) {
                low.push(obsMin[d] < -0.02 ? -1 : 0);
                high.push(1);
            } else {
                const span = Math.max(1e-3, obsMax[d] - obsMin[d]);
                low.push(obsMin[d] - 0.05 * span);
                high.push(obsMax[d] + 0.05 * span);
            }
        } else {
            low.push(-1);
            high.push(1);
        }
    }

    const hasNegativeBounds = low.some((l) => l < -1e-6);
    const labels = extractLabelsFromInfo(
        actionSpaceInfo?.labels,
        fallbackActionLabels,
        numDims,
        'Dim'
    );
    const colors = Array.from(
        { length: numDims },
        (_, idx) => CONTINUOUS_DIM_COLORS[idx % CONTINUOUS_DIM_COLORS.length]
    );

    return {
        kind: numDims === 1 ? 'continuous_1d' : 'continuous_nd',
        numDims,
        labels,
        low,
        high,
        hasNegativeBounds,
        colors,
        shapes: [],
        isOneHot: false,
    };
}

/**
 * Parse a raw action entry into a discrete action index `0..K-1`.
 */
export function parseDiscreteActionIndex(rawAction: any, spec: ActionSpaceSpec): number {
    if (rawAction === null || rawAction === undefined) return 0;
    if (Array.isArray(rawAction)) {
        if (spec.isOneHot || rawAction.length > 1) {
            let bestIdx = 0;
            let bestVal = -Infinity;
            for (let i = 0; i < rawAction.length; i++) {
                const v = Number(rawAction[i]);
                if (Number.isFinite(v) && v > bestVal) {
                    bestVal = v;
                    bestIdx = i;
                }
            }
            return clamp(bestIdx, 0, Math.max(0, spec.numDims - 1));
        }
        const scalar = Number(rawAction[0]);
        return Number.isFinite(scalar) ? clamp(Math.round(scalar), 0, Math.max(0, spec.numDims - 1)) : 0;
    }
    const scalar = Number(rawAction);
    return Number.isFinite(scalar) ? clamp(Math.round(scalar), 0, Math.max(0, spec.numDims - 1)) : 0;
}

/**
 * Normalize a continuous action vector so `0` maps to `0` (`[-1, 1]` when bounds straddle 0, else `[0, 1]`).
 * Missing or non-finite dimensions stay `null` rather than counting as `0`.
 */
export function normalizeContinuousAction(rawAction: any, spec: ActionSpaceSpec): Array<number | null> {
    if (spec.actionTransform === 'lunar_thrusters') {
        if (!Array.isArray(rawAction) || rawAction.length < 2) {
            return [null, null, null];
        }
        const a0 = Number(rawAction[0]);
        const a1 = Number(rawAction[1]);
        if (!Number.isFinite(a0) || !Number.isFinite(a1)) {
            return [null, null, null];
        }
        // Exact Gymnasium Box2D LunarLanderContinuous thruster activation physics:
        //   main engine fires for a0 > 0 with m_power = (clamp(a0, 0, 1) + 1) * 0.5 in [0.5, 1.0]
        //   right thruster fires for a1 > +0.5 with s_power = clamp(a1, 0.5, 1.0)
        //   left thruster fires for a1 < -0.5 with s_power = clamp(-a1, 0.5, 1.0)
        const mainPower = a0 > 0.0 ? (clamp(a0, 0.0, 1.0) + 1.0) * 0.5 : 0.0;
        const rightPower = a1 > 0.5 ? clamp(a1, 0.5, 1.0) : 0.0;
        const leftPower = a1 < -0.5 ? clamp(-a1, 0.5, 1.0) : 0.0;
        return [mainPower, rightPower, leftPower];
    }

    const out: Array<number | null> = [];
    for (let d = 0; d < spec.numDims; d++) {
        let rawEntry: any;
        if (Array.isArray(rawAction)) {
            rawEntry = d < rawAction.length ? rawAction[d] : null;
        } else {
            rawEntry = d === 0 ? rawAction : null;
        }

        if (rawEntry === null || rawEntry === undefined) {
            out.push(null);
            continue;
        }
        const val = Number(rawEntry);
        if (!Number.isFinite(val)) {
            out.push(null);
            continue;
        }

        const lo = spec.low[d] ?? -1;
        const hi = spec.high[d] ?? 1;

        if (lo < -1e-6 && hi > 1e-6) {
            if (val >= 0) {
                out.push(clamp(val / hi, 0, 1));
            } else {
                out.push(clamp(val / Math.abs(lo), -1, 0));
            }
        } else if (hi > lo + 1e-6) {
            out.push(clamp((val - lo) / (hi - lo), 0, 1));
        } else {
            out.push(clamp(val, -1, 1));
        }
    }
    return out;
}

/**
 * Number of angular slots around the Z-StarD ring.
 * For `numDims < 3` (1D or 2D actions), uses 4 quadrant slots so active lobes stay crisp (`90 deg` max)
 * and unused slots remain genuinely empty (never padded with `0`).
 */
export function getZStarSlotCount(numDims: number): number {
    return numDims < 3 ? 4 : numDims;
}

/**
 * Canonical screen-space spoke center angle (`-PI/2` = 12 o'clock, clockwise) for dimension `dimIdx`.
 */
export function getStarSpokeAngle(dimIdx: number, numDims: number): number {
    const slots = getZStarSlotCount(numDims);
    return -Math.PI / 2 + (dimIdx * 2 * Math.PI) / slots;
}

export function getDiscreteShapeSvgPath(shape: DiscreteGlyphShape, radius: number): string {
    const r = radius;
    switch (shape) {
        case 'diamond':
            return `M 0 ${-r * 1.15} L ${r * 1.05} 0 L 0 ${r * 1.15} L ${-r * 1.05} 0 Z`;
        case 'circle':
            return `M ${-r} 0 A ${r} ${r} 0 1 0 ${r} 0 A ${r} ${r} 0 1 0 ${-r} 0 Z`;
        case 'triangle': {
            const h = r * 1.15;
            return `M 0 ${-h} L ${h * 0.95} ${h * 0.78} L ${-h * 0.95} ${h * 0.78} Z`;
        }
        case 'square': {
            const s = r * 0.86;
            return `M ${-s} ${-s} L ${s} ${-s} L ${s} ${s} L ${-s} ${s} Z`;
        }
        case 'pentagon': {
            const pts: string[] = [];
            for (let i = 0; i < 5; i++) {
                const ang = -Math.PI / 2 + (i * 2 * Math.PI) / 5;
                pts.push(
                    `${i === 0 ? 'M' : 'L'} ${(Math.cos(ang) * r * 1.08).toFixed(2)} ${(
                        Math.sin(ang) *
                        r *
                        1.08
                    ).toFixed(2)}`
                );
            }
            return `${pts.join(' ')} Z`;
        }
        case 'hexagon': {
            const pts: string[] = [];
            for (let i = 0; i < 6; i++) {
                const ang = (i * Math.PI) / 3;
                pts.push(
                    `${i === 0 ? 'M' : 'L'} ${(Math.cos(ang) * r * 1.05).toFixed(2)} ${(
                        Math.sin(ang) *
                        r *
                        1.05
                    ).toFixed(2)}`
                );
            }
            return `${pts.join(' ')} Z`;
        }
        case 'star':
        default: {
            const pts: string[] = [];
            for (let i = 0; i < 8; i++) {
                const rad = i % 2 === 0 ? r * 1.2 : r * 0.5;
                const ang = -Math.PI / 2 + (i * Math.PI) / 4;
                pts.push(
                    `${i === 0 ? 'M' : 'L'} ${(Math.cos(ang) * rad).toFixed(2)} ${(Math.sin(ang) * rad).toFixed(2)}`
                );
            }
            return `${pts.join(' ')} Z`;
        }
    }
}

export interface DrawNeutralTrajectoryOptions {
    style?: UnselectedTrajectoryStyle;
    episodeColor?: string;
}

/**
 * Draw an unselected / unhovered trajectory according to the configured style:
 * - `'light'` (default): Bright white core inside a thin dark slate casing (visible across both dark confident and white uncertain areas).
 * - `'episode'`: 2D endpoint color matching the episode cards & end-state square glyphs, over a subtle dark casing.
 * - `'dark'`: High-contrast near-black fallback line with a subtle light halo.
 */
export function drawNeutralTrajectory(
    ctx: CanvasRenderingContext2D | null,
    scaledPoints: number[][],
    transformK: number,
    dimmed = false,
    options?: DrawNeutralTrajectoryOptions
) {
    if (!ctx || scaledPoints.length < 2) return;
    const px = 1 / Math.max(0.2, transformK);
    const style = options?.style ?? DEFAULT_UNSELECTED_TRAJECTORY_STYLE;
    const dimScale = dimmed ? 0.42 : 1.0;

    const strokePolyline = (strokeStyle: string, widthPx: number) => {
        ctx.strokeStyle = strokeStyle;
        ctx.lineWidth = widthPx * px;
        ctx.beginPath();
        ctx.moveTo(scaledPoints[0][0], scaledPoints[0][1]);
        for (let i = 1; i < scaledPoints.length; i += 1) {
            ctx.lineTo(scaledPoints[i][0], scaledPoints[i][1]);
        }
        ctx.stroke();
    };

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (style === 'episode') {
        const epCol = options?.episodeColor || '#3b82f6';
        strokePolyline(`rgba(15, 23, 42, ${(0.42 * dimScale).toFixed(2)})`, 3.1);
        ctx.save();
        ctx.globalAlpha = 0.82 * dimScale;
        strokePolyline(epCol, 2.05);
        ctx.restore();
        ctx.restore();
        return;
    }

    if (style === 'dark') {
        strokePolyline(`rgba(255, 255, 255, ${(0.46 * dimScale).toFixed(2)})`, 3.1);
        strokePolyline(`rgba(20, 27, 41, ${(0.80 * dimScale).toFixed(2)})`, 2.0);
        ctx.restore();
        return;
    }

    // Default ('light'): cased white line
    strokePolyline(`rgba(24, 33, 47, ${(0.72 * dimScale).toFixed(2)})`, 3.2);
    strokePolyline(`rgba(255, 255, 255, ${(0.92 * dimScale).toFixed(2)})`, 1.7);
    ctx.restore();
}

export interface StarGlyphPlacementWindow {
    mx: number;
    my: number;
    screenX: number;
    screenY: number;
    startEdge: number;
    endEdge: number;
}

/**
 * Select sparse, non-overlapping Z-StarD glyph anchor positions along a trajectory.
 * Enforces both minimum arc-length spacing AND true 2D Euclidean screen-pixel separation
 * so dense or hovering 200-step trajectories never overlap glyphs.
 */
export function computeSparseGlyphWindows(
    scaledPoints: number[][],
    transformK: number,
    occupiedScreenPoints: Array<[number, number]> = [],
    minArcSpacingPx = 92,
    minEuclideanDistPx = 68,
    endpointClearancePx = 38
): StarGlyphPlacementWindow[] {
    const windows: StarGlyphPlacementWindow[] = [];
    const numEdges = scaledPoints.length - 1;
    if (numEdges <= 0) return windows;

    const k = Math.max(0.2, transformK);
    const startScreen: [number, number] = [scaledPoints[0][0] * k, scaledPoints[0][1] * k];
    const endScreen: [number, number] = [
        scaledPoints[scaledPoints.length - 1][0] * k,
        scaledPoints[scaledPoints.length - 1][1] * k,
    ];

    const isClear2D = (sx: number, sy: number, minDist: number, epClear: number): boolean => {
        if (Math.hypot(sx - startScreen[0], sy - startScreen[1]) < epClear) return false;
        if (Math.hypot(sx - endScreen[0], sy - endScreen[1]) < epClear) return false;
        const minDistSq = minDist * minDist;
        for (let i = 0; i < occupiedScreenPoints.length; i++) {
            const dx = sx - occupiedScreenPoints[i][0];
            const dy = sy - occupiedScreenPoints[i][1];
            if (dx * dx + dy * dy < minDistSq) return false;
        }
        return true;
    };

    let accScreenArc = 0;
    let windowStart = 0;
    let totalScreenArc = 0;

    for (let i = 0; i < numEdges; i++) {
        const p0 = scaledPoints[i];
        const p1 = scaledPoints[i + 1];
        const segScreenLen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) * k;
        totalScreenArc += segScreenLen;
        accScreenArc += segScreenLen;

        const targetArc = windows.length === 0 ? minArcSpacingPx * 0.52 : minArcSpacingPx;
        if (accScreenArc >= targetArc) {
            const mx = (p0[0] + p1[0]) * 0.5;
            const my = (p0[1] + p1[1]) * 0.5;
            const sx = mx * k;
            const sy = my * k;

            if (isClear2D(sx, sy, minEuclideanDistPx, endpointClearancePx)) {
                windows.push({
                    mx,
                    my,
                    screenX: sx,
                    screenY: sy,
                    startEdge: windowStart,
                    endEdge: i,
                });
                occupiedScreenPoints.push([sx, sy]);
                accScreenArc = 0;
                windowStart = i + 1;
            }
        }
    }

    // Fallback for compact trajectories: place one centered Z-StarD glyph if path spans >= 36px
    if (windows.length === 0 && totalScreenArc >= 36) {
        const halfArc = totalScreenArc * 0.5;
        let walked = 0;
        let chosenEdge = Math.floor((numEdges - 1) * 0.5);
        for (let i = 0; i < numEdges; i++) {
            const segLen =
                Math.hypot(
                    scaledPoints[i + 1][0] - scaledPoints[i][0],
                    scaledPoints[i + 1][1] - scaledPoints[i][1]
                ) * k;
            if (walked + segLen >= halfArc) {
                chosenEdge = i;
                break;
            }
            walked += segLen;
        }
        const mp0 = scaledPoints[chosenEdge];
        const mp1 = scaledPoints[chosenEdge + 1];
        const mx = (mp0[0] + mp1[0]) * 0.5;
        const my = (mp0[1] + mp1[1]) * 0.5;
        const sx = mx * k;
        const sy = my * k;
        if (isClear2D(sx, sy, minEuclideanDistPx * 0.72, 20)) {
            windows.push({
                mx,
                my,
                screenX: sx,
                screenY: sy,
                startEdge: 0,
                endEdge: numEdges - 1,
            });
            occupiedScreenPoints.push([sx, sy]);
        }
    }

    return windows;
}

interface AxisHalfwayLobePoints {
    qx0: number;
    qy0: number;
    px: number;
    py: number;
    qx1: number;
    qy1: number;
    theta0: number;
    theta1: number;
    fill: string;
    isPositive: boolean;
}

/**
 * Compute crisp straight-edged star lobes anchored directly at each dimension's axis tip `(r_s, theta_s)`
 * and connecting back to the zero-reference circle at the halfway angles `theta_s ± deltaTheta / 2`:
 * - Positive values (`r_s > rZero`): straight Euclidean triangle edges from `(r_s, theta_s)` aimed at the
 *   halfway points on the zero-ring (clipped cleanly at circle contact when `r_s < rZero / cos(deltaTheta/2)`
 *   so small positive edges never cut inside the ring), closed along the circular zero-ring arc.
 * - Negative values (`r_s < rZero`): straight inward V-edges from the zero-ring to `(r_s, theta_s)`,
 *   anchored at `theta_s ± min(deltaTheta/2, acos(r_s / rZero))` so inward lobes sit cleanly inside the circle.
 * - Zero / null / unused dimensions: emit no lobe, leaving the solid zero-reference circle untouched.
 */
function computeAxisHalfwayLobes(
    values: Array<number | null>,
    signedZeroRing: boolean,
    rZero: number,
    rMin: number,
    rMax: number,
    eps: number,
    perSlotColors?: string[]
): AxisHalfwayLobePoints[] {
    const displayDims = Math.min(values.length, 8);
    if (displayDims <= 0) return [];

    const numSlots = getZStarSlotCount(displayDims);
    const deltaTheta = (2 * Math.PI) / numSlots;
    const halfSector = 0.5 * deltaTheta;

    const valueToRadius = (val: number | null): number => {
        if (val === null || val === undefined || !Number.isFinite(val)) return rZero;
        if (signedZeroRing) {
            const v = clamp(val, -1, 1);
            return v >= 0
                ? rZero + v * (rMax - rZero)
                : rZero + v * (rZero - rMin);
        }
        const v = clamp(val, 0, 1);
        return rZero + v * (rMax - rZero);
    };

    const out: AxisHalfwayLobePoints[] = [];
    for (let s = 0; s < displayDims; s++) {
        const rawVal = values[s];
        if (rawVal === null || rawVal === undefined || !Number.isFinite(rawVal)) {
            continue;
        }
        const rad = valueToRadius(rawVal);
        if (Math.abs(rad - rZero) <= eps) {
            continue;
        }

        const thetaS = -Math.PI / 2 + s * deltaTheta;
        const cosS = Math.cos(thetaS);
        const sinS = Math.sin(thetaS);
        const px = cosS * rad;
        const py = sinS * rad;

        if (rad > rZero + eps) {
            const m0Theta = thetaS - halfSector;
            const m1Theta = thetaS + halfSector;
            const m0x = Math.cos(m0Theta) * rZero;
            const m0y = Math.sin(m0Theta) * rZero;
            const m1x = Math.cos(m1Theta) * rZero;
            const m1y = Math.sin(m1Theta) * rZero;

            const dx = m0x - px;
            const dy = m0y - py;
            const dSq = dx * dx + dy * dy;
            const tContact =
                dSq > 1e-9 ? clamp((rad * rad - rZero * rZero) / dSq, 0, 1) : 1;
            if (tContact <= 1e-4) continue;

            const qx0 = px + tContact * (m0x - px);
            const qy0 = py + tContact * (m0y - py);
            const qx1 = px + tContact * (m1x - px);
            const qy1 = py + tContact * (m1y - py);

            // Relative half-span angle `beta` in `(0, halfSector]` for canvas arc fallback
            const relCross = qx1 * cosS + qy1 * sinS;
            const relPerp = -qx1 * sinS + qy1 * cosS;
            const beta = Math.abs(Math.atan2(relPerp, relCross));

            const fill =
                !signedZeroRing && perSlotColors && perSlotColors.length > 0
                    ? perSlotColors[s % perSlotColors.length]
                    : ZSTARD_POSITIVE_FILL;

            out.push({
                qx0,
                qy0,
                px,
                py,
                qx1,
                qy1,
                theta0: thetaS - beta,
                theta1: thetaS + beta,
                fill,
                isPositive: true,
            });
        } else if (signedZeroRing && rad < rZero - eps) {
            const beta = Math.min(
                halfSector,
                Math.acos(clamp(rad / Math.max(1e-6, rZero), -1, 1))
            );
            if (beta <= 1e-4) continue;

            const theta0 = thetaS - beta;
            const theta1 = thetaS + beta;
            const qx0 = Math.cos(theta0) * rZero;
            const qy0 = Math.sin(theta0) * rZero;
            const qx1 = Math.cos(theta1) * rZero;
            const qy1 = Math.sin(theta1) * rZero;

            out.push({
                qx0,
                qy0,
                px,
                py,
                qx1,
                qy1,
                theta0,
                theta1,
                fill: ZSTARD_NEGATIVE_FILL,
                isPositive: false,
            });
        }
    }

    return out;
}

const MAX_GLYPH_CACHE_ENTRIES = 1024;
const SVG_GEOMETRY_CACHE = new Map<string, ZStarDSvgGeometry>();

interface CachedCanvasLobe {
    fill2D: Path2D;
    contour2D: Path2D;
    fill: string;
    isPositive: boolean;
    evenOdd: boolean;
}

interface CachedCanvasZStarDGlyph {
    rZeroBase: number;
    lobes: CachedCanvasLobe[];
}

const CANVAS_PATH2D_CACHE = new Map<string, CachedCanvasZStarDGlyph>();

function buildGlyphCacheKey(
    values: Array<number | null>,
    signedZeroRing: boolean,
    rZero: number,
    rMin: number,
    rMax: number,
    perSlotColors?: string[]
): string {
    const dims = Math.min(values.length, 8);
    let valPart = '';
    for (let i = 0; i < dims; i++) {
        const v = values[i];
        if (i > 0) valPart += ',';
        valPart += v === null || v === undefined || !Number.isFinite(v) ? 'n' : v.toFixed(3);
    }
    return `${signedZeroRing ? 1 : 0}|${rZero.toFixed(2)}|${rMin.toFixed(2)}|${rMax.toFixed(2)}|${
        perSlotColors ? perSlotColors.join(',') : ''
    }|${valPart}`;
}

function getCachedCanvasZStarDGlyph(
    values: Array<number | null>,
    signedZeroRing: boolean,
    perSlotColors?: string[]
): CachedCanvasZStarDGlyph {
    const rZeroBase = signedZeroRing ? 10.2 : 7.0;
    const rMinBase = 2.6;
    const rMaxBase = 20.8;
    const key = buildGlyphCacheKey(
        values,
        signedZeroRing,
        rZeroBase,
        rMinBase,
        rMaxBase,
        perSlotColors
    );
    const hit = CANVAS_PATH2D_CACHE.get(key);
    if (hit) {
        // Refresh LRU order
        CANVAS_PATH2D_CACHE.delete(key);
        CANVAS_PATH2D_CACHE.set(key, hit);
        return hit;
    }

    const svgGeom = computeZStarDSvgGeometry(
        values,
        signedZeroRing,
        rZeroBase,
        rMinBase,
        rMaxBase,
        perSlotColors
    );
    const compiled: CachedCanvasZStarDGlyph = {
        rZeroBase,
        lobes: svgGeom.lobes.map((lobe) => ({
            fill2D: new Path2D(lobe.fillPath),
            contour2D: new Path2D(lobe.contourPath),
            fill: lobe.fill,
            isPositive: lobe.isPositive,
            evenOdd: Boolean(lobe.evenOdd),
        })),
    };

    if (CANVAS_PATH2D_CACHE.size >= MAX_GLYPH_CACHE_ENTRIES) {
        const oldestKey = CANVAS_PATH2D_CACHE.keys().next().value;
        if (oldestKey !== undefined) CANVAS_PATH2D_CACHE.delete(oldestKey);
    }
    CANVAS_PATH2D_CACHE.set(key, compiled);
    return compiled;
}

/**
 * Draw a Z-StarD Glyph (Fuchs et al.) with a SOLID Zero-Reference Ring and diverging area fills
 * anchored directly on the zero-ring:
 * - Positive deviations (`r > rZero`) fill outward from the solid zero-ring in crimson red (`#d73027`).
 * - Negative deviations (`r < rZero`) fill inward from the solid zero-ring in steel blue (`#2b6cb0`).
 * - Zero / unused dimensions sit at `r = rZero` with zero fill area on the solid zero-ring.
 */
function drawZStarDGlyph(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    values: Array<number | null>,
    signedZeroRing: boolean,
    px: number,
    perSlotColors?: string[],
    decisionAccentStrength = 0
) {
    const displayDims = Math.min(values.length, 8);
    if (displayDims <= 0) return;

    // Fast cached Path2D path: zero polar sampling or trig recomputation during pan, zoom, or hover
    if (typeof Path2D !== 'undefined') {
        const cached = getCachedCanvasZStarDGlyph(values, signedZeroRing, perSlotColors);
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(px, px);

        if (decisionAccentStrength > 0.05) {
            ctx.beginPath();
            ctx.arc(0, 0, cached.rZeroBase + 3.2, 0, 2 * Math.PI);
            ctx.strokeStyle = `rgba(124, 58, 237, ${clamp(0.35 + 0.55 * decisionAccentStrength, 0, 0.9).toFixed(2)})`;
            ctx.lineWidth = 2.2;
            ctx.stroke();
        }

        // 1. Clean white interior inside the Zero-Reference Ring
        ctx.beginPath();
        ctx.arc(0, 0, cached.rZeroBase, 0, 2 * Math.PI);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
        ctx.fill();

        // 2. Render pre-compiled lobes
        ctx.lineJoin = 'round';
        for (let i = 0; i < cached.lobes.length; i++) {
            const lobe = cached.lobes[i];
            if (lobe.isPositive) {
                ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
                ctx.lineWidth = 2.0;
                ctx.stroke(lobe.fill2D);
            }
            ctx.fillStyle = lobe.fill;
            if (lobe.evenOdd) {
                ctx.fill(lobe.fill2D, 'evenodd');
            } else {
                ctx.fill(lobe.fill2D);
            }
            ctx.strokeStyle = ZSTARD_RING_STROKE;
            ctx.lineWidth = 1.05;
            ctx.stroke(lobe.contour2D);
        }

        // 3. Solid Zero-Reference Ring + 12 o'clock tick
        ctx.beginPath();
        ctx.arc(0, 0, cached.rZeroBase, 0, 2 * Math.PI);
        ctx.strokeStyle = ZSTARD_RING_STROKE;
        ctx.lineWidth = 1.35;
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(0, -cached.rZeroBase - 1.6);
        ctx.lineTo(0, -cached.rZeroBase + 1.6);
        ctx.strokeStyle = ZSTARD_RING_STROKE;
        ctx.lineWidth = 1.25;
        ctx.stroke();

        ctx.restore();
        return;
    }

    const rZero = (signedZeroRing ? 10.2 : 7.0) * px;
    const rMax = 20.8 * px;
    const rMin = 2.6 * px;
    const eps = 0.12 * px;

    if (decisionAccentStrength > 0.05) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, rZero + 3.2 * px, 0, 2 * Math.PI);
        ctx.strokeStyle = `rgba(124, 58, 237, ${clamp(0.35 + 0.55 * decisionAccentStrength, 0, 0.9).toFixed(2)})`;
        ctx.lineWidth = 2.2 * px;
        ctx.stroke();
        ctx.restore();
    }

    const lobes = computeAxisHalfwayLobes(
        values,
        signedZeroRing,
        rZero,
        rMin,
        rMax,
        eps,
        perSlotColors
    );

    ctx.save();

    // 1. Clean white interior inside the Zero-Reference Ring so blue inward fills stay crisp
    ctx.beginPath();
    ctx.arc(cx, cy, rZero, 0, 2 * Math.PI);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
    ctx.fill();

    // 2. Crisp triangular axis-to-halfway lobes
    ctx.lineJoin = 'round';
    for (let i = 0; i < lobes.length; i++) {
        const lobe = lobes[i];
        ctx.beginPath();
        ctx.moveTo(cx + lobe.qx0, cy + lobe.qy0);
        ctx.lineTo(cx + lobe.px, cy + lobe.py);
        ctx.lineTo(cx + lobe.qx1, cy + lobe.qy1);
        ctx.arc(cx, cy, rZero, lobe.theta1, lobe.theta0, true);
        ctx.closePath();

        if (lobe.isPositive) {
            ctx.save();
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
            ctx.lineWidth = 2.0 * px;
            ctx.stroke();
            ctx.restore();
        }
        ctx.fillStyle = lobe.fill;
        ctx.fill();

        ctx.beginPath();
        ctx.moveTo(cx + lobe.qx0, cy + lobe.qy0);
        ctx.lineTo(cx + lobe.px, cy + lobe.py);
        ctx.lineTo(cx + lobe.qx1, cy + lobe.qy1);
        ctx.strokeStyle = ZSTARD_RING_STROKE;
        ctx.lineWidth = 1.05 * px;
        ctx.stroke();
    }

    // 3. SOLID Zero-Reference Ring drawn crisply on top
    ctx.beginPath();
    ctx.arc(cx, cy, rZero, 0, 2 * Math.PI);
    ctx.strokeStyle = ZSTARD_RING_STROKE;
    ctx.lineWidth = 1.35 * px;
    ctx.stroke();

    // Subtle 12 o'clock reference tick on the ring to anchor Dimension 0
    ctx.beginPath();
    ctx.moveTo(cx, cy - rZero - 1.6 * px);
    ctx.lineTo(cx, cy - rZero + 1.6 * px);
    ctx.strokeStyle = ZSTARD_RING_STROKE;
    ctx.lineWidth = 1.25 * px;
    ctx.stroke();

    ctx.restore();
}

export interface ZStarDSvgLobe {
    fillPath: string;
    contourPath: string;
    fill: string;
    isPositive: boolean;
    evenOdd?: boolean;
}

export interface ZStarDSvgGeometry {
    rZero: number;
    lobes: ZStarDSvgLobe[];
}

/**
 * Compute vector SVG path geometry centered at `(0, 0)` for a Z-StarD Glyph with a solid Zero-Reference Ring.
 * Shares the exact polar curve & root-crossing math used on the 2D projection canvas, with LRU memoization.
 */
export function computeZStarDSvgGeometry(
    values: Array<number | null>,
    signedZeroRing: boolean,
    rZero = 9.0,
    rMin = 2.2,
    rMax = 16.0,
    perSlotColors?: string[]
): ZStarDSvgGeometry {
    const displayDims = Math.min(values.length, 8);
    if (displayDims <= 0) {
        return { rZero, lobes: [] };
    }

    const cacheKey = buildGlyphCacheKey(
        values,
        signedZeroRing,
        rZero,
        rMin,
        rMax,
        perSlotColors
    );
    const cached = SVG_GEOMETRY_CACHE.get(cacheKey);
    if (cached) {
        SVG_GEOMETRY_CACHE.delete(cacheKey);
        SVG_GEOMETRY_CACHE.set(cacheKey, cached);
        return cached;
    }

    const result = computeZStarDSvgGeometryUncached(
        values,
        signedZeroRing,
        rZero,
        rMin,
        rMax,
        perSlotColors
    );

    if (SVG_GEOMETRY_CACHE.size >= MAX_GLYPH_CACHE_ENTRIES) {
        const oldestKey = SVG_GEOMETRY_CACHE.keys().next().value;
        if (oldestKey !== undefined) SVG_GEOMETRY_CACHE.delete(oldestKey);
    }
    SVG_GEOMETRY_CACHE.set(cacheKey, result);
    return result;
}

function computeZStarDSvgGeometryUncached(
    values: Array<number | null>,
    signedZeroRing: boolean,
    rZero: number,
    rMin: number,
    rMax: number,
    perSlotColors?: string[]
): ZStarDSvgGeometry {
    const displayDims = Math.min(values.length, 8);
    if (displayDims <= 0) {
        return { rZero, lobes: [] };
    }

    const eps = 0.08;
    const fmt = (n: number) => n.toFixed(2);
    const rawLobes = computeAxisHalfwayLobes(
        values,
        signedZeroRing,
        rZero,
        rMin,
        rMax,
        eps,
        perSlotColors
    );

    const lobes: ZStarDSvgLobe[] = rawLobes.map((l) => {
        const contourPath = `M ${fmt(l.qx0)} ${fmt(l.qy0)} L ${fmt(l.px)} ${fmt(l.py)} L ${fmt(l.qx1)} ${fmt(l.qy1)}`;
        const fillPath = `${contourPath} A ${fmt(rZero)} ${fmt(rZero)} 0 0 0 ${fmt(l.qx0)} ${fmt(l.qy0)} Z`;
        return {
            fillPath,
            contourPath,
            fill: l.fill,
            isPositive: l.isPositive,
        };
    });

    return { rZero, lobes };
}

/**
 * Aggregate normalized Z-StarD glyph values over a step range `[startStep, endStep]` (inclusive).
 */
export function aggregateActionWindowValues(
    episodeActions: any[],
    startStep: number,
    endStep: number,
    spec: ActionSpaceSpec
): {
    values: Array<number | null>;
    signedZeroRing: boolean;
    perSlotColors?: string[];
} {
    if (!episodeActions || episodeActions.length === 0) {
        return { values: [], signedZeroRing: spec.hasNegativeBounds };
    }

    // Exclude trailing terminal reset slot when episodeActions has >= 2 entries and step is at the end
    const maxActionIdx = episodeActions.length > 1 ? episodeActions.length - 2 : 0;
    const s0 = clamp(Math.min(startStep, endStep), 0, maxActionIdx);
    const s1 = clamp(Math.max(startStep, endStep), 0, maxActionIdx);

    if (spec.kind === 'discrete') {
        const displayActions = Math.min(spec.numDims, 8);
        const counts = new Array<number>(displayActions).fill(0);
        let total = 0;
        for (let s = s0; s <= s1; s++) {
            const raw = episodeActions[s];
            if (raw === null || raw === undefined) continue;
            const a = parseDiscreteActionIndex(raw, spec);
            if (a >= 0 && a < displayActions) {
                counts[a] += 1;
            }
            total += 1;
        }
        const values = counts.map((c) => (total > 0 && c > 0 ? c / total : null));
        return {
            values,
            signedZeroRing: false,
            perSlotColors: spec.colors,
        };
    }

    const displayDims = Math.min(spec.numDims, 8);
    const sums = new Array<number>(displayDims).fill(0);
    const counts = new Array<number>(displayDims).fill(0);
    for (let s = s0; s <= s1; s++) {
        const norm = normalizeContinuousAction(episodeActions[s], spec);
        for (let d = 0; d < displayDims; d++) {
            const vd = norm[d];
            if (vd !== null && vd !== undefined && Number.isFinite(vd)) {
                sums[d] += vd;
                counts[d] += 1;
            }
        }
    }
    const values = sums.map((sum, d) => (counts[d] > 0 ? sum / counts[d] : null));
    return {
        values,
        signedZeroRing: spec.hasNegativeBounds,
    };
}

/**
 * Format exact action values at a single step for timeline hover tooltips.
 */
export function formatSingleStepActionItems(
    episodeActions: any[],
    stepIdx: number,
    spec: ActionSpaceSpec | null
): Array<{ label: string; valueText: string; color: string }> {
    if (!spec || !episodeActions || episodeActions.length === 0) return [];
    const maxActionIdx = episodeActions.length > 1 ? episodeActions.length - 2 : 0;
    const clampedIdx = clamp(stepIdx, 0, maxActionIdx);
    const raw = episodeActions[clampedIdx];
    if (raw === null || raw === undefined) return [];

    if (spec.kind === 'discrete') {
        const actIdx = parseDiscreteActionIndex(raw, spec);
        return [
            {
                label: 'Action',
                valueText: spec.labels[actIdx] || `Action ${actIdx}`,
                color: spec.colors[actIdx % spec.colors.length],
            },
        ];
    }

    const displayDims = Math.min(spec.numDims, 8);
    const norm = normalizeContinuousAction(raw, spec);
    const items: Array<{ label: string; valueText: string; color: string }> = [];
    for (let d = 0; d < displayDims; d++) {
        const rawVal = Array.isArray(raw) ? Number(raw[d]) : d === 0 ? Number(raw) : NaN;
        if (!Number.isFinite(rawVal)) continue;
        const nv = norm[d] ?? 0;
        const signPrefix = rawVal > 0 ? '+' : '';
        const color =
            nv > 0.03
                ? ZSTARD_POSITIVE_FILL
                : nv < -0.03
                    ? ZSTARD_NEGATIVE_FILL
                    : '#64748b';
        items.push({
            label: spec.labels[d] || `Dim ${d}`,
            valueText: `${signPrefix}${rawVal.toFixed(2)}`,
            color,
        });
    }
    return items;
}

const diverging1DScale = d3
    .scaleLinear<string>()
    .domain([-1, 0, 1])
    .range(['#2b6cb0', '#c4b59b', '#d73027'])
    .clamp(true);

const divergenceSpineScale = d3
    .scaleLinear<string>()
    .domain([0, 0.25, 0.65, 1.0])
    .range(['#f8fafc', '#ede9fe', '#a855f7', DECISION_DIVERGENCE_ACCENT])
    .clamp(true);

export interface TrajectoryDifferenceRenderOptions {
    mode: ActionGlyphEncodingMode;
    episodeDivergenceSteps?: StepDivergenceRecord[];
    xScale?: (val: number) => number;
    yScale?: (val: number) => number;
    divergenceThreshold?: number;
    /**
     * Optional start-to-end flow reveal progress in `[0, 1]` used when hovering an episode tile.
     * When `undefined` or `>= 1`, the full trajectory and all glyphs render immediately.
     */
    flowProgress?: number;
}

export interface TrajectoryFlowWavefront {
    progress: number;
    isPartial: boolean;
    edgeIndex: number;
    edgeFraction: number;
    revealedFloatEdge: number;
    tipX: number;
    tipY: number;
    dirX: number;
    dirY: number;
}

/**
 * Compute the interpolated start-to-end wavefront along `scaledPoints` for `progress` in `[0, 1]`.
 * Defaults to `'timestep'` parameterization (`floatEdge = progress * numEdges`) so the 2D projection
 * wavefront stays 1-to-1 frame-locked with synchronized HTML5 video and MuJoCo replay!
 */
export function computeTrajectoryFlowWavefront(
    scaledPoints: number[][],
    transformK: number,
    progress: number,
    timing: 'timestep' | 'arclength' = 'timestep'
): TrajectoryFlowWavefront {
    const n = scaledPoints.length;
    const numEdges = Math.max(0, n - 1);
    const p = clamp(progress, 0, 1);
    if (numEdges === 0) {
        const x = scaledPoints[0]?.[0] ?? 0;
        const y = scaledPoints[0]?.[1] ?? 0;
        return {
            progress: p,
            isPartial: false,
            edgeIndex: 0,
            edgeFraction: 1,
            revealedFloatEdge: 0,
            tipX: x,
            tipY: y,
            dirX: 1,
            dirY: 0,
        };
    }

    const resolveTangentAt = (centerEdge: number): [number, number] => {
        for (let offset = 0; offset < numEdges; offset++) {
            const back = centerEdge - offset;
            if (back >= 0 && back < numEdges) {
                const vx = scaledPoints[back + 1][0] - scaledPoints[back][0];
                const vy = scaledPoints[back + 1][1] - scaledPoints[back][1];
                const len = Math.hypot(vx, vy);
                if (len > 1e-6) return [vx / len, vy / len];
            }
            const fwd = centerEdge + offset;
            if (offset > 0 && fwd >= 0 && fwd < numEdges) {
                const vx = scaledPoints[fwd + 1][0] - scaledPoints[fwd][0];
                const vy = scaledPoints[fwd + 1][1] - scaledPoints[fwd][1];
                const len = Math.hypot(vx, vy);
                if (len > 1e-6) return [vx / len, vy / len];
            }
        }
        return [1, 0];
    };

    if (p >= 1 - 1e-5) {
        const last = scaledPoints[n - 1];
        const [dirX, dirY] = resolveTangentAt(numEdges - 1);
        return {
            progress: 1,
            isPartial: false,
            edgeIndex: numEdges - 1,
            edgeFraction: 1,
            revealedFloatEdge: numEdges,
            tipX: last[0],
            tipY: last[1],
            dirX,
            dirY,
        };
    }

    let edgeIndex = 0;
    let edgeFraction = 0;

    if (timing === 'timestep') {
        const floatEdge = p * numEdges;
        edgeIndex = Math.min(numEdges - 1, Math.floor(floatEdge));
        edgeFraction = clamp(floatEdge - edgeIndex, 0, 1);
    } else {
        const k = Math.max(0.2, transformK);
        const weights = new Array<number>(numEdges);
        let totalWeight = 0;
        for (let i = 0; i < numEdges; i++) {
            const segScreenLen =
                Math.hypot(
                    scaledPoints[i + 1][0] - scaledPoints[i][0],
                    scaledPoints[i + 1][1] - scaledPoints[i][1]
                ) * k;
            const w = segScreenLen + 1.5;
            weights[i] = w;
            totalWeight += w;
        }

        const target = p * totalWeight;
        let acc = 0;
        edgeIndex = numEdges - 1;
        edgeFraction = 1;
        for (let i = 0; i < numEdges; i++) {
            const w = weights[i];
            if (acc + w >= target || i === numEdges - 1) {
                edgeIndex = i;
                edgeFraction = w > 1e-9 ? clamp((target - acc) / w, 0, 1) : 1;
                break;
            }
            acc += w;
        }
    }

    const p0 = scaledPoints[edgeIndex];
    const p1 = scaledPoints[edgeIndex + 1];
    const tipX = p0[0] + edgeFraction * (p1[0] - p0[0]);
    const tipY = p0[1] + edgeFraction * (p1[1] - p0[1]);
    const [dirX, dirY] = resolveTangentAt(edgeIndex);

    return {
        progress: p,
        isPartial: true,
        edgeIndex,
        edgeFraction,
        revealedFloatEdge: edgeIndex + edgeFraction,
        tipX,
        tipY,
        dirX,
        dirY,
    };
}

function drawFlowWavefrontArrowhead(
    ctx: CanvasRenderingContext2D,
    tipX: number,
    tipY: number,
    dirX: number,
    dirY: number,
    px: number,
    accentColor: string
) {
    const angle = Math.atan2(dirY, dirX);
    const headLen = 9.2 * px;
    const headHalfW = 5.4 * px;
    const notchBack = 6.2 * px;

    ctx.save();
    ctx.translate(tipX, tipY);
    ctx.rotate(angle);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // Directional chevron arrow leading the growing bolded spine
    ctx.beginPath();
    ctx.moveTo(2.4 * px, 0);
    ctx.lineTo(-headLen, -headHalfW);
    ctx.lineTo(-notchBack, 0);
    ctx.lineTo(-headLen, headHalfW);
    ctx.closePath();

    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 2.6 * px;
    ctx.stroke();
    ctx.fillStyle = accentColor || '#ffffff';
    ctx.fill();
    ctx.restore();
}

/**
 * Anchor Z-StarD glyphs preferentially on the highest-divergence decision points first,
 * then fill remaining spacious trajectory spans while maintaining strict 2D screen separation.
 */
function computeDivergencePrioritizedGlyphWindows(
    scaledPoints: number[][],
    transformK: number,
    episodeDivergenceSteps: StepDivergenceRecord[],
    occupiedScreenPoints: Array<[number, number]>,
    minEuclideanDistPx = 68,
    endpointClearancePx = 36
): StarGlyphPlacementWindow[] {
    const numEdges = scaledPoints.length - 1;
    if (numEdges <= 0) return [];

    const k = Math.max(0.2, transformK);
    const startScreen: [number, number] = [scaledPoints[0][0] * k, scaledPoints[0][1] * k];
    const endScreen: [number, number] = [
        scaledPoints[scaledPoints.length - 1][0] * k,
        scaledPoints[scaledPoints.length - 1][1] * k,
    ];

    const isClear2D = (sx: number, sy: number, minDist: number, epClear: number): boolean => {
        if (Math.hypot(sx - startScreen[0], sy - startScreen[1]) < epClear) return false;
        if (Math.hypot(sx - endScreen[0], sy - endScreen[1]) < epClear) return false;
        const minDistSq = minDist * minDist;
        for (let i = 0; i < occupiedScreenPoints.length; i++) {
            const dx = sx - occupiedScreenPoints[i][0];
            const dy = sy - occupiedScreenPoints[i][1];
            if (dx * dx + dy * dy < minDistSq) return false;
        }
        return true;
    };

    // Rank edges by local divergence score so bifurcation points always receive exact glyph anchors
    const rankedEdges: Array<{ edgeIdx: number; score: number }> = [];
    for (let i = 0; i < numEdges; i++) {
        const score = episodeDivergenceSteps[i]?.combinedDivergence ?? 0;
        if (score >= 0.14) {
            rankedEdges.push({ edgeIdx: i, score });
        }
    }
    rankedEdges.sort((a, b) => b.score - a.score);

    const windows: StarGlyphPlacementWindow[] = [];
    for (const cand of rankedEdges) {
        const i = cand.edgeIdx;
        const p0 = scaledPoints[i];
        const p1 = scaledPoints[i + 1];
        const mx = (p0[0] + p1[0]) * 0.5;
        const my = (p0[1] + p1[1]) * 0.5;
        const sx = mx * k;
        const sy = my * k;

        if (isClear2D(sx, sy, minEuclideanDistPx, endpointClearancePx * 0.7)) {
            // Small local window around the peak edge (`±1` step if closely packed, exact step if zoomed in)
            const segPx = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) * k;
            const halfSpan = segPx >= 28 ? 0 : 1;
            windows.push({
                mx,
                my,
                screenX: sx,
                screenY: sy,
                startEdge: Math.max(0, i - halfSpan),
                endEdge: Math.min(numEdges - 1, i + halfSpan),
            });
            occupiedScreenPoints.push([sx, sy]);
        }
    }

    // Fill any remaining spacious trajectory regions so consensus (`~0` difference) regions are also represented
    const fillerWindows = computeSparseGlyphWindows(
        scaledPoints,
        k,
        occupiedScreenPoints,
        104,
        minEuclideanDistPx,
        endpointClearancePx
    );
    return [...windows, ...fillerWindows].sort((a, b) => a.startEdge - b.startEdge);
}

/**
 * Draw an action-encoded trajectory spine + sparse, non-overlapping Z-StarD Glyphs
 * for a hovered or selected trajectory.
 *
 * When `diffOptions.mode === 'difference'`, highlights segments where actions or state transitions
 * diverge from surrounding trajectories, draws ghost arrows of local neighborhood transitions at
 * bifurcation forks, and encodes `deltaAction` (`a - localMean`) in the Z-StarD glyphs!
 */
export function drawActionEncodedTrajectory(
    ctx: CanvasRenderingContext2D | null,
    scaledPoints: number[][],
    episodeActions: any[],
    spec: ActionSpaceSpec | null,
    transformK: number,
    fallbackColor: string,
    occupiedScreenPoints: Array<[number, number]> = [],
    diffOptions?: TrajectoryDifferenceRenderOptions
) {
    if (!ctx || scaledPoints.length < 2) return;
    const k = Math.max(0.2, transformK);
    const px = 1 / k;
    const numEdges = scaledPoints.length - 1;
    const rawFlowProgress = diffOptions?.flowProgress;
    const wavefront =
        rawFlowProgress !== undefined && Number.isFinite(rawFlowProgress) && rawFlowProgress < 1 - 1e-5
            ? computeTrajectoryFlowWavefront(scaledPoints, k, rawFlowProgress)
            : null;
    const maxEdgeIdx = wavefront ? wavefront.edgeIndex : numEdges - 1;
    const getEdgeEnd = (edgeIdx: number): [number, number] =>
        wavefront && edgeIdx === wavefront.edgeIndex
            ? [wavefront.tipX, wavefront.tipY]
            : [scaledPoints[edgeIdx + 1][0], scaledPoints[edgeIdx + 1][1]];

    const traceRevealedPolyline = () => {
        ctx.beginPath();
        ctx.moveTo(scaledPoints[0][0], scaledPoints[0][1]);
        for (let i = 0; i <= maxEdgeIdx; i++) {
            const [ex, ey] = getEdgeEnd(i);
            ctx.lineTo(ex, ey);
        }
    };

    const drawRevealedGlyph = (
        win: StarGlyphPlacementWindow,
        drawFn: () => void
    ): boolean => {
        if (!wavefront) {
            occupiedScreenPoints.push([win.screenX, win.screenY]);
            drawFn();
            return true;
        }
        const anchorEdge = 0.5 * (win.startEdge + win.endEdge);
        const delta = wavefront.revealedFloatEdge - anchorEdge;
        if (delta < 0) {
            return false;
        }
        occupiedScreenPoints.push([win.screenX, win.screenY]);
        const rampSpan = Math.max(0.85, numEdges * 0.05);
        const popT = clamp(delta / rampSpan, 0.2, 1);
        if (popT < 0.999) {
            const popScale = 0.72 + 0.28 * popT;
            ctx.save();
            ctx.globalAlpha *= clamp(popT * 1.15, 0.25, 1);
            ctx.translate(win.mx, win.my);
            ctx.scale(popScale, popScale);
            ctx.translate(-win.mx, -win.my);
            drawFn();
            ctx.restore();
        } else {
            drawFn();
        }
        return true;
    };

    if (!spec || !episodeActions || episodeActions.length === 0) {
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = '#1f2937';
        ctx.lineWidth = 5.0 * px;
        traceRevealedPolyline();
        ctx.stroke();

        ctx.strokeStyle = fallbackColor;
        ctx.lineWidth = 3.2 * px;
        ctx.stroke();
        if (wavefront && wavefront.progress > 0.005) {
            drawFlowWavefrontArrowhead(
                ctx,
                wavefront.tipX,
                wavefront.tipY,
                wavefront.dirX,
                wavefront.dirY,
                px,
                fallbackColor
            );
        }
        ctx.restore();
        return;
    }

    const useDifferenceMode =
        diffOptions?.mode === 'difference' &&
        Array.isArray(diffOptions.episodeDivergenceSteps) &&
        diffOptions.episodeDivergenceSteps.length > 0;

    if (useDifferenceMode && diffOptions?.episodeDivergenceSteps) {
        const divSteps = diffOptions.episodeDivergenceSteps;
        const threshold = diffOptions.divergenceThreshold ?? DEFAULT_DIVERGENCE_THRESHOLD;
        const displayDims = Math.min(spec.numDims, 8);

        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        // 1. Divergence-modulated trajectory spine (clean white on consensus -> purple only on strong forks)
        for (let i = 0; i <= maxEdgeIdx; i++) {
            const [ex, ey] = getEdgeEnd(i);
            const divRec = divSteps[i];
            const divScore = divRec?.combinedDivergence ?? 0;
            const visualStrength = computeDivergenceVisualStrength(divScore, threshold);
            const spineWidth = (2.6 + 2.2 * visualStrength) * px;

            if (visualStrength >= 0.2) {
                ctx.strokeStyle = `rgba(124, 58, 237, ${(0.45 * visualStrength).toFixed(2)})`;
                ctx.lineWidth = spineWidth + 5.0 * px;
                ctx.beginPath();
                ctx.moveTo(scaledPoints[i][0], scaledPoints[i][1]);
                ctx.lineTo(ex, ey);
                ctx.stroke();
            }

            ctx.strokeStyle = CONTINUOUS_SPINE_CASING_COLOR;
            ctx.lineWidth = spineWidth + 1.6 * px;
            ctx.beginPath();
            ctx.moveTo(scaledPoints[i][0], scaledPoints[i][1]);
            ctx.lineTo(ex, ey);
            ctx.stroke();

            ctx.strokeStyle = divergenceSpineScale(visualStrength);
            ctx.lineWidth = spineWidth;
            ctx.beginPath();
            ctx.moveTo(scaledPoints[i][0], scaledPoints[i][1]);
            ctx.lineTo(ex, ey);
            ctx.stroke();
        }

        // 2. Local Neighborhood Consensus Ghost Arrows at transition forks (`transitionDivergence >= threshold`)
        if (diffOptions.xScale && diffOptions.yScale) {
            const placedArrows: Array<[number, number]> = [];
            for (let i = 0; i <= maxEdgeIdx; i++) {
                const rec = divSteps[i];
                if (
                    !rec ||
                    rec.transitionDivergence < Math.max(0.24, threshold * 0.9) ||
                    rec.neighborEpisodeCount < 1
                ) {
                    continue;
                }
                const sx0 = scaledPoints[i][0];
                const sy0 = scaledPoints[i][1];
                const screenX0 = sx0 * k;
                const screenY0 = sy0 * k;
                if (placedArrows.some(([ax, ay]) => Math.hypot(screenX0 - ax, screenY0 - ay) < 44)) {
                    continue;
                }

                const sx1Raw = diffOptions.xScale(rec.position[0] + rec.meanNeighborTransition[0]);
                const sy1Raw = diffOptions.yScale(rec.position[1] + rec.meanNeighborTransition[1]);
                const dvx = sx1Raw - sx0;
                const dvy = sy1Raw - sy0;
                const vecScreenLen = Math.hypot(dvx, dvy) * k;
                if (vecScreenLen < 4) continue;

                // Clamp ghost vector length to a clean readable `[18px, 34px]` arrow on screen
                const targetScreenLen = clamp(vecScreenLen, 18, 34);
                const ux = dvx / Math.max(1e-6, Math.hypot(dvx, dvy));
                const uy = dvy / Math.max(1e-6, Math.hypot(dvx, dvy));
                const tipX = sx0 + ux * targetScreenLen * px;
                const tipY = sy0 + uy * targetScreenLen * px;

                ctx.save();
                ctx.strokeStyle = 'rgba(51, 65, 85, 0.85)';
                ctx.lineWidth = 1.6 * px;
                ctx.setLineDash([3.0 * px, 2.2 * px]);
                ctx.beginPath();
                ctx.moveTo(sx0, sy0);
                ctx.lineTo(tipX, tipY);
                ctx.stroke();

                // Solid arrowhead indicating neighborhood consensus direction
                ctx.setLineDash([]);
                const headLen = 5.2 * px;
                const headAng = Math.atan2(uy, ux);
                ctx.beginPath();
                ctx.moveTo(tipX, tipY);
                ctx.lineTo(
                    tipX - headLen * Math.cos(headAng - 0.48),
                    tipY - headLen * Math.sin(headAng - 0.48)
                );
                ctx.lineTo(
                    tipX - headLen * Math.cos(headAng + 0.48),
                    tipY - headLen * Math.sin(headAng + 0.48)
                );
                ctx.closePath();
                ctx.fillStyle = 'rgba(51, 65, 85, 0.9)';
                ctx.fill();
                ctx.restore();

                placedArrows.push([screenX0, screenY0]);
            }
        }

        // 3. Divergence-anchored Z-StarD Glyphs encoding `deltaAction = self - localMean` in [-1, 1]
        // Compute windows on the full trajectory so glyph anchors never shift during start-to-end flow!
        const scratchOccupied = occupiedScreenPoints.slice();
        const windows = computeDivergencePrioritizedGlyphWindows(
            scaledPoints,
            k,
            divSteps,
            scratchOccupied,
            68,
            36
        );
        for (const win of windows) {
            drawRevealedGlyph(win, () => {
                const sums = new Array<number>(displayDims).fill(0);
                const weights = new Array<number>(displayDims).fill(0);
                let maxDivInWin = 0;

                for (let e = win.startEdge; e <= win.endEdge; e++) {
                    const rec = divSteps[e];
                    if (!rec) continue;
                    const div = rec.combinedDivergence;
                    if (div > maxDivInWin) maxDivInWin = div;
                    const w = 0.25 + div;
                    for (let d = 0; d < displayDims; d++) {
                        const dv = rec.deltaActionValues[d];
                        if (dv !== null && dv !== undefined && Number.isFinite(dv)) {
                            sums[d] += w * dv;
                            weights[d] += w;
                        }
                    }
                }
                const deltaVec = sums.map((s, d) =>
                    weights[d] > 1e-6 ? clamp(s / weights[d], -1, 1) : 0
                );
                const winStrength = computeDivergenceVisualStrength(maxDivInWin, threshold);
                const accent = winStrength >= 0.2 ? winStrength : 0;
                drawZStarDGlyph(ctx, win.mx, win.my, deltaVec, true, px, undefined, accent);
            });
        }

        if (wavefront && wavefront.progress > 0.005) {
            drawFlowWavefrontArrowhead(
                ctx,
                wavefront.tipX,
                wavefront.tipY,
                wavefront.dirX,
                wavefront.dirY,
                px,
                fallbackColor
            );
        }

        ctx.restore();
        return;
    }

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (spec.kind === 'discrete') {
        const edgeActionIndices: number[] = [];
        for (let i = 0; i < numEdges; i++) {
            const rawAct = episodeActions[Math.min(i, episodeActions.length - 1)];
            edgeActionIndices.push(parseDiscreteActionIndex(rawAct, spec));
        }

        // 1. Crisp dark outer casing + categorical action ribbon
        ctx.strokeStyle = 'rgba(30, 41, 59, 0.86)';
        ctx.lineWidth = 5.0 * px;
        traceRevealedPolyline();
        ctx.stroke();

        for (let i = 0; i <= maxEdgeIdx; i++) {
            const [ex, ey] = getEdgeEnd(i);
            const actIdx = edgeActionIndices[i];
            ctx.strokeStyle = spec.colors[actIdx % spec.colors.length];
            ctx.lineWidth = 3.2 * px;
            ctx.beginPath();
            ctx.moveTo(scaledPoints[i][0], scaledPoints[i][1]);
            ctx.lineTo(ex, ey);
            ctx.stroke();
        }

        // 2. Sparse Z-StarD discrete frequency glyphs (untaken actions remain empty on solid 0-ring)
        const displayActions = Math.min(spec.numDims, 8);
        const scratchOccupied = occupiedScreenPoints.slice();
        const windows = computeSparseGlyphWindows(scaledPoints, k, scratchOccupied, 92, 68, 38);
        for (const win of windows) {
            drawRevealedGlyph(win, () => {
                const freq: Array<number | null> = new Array(displayActions).fill(0);
                let total = 0;
                for (let e = win.startEdge; e <= win.endEdge; e++) {
                    const a = edgeActionIndices[e] ?? 0;
                    if (a >= 0 && a < displayActions) {
                        freq[a] = (freq[a] ?? 0) + 1;
                    }
                    total += 1;
                }
                if (total > 0) {
                    for (let d = 0; d < displayActions; d++) {
                        const c = freq[d] ?? 0;
                        freq[d] = c > 0 ? c / total : null;
                    }
                }
                drawZStarDGlyph(ctx, win.mx, win.my, freq, false, px, spec.colors);
            });
        }

        if (wavefront && wavefront.progress > 0.005) {
            const activeActIdx = edgeActionIndices[Math.min(maxEdgeIdx, edgeActionIndices.length - 1)] ?? 0;
            drawFlowWavefrontArrowhead(
                ctx,
                wavefront.tipX,
                wavefront.tipY,
                wavefront.dirX,
                wavefront.dirY,
                px,
                spec.colors[activeActIdx % spec.colors.length] || fallbackColor
            );
        }

        ctx.restore();
        return;
    }

    // Continuous action space (1D or multi-dimensional)
    const normActions: Array<Array<number | null>> = [];
    for (let i = 0; i < numEdges; i++) {
        const rawAct = episodeActions[Math.min(i, episodeActions.length - 1)];
        normActions.push(normalizeContinuousAction(rawAct, spec));
    }

    // 1. Clean trajectory ribbon underneath
    if (spec.kind === 'continuous_1d') {
        for (let i = 0; i <= maxEdgeIdx; i++) {
            const [ex, ey] = getEdgeEnd(i);
            const v = normActions[i][0] ?? 0;
            const innerW = (2.6 + 2.0 * Math.abs(v)) * px;

            ctx.strokeStyle = CONTINUOUS_SPINE_CASING_COLOR;
            ctx.lineWidth = innerW + 1.6 * px;
            ctx.beginPath();
            ctx.moveTo(scaledPoints[i][0], scaledPoints[i][1]);
            ctx.lineTo(ex, ey);
            ctx.stroke();

            ctx.strokeStyle = diverging1DScale(v);
            ctx.lineWidth = innerW;
            ctx.beginPath();
            ctx.moveTo(scaledPoints[i][0], scaledPoints[i][1]);
            ctx.lineTo(ex, ey);
            ctx.stroke();
        }
    } else {
        for (let i = 0; i <= maxEdgeIdx; i++) {
            const [ex, ey] = getEdgeEnd(i);
            const vec = normActions[i];
            let sqSum = 0;
            let validDims = 0;
            for (let d = 0; d < vec.length; d++) {
                const vd = vec[d];
                if (vd !== null && Number.isFinite(vd)) {
                    sqSum += vd * vd;
                    validDims += 1;
                }
            }
            const rmsEffort = validDims > 0 ? Math.sqrt(sqSum / validDims) : 0;
            const spineWidth = (2.6 + 1.8 * rmsEffort) * px;

            ctx.strokeStyle = CONTINUOUS_SPINE_CASING_COLOR;
            ctx.lineWidth = spineWidth + 1.6 * px;
            ctx.beginPath();
            ctx.moveTo(scaledPoints[i][0], scaledPoints[i][1]);
            ctx.lineTo(ex, ey);
            ctx.stroke();

            ctx.strokeStyle = CONTINUOUS_SPINE_COLOR;
            ctx.lineWidth = spineWidth;
            ctx.beginPath();
            ctx.moveTo(scaledPoints[i][0], scaledPoints[i][1]);
            ctx.lineTo(ex, ey);
            ctx.stroke();
        }
    }

    // 2. Sparse, non-overlapping Z-StarD Glyphs with solid Zero-Reference Rings
    const displayDims = Math.min(spec.numDims, 8);
    const scratchOccupied = occupiedScreenPoints.slice();
    const windows = computeSparseGlyphWindows(scaledPoints, k, scratchOccupied, 92, 68, 38);
    for (const win of windows) {
        drawRevealedGlyph(win, () => {
            const sums = new Array<number>(displayDims).fill(0);
            const counts = new Array<number>(displayDims).fill(0);
            for (let e = win.startEdge; e <= win.endEdge; e++) {
                const vec = normActions[e];
                if (!vec) continue;
                for (let d = 0; d < displayDims; d++) {
                    const vd = vec[d];
                    if (vd !== null && vd !== undefined && Number.isFinite(vd)) {
                        sums[d] += vd;
                        counts[d] += 1;
                    }
                }
            }
            const avgVec: Array<number | null> = [];
            for (let d = 0; d < displayDims; d++) {
                avgVec.push(counts[d] > 0 ? sums[d] / counts[d] : null);
            }
            drawZStarDGlyph(ctx, win.mx, win.my, avgVec, spec.hasNegativeBounds, px);
        });
    }

    if (wavefront && wavefront.progress > 0.005) {
        drawFlowWavefrontArrowhead(
            ctx,
            wavefront.tipX,
            wavefront.tipY,
            wavefront.dirX,
            wavefront.dirY,
            px,
            fallbackColor
        );
    }

    ctx.restore();
}

/**
 * Find the closest episode polyline to `(mx, my)` (in unzoomed `xScale`/`yScale` coordinates)
 * within `maxScreenDistPx` screen pixels.
 */
export function findClosestEpisodeToPointer(
    mx: number,
    my: number,
    episodeToScaledPaths: Map<number, number[][]>,
    transformK: number,
    maxScreenDistPx = 13
): { episodeIdx: number; stepIdx: number; screenDistPx: number } | null {
    const k = Math.max(0.2, transformK);
    const maxLocalDist = maxScreenDistPx / k;
    const maxLocalDistSq = maxLocalDist * maxLocalDist;

    let bestEpisode = -1;
    let bestStep = 0;
    let bestDistSq = maxLocalDistSq;

    episodeToScaledPaths.forEach((pts, epIdx) => {
        if (!pts || pts.length === 0) return;
        if (pts.length === 1) {
            const dx = mx - pts[0][0];
            const dy = my - pts[0][1];
            const dSq = dx * dx + dy * dy;
            if (dSq <= bestDistSq) {
                bestDistSq = dSq;
                bestEpisode = epIdx;
                bestStep = 0;
            }
            return;
        }

        for (let i = 0; i < pts.length - 1; i++) {
            const x0 = pts[i][0];
            const y0 = pts[i][1];
            const x1 = pts[i + 1][0];
            const y1 = pts[i + 1][1];
            const vx = x1 - x0;
            const vy = y1 - y0;
            const lenSq = vx * vx + vy * vy;
            let t = 0;
            if (lenSq > 1e-9) {
                t = clamp(((mx - x0) * vx + (my - y0) * vy) / lenSq, 0, 1);
            }
            const projX = x0 + t * vx;
            const projY = y0 + t * vy;
            const dx = mx - projX;
            const dy = my - projY;
            const dSq = dx * dx + dy * dy;
            if (dSq <= bestDistSq) {
                bestDistSq = dSq;
                bestEpisode = epIdx;
                bestStep = t < 0.5 ? i : i + 1;
            }
        }
    });

    if (bestEpisode === -1) return null;
    return {
        episodeIdx: bestEpisode,
        stepIdx: bestStep,
        screenDistPx: Math.sqrt(bestDistSq) * k,
    };
}
