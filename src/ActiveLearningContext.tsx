import React, { createContext, useReducer, useContext, ReactNode } from "react";
import { Episode, StartStateInfo } from "./types";
import {
  VsupColorScaleId,
  getInitialVsupColorScaleFromUrl,
} from "./active_learning/utils/vsupColors";
import {
  UnselectedTrajectoryStyle,
  getInitialUnselectedTrajectoryStyleFromUrl,
} from "./active_learning/utils/actionEdgeEncoding";

export interface FeedbackHistoryEntry {
  id: string;
  type: string;
  target: any;
  uncertaintyEffect: number; // The change in uncertainty caused by this feedback
  timestamp: number;
  phase: number;
}

export interface UserDemoTrajectory {
  id: string;
  projection: number[][];
  episodeIndices: number[];
  rewards: number[];
  dones: boolean[];
  videoPath?: string | null;
  metadata?: any;
  demoFile?: string;
  projectionFile?: string;
  totalReward?: number;
  source?: string;
  phase?: number;
}

export interface ActiveLearningState {
  // Original state properties
  currentPhase: number;
  progressTrainingSteps: number[];
  progressRewards: number[];
  progressUncertainties: number[];
  shouldLoadNewData: boolean;
  selection: { type: string; data: any; label?: string }[];
  selectedEpisode: Episode | null;
  projectionStates: number[][];
  projectionStateValues: number[];
  predicted_rewards: number[];
  predicted_uncertainties: number[];
  
  // Global min/max for consistent timeline scaling
  globalRewardRange: [number, number] | null;
  globalUncertaintyRange: [number, number] | null;

  // grid points and predictions
  //grid_coordinates: number[][];
  //grid_predictions: number[];
  //grid_uncertainties: number[];
  grid_prediction_image: string | null; // New property for the grid prediction image
  grid_uncertainty_image: string | null; // New property for the grid uncertainty image
  
  // New properties from Evaluation_Embedding
  embeddingData: any[]; // Formerly rawdat
  embeddingLabels: any[]; // Formerly labels
  clusterCentroids: any[]; // Formerly centroids
  mergedPoints: any[]; // Formerly merged_points
  pointConnections: any[]; // Formerly connections
  featureEmbeddings: any[]; // Formerly feature_embedding
  transitionEmbeddings: any[]; // Formerly transition_embedding
  
  // Selection and highlighting
  highlightedPoints: boolean[]; // Formerly highlighted
  selectedPoints: boolean[]; // Formerly selected
  
  // View configuration
  viewMode: string; // State space, decision points, etc.
  backgroundColorMode: string; // Formerly background_layer_color_scale_mode
  objectColorMode: string; // Formerly object_layer_color_scale_mode
  embeddingSequenceLength: number; // Formerly sequence_length
  lastDataUpdateTimestamp: number; // Formerly data_timestamp
  annotationMode: string; // 'analyze' or 'annotate'
  
  // Optional: Additional state that might be needed based on component props
  embeddingMethod: string;
  showEnvBackdrop: boolean;
  infoTypes: string[];
  actionData: any[];
  actionSpaceSpec: any | null;
  actionEncodingMode: 'difference' | 'absolute';
  vsupColorScale: VsupColorScaleId;
  showRewardContours: boolean;
  unselectedTrajectoryStyle: UnselectedTrajectoryStyle;
  trajectoryDifferenceAnalysis: any | null;
  currentRewardData: number[];

  episodeIndices: number[];
  trajectoryColors: Map<number, string>;
  episodeStats: Map<number, { avgReward: number | null; avgUncertainty: number | null; count: number }>;
  selectedStartId: number;
  availableStartStates: StartStateInfo[];
  
  // Feedback tracking
  feedbackCounts: {
    category: string;
    total: number;
    current: number;
  }[];
  feedbackHistory: FeedbackHistoryEntry[];

  // Highlights for items that received feedback in current phase
  feedbackHighlights?: {
    episodes: Set<number>;
    states: Set<number>; // global indices
    coordinates: Set<string>; // `${x.toFixed(3)},${y.toFixed(3)}`
    clustersSignatures?: Set<string>; // stringified stable signatures for merged segments
    correctionEpisodes?: Set<number>;
  };

  userGeneratedTrajectories: UserDemoTrajectory[];
}

type ActiveLearningAction =
  | { type: "SET_CURRENT_PHASE"; payload: number }
  | { type: "SET_PROGRESS_TRAINING_STEPS"; payload: number[] }
  | { type: "SET_PROGRESS_REWARDS"; payload: number[] }
  | { type: "SET_PROGRESS_UNCERTAINTIES"; payload: number[] }
  | { type: "SET_SELECTION"; payload: { type: string; data: any; label?: string }[] }
  | { type: "SET_SELECTED_EPISODE"; payload: Episode | null }
  | { type: "SET_PROJECTION_STATES"; payload: number[][] }
  | { type: "SET_PROJECTION_STATE_VALUES"; payload: number[] }
  | { type: "SET_PREDICTED_REWARDS"; payload: number[] }
  | { type: "SET_PREDICTED_UNCERTAINTIES"; payload: number[] }
  | { type: "SET_GLOBAL_REWARD_RANGE"; payload: [number, number] | null }
  | { type: "SET_GLOBAL_UNCERTAINTY_RANGE"; payload: [number, number] | null }
  // grid points and predictions
  | { type: "SET_GRID_PREDICTION_IMAGE"; payload: string | null }
  | { type: "SET_GRID_UNCERTAINTY_IMAGE"; payload: string | null }

  // New actions
  | { type: "SET_EMBEDDING_DATA"; payload: any[] }
  | { type: "SET_EMBEDDING_LABELS"; payload: any[] }
  | { type: "SET_CLUSTER_CENTROIDS"; payload: any[] }
  | { type: "SET_MERGED_POINTS"; payload: any[] }
  | { type: "SET_POINT_CONNECTIONS"; payload: any[] }
  | { type: "SET_FEATURE_EMBEDDINGS"; payload: any[] }
  | { type: "SET_TRANSITION_EMBEDDINGS"; payload: any[] }
  | { type: "SET_HIGHLIGHTED_POINTS"; payload: boolean[] }
  | { type: "SET_SELECTED_POINTS"; payload: boolean[] }
  | { type: "SET_VIEW_MODE"; payload: string }
  | { type: "SET_BACKGROUND_COLOR_MODE"; payload: string }
  | { type: "SET_OBJECT_COLOR_MODE"; payload: string }
  | { type: "SET_EMBEDDING_SEQUENCE_LENGTH"; payload: number }
  | { type: "SET_LAST_DATA_UPDATE_TIMESTAMP"; payload: number }
  | { type: "SET_ANNOTATION_MODE"; payload: string }
  | { type: "SET_EMBEDDING_METHOD"; payload: string }
  | { type: "SET_SHOW_ENV_BACKDROP"; payload: boolean }
  | { type: "SET_INFO_TYPES"; payload: string[] }
  | { type: "SET_ACTION_DATA"; payload: any[] }
  | { type: "SET_ACTION_SPACE_SPEC"; payload: any | null }
  | { type: "SET_ACTION_ENCODING_MODE"; payload: 'difference' | 'absolute' }
  | { type: "SET_VSUP_COLOR_SCALE"; payload: VsupColorScaleId }
  | { type: "SET_SHOW_REWARD_CONTOURS"; payload: boolean }
  | { type: "SET_UNSELECTED_TRAJECTORY_STYLE"; payload: UnselectedTrajectoryStyle }
  | { type: "SET_TRAJECTORY_DIFFERENCE_ANALYSIS"; payload: any | null }
  | { type: "SET_CURRENT_REWARD_DATA"; payload: number[] }
  | { type: 'SET_EPISODE_INDICES', payload: number[] }
  | { type: 'SET_TRAJECTORY_COLORS', payload: Map<number, string> }
  | { type: 'SET_EPISODE_STATS', payload: Map<number, { avgReward: number | null; avgUncertainty: number | null; count: number }> }
  | { type: 'SET_SELECTED_START_ID', payload: number }
  | { type: 'SET_AVAILABLE_START_STATES', payload: StartStateInfo[] }
  | { type: 'SET_FEEDBACK_COUNTS', payload: { category: string; total: number; current: number; }[] }
  | { type: 'UPDATE_FEEDBACK_COUNT', payload: { category: string; isCurrentSession: boolean } }
  | { type: 'SET_FEEDBACK_HISTORY', payload: FeedbackHistoryEntry[] }
  | { type: 'ADD_FEEDBACK_HISTORY_ENTRY', payload: FeedbackHistoryEntry }
  | { type: 'ADD_FEEDBACK_HIGHLIGHTS', payload: { episodes?: number[]; states?: number[]; coordinates?: string[]; clustersSignatures?: string[]; correctionEpisodes?: number[] } }
  | { type: 'CLEAR_FEEDBACK_HIGHLIGHTS' }
  | { type: 'SET_SHOULD_LOAD_NEW_DATA', payload: boolean }
  | { type: 'ADD_USER_GENERATED_TRAJECTORY', payload: UserDemoTrajectory }
  | { type: 'REMOVE_USER_GENERATED_TRAJECTORY', payload: string }
  | { type: 'RESET_USER_GENERATED_TRAJECTORIES' }
  | { type: 'REMOVE_USER_GENERATED_TRAJECTORIES_BY_SOURCE'; payload: string };

const initialState: ActiveLearningState = {
  // Original state
  currentPhase: 0,
  progressTrainingSteps: [],
  progressRewards: [],
  progressUncertainties: [],
  shouldLoadNewData: false,
  selection: [],
  selectedEpisode: null,
  projectionStates: [],
  projectionStateValues: [],
  predicted_rewards: [],
  predicted_uncertainties: [],
  globalRewardRange: null,
  globalUncertaintyRange: null,

  // grid points and predictions
  grid_prediction_image: null, // Initialize with null or appropriate default
  grid_uncertainty_image: null, // Initialize with null or appropriate default
  
  // New state
  embeddingData: [],
  embeddingLabels: [],
  clusterCentroids: [],
  mergedPoints: [],
  pointConnections: [],
  featureEmbeddings: [],
  transitionEmbeddings: [],
  highlightedPoints: [],
  selectedPoints: [],
  viewMode: 'state_space',
  backgroundColorMode: 'none',
  objectColorMode: 'step_reward',
  embeddingSequenceLength: 1,
  lastDataUpdateTimestamp: 0,
  annotationMode: 'analyze',
  embeddingMethod: 'EnvMap',
  showEnvBackdrop: true,
  infoTypes: [],
  actionData: [],
  actionSpaceSpec: null,
  actionEncodingMode: 'difference',
  vsupColorScale: getInitialVsupColorScaleFromUrl(),
  showRewardContours: false,
  unselectedTrajectoryStyle: getInitialUnselectedTrajectoryStyleFromUrl(),
  trajectoryDifferenceAnalysis: null,
  currentRewardData: [],
  episodeIndices: [],
  trajectoryColors: new Map<number, string>(),
  episodeStats: new Map<number, { avgReward: number | null; avgUncertainty: number | null; count: number }>(),
  selectedStartId: 0,
  availableStartStates: [],
  
  // Feedback tracking
  feedbackCounts: [
    { category: 'Rating', total: 0, current: 0 },
    { category: 'Comparison', total: 0, current: 0 },
    { category: 'Correction', total: 0, current: 0 },
    { category: 'Demo', total: 0, current: 0 },
    { category: 'Cluster', total: 0, current: 0 },
  ],
  feedbackHistory: [],
  feedbackHighlights: {
    episodes: new Set<number>(),
    states: new Set<number>(),
    coordinates: new Set<string>(),
    clustersSignatures: new Set<string>(),
  },
  userGeneratedTrajectories: [],
};

const ActiveLearningContext = createContext<ActiveLearningState | undefined>(
  undefined
);

const ActiveLearningDispatchContext = createContext<
  React.Dispatch<ActiveLearningAction> | undefined
>(undefined);

function activeLearningReducer(
  state: ActiveLearningState,
  action: ActiveLearningAction
): ActiveLearningState {
  switch (action.type) {
    // Original cases
    case "SET_CURRENT_PHASE":
      return { ...state, currentPhase: action.payload };
    case "SET_PROGRESS_TRAINING_STEPS":
      return { ...state, progressTrainingSteps: action.payload };
    case "SET_PROGRESS_REWARDS":
      return { ...state, progressRewards: action.payload };
    case "SET_PROGRESS_UNCERTAINTIES":
      return { ...state, progressUncertainties: action.payload };
    case "SET_SHOULD_LOAD_NEW_DATA":
      return { ...state, shouldLoadNewData: action.payload };
    case "SET_SELECTION":
      return { ...state, selection: action.payload };
    case "SET_SELECTED_EPISODE":
      return { ...state, selectedEpisode: action.payload };
    case "SET_PROJECTION_STATES":
      return { ...state, projectionStates: action.payload };
    case "SET_PROJECTION_STATE_VALUES":
      return { ...state, projectionStateValues: action.payload };
    case "SET_PREDICTED_REWARDS":
      return { ...state, predicted_rewards: action.payload };
    case "SET_PREDICTED_UNCERTAINTIES":
      return { ...state, predicted_uncertainties: action.payload };
    case "SET_GLOBAL_REWARD_RANGE":
      return { ...state, globalRewardRange: action.payload };
    case "SET_GLOBAL_UNCERTAINTY_RANGE":
      return { ...state, globalUncertaintyRange: action.payload };
    // grid points and predictions
    case "SET_GRID_PREDICTION_IMAGE":
      return { ...state, grid_prediction_image: action.payload };
    case "SET_GRID_UNCERTAINTY_IMAGE":
      return { ...state, grid_uncertainty_image: action.payload };

    // New cases
    case "SET_EMBEDDING_DATA":
      return { ...state, embeddingData: action.payload };
    case "SET_EMBEDDING_LABELS":
      return { ...state, embeddingLabels: action.payload };
    case "SET_CLUSTER_CENTROIDS":
      return { ...state, clusterCentroids: action.payload };
    case "SET_MERGED_POINTS":
      return { ...state, mergedPoints: action.payload };
    case "SET_POINT_CONNECTIONS":
      return { ...state, pointConnections: action.payload };
    case "SET_FEATURE_EMBEDDINGS":
      return { ...state, featureEmbeddings: action.payload };
    case "SET_TRANSITION_EMBEDDINGS":
      return { ...state, transitionEmbeddings: action.payload };
    case "SET_HIGHLIGHTED_POINTS":
      return { ...state, highlightedPoints: action.payload };
    case "SET_SELECTED_POINTS":
      return { ...state, selectedPoints: action.payload };
    case "SET_VIEW_MODE":
      return { ...state, viewMode: action.payload };
    case "SET_BACKGROUND_COLOR_MODE":
      return { ...state, backgroundColorMode: action.payload };
    case "SET_OBJECT_COLOR_MODE":
      return { ...state, objectColorMode: action.payload };
    case "SET_EMBEDDING_SEQUENCE_LENGTH":
      return { ...state, embeddingSequenceLength: action.payload };
    case "SET_LAST_DATA_UPDATE_TIMESTAMP":
      return { ...state, lastDataUpdateTimestamp: action.payload };
    case "SET_ANNOTATION_MODE":
      return { ...state, annotationMode: action.payload };
    case "SET_EMBEDDING_METHOD":
      return { ...state, embeddingMethod: action.payload };
    case "SET_SHOW_ENV_BACKDROP":
      return { ...state, showEnvBackdrop: action.payload };
    case "SET_INFO_TYPES":
      return { ...state, infoTypes: action.payload };
    case "SET_ACTION_DATA":
      return { ...state, actionData: action.payload };
    case "SET_ACTION_SPACE_SPEC":
      return { ...state, actionSpaceSpec: action.payload };
    case "SET_ACTION_ENCODING_MODE":
      return { ...state, actionEncodingMode: action.payload };
    case "SET_VSUP_COLOR_SCALE":
      return { ...state, vsupColorScale: action.payload };
    case "SET_SHOW_REWARD_CONTOURS":
      return { ...state, showRewardContours: action.payload };
    case "SET_UNSELECTED_TRAJECTORY_STYLE":
      return { ...state, unselectedTrajectoryStyle: action.payload };
    case "SET_TRAJECTORY_DIFFERENCE_ANALYSIS":
      return { ...state, trajectoryDifferenceAnalysis: action.payload };
    case "SET_CURRENT_REWARD_DATA":
      return { ...state, currentRewardData: action.payload };
    case "SET_EPISODE_INDICES":
      return { ...state, episodeIndices: action.payload };
    case "SET_TRAJECTORY_COLORS":
      return { ...state, trajectoryColors: action.payload };
    case "SET_EPISODE_STATS":
      return { ...state, episodeStats: action.payload };
    case "SET_SELECTED_START_ID":
      return { ...state, selectedStartId: action.payload };
    case "SET_AVAILABLE_START_STATES":
      return { ...state, availableStartStates: action.payload };
    case "SET_FEEDBACK_COUNTS":
      return { ...state, feedbackCounts: action.payload };
    case "UPDATE_FEEDBACK_COUNT": {
      const { category, isCurrentSession } = action.payload;
      const updatedCounts = state.feedbackCounts.map(item => {
        if (item.category === category) {
          if (isCurrentSession) {
            return { ...item, current: item.current + 1, total: item.total + 1 };
          } else {
            return { ...item, total: item.total + 1 };
          }
        }
        return item;
      });
      return { ...state, feedbackCounts: updatedCounts };
    }
    case "SET_FEEDBACK_HISTORY":
      return { ...state, feedbackHistory: action.payload };
    case "ADD_FEEDBACK_HISTORY_ENTRY":
      return { ...state, feedbackHistory: [...state.feedbackHistory, action.payload] };
    case 'ADD_FEEDBACK_HIGHLIGHTS': {
      const nextEpisodes = new Set(state.feedbackHighlights?.episodes ?? new Set<number>());
      const nextStates = new Set(state.feedbackHighlights?.states ?? new Set<number>());
      const nextCoords = new Set(state.feedbackHighlights?.coordinates ?? new Set<string>());
      const nextClusters = new Set(state.feedbackHighlights?.clustersSignatures ?? new Set<string>());
      const nextCorrections = new Set(state.feedbackHighlights?.correctionEpisodes ?? new Set<number>());
      action.payload.episodes?.forEach(e => nextEpisodes.add(e));
      action.payload.states?.forEach(s => nextStates.add(s));
      action.payload.coordinates?.forEach(c => nextCoords.add(c));
      action.payload.clustersSignatures?.forEach(sig => nextClusters.add(sig));
      action.payload.correctionEpisodes?.forEach(ep => nextCorrections.add(ep));
      return {
        ...state,
        feedbackHighlights: {
          episodes: nextEpisodes,
          states: nextStates,
          coordinates: nextCoords,
          clustersSignatures: nextClusters,
          correctionEpisodes: nextCorrections,
        },
      };
    }
    case 'CLEAR_FEEDBACK_HIGHLIGHTS':
      return {
        ...state,
        feedbackHighlights: {
          episodes: new Set<number>(),
          states: new Set<number>(),
          coordinates: new Set<string>(),
          clustersSignatures: new Set<string>(),
          correctionEpisodes: new Set<number>(),
        },
      };
    case 'ADD_USER_GENERATED_TRAJECTORY':
      return { ...state, userGeneratedTrajectories: [...state.userGeneratedTrajectories, action.payload] };
    case 'REMOVE_USER_GENERATED_TRAJECTORY':
      return {
        ...state,
        userGeneratedTrajectories: state.userGeneratedTrajectories.filter((traj) => traj.id !== action.payload),
      };
    case 'RESET_USER_GENERATED_TRAJECTORIES':
      return { ...state, userGeneratedTrajectories: [] };
    case 'REMOVE_USER_GENERATED_TRAJECTORIES_BY_SOURCE':
      return {
        ...state,
        userGeneratedTrajectories: state.userGeneratedTrajectories.filter((traj) => {
          const source = traj.source ?? traj.metadata?.source;
          return source !== action.payload;
        }),
      };
    default:
      throw new Error(`Unhandled action type: ${(action as any).type}`);
  }
}

export const ActiveLearningProvider = ({ children }: { children: ReactNode }) => {
  const [state, dispatch] = useReducer(activeLearningReducer, initialState);
  
  return (
    <ActiveLearningContext.Provider value={state}>
      <ActiveLearningDispatchContext.Provider value={dispatch}>
        {children}
      </ActiveLearningDispatchContext.Provider>
    </ActiveLearningContext.Provider>
  );
};

export const useActiveLearningState = () => {
  const context = useContext(ActiveLearningContext);
  if (context === undefined) {
    throw new Error(
      "useActiveLearningState must be used within an ActiveLearningProvider"
    );
  }
  return context;
};

export const useActiveLearningDispatch = () => {
  const context = useContext(ActiveLearningDispatchContext);
  if (context === undefined) {
    throw new Error(
      "useActiveLearningDispatch must be used within an ActiveLearningProvider"
    );
  }
  return context;
};

export const useOptionalActiveLearningState = () => {
  return useContext(ActiveLearningContext);
};

export const useOptionalActiveLearningDispatch = () => {
  return useContext(ActiveLearningDispatchContext);
};
