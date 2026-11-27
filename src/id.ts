import { Episode } from "./types";

const isIntegerToken = (token: string | undefined): boolean =>
  token !== undefined && /^-?\d+$/.test(token);

function IDfromEpisode(episode: Episode): string {
  if (episode === undefined) {
    throw new Error("Episode is undefined");
  }
  const startId = Number.isFinite(episode.start_id) ? Number(episode.start_id) : 0;
  return `${episode.env_name}_${episode.benchmark_type}_${episode.benchmark_id}_${episode.checkpoint_step}_${startId}_${episode.episode_num}`;
}

function EpisodeFromID(ID: string): Episode {
  if (ID === undefined) {
    throw new Error("ID is undefined");
  }
  const split = ID.split("_");
  if (
    split.length >= 6 &&
    isIntegerToken(split[split.length - 4]) &&
    isIntegerToken(split[split.length - 3]) &&
    isIntegerToken(split[split.length - 2]) &&
    isIntegerToken(split[split.length - 1])
  ) {
    return {
      env_name: split.slice(0, split.length - 5).join("_"),
      benchmark_type: split[split.length - 5],
      benchmark_id: parseInt(split[split.length - 4], 10),
      checkpoint_step: parseInt(split[split.length - 3], 10),
      start_id: parseInt(split[split.length - 2], 10),
      episode_num: parseInt(split[split.length - 1], 10),
    };
  }
  if (
    split.length >= 5 &&
    isIntegerToken(split[split.length - 3]) &&
    isIntegerToken(split[split.length - 2]) &&
    isIntegerToken(split[split.length - 1])
  ) {
    return {
      env_name: split.slice(0, split.length - 4).join("_"),
      benchmark_type: split[split.length - 4],
      benchmark_id: parseInt(split[split.length - 3], 10),
      checkpoint_step: parseInt(split[split.length - 2], 10),
      start_id: 0,
      episode_num: parseInt(split[split.length - 1], 10),
    };
  }
  return {
    env_name: split[0] ?? "",
    benchmark_type: split[1] ?? "",
    benchmark_id: parseInt(split[2] ?? "0", 10),
    checkpoint_step: parseInt(split[3] ?? "0", 10),
    start_id: split.length >= 6 ? parseInt(split[4] ?? "0", 10) : 0,
    episode_num: parseInt(split[split.length >= 6 ? 5 : 4] ?? "0", 10),
  };
}

export { IDfromEpisode, EpisodeFromID };
