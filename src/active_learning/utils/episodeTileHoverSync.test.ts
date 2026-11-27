import { describe, expect, it } from 'vitest';
import {
    beginEpisodeTileHover,
    emitEpisodeTileHoverFrame,
    endEpisodeTileHover,
    getEpisodeTileHoverSnapshot,
    isEpisodeTileHoverMediaReady,
    markEpisodeTileHoverMediaReady,
    onEpisodeTileHoverFrame,
    readEpisodeTileLiveProgress,
} from './episodeTileHoverSync';

describe('episodeTileHoverSync', () => {
    it('isolates hover tokens across rapid episode tile switches and syncs media progress', () => {
        const t1 = beginEpisodeTileHover(0);
        expect(getEpisodeTileHoverSnapshot().episodeIdx).toBe(0);
        expect(isEpisodeTileHoverMediaReady(t1)).toBe(false);

        // Switch immediately to Ep 1 before Ep 0's media finishes loading
        const t2 = beginEpisodeTileHover(1);
        expect(getEpisodeTileHoverSnapshot().episodeIdx).toBe(1);
        expect(t2).toBeGreaterThan(t1);

        // Stale ready callback from Ep 0 must be ignored
        markEpisodeTileHoverMediaReady(t1, () => 0.5);
        expect(isEpisodeTileHoverMediaReady(t1)).toBe(false);
        expect(isEpisodeTileHoverMediaReady(t2)).toBe(false);

        // Ep 1 reports ready with live video progress getter
        let videoRatio = 0.35;
        markEpisodeTileHoverMediaReady(t2, () => videoRatio);
        expect(isEpisodeTileHoverMediaReady(t2)).toBe(true);
        expect(readEpisodeTileLiveProgress(t2)).toBeCloseTo(0.35, 5);

        const observedFrames: number[] = [];
        const unsub = onEpisodeTileHoverFrame((p) => observedFrames.push(p));
        emitEpisodeTileHoverFrame(t1, 0.9); // stale token ignored
        emitEpisodeTileHoverFrame(t2, 0.42);
        unsub();
        expect(observedFrames).toEqual([0.42]);

        // Stale mouseleave for Ep 0 must not cancel Ep 1
        endEpisodeTileHover(0);
        expect(getEpisodeTileHoverSnapshot().episodeIdx).toBe(1);

        endEpisodeTileHover(1);
        expect(getEpisodeTileHoverSnapshot().episodeIdx).toBeNull();
        expect(readEpisodeTileLiveProgress(t2)).toBeNull();
    });

    it('cleanly resets live video progress across all 8 rollout tiles without leaking prior completion', () => {
        for (const epIdx of [0, 1, 2, 3, 4, 5, 6, 7, 3, 5, 7]) {
            const token = beginEpisodeTileHover(epIdx);
            expect(getEpisodeTileHoverSnapshot()).toEqual({ episodeIdx: epIdx, token });
            expect(isEpisodeTileHoverMediaReady(token)).toBe(false);
            expect(readEpisodeTileLiveProgress(token)).toBeNull();

            let currentTime = 0;
            const duration = epIdx % 2 === 0 ? 4.75 : 2.708333;
            markEpisodeTileHoverMediaReady(token, () => currentTime / duration);

            expect(isEpisodeTileHoverMediaReady(token)).toBe(true);
            expect(readEpisodeTileLiveProgress(token)).toBe(0);

            currentTime = duration * 0.5;
            expect(readEpisodeTileLiveProgress(token)).toBeCloseTo(0.5, 5);

            currentTime = duration;
            expect(readEpisodeTileLiveProgress(token)).toBe(1);

            endEpisodeTileHover(epIdx);
        }
        expect(getEpisodeTileHoverSnapshot().episodeIdx).toBeNull();
    });
});
