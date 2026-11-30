import { describe, expect, it } from "vitest";
import { Episode } from "../../types";
import { sampleCheckpointComparisonEpisodes } from "./checkpoint-update-view";

const makeEpisode = (episodeNum: number, startId = 0): Episode => ({
  env_name: "metaworld-sweep-into-v3",
  benchmark_type: "trained",
  benchmark_id: 1,
  checkpoint_step: 100000,
  episode_num: episodeNum,
  start_id: startId,
});

describe("sampleCheckpointComparisonEpisodes", () => {
  it("returns all episodes sorted by start_id and episode_num when <= 9", () => {
    const episodes = [
      makeEpisode(2, 1),
      makeEpisode(1, 0),
      makeEpisode(0, 0),
      makeEpisode(0, 1),
    ];
    const sampled = sampleCheckpointComparisonEpisodes(episodes, 9);
    expect(sampled.map((e) => [e.start_id, e.episode_num])).toEqual([
      [0, 0],
      [0, 1],
      [1, 0],
      [1, 2],
    ]);
  });

  it("evenly samples 9 episodes across starting positions when > 9", () => {
    const episodes = [
      ...Array.from({ length: 5 }, (_, i) => makeEpisode(i, 0)),
      ...Array.from({ length: 5 }, (_, i) => makeEpisode(i, 1)),
      ...Array.from({ length: 5 }, (_, i) => makeEpisode(i, 2)),
    ];
    const sampled = sampleCheckpointComparisonEpisodes(episodes, 9);
    expect(sampled).toHaveLength(9);
    expect(sampled[0]).toMatchObject({ start_id: 0, episode_num: 0 });
    expect(sampled[8]).toMatchObject({ start_id: 2, episode_num: 4 });
  });
});
