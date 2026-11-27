import { describe, expect, it } from 'vitest';
import {
    DEFAULT_VSUP_COLOR_SCALE,
    VSUP_ALPHA_MAX,
    VSUP_ALPHA_MIN,
    computeVsupConfidenceAlpha,
    getContinuousVsupRgba,
    getInitialVsupColorScaleFromUrl,
    interpolateVsupBaseRgb,
    normalizeVsupColorScale,
} from './vsupColors';
import {
    DEFAULT_UNSELECTED_TRAJECTORY_STYLE,
    getInitialUnselectedTrajectoryStyleFromUrl,
    normalizeUnselectedTrajectoryStyle,
} from './actionEdgeEncoding';

describe('vsupColors', () => {
    it('normalizes color scale identifiers and aliases cleanly', () => {
        expect(normalizeVsupColorScale(undefined)).toBe('cividis');
        expect(normalizeVsupColorScale('CIVIDIS')).toBe('cividis');
        expect(normalizeVsupColorScale('viridis')).toBe('viridis');
        expect(normalizeVsupColorScale('Plasma')).toBe('plasma');
        expect(normalizeVsupColorScale('coolwarm')).toBe('rdylbu');
        expect(normalizeVsupColorScale('RdYlBu_r')).toBe('rdylbu');
        expect(normalizeVsupColorScale('unknown_scale')).toBe(DEFAULT_VSUP_COLOR_SCALE);
    });

    it('parses initial VSUP color scale from URL query parameters', () => {
        expect(getInitialVsupColorScaleFromUrl('')).toBe('cividis');
        expect(getInitialVsupColorScaleFromUrl('?color_scale=viridis')).toBe('viridis');
        expect(getInitialVsupColorScaleFromUrl('?vsup_cmap=plasma')).toBe('plasma');
        expect(getInitialVsupColorScaleFromUrl('?color_scale=coolwarm')).toBe('rdylbu');
    });

    it('maps uncertainty monotonically to decreasing RGBA opacity', () => {
        const aLowUnc = computeVsupConfidenceAlpha(0);
        const aMidUnc = computeVsupConfidenceAlpha(0.5);
        const aHighUnc = computeVsupConfidenceAlpha(1);

        expect(aLowUnc).toBeCloseTo(VSUP_ALPHA_MAX, 5);
        expect(aHighUnc).toBeCloseTo(VSUP_ALPHA_MIN, 5);
        expect(aLowUnc).toBeGreaterThan(aMidUnc);
        expect(aMidUnc).toBeGreaterThan(aHighUnc);
    });

    it('produces distinct base RGB endpoints across configurable palettes', () => {
        const civLow = interpolateVsupBaseRgb(0, 'cividis');
        const virMid = interpolateVsupBaseRgb(0.5, 'viridis');
        const plaMid = interpolateVsupBaseRgb(0.5, 'plasma');
        const rwHigh = interpolateVsupBaseRgb(1, 'rdylbu');

        expect(civLow[2]).toBeGreaterThan(civLow[0]); // navy blue low end
        expect(virMid[1]).toBeGreaterThan(virMid[0]); // chromatic teal-green midpoint
        expect(plaMid[0]).toBeGreaterThan(plaMid[1]); // warm magenta/coral midpoint
        expect(rwHigh[0]).toBeGreaterThan(rwHigh[2]); // warm red high end

        const sample = getContinuousVsupRgba(0.8, 0.2, 'viridis');
        expect(sample.cssRgba).toContain('rgba(');
        expect(sample.cssOverWhite).toContain('rgb(');
    });

    it('defaults unselected trajectory style to cased white and supports colored & black', () => {
        expect(DEFAULT_UNSELECTED_TRAJECTORY_STYLE).toBe('light');
        expect(getInitialUnselectedTrajectoryStyleFromUrl('')).toBe('light');
        expect(normalizeUnselectedTrajectoryStyle(undefined)).toBe('light');
        expect(normalizeUnselectedTrajectoryStyle('white')).toBe('light');
        expect(normalizeUnselectedTrajectoryStyle('colored')).toBe('episode');
        expect(normalizeUnselectedTrajectoryStyle('episode')).toBe('episode');
        expect(normalizeUnselectedTrajectoryStyle('black')).toBe('dark');
        expect(normalizeUnselectedTrajectoryStyle('dark')).toBe('dark');
        expect(getInitialUnselectedTrajectoryStyleFromUrl('?trajectory_style=colored')).toBe('episode');
        expect(getInitialUnselectedTrajectoryStyleFromUrl('?trajectory_style=black')).toBe('dark');
    });
});
