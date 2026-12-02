// App.tsx

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ThemeProvider, createTheme } from "@mui/material/styles";
import {
  Box,
  Button,
  IconButton,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  LinearProgress,
  Typography,
} from "@mui/material";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import HelpIcon from "@mui/icons-material/Help";

import axios from "axios";

import Menu from "./components/menubar/menu";
import ConfigModal from "./components/modals/ui-config-modal";
import BackendConfigModal from "./components/modals/backend-config-modal";
import ExperimentStartModal from "./components/modals/experiment-start-modal";
import ExperimentEndModal from "./components/modals/experiment-end-modal";
import FeedbackInterface from "./components/FeedbackInterface";
import CheckpointUpdateView, {
  CheckpointUpdateData,
  sampleCheckpointComparisonEpisodes,
} from "./components/feedbackinterface/checkpoint-update-view";
import ActiveLearningInterface from "./active_learning/ActiveLearningInterface";
import { isTextTrajectoryEnvironment } from "./active_learning/demoEnvironment";
import { OnboardingProvider } from "./active_learning/OnboardingSystem";
import { GetterContext } from "./getter-context";

import {
  AppStateProvider,
  useAppState,
  useAppDispatch,
} from "./AppStateContext";
import {
  SetupConfigProvider,
  useSetupConfigState,
  useSetupConfigDispatch,
} from "./SetupConfigContext";
import { ActiveLearningProvider } from "./ActiveLearningContext";
import getDesignTokens from "./theme";
import { EpisodeFromID } from "./id";
import {
  AppMode,
  BackendConfig,
  UIConfig,
  SequenceElement,
  Episode,
  Feedback,
  FeedbackType,
} from "./types";
import { ShortcutsProvider } from "./ShortCutProvider";
import StudyCodeModal from "./components/modals/study-code-modal";
import StudyPhaseTransitionModal, {
  StudyPhaseKind,
} from "./components/modals/study-phase-transition-modal";
import StudyPhaseSurveyScreen, {
  StudySurveyResponses,
} from "./components/study/study-phase-survey-screen";
import ExperimentCompletionScreen from "./components/study/experiment-completion-screen";
import { limitEpisodesForCheckpoint } from "./trajectoryDisplayLimit";
import { parseCheckpoint } from "./checkpoint";
import { standaloneUIConfigKey } from "./utils/uiConfigSelection";
import {
  activeLearningUIConfig,
  isActiveLearningUIConfig,
} from "./default-setup-configs";
import {
  clearCachedPostRequests,
  postCached,
} from "./utils/cachedPostRequests";
import {
  getLiveTrainingConfig,
  resolveLiveIterationCount,
  runLiveTrainingRound,
  submitFeedbackForTraining,
  useLiveTrainingEnabled,
} from "./liveTraining";

const DEFAULT_COMPLETION_CODE = "RLHF-COMPLETE";
const DEFAULT_PHASE1_COMPARISONS = 20;
const DEFAULT_SUBSEQUENT_COMPARISONS = 15;
const DEFAULT_MAX_SAMPLED_EPISODES = 24;

type ComparativePhaseKind = "baseline" | "mixed" | "active-learning";
type ComparativeStudyStage =
  | "intro"
  | "between"
  | "demographics"
  | "survey"
  | "final-survey"
  | "complete";
type SampleSelectionMode = "first" | "random";
type RandomFn = () => number;

type ComparativeStudyPhase = {
  kind: ComparativePhaseKind;
  label: string;
  description: string;
  studyCode: string;
  appMode: "study" | "study-active-learning";
};

type LoadedSetupResult = {
  checkpoint: number | null;
};

type ResetParams = {
  experimentId: number;
  checkpoint: number | null;
  setupSignature: string;
};

const areResetParamsEqual = (
  left: ResetParams | null,
  right: ResetParams | null,
): boolean => {
  if (!left || !right) {
    return false;
  }
  return (
    left.experimentId === right.experimentId &&
    left.checkpoint === right.checkpoint &&
    left.setupSignature === right.setupSignature
  );
};

const hashStringToSeed = (value: string): number => {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
};

const createSeededRandom = (seedInput: string): RandomFn => {
  let seed = hashStringToSeed(seedInput);
  if (seed === 0) {
    seed = 0x9e3779b9;
  }

  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const shuffleArray = <T,>(items: T[], random: RandomFn): T[] => {
  const shuffled = [...items];
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const temp = shuffled[i];
    shuffled[i] = shuffled[j];
    shuffled[j] = temp;
  }
  return shuffled;
};

const normalizeSelectionMode = (value?: string): SampleSelectionMode => {
  if ((value ?? "").trim().toLowerCase() === "first") {
    return "first";
  }
  return "random";
};

const parseBatchSize = (uiConfig: UIConfig): number => {
  const parsed = Number.parseInt(
    String(uiConfig?.max_ranking_elements ?? 1),
    10,
  );
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return 1;
  }
  return parsed;
};

const buildBatchIndices = (
  startIndex: number,
  batchSize: number,
  limit: number,
  episodeCount: number,
): number[] => {
  const raw = Array.from(
    { length: batchSize },
    (_, offset) => startIndex + offset,
  ).filter((value) => value < limit);
  if (episodeCount <= 0) {
    return [];
  }
  return raw.map((value) => value % episodeCount);
};

const buildRandomBatch = (
  batchSize: number,
  episodeCount: number,
  random: RandomFn,
): number[] => {
  if (episodeCount <= 0) {
    return [];
  }
  if (batchSize === 2 && episodeCount >= 2) {
    const first = Math.floor(random() * episodeCount);
    let second = Math.floor(random() * episodeCount);
    while (second === first) {
      second = Math.floor(random() * episodeCount);
    }
    return [first, second];
  }

  const available = Array.from({ length: episodeCount }, (_, index) => index);
  const batch: number[] = [];
  for (let i = 0; i < batchSize; i += 1) {
    if (available.length > 0) {
      const randomIndex = Math.floor(random() * available.length);
      batch.push(available.splice(randomIndex, 1)[0]);
    } else {
      batch.push(Math.floor(random() * episodeCount));
    }
  }
  return batch;
};

const groupEpisodeIndicesByStartId = (
  episodeCount: number,
  episodes?: Array<{ start_id?: number } | null | undefined>,
): number[][] => {
  if (episodeCount <= 0) {
    return [];
  }
  if (!Array.isArray(episodes) || episodes.length === 0) {
    return [Array.from({ length: episodeCount }, (_, i) => i)];
  }
  const byStart = new Map<number, number[]>();
  for (let i = 0; i < episodeCount; i += 1) {
    const startId = Number(episodes[i]?.start_id ?? 0);
    const key = Number.isFinite(startId) ? startId : 0;
    const list = byStart.get(key) ?? [];
    list.push(i);
    byStart.set(key, list);
  }
  const orderedKeys = Array.from(byStart.keys()).sort((a, b) => a - b);
  return orderedKeys.map((k) => byStart.get(k) ?? []).filter((g) => g.length > 0);
};

const buildSequentialSameStartBatches = (
  batchSize: number,
  limit: number,
  episodeCount: number,
  groups: number[][],
): number[][] => {
  if (episodeCount <= 0 || limit <= 0) {
    return [];
  }
  if (batchSize <= 1 || groups.length <= 1) {
    const batches: number[][] = [];
    let cursor = 0;
    while (cursor < limit) {
      const batch = buildBatchIndices(cursor, batchSize, limit, episodeCount);
      if (!batch.length) break;
      batches.push(batch);
      cursor += batchSize;
    }
    return batches;
  }

  const candidateBatches: number[][] = [];
  for (const group of groups) {
    for (let cursor = 0; cursor < group.length; cursor += batchSize) {
      const slice = group.slice(cursor, cursor + batchSize);
      if (slice.length > 0) {
        candidateBatches.push(slice);
      }
    }
  }
  if (candidateBatches.length === 0) {
    return [];
  }

  const targetBatches = Math.max(1, Math.ceil(limit / batchSize));
  return Array.from(
    { length: targetBatches },
    (_, i) => candidateBatches[i % candidateBatches.length],
  );
};

const buildRandomSameStartBatch = (
  batchSize: number,
  episodeCount: number,
  random: RandomFn,
  groups: number[][],
): number[] => {
  const eligibleGroups = groups.filter((g) => g.length >= Math.min(batchSize, 2));
  if (batchSize <= 1 || eligibleGroups.length === 0) {
    return buildRandomBatch(batchSize, episodeCount, random);
  }
  const chosenGroup = eligibleGroups[Math.floor(random() * eligibleGroups.length)];
  const localIndices = buildRandomBatch(batchSize, chosenGroup.length, random);
  return localIndices.map((idx) => chosenGroup[idx]);
};

const buildConfigSequenceWithElementCounts = (
  uiConfigs: UIConfig[],
  elementCountByConfigId: Map<string, number>,
  mode: string,
  episodeCount: number,
  selectionMode: SampleSelectionMode = "first",
  random: RandomFn = Math.random,
  episodes?: Array<{ start_id?: number } | null | undefined>,
): SequenceElement[] => {
  const result: SequenceElement[] = [];
  if (uiConfigs.length === 0 || episodeCount <= 0) {
    return result;
  }
  const groups = groupEpisodeIndicesByStartId(episodeCount, episodes);

  const pushBatchesSequentially = (configs: UIConfig[]) => {
    for (const uiConfig of configs) {
      const limit = Math.max(0, elementCountByConfigId.get(uiConfig.id) ?? 0);
      if (limit <= 0) {
        continue;
      }
      const batchSize = parseBatchSize(uiConfig);
      if (selectionMode === "random") {
        let cursor = 0;
        while (cursor < limit) {
          const batch = buildRandomSameStartBatch(batchSize, episodeCount, random, groups);
          if (!batch.length) {
            break;
          }
          result.push({
            uiConfig: { id: uiConfig.id, name: uiConfig.name },
            batch,
          });
          cursor += batchSize;
        }
      } else {
        const batches = buildSequentialSameStartBatches(batchSize, limit, episodeCount, groups);
        for (const batch of batches) {
          result.push({
            uiConfig: { id: uiConfig.id, name: uiConfig.name },
            batch,
          });
        }
      }
    }
  };

  if (mode === "alternating") {
    const perConfigBatches = uiConfigs.map((uiConfig) => {
      const limit = Math.max(0, elementCountByConfigId.get(uiConfig.id) ?? 0);
      if (limit <= 0) return [] as number[][];
      const batchSize = parseBatchSize(uiConfig);
      if (selectionMode === "random") {
        const count = Math.max(1, Math.ceil(limit / batchSize));
        return Array.from({ length: count }, () =>
          buildRandomSameStartBatch(batchSize, episodeCount, random, groups),
        ).filter((b) => b.length > 0);
      }
      return buildSequentialSameStartBatches(batchSize, limit, episodeCount, groups);
    });
    const cursors = uiConfigs.map(() => 0);
    while (cursors.some((c, idx) => c < perConfigBatches[idx].length)) {
      for (let index = 0; index < uiConfigs.length; index += 1) {
        if (cursors[index] >= perConfigBatches[index].length) {
          continue;
        }
        const uiConfig = uiConfigs[index];
        result.push({
          uiConfig: { id: uiConfig.id, name: uiConfig.name },
          batch: perConfigBatches[index][cursors[index]],
        });
        cursors[index] += 1;
      }
    }

    return result;
  }

  if (mode === "random") {
    const shuffledConfigs = shuffleArray(uiConfigs, random);
    pushBatchesSequentially(shuffledConfigs);
    return result;
  }

  pushBatchesSequentially(uiConfigs);
  return result;
};

const buildDeterministicSequenceForSingleConfig = (
  uiConfig: UIConfig,
  episodeCount: number,
  targetInstances: number,
  selectionMode: SampleSelectionMode = "first",
  random: RandomFn = Math.random,
  episodes?: Array<{ start_id?: number } | null | undefined>,
): SequenceElement[] => {
  const safeEpisodeCount = Math.max(1, episodeCount);
  const safeTargetInstances = Math.max(0, Math.floor(targetInstances));
  if (safeTargetInstances === 0) {
    return [];
  }

  const batchSize = parseBatchSize(uiConfig);
  const groups = groupEpisodeIndicesByStartId(safeEpisodeCount, episodes);

  if (batchSize === 2 && safeEpisodeCount >= 2) {
    const allPairs: number[][] = [];
    for (const group of groups) {
      for (let i = 0; i < group.length; i += 1) {
        for (let j = i + 1; j < group.length; j += 1) {
          allPairs.push([group[i], group[j]]);
        }
      }
    }
    if (allPairs.length === 0) {
      for (let i = 0; i < safeEpisodeCount; i += 1) {
        for (let j = i + 1; j < safeEpisodeCount; j += 1) {
          allPairs.push([i, j]);
        }
      }
    }
    if (allPairs.length === 0) {
      return [];
    }
    const sourcePairs =
      selectionMode === "random" ? shuffleArray(allPairs, random) : allPairs;
    const chosenPairs: number[][] = sourcePairs.slice(
      0,
      Math.min(safeTargetInstances, sourcePairs.length),
    );
    while (chosenPairs.length < safeTargetInstances) {
      chosenPairs.push(sourcePairs[chosenPairs.length % sourcePairs.length]);
    }

    return chosenPairs.map((pair) => {
      const orientedPair =
        selectionMode === "random" && random() < 0.5
          ? [pair[1], pair[0]]
          : pair;
      return {
        uiConfig: { id: uiConfig.id, name: uiConfig.name },
        batch: orientedPair,
      };
    });
  }

  if (selectionMode === "random") {
    return Array.from({ length: safeTargetInstances }, () => ({
      uiConfig: { id: uiConfig.id, name: uiConfig.name },
      batch: buildRandomSameStartBatch(batchSize, safeEpisodeCount, random, groups),
    }));
  }

  const sequentialBatches = buildSequentialSameStartBatches(
    batchSize,
    safeTargetInstances * batchSize,
    safeEpisodeCount,
    groups,
  );
  if (sequentialBatches.length > 0) {
    return Array.from({ length: safeTargetInstances }, (_, idx) => ({
      uiConfig: { id: uiConfig.id, name: uiConfig.name },
      batch: sequentialBatches[idx % sequentialBatches.length],
    }));
  }

  return Array.from({ length: safeTargetInstances }, (_, instanceIndex) => {
    const batch: number[] = [];
    const start = (instanceIndex * batchSize) % safeEpisodeCount;
    for (let i = 0; i < batchSize; i += 1) {
      batch.push((start + i) % safeEpisodeCount);
    }
    return {
      uiConfig: { id: uiConfig.id, name: uiConfig.name },
      batch,
    };
  });
};

const App: React.FC = () => {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const configState = useSetupConfigState();
  const configDispatch = useSetupConfigDispatch();
  const lastResetParamsRef = useRef<ResetParams | null>(null);
  const pendingResetParamsRef = useRef<ResetParams | null>(null);
  const resetInFlightRef = useRef<Promise<void> | null>(null);
  const isApplyingSetupRef = useRef<boolean>(false);
  const projectionUncertaintyCacheRef = useRef<
    Map<string, Map<number, number[]>>
  >(new Map());
  const projectionUncertaintyPendingRef = useRef<
    Map<string, Promise<Map<number, number[]>>>
  >(new Map());
  const projectionRewardCacheRef = useRef<Map<string, Map<number, number[]>>>(
    new Map(),
  );
  const projectionRewardPendingRef = useRef<
    Map<string, Promise<Map<number, number[]>>>
  >(new Map());
  const projectionClusterCountCacheRef = useRef<Map<string, number>>(new Map());
  const projectionClusterCountPendingRef = useRef<Map<string, Promise<number>>>(
    new Map(),
  );
  const comparativeSessionBaseRef = useRef<string | null>(null);
  const comparativeSessionStorageKeyRef = useRef<string | null>(null);
  const [comparativeStudyPhases, setComparativeStudyPhases] = useState<
    ComparativeStudyPhase[]
  >([]);
  const [comparativeStudyStage, setComparativeStudyStage] =
    useState<ComparativeStudyStage | null>(null);
  const [phaseTransitionModalOpen, setPhaseTransitionModalOpen] =
    useState<boolean>(false);
  const [phaseTransitionLoading, setPhaseTransitionLoading] =
    useState<boolean>(false);
  const [phaseTransitionError, setPhaseTransitionError] = useState<
    string | null
  >(null);
  const [currentComparativePhaseIndex, setCurrentComparativePhaseIndex] =
    useState<number>(-1);
  const [nextComparativePhaseIndex, setNextComparativePhaseIndex] =
    useState<number>(-1);
  // Live learning loop for the standard feedback interface (baseline / mixed phases)
  const liveFeedbackSessionRef = useRef<{
    key: string;
    trainingSessionId: string;
    baseExperimentId: number;
    baseCheckpoint: number | null;
    maxIterations: number;
    iteration: number;
  } | null>(null);
  const [liveTrainingOverlay, setLiveTrainingOverlay] = useState<{
    message: string;
    progress: number;
    error?: string;
    onRetry?: () => void;
    onSkip?: () => void;
  } | null>(null);
  const [checkpointUpdateData, setCheckpointUpdateData] =
    useState<CheckpointUpdateData | null>(null);
  const [completionCode, setCompletionCode] = useState<string>(
    DEFAULT_COMPLETION_CODE,
  );
  const [demographicsSubmitted, setDemographicsSubmitted] =
    useState<boolean>(false);
  const [baselineSelectionMode, setBaselineSelectionMode] =
    useState<SampleSelectionMode>("random");
  const [mixedSelectionMode, setMixedSelectionMode] =
    useState<SampleSelectionMode>("random");
  const hasHandledPhaseEndRef = useRef<boolean>(false);
  const hasHandledStandalonePhaseEndRef = useRef<boolean>(false);
  const hasAppliedStudyPreviewRef = useRef<boolean>(false);
  const hasInitializedRef = useRef<boolean>(false);
  const isComparativeStudyMode = comparativeStudyPhases.length > 0;
  const currentComparativePhaseKind =
    isComparativeStudyMode && currentComparativePhaseIndex >= 0
      ? (comparativeStudyPhases[currentComparativePhaseIndex]?.kind ?? "none")
      : "none";
  const currentSetupSignature = useMemo(() => {
    const selectedUiIds = (
      configState.activeBackendConfig.selectedUiConfigs ?? []
    )
      .map((config) => config.id)
      .join(",");
    return [
      configState.activeBackendConfig.id ?? "no-backend-id",
      configState.activeBackendConfig.samplingStrategy ?? "no-sampler",
      configState.activeBackendConfig.uiConfigMode ?? "no-mode",
      selectedUiIds || "no-selected-ui",
      standaloneUIConfigKey(configState.activeBackendConfig, configState.activeUIConfig),
      currentComparativePhaseKind,
      baselineSelectionMode,
      mixedSelectionMode,
    ].join("::");
  }, [
    baselineSelectionMode,
    configState.activeBackendConfig.id,
    configState.activeBackendConfig.samplingStrategy,
    configState.activeBackendConfig.selectedUiConfigs,
    configState.activeBackendConfig.uiConfigMode,
    configState.activeUIConfig,
    currentComparativePhaseKind,
    mixedSelectionMode,
  ]);

  const toNumberArray = useCallback((data: unknown): number[] => {
    if (Array.isArray(data)) {
      return data.map((value) => Number(value));
    }

    if (ArrayBuffer.isView(data)) {
      return Array.from(data as unknown as ArrayLike<number>, (value) =>
        Number(value),
      );
    }

    if (data instanceof ArrayBuffer) {
      return Array.from(new Float32Array(data), (value) => Number(value));
    }

    return [];
  }, []);

  const getProjectionSeriesByEpisode = useCallback(
    async (
      episodeRef: ReturnType<typeof EpisodeFromID>,
      valueKey: "original_predictions" | "original_uncertainties",
    ): Promise<Map<number, number[]>> => {
      const methodCandidates: Array<"PCA"> = ["PCA"];

      const buildEpisodeSeriesMap = (
        rawEpisodeIndices: number[],
        rawValues: number[],
      ): Map<number, number[]> => {
        const byEpisode = new Map<number, number[]>();
        const sharedLength = Math.min(
          rawEpisodeIndices.length,
          rawValues.length,
        );
        for (let i = 0; i < sharedLength; i += 1) {
          const rawEpisodeNum = rawEpisodeIndices[i];
          const rawValue = rawValues[i];
          if (!Number.isFinite(rawEpisodeNum) || !Number.isFinite(rawValue)) {
            continue;
          }
          const episodeNum = Math.round(rawEpisodeNum);
          const currentValues = byEpisode.get(episodeNum) ?? [];
          currentValues.push(rawValue);
          byEpisode.set(episodeNum, currentValues);
        }
        return byEpisode;
      };

      for (const projectionMethod of methodCandidates) {
        const projectionDataResponse = await postCached(
          "/projection/load_grid_projection_data",
          null,
          {
            params: {
              benchmark_id: episodeRef.benchmark_id,
              checkpoint_step: episodeRef.checkpoint_step,
              start_id: episodeRef.start_id ?? 0,
              projection_method: projectionMethod,
              allow_missing: true,
            },
          },
        );

        const predictionPayload = projectionDataResponse.data as {
          episode_indices?: unknown;
          original_predictions?: unknown;
          original_uncertainties?: unknown;
        };

        let episodeIndices = toNumberArray(predictionPayload.episode_indices);
        const values = toNumberArray(predictionPayload[valueKey]);

        if (values.length === 0) {
          continue;
        }

        if (episodeIndices.length === 0) {
          const projectionResponse = await postCached(
            "/projection/generate_projection",
            null,
            {
              params: {
                benchmark_id: episodeRef.benchmark_id,
                checkpoint_step: episodeRef.checkpoint_step,
                start_id: episodeRef.start_id ?? 0,
                projection_method: projectionMethod,
                sequence_length: 1,
              },
            },
          );
          const projectionPayload = projectionResponse.data as {
            episode_indices?: unknown;
          };
          episodeIndices = toNumberArray(projectionPayload.episode_indices);
        }

        const byEpisode = buildEpisodeSeriesMap(episodeIndices, values);
        if (byEpisode.size > 0) {
          return byEpisode;
        }
      }

      return new Map<number, number[]>();
    },
    [toNumberArray],
  );

  const resolveComparativeSessionBaseName = useCallback((): string | null => {
    if (!isComparativeStudyMode) {
      return null;
    }

    const phaseKey = comparativeStudyPhases
      .map((phase) => `${phase.kind}:${phase.studyCode}`)
      .join("|");
    const storageKey = `comparative-study-session:${phaseKey}`;

    if (comparativeSessionStorageKeyRef.current !== storageKey) {
      comparativeSessionStorageKeyRef.current = storageKey;
      comparativeSessionBaseRef.current = null;
    }

    if (comparativeSessionBaseRef.current) {
      return comparativeSessionBaseRef.current;
    }

    let baseName: string | null = null;
    try {
      baseName = window.sessionStorage.getItem(storageKey);
    } catch {
      baseName = null;
    }

    if (!baseName) {
      const timestamp = new Date()
        .toISOString()
        .replace(/[^0-9]/g, "")
        .slice(0, 14);
      const seed = comparativeStudyPhases[0]?.studyCode || "session";
      const safeSeed = seed.replace(/[^a-zA-Z0-9_-]/g, "-");
      baseName = `${safeSeed}_${timestamp}`;
      try {
        window.sessionStorage.setItem(storageKey, baseName);
      } catch {
        // Ignore storage errors (e.g., disabled storage); keep in-memory fallback below.
      }
    }

    comparativeSessionBaseRef.current = baseName;
    return baseName;
  }, [
    comparativeStudyPhases,
    isComparativeStudyMode,
  ]);

  const resolveSurveyParticipantId = useCallback((): string => {
    const sanitizeParticipantId = (rawValue: string | null | undefined): string => {
      if (!rawValue) {
        return "";
      }
      const cleaned = rawValue
        .trim()
        .replace(/[^A-Za-z0-9._-]/g, "_")
        .replace(/^[^A-Za-z0-9]+/, "");
      return cleaned.slice(0, 128);
    };

    const url = new URL(window.location.href);
    const crowdParticipantIdKeys = [
      "participant_id",
      "PROLIFIC_PID",
      "prolific_pid",
      "WORKER_ID",
      "worker_id",
      "mturk_worker_id",
    ];

    for (const key of crowdParticipantIdKeys) {
      const candidate = sanitizeParticipantId(url.searchParams.get(key));
      if (candidate) {
        return candidate;
      }
    }

    const sessionCandidate = sanitizeParticipantId(
      resolveComparativeSessionBaseName() ||
        (state.sessionId !== "-" ? state.sessionId : state.studyCode),
    );
    if (sessionCandidate) {
      return sessionCandidate;
    }

    const fallbackStorageKey = "rlhfblender-survey-participant-id";
    try {
      const existingFallback = sanitizeParticipantId(
        window.sessionStorage.getItem(fallbackStorageKey),
      );
      if (existingFallback) {
        return existingFallback;
      }
    } catch {
      // Ignore storage access errors and generate a fresh fallback ID below.
    }

    const timestamp = new Date()
      .toISOString()
      .replace(/[^0-9]/g, "")
      .slice(0, 14);
    const generatedFallback = `participant_${timestamp || "session"}`;
    try {
      window.sessionStorage.setItem(fallbackStorageKey, generatedFallback);
    } catch {
      // Ignore storage write errors.
    }
    return generatedFallback;
  }, [
    resolveComparativeSessionBaseName,
    state.sessionId,
    state.studyCode,
  ]);

  const getProjectionUncertaintyByEpisode = useCallback(
    async (episodeRef: ReturnType<typeof EpisodeFromID>) => {
      const cacheKey = `${episodeRef.benchmark_id}_${episodeRef.checkpoint_step}_${episodeRef.start_id ?? 0}`;
      const cached = projectionUncertaintyCacheRef.current.get(cacheKey);
      if (cached) {
        return cached;
      }

      const pending = projectionUncertaintyPendingRef.current.get(cacheKey);
      if (pending) {
        return pending;
      }

      const requestPromise = (async () => {
        const byEpisode = await getProjectionSeriesByEpisode(
          episodeRef,
          "original_uncertainties",
        );
        projectionUncertaintyCacheRef.current.set(cacheKey, byEpisode);
        return byEpisode;
      })()
        .catch((error) => {
          const emptyResult = new Map<number, number[]>();
          projectionUncertaintyCacheRef.current.set(cacheKey, emptyResult);

          if (!(axios.isAxiosError(error) && error.response?.status === 404)) {
            console.error(
              `Error loading projection uncertainty fallback for ${cacheKey}:`,
              error,
            );
          }

          return emptyResult;
        })
        .finally(() => {
          projectionUncertaintyPendingRef.current.delete(cacheKey);
        });

      projectionUncertaintyPendingRef.current.set(cacheKey, requestPromise);
      return requestPromise;
    },
    [getProjectionSeriesByEpisode],
  );

  const getProjectionRewardByEpisode = useCallback(
    async (episodeRef: ReturnType<typeof EpisodeFromID>) => {
      const cacheKey = `${episodeRef.benchmark_id}_${episodeRef.checkpoint_step}_${episodeRef.start_id ?? 0}`;
      const cached = projectionRewardCacheRef.current.get(cacheKey);
      if (cached) {
        return cached;
      }

      const pending = projectionRewardPendingRef.current.get(cacheKey);
      if (pending) {
        return pending;
      }

      const requestPromise = (async () => {
        const byEpisode = await getProjectionSeriesByEpisode(
          episodeRef,
          "original_predictions",
        );
        projectionRewardCacheRef.current.set(cacheKey, byEpisode);
        return byEpisode;
      })()
        .catch((error) => {
          const emptyResult = new Map<number, number[]>();
          projectionRewardCacheRef.current.set(cacheKey, emptyResult);

          if (!(axios.isAxiosError(error) && error.response?.status === 404)) {
            console.error(
              `Error loading projection reward fallback for ${cacheKey}:`,
              error,
            );
          }

          return emptyResult;
        })
        .finally(() => {
          projectionRewardPendingRef.current.delete(cacheKey);
        });

      projectionRewardPendingRef.current.set(cacheKey, requestPromise);
      return requestPromise;
    },
    [getProjectionSeriesByEpisode],
  );

  const getProjectionClusterCount = useCallback(
    async (
      benchmarkId: number,
      checkpointStep: number,
      maxEpisodeCount: number,
    ): Promise<number> => {
      const safeEpisodeLimit = Math.max(1, Math.floor(maxEpisodeCount));
      const cacheKey = `${benchmarkId}_${checkpointStep}_${safeEpisodeLimit}`;
      const cached = projectionClusterCountCacheRef.current.get(cacheKey);
      if (cached !== undefined) {
        return cached;
      }

      const pending = projectionClusterCountPendingRef.current.get(cacheKey);
      if (pending) {
        return pending;
      }

      const requestPromise = postCached(
        "/projection/generate_projection",
        null,
        {
          timeout: 15_000,
          params: {
            benchmark_id: benchmarkId,
            checkpoint_step: checkpointStep,
            projection_method: "PCA",
            sequence_length: 1,
          },
        },
      )
        .then((response) => {
          const payload = response.data as {
            labels?: unknown[];
            episode_indices?: unknown[];
          };
          const labels = Array.isArray(payload.labels) ? payload.labels : [];
          const episodeIndices = Array.isArray(payload.episode_indices)
            ? payload.episode_indices
            : [];

          const uniqueLabels = new Set<string>();
          if (labels.length > 0 && episodeIndices.length === labels.length) {
            for (let i = 0; i < labels.length; i += 1) {
              const episodeIndex = Number(episodeIndices[i]);
              if (!Number.isFinite(episodeIndex)) {
                continue;
              }
              if (episodeIndex < 0 || episodeIndex >= safeEpisodeLimit) {
                continue;
              }
              const labelEntry = labels[i];
              const labelValue = Array.isArray(labelEntry)
                ? labelEntry[0]
                : labelEntry;
              uniqueLabels.add(String(labelValue));
            }
          } else {
            for (const labelEntry of labels) {
              const labelValue = Array.isArray(labelEntry)
                ? labelEntry[0]
                : labelEntry;
              uniqueLabels.add(String(labelValue));
            }
          }

          const count = uniqueLabels.size;
          projectionClusterCountCacheRef.current.set(cacheKey, count);
          return count;
        })
        .catch((error) => {
          console.warn(
            `Could not determine projection cluster count for ${cacheKey}, falling back to episode count.`,
            error,
          );
          projectionClusterCountCacheRef.current.set(cacheKey, 0);
          return 0;
        })
        .finally(() => {
          projectionClusterCountPendingRef.current.delete(cacheKey);
        });

      projectionClusterCountPendingRef.current.set(cacheKey, requestPromise);
      return requestPromise;
    },
    [],
  );

  const buildComparativeStudyFromUrl = useCallback((url: URL) => {
    const getParamValue = (keys: string[]): string => {
      for (const key of keys) {
        const value = url.searchParams.get(key)?.trim();
        if (value) {
          return value;
        }
      }
      return "";
    };

    const baselineCode = getParamValue([
      "study_baseline",
      "baseline_study",
      "study_baseline_code",
    ]);
    const mixedCode = getParamValue([
      "study_mixed",
      "mixed_study",
      "study_alternating",
    ]);
    const activeLearningCode = getParamValue([
      "study_active",
      "active_study",
      "study_active_learning",
    ]);

    if (!baselineCode || !mixedCode || !activeLearningCode) {
      return null;
    }

    const sharedSelectionMode = getParamValue([
      "selection_mode",
      "sampling_mode",
    ]);
    const baselineSelectionRaw =
      getParamValue(["baseline_selection_mode", "baseline_sampling_mode"]) ||
      sharedSelectionMode;
    const mixedSelectionRaw =
      getParamValue(["mixed_selection_mode", "mixed_sampling_mode"]) ||
      sharedSelectionMode;

    const basePhases: ComparativeStudyPhase[] = [
      {
        kind: "baseline",
        label: "Preference-Only Baseline",
        description:
          "Baseline interface with pairwise-preference feedback only.",
        studyCode: baselineCode,
        appMode: "study",
      },
      {
        kind: "mixed",
        label: "Mixed Feedback (Alternating)",
        description: "A sequence of five alternating feedback types.",
        studyCode: mixedCode,
        appMode: "study",
      },
      {
        kind: "active-learning",
        label: "Visual Interactive Feedback Generation",
        description:
          "Visual interface with active sample selection and multiple feedback types.",
        studyCode: activeLearningCode,
        appMode: "study-active-learning",
      },
    ];

    const storageKey = `comparative-study-order:${baselineCode}:${mixedCode}:${activeLearningCode}`;
    let orderedPhases = basePhases;

    try {
      const savedOrderRaw = window.sessionStorage.getItem(storageKey);
      if (savedOrderRaw) {
        const parsedOrder = JSON.parse(savedOrderRaw) as ComparativePhaseKind[];
        const phasesByKind = new Map(
          basePhases.map((phase) => [phase.kind, phase] as const),
        );
        const restoredPhases = parsedOrder
          .map((kind) => phasesByKind.get(kind))
          .filter((phase): phase is ComparativeStudyPhase => Boolean(phase));
        if (restoredPhases.length === basePhases.length) {
          orderedPhases = restoredPhases;
        }
      } else {
        orderedPhases = shuffleArray(basePhases, Math.random);
        window.sessionStorage.setItem(
          storageKey,
          JSON.stringify(orderedPhases.map((phase) => phase.kind)),
        );
      }
    } catch (error) {
      console.warn(
        "Could not persist randomized comparative study order:",
        error,
      );
      orderedPhases = shuffleArray(basePhases, Math.random);
    }

    return {
      orderedPhases,
      baselineSelectionMode: normalizeSelectionMode(baselineSelectionRaw),
      mixedSelectionMode: normalizeSelectionMode(mixedSelectionRaw),
    };
  }, []);

  useEffect(() => {
    if (hasInitializedRef.current) {
      return;
    }
    hasInitializedRef.current = true;

    const initializeData = () => {
      const url = new URL(window.location.href);
      const comparativeStudy = buildComparativeStudyFromUrl(url);
      const requestedCompletionCode =
        url.searchParams.get("completion_code") ||
        url.searchParams.get("prolific_code") ||
        url.searchParams.get("mturk_code");
      setCompletionCode(
        requestedCompletionCode?.trim().slice(0, 128) ||
          DEFAULT_COMPLETION_CODE,
      );

      if (comparativeStudy) {
        setComparativeStudyPhases(comparativeStudy.orderedPhases);
        setBaselineSelectionMode(comparativeStudy.baselineSelectionMode);
        setMixedSelectionMode(comparativeStudy.mixedSelectionMode);
        setCurrentComparativePhaseIndex(-1);
        setNextComparativePhaseIndex(0);
        setComparativeStudyStage(null);
        setPhaseTransitionError(null);
        setPhaseTransitionModalOpen(false);
        dispatch({ type: "SET_START_MODAL_OPEN", payload: true });
        dispatch({ type: "SET_APP_MODE", payload: "study" });
      } else {
        const study_mode = url.searchParams.get("study_mode") || "";
        const study_code = url.searchParams.get("study") || "";
        if (study_mode === "active-learning") {
          configDispatch({
            type: "SET_ACTIVE_UI_CONFIG",
            payload: activeLearningUIConfig,
          });
          if (study_code !== "") {
            dispatch({ type: "SET_STUDY_CODE", payload: study_code });
            dispatch({
              type: "SET_APP_MODE",
              payload: "study-active-learning",
            });
          } else {
            dispatch({ type: "SET_APP_MODE", payload: "active-learning" });
          }
          //dispatch({ type: "TOGGLE_STATUS_BAR" });
        } else {
          if (study_code !== "") {
            dispatch({ type: "SET_STUDY_CODE", payload: study_code });
            dispatch({ type: "SET_APP_MODE", payload: "study" });
          } else {
            dispatch({ type: "SET_APP_MODE", payload: "configure" });
            dispatch({ type: "TOGGLE_STATUS_BAR" });
          }
        }
      }

      // Fetch Projects, Experiments, UI Configs, Backend Configs
      axios.get("/get_all?model_name=project").then((res) => {
        dispatch({ type: "SET_PROJECTS", payload: res.data });
      });

      axios.get("/get_all?model_name=experiment").then((res) => {
        dispatch({ type: "SET_EXPERIMENTS", payload: res.data });
      });

      axios.get("/ui_configs").then((res) => {
        configDispatch({ type: "SET_ALL_UI_CONFIGS", payload: res.data });
      });

      axios.get("/backend_configs").then((res) => {
        configDispatch({ type: "SET_ALL_BACKEND_CONFIGS", payload: res.data });
      });
    };

    initializeData();
  }, [buildComparativeStudyFromUrl, configDispatch, dispatch]);

  const handleToggleStatusBar = () => {
    dispatch({ type: "TOGGLE_STATUS_BAR" });
  };

  const closeUIConfigModal = (config: UIConfig | null) => {
    if (config) {
      // Set config ID to a random placeholder ID (will be updated on the backend)
      config.id = "ui" + Date.now().toString();
      // update the list of UI configs and set the active config
      configDispatch({
        type: "SET_ALL_UI_CONFIGS",
        payload: [...configState.allUIConfigs, config],
      });
      axios.post("/save_ui_config", config).then(() => {
        console.log("Config saved for study");
      });
    }
    dispatch({ type: "SET_UI_CONFIG_MODAL_OPEN", payload: false });
  };

  const closeBackendConfigModal = (config: BackendConfig | null) => {
    if (config) {
      // Set config ID to the next available ID
      config.id = "backend" + Date.now().toString();
      // update the list of Backend configs
      configDispatch({
        type: "SET_ALL_BACKEND_CONFIGS",
        payload: [...configState.allBackendConfigs, config],
      });
      // Save the config to the backend
      axios.post("/save_backend_config", config).then(() => {
        console.log("Config saved for backend");
      });
    }
    dispatch({ type: "SET_BACKEND_CONFIG_MODAL_OPEN", payload: false });
  };

  // Moved Getter Functions — keep ref-backed caches + in-flight deduplication so callback
  // identities stay stable across renders and never cancel consumer prefetch / hover effects.
  // Merge state caches into refs rather than overwriting so synchronous ref writes are never
  // clobbered by renders that occur before asyncDispatch's requestAnimationFrame settles.
  const videoURLCacheRef = useRef<Record<string, string>>({});
  Object.assign(videoURLCacheRef.current, state.videoURLCache);
  const videoURLInFlightRef = useRef<Map<string, Promise<string | undefined>>>(
    new Map(),
  );

  const thumbnailURLCacheRef = useRef<Record<string, string>>({});
  Object.assign(thumbnailURLCacheRef.current, state.thumbnailURLCache);
  const thumbnailURLInFlightRef = useRef<
    Map<string, Promise<string | undefined>>
  >(new Map());
  const episodesChronologicallyRef = useRef<Episode[]>(
    state.episodeIDsChronologically,
  );
  episodesChronologicallyRef.current = state.episodeIDsChronologically;

  const getVideoURL = useCallback(
    async (episodeId: string) => {
      const cached = videoURLCacheRef.current[episodeId];
      if (cached) {
        return cached;
      }
      const existingPromise = videoURLInFlightRef.current.get(episodeId);
      if (existingPromise) {
        return existingPromise;
      }
      const epParams = EpisodeFromID(episodeId);
      if (isTextTrajectoryEnvironment(epParams.env_name)) {
        return undefined;
      }
      const requestPromise = (async () => {
        try {
          const response = await axios.get("data/get_video", {
            params: epParams,
            responseType: "blob",
          });
          const url = URL.createObjectURL(response.data);
          videoURLCacheRef.current = {
            ...videoURLCacheRef.current,
            [episodeId]: url,
          };
          void dispatch({
            type: "SET_VIDEO_URL_CACHE",
            payload: { [episodeId]: url },
          });
          return url;
        } catch (error) {
          console.error("Error fetching video URL:", error);
          return undefined;
        } finally {
          videoURLInFlightRef.current.delete(episodeId);
        }
      })();
      videoURLInFlightRef.current.set(episodeId, requestPromise);
      return requestPromise;
    },
    [dispatch],
  );

  const getThumbnailURL = useCallback(
    async (episodeId: string) => {
      const cached = thumbnailURLCacheRef.current[episodeId];
      if (cached) {
        return cached;
      }
      const existingPromise = thumbnailURLInFlightRef.current.get(episodeId);
      if (existingPromise) {
        return existingPromise;
      }
      const epParams = EpisodeFromID(episodeId);
      if (isTextTrajectoryEnvironment(epParams.env_name)) {
        return undefined;
      }
      const requestPromise = (async () => {
        try {
          const response = await axios.get("data/get_thumbnail", {
            params: epParams,
            responseType: "blob",
          });
          const url = URL.createObjectURL(response.data);
          thumbnailURLCacheRef.current = {
            ...thumbnailURLCacheRef.current,
            [episodeId]: url,
          };
          void dispatch({
            type: "SET_THUMBNAIL_URL_CACHE",
            payload: { [episodeId]: url },
          });
          return url;
        } catch (error) {
          console.error("Error fetching thumbnail URL:", error);
          return undefined;
        } finally {
          thumbnailURLInFlightRef.current.delete(episodeId);
        }
      })();
      thumbnailURLInFlightRef.current.set(episodeId, requestPromise);
      return requestPromise;
    },
    [dispatch],
  );

  const getRewards = useCallback(
    async (episodeId: string) => {
      if (state.rewardsCache[episodeId]) {
        return state.rewardsCache[episodeId];
      }

      try {
        const episodeRef = EpisodeFromID(episodeId);
        const byEpisode = await getProjectionRewardByEpisode(episodeRef);
        const predictedRewards = byEpisode.get(episodeRef.episode_num);

        if (predictedRewards && predictedRewards.length > 0) {
          dispatch({
            type: "SET_REWARDS_CACHE",
            payload: { [episodeId]: predictedRewards },
          });
          return predictedRewards;
        }
      } catch (error) {
        console.warn(
          "Projection reward fetch failed, falling back to file rewards:",
          error,
        );
      }

      try {
        const response = await axios.get("data/get_rewards", {
          params: EpisodeFromID(episodeId),
        });
        const rewards = toNumberArray(response.data).filter((v) =>
          Number.isFinite(v),
        );
        dispatch({
          type: "SET_REWARDS_CACHE",
          payload: { [episodeId]: rewards },
        });
        return rewards;
      } catch (error) {
        console.error("Error fetching rewards:", error);
      }
      return undefined;
    },
    [state.rewardsCache, dispatch, getProjectionRewardByEpisode, toNumberArray],
  );

  const getUncertainty = useCallback(
    async (episodeId: string) => {
      if (state.uncertaintyCache[episodeId]) {
        return state.uncertaintyCache[episodeId];
      }

      try {
        const episodeRef = EpisodeFromID(episodeId);
        const byEpisode = await getProjectionUncertaintyByEpisode(episodeRef);
        const predictedUncertainty = byEpisode.get(episodeRef.episode_num);

        if (predictedUncertainty && predictedUncertainty.length > 0) {
          dispatch({
            type: "SET_UNCERTAINTY_CACHE",
            payload: { [episodeId]: predictedUncertainty },
          });
          return predictedUncertainty;
        }
      } catch (error) {
        console.warn(
          "Projection uncertainty fetch failed, falling back to file uncertainty:",
          error,
        );
      }

      try {
        const response = await axios.get("data/get_uncertainty", {
          params: EpisodeFromID(episodeId),
        });
        const uncertainty = toNumberArray(response.data).filter((v) =>
          Number.isFinite(v),
        );
        if (uncertainty.length === 0) {
          throw new Error(
            "Empty uncertainty payload from /data/get_uncertainty",
          );
        }
        dispatch({
          type: "SET_UNCERTAINTY_CACHE",
          payload: { [episodeId]: uncertainty },
        });
        return uncertainty;
      } catch (error) {
        console.error("Error fetching uncertainty:", error);
      }
      return undefined;
    },
    [
      state.uncertaintyCache,
      dispatch,
      toNumberArray,
      getProjectionUncertaintyByEpisode,
    ],
  );

  const getterContextValue = useMemo(
    () => ({
      getVideoURL,
      getThumbnailURL,
      getRewards,
      getUncertainty,
    }),
    [getVideoURL, getThumbnailURL, getRewards, getUncertainty],
  );

  // Fetch action labels
  const getActionLabels = useCallback(
    async (envId: string) => {
      try {
        const response = await axios.post("/data/get_action_label_urls", {
          envId,
        });
        dispatch({ type: "SET_ACTION_LABELS", payload: response.data });
      } catch (error) {
        console.error("Error fetching action labels:", error);
      }
    },
    [dispatch],
  );

  const generateUiConfigSequence = useCallback(
    async (episodes: any[]) => {
      const selectedUiConfigs =
        configState.activeBackendConfig.selectedUiConfigs;
      const selectedUiConfigIdsKey = selectedUiConfigs
        .map((config) => config.id)
        .join(",");
      let uiConfigSequence: SequenceElement[] = [];
      const fallbackUiConfig = configState.activeUIConfig;
      let resolvedAllUiConfigs = configState.allUIConfigs;
      const episodeCount = Math.max(episodes.length || 0, 1);
      const sampledEpisodeCount = state.app_mode === "configure"
        ? episodeCount
        : Math.min(episodeCount, DEFAULT_MAX_SAMPLED_EPISODES);
      const mode =
        selectedUiConfigs.length === 0
          ? "sequential"
          : configState.activeBackendConfig.uiConfigMode;
      let relevantUiConfigs: UIConfig[] = [];
      const activeComparativePhaseKind =
        currentComparativePhaseKind !== "none"
          ? currentComparativePhaseKind
          : null;
      const episodeSeedKey = episodes
        .slice(0, sampledEpisodeCount)
        .map((episode, index) => {
          if (typeof episode === "string" || typeof episode === "number") {
            return String(episode);
          }
          if (episode && typeof episode === "object") {
            const candidate = episode as {
              id?: string | number;
              episode_id?: string | number;
            };
            if (candidate.episode_id !== undefined) {
              return String(candidate.episode_id);
            }
            if (candidate.id !== undefined) {
              return String(candidate.id);
            }
          }
          return String(index);
        })
        .join("|");
      const sequenceSeed = [
        String(state.selectedExperiment.id),
        String(state.selectedCheckpoint),
        currentComparativePhaseKind,
        configState.activeBackendConfig.id || "no-backend-id",
        configState.activeBackendConfig.uiConfigMode || "no-ui-mode",
        selectedUiConfigIdsKey || "no-selected-ui",
        baselineSelectionMode,
        mixedSelectionMode,
        String(sampledEpisodeCount),
        episodeSeedKey || "no-episodes",
      ].join("::");
      const seededRandom = createSeededRandom(sequenceSeed);

      if (selectedUiConfigs.length > 0) {
        const selectedUiConfigIds = selectedUiConfigs.map(
          (config) => config.id,
        );
        const hasAllSelectedUiConfigs =
          selectedUiConfigIds.length === 0 ||
          selectedUiConfigIds.every((id) =>
            resolvedAllUiConfigs.some((config) => config.id === id),
          );

        if (!hasAllSelectedUiConfigs) {
          try {
            const uiConfigsResponse = await axios.get("/ui_configs");
            const fetchedUiConfigs = Array.isArray(uiConfigsResponse.data)
              ? uiConfigsResponse.data
              : [];
            if (fetchedUiConfigs.length > 0) {
              resolvedAllUiConfigs = fetchedUiConfigs;
              configDispatch({
                type: "SET_ALL_UI_CONFIGS",
                payload: fetchedUiConfigs,
              });
            }
          } catch (error) {
            console.warn(
              "Could not refresh UI configs before sequence generation:",
              error,
            );
          }
        }
      }

      if (selectedUiConfigs.length === 0) {
        const relevantUiConfigsFromList = resolvedAllUiConfigs.filter(
          (c) => c.id === configState.activeUIConfig.id,
        );
        relevantUiConfigs =
          relevantUiConfigsFromList.length > 0
            ? relevantUiConfigsFromList
            : [fallbackUiConfig];
      } else {
        const relevantUiConfigsFromList = resolvedAllUiConfigs.filter((c) =>
          selectedUiConfigs.map((c) => c.id).includes(c.id),
        );
        relevantUiConfigs =
          relevantUiConfigsFromList.length > 0
            ? relevantUiConfigsFromList
            : [fallbackUiConfig];
      }

      const liveKey = `${state.studyCode}|${currentComparativePhaseIndex}`;
      const liveIteration =
        liveFeedbackSessionRef.current &&
        liveFeedbackSessionRef.current.key === liveKey
          ? liveFeedbackSessionRef.current.iteration
          : 0;
      const isLiveExperimentPhase =
        String(state.selectedExperiment?.path ?? "").startsWith(
          "dynamic_rlhf_models/",
        ) && (parseCheckpoint(state.selectedCheckpoint) ?? 0) >= 1;
      const checkpointIndex = (
        state.selectedExperiment?.checkpoint_list ?? []
      ).findIndex((c) => String(c) === String(state.selectedCheckpoint));
      const isInitialPhase =
        liveIteration === 0 &&
        !isLiveExperimentPhase &&
        checkpointIndex <= 0;

      const fbModelConfig = getLiveTrainingConfig(
        configState.activeBackendConfig,
      );
      const configuredPhase1 = Number(
        fbModelConfig.phase1_comparisons ?? fbModelConfig.initial_comparisons,
      );
      const configuredSubsequent = Number(
        fbModelConfig.subsequent_comparisons ??
          fbModelConfig.comparisons_per_phase,
      );
      const phase1Comparisons =
        Number.isFinite(configuredPhase1) && configuredPhase1 > 0
          ? Math.floor(configuredPhase1)
          : DEFAULT_PHASE1_COMPARISONS;
      const subsequentComparisons =
        Number.isFinite(configuredSubsequent) && configuredSubsequent > 0
          ? Math.floor(configuredSubsequent)
          : DEFAULT_SUBSEQUENT_COMPARISONS;
      const targetPairwiseComparisons = isInitialPhase
        ? phase1Comparisons
        : subsequentComparisons;

      const isSinglePairwiseConfig =
        relevantUiConfigs.length === 1 &&
        parseBatchSize(relevantUiConfigs[0]) === 2 &&
        Boolean(
          relevantUiConfigs[0].feedbackComponents?.ranking ||
            relevantUiConfigs[0].feedbackComponents?.comparison,
        );

      if (
        (activeComparativePhaseKind === "baseline" &&
          relevantUiConfigs.length === 1) ||
        (activeComparativePhaseKind === null && isSinglePairwiseConfig)
      ) {
        uiConfigSequence = buildDeterministicSequenceForSingleConfig(
          relevantUiConfigs[0],
          sampledEpisodeCount,
          targetPairwiseComparisons,
          baselineSelectionMode,
          seededRandom,
          episodes.slice(0, sampledEpisodeCount),
        );
        await configDispatch({
          type: "SET_UI_CONFIG_SEQUENCE",
          payload: uiConfigSequence,
        });
        return;
      }

      if (
        activeComparativePhaseKind === "mixed" &&
        relevantUiConfigs.length > 0
      ) {
        const fixedCountByConfig = new Map<string, number>();
        for (const uiConfig of relevantUiConfigs) {
          const batchSize = parseBatchSize(uiConfig);
          fixedCountByConfig.set(uiConfig.id, Math.max(1, batchSize) * 2);
        }
        uiConfigSequence = buildConfigSequenceWithElementCounts(
          relevantUiConfigs,
          fixedCountByConfig,
          mode,
          sampledEpisodeCount,
          mixedSelectionMode,
          seededRandom,
          episodes.slice(0, sampledEpisodeCount),
        );
        await configDispatch({
          type: "SET_UI_CONFIG_SEQUENCE",
          payload: uiConfigSequence,
        });
        return;
      }

      const elementCountByConfigId = new Map<string, number>();
      await Promise.all(
        relevantUiConfigs.map(async (uiConfig) => {
          let elementCount = episodeCount;
          // The interactive default UI must be usable while optional clusters
          // load in the episode panel. Study sequences still use cluster counts.
          if (state.app_mode !== "configure" && uiConfig.feedbackComponents.clusterRating) {
            const checkpointStep = parseCheckpoint(state.selectedCheckpoint);
            if (
              checkpointStep !== null &&
              Number.isFinite(state.selectedExperiment.id) &&
              state.selectedExperiment.id !== -1
            ) {
              const clusterCount = await getProjectionClusterCount(
                state.selectedExperiment.id,
                checkpointStep,
                episodeCount,
              );
              if (clusterCount > 0) {
                elementCount = Math.min(clusterCount, sampledEpisodeCount);
              }
            }
          }
          elementCountByConfigId.set(uiConfig.id, Math.max(1, elementCount));
        }),
      );

      uiConfigSequence = buildConfigSequenceWithElementCounts(
        relevantUiConfigs,
        elementCountByConfigId,
        mode,
        sampledEpisodeCount,
        "first",
        seededRandom,
        episodes.slice(0, sampledEpisodeCount),
      );

      await configDispatch({
        type: "SET_UI_CONFIG_SEQUENCE",
        payload: uiConfigSequence,
      });
    },
    [
      configState.activeBackendConfig.selectedUiConfigs,
      configState.activeBackendConfig.id,
      configState.allUIConfigs,
      configState.activeUIConfig,
      configState.activeBackendConfig.uiConfigMode,
      getProjectionClusterCount,
      isComparativeStudyMode,
      currentComparativePhaseIndex,
      comparativeStudyPhases,
      currentComparativePhaseKind,
      baselineSelectionMode,
      mixedSelectionMode,
      configDispatch,
      state.selectedCheckpoint,
      state.selectedExperiment.id,
      state.selectedExperiment.path,
      state.selectedExperiment.checkpoint_list,
      state.studyCode,
      configState.activeBackendConfig.feedbackModelConfig,
      state.app_mode,
    ],
  );

  const getEpisodeIDsChronologically = useCallback(
    async (sessionIdOverride?: string, experimentIdOverride?: number) => {
      try {
        // Fetch episodes for this session/experiment
        const response = await axios.get("/data/get_all_episodes", {
          params: {
            session_id: sessionIdOverride ?? (state.sessionId !== "-" ? state.sessionId : undefined),
            experiment_id:
              experimentIdOverride ??
              (state.selectedExperiment.id !== -1 ? state.selectedExperiment.id : undefined),
          },
        });
        const episodes: Episode[] = Array.isArray(response.data)
          ? response.data
          : [];

        // Update state with the fetched episodes
        await Promise.all([
          dispatch({
            type: "SET_EPISODE_IDS_CHRONOLOGICALLY",
            payload: episodes,
          }),
          dispatch({ type: "SET_CURRENT_STEP", payload: 0 }),
        ]);

        return episodes;
      } catch (error) {
        console.error("Error fetching episodes:", error);
        throw error; // Re-throw the error so the caller can handle it
      }
    },
    [dispatch, state.selectedExperiment.id, state.sessionId],
  );

  const resetSampler = useCallback(async (force?: boolean) => {
    const forceReload = force === true;
    const checkpointValue = parseCheckpoint(state.selectedCheckpoint);
    if (state.selectedExperiment.id === -1 || checkpointValue === null) {
      return;
    }

    const requestedResetParams: ResetParams = {
      experimentId: state.selectedExperiment.id,
      checkpoint: checkpointValue,
      setupSignature: currentSetupSignature,
    };

    if (
      !forceReload &&
      (areResetParamsEqual(lastResetParamsRef.current, requestedResetParams) ||
        areResetParamsEqual(pendingResetParamsRef.current, requestedResetParams))
    ) {
      return;
    }

    if (resetInFlightRef.current) {
      await resetInFlightRef.current;
      if (
        !forceReload &&
        (areResetParamsEqual(lastResetParamsRef.current, requestedResetParams) ||
          areResetParamsEqual(pendingResetParamsRef.current, requestedResetParams))
      ) {
        return;
      }
    }

    // First reset the FeedbackInterface initialization if reset function exists
    if (state.feedbackInterfaceReset) {
      state.feedbackInterfaceReset();
    }

    pendingResetParamsRef.current = requestedResetParams;
    configDispatch({ type: "SET_UI_CONFIG_SEQUENCE", payload: [] });
    dispatch({ type: "SET_RANKEABLE_EPISODE_IDS", payload: [] });
    let runPromise: Promise<void> | null = null;
    runPromise = (async () => {
      try {
        clearCachedPostRequests();
        projectionClusterCountCacheRef.current.clear();
        projectionClusterCountPendingRef.current.clear();
        projectionRewardCacheRef.current.clear();
        projectionRewardPendingRef.current.clear();
        projectionUncertaintyCacheRef.current.clear();
        projectionUncertaintyPendingRef.current.clear();

        const params = new URLSearchParams({
          experiment_id: String(state.selectedExperiment.id),
          sampling_strategy: configState.activeBackendConfig.samplingStrategy,
        });

        const comparativeSessionBase = resolveComparativeSessionBaseName();
        if (comparativeSessionBase && currentComparativePhaseIndex >= 0) {
          params.set("session_name", comparativeSessionBase);
          params.set("phase", String(currentComparativePhaseIndex + 1));
        }

        const resetResponse = await axios.post(
          `/data/reset_sampler?${params.toString()}`,
        );

        await dispatch({
          type: "SET_SESSION_ID",
          payload: resetResponse.data.session_id,
        });
        await dispatch({ type: "CLEAR_SCHEDULED_FEEDBACK" });
        if (forceReload) {
          await dispatch({ type: "TRIGGER_DATA_RELOAD" });
        }

        // Log reset as meta feedback
        const resetFeedback: Feedback = {
          experiment_id: state.selectedExperiment.id,
          session_id: resetResponse.data.session_id,
          feedback_type: FeedbackType.Meta,
          granularity: "entire",
          timestamp: Date.now(),
          targets: [],
          meta_action: "reset",
        };
        axios.post("/data/give_feedback", [resetFeedback]);

        // Get episodes first and store the result
        const episodes = await getEpisodeIDsChronologically(
          resetResponse.data.session_id,
          state.selectedExperiment.id,
        );
        const checkpointEpisodes = limitEpisodesForCheckpoint(episodes, checkpointValue);

        // Generate UI config sequence with the fetched episodes
        await generateUiConfigSequence(
          checkpointEpisodes.length > 0 ? checkpointEpisodes : episodes,
        );

        // Fetch action labels
        await getActionLabels(resetResponse.data.environment_id);

        lastResetParamsRef.current = requestedResetParams;
      } catch (error) {
        console.error("Error in resetSampler:", error);
      } finally {
        if (
          areResetParamsEqual(
            pendingResetParamsRef.current,
            requestedResetParams,
          )
        ) {
          pendingResetParamsRef.current = null;
        }
      }
    })().finally(() => {
      if (resetInFlightRef.current === runPromise) {
        resetInFlightRef.current = null;
      }
    });

    resetInFlightRef.current = runPromise;
    await runPromise;
  }, [
    state.selectedExperiment.id,
    state.selectedCheckpoint,
    state.feedbackInterfaceReset,
    configState.activeBackendConfig.samplingStrategy,
    configDispatch,
    dispatch,
    generateUiConfigSequence,
    getEpisodeIDsChronologically,
    getActionLabels,
    currentSetupSignature,
    currentComparativePhaseIndex,
    resolveComparativeSessionBaseName,
  ]);

  const stepSampler = async () => {
    // Step sampler with current sessionID, but we set new episode data and clear feedback
    // submit step feedback
    const checkpointValue = parseCheckpoint(state.selectedCheckpoint);
    if (state.selectedExperiment.id === -1 || checkpointValue === null) {
      return;
    }

    if (state.feedbackInterfaceReset) {
      state.feedbackInterfaceReset();
    }

    try {
      clearCachedPostRequests();
      projectionClusterCountCacheRef.current.clear();
      projectionClusterCountPendingRef.current.clear();
      projectionRewardCacheRef.current.clear();
      projectionRewardPendingRef.current.clear();
      projectionUncertaintyCacheRef.current.clear();
      projectionUncertaintyPendingRef.current.clear();

      const stepResponse = await axios.post(
        "/data/step_sampler?session_id=" +
          state.sessionId +
          "&experiment_id=" +
          state.selectedExperiment.id,
      );

      // Log step as meta feedback
      const stepFeedback: Feedback = {
        experiment_id: state.selectedExperiment.id,
        session_id: state.sessionId,
        feedback_type: FeedbackType.Meta,
        granularity: "entire",
        timestamp: Date.now(),
        targets: [],
        meta_action: "step",
      };
      axios.post("/data/give_feedback", [stepFeedback]);

      // Get episodes first and store the result
      const episodes = await getEpisodeIDsChronologically();
      const checkpointEpisodes = limitEpisodesForCheckpoint(episodes, checkpointValue);

      // Generate UI config sequence with the fetched episodes
      await generateUiConfigSequence(
        checkpointEpisodes.length > 0 ? checkpointEpisodes : episodes,
      );

      // Fetch action labels
      //await getActionLabels(stepResponse.data.environment_id);
    } catch (error) {
      console.error("Error in stepSampler:", error);
    }
  };

  useEffect(() => {
    if (isApplyingSetupRef.current) {
      return;
    }

    const experimentId = state.selectedExperiment?.id ?? -1;
    const checkpointValue = parseCheckpoint(state.selectedCheckpoint);
    if (experimentId === -1 || checkpointValue === null) {
      lastResetParamsRef.current = null;
      return;
    }


    const requestedResetParams: ResetParams = {
      experimentId,
      checkpoint: checkpointValue,
      setupSignature: currentSetupSignature,
    };
    const last = lastResetParamsRef.current;
    const pending = pendingResetParamsRef.current;
    if (
      areResetParamsEqual(last, requestedResetParams) ||
      areResetParamsEqual(pending, requestedResetParams)
    ) {
      return;
    }

    void resetSampler();
  }, [
    state.selectedExperiment.id,
    state.selectedCheckpoint,
    resetSampler,
    currentSetupSignature,
  ]);

  const loadStudySetup = useCallback(
    async (studyCode: string, appMode: AppMode): Promise<LoadedSetupResult> => {
      isApplyingSetupRef.current = true;
      let loadedCheckpoint: number | null = null;
      try {
        const res = await axios.post("/load_setup", {
          study_code: studyCode,
        });
        const data = res.data as Partial<{
          project: unknown;
          experiment: unknown;
          checkpoint: number | string | null;
          ui_config: UIConfig;
          backend_config: BackendConfig;
          message: string;
        }>;

        if (data.message === "Setup not found.") {
          throw new Error(`Setup '${studyCode}' not found.`);
        }
        const parsedCheckpoint = parseCheckpoint(data.checkpoint);
        if (
          !data.project ||
          !data.experiment ||
          parsedCheckpoint === null
        ) {
          throw new Error(`Invalid setup payload for study '${studyCode}'.`);
        }

        let resolvedUiConfigs = [...configState.allUIConfigs];
        const selectedUiConfigIds =
          data.backend_config?.selectedUiConfigs?.map(
            (uiConfig) => uiConfig.id,
          ) ?? [];
        const hasAllSelectedUiConfigs =
          selectedUiConfigIds.length === 0 ||
          selectedUiConfigIds.every((id) =>
            resolvedUiConfigs.some((config) => config.id === id),
          );
        if (resolvedUiConfigs.length === 0 || !hasAllSelectedUiConfigs) {
          const uiConfigsResponse = await axios.get("/ui_configs");
          resolvedUiConfigs = uiConfigsResponse.data;
          configDispatch({
            type: "SET_ALL_UI_CONFIGS",
            payload: resolvedUiConfigs,
          });
        }

        await dispatch({ type: "SET_STUDY_CODE", payload: studyCode });
        await dispatch({
          type: "SET_SELECTED_PROJECT",
          payload: data.project,
        });
        await dispatch({
          type: "SET_SELECTED_EXPERIMENT",
          payload: data.experiment,
        });
        await dispatch({
          type: "SET_SELECTED_CHECKPOINT",
          payload: parsedCheckpoint,
        });
        loadedCheckpoint = parsedCheckpoint;
        if (data.ui_config) {
          const hasUiConfig = resolvedUiConfigs.some(
            (cfg) => cfg.id === data.ui_config?.id,
          );
          if (!hasUiConfig) {
            resolvedUiConfigs = [...resolvedUiConfigs, data.ui_config];
            configDispatch({
              type: "SET_ALL_UI_CONFIGS",
              payload: resolvedUiConfigs,
            });
          }
          await configDispatch({
            type: "SET_ACTIVE_UI_CONFIG",
            payload: data.ui_config,
          });
        }
        if (data.backend_config) {
          const hasBackendConfig = configState.allBackendConfigs.some(
            (cfg) => cfg.id === data.backend_config?.id,
          );
          if (!hasBackendConfig) {
            configDispatch({
              type: "SET_ALL_BACKEND_CONFIGS",
              payload: [...configState.allBackendConfigs, data.backend_config],
            });
          }
          await configDispatch({
            type: "SET_ACTIVE_BACKEND_CONFIG",
            payload: data.backend_config,
          });
        }

        // Switch app mode only after project/experiment/checkpoint/config are set.
        // This avoids mounting the active-learning view with a stale checkpoint.
        const resolvedAppMode: AppMode =
          !isComparativeStudyMode &&
          appMode === "study" &&
          isActiveLearningUIConfig(data.ui_config)
            ? "study-active-learning"
            : appMode;
        await dispatch({ type: "SET_APP_MODE", payload: resolvedAppMode });

        // Let setup-config reducer updates settle before triggering setup-complete reset.
        await new Promise<void>((resolve) => {
          requestAnimationFrame(() => resolve());
        });

        // Force a sampler reset even when consecutive phases share experiment/checkpoint.
        lastResetParamsRef.current = null;
        await dispatch({ type: "SET_SETUP_COMPLETE", payload: true });
        return { checkpoint: loadedCheckpoint };
      } finally {
        isApplyingSetupRef.current = false;
      }
    },
    [
      configDispatch,
      configState.allBackendConfigs,
      configState.allUIConfigs,
      dispatch,
    ],
  );

  const startComparativePhase = useCallback(
    async (
      phaseIndex: number,
      options?: { skipDemographics?: boolean },
    ) => {
      const phase = comparativeStudyPhases[phaseIndex];
      if (!phase) {
        setPhaseTransitionError("Could not find the selected phase.");
        return;
      }

      setNextComparativePhaseIndex(phaseIndex);
      setCheckpointUpdateData(null);
      setComparativeStudyStage(phaseIndex === 0 ? "intro" : "between");
      setPhaseTransitionModalOpen(true);
      setPhaseTransitionLoading(true);
      setPhaseTransitionError(null);

      const previousPhaseIndex = currentComparativePhaseIndex;
      setCurrentComparativePhaseIndex(phaseIndex);

      try {
        const loadedSetup = await loadStudySetup(
          phase.studyCode,
          phase.appMode,
        );
        if (loadedSetup.checkpoint !== null) {
          await dispatch({
            type: "SET_SELECTED_CHECKPOINT",
            payload: loadedSetup.checkpoint,
          });
        }
        await dispatch({
          type: "SET_START_MODAL_OPEN",
          payload: false,
        });
        hasHandledPhaseEndRef.current = false;
        setNextComparativePhaseIndex(-1);
        if (
          phaseIndex === 0 &&
          !demographicsSubmitted &&
          !options?.skipDemographics
        ) {
          setComparativeStudyStage("demographics");
        }
      } catch (error) {
        setCurrentComparativePhaseIndex(previousPhaseIndex);
        const message = error instanceof Error ? error.message : String(error);
        setPhaseTransitionError(`Could not load phase setup: ${message}`);
      } finally {
        setPhaseTransitionLoading(false);
      }
    },
    [
      comparativeStudyPhases,
      currentComparativePhaseIndex,
      demographicsSubmitted,
      dispatch,
      loadStudySetup,
    ],
  );

  const loadStandaloneStudyPhase = useCallback(
    async (options?: { skipDemographics?: boolean }) => {
      if (
        (state.app_mode !== "study" &&
          state.app_mode !== "study-active-learning") ||
        !state.studyCode
      ) {
        return;
      }

      const mode: AppMode =
        state.app_mode === "study-active-learning"
          ? "study-active-learning"
          : "study";

      setCheckpointUpdateData(null);
      setComparativeStudyStage("intro");
      setPhaseTransitionModalOpen(true);
      setPhaseTransitionLoading(true);
      setPhaseTransitionError(null);

      try {
        await loadStudySetup(state.studyCode, mode);
        if (!demographicsSubmitted && !options?.skipDemographics) {
          setComparativeStudyStage("demographics");
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setPhaseTransitionError(`Could not load the task setup: ${message}`);
      } finally {
        setPhaseTransitionLoading(false);
      }
    },
    [demographicsSubmitted, loadStudySetup, state.app_mode, state.studyCode],
  );

  const handleExperimentStartClose = useCallback(() => {
    if (
      isComparativeStudyMode &&
      currentComparativePhaseIndex < 0 &&
      nextComparativePhaseIndex >= 0
    ) {
      void startComparativePhase(nextComparativePhaseIndex);
      return;
    }

    if (
      (state.app_mode === "study" ||
        state.app_mode === "study-active-learning") &&
      state.studyCode &&
      state.selectedExperiment?.id === -1
    ) {
      void loadStandaloneStudyPhase();
    }
  }, [
    currentComparativePhaseIndex,
    isComparativeStudyMode,
    loadStandaloneStudyPhase,
    nextComparativePhaseIndex,
    startComparativePhase,
    state.app_mode,
    state.selectedExperiment?.id,
    state.studyCode,
  ]);

  const handlePhaseTransitionContinue = useCallback(() => {
    if (phaseTransitionLoading) {
      return;
    }

    if (phaseTransitionError) {
      if (isComparativeStudyMode && nextComparativePhaseIndex >= 0) {
        void startComparativePhase(nextComparativePhaseIndex);
      } else {
        void loadStandaloneStudyPhase();
      }
      return;
    }

    setPhaseTransitionModalOpen(false);
    setComparativeStudyStage(null);
  }, [
    isComparativeStudyMode,
    loadStandaloneStudyPhase,
    nextComparativePhaseIndex,
    phaseTransitionError,
    phaseTransitionLoading,
    startComparativePhase,
  ]);

  const isLiveTraining = useLiveTrainingEnabled(
    configState.activeBackendConfig,
    (state.selectedExperiment as any)?.path,
  );

  /**
   * Live learning loop for the standard feedback interface: submit the round's feedback, retrain the
   * reward model + agent, sample new trajectories and load them. 2D projections are skipped here
   * since this interface does not display them.
   *
   * Resolves to "continued" (new round loaded), "finished" (no rounds left) or "failed".
   */
  const runFeedbackInterfaceLiveRound = useCallback(async (): Promise<
    "continued" | "finished" | "failed"
  > => {
    const expPath = String((state.selectedExperiment as any)?.path ?? "");
    const dynamicModelSessionId = expPath.startsWith("dynamic_rlhf_models/")
      ? expPath.slice("dynamic_rlhf_models/".length).split("/")[0]
      : "";
    const key = `${state.studyCode}|${currentComparativePhaseIndex}|${
      dynamicModelSessionId || state.selectedExperiment.id
    }`;
    if (!liveFeedbackSessionRef.current || liveFeedbackSessionRef.current.key !== key) {
      const currentCheckpoint = parseCheckpoint(state.selectedCheckpoint);
      const completedDynamicIterations =
        dynamicModelSessionId &&
        currentCheckpoint !== null &&
        currentCheckpoint > 0
          ? currentCheckpoint
          : 0;
      liveFeedbackSessionRef.current = {
        key,
        trainingSessionId: dynamicModelSessionId || state.sessionId,
        baseExperimentId: state.selectedExperiment.id,
        baseCheckpoint: currentCheckpoint,
        maxIterations: resolveLiveIterationCount(
          configState.activeBackendConfig,
          state.selectedExperiment.checkpoint_list,
          state.selectedCheckpoint,
        ),
        iteration: completedDynamicIterations,
      };
    }
    const liveSession = liveFeedbackSessionRef.current;
    const currentEpisodes = episodesChronologicallyRef.current;
    const prevCheckpointValue = parseCheckpoint(state.selectedCheckpoint);
    const prevCheckpointPool =
      prevCheckpointValue !== null
        ? limitEpisodesForCheckpoint(currentEpisodes, prevCheckpointValue)
        : [];
    const previousEpisodesSnapshot = sampleCheckpointComparisonEpisodes(
      prevCheckpointPool.length > 0 ? prevCheckpointPool : currentEpisodes,
      9,
    );

    setLiveTrainingOverlay({ message: "Saving your feedback...", progress: 0 });
    try {
      await submitFeedbackForTraining(state.sessionId);
    } catch (error) {
      console.error("Error submitting session for live training:", error);
    }

    if (liveSession.iteration >= liveSession.maxIterations) {
      setLiveTrainingOverlay(null);
      return "finished";
    }

    const iteration = liveSession.iteration + 1;
    setLiveTrainingOverlay({
      message: "Updating the agent with your feedback...",
      progress: 0,
    });
    const liveConfig: Record<string, unknown> = {
      ...getLiveTrainingConfig(configState.activeBackendConfig),
    };
    const envId = String(state.selectedExperiment?.env_id ?? "").toLowerCase();
    if (envId.startsWith("dash-driving")) {
      if (
        !liveConfig.rl_steps_per_iteration ||
        Number(liveConfig.rl_steps_per_iteration) > 10000
      ) {
        liveConfig.rl_steps_per_iteration = 2048;
      }
      if (
        !liveConfig.n_trajectories ||
        Number(liveConfig.n_trajectories) >= 15
      ) {
        liveConfig.n_trajectories = 10;
      }
    }
    try {
      const result = await runLiveTrainingRound({
        trainingSessionId: liveSession.trainingSessionId,
        feedbackSessionId: state.sessionId,
        experimentId:
          iteration === 1 ? liveSession.baseExperimentId : state.selectedExperiment.id,
        iteration,
        baseCheckpoint: liveSession.baseCheckpoint,
        computeProjections: false,
        config: liveConfig,
        onStatus: (status) =>
          setLiveTrainingOverlay({
            message: status.message || "Updating the agent with your feedback...",
            progress: status.progress,
          }),
      });
      liveSession.iteration = iteration;
      const nextCheckpoint = Number(result.checkpoint ?? iteration);
      const nextExperimentId = Number(
        result.experiment?.id ?? state.selectedExperiment.id,
      );

      setCheckpointUpdateData({
        previousLabel:
          iteration === 1 ? "Initial Policy" : `Round ${iteration - 1}`,
        followingLabel: `Updated Policy (Round ${iteration})`,
        previousEpisodes: previousEpisodesSnapshot,
        followingExperimentId: nextExperimentId,
        followingCheckpoint: nextCheckpoint,
      });

      // Switching experiment/checkpoint in a single frame batch triggers one clean sampler reset.
      const stateUpdates: Array<Promise<void>> = [];
      if (result.experiment) {
        stateUpdates.push(
          dispatch({
            type: "SET_SELECTED_EXPERIMENT",
            payload: {
              ...result.experiment,
              checkpoint_list: (result.experiment.checkpoint_list || []).map(
                (checkpoint: unknown) => String(checkpoint),
              ),
            },
          }),
        );
      }
      stateUpdates.push(
        dispatch({
          type: "SET_SELECTED_CHECKPOINT",
          payload: nextCheckpoint,
        }),
      );
      await Promise.all(stateUpdates);
      setLiveTrainingOverlay(null);
      return "continued";
    } catch (error) {
      console.error("Live training round failed:", error);
      setLiveTrainingOverlay({
        message: "Updating the agent failed.",
        progress: 0,
        error: error instanceof Error ? error.message : String(error),
      });
      return "failed";
    }
  }, [
    configState.activeBackendConfig,
    currentComparativePhaseIndex,
    dispatch,
    state.selectedCheckpoint,
    state.selectedExperiment.checkpoint_list,
    state.selectedExperiment.env_id,
    state.selectedExperiment.id,
    (state.selectedExperiment as any)?.path,
    state.sessionId,
    state.studyCode,
  ]);

  /**
   * Runs live rounds at the end of a feedback round. Calls `onContinue` when new data was loaded
   * and `onFinished` when the phase is over (no rounds left, or the participant skipped after an error).
   */
  const handleLiveRoundEnd = useCallback(
    async (onContinue: () => void, onFinished: () => void) => {
      const outcome = await runFeedbackInterfaceLiveRound();
      if (outcome === "continued") {
        onContinue();
      } else if (outcome === "finished") {
        onFinished();
      } else {
        setLiveTrainingOverlay((prev) => ({
          message: prev?.message ?? "Updating the agent failed.",
          progress: 0,
          error: prev?.error,
          onRetry: () => {
            void handleLiveRoundEnd(onContinue, onFinished);
          },
          onSkip: () => {
            setLiveTrainingOverlay(null);
            onFinished();
          },
        }));
      }
    },
    [runFeedbackInterfaceLiveRound],
  );

  useEffect(() => {
    if (!isComparativeStudyMode) {
      return;
    }

    if (!state.endModalOpen) {
      hasHandledPhaseEndRef.current = false;
      return;
    }

    if (currentComparativePhaseIndex < 0 || hasHandledPhaseEndRef.current) {
      return;
    }

    hasHandledPhaseEndRef.current = true;
    const nextIndex = currentComparativePhaseIndex + 1;
    const currentPhase = comparativeStudyPhases[currentComparativePhaseIndex];

    const showPhaseSurvey = () => {
      setPhaseTransitionError(null);
      setNextComparativePhaseIndex(
        nextIndex < comparativeStudyPhases.length ? nextIndex : -1,
      );
      setComparativeStudyStage("survey");
      setPhaseTransitionModalOpen(true);
    };

    const handleComparativePhaseEnd = async () => {
      await dispatch({ type: "SET_END_MODAL_OPEN", payload: false });
      if (currentPhase && currentPhase.kind !== "active-learning" && isLiveTraining) {
        // Live mode: retrain on the feedback and sample new trajectories instead of stepping
        // through the pre-recorded checkpoints.
        await handleLiveRoundEnd(() => {
          hasHandledPhaseEndRef.current = false;
        }, showPhaseSurvey);
        return;
      }
      if (currentPhase && currentPhase.kind !== "active-learning") {
        const checkpoints = state.selectedExperiment.checkpoint_list ?? [];
        const currentCheckpoint = String(state.selectedCheckpoint);
        const currentCheckpointIndex = checkpoints.findIndex(
          (checkpoint) => String(checkpoint) === currentCheckpoint,
        );
        const hasNextCheckpoint =
          currentCheckpointIndex >= 0 &&
          currentCheckpointIndex < checkpoints.length - 1;

        if (hasNextCheckpoint) {
          const nextCheckpoint = Number(
            checkpoints[currentCheckpointIndex + 1],
          );
          if (Number.isFinite(nextCheckpoint)) {
            const currentEpisodes = episodesChronologicallyRef.current;
            const prevCpNum = parseCheckpoint(currentCheckpoint);
            const prevPool =
              prevCpNum !== null
                ? limitEpisodesForCheckpoint(currentEpisodes, prevCpNum)
                : [];
            setCheckpointUpdateData({
              previousLabel: `Checkpoint ${currentCheckpointIndex + 1}/${checkpoints.length}`,
              followingLabel: `Checkpoint ${currentCheckpointIndex + 2}/${checkpoints.length}`,
              previousEpisodes: sampleCheckpointComparisonEpisodes(
                prevPool.length > 0 ? prevPool : currentEpisodes,
                9,
              ),
              followingExperimentId: state.selectedExperiment.id,
              followingCheckpoint: nextCheckpoint,
            });
            await dispatch({
              type: "SET_SELECTED_CHECKPOINT",
              payload: nextCheckpoint,
            });
            hasHandledPhaseEndRef.current = false;
            return;
          }
        }
      }

      showPhaseSurvey();
    };

    void handleComparativePhaseEnd();
  }, [
    comparativeStudyPhases,
    currentComparativePhaseIndex,
    dispatch,
    handleLiveRoundEnd,
    isComparativeStudyMode,
    isLiveTraining,
    state.endModalOpen,
    state.selectedCheckpoint,
    state.selectedExperiment.checkpoint_list,
    state.selectedExperiment.id,
  ]);

  useEffect(() => {
    const isConfigureLive =
      !isComparativeStudyMode &&
      state.app_mode === "configure" &&
      isLiveTraining;
    const isStandaloneStudy =
      !isComparativeStudyMode &&
      (state.app_mode === "study" ||
        state.app_mode === "study-active-learning");

    if (!isStandaloneStudy && !isConfigureLive) {
      return;
    }

    if (!state.endModalOpen) {
      hasHandledStandalonePhaseEndRef.current = false;
      return;
    }

    if (hasHandledStandalonePhaseEndRef.current) {
      return;
    }

    hasHandledStandalonePhaseEndRef.current = true;
    const openSurvey = () => {
      setPhaseTransitionError(null);
      setComparativeStudyStage("survey");
      setPhaseTransitionModalOpen(true);
    };
    const showStandaloneSurvey = async () => {
      await dispatch({ type: "SET_END_MODAL_OPEN", payload: false });
      if (
        (state.app_mode === "study" || state.app_mode === "configure") &&
        isLiveTraining
      ) {
        // Live mode for the standard feedback interface: retrain and continue with new data.
        await handleLiveRoundEnd(
          () => {
            hasHandledStandalonePhaseEndRef.current = false;
          },
          () => {
            hasHandledStandalonePhaseEndRef.current = false;
            if (state.app_mode === "study") {
              openSurvey();
            }
          },
        );
        return;
      }
      if (state.app_mode === "study" && !isLiveTraining) {
        const checkpoints = state.selectedExperiment.checkpoint_list ?? [];
        const currentCheckpoint = String(state.selectedCheckpoint);
        const currentCheckpointIndex = checkpoints.findIndex(
          (checkpoint) => String(checkpoint) === currentCheckpoint,
        );
        if (
          currentCheckpointIndex >= 0 &&
          currentCheckpointIndex < checkpoints.length - 1
        ) {
          const nextCheckpoint = Number(
            checkpoints[currentCheckpointIndex + 1],
          );
          if (Number.isFinite(nextCheckpoint)) {
            const currentEpisodes = episodesChronologicallyRef.current;
            const prevCpNum = parseCheckpoint(currentCheckpoint);
            const prevPool =
              prevCpNum !== null
                ? limitEpisodesForCheckpoint(currentEpisodes, prevCpNum)
                : [];
            setCheckpointUpdateData({
              previousLabel: `Checkpoint ${currentCheckpointIndex + 1}/${checkpoints.length}`,
              followingLabel: `Checkpoint ${currentCheckpointIndex + 2}/${checkpoints.length}`,
              previousEpisodes: sampleCheckpointComparisonEpisodes(
                prevPool.length > 0 ? prevPool : currentEpisodes,
                9,
              ),
              followingExperimentId: state.selectedExperiment.id,
              followingCheckpoint: nextCheckpoint,
            });
            await dispatch({
              type: "SET_SELECTED_CHECKPOINT",
              payload: nextCheckpoint,
            });
            hasHandledStandalonePhaseEndRef.current = false;
            return;
          }
        }
      }
      openSurvey();
    };

    void showStandaloneSurvey();
  }, [
    dispatch,
    handleLiveRoundEnd,
    isComparativeStudyMode,
    isLiveTraining,
    state.app_mode,
    state.endModalOpen,
    state.selectedCheckpoint,
    state.selectedExperiment.checkpoint_list,
    state.selectedExperiment.id,
  ]);

  useEffect(() => {
    if (
      !import.meta.env.DEV ||
      hasAppliedStudyPreviewRef.current
    ) {
      return;
    }

    const previewStage = new URL(window.location.href).searchParams.get(
      "preview_stage",
    );
    if (
      previewStage !== "demographics" &&
      previewStage !== "survey" &&
      previewStage !== "final-survey" &&
      previewStage !== "complete"
    ) {
      return;
    }

    if (
      previewStage === "final-survey" &&
      comparativeStudyPhases.length === 0
    ) {
      return;
    }

    hasAppliedStudyPreviewRef.current = true;
    dispatch({ type: "SET_START_MODAL_OPEN", payload: false });
    if (previewStage === "final-survey" && comparativeStudyPhases.length > 0) {
      setCurrentComparativePhaseIndex(comparativeStudyPhases.length - 1);
      setNextComparativePhaseIndex(-1);
      setComparativeStudyStage("final-survey");
    } else {
      setComparativeStudyStage(
        previewStage === "complete"
          ? "complete"
          : previewStage === "demographics"
            ? "demographics"
            : "survey",
      );
    }
    setPhaseTransitionModalOpen(true);
  }, [comparativeStudyPhases.length, dispatch]);

  const handleStudySurveySubmit = useCallback(
    async (responses: StudySurveyResponses) => {
      const comparativePhase =
        currentComparativePhaseIndex >= 0
          ? comparativeStudyPhases[currentComparativePhaseIndex]
          : undefined;
      const phaseIndex = comparativePhase
        ? currentComparativePhaseIndex + 1
        : 1;
      const totalPhases = isComparativeStudyMode
        ? comparativeStudyPhases.length
        : 1;
      const phaseLabel =
        comparativePhase?.label ||
        configState.activeUIConfig.name ||
        configState.activeBackendConfig.name ||
        state.selectedExperiment.exp_name ||
        "Feedback Task";
      const submittedAt = new Date().toISOString();
      const surveyParticipantId = resolveSurveyParticipantId();
      const surveySubmission =
        comparativeStudyStage === "demographics"
          ? {
              participant_id: surveyParticipantId,
              session_id: state.sessionId,
              survey_schema: "rlhfblender-study-survey-v1",
              survey_type: "demographics",
              submitted_at: submittedAt,
              responses: {
                "What is your age?": responses.age,
                "Please indicate your gender.": responses.gender,
                "Do you have any visual impairments (for example a color vision deficiency) that may affect your ability to participate in this study? If yes, please state the kind of visual impairment.":
                  responses.visualImpairments,
                "How much experience do you have in Reinforcement Learning/RLHF?":
                  responses.reinforcementLearningExperience,
                "How much experience do you have with information visualization?":
                  responses.visualizationExperience,
              },
            }
          : comparativeStudyStage === "final-survey"
            ? {
                participant_id: surveyParticipantId,
                session_id: state.sessionId,
                survey_schema: "rlhfblender-study-survey-v1",
                survey_type: "overall",
                submitted_at: submittedAt,
                responses: {
                  "Which phases did you like the most?":
                    responses.favoritePhase,
                  "Which phases felt most impactful?":
                    responses.mostImpactfulPhase,
                  "Which phases felt most transparent?":
                    responses.mostTransparentPhase,
                  "Imagine you are tasked with collecting feedback for a domain application you are working on? Can you imagine to deploy a version of Visual Interactive Feedback Generation for this domain? (Optional)":
                    responses.visualInteractiveDeployment,
                  "Additional Comments": responses.additionalComments,
                },
              }
            : {
                participant_id: surveyParticipantId,
                session_id: state.sessionId,
                survey_schema: "rlhfblender-study-survey-v1",
                survey_type: "phase",
                submitted_at: submittedAt,
                phase: {
                  index: phaseIndex,
                  total: totalPhases,
                  phase_type:
                    comparativePhase?.kind === "baseline"
                      ? "preference-only"
                      : comparativePhase?.kind === "mixed"
                        ? "mixed-feedback"
                        : comparativePhase?.kind === "active-learning" ||
                            state.app_mode === "study-active-learning"
                          ? "visual-interactive-feedback"
                          : "standard",
                  phase_kind: comparativePhase?.kind ?? "standard",
                  label: phaseLabel,
                },
                responses: {
                  "Which section did you just complete?": phaseLabel,
                  "The user interface is easy to use.": responses.interfaceEase,
                  "The generated feedback felt impactful":
                    responses.feedbackImpact,
                  "The feedback generation process was frustrating":
                    responses.feedbackFrustration,
                },
              };

      setPhaseTransitionLoading(true);
      setPhaseTransitionError(null);
      try {
        await axios.post("/data/save_survey_response", surveySubmission);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setPhaseTransitionError(
          `Could not save your survey responses: ${message}`,
        );
        setPhaseTransitionLoading(false);
        return;
      }
      setPhaseTransitionLoading(false);

      if (comparativeStudyStage === "demographics") {
        setDemographicsSubmitted(true);
        if (isComparativeStudyMode && currentComparativePhaseIndex < 0) {
          await startComparativePhase(0, { skipDemographics: true });
          return;
        }
        if (
          !isComparativeStudyMode &&
          (state.app_mode === "study" ||
            state.app_mode === "study-active-learning") &&
          state.studyCode &&
          state.selectedExperiment?.id === -1
        ) {
          await loadStandaloneStudyPhase({ skipDemographics: true });
          return;
        }
        setCheckpointUpdateData(null);
      setComparativeStudyStage("intro");
        setPhaseTransitionModalOpen(true);
        return;
      }

      if (comparativeStudyStage === "final-survey") {
        setComparativeStudyStage("complete");
        setPhaseTransitionModalOpen(true);
        return;
      }

      if (isComparativeStudyMode && nextComparativePhaseIndex >= 0) {
        await startComparativePhase(nextComparativePhaseIndex);
        return;
      }

      if (isComparativeStudyMode) {
        setComparativeStudyStage("final-survey");
        setPhaseTransitionModalOpen(true);
        return;
      }

      setComparativeStudyStage("complete");
      setPhaseTransitionModalOpen(true);
    },
    [
      comparativeStudyPhases,
      comparativeStudyStage,
      configState.activeBackendConfig.name,
      configState.activeUIConfig.name,
      currentComparativePhaseIndex,
      isComparativeStudyMode,
      loadStandaloneStudyPhase,
      nextComparativePhaseIndex,
      resolveSurveyParticipantId,
      startComparativePhase,
      state.app_mode,
      state.selectedExperiment.exp_name,
      state.selectedExperiment.id,
      state.sessionId,
      state.studyCode,
    ],
  );

  useEffect(() => {
    if (!state.setupComplete) {
      return;
    }

    const experimentId = state.selectedExperiment?.id ?? -1;
    const checkpointValue = parseCheckpoint(state.selectedCheckpoint);
    const requestedResetParams: ResetParams = {
      experimentId,
      checkpoint: checkpointValue,
      setupSignature: currentSetupSignature,
    };
    const last = lastResetParamsRef.current;
    const pending = pendingResetParamsRef.current;

    if (experimentId !== -1 && checkpointValue !== null) {
      if (
        !areResetParamsEqual(last, requestedResetParams) &&
        !areResetParamsEqual(pending, requestedResetParams)
      ) {
        void resetSampler();
      }
    }

    dispatch({ type: "SET_SETUP_COMPLETE", payload: false });
  }, [
    state.setupComplete,
    state.selectedExperiment.id,
    state.selectedCheckpoint,
    dispatch,
    resetSampler,
    currentSetupSignature,
  ]);

  const upcomingComparativePhase =
    nextComparativePhaseIndex >= 0
      ? comparativeStudyPhases[nextComparativePhaseIndex]
      : undefined;
  const upcomingComparativePhaseNumber =
    nextComparativePhaseIndex >= 0 ? nextComparativePhaseIndex + 1 : undefined;
  const phaseShownOnDivider =
    currentComparativePhaseIndex >= 0
      ? comparativeStudyPhases[currentComparativePhaseIndex]
      : upcomingComparativePhase;
  const enabledStandaloneFeedbackTypes = useMemo(() => {
    const selectedUiConfigIds =
      configState.activeBackendConfig.selectedUiConfigs?.map(
        (uiConfig) => uiConfig.id,
      ) ?? [];
    const phaseUiConfigs =
      selectedUiConfigIds.length > 0
        ? configState.allUIConfigs.filter((uiConfig) =>
            selectedUiConfigIds.includes(uiConfig.id),
          )
        : [configState.activeUIConfig];
    const enabledTypes = new Set<string>();

    phaseUiConfigs.forEach((uiConfig) => {
      Object.entries(uiConfig.feedbackComponents ?? {}).forEach(
        ([feedbackType, enabled]) => {
          if (enabled) {
            enabledTypes.add(feedbackType);
          }
        },
      );
    });

    return Array.from(enabledTypes);
  }, [
    configState.activeBackendConfig.selectedUiConfigs,
    configState.activeUIConfig,
    configState.allUIConfigs,
  ]);
  const dividerPhaseKind: StudyPhaseKind = phaseShownOnDivider
    ? phaseShownOnDivider.kind
    : state.app_mode === "study-active-learning"
      ? "active-learning"
      : enabledStandaloneFeedbackTypes.length === 1 &&
          enabledStandaloneFeedbackTypes[0] === "ranking"
        ? "baseline"
        : enabledStandaloneFeedbackTypes.length > 1
          ? "mixed"
          : "standard";
  const standalonePhaseLabel =
    state.app_mode === "study-active-learning"
      ? "Visual Interactive Feedback Generation"
      : configState.activeUIConfig.name ||
        configState.activeBackendConfig.name ||
        state.selectedExperiment.exp_name ||
        "Feedback Task";
  const phaseDividerVisible =
    phaseTransitionModalOpen && comparativeStudyStage !== null;
  const phaseLabelForDivider =
    phaseShownOnDivider?.label ?? standalonePhaseLabel;
  const phaseNumberForDivider = isComparativeStudyMode
    ? currentComparativePhaseIndex >= 0
      ? currentComparativePhaseIndex + 1
      : upcomingComparativePhaseNumber
    : 1;
  const totalPhaseCount = isComparativeStudyMode
    ? comparativeStudyPhases.length
    : 1;
  const phaseDivider = !phaseDividerVisible ? null : comparativeStudyStage ===
    "demographics" ? (
    <StudyPhaseSurveyScreen
      key={`demographics-survey-${state.studyCode}`}
      surveyKind="demographics"
      loading={phaseTransitionLoading}
      errorMessage={phaseTransitionError}
      onSubmit={handleStudySurveySubmit}
    />
  ) : comparativeStudyStage === "survey" ? (
    <StudyPhaseSurveyScreen
      key={`phase-survey-${currentComparativePhaseIndex}-${state.studyCode}`}
      surveyKind="phase"
      phaseLabel={phaseLabelForDivider}
      phaseIndex={phaseNumberForDivider ?? 1}
      totalPhases={totalPhaseCount}
      loading={phaseTransitionLoading}
      errorMessage={phaseTransitionError}
      onSubmit={handleStudySurveySubmit}
    />
  ) : comparativeStudyStage === "final-survey" ? (
    <StudyPhaseSurveyScreen
      key={`overall-survey-${state.studyCode}`}
      surveyKind="overall"
      phaseOptions={comparativeStudyPhases.map((phase) => phase.label)}
      loading={phaseTransitionLoading}
      errorMessage={phaseTransitionError}
      onSubmit={handleStudySurveySubmit}
    />
  ) : comparativeStudyStage === "complete" ? (
    <ExperimentCompletionScreen completionCode={completionCode} />
  ) : (
    <StudyPhaseTransitionModal
      open
      phaseKind={dividerPhaseKind}
      phaseLabel={phaseLabelForDivider}
      phaseDescription={
        phaseShownOnDivider?.description ||
        configState.activeUIConfig.description ||
        configState.activeBackendConfig.description
      }
      phaseIndex={isComparativeStudyMode ? phaseNumberForDivider : undefined}
      totalPhases={totalPhaseCount}
      feedbackTypes={
        isComparativeStudyMode ? undefined : enabledStandaloneFeedbackTypes
      }
      loading={phaseTransitionLoading}
      errorMessage={phaseTransitionError}
      onContinue={handlePhaseTransitionContinue}
    />
  );
  const introductionVisible =
    state.startModalOpen &&
    (state.app_mode === "study" ||
      state.app_mode === "study-active-learning" ||
      state.app_mode === "active-learning");
  const checkpointUpdateFollowingEpisodes = useMemo(() => {
    if (!checkpointUpdateData) {
      return [];
    }
    const matchingExperimentEpisodes = state.episodeIDsChronologically.filter(
      (episode) =>
        Number(episode.benchmark_id) ===
        Number(checkpointUpdateData.followingExperimentId),
    );
    const checkpointPool = limitEpisodesForCheckpoint(
      matchingExperimentEpisodes,
      checkpointUpdateData.followingCheckpoint,
    );
    return sampleCheckpointComparisonEpisodes(checkpointPool, 9);
  }, [checkpointUpdateData, state.episodeIDsChronologically]);
  const isLoadingFollowingCheckpointEpisodes = Boolean(
    checkpointUpdateData &&
      checkpointUpdateFollowingEpisodes.length === 0 &&
      (state.selectedExperiment.id !==
        checkpointUpdateData.followingExperimentId ||
        parseCheckpoint(state.selectedCheckpoint) !==
          checkpointUpdateData.followingCheckpoint ||
        configState.uiConfigSequence.length === 0),
  );

  return (
    <ThemeProvider
      theme={createTheme(getDesignTokens(state.theme as "light" | "dark"))}
    >
      <GetterContext.Provider value={getterContextValue}>
        <Box
          sx={{
            display: "flex",
            flexDirection: "column",
            height: "100vh",
            width: "100vw",
            overflow:
              state.app_mode === "active-learning" ||
              state.app_mode === "study-active-learning"
                ? "hidden"
                : "auto",
          }}
        >
          <Box
            id="menu"
            sx={{
              flexDirection: "column",
              bgcolor: createTheme(
                getDesignTokens(state.theme as "light" | "dark"),
              ).palette.background.l0,
            }}
          >
            <Menu resetSampler={resetSampler} />
            <Box sx={{ display: "flex", flexDirection: "row" }}>
              <IconButton
                disabled={state.app_mode === "study"}
                onClick={handleToggleStatusBar}
              >
                {state.status_bar_collapsed ? (
                  <ExpandMoreIcon />
                ) : (
                  <ExpandLessIcon />
                )}
              </IconButton>
              <Chip
                label={
                  state.sessionId !== "-" ? "Status: Active" : "Status: Waiting"
                }
                color={state.sessionId !== "-" ? "success" : "info"}
                sx={{
                  marginTop: "0.5vh",
                  float: "right",
                }}
              />
              {state.status_bar_collapsed && (
                <>
                  <Typography
                    sx={{
                      fontWeight: "bold",
                      margin: "auto",
                      float: "right",
                      color: createTheme(
                        getDesignTokens(state.theme as "light" | "dark"),
                      ).palette.text.primary,
                    }}
                  >
                    Active Feedback Generation for RL
                  </Typography>
                  <IconButton
                    onClick={() =>
                      dispatch({ type: "SET_START_MODAL_OPEN", payload: true })
                    }
                    sx={{
                      marginTop: "0.2vh",
                      marginRight: "20px",
                      float: "right",
                    }}
                  >
                    <HelpIcon />
                  </IconButton>
                </>
              )}
            </Box>
          </Box>
          {state.app_mode === "active-learning" ||
          state.app_mode === "study-active-learning" ? (
            <ActiveLearningProvider>
              <OnboardingProvider>
                <>
                  {introductionVisible ? (
                    <ExperimentStartModal
                      onClose={handleExperimentStartClose}
                    />
                  ) : phaseDividerVisible ? (
                    phaseDivider
                  ) : (
                    <ActiveLearningInterface stepSampler={stepSampler} />
                  )}
                  {!isComparativeStudyMode &&
                    state.app_mode === "active-learning" && (
                      <ExperimentEndModal open={state.endModalOpen} />
                    )}
                </>
              </OnboardingProvider>
            </ActiveLearningProvider>
          ) : (
            <>
              {introductionVisible ? (
                <ExperimentStartModal onClose={handleExperimentStartClose} />
              ) : phaseDividerVisible ? (
                phaseDivider
              ) : checkpointUpdateData !== null ? (
                <CheckpointUpdateView
                  data={checkpointUpdateData}
                  followingEpisodes={checkpointUpdateFollowingEpisodes}
                  loadingFollowing={isLoadingFollowingCheckpointEpisodes}
                  onContinue={() => setCheckpointUpdateData(null)}
                />
              ) : state.selectedProject?.id >= 0 ? (
                <FeedbackInterface />
              ) : null}
            </>
          )}
          <ConfigModal
            config={configState.activeUIConfig}
            open={state.uiConfigModalOpen}
            onClose={closeUIConfigModal}
          />
          <BackendConfigModal
            config={configState.activeBackendConfig}
            uiConfigList={configState.allUIConfigs}
            open={state.backendConfigModalOpen}
            onClose={closeBackendConfigModal}
          />
          {/*<ShortcutsInfoBox />*/}
          <StudyCodeModal
            open={state.showStudyCode}
            onClose={() => dispatch({ type: "TOGGLE_STUDY_CODE" })}
            studyCode={state.studyCode}
          />
          <Dialog open={liveTrainingOverlay !== null} maxWidth="sm" fullWidth>
            <DialogTitle>
              {liveTrainingOverlay?.error
                ? "Could not update the agent"
                : "Learning from your feedback"}
            </DialogTitle>
            <DialogContent>
              <Typography variant="body2" sx={{ mb: 2 }}>
                {liveTrainingOverlay?.error
                  ? liveTrainingOverlay.error
                  : liveTrainingOverlay?.message}
              </Typography>
              {!liveTrainingOverlay?.error && (
                <LinearProgress
                  variant={
                    (liveTrainingOverlay?.progress ?? 0) > 0
                      ? "determinate"
                      : "indeterminate"
                  }
                  value={Math.round((liveTrainingOverlay?.progress ?? 0) * 100)}
                />
              )}
            </DialogContent>
            {liveTrainingOverlay?.error && (
              <DialogActions>
                {liveTrainingOverlay.onSkip && (
                  <Button onClick={liveTrainingOverlay.onSkip}>Skip</Button>
                )}
                {liveTrainingOverlay.onRetry && (
                  <Button variant="contained" onClick={liveTrainingOverlay.onRetry}>
                    Retry
                  </Button>
                )}
              </DialogActions>
            )}
          </Dialog>
        </Box>
      </GetterContext.Provider>
    </ThemeProvider>
  );
};

const AppWrapper = () => (
  <AppStateProvider>
    <SetupConfigProvider>
      <ShortcutsProvider>
        <App />
      </ShortcutsProvider>
    </SetupConfigProvider>
  </AppStateProvider>
);

export default AppWrapper;
