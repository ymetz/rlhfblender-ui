import { describe, expect, it } from "vitest";
import { Episode } from "../types";
import {
  buildClusterSegmentsFromGlobalIndices,
  formatClusterSegmentCaption,
  groupStatesIntoSegments,
  sampleClusterSegments,
} from "./clusterSegments";

const makeEpisode = (episodeNum: number): Episode => ({
  env_name: "metaworld-sweep-into-v3",
  benchmark_type: "trained",
  benchmark_id: 1,
  checkpoint_step: 100000,
  episode_num: episodeNum,
  start_id: 0,
});

describe("clusterSegments", () => {
  it("groups consecutive steps per episode into segments", () => {
    const ep0 = makeEpisode(0);
    const ep1 = makeEpisode(1);
    const segments = groupStatesIntoSegments([
      { episode: ep0, step: 3 },
      { episode: ep0, step: 4 },
      { episode: ep0, step: 5 },
      { episode: ep0, step: 9 },
      { episode: ep1, step: 10 },
      { episode: ep1, step: 11 },
    ]);

    expect(segments).toHaveLength(3);
    expect(segments[0]).toMatchObject({
      episodeNum: 0,
      startStep: 3,
      endStep: 5,
      stepCount: 3,
    });
    expect(segments[1]).toMatchObject({
      episodeNum: 0,
      startStep: 9,
      endStep: 9,
      stepCount: 1,
    });
    expect(segments[2]).toMatchObject({
      episodeNum: 1,
      startStep: 10,
      endStep: 11,
      stepCount: 2,
    });
  });

  it("caps sampled segments at 9 and prefers multi-frame consecutive segments", () => {
    const segments = Array.from({ length: 14 }, (_, idx) => {
      const ep = makeEpisode(idx);
      const isMulti = idx % 2 === 0; // 7 multi-frame segments, 7 single-frame segments
      return {
        episode: ep,
        episodeKey: `ep_${idx}`,
        episodeNum: idx,
        startStep: 5,
        endStep: isMulti ? 12 : 5,
        stepCount: isMulti ? 8 : 1,
      };
    });

    const sampled = sampleClusterSegments(segments, 9);
    expect(sampled).toHaveLength(9);
    const multiCount = sampled.filter((s) => s.stepCount > 1).length;
    expect(multiCount).toBe(7);
  });

  it("builds segments from global projection indices and formats captions", () => {
    const allEpisodes = [makeEpisode(10), makeEpisode(11)];
    const episodeIndices = [0, 0, 0, 0, 0, 1, 1, 1, 1, 1];
    const clusterIndices = [1, 2, 3, 7, 8];

    const segments = buildClusterSegmentsFromGlobalIndices(
      clusterIndices,
      episodeIndices,
      allEpisodes,
    );

    expect(segments).toHaveLength(2);
    expect(formatClusterSegmentCaption(segments[0], "short")).toBe("E10 • S1–3");
    expect(formatClusterSegmentCaption(segments[1], "long")).toBe(
      "Episode 11 • Steps 2–3",
    );
  });
});
