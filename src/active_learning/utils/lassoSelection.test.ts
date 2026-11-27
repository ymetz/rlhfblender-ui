import { describe, expect, it } from 'vitest';
import {
    Point2D,
    computeLassoSelectedStateIndices,
    isPointInPolygon,
    segmentsIntersect,
    simplifyLassoPoints,
} from './lassoSelection';

describe('lassoSelection', () => {
    const squareLasso: Point2D[] = [
        [10, 10],
        [50, 10],
        [50, 50],
        [10, 50],
    ];

    it('detects points inside and outside a freehand polygon', () => {
        expect(isPointInPolygon([30, 30], squareLasso)).toBe(true);
        expect(isPointInPolygon([5, 30], squareLasso)).toBe(false);
        expect(isPointInPolygon([30, 65], squareLasso)).toBe(false);
    });

    it('detects segment intersections cleanly', () => {
        expect(segmentsIntersect([0, 30], [60, 30], [10, 10], [10, 50])).toBe(true);
        expect(segmentsIntersect([0, 5], [60, 5], [10, 10], [10, 50])).toBe(false);
    });

    it('selects both enclosed states and transitions slicing across the lasso', () => {
        const episodeToScaledPaths = new Map<number, number[][]>([
            // Ep 0: state 1 ([25, 25]) is strictly inside the lasso
            [0, [[0, 0], [25, 25], [70, 70]]],
            // Ep 1: states [0, 30] -> [80, 30] lie outside, but transition 0->1 slices right through the lasso!
            [1, [[0, 30], [80, 30]]],
            // Ep 2: completely outside
            [2, [[80, 80], [95, 95]]],
        ]);
        const episodeGlobalIndices = new Map<number, number[]>([
            [0, [100, 101, 102]],
            [1, [200, 201]],
            [2, [300, 301]],
        ]);

        const selected = computeLassoSelectedStateIndices(
            squareLasso,
            episodeToScaledPaths,
            episodeGlobalIndices
        );

        // 100->101 enters lasso (100 crosses boundary, 101 is inside), 200->201 slices across lasso, Ep 2 excluded
        expect(selected).toContain(101);
        expect(selected).toContain(200);
        expect(selected).not.toContain(300);
        expect(selected).not.toContain(301);
    });

    it('simplifies dense freehand pointer samples', () => {
        const raw: Point2D[] = [
            [0, 0],
            [0.4, 0.3],
            [0.8, 0.5],
            [5, 0],
            [10, 0],
        ];
        const simplified = simplifyLassoPoints(raw, 2.5);
        expect(simplified).toEqual([
            [0, 0],
            [5, 0],
            [10, 0],
        ]);
    });
});
