import { describe, expect, it } from 'vitest';
import { getEpisodeDisplayNumber, orderEpisodesBySimilarity } from './trajectoryColors';

describe('orderEpisodesBySimilarity', () => {
    it('groups episodes with identical and similar colors strictly next to each other and assigns sequential display indices', () => {
        // Interleaved red, green, and purple episodes (like unordered rollout indices 0..5)
        const episodes = [0, 1, 2, 3, 4, 5];
        const colors = new Map<number, string>([
            [0, '#ef4444'], // red
            [1, '#22c55e'], // green
            [2, '#a855f7'], // purple
            [3, '#dc2626'], // red (close to ep 0)
            [4, '#16a34a'], // green (close to ep 1)
            [5, '#9333ea'], // purple (close to ep 2)
        ]);

        const { orderedEpisodes, displayIndexByEpisode } = orderEpisodesBySimilarity(episodes, colors);

        expect(orderedEpisodes).toHaveLength(6);
        expect(new Set(orderedEpisodes)).toEqual(new Set(episodes));

        // Each color pair must occupy adjacent positions in orderedEpisodes
        const pos = (ep: number) => orderedEpisodes.indexOf(ep);
        expect(Math.abs(pos(0) - pos(3))).toBe(1);
        expect(Math.abs(pos(1) - pos(4))).toBe(1);
        expect(Math.abs(pos(2) - pos(5))).toBe(1);

        // Sequential display indices 0..5 match position in orderedEpisodes
        orderedEpisodes.forEach((ep, idx) => {
            expect(getEpisodeDisplayNumber(ep, displayIndexByEpisode)).toBe(idx);
        });
    });

    it('uses 2D trajectory spatial proximity to order episodes sharing the same color', () => {
        const episodes = [0, 1, 2];
        const sameColor = new Map<number, string>([
            [0, '#2563eb'],
            [1, '#2563eb'],
            [2, '#2563eb'],
        ]);
        // Ep 0 ends at (0, 0), Ep 1 ends far away at (10, 10), Ep 2 ends near Ep 0 at (0.5, 0.5)
        const projectionStates = [
            [0, 0],
            [0, 0],
            [0, 0],
            [10, 10],
            [0, 0],
            [0.5, 0.5],
        ];
        const episodeIndices = [0, 0, 1, 1, 2, 2];

        const { orderedEpisodes } = orderEpisodesBySimilarity(
            episodes,
            sameColor,
            projectionStates,
            episodeIndices
        );

        // Ep 2 (0.5, 0.5) should sit between Ep 0 (0, 0) and Ep 1 (10, 10)
        expect(orderedEpisodes[1]).toBe(2);
    });
});
