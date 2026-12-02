import { cluster } from "d3";
import { BackendConfig, UIConfig } from "./types";
import { common } from "@mui/material/colors";

// Make sure that this config mirrors the format of the UIConfig model in the backend
const defaultUIConfig: UIConfig = {
  id: "default",
  name: "",
  description: "",
  uiComponents: {
    progressBar: true,
    interactiveEpisodeSelect: false,
    episodePreview: false,
    episodeItem: true,
    episodeItemVideo: true,
    horizontalRanking: true,
    bestOfK: true,
    showProposedFeedback: false,
    uncertaintyLine: false,
    actionLabels: false,
  },
  feedbackComponents: {
    rating: true,
    ranking: false,
    comparison: true,
    demonstration: true,
    correction: true,
    clusterRating: true,
    featureSelection: false,
    text: false,
  },
  max_ranking_elements: 2,
  customInput: "",
};

const defaultBackendConfig: BackendConfig = {
  id: "default",
  name: "",
  description: "",
  samplingStrategy: "sequential",
  loggerMode: "local",

  selectedUiConfigs: [],
  uiConfigMode: "sequential",

  feedbackModelTrainingEnabled: false,
  feeedbackModelType: "",
  feedbackModelConfig: {
    n_trajectories: 16,
    num_start_states: 4,
    phase1_comparisons: 20,
    subsequent_comparisons: 15,
  },
};

const activeLearningUIConfig: UIConfig = {
  id: "active_learning",
  name: "Active Learning",
  description:
    "Projection-based visual interactive feedback interface with multi-type feedback.",
  interfaceMode: "active-learning",
  uiComponents: {
    progressBar: true,
    interactiveEpisodeSelect: true,
    episodePreview: true,
    episodeItem: true,
    episodeItemVideo: true,
    horizontalRanking: true,
    bestOfK: true,
    showProposedFeedback: true,
    uncertaintyLine: true,
    actionLabels: true,
  },
  feedbackComponents: {
    rating: true,
    ranking: false,
    comparison: true,
    demonstration: true,
    correction: true,
    clusterRating: true,
    featureSelection: false,
    text: false,
  },
  max_ranking_elements: 2,
  customInput: "",
};

const isActiveLearningUIConfig = (config?: UIConfig | null): boolean =>
  Boolean(
    config &&
      (config.id === "active_learning" ||
        config.interfaceMode === "active-learning" ||
        config.name?.trim().toLowerCase() === "active learning"),
  );

const ensureActiveLearningUIConfig = (configs: UIConfig[]): UIConfig[] => {
  const existing = configs.find((c) => isActiveLearningUIConfig(c));
  const rest = configs.filter((c) => !isActiveLearningUIConfig(c));
  return [existing ?? activeLearningUIConfig, ...rest];
};

export {
  defaultUIConfig,
  activeLearningUIConfig,
  isActiveLearningUIConfig,
  ensureActiveLearningUIConfig,
  defaultBackendConfig,
};
