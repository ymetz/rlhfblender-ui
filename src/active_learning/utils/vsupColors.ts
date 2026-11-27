import * as d3 from 'd3';

export type VsupColorScaleId = 'cividis' | 'viridis' | 'plasma' | 'rdylbu';

export interface VsupColorScaleOption {
    id: VsupColorScaleId;
    label: string;
    description: string;
    gradientCss: string;
}

export const DEFAULT_VSUP_COLOR_SCALE: VsupColorScaleId = 'cividis';
export const VSUP_ALPHA_MIN = 0.03;
export const VSUP_ALPHA_MAX = 0.84;
export const VSUP_ALPHA_GAMMA = 1.35;

// Kept for backward compatibility
export const VSUP_BASE_BRIGHTENING = 0.12;

export const VSUP_COLOR_SCALE_OPTIONS: VsupColorScaleOption[] = [
    {
        id: 'cividis',
        label: 'Cividis',
        description: 'Navy → Grey → Yellow (default)',
        gradientCss: 'linear-gradient(90deg, #002051 0%, #4d566d 30%, #7f7c75 52%, #caBA6a 78%, #fdea45 100%)',
    },
    {
        id: 'viridis',
        label: 'Viridis',
        description: 'Purple → Teal → Green → Yellow',
        gradientCss: 'linear-gradient(90deg, #440154 0%, #31688e 35%, #35b779 68%, #fde725 100%)',
    },
    {
        id: 'plasma',
        label: 'Plasma',
        description: 'Indigo → Coral → Bright Gold',
        gradientCss: 'linear-gradient(90deg, #0d0887 0%, #7e03a8 32%, #cc4778 64%, #f89540 84%, #f0f921 100%)',
    },
    {
        id: 'rdylbu',
        label: 'Cool–Warm',
        description: 'Steel Blue → Amber → Coral Red',
        gradientCss: 'linear-gradient(90deg, #313695 0%, #74add1 28%, #ffffbf 52%, #f46d43 78%, #a50026 100%)',
    },
];

// Exact 11-stop Cividis table matching InverseProjectionHandler.CIVIDIS_STOPS in the Python backend
const CIVIDIS_STOPS: Array<[number, number, number]> = [
    [0.000, 0.125, 0.318],
    [0.039, 0.196, 0.416],
    [0.169, 0.267, 0.431],
    [0.302, 0.337, 0.427],
    [0.412, 0.412, 0.439],
    [0.498, 0.486, 0.459],
    [0.580, 0.561, 0.471],
    [0.678, 0.643, 0.463],
    [0.792, 0.729, 0.416],
    [0.918, 0.820, 0.337],
    [0.992, 0.918, 0.271],
];

const clamp01 = (v: number): number => {
    if (!Number.isFinite(v)) return 0;
    return Math.min(1, Math.max(0, v));
};

export function normalizeVsupColorScale(raw?: string | null): VsupColorScaleId {
    const cleaned = (raw ?? '').trim().toLowerCase();
    if (cleaned === 'viridis') return 'viridis';
    if (cleaned === 'plasma') return 'plasma';
    if (cleaned === 'rdylbu' || cleaned === 'rdylbu_r' || cleaned === 'coolwarm') return 'rdylbu';
    return 'cividis';
}

export function getInitialVsupColorScaleFromUrl(search?: string): VsupColorScaleId {
    try {
        const query =
            search !== undefined
                ? search
                : typeof window !== 'undefined'
                    ? window.location.search
                    : '';
        if (!query) return DEFAULT_VSUP_COLOR_SCALE;
        const params = new URLSearchParams(query);
        const paramVal = params.get('color_scale') ?? params.get('vsup_cmap');
        if (!paramVal) return DEFAULT_VSUP_COLOR_SCALE;
        return normalizeVsupColorScale(paramVal);
    } catch {
        return DEFAULT_VSUP_COLOR_SCALE;
    }
}

export function interpolateVsupBaseRgb(
    value: number,
    scaleId: VsupColorScaleId = DEFAULT_VSUP_COLOR_SCALE
): [number, number, number] {
    const t = clamp01(value);
    if (scaleId === 'cividis') {
        const scaled = t * (CIVIDIS_STOPS.length - 1);
        const idx = Math.min(Math.floor(scaled), CIVIDIS_STOPS.length - 2);
        const frac = scaled - idx;
        const c0 = CIVIDIS_STOPS[idx];
        const c1 = CIVIDIS_STOPS[idx + 1];
        return [
            Math.round((c0[0] + frac * (c1[0] - c0[0])) * 255),
            Math.round((c0[1] + frac * (c1[1] - c0[1])) * 255),
            Math.round((c0[2] + frac * (c1[2] - c0[2])) * 255),
        ];
    }

    let cssColor: string;
    if (scaleId === 'viridis') {
        cssColor = d3.interpolateViridis(t);
    } else if (scaleId === 'plasma') {
        cssColor = d3.interpolatePlasma(t);
    } else {
        cssColor = d3.interpolateRdYlBu(1 - t);
    }
    const parsed = d3.rgb(cssColor);
    return [
        Math.round(Math.min(255, Math.max(0, parsed.r))),
        Math.round(Math.min(255, Math.max(0, parsed.g))),
        Math.round(Math.min(255, Math.max(0, parsed.b))),
    ];
}

export function computeVsupConfidenceAlpha(
    uncertaintyNorm: number,
    alphaMin = VSUP_ALPHA_MIN,
    alphaMax = VSUP_ALPHA_MAX,
    gamma = VSUP_ALPHA_GAMMA
): number {
    const u = clamp01(uncertaintyNorm);
    const confidence = Math.pow(1 - u, gamma);
    return alphaMin + (alphaMax - alphaMin) * confidence;
}

export function getContinuousVsupRgba(
    rewardNorm: number,
    uncertaintyNorm: number,
    scaleId: VsupColorScaleId = DEFAULT_VSUP_COLOR_SCALE
): {
    r: number;
    g: number;
    b: number;
    a: number;
    cssRgba: string;
    cssOverWhite: string;
} {
    const [r, g, b] = interpolateVsupBaseRgb(rewardNorm, scaleId);
    const a = computeVsupConfidenceAlpha(uncertaintyNorm);
    const wr = Math.round(a * r + (1 - a) * 255);
    const wg = Math.round(a * g + (1 - a) * 255);
    const wb = Math.round(a * b + (1 - a) * 255);
    return {
        r,
        g,
        b,
        a,
        cssRgba: `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`,
        cssOverWhite: `rgb(${wr}, ${wg}, ${wb})`,
    };
}

export const interpolateBrightCividis = (value: number): string => {
    const clamped = clamp01(value);
    const baseColor = d3.interpolateCividis(clamped);
    return d3.interpolateLab(baseColor, '#ffffff')(VSUP_BASE_BRIGHTENING);
};
