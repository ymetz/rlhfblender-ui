import { describe, expect, it } from "vitest";
import { Episode } from "../../types";
import {
  resolveNextTileMediaState,
  sampleCheckpointComparisonEpisodes,
} from "./checkpoint-update-view";

const makeEpisode = (
  episodeNum: number,
  startId = 0,
  checkpointStep = 0,
): Episode => ({
  env_name: "LunarLanderContinuous-v3",
  benchmark_type: "trained",
  benchmark_id: 126,
  checkpoint_step: checkpointStep,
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

describe("resolveNextTileMediaState", () => {
  it("preserves loaded=true when the same cached blob URL resolves again", () => {
    const next = resolveNextTileMediaState(
      "blob:http://localhost/ep-0",
      true,
      "blob:http://localhost/ep-0",
    );
    expect(next).toEqual({
      videoURL: "blob:http://localhost/ep-0",
      loaded: true,
      failed: false,
    });
  });

  it("resets loaded=false only when switching to a genuinely new URL", () => {
    const next = resolveNextTileMediaState(
      "blob:http://localhost/ep-0",
      true,
      "blob:http://localhost/ep-1",
    );
    expect(next).toEqual({
      videoURL: "blob:http://localhost/ep-1",
      loaded: false,
      failed: false,
    });
  });

  it("marks failed=true when video URL is unavailable", () => {
    expect(resolveNextTileMediaState("", false, undefined)).toEqual({
      videoURL: "",
      loaded: false,
      failed: true,
    });
  });
});
