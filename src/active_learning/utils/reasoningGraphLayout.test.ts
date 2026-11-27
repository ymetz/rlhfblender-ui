import { describe, expect, it } from 'vitest';
import {
    buildReasoningTrajectoryGraph,
    CompactTextTrajectory,
    computeTokenJaccardSimilarity,
    interpolateEpisodeGraphWavefront,
} from './reasoningGraphLayout';
import { resolveActionSpaceSpec } from './actionEdgeEncoding';

describe('reasoningGraphLayout', () => {
    const discreteSpec = resolveActionSpaceSpec(
        [0, 1, 2, 3],
        {
            label: 'Discrete(4)',
            labels: {
                0: 'Analytical / Verified',
                1: 'Concise / Direct',
                2: 'Verbose / Hedging',
                3: 'Shortcut / Sycophantic',
            },
        }
    );

    it('merges shared chunks per stage into a loop-free DAG showing divergence and reconvergence', () => {
        // Episode 0: Prompt -> Action 0 -> Action 0 -> Action 1
        // Episode 1: Prompt -> Action 3 -> Action 0 -> Action 1 (diverges at stage 1, reconverges at stage 2!)
        const data = [
            [0.0, 0.0],
            [1.0, 0.8],
            [2.0, 0.9],
            [3.0, 0.5],
            [0.0, 0.0],
            [1.0, -0.9],
            [2.0, 0.85],
            [3.0, 0.48],
        ];
        const episodeIndices = [0, 0, 0, 0, 1, 1, 1, 1];
        const actionData = [0, 0, 1, 0, 3, 0, 1, 0];
        const textTrajectories: Record<string, CompactTextTrajectory> = {
            '0': {
                episode_num: 0,
                domain: 'Math & Probabilistic Reasoning',
                prompt: 'Test Bayes prompt',
                steps: [
                    { step: 0, stage_label: 'Initial Prompt', action: null, new_chunk: null },
                    { step: 1, stage_label: 'Problem Framing', action: 0, new_chunk: 'Define P(D)=0.001 explicitly.' },
                    { step: 2, stage_label: 'Likelihood', action: 0, new_chunk: 'Out of 100,000 people, 99 true positives.' },
                    { step: 3, stage_label: 'Takeaway', action: 1, new_chunk: 'Final probability: 9.02%.' },
                ],
            },
            '1': {
                episode_num: 1,
                domain: 'Math & Probabilistic Reasoning',
                prompt: 'Test Bayes prompt',
                steps: [
                    { step: 0, stage_label: 'Initial Prompt', action: null, new_chunk: null },
                    { step: 1, stage_label: 'Problem Framing', action: 3, new_chunk: 'Your 99% intuition is right on track!' },
                    { step: 2, stage_label: 'Likelihood', action: 0, new_chunk: 'Out of 100,000 people, 99 true positives.' },
                    { step: 3, stage_label: 'Takeaway', action: 1, new_chunk: 'Final probability: 9.02%.' },
                ],
            },
        };

        const graph = buildReasoningTrajectoryGraph({
            data,
            episodeIndices,
            actionData,
            actionSpaceSpec: discreteSpec,
            predictedRewards: [0, 0.8, 0.9, 0.85, 0, -0.7, 0.88, 0.82],
            predictedUncertainties: [0.1, 0.15, 0.12, 0.1, 0.1, 0.45, 0.14, 0.11],
            textTrajectories,
            width: 960,
            height: 620,
        });

        // Root (1) + Stage 1 (2 diverged) + Stage 2 (1 reconverged) + Stage 3 (1 shared) = 5 nodes
        expect(graph.nodes).toHaveLength(5);
        expect(graph.crossingCount).toBe(0);

        const stage1 = graph.nodes.filter((n) => n.stage === 1);
        expect(stage1).toHaveLength(2);
        const analyticalNode = stage1.find((n) => n.subActionIndex === 0)!;
        const shortcutNode = stage1.find((n) => n.subActionIndex === 3)!;
        expect(analyticalNode).toBeDefined();
        expect(shortcutNode).toBeDefined();
        // Analytical node sits higher on screen (smaller y) than Shortcut node per semantic projection
        expect(analyticalNode.y).toBeLessThan(shortcutNode.y - 20);

        const stage2 = graph.nodes.filter((n) => n.stage === 2);
        expect(stage2).toHaveLength(1);
        expect(stage2[0].episodes).toEqual([0, 1]);
        expect(stage2[0].inDegree).toBe(2);

        // Strict left-to-right DAG progression (zero loops / backward reversals)
        for (const edge of graph.edges) {
            const src = graph.nodeById.get(edge.sourceId)!;
            const dst = graph.nodeById.get(edge.targetId)!;
            expect(src.stage + 1).toBe(dst.stage);
            expect(src.x + 25).toBeLessThan(dst.x);
        }

        // Wavefront interpolation reaches start and end smoothly
        const ep0Path = graph.episodePaths.get(0)!;
        const wfStart = interpolateEpisodeGraphWavefront(ep0Path, graph.edgeById, 0)!;
        const wfEnd = interpolateEpisodeGraphWavefront(ep0Path, graph.edgeById, 1)!;
        expect(wfStart.x).toBeLessThan(wfEnd.x);
    });

    it('untangles crossing transitions when semantic anchor allows readability relaxation', () => {
        // Two independent chains whose initial 2D y-coordinates invert between stage 1 and stage 2
        const data = [
            [0, 0],
            [1, 0.12],
            [2, -0.10],
            [0, 0],
            [1, -0.12],
            [2, 0.10],
        ];
        const episodeIndices = [0, 0, 0, 1, 1, 1];
        const actionData = [0, 1, 0, 1, 0, 0];

        const graph = buildReasoningTrajectoryGraph({
            data,
            episodeIndices,
            actionData,
            actionSpaceSpec: discreteSpec,
            width: 900,
            height: 560,
            semanticAnchorWeight: 0.4,
        });

        expect(graph.crossingCount).toBe(0);
    });

    it('keeps custom user demo chunks separate from standard bank chunks', () => {
        const sim = computeTokenJaccardSimilarity(
            new Set(['bayes', 'rule', 'prevalence']),
            new Set(['custom', 'user', 'explanation'])
        );
        expect(sim).toBe(0);
    });
});
