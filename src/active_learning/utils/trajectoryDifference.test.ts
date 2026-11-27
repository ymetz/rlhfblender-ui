import { describe, expect, it } from 'vitest';
import { ActionSpaceSpec } from './actionEdgeEncoding';
import {
    DEFAULT_DIVERGENCE_THRESHOLD,
    aggregateDifferenceWindowValues,
    computeDivergenceVisualStrength,
    computeTrajectoryDifferenceAnalysis,
} from './trajectoryDifference';

const continuous2DSpec: ActionSpaceSpec = {
    kind: 'continuous_nd',
    numDims: 2,
    low: [-1, -1],
    high: [1, 1],
    hasNegativeBounds: true,
    labels: ['Throttle', 'Steer'],
    colors: ['#d73027', '#2b6cb0'],
    shapes: ['diamond', 'circle'],
    isOneHot: false,
};

const discrete4Spec: ActionSpaceSpec = {
    kind: 'discrete',
    numDims: 4,
    low: [0],
    high: [3],
    hasNegativeBounds: false,
    labels: ['IDLE', 'FASTER', 'SLOWER', 'LEFT'],
    colors: ['#2563eb', '#16a34a', '#ea580c', '#9333ea'],
    shapes: ['diamond', 'circle', 'triangle', 'square'],
    isOneHot: false,
};

describe('computeTrajectoryDifferenceAnalysis', () => {
    it('returns near-zero divergence and zero delta actions for parallel consensus trajectories', () => {
        // Note: each episode includes 4 real steps + 1 trailing auto-reset point (which gets popped)
        const points: number[][] = [
            // Episode 0
            [0, 0], [1, 0], [2, 0], [3, 0], [0, 0],
            // Episode 1 (nearly identical path & actions)
            [0, 0.02], [1, 0.02], [2, 0.02], [3, 0.02], [0, 0.02],
        ];
        const episodeIndices = [0, 0, 0, 0, 0, 1, 1, 1, 1, 1];
        const actions = [
            [0.6, -0.2], [0.6, -0.2], [0.6, -0.2], [0.6, -0.2], [0, 0],
            [0.6, -0.2], [0.6, -0.2], [0.6, -0.2], [0.6, -0.2], [0, 0],
        ];

        const res = computeTrajectoryDifferenceAnalysis(
            points,
            episodeIndices,
            actions,
            continuous2DSpec,
            { kernelRadiusScale: 0.12, divergenceThreshold: 0.25 }
        );

        expect(res.decisionPointHotspots).toHaveLength(0);
        const ep0Steps = res.byEpisodeStep.get(0)!;
        expect(ep0Steps).toHaveLength(4);
        expect(ep0Steps[1].combinedDivergence).toBeLessThan(0.02);
        expect(Math.abs(ep0Steps[1].deltaActionValues[0] ?? 0)).toBeLessThan(1e-5);
        expect(Math.abs(ep0Steps[1].deltaActionValues[1] ?? 0)).toBeLessThan(1e-5);
    });

    it('identifies a branching decision point with signed continuous delta actions and consensus transition vector', () => {
        // Episodes 0 and 1 go straight right through (1, 0) -> (2, 0) -> (3, 0) with action [0.8, 0.0]
        // Episode 2 meets them at (1, 0) and branches sharply upward to (1, 1.2) -> (1, 2.4) with action [-0.8, 0.9]
        const points: number[][] = [
            // Ep 0
            [0, 0], [1, 0], [2, 0], [3, 0], [0, 0],
            // Ep 1
            [0, 0.01], [1, 0.01], [2, 0.01], [3, 0.01], [0, 0.01],
            // Ep 2 (diverges at step 1 at [1, 0])
            [0, -0.01], [1, -0.01], [1.0, 1.2], [1.0, 2.4], [0, -0.01],
        ];
        const episodeIndices = [
            0, 0, 0, 0, 0,
            1, 1, 1, 1, 1,
            2, 2, 2, 2, 2,
        ];
        const actions = [
            // Ep 0
            [0.8, 0.0], [0.8, 0.0], [0.8, 0.0], [0.8, 0.0], [0, 0],
            // Ep 1
            [0.8, 0.0], [0.8, 0.0], [0.8, 0.0], [0.8, 0.0], [0, 0],
            // Ep 2: matches at step 0, diverges sharply at step 1!
            [0.8, 0.0], [-0.8, 0.9], [-0.8, 0.9], [-0.8, 0.9], [0, 0],
        ];

        const res = computeTrajectoryDifferenceAnalysis(
            points,
            episodeIndices,
            actions,
            continuous2DSpec,
            { kernelRadiusScale: 0.1, divergenceThreshold: 0.25 }
        );

        const ep2Step1 = res.byEpisodeStep.get(2)![1];
        expect(ep2Step1.neighborEpisodeCount).toBe(2);
        expect(ep2Step1.actionDivergence).toBeGreaterThan(0.5);
        expect(ep2Step1.transitionDivergence).toBeGreaterThan(0.35);
        expect(ep2Step1.combinedDivergence).toBeGreaterThan(0.5);

        // Delta action: self [-0.8, +0.9] minus consensus [+0.8, 0.0] => negative dim 0, positive dim 1
        expect(ep2Step1.deltaActionValues[0]!).toBeLessThan(-0.7);
        expect(ep2Step1.deltaActionValues[1]!).toBeGreaterThan(0.45);

        // Local neighborhood consensus transition at (1, -0.01) points strongly to the right (+x)
        expect(ep2Step1.meanNeighborTransition[0]).toBeGreaterThan(0.8);
        expect(Math.abs(ep2Step1.meanNeighborTransition[1])).toBeLessThan(0.1);

        // Hotspot list highlights the branching fork
        expect(res.decisionPointHotspots.length).toBeGreaterThan(0);
        expect(res.decisionPointHotspots[0].episodeIdx).toBe(2);
        expect(res.decisionPointHotspots[0].stepInEpisode).toBe(1);

        // Aggregating a window [0, 2] preserves the strong signed delta direction
        const winAgg = aggregateDifferenceWindowValues(res.byEpisodeStep.get(2), 0, 2, 2);
        expect(winAgg.maxDivergence).toBeCloseTo(ep2Step1.combinedDivergence, 5);
        expect(winAgg.values[0]!).toBeLessThan(-0.3);
        expect(winAgg.values[1]!).toBeGreaterThan(0.2);
    });

    it('produces signed positive/negative delta probabilities for discrete action spaces', () => {
        const points: number[][] = [
            [0, 0], [1, 0], [2, 0], [0, 0],
            [0, 0.01], [1, 0.01], [2, 0.01], [0, 0],
            [0, -0.01], [1, -0.01], [1, 1], [0, 0],
        ];
        const episodeIndices = [
            0, 0, 0, 0,
            1, 1, 1, 1,
            2, 2, 2, 2,
        ];
        // Ep 0 & Ep 1 pick discrete action 1 ('FASTER') at step 1; Ep 2 picks discrete action 3 ('LEFT')
        const actions = [
            1, 1, 1, 0,
            1, 1, 1, 0,
            1, 3, 3, 0,
        ];

        const res = computeTrajectoryDifferenceAnalysis(
            points,
            episodeIndices,
            actions,
            discrete4Spec,
            { kernelRadiusScale: 0.12, divergenceThreshold: 0.25 }
        );

        const ep2Step1 = res.byEpisodeStep.get(2)![1];
        expect(ep2Step1.actionDivergence).toBeGreaterThan(0.7);
        // Chosen outlier action (idx 3) has strong positive delta (+outward red lobe)
        expect(ep2Step1.deltaActionValues[3]!).toBeGreaterThan(0.7);
        // Rejected local consensus action (idx 1) has strong negative delta (-inward blue lobe)
        expect(ep2Step1.deltaActionValues[1]!).toBeLessThan(-0.7);
        // Untaken actions by everyone (idx 0, 2) sit at 0 on the solid zero-reference ring
        expect(ep2Step1.deltaActionValues[0]).toBeCloseTo(0, 5);
        expect(ep2Step1.deltaActionValues[2]).toBeCloseTo(0, 5);
    });

    it('suppresses false divergence on spatially isolated trajectories with no nearby neighbors', () => {
        const points: number[][] = [
            // Ep 0 around y = 0
            [0, 0], [1, 0], [2, 0], [0, 0],
            // Ep 1 far away around y = 100
            [0, 100], [1, 101], [2, 102], [0, 100],
        ];
        const episodeIndices = [0, 0, 0, 0, 1, 1, 1, 1];
        const actions = [
            [0.9, 0.9], [0.9, 0.9], [0.9, 0.9], [0, 0],
            [-0.9, -0.9], [-0.9, -0.9], [-0.9, -0.9], [0, 0],
        ];

        const res = computeTrajectoryDifferenceAnalysis(
            points,
            episodeIndices,
            actions,
            continuous2DSpec,
            { kernelRadiusScale: 0.05, divergenceThreshold: 0.2 }
        );

        expect(res.decisionPointHotspots).toHaveLength(0);
        for (const rec of res.byEpisodeStep.get(1)!) {
            expect(rec.neighborEpisodeCount).toBe(0);
            expect(rec.supportConfidence).toBe(0);
            expect(rec.combinedDivergence).toBe(0);
        }
    });

    it('keeps small/hovering jitter divergences white (visualStrength === 0) with a steep purple drop-off', () => {
        // Steep transparency drop-off check
        expect(computeDivergenceVisualStrength(0.0, DEFAULT_DIVERGENCE_THRESHOLD)).toBe(0);
        expect(computeDivergenceVisualStrength(0.32, DEFAULT_DIVERGENCE_THRESHOLD)).toBe(0);
        expect(computeDivergenceVisualStrength(0.5, DEFAULT_DIVERGENCE_THRESHOLD)).toBeLessThan(0.08);
        expect(computeDivergenceVisualStrength(0.95, DEFAULT_DIVERGENCE_THRESHOLD)).toBeGreaterThan(0.75);

        // Two trajectories approach (5, 0) together and then hover/jitter in opposite micro-directions at (5, 0)
        const ep0: number[][] = [[0, 0], [2.5, 0], [5.0, 0]];
        const ep1: number[][] = [[0, 0.02], [2.5, 0.02], [5.0, 0.02]];
        const actions: number[][] = [
            [0.4, 0.0], [0.4, 0.0], [0.02, -0.01],
        ];
        const actions1: number[][] = [
            [0.4, 0.0], [0.4, 0.0], [-0.01, 0.02],
        ];
        for (let k = 0; k < 12; k++) {
            const jitter = k % 2 === 0 ? 0.03 : -0.03;
            ep0.push([5.0 + jitter, -jitter]);
            ep1.push([5.0 - jitter, jitter]);
            actions.push([0.02 * (k % 2 ? 1 : -1), 0.01]);
            actions1.push([-0.02 * (k % 2 ? 1 : -1), -0.01]);
        }
        // Trailing auto-reset points
        ep0.push([0, 0]);
        ep1.push([0, 0.02]);
        actions.push([0, 0]);
        actions1.push([0, 0]);

        const allPts = [...ep0, ...ep1];
        const allEps = [...new Array(ep0.length).fill(0), ...new Array(ep1.length).fill(1)];
        const allActs = [...actions, ...actions1];

        const res = computeTrajectoryDifferenceAnalysis(
            allPts,
            allEps,
            allActs,
            continuous2DSpec
        );

        for (const rec of res.byEpisodeStep.get(0)!) {
            expect(computeDivergenceVisualStrength(rec.combinedDivergence, res.divergenceThreshold)).toBe(0);
        }
    });
});
