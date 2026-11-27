import { useEffect, useState } from "react";
import axios from "axios";
import { BackendConfig } from "./types";

/**
 * Helpers for the two study data modes:
 *  - "pre-recorded": phases step through pre-computed checkpoints (passive data collection)
 *  - "live": after each round, the feedback is used to retrain reward model + agent and new
 *    trajectories are sampled from the updated agent (live learning loop)
 *
 * A setup/phase is live if its backend config has `feedbackModelTrainingEnabled: true`, or if the
 * server is started with SIMULATE_TRAINING=false (legacy global switch).
 * Optional `feedbackModelConfig` keys: num_iterations, n_trajectories, segment_length,
 * rl_steps_per_iteration, n_workers, init_from_checkpoint.
 */

type LiveTrainingServerConfig = {
  simulate_training: boolean;
};

let serverConfigPromise: Promise<LiveTrainingServerConfig> | null = null;

export const fetchLiveTrainingServerConfig = (): Promise<LiveTrainingServerConfig> => {
  if (!serverConfigPromise) {
    serverConfigPromise = axios
      .get("/dynamic_rlhf/config")
      .then((response) => ({
        simulate_training: response.data?.simulate_training !== false,
      }))
      .catch(() => ({ simulate_training: true }));
  }
  return serverConfigPromise;
};

export const isLiveTrainingConfig = (
  backendConfig: Partial<BackendConfig> | null | undefined,
  serverConfig: LiveTrainingServerConfig | null,
  experimentPath?: string | null,
): boolean => {
  if (typeof window !== "undefined") {
    const params = new URLSearchParams(window.location.search);
    const urlOverride = (params.get("live") ?? params.get("live_learning") ?? "").trim().toLowerCase();
    if (urlOverride === "1" || urlOverride === "true" || urlOverride === "yes") {
      return true;
    }
    if (urlOverride === "0" || urlOverride === "false" || urlOverride === "no") {
      return false;
    }
  }
  if (String(experimentPath ?? "").startsWith("dynamic_rlhf_models/")) {
    return true;
  }
  return (
    Boolean(backendConfig?.feedbackModelTrainingEnabled) ||
    serverConfig?.simulate_training === false
  );
};

/** Whether the currently active setup runs the live learning loop. */
export const useLiveTrainingEnabled = (
  backendConfig: Partial<BackendConfig> | null | undefined,
  experimentPath?: string | null,
): boolean => {
  const [serverConfig, setServerConfig] = useState<LiveTrainingServerConfig | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchLiveTrainingServerConfig().then((config) => {
      if (!cancelled) {
        setServerConfig(config);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return isLiveTrainingConfig(backendConfig, serverConfig, experimentPath);
};

export const getLiveTrainingConfig = (
  backendConfig: Partial<BackendConfig> | null | undefined,
): Record<string, unknown> => {
  const config = backendConfig?.feedbackModelConfig;
  return config && typeof config === "object" ? { ...config } : {};
};

/**
 * Number of live retraining rounds for a phase: `feedbackModelConfig.num_iterations` if set,
 * otherwise as many rounds as the pre-recorded variant would step through checkpoints, so both
 * modes stay comparable.
 */
export const resolveLiveIterationCount = (
  backendConfig: Partial<BackendConfig> | null | undefined,
  checkpointList: Array<string | number> | undefined,
  startCheckpoint: number | string | null | undefined,
  fallback = 5,
): number => {
  const configured = Number(getLiveTrainingConfig(backendConfig).num_iterations);
  if (Number.isFinite(configured) && configured > 0) {
    return Math.floor(configured);
  }
  const checkpoints = checkpointList ?? [];
  const startIndex = checkpoints.findIndex(
    (checkpoint) => String(checkpoint) === String(startCheckpoint),
  );
  if (startIndex >= 0 && checkpoints.length - startIndex - 1 > 0) {
    return checkpoints.length - startIndex - 1;
  }
  return fallback;
};

export type LiveTrainingStatus = {
  status: string;
  message: string;
  progress: number;
};

export type LiveRoundResult = {
  experiment: any | null;
  checkpoint: number | null;
  avgReward: number;
  avgUncertainty: number;
  trainingStep: number;
  timings: Record<string, number>;
};

export type LiveRoundRequest = {
  /** Stable key of the training session (must stay the same across rounds of one phase). */
  trainingSessionId: string;
  /** Logger session whose submitted feedback is used for this round. */
  feedbackSessionId: string;
  experimentId: number;
  /** Live iteration index (1, 2, ...). Also used as checkpoint id of the new data. */
  iteration: number;
  /** Checkpoint of the pre-recorded data the loop started from (initial policy). */
  baseCheckpoint?: number | null;
  /** Only the visual interactive interface needs 2D projections / uncertainty maps. */
  computeProjections: boolean;
  config?: Record<string, unknown>;
  onStatus?: (status: LiveTrainingStatus) => void;
  pollIntervalMs?: number;
  signal?: { cancelled: boolean };
};

/** Submit the round's feedback in the format consumed by the training loop. */
export const submitFeedbackForTraining = async (sessionId: string) => {
  await axios.post(
    `/data/submit_session?session_id=${encodeURIComponent(sessionId)}&saveDynamicRLHFFormat=true`,
  );
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Start a live retraining round and wait until the new trajectories are ready. */
export const runLiveTrainingRound = async ({
  trainingSessionId,
  feedbackSessionId,
  experimentId,
  iteration,
  baseCheckpoint,
  computeProjections,
  config,
  onStatus,
  pollIntervalMs = 2000,
  signal,
}: LiveRoundRequest): Promise<LiveRoundResult> => {
  const params = new URLSearchParams({
    session_id: trainingSessionId,
    feedback_session_id: feedbackSessionId,
    experiment_id: String(experimentId),
    phase: String(iteration),
    mode: "live",
    compute_projections: computeProjections ? "true" : "false",
  });
  if (baseCheckpoint !== undefined && baseCheckpoint !== null) {
    params.set("base_checkpoint", String(baseCheckpoint));
  }

  const startResponse = await axios.post(
    `/dynamic_rlhf/train_iteration?${params.toString()}`,
    { feedbackModelConfig: config ?? {} },
  );
  if (startResponse.data?.phaseStatus !== "training_started") {
    throw new Error(startResponse.data?.message || "Training did not start");
  }

  onStatus?.({ status: "starting", message: startResponse.data?.message ?? "", progress: 0 });

  // eslint-disable-next-line no-constant-condition
  while (true) {
    if (signal?.cancelled) {
      throw new Error("Live training round cancelled");
    }
    await sleep(pollIntervalMs);
    const statusResponse = await axios.get("/dynamic_rlhf/get_training_status", {
      params: { session_id: trainingSessionId, phase: iteration },
    });
    const data = statusResponse.data ?? {};
    onStatus?.({
      status: data.status ?? "",
      message: data.message ?? "",
      progress: Number(data.progress) || 0,
    });

    if (data.status === "error") {
      throw new Error(data.message || "Training failed");
    }
    if (data.status === "completed") {
      const results = data.results ?? {};
      return {
        experiment: data.experiment ?? null,
        checkpoint:
          data.checkpoint === undefined || data.checkpoint === null
            ? iteration
            : Number(data.checkpoint),
        avgReward: Number(results.avg_reward) || 0,
        avgUncertainty: Number(results.avg_uncertainty) || 0,
        trainingStep: Number(data.training_step) || 0,
        timings: data.timings ?? {},
      };
    }
  }
};
