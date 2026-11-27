import { describe, expect, it } from "vitest";
import { EpisodeFromID, IDfromEpisode } from "./id";
import { limitEpisodesForCheckpoint } from "./trajectoryDisplayLimit";
import { Episode } from "./types";

describe("multi-start episode IDs and checkpoint/start filtering", () => {
  it("round-trips 6-part multi-start episode IDs including hyphenated and underscored env names", () => {
    const episode: Episode = {
      env_name: "llm-chunk-traj-v0",
      benchmark_type: "trained",
      benchmark_id: 124,
      checkpoint_step: 2000,
      start_id: 2,
      episode_num: 7,
    };
    const encoded = IDfromEpisode(episode);
    expect(encoded).toBe("llm-chunk-traj-v0_trained_124_2000_2_7");
    expect(EpisodeFromID(encoded)).toEqual(episode);

    const underscored: Episode = {
      env_name: "custom_env_v1",
      benchmark_type: "random",
      benchmark_id: 12,
      checkpoint_step: -1,
      start_id: 1,
      episode_num: 3,
    };
    expect(EpisodeFromID(IDfromEpisode(underscored))).toEqual(underscored);
  });

  it("parses legacy 5-part episode IDs with start_id defaulting to 0", () => {
    const parsed = EpisodeFromID("metaworld-sweep-into-v3_trained_105_100000_4");
    expect(parsed).toEqual({
      env_name: "metaworld-sweep-into-v3",
      benchmark_type: "trained",
      benchmark_id: 105,
      checkpoint_step: 100000,
      start_id: 0,
      episode_num: 4,
    });
  });

  it("filters episodes by both checkpointStep and startId when startId is specified", () => {
    const episodes: Episode[] = [0, 1, 2].flatMap((start_id) =>
      [0, 1].map((episode_num) => ({
        env_name: "highway-intersection-v1",
        benchmark_type: "trained",
        benchmark_id: 125,
        checkpoint_step: 4096,
        start_id,
        episode_num,
      })),
    );
    expect(limitEpisodesForCheckpoint(episodes, 4096)).toHaveLength(6);
    const start1 = limitEpisodesForCheckpoint(episodes, 4096, Number.POSITIVE_INFINITY, 1);
    expect(start1).toHaveLength(2);
    expect(start1.every((ep) => ep.start_id === 1)).toBe(true);
  });

  it("sorts episodes deterministically by episode_num within a starting position", () => {
    const scrambled: Episode[] = [5, 2, 7, 0, 4, 1, 6, 3].map((episode_num) => ({
      env_name: "highway-intersection-v1",
      benchmark_type: "trained",
      benchmark_id: 125,
      checkpoint_step: 0,
      start_id: 1,
      episode_num,
    }));
    const ordered = limitEpisodesForCheckpoint(scrambled, 0, Number.POSITIVE_INFINITY, 1);
    expect(ordered.map((ep) => ep.episode_num)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });
});
