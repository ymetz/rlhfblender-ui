import React from "react";

type Episode = {
  env_name: string;
  benchmark_type: string;
  benchmark_id: number;
  checkpoint_step: number;
  episode_num: number;
  start_id?: number;
  start_label?: string;
};

type StartStateInfo = {
  start_id: number;
  label: string;
  subtitle?: string;
  kind?: string;
  seed?: number;
  scenario?: string;
  task_index?: number;
  prompt?: string;
  domain?: string;
  episode_count?: number;
};

type Target = {
  target_id: string;
  reference: Episode | null;
  timestamp: number;
  origin: string;
  step?: number;
  start?: number;
  end?: number;
};

// Using this enum is probably more robust than using strings. I am also using
// the convention that feedbacktypes correspond to the adjective used to
// describe the feedback type (e.g., evaluative feedback).
// Idea is good, but i would prefer to use a string, because it is more flexible
// in the frontend. In the backend, we do use the fixed enum.
enum FeedbackType {
  Evaluative = "evaluative",
  Comparative = "comparative",
  Corrective = "corrective",
  Demonstrative = "demonstrative",
  ClusterRating = "clusterRating",
  FeatureSelection = "featureSelection",
  Text = "text",
  Meta = "meta",
}

type Feedback = {
  feedback_type: FeedbackType;
  targets: Target[] | null;
  granularity: "state" | "episode" | "segment" | "entire";
  timestamp: number;
  session_id: string;

  // Optional additional fields
  [key: string]: unknown;
};

type Project = {
  id: number;
  project_name: string;
  project_experiments: string[];
};

type Experiment = {
  id: number;
  exp_name: string;
  env_id: string;
  framework: string;
  env_config: string;
  checkpoint_list: string[];
  path?: string;
};

type UIConfig = {
  // A map of enabled/disabled UI components
  id: string;
  name: string;
  description: string;
  interfaceMode?: "standard" | "active-learning";
  uiComponents: {
    [key: string]: boolean;
  };
  feedbackComponents: {
    [key: string]: boolean;
  };
  max_ranking_elements: number;
  customInput: string;
};

type BackendConfig = {
  id: string;
  name: string;
  description: string;
  samplingStrategy: string;
  loggerMode: string;

  // Configs for scheduling of UI-configs
  selectedUiConfigs: { id: string; name: string }[];
  uiConfigMode: "sequential" | "alternating" | "random";

  // Configs for feedback model training
  feedbackModelTrainingEnabled: boolean;
  feeedbackModelType: string;
  feedbackModelConfig: {
    [key: string]: unknown;
  };
};

type GymSpaceInfo = {
  label: string;
  shape: number[];
  dtype: string;
  labels: { [key: string]: number };
  low?: number | number[];
  high?: number | number[];
};

type AppMode = "study" | "configure" | "active-learning" | "study-active-learning";

type AppState = {
  // Drag and drop
  app_mode: AppMode;
  videoURLCache: { [key: string]: string };
  rewardsCache: { [key: string]: number[] };
  uncertaintyCache: { [key: string]: number[] };
  thumbnailURLCache: { [key: string]: string };
  status_bar_collapsed: boolean;
  uiConfigModalOpen: boolean;
  backendConfigModalOpen: boolean;
  startModalOpen: boolean;
  endModalOpen: boolean;
  projects: Project[];
  experiments: Experiment[];
  actionLabels: any[];
  sessionId: string;
  filtered_experiments: Experiment[];
  selectedProject: Project;
  selectedExperiment: Experiment;
  selectedCheckpoint: number | string | null; // null is unselected; -1 is Random.
  sliderValue: number;
  rankeableEpisodeIDs: string[];
  episodeIDsChronologically: Episode[];
  highlightedEpisodes: { value: number }[];
  scheduledFeedback: Feedback[];
  currentStep: number;
  startModalContent: React.ReactNode | string | undefined;
  allThemes: string[];
  theme: string;
  showStudyCode: boolean;
  studyCode: string;
  setupComplete: boolean;
  dataReloadCount?: number;
  feedbackInterfaceReset: (() => void) | null;
};

type SequenceElement = {
  uiConfig: { id: string; name: string };
  batch: number[];
};

type SetupConfigState = {
  activeUIConfig: UIConfig;
  activeBackendConfig: BackendConfig;
  allUIConfigs: UIConfig[];
  allBackendConfigs: BackendConfig[];
  uiConfigSequence: SequenceElement[];
};
type AppProps = {};

type ActiveLearningState = {
  currentPhase: number,
  progressRewards: number[],
  progressUncertainties: number[],
  selection: Episode[],
  selectedEpisode: Episode | null,
  projectionStates: number[][], //2d array of projection states
  projectionStateValues: number[], // for each projection state, the value of the state for color coding
}

export type {
  AppState,
  AppProps,
  AppMode,
  Episode,
  StartStateInfo,
  Project,
  UIConfig,
  BackendConfig,
  Feedback,
  Experiment,
  GymSpaceInfo,
  SetupConfigState,
  SequenceElement,
  ActiveLearningState,
};
export { FeedbackType };
