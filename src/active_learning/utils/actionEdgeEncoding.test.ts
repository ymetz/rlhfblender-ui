import { describe, expect, it } from 'vitest';
import {
    ZSTARD_NEGATIVE_FILL,
    ZSTARD_POSITIVE_FILL,
    aggregateActionWindowValues,
    computeSparseGlyphWindows,
    computeTrajectoryFlowWavefront,
    computeZStarDSvgGeometry,
    findClosestEpisodeToPointer,
    formatSingleStepActionItems,
    getDiscreteShapeSvgPath,
    getStarSpokeAngle,
    getZStarSlotCount,
    normalizeContinuousAction,
    parseDiscreteActionIndex,
    resolveActionSpaceSpec,
} from './actionEdgeEncoding';

describe('actionEdgeEncoding', () => {
    it('resolves multi-dimensional continuous action space and Z-StarD slot angles', () => {
        const spec = resolveActionSpaceSpec(
            [
                [0.5, -0.25],
                [-1.0, 0.75],
                [0.0, 0.0],
            ],
            {
                label: 'Box((2,))',
                shape: [2],
                dtype: 'float32',
                labels: { '0': 'acceleration', '1': 'steering' },
                low: [-1, -0.5],
                high: [1, 0.5],
            }
        );

        expect(spec).not.toBeNull();
        expect(spec!.kind).toBe('continuous_nd');
        expect(spec!.numDims).toBe(2);
        expect(spec!.labels).toEqual(['acceleration', 'steering']);
        expect(spec!.hasNegativeBounds).toBe(true);

        const norm = normalizeContinuousAction([0.5, -0.25], spec!);
        expect(norm[0]).toBeCloseTo(0.5, 5);
        expect(norm[1]).toBeCloseTo(-0.5, 5);

        const partial = normalizeContinuousAction([0.5], spec!);
        expect(partial[0]).toBeCloseTo(0.5, 5);
        expect(partial[1]).toBeNull();

        expect(getZStarSlotCount(2)).toBe(4);
        expect(getStarSpokeAngle(0, 2)).toBeCloseTo(-Math.PI / 2, 5);
        expect(getStarSpokeAngle(1, 2)).toBeCloseTo(0, 5);
        expect(getZStarSlotCount(5)).toBe(5);
    });

    it('computes SVG Z-StarD geometry and timeline action window aggregations cleanly', () => {
        const spec = resolveActionSpaceSpec(
            [
                [0.8, -0.4],
                [0.4, -0.8],
                [0.0, 0.0],
            ],
            {
                label: 'Box((2,))',
                shape: [2],
                dtype: 'float32',
                labels: { '0': 'throttle', '1': 'steer' },
                low: [-1, -1],
                high: [1, 1],
            }
        )!;

        const agg = aggregateActionWindowValues(
            [
                [0.8, -0.4],
                [0.4, -0.8],
                [0.0, 0.0], // trailing terminal reset entry
            ],
            0,
            1,
            spec
        );
        expect(agg.values[0]).toBeCloseTo(0.6, 5);
        expect(agg.values[1]).toBeCloseTo(-0.6, 5);

        const geom = computeZStarDSvgGeometry(agg.values, agg.signedZeroRing, 9.0, 2.0, 16.0);
        expect(geom.rZero).toBe(9.0);
        expect(geom.lobes.length).toBe(2);
        expect(geom.lobes.some((l) => l.isPositive && l.fill === ZSTARD_POSITIVE_FILL)).toBe(true);
        expect(geom.lobes.some((l) => !l.isPositive && l.fill === ZSTARD_NEGATIVE_FILL)).toBe(true);

        // 4-axis all-positive case: each axis returns to the zero-ring at ±45° halfway points (4 distinct triangular lobes)
        const allPosGeom = computeZStarDSvgGeometry([0.7, 0.5, 0.8, 0.6], true, 9.0, 2.0, 18.0);
        expect(allPosGeom.lobes.length).toBe(4);
        expect(allPosGeom.lobes.every((l) => l.isPositive && l.fill === ZSTARD_POSITIVE_FILL)).toBe(true);

        const stepItems = formatSingleStepActionItems(
            [
                [0.8, -0.4],
                [0.0, 0.0],
            ],
            0,
            spec
        );
        expect(stepItems).toEqual([
            { label: 'throttle', valueText: '+0.80', color: ZSTARD_POSITIVE_FILL },
            { label: 'steer', valueText: '-0.40', color: ZSTARD_NEGATIVE_FILL },
        ]);
    });

    it('resolves discrete action spaces for both integer scalars and one-hot vectors', () => {
        const scalarSpec = resolveActionSpaceSpec(
            [0, 2, 3, 1],
            {
                label: 'Discrete((4,))',
                shape: [4],
                dtype: 'int64',
                labels: {
                    '0': 'verify_analytical',
                    '1': 'concise_direct',
                    '2': 'empathetic_caveat',
                    '3': 'creative_synthesis',
                },
            }
        );
        expect(scalarSpec).not.toBeNull();
        expect(scalarSpec!.kind).toBe('discrete');
        expect(scalarSpec!.numDims).toBe(4);
        expect(parseDiscreteActionIndex(2, scalarSpec!)).toBe(2);
        expect(getDiscreteShapeSvgPath(scalarSpec!.shapes[0], 5)).toContain('M');

        const oneHotSpec = resolveActionSpaceSpec([
            [0, 1, 0, 0],
            [0, 0, 0, 1],
            [1, 0, 0, 0],
        ]);
        expect(oneHotSpec).not.toBeNull();
        expect(oneHotSpec!.kind).toBe('discrete');
        expect(oneHotSpec!.isOneHot).toBe(true);
        expect(parseDiscreteActionIndex([0, 0, 0, 1], oneHotSpec!)).toBe(3);
    });

    it('prevents Z-StarD glyph crowding on dense 200-step hovering trajectories via 2D spatial culling', () => {
        const pts: number[][] = [];
        for (let i = 0; i < 60; i++) {
            pts.push([20 + (i / 59) * 260, 100]);
        }
        for (let i = 0; i < 140; i++) {
            const jitterX = 280 + Math.cos(i * 1.7) * 5;
            const jitterY = 100 + Math.sin(i * 2.3) * 5;
            pts.push([jitterX, jitterY]);
        }

        const occupied: Array<[number, number]> = [];
        const windows = computeSparseGlyphWindows(pts, 1.0, occupied, 92, 68, 38);

        expect(windows.length).toBeGreaterThanOrEqual(2);
        expect(windows.length).toBeLessThanOrEqual(4);

        for (let i = 0; i < windows.length; i++) {
            for (let j = i + 1; j < windows.length; j++) {
                const dist = Math.hypot(
                    windows[i].screenX - windows[j].screenX,
                    windows[i].screenY - windows[j].screenY
                );
                expect(dist).toBeGreaterThanOrEqual(68 - 1e-6);
            }
        }
    });

    it('hit-tests trajectory edges accurately along segment interiors', () => {
        const scaledPaths = new Map<number, number[][]>([
            [
                4,
                [
                    [10, 20],
                    [110, 20],
                ],
            ],
            [
                7,
                [
                    [10, 80],
                    [110, 80],
                ],
            ],
        ]);

        const hit = findClosestEpisodeToPointer(60, 24, scaledPaths, 1.0, 12);
        expect(hit).not.toBeNull();
        expect(hit!.episodeIdx).toBe(4);
        expect(hit!.screenDistPx).toBeCloseTo(4, 3);

        const miss = findClosestEpisodeToPointer(60, 50, scaledPaths, 1.0, 12);
        expect(miss).toBeNull();
    });

    it('keeps unused left (9 o’clock) and bottom (6 o’clock) quadrants strictly empty for 2D actions', () => {
        // 2D action (Top = +0.9, Right = -0.8): slots 2 (Bottom) and 3 (Left) do not exist
        const geom2D = computeZStarDSvgGeometry([0.9, -0.8], true, 10.0, 2.5, 18.0);
        expect(geom2D.lobes.length).toBe(2);

        for (const lobe of geom2D.lobes) {
            const coordMatches = [...lobe.contourPath.matchAll(/[ML]\s*(-?\d+\.\d+)\s+(-?\d+\.\d+)/g)];
            expect(coordMatches.length).toBeGreaterThan(0);
            for (const m of coordMatches) {
                const x = Number(m[1]);
                const y = Number(m[2]);
                const ang = Math.atan2(y, x); // (-PI, PI], 0 = Right, PI/2 = Bottom, ±PI = Left, -PI/2 = Top
                // Active 2D sectors span Top [-135°, -45°] and Right [-45°, +45°], never entering Bottom (+90°) or Left (±180°)
                const deg = (ang * 180) / Math.PI;
                expect(deg).toBeGreaterThanOrEqual(-136);
                expect(deg).toBeLessThanOrEqual(46);
            }
        }
    });

    it('memoizes glyph SVG geometry across repeated calls with identical action values', () => {
        const first = computeZStarDSvgGeometry([0.65, -0.45], true, 9.0, 2.2, 16.0);
        const second = computeZStarDSvgGeometry([0.65, -0.45], true, 9.0, 2.2, 16.0);
        expect(second).toBe(first);

        const changed = computeZStarDSvgGeometry([-0.65, 0.45], true, 9.0, 2.2, 16.0);
        expect(changed).not.toBe(first);
    });

    it('advances trajectory flow wavefront monotonically from start to end and resolves dwell tangents', () => {
        const pts = [
            [10, 20],
            [60, 20],
            [60, 20], // zero-length dwell step
            [60, 70],
        ];

        const w0 = computeTrajectoryFlowWavefront(pts, 1.0, 0);
        expect(w0.isPartial).toBe(true);
        expect(w0.edgeIndex).toBe(0);
        expect(w0.tipX).toBeCloseTo(10, 5);
        expect(w0.tipY).toBeCloseTo(20, 5);
        expect(w0.dirX).toBeCloseTo(1, 5);
        expect(w0.dirY).toBeCloseTo(0, 5);

        const wMid = computeTrajectoryFlowWavefront(pts, 1.0, 0.5);
        expect(wMid.isPartial).toBe(true);
        expect(wMid.revealedFloatEdge).toBeGreaterThan(0);
        expect(wMid.revealedFloatEdge).toBeLessThan(3);
        expect(Math.hypot(wMid.dirX, wMid.dirY)).toBeCloseTo(1, 5);

        const wEnd = computeTrajectoryFlowWavefront(pts, 1.0, 1.0);
        expect(wEnd.isPartial).toBe(false);
        expect(wEnd.edgeIndex).toBe(2);
        expect(wEnd.revealedFloatEdge).toBe(3);
        expect(wEnd.tipX).toBeCloseTo(60, 5);
        expect(wEnd.tipY).toBeCloseTo(70, 5);
        expect(wEnd.dirX).toBeCloseTo(0, 5);
        expect(wEnd.dirY).toBeCloseTo(1, 5);
    });
});
