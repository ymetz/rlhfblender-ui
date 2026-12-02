import React, { useState, useRef, useEffect, useMemo, useCallback, startTransition, useSyncExternalStore } from 'react';
import { parseCheckpoint } from '../checkpoint';
import {
  Box,
  Typography,
  IconButton,
  Paper,
  Button,
  Slider,
  Radio,
  Alert,
  CircularProgress,
  Stack,
} from '@mui/material';
import Grid from '@mui/material/GridLegacy';
import { alpha } from '@mui/material/styles';
import {
  Image as ImageIcon,
  ThumbDown,
  ThumbUp,
  PlayArrow,
  Pause,
  ModeEdit,
} from '@mui/icons-material';
import { useAppState, useAppDispatch } from '../AppStateContext';
import {
  useActiveLearningState,
  useActiveLearningDispatch,
  UserDemoTrajectory,
  FeedbackHistoryEntry,
} from '../ActiveLearningContext';
import * as d3 from 'd3';
import { EpisodeFromID, IDfromEpisode } from '../id';
import { useGetter } from '../getter-context';
import { Episode, FeedbackType, Feedback } from '../types';
import {
  getEpisodeColor as getEpisodeColorFromUtil,
  getEpisodeDisplayNumber,
  orderEpisodesBySimilarity,
} from './utils/trajectoryColors';
import axios from 'axios';
import WebRTCDemoComponent from './WebRTCDemoComponent';
import { getDemoSaveEndpoint, isBrowserMujocoEnvironment, isTextTrajectoryEnvironment } from './demoEnvironment';
import { ENV_MAP_METHOD, hasSpatialEnvMap, isEnvMapMethod } from './utils/spatialEnvBackdrops';
import TimelineComponent from './TimelineComponent';
import TextTrajectoryViewer from './TextTrajectoryViewer';
import { OnboardingHighlight, useOnboarding } from './OnboardingSystem';
import { limitEpisodesForCheckpoint } from '../trajectoryDisplayLimit';
import type { MujocoViewerHandle } from './MujocoTrajectoryViewer';
import {
  getEpisodeTileHoverSnapshot,
  markEpisodeTileHoverMediaReady,
  onEpisodeTileHoverFrame,
  subscribeEpisodeTileHover,
} from './utils/episodeTileHoverSync';
import {
  buildClusterSegmentsFromGlobalIndices,
  ClusterSegment,
  formatClusterSegmentCaption,
  sampleClusterSegments,
} from '../utils/clusterSegments';

type PendingStateSelectionSync = {
  episodeIdx: number;
  step: number;
  baseStateData: any;
};

const MujocoTrajectoryViewer = React.lazy(() => import('./MujocoTrajectoryViewer'));

// ————————————————————————————————————————————————————————————
// Visual helpers
// ————————————————————————————————————————————————————————————
const shellSx = {
  height: '100%',
  maxHeight: '100vh',
  display: 'flex',
  flexDirection: 'column' as const,
  p: 1.5,
  overflow: 'auto',
  position: 'relative' as const,
  gap: 1.5,
};

const sectionCardSx = {
  border: '1px solid',
  borderColor: 'divider',
  borderRadius: 2,
  p: 2,
  backgroundColor: 'background.paper',
  marginTop: '1vh',
};

// Distinctive evaluation slider: white/grey timeline depending on theme
const evalSliderSx = (theme: any) => ({
  height: 4,
  '& .MuiSlider-rail': {
    opacity: 1,
    backgroundColor:
      theme.palette.mode === 'dark'
        ? alpha(theme.palette.common.white, 0.18)
        : theme.palette.grey[300],
  },
  '& .MuiSlider-track': {
    border: 'none',
    backgroundColor:
      theme.palette.mode === 'dark'
        ? theme.palette.common.white
        : theme.palette.grey[700],
  },
  '& .MuiSlider-thumb': {
    width: 16,
    height: 16,
    boxShadow: '0 1px 2px rgba(0,0,0,0.25)',
    '&:focus, &:hover, &.Mui-active': { boxShadow: '0 0 0 6px rgba(0,0,0,0.08)' },
  },
  '& .MuiSlider-mark': {
    width: 2,
    height: 6,
    borderRadius: 1,
    backgroundColor:
      theme.palette.mode === 'dark' ? theme.palette.grey[600] : theme.palette.grey[300],
  },
  '& .MuiSlider-valueLabel': {
    background: 'transparent',
    color: theme.palette.text.secondary,
  },
});

const toolbarSx = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 1,
};

// ————————————————————————————————————————————————————————————
// Helper function to map feedback type to category
// ————————————————————————————————————————————————————————————
const getFeedbackCategory = (feedbackType: FeedbackType, selectionType?: string): string => {
  switch (feedbackType) {
    case FeedbackType.Evaluative:
      return 'Rating';
    case FeedbackType.Comparative:
      return 'Comparison';
    case FeedbackType.Corrective:
      return 'Correction';
    case FeedbackType.Demonstrative:
      return 'Demo';
    case FeedbackType.ClusterRating:
      return 'Cluster';
    default:
      return 'Rating';
  }
};

const DEFAULT_UNCERTAINTY_EFFECTS: Record<string, number> = {
  Rating: -0.02,
  Comparison: -0.08,
  Correction: 0.04,
  Demo: -0.12,
  Cluster: -0.05,
};

const MergedSelectionFeedback = () => {
  const appState = useAppState();
  const appDispatch = useAppDispatch();
  const activeLearningState = useActiveLearningState();
  const activeLearningDispatch = useActiveLearningDispatch();
  const { getVideoURL } = useGetter();
  const { triggerStepComplete } = useOnboarding();

  // State for videos and interaction
  const videoRefs = useRef<(HTMLVideoElement | null)[]>([]);
  const userDemoVideoRef = useRef<HTMLVideoElement | null>(null);
  const [videoURLs, setVideoURLs] = useState<Map<string, string>>(new Map<string, string>());
  const videoURLsRef = useRef<Map<string, string>>(videoURLs);
  videoURLsRef.current = videoURLs;
  const isMountedRef = useRef<boolean>(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);
  const [clusterFrameImages, setClusterFrameImages] = useState<string[]>([]);
  const [clusterTextStates, setClusterTextStates] = useState<any[]>([]);
  const [clusterFrameSamples, setClusterFrameSamples] = useState<ClusterSegment[]>([]);
  const [totalClusterSegments, setTotalClusterSegments] = useState<number>(0);
  const isTextEnv = isTextTrajectoryEnvironment(appState.selectedExperiment?.env_id || '');
  const [coordinateFrameImage, setCoordinateFrameImage] = useState<string | null>(null);
  const [selectionInstance, setSelectionInstance] = useState(0); // Unique identifier for each selection
  const lastUpdateStepRef = useRef(-1); // For tracking projection sync updates

  // Feedback state
  const [value, setValue] = useState(5);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [useWebRTC, setUseWebRTC] = useState(false);
  const [useWebRTCCorrection, setUseWebRTCCorrection] = useState(false);
  const [savingDemo, setSavingDemo] = useState(false);
  const [currentPlaying, setCurrentPlaying] = useState<number | null>(null);
  const [selectedStep, setSelectedStep] = useState(0);
  const [hoverPreviewStep, setHoverPreviewStep] = useState<number | null>(null);
  const [correctionStep, setCorrectionStep] = useState<number | null>(null);
  const [isCorrectionStepManual, setIsCorrectionStepManual] = useState(false);
  const [showCorrectionInterface, setShowCorrectionInterface] = useState(false);
  const [videoProgress, setVideoProgress] = useState<Map<number, number>>(() => new Map());
  const [videoSteps, setVideoSteps] = useState<Map<number, number>>(() => new Map());
  const [videoAspectRatios, setVideoAspectRatios] = useState<Map<number, number>>(
    () => new Map(),
  );
  const [userDemoVideoStatus, setUserDemoVideoStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');

  const containerRef = useRef<HTMLDivElement>(null);
  const timelineContainerRef = useRef<HTMLDivElement>(null);
  const [timelineWidth, setTimelineWidth] = useState<number>(600);
  const SELECTION_SYNC_DEBOUNCE_MS = 90;
  const selectionSyncTimeoutRef = useRef<number | null>(null);
  const pendingSelectionSyncRef = useRef<PendingStateSelectionSync | null>(null);
  const lastSyncedSelectionRef = useRef<{ episodeIdx: number; step: number } | null>(null);


  // avoid stale selectedStep in the timeupdate / metadata closures
  const activeDisplayStep = hoverPreviewStep !== null ? hoverPreviewStep : selectedStep;
  const selectedStepRef = useRef<number>(0);
  const activeDisplayStepRef = useRef<number>(0);
  useEffect(() => { selectedStepRef.current = selectedStep; }, [selectedStep]);
  useEffect(() => { activeDisplayStepRef.current = activeDisplayStep; }, [activeDisplayStep]);

  // Use selection directly from state
  const selection = useMemo(() => activeLearningState.selection || [], [activeLearningState.selection]);
  const allEpisodes = useMemo(() => {
    const episodes = appState.episodeIDsChronologically || [];
    const selectedCheckpoint = appState.selectedCheckpoint;
    const checkpointStep = parseCheckpoint(selectedCheckpoint);
    if (checkpointStep === null) {
      return [];
    }

    return limitEpisodesForCheckpoint(
      episodes,
      checkpointStep,
      undefined,
      activeLearningState.selectedStartId ?? 0,
    );
  }, [appState.episodeIDsChronologically, appState.selectedCheckpoint, activeLearningState.selectedStartId]);

  // Self-heal if `resetSampler` ran before initial DynamicRLHF trajectories finished writing to disk:
  // once projection data has non-empty `episodeIndices` while `allEpisodes` is still empty, refresh sampler & episodes.
  const recoveredEmptyEpisodesKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const expId = appState.selectedExperiment?.id ?? -1;
    const checkpointStep = parseCheckpoint(appState.selectedCheckpoint);
    const hasProjectionEpisodes = (activeLearningState.episodeIndices?.length ?? 0) > 0;
    if (expId < 0 || checkpointStep === null || allEpisodes.length > 0 || !hasProjectionEpisodes) {
      return;
    }
    const recoveryKey = `${expId}_${checkpointStep}_${activeLearningState.selectedStartId ?? 0}`;
    if (recoveredEmptyEpisodesKeyRef.current === recoveryKey) {
      return;
    }
    recoveredEmptyEpisodesKeyRef.current = recoveryKey;

    let cancelled = false;
    void (async () => {
      try {
        const resetRes = await axios.post(
          `/data/reset_sampler?experiment_id=${encodeURIComponent(String(expId))}&sampling_strategy=sequential`,
        );
        const res = await axios.get('/data/get_all_episodes', {
          params: {
            session_id: resetRes.data?.session_id,
            experiment_id: expId,
          },
        });
        if (!cancelled && Array.isArray(res.data) && res.data.length > 0) {
          await appDispatch({
            type: 'SET_EPISODE_IDS_CHRONOLOGICALLY',
            payload: res.data,
          });
        }
      } catch (err) {
        console.warn('Could not recover episode list after initial collection:', err);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    allEpisodes.length,
    activeLearningState.episodeIndices,
    activeLearningState.selectedStartId,
    appState.selectedExperiment?.id,
    appState.selectedCheckpoint,
    appDispatch,
  ]);

  // Synchronized Episode-Tile Hover Preview state (non-destructive overlay; preserves active selection)
  const tileHoverSnapshot = useSyncExternalStore(
    subscribeEpisodeTileHover,
    getEpisodeTileHoverSnapshot,
  );
  const tileHoverEpisodeIdx =
    tileHoverSnapshot.episodeIdx !== null && Boolean(allEpisodes[tileHoverSnapshot.episodeIdx])
      ? tileHoverSnapshot.episodeIdx
      : null;
  const isTileHoverActive = tileHoverEpisodeIdx !== null && !submitted;
  const isTileHoverActiveRef = useRef<boolean>(false);
  isTileHoverActiveRef.current = isTileHoverActive;
  const bindHoverVideoCallbackRef = useRef<(() => void) | null>(null);
  const mujocoViewerHandleRef = useRef<MujocoViewerHandle | null>(null);
  const [tileHoverDisplayStep, setTileHoverDisplayStep] = useState<number>(0);
  const lastHoverTimelineRenderAtRef = useRef<number>(0);
  // Extract selection type and data
  const userGeneratedTrajectories = activeLearningState.userGeneratedTrajectories || [];

  const selectionData = useMemo(() => {
    if (selection.length === 0) return { type: 'none', data: [] } as any;
    if (selection.length === 1) {
      const item: any = selection[0];
      if (item.type === 'user_demo') {
        const trajectoryId = item.data?.trajectoryId;
        const pointIndex =
          typeof item.data?.pointIndex === 'number' && Number.isFinite(item.data.pointIndex)
            ? item.data.pointIndex
            : null;
        const trajectory = userGeneratedTrajectories.find((t) => t.id === trajectoryId) || null;
        return {
          type: 'user_demo',
          data: {
            trajectory,
            trajectoryId,
            pointIndex,
            raw: item.data ?? null,
          },
        } as any;
      }
      if (item.type === 'cluster') return { type: 'cluster', label: (item as any).label, data: item.data } as any;
      if (item.type === 'coordinate') return { type: 'coordinate', data: [item.data] } as any;
      return { type: 'state', data: [item.data] } as any;
    }
    const allTrajectories = selection.every((item: any) => item.type === 'state');
    if (allTrajectories) return { type: 'multi_trajectory', data: selection.map((item: any) => item.data) } as any;
    return { type: 'mixed', data: selection } as any;
  }, [selection, userGeneratedTrajectories]);

  const resolveDemoPath = useCallback((path?: string | null) => {
    if (!path) return null;
    if (/^https?:\/\//.test(path)) return path;

    const sanitized = path.replace(/\\/g, '/');
    let normalized = sanitized;
    if (normalized.startsWith('./')) {
      normalized = normalized.slice(2);
    }
    normalized = normalized.replace(/^\/+/u, '');

    if (normalized.startsWith('data/')) {
      return `/datafiles/${normalized.slice('data/'.length)}`;
    }

    return `/${normalized}`;
  }, []);

  const waitForVideoAvailability = useCallback(
    async (videoPath?: string | null, timeoutMs = 8000, intervalMs = 500) => {
      if (!videoPath) return false;
      const resolvedPath = resolveDemoPath(videoPath);
      if (!resolvedPath) return false;

      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        try {
          const response = await fetch(resolvedPath, {
            method: 'HEAD',
            cache: 'no-store',
          });
          if (response.ok) {
            return true;
          }
        } catch (error) {
          // Asset not ready yet; retry until timeout
        }
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
      }
      return false;
    },
    [resolveDemoPath]
  );

  // Reset feedback state when the logical selection changes (ignore step-only changes)
  const videoRefCallbacksRef = useRef<Map<number, (el: HTMLVideoElement | null) => void>>(new Map());
  const prevResetKeyRef = useRef<string | null>(null);
  const selectionResetKey = useMemo(() => {
    try {
      // Normalize selection so that for state selections only the episode matters (ignore step)
      const items = (selection || []).map((item: any) => {
        if (!item) return null;
        const t = item.type;
        if (t === 'state' && item.data) {
          const ep = typeof item.data === 'number' ? item.data : item.data.episode;
          return { type: 'state', episode: ep };
        }
        if (t === 'trajectory') {
          // trajectories are episode-level
          const ep = typeof item.data === 'number' ? item.data : item.data?.episode;
          return { type: 'trajectory', episode: ep };
        }
        if (t === 'user_demo') {
          const trajectoryId = item.data?.trajectoryId ?? item.data?.id;
          return { type: 'user_demo', trajectoryId };
        }
        if (t === 'cluster') {
          // clusters depend on the set of indices (order-insensitive)
          const indices: number[] = Array.from(new Set((item.data || []) as number[])).sort((a, b) => a - b);
          return { type: 'cluster', indices };
        }
        if (t === 'coordinate') {
          const { x, y } = item.data || {};
          return { type: 'coordinate', x, y };
        }
        return item;
      }).filter(Boolean);
      return JSON.stringify(items);
    } catch {
      return 'unknown';
    }
  }, [selection]);

  useEffect(() => {
    if (prevResetKeyRef.current === selectionResetKey) return; // no logical change
    prevResetKeyRef.current = selectionResetKey;
    setValue(5);
    setChosenId(null);
    setSubmitted(false);
    setUseWebRTC(false);
    setUseWebRTCCorrection(false);
    setCoordinateFrameImage(null);
    setSelectedStep(0);
    setHoverPreviewStep(null);
    setCorrectionStep(null);
    setIsCorrectionStepManual(false);
    setShowCorrectionInterface(false);
    setCurrentPlaying(null);
    setVideoProgress(new Map());
    setVideoSteps(new Map());
    if (selectionSyncTimeoutRef.current !== null) {
      window.clearTimeout(selectionSyncTimeoutRef.current);
      selectionSyncTimeoutRef.current = null;
    }
    pendingSelectionSyncRef.current = null;
    lastSyncedSelectionRef.current = null;
    lastUpdateStepRef.current = -1; // Reset sync tracking
  }, [selectionResetKey]);

  // Measure available width for the inline timeline so it can use full width
  useEffect(() => {
    const el = timelineContainerRef.current;
    if (!el) return;
    const ro = new (window as any).ResizeObserver((entries: any[]) => {
      for (const entry of entries) {
        const w = Math.floor(entry.contentRect.width);
        if (w && w !== timelineWidth) setTimelineWidth(w);
      }
    });
    ro.observe(el);
    // initial
    const initialWidth = Math.floor(el.getBoundingClientRect().width);
    if (initialWidth && initialWidth !== timelineWidth) setTimelineWidth(initialWidth);
    return () => { try { ro.disconnect(); } catch { /* noop */ } };
  }, [timelineContainerRef.current]);

  const currentStateData: any = selectionData.type === 'state' && selectionData.data?.[0] ? selectionData.data[0] : null;
  const currentStep = currentStateData?.step;

  const getEpisodeLength = useCallback(
    (episodeIdx: number) => {
      const episodeIndices = activeLearningState.episodeIndices || [];
      if (episodeIndices.length === 0) return 100;
      const statesInEpisode = episodeIndices.filter((idx: number) => idx === episodeIdx).length;
      return Math.max(1, statesInEpisode);
    },
    [activeLearningState.episodeIndices]
  );

  const clearScheduledSelectionSync = useCallback(() => {
    if (selectionSyncTimeoutRef.current !== null) {
      window.clearTimeout(selectionSyncTimeoutRef.current);
      selectionSyncTimeoutRef.current = null;
    }
  }, []);

  useEffect(
    () => () => {
      clearScheduledSelectionSync();
    },
    [clearScheduledSelectionSync]
  );

  const buildStateSelectionPayload = useCallback(
    (episodeIdx: number, step: number, baseStateData: any) => {
      const baseStep = typeof baseStateData?.step === 'number' ? baseStateData.step : step;
      const baseIndex = typeof baseStateData?.index === 'number' ? baseStateData.index : baseStep;
      return [{
        type: 'state',
        data: {
          episode: episodeIdx,
          step,
          coords: baseStateData?.coords || [0, 0],
          x: baseStateData?.x || 0,
          y: baseStateData?.y || 0,
          index: baseIndex + (step - baseStep),
        },
      }];
    },
    []
  );

  const dispatchStateSelectionStep = useCallback(
    (episodeIdx: number, step: number, baseStateData: any) => {
      const last = lastSyncedSelectionRef.current;
      if (last && last.episodeIdx === episodeIdx && last.step === step) {
        return;
      }
      activeLearningDispatch({
        type: 'SET_SELECTION',
        payload: buildStateSelectionPayload(episodeIdx, step, baseStateData),
      });
      lastSyncedSelectionRef.current = { episodeIdx, step };
    },
    [activeLearningDispatch, buildStateSelectionPayload]
  );

  const scheduleStateSelectionSync = useCallback(
    (episodeIdx: number, step: number, baseStateData: any, immediate = false) => {
      pendingSelectionSyncRef.current = { episodeIdx, step, baseStateData };

      if (immediate) {
        clearScheduledSelectionSync();
        const pending = pendingSelectionSyncRef.current;
        pendingSelectionSyncRef.current = null;
        if (pending) {
          dispatchStateSelectionStep(pending.episodeIdx, pending.step, pending.baseStateData);
        }
        return;
      }

      if (selectionSyncTimeoutRef.current !== null) return;

      selectionSyncTimeoutRef.current = window.setTimeout(() => {
        selectionSyncTimeoutRef.current = null;
        const pending = pendingSelectionSyncRef.current;
        pendingSelectionSyncRef.current = null;
        if (pending) {
          dispatchStateSelectionStep(pending.episodeIdx, pending.step, pending.baseStateData);
        }
      }, SELECTION_SYNC_DEBOUNCE_MS);
    },
    [SELECTION_SYNC_DEBOUNCE_MS, clearScheduledSelectionSync, dispatchStateSelectionStep]
  );

  useEffect(() => {
    let derivedStep: number | null = null;

    if (selectionData.type === 'state' && currentStateData && currentStep !== null) {
      derivedStep = currentStep;
    } else if (selectionData.type === 'user_demo') {
      const pointIndex = (selectionData as any).data?.pointIndex;
      if (typeof pointIndex === 'number' && Number.isFinite(pointIndex)) {
        derivedStep = pointIndex;
      }
    } else if (selectionData.type === 'trajectory' && selection.length === 2) {
      const stateSelection: any = (selection as any).find((item: any) => item.type === 'state');
      if (stateSelection && stateSelection.data?.step !== undefined) derivedStep = stateSelection.data.step;
    }

    const safeStep = derivedStep ?? 0;
    setSelectedStep((prev) => (prev === safeStep ? prev : safeStep));
    if (selectionData.type === 'state' && currentStateData && typeof currentStateData.episode === 'number') {
      lastSyncedSelectionRef.current = { episodeIdx: currentStateData.episode, step: safeStep };
    }

    if (!isCorrectionStepManual) {
      setCorrectionStep(derivedStep);
    }
  }, [selectionData.type, currentStateData, currentStep, selection, isCorrectionStepManual]);

  useEffect(() => {
    if (selectionData.type !== 'user_demo') {
      setUserDemoVideoStatus('idle');
      return;
    }

    const data = (selectionData as any).data || {};
    const trajectory: UserDemoTrajectory | null = data?.trajectory ?? null;
    const trajectoryId: string | undefined = trajectory?.id ?? data?.trajectoryId;
    const rawVideoPath: string | undefined = data?.raw?.videoPath;
    const resolved =
      (trajectoryId ? videoURLs.get(trajectoryId) : undefined) ||
      (trajectory?.videoPath ? resolveDemoPath(trajectory.videoPath) : null) ||
      (rawVideoPath ? resolveDemoPath(rawVideoPath) : null);

    if (!resolved) {
      setUserDemoVideoStatus('idle');
      return;
    }

    setUserDemoVideoStatus((prev) => (prev === 'idle' ? 'loading' : prev));
  }, [selectionData, videoURLs, resolveDemoPath]);

  useEffect(() => {
    if (selectionData.type !== 'user_demo') return;

    const data = (selectionData as any).data || {};
    const trajectory: UserDemoTrajectory | null = data?.trajectory ?? null;
    const pointIndex =
      typeof data?.pointIndex === 'number' && Number.isFinite(data.pointIndex)
        ? data.pointIndex
        : null;
    const videoElement = userDemoVideoRef.current;

    if (!trajectory || videoElement === null || pointIndex === null) return;

    const totalSteps = Array.isArray(trajectory.projection) ? trajectory.projection.length : 0;
    if (totalSteps <= 0) return;

    const clampedIndex = Math.max(0, Math.min(pointIndex, totalSteps - 1));

    const syncVideoTime = () => {
      const duration = videoElement.duration;
      if (!Number.isFinite(duration) || duration <= 0) return;
      const denominator = Math.max(totalSteps - 1, 1);
      const targetTime = denominator > 0 ? (clampedIndex / denominator) * duration : 0;
      if (!Number.isFinite(targetTime)) return;
      if (Math.abs(videoElement.currentTime - targetTime) > 0.1) {
        videoElement.currentTime = targetTime;
      }
    };

    if (videoElement.readyState >= 1 && Number.isFinite(videoElement.duration) && videoElement.duration > 0) {
      syncVideoTime();
      return;
    }

    const handleLoadedMetadata = () => {
      syncVideoTime();
    };

    videoElement.addEventListener('loadedmetadata', handleLoadedMetadata);
    return () => {
      videoElement.removeEventListener('loadedmetadata', handleLoadedMetadata);
    };
  }, [selectionData]);

  // Fetch coordinate frame when coordinate is selected (skip for text-based environments)
  useEffect(() => {
    if (isTextEnv) {
      setCoordinateFrameImage(null);
      return;
    }
    if (selectionData.type === 'coordinate' && selectionData.data && selectionData.data.length > 0) {
      const coordinate = selectionData.data[0];
      const fetchCoordinateFrame = async () => {
        try {
          const firstEpisode = allEpisodes.find((episode: any) => episode.benchmark_id === appState.selectedExperiment.id);
          if (!firstEpisode) { setCoordinateFrameImage(null); return; }
          const response = await fetch('/demo_generation/coordinate_to_render', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              coordinates: [coordinate.x, coordinate.y],
              env_id: firstEpisode.env_name,
              exp_id: appState.selectedExperiment.id,
              start_id: activeLearningState.selectedStartId ?? 0,
            }),
          });
          if (response.ok) {
            const result = await response.json();
            if (result.success && result.render_frame) setCoordinateFrameImage(`data:image/png;base64,${result.render_frame}`);
            else setCoordinateFrameImage(null);
          } else { setCoordinateFrameImage(null); }
        } catch (error) { setCoordinateFrameImage(null); }
      };
      fetchCoordinateFrame();
    } else { setCoordinateFrameImage(null); }
  }, [selectionData, allEpisodes, appState.selectedExperiment.id]);

  // Fetch cluster segment GIFs (or single frames) from backend
  const fetchClusterFrames = useCallback(async (segments: ClusterSegment[]) => {
    try {
      const response = await fetch('/data/get_cluster_frames', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cluster_indices: segments.map((seg) => seg.startStep),
          cluster_segments: segments.map((seg) => ({ start: seg.startStep, end: seg.endStep })),
          episode_data: segments.map((seg) => seg.episode),
          max_states_to_show: 9,
        }),
      });
      if (!response.ok) throw new Error('Failed to fetch cluster frames');
      return await response.json() as string[];
    } catch (error) {
      return [];
    }
  }, []);

  // Background-warm MuJoCo model/trajectories OR video blob URLs once per checkpoint/start-state
  // so Episode-Tile Hover replay starts near-instantaneously across all episodes.
  useEffect(() => {
    if (isTextEnv || allEpisodes.length === 0) {
      return;
    }
    let cancelled = false;

    void (async () => {
      if (isBrowserMujocoEnvironment(allEpisodes[0].env_name)) {
        try {
          const mujocoMod = await import('./MujocoTrajectoryViewer');
          if (cancelled) return;
          const isMujocoSupported = await mujocoMod.probeMujocoEnvSupport(allEpisodes[0].env_name);
          if (cancelled) return;
          if (isMujocoSupported) {
            await mujocoMod.warmMujocoEpisodes(allEpisodes);
            return;
          }
        } catch {
          // Fall through to video URL prefetching
        }
      }

      // Non-MuJoCo environment: prefetch blob URLs concurrently for all displayed episodes
      await Promise.allSettled(
        allEpisodes.map(async (episode) => {
          if (cancelled) return;
          const episodeID = IDfromEpisode(episode);
          const url = await getVideoURL(episodeID);
          if (!isMountedRef.current || !url) return;
          setVideoURLs((prev) => {
            if (prev.get(episodeID) === url) return prev;
            const next = new Map(prev);
            next.set(episodeID, url);
            return next;
          });
        }),
      );
    })();

    return () => {
      cancelled = true;
    };
  }, [allEpisodes, isTextEnv, getVideoURL]);

  // Ensure hovered episode's video URL is fetched immediately if hover begins before background prefetch finishes.
  // Intentionally excludes `videoURLs` from dependencies so background prefetch updates never cancel an in-flight hover fetch.
  useEffect(() => {
    if (isTextEnv || tileHoverEpisodeIdx === null) return;
    const ep = allEpisodes[tileHoverEpisodeIdx];
    if (!ep) return;
    const episodeID = IDfromEpisode(ep);
    if (videoURLsRef.current.has(episodeID)) return;

    const appCached = appState.videoURLCache[episodeID];
    if (appCached) {
      setVideoURLs((prev) => {
        if (prev.get(episodeID) === appCached) return prev;
        const next = new Map(prev);
        next.set(episodeID, appCached);
        return next;
      });
      return;
    }

    getVideoURL(episodeID)
      .then((url) => {
        if (!isMountedRef.current || !url) return;
        setVideoURLs((prev) => {
          if (prev.get(episodeID) === url) return prev;
          const next = new Map(prev);
          next.set(episodeID, url);
          return next;
        });
      })
      .catch(() => { /* noop */ });
  }, [tileHoverEpisodeIdx, isTextEnv, allEpisodes, appState.videoURLCache, getVideoURL]);

  // Fetch video URLs for trajectories (skip MP4 fetch for text-based environments using JSON)
  useEffect(() => {
    if (isTextEnv) {
      setVideoURLs(new Map());
      setLoading(false);
      return;
    }
    if (selectionData.type === 'state' || selectionData.type === 'multi_trajectory') {
      const fetchVideos = async () => {
        setLoading(true);
        const fetchedEntries: Array<[string, string]> = [];
        if (selectionData.type === 'state') {
          const stateData: any = selectionData.data[0];
          const episodeIdx: number = typeof stateData === 'number' ? stateData : stateData.episode;
          if (allEpisodes[episodeIdx]) {
            const episode = allEpisodes[episodeIdx];
            const episodeID = IDfromEpisode(episode);
            try {
              const url = await getVideoURL(episodeID);
              if (url) {
                fetchedEntries.push([episodeID, url]);
              }
            }
            catch (error) { }
          }
        } else if (selectionData.type === 'multi_trajectory') {
          for (const stateData of selectionData.data as any[]) {
            const episodeIdx = typeof stateData === 'number' ? stateData : stateData.episode;
            if (typeof episodeIdx === 'number' && allEpisodes[episodeIdx]) {
              const episode = allEpisodes[episodeIdx];
              const episodeID = IDfromEpisode(episode);
              try {
                const url = await getVideoURL(episodeID);
                if (url) {
                  fetchedEntries.push([episodeID, url]);
                }
              }
              catch (error) { }
            }
          }
        }
        if (fetchedEntries.length > 0) {
          setVideoURLs((prev) => {
            let changed = false;
            const next = new Map(prev);
            for (const [k, v] of fetchedEntries) {
              if (next.get(k) !== v) {
                next.set(k, v);
                changed = true;
              }
            }
            return changed ? next : prev;
          });
        }
        setLoading(false);
      };
      fetchVideos();
    } else if (selectionData.type === 'user_demo') {
      const data = (selectionData as any).data || {};
      const trajectory: UserDemoTrajectory | null = data?.trajectory ?? null;
      const trajectoryId: string | undefined = data?.trajectoryId;
      const rawVideoPath: string | undefined = data?.raw?.videoPath;
      const storageId = trajectory?.id ?? trajectoryId;
      const videoPath = trajectory?.videoPath ?? rawVideoPath;
      if (storageId && videoPath) {
        const resolved = resolveDemoPath(videoPath);
        if (resolved) {
          setVideoURLs((prev) => {
            if (prev.get(storageId) === resolved) return prev;
            const next = new Map(prev);
            next.set(storageId, resolved);
            return next;
          });
        }
      }
      setLoading(false);
    }
    // Depend on `selectionResetKey` (logical episode/item selection) rather than `selectionData`
    // so step-only changes never re-run `fetchVideos` or recreate `videoURLs` Maps.
  }, [selectionResetKey, isTextEnv, allEpisodes, getVideoURL, resolveDemoPath]);

  // Fetch cluster segment GIFs when cluster is selected
  useEffect(() => {
    let active = true;

    if (selectionData.type === 'cluster' && selectionData.data && selectionData.data.length > 0) {
      setSelectionInstance(prev => prev + 1); // Increment selection instance for unique keys
      const episodeIndices = (activeLearningState as any).episodeIndices;
      if (!episodeIndices || episodeIndices.length === 0 || !allEpisodes || allEpisodes.length === 0) {
        setClusterFrameSamples([]);
        setTotalClusterSegments(0);
        setClusterFrameImages([]);
        return () => { active = false; };
      }

      const clusterIndices: number[] = selectionData.data as number[];
      const allSegments = buildClusterSegmentsFromGlobalIndices(
        clusterIndices,
        episodeIndices,
        allEpisodes,
      );
      const sampledSegments = sampleClusterSegments(allSegments, 9);

      setTotalClusterSegments(allSegments.length);
      setClusterFrameSamples(sampledSegments);
      setClusterFrameImages([]);
      setClusterTextStates([]);
      if (sampledSegments.length > 0) {
        if (isTextEnv) {
          fetch('/data/get_cluster_text_states', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              cluster_indices: sampledSegments.map((seg) => seg.endStep),
              episode_data: sampledSegments.map((seg) => seg.episode),
              max_states_to_show: 9,
            }),
          })
            .then((res) => (res.ok ? res.json() : []))
            .then((snippets) => {
              if (active) setClusterTextStates(Array.isArray(snippets) ? snippets : []);
            })
            .catch(() => {
              if (active) setClusterTextStates([]);
            });
        } else {
          fetchClusterFrames(sampledSegments).then((frameImages) => {
            if (active) setClusterFrameImages(frameImages);
          });
        }
      }
    } else {
      setTotalClusterSegments(0);
      setClusterFrameSamples([]);
      setClusterFrameImages([]);
      setClusterTextStates([]);
    }

    return () => { active = false; };
  }, [selectionData, allEpisodes, fetchClusterFrames, isTextEnv, (activeLearningState as any).episodeIndices]);

  useEffect(() => {
    if (isTileHoverActive) return;
    videoRefs.current.forEach((video, index) => {
      if (video) {
        if (currentPlaying === index) {
          video.play().catch((e) => {
            console.log(`Failed to play video ${index}:`, e);
          });
        } else {
          video.pause();
        }
      }
    });
  }, [currentPlaying, isTileHoverActive]);

  // Synchronize replay viewer (Video, 3D MuJoCo, Text, and Timeline) with the 2s Episode-Tile Hover flow.
  // Intentionally excludes `videoURLs` from dependencies so background prefetch updates never pause active playback.
  useEffect(() => {
    if (!isTileHoverActive || tileHoverEpisodeIdx === null) {
      return;
    }

    let disposed = false;
    const token = tileHoverSnapshot.token;
    const epIdx = tileHoverEpisodeIdx;
    const epLen = Math.max(1, getEpisodeLength(epIdx));
    const maxStep = Math.max(0, epLen - 1);
    setTileHoverDisplayStep(0);
    lastHoverTimelineRenderAtRef.current = 0;

    if (isTextEnv) {
      markEpisodeTileHoverMediaReady(token);
    }

    // Drive 60fps imperative MuJoCo pose updates + smooth throttled Timeline step scrubbing
    const unsubscribeFrames = onEpisodeTileHoverFrame((progress, frameToken) => {
      if (disposed || frameToken !== token) return;
      mujocoViewerHandleRef.current?.setPreviewProgress(progress);

      const nextStep = Math.max(0, Math.min(maxStep, Math.round(progress * maxStep)));
      const now = performance.now();
      if (
        progress <= 0.001 ||
        progress >= 0.999 ||
        now - lastHoverTimelineRenderAtRef.current >= 55
      ) {
        lastHoverTimelineRenderAtRef.current = now;
        startTransition(() => {
          setTileHoverDisplayStep((prev) => (prev === nextStep ? prev : nextStep));
        });
      }
    });

    // If an HTML5 <video> element is mounted for this episode, wait for buffer readiness,
    // rewind cleanly to t=0 if needed, start playback at `dur / 2.0`, and lock cursor to video clock!
    let activeVideoEl: HTMLVideoElement | null = null;
    let removeVideoListeners: (() => void) | null = null;
    let canplayFallbackTimer: number | null = null;
    let rewindFallbackTimer: number | null = null;
    let startedForToken = false;

    const clearPendingTimers = () => {
      if (canplayFallbackTimer !== null) {
        window.clearTimeout(canplayFallbackTimer);
        canplayFallbackTimer = null;
      }
      if (rewindFallbackTimer !== null) {
        window.clearTimeout(rewindFallbackTimer);
        rewindFallbackTimer = null;
      }
    };

    const bindHoverVideoIfPresent = () => {
      if (disposed) return;
      const video = videoRefs.current[epIdx] ?? null;
      if (!video || video === activeVideoEl) return;

      removeVideoListeners?.();
      removeVideoListeners = null;
      clearPendingTimers();
      startedForToken = false;
      activeVideoEl = video;
      (video as any).__pendingSeekTime = undefined;

      videoRefs.current.forEach((other, idx) => {
        if (other && idx !== epIdx) {
          try { other.pause(); } catch { /* noop */ }
        }
      });

      const readProgress = () => {
        if (!activeVideoEl) return null;
        if (activeVideoEl.ended) return 1;
        const d = activeVideoEl.duration;
        if (!Number.isFinite(d) || d <= 0) return null;
        return Math.min(1, Math.max(0, activeVideoEl.currentTime / d));
      };

      const launchVideoSync = () => {
        if (disposed || startedForToken || !activeVideoEl) return;
        const el = activeVideoEl;
        if (!Number.isFinite(el.duration) || el.duration <= 0) return;

        startedForToken = true;
        clearPendingTimers();
        removeVideoListeners?.();
        removeVideoListeners = null;

        const dur = el.duration;
        const targetRate =
          Number.isFinite(dur) && dur > 0.05
            ? Math.min(8.0, Math.max(0.25, dur / 2.0))
            : 1.0;
        el.defaultPlaybackRate = targetRate;
        el.playbackRate = targetRate;

        const playFromStart = () => {
          if (disposed || activeVideoEl !== el) return;
          el.playbackRate = targetRate;
          const playPromise = el.play();
          if (playPromise && typeof playPromise.then === 'function') {
            playPromise
              .then(() => {
                if (disposed || activeVideoEl !== el) {
                  try {
                    el.pause();
                    el.playbackRate = 1.0;
                  } catch { /* noop */ }
                  return;
                }
                markEpisodeTileHoverMediaReady(token, readProgress);
              })
              .catch((err) => {
                if (disposed || activeVideoEl !== el) return;
                if (err?.name === 'AbortError') {
                  window.requestAnimationFrame(() => {
                    if (disposed || activeVideoEl !== el) return;
                    el.playbackRate = targetRate;
                    el.play()
                      .then(() => {
                        if (disposed || activeVideoEl !== el) {
                          try {
                            el.pause();
                            el.playbackRate = 1.0;
                          } catch { /* noop */ }
                          return;
                        }
                        markEpisodeTileHoverMediaReady(token, readProgress);
                      })
                      .catch(() => {
                        if (!disposed) markEpisodeTileHoverMediaReady(token);
                      });
                  });
                  return;
                }
                markEpisodeTileHoverMediaReady(token);
              });
          } else {
            markEpisodeTileHoverMediaReady(token, readProgress);
          }
        };

        if (el.currentTime > 0.015 || el.ended) {
          let rewindDone = false;
          const finishRewind = () => {
            if (rewindDone) return;
            rewindDone = true;
            if (rewindFallbackTimer !== null) {
              window.clearTimeout(rewindFallbackTimer);
              rewindFallbackTimer = null;
            }
            el.removeEventListener('seeked', finishRewind);
            playFromStart();
          };
          el.addEventListener('seeked', finishRewind, { once: true });
          try {
            el.currentTime = 0;
            rewindFallbackTimer = window.setTimeout(finishRewind, 75);
          } catch {
            el.removeEventListener('seeked', finishRewind);
            playFromStart();
          }
        } else {
          playFromStart();
        }
      };

      const onLoadedData = () => {
        if (disposed || startedForToken) return;
        if (video.readyState >= 3 && Number.isFinite(video.duration) && video.duration > 0) {
          launchVideoSync();
          return;
        }
        if (canplayFallbackTimer === null) {
          canplayFallbackTimer = window.setTimeout(() => {
            canplayFallbackTimer = null;
            launchVideoSync();
          }, 90);
        }
      };

      const onError = () => {
        if (!disposed) {
          markEpisodeTileHoverMediaReady(token);
        }
      };

      if (video.readyState >= 3 && Number.isFinite(video.duration) && video.duration > 0) {
        launchVideoSync();
      } else {
        video.addEventListener('canplay', launchVideoSync, { once: true });
        video.addEventListener('canplaythrough', launchVideoSync, { once: true });
        video.addEventListener('loadeddata', onLoadedData, { once: true });
        video.addEventListener('error', onError, { once: true });
        removeVideoListeners = () => {
          video.removeEventListener('canplay', launchVideoSync);
          video.removeEventListener('canplaythrough', launchVideoSync);
          video.removeEventListener('loadeddata', onLoadedData);
          video.removeEventListener('error', onError);
        };
        if (video.readyState >= 2 && Number.isFinite(video.duration) && video.duration > 0) {
          onLoadedData();
        }
      }
    };

    bindHoverVideoCallbackRef.current = bindHoverVideoIfPresent;
    bindHoverVideoIfPresent();
    const rafBindId = window.requestAnimationFrame(bindHoverVideoIfPresent);

    return () => {
      disposed = true;
      bindHoverVideoCallbackRef.current = null;
      window.cancelAnimationFrame(rafBindId);
      clearPendingTimers();
      unsubscribeFrames();
      removeVideoListeners?.();
      if (activeVideoEl) {
        try {
          activeVideoEl.pause();
          activeVideoEl.defaultPlaybackRate = 1.0;
          activeVideoEl.playbackRate = 1.0;
        } catch {
          // noop
        }
      }
    };
  }, [
    isTileHoverActive,
    tileHoverEpisodeIdx,
    tileHoverSnapshot.token,
    isTextEnv,
    getEpisodeLength,
  ]);

  // Non-destructively bind `<video>` if its blob URL resolved slightly after hover began
  useEffect(() => {
    if (isTileHoverActive) {
      bindHoverVideoCallbackRef.current?.();
    }
  }, [isTileHoverActive, videoURLs, appState.videoURLCache]);

  // Generate proper target based on selection type
  const createTarget = (selectionType: string, data: any, step?: number) => {
    switch (selectionType) {
      case 'trajectory': {
        const episode = allEpisodes[data];
        const episodeId = IDfromEpisode(episode);
        return { target_id: episodeId, reference: episode, origin: 'online', timestamp: Date.now() };
      }
      case 'state':
        return { target_id: `state_${data[0]}_${data[1]}`, reference: null, origin: 'online', timestamp: Date.now(), step };
      case 'cluster':
        return { target_id: `cluster_${data}`, reference: null, origin: 'online', timestamp: Date.now() };
      case 'coordinate':
        return { target_id: `coordinate_${data.x}_${data.y}`, reference: null, origin: 'online', timestamp: Date.now() };
      case 'user_demo': {
        const trajectoryId = data?.trajectory?.id ?? data?.trajectoryId ?? Date.now();
        const target: any = {
          target_id: `user_demo_${trajectoryId}`,
          reference: null,
          origin: 'online',
          timestamp: Date.now(),
        };
        if (typeof data?.pointIndex === 'number' && Number.isFinite(data.pointIndex)) {
          target.step = data.pointIndex;
        }
        return target;
      }
      default:
        return { target_id: `unknown_${Date.now()}`, reference: null, origin: 'online', timestamp: Date.now() };
    }
  };

  const getEpisodeNumberFromIndex = (episodeIdx: number | undefined): number | undefined => {
    if (episodeIdx === undefined || episodeIdx === null) return undefined;
    const episodeRecord = allEpisodes?.[episodeIdx];
    if (episodeRecord && typeof episodeRecord.episode_num === 'number') {
      return episodeRecord.episode_num;
    }
    return typeof episodeIdx === 'number' ? episodeIdx : undefined;
  };

  const summarizeSelectionForHistory = (category: string): any => {
    switch (selectionData.type) {
      case 'state': {
        const state = selectionData.data?.[0];
        if (state === undefined || state === null) break;
        const episodeIdx = typeof state === 'number' ? state : state.episode;
        const episodeNum = getEpisodeNumberFromIndex(episodeIdx);
        const step = typeof state === 'object' && state !== null ? state.step : undefined;
        const summary: Record<string, unknown> = {};
        if (typeof episodeNum === 'number') summary.episode = episodeNum;
        if (typeof step === 'number') summary.step = step;
        if (!Object.keys(summary).length) summary.description = `${category} feedback`;
        return summary;
      }
      case 'multi_trajectory': {
        const episodes = (selectionData.data || [])
          .map((item: any) => getEpisodeNumberFromIndex(typeof item === 'number' ? item : item?.episode))
          .filter((ep: any): ep is number => typeof ep === 'number');
        if (episodes.length >= 2) {
          return { episodes: Array.from(new Set(episodes)).slice(0, 4) };
        }
        if (episodes.length === 1) {
          return { episode: episodes[0] };
        }
        break;
      }
      case 'cluster': {
        const label = selectionData.label ?? 'Cluster';
        const size = selectionData.data?.length ?? 0;
        return { cluster_id: label, description: `${label} (${size} states)` };
      }
      case 'coordinate': {
        const coord = selectionData.data?.[0];
        if (coord && coord.x !== undefined && coord.y !== undefined) {
          const x = Number(coord.x);
          const y = Number(coord.y);
          if (Number.isFinite(x) && Number.isFinite(y)) {
            return { description: `Coordinate (${x.toFixed(2)}, ${y.toFixed(2)})` };
          }
        }
        break;
      }
      case 'user_demo': {
        const data = (selectionData as any).data || {};
        const trajectory: UserDemoTrajectory | null = data?.trajectory ?? null;
        const source = trajectory?.metadata?.source ?? 'demo';
        const summary: Record<string, unknown> = { description: `Demonstration (${source})` };
        if (typeof data?.pointIndex === 'number' && Number.isFinite(data.pointIndex)) {
          summary.step = data.pointIndex;
        }
        return summary;
      }
      default:
        break;
    }

    if (selection && selection.length > 0) {
      return { description: `${category} feedback` };
    }

    return { description: 'Feedback' };
  };

  const buildFeedbackHistoryEntry = (fb: Feedback, category: string): FeedbackHistoryEntry | null => {
    const timestamp = fb.timestamp ?? Date.now();
    const entry: FeedbackHistoryEntry = {
      id: `${timestamp}_${Math.random().toString(36).slice(2, 8)}`,
      type: category,
      target: summarizeSelectionForHistory(category),
      uncertaintyEffect: DEFAULT_UNCERTAINTY_EFFECTS[category] ?? 0,
      timestamp,
      phase: activeLearningState.currentPhase,
    };

    if (fb.feedback_type === FeedbackType.Comparative && fb.targets?.length) {
      const episodes = fb.targets
        .map((target) => {
          const reference = target.reference as any;
          if (reference && typeof reference.episode_num === 'number') {
            return reference.episode_num;
          }
          if (typeof target.target_id === 'string') {
            return target.target_id;
          }
          return undefined;
        })
        .filter((val) => val !== undefined);
      if (episodes.length >= 2) {
        entry.target = { episodes: episodes.slice(0, 4) };
      }
    } else if (fb.granularity === 'segment' && fb.targets?.length) {
      const segment = fb.targets[0] as any;
      const rawEpIdx = segment?.reference?.episode;
      const episodeNum = getEpisodeNumberFromIndex(rawEpIdx);
      const displayEpNum = typeof rawEpIdx === 'number' ? getDisplayEp(rawEpIdx) : episodeNum;
      if (typeof episodeNum === 'number' && segment?.start !== undefined && segment?.end !== undefined) {
        entry.target = {
          episode: displayEpNum,
          description: `Episode ${displayEpNum} (steps ${segment.start}-${segment.end})`,
        };
      }
    } else if (fb.feedback_type === FeedbackType.Corrective && fb.targets?.length) {
      const firstTarget = fb.targets[0] as any;
      const episodeIdx = firstTarget?.reference?.episode ?? firstTarget?.episode;
      const episodeNum = getEpisodeNumberFromIndex(episodeIdx);
      const displayEpNum = typeof episodeIdx === 'number' ? getDisplayEp(episodeIdx) : episodeNum;
      const step = firstTarget?.step;
      entry.target = {
        episode: displayEpNum,
        step: typeof step === 'number' ? step : undefined,
        description:
          typeof displayEpNum === 'number' && typeof step === 'number'
            ? `Episode ${displayEpNum}, Step ${step}`
            : `${category} feedback`,
      };
    }

    return entry;
  };

  // Submit feedback to the system
  const submitFeedback = async (fb: Feedback) => {
    appDispatch({ type: 'SCHEDULE_FEEDBACK', payload: fb });
    try { await axios.post('/data/give_feedback', [fb]); } catch (error) { }
    const category = getFeedbackCategory(
      fb.feedback_type,
      fb.feedback_type === FeedbackType.Evaluative ? (selectionData as any).type : undefined
    );
    activeLearningDispatch({ type: 'UPDATE_FEEDBACK_COUNT', payload: { category, isCurrentSession: true } });

    const historyEntry = buildFeedbackHistoryEntry(fb, category);
    if (historyEntry) {
      activeLearningDispatch({ type: 'ADD_FEEDBACK_HISTORY_ENTRY', payload: historyEntry });
    }
    setSubmitted(true);
    triggerStepComplete('provide-feedback');

    // Record highlights for the current selection so we can mark them in the projection
    try {
      const epIdxArr: number[] = [];
      const stateIdxArr: number[] = [];
      const coordKeys: string[] = [];
      const clusterSigs: string[] = [];

      const episodeIndices = (activeLearningState as any).episodeIndices || [];
      const sel = selection || [];
      const isEpisodeRating = fb.feedback_type === FeedbackType.Evaluative && (fb as any).granularity === 'episode';
      const isClusterRating =
        fb.feedback_type === FeedbackType.ClusterRating ||
        (fb.feedback_type === FeedbackType.Evaluative && (fb as any).granularity === 'segment');
      const isCorrective = fb.feedback_type === FeedbackType.Corrective || (fb as any).granularity === 'state';
      for (const item of sel as any[]) {
        if (!item) continue;
        if (item.type === 'state' && item.data) {
          const ep = item.data.episode;
          const step = item.data.step;
          const idx = (typeof item.data.index === 'number') ? item.data.index : (() => {
            const start = episodeIndices.indexOf(ep);
            return start >= 0 && typeof step === 'number' ? start + step : -1;
          })();
          if (typeof ep === 'number') epIdxArr.push(ep);
          // Only mark the specific state for corrective/state-level feedback
          if (!isEpisodeRating && (isCorrective) && idx >= 0) stateIdxArr.push(idx);
        } else if (item.type === 'trajectory') {
          const ep = typeof item.data === 'number' ? item.data : null;
          if (typeof ep === 'number') epIdxArr.push(ep);
        } else if (item.type === 'cluster') {
          const indices: number[] = (item.data || []) as number[];
          // Store both stable cluster signature (if hulls are displayed) and muted per-state rings (for lasso clusters)
          if (isClusterRating) {
            const sig = JSON.stringify(Array.from(new Set(indices)).sort((a, b) => a - b).slice(0, 200));
            clusterSigs.push(sig);
            stateIdxArr.push(...indices);
          } else {
            stateIdxArr.push(...indices);
          }
        } else if (item.type === 'coordinate' && item.data) {
          const x = Number(item.data.x);
          const y = Number(item.data.y);
          if (!Number.isNaN(x) && !Number.isNaN(y)) {
            coordKeys.push(`${x.toFixed(3)},${y.toFixed(3)}`);
          }
        }
      }

      // Deduplicate arrays
      const uniqueEpisodes = Array.from(new Set(epIdxArr));
      const uniqueStates = Array.from(new Set(stateIdxArr));
      const uniqueCoords = Array.from(new Set(coordKeys));

      activeLearningDispatch({
        type: 'ADD_FEEDBACK_HIGHLIGHTS',
        payload: {
          episodes: uniqueEpisodes,
          states: uniqueStates,
          coordinates: uniqueCoords,
          clustersSignatures: Array.from(new Set(clusterSigs)),
          correctionEpisodes: isCorrective ? uniqueEpisodes : undefined,
        },
      });
    } catch (e) {
      // no-op
    }
    setTimeout(() => activeLearningDispatch({ type: 'SET_SELECTION', payload: [] }), 750);
  };

  // Handle rating submission
  const handleRate = () => {
    const stateData: any = (selectionData as any).data[0];
    const episodeIdx: number = typeof stateData === 'number' ? stateData : stateData.episode;
    const episode = allEpisodes[episodeIdx];
    if (!episode) return;
    const episodeID = IDfromEpisode(episode);
    const fb: Feedback = {
      feedback_type: FeedbackType.Evaluative,
      targets: [{ target_id: episodeID, reference: episode, origin: 'online', timestamp: Date.now() }],
      granularity: 'episode',
      timestamp: Date.now(),
      session_id: appState.sessionId,
      score: value,
    };
    submitFeedback(fb);
  };

  // Build episode segments from cluster indices and submit evaluative segment feedback
  const buildEpisodeSegmentsFromCluster = (clusterIndices: number[]) => {
    const episodeIndices = (activeLearningState as any).episodeIndices || [];
    const byEpisode: Map<number, number[]> = new Map();

    // Map global indices to per-episode step indices
    for (const gi of clusterIndices) {
      const ep = episodeIndices[gi];
      if (ep === undefined || ep === null) continue;
      const episodeStart = episodeIndices.indexOf(ep);
      if (episodeStart === -1) continue;
      const step = gi - episodeStart;
      if (!byEpisode.has(ep)) byEpisode.set(ep, []);
      byEpisode.get(ep)!.push(step);
    }

    // Collapse consecutive steps into [start,end] segments per episode
    const segments: { episodeIdx: number; ranges: { start: number; end: number }[] }[] = [];
    for (const [ep, steps] of byEpisode.entries()) {
      if (!steps.length) continue;
      const sorted = Array.from(new Set(steps)).sort((a, b) => a - b);
      const ranges: { start: number; end: number }[] = [];
      let start = sorted[0];
      let prev = sorted[0];
      for (let i = 1; i < sorted.length; i++) {
        const s = sorted[i];
        if (s === prev + 1) {
          prev = s;
        } else {
          ranges.push({ start, end: prev });
          start = s;
          prev = s;
        }
      }
      ranges.push({ start, end: prev });
      segments.push({ episodeIdx: ep, ranges });
    }

    return segments;
  };

  const handleClusterRate = () => {
    const clusterLabel = (selectionData as any).label;
    const clusterIndices: number[] = (selectionData as any).data || [];
    if (!clusterIndices.length) return;

    const episodeSegments = buildEpisodeSegmentsFromCluster(clusterIndices);
    if (!episodeSegments.length) return;

    // Build segment targets per episode
    const targets = episodeSegments.flatMap(({ episodeIdx, ranges }) => {
      const episode = allEpisodes[episodeIdx];
      if (!episode) return [] as any[];
      const episodeID = IDfromEpisode(episode);
      return ranges.map(({ start, end }) => ({
        target_id: episodeID,
        reference: episode,
        origin: 'online',
        timestamp: Date.now(),
        start,
        end,
      }));
    });

    console.log('Submitting cluster rating feedback for segments:', episodeSegments, targets);

    if (!targets.length) return;

    const fb: Feedback = {
      feedback_type: FeedbackType.ClusterRating,
      targets,
      granularity: 'segment',
      timestamp: Date.now(),
      session_id: appState.sessionId,
      score: value,
      cluster_label: clusterLabel,
    } as any;

    submitFeedback(fb);
  };

  // Handle comparison submission
  const handleComparison = () => {
    const targets = (selectionData as any).data.map((stateData: any) => {
      // Extract episode index from the state data object
      const episodeIdx = typeof stateData === 'number' ? stateData : stateData.episode;
      return createTarget('trajectory', episodeIdx);
    });
    const fb: Feedback = {
      feedback_type: FeedbackType.Comparative,
      targets,
      preferences: targets.map((target: { target_id: string }) =>
        target.target_id === chosenId ? 1 : 0,
      ),
      granularity: 'episode',
      timestamp: Date.now(),
      session_id: appState.sessionId,
    };
    submitFeedback(fb);
  };

  const saveDemoAndIntegrate = useCallback(async (
    sessionId: string,
    source: 'generated' | 'correction',
    extraMetadata: Record<string, any> = {},
    submitPayload?: Record<string, any>
  ): Promise<UserDemoTrajectory | null> => {
    setSavingDemo(true);
    try {
      const envSupportsMap = hasSpatialEnvMap(appState.selectedExperiment.env_id);
      const rawMethod = activeLearningState.embeddingMethod || (envSupportsMap ? ENV_MAP_METHOD : 'PCA');
      const effectiveProjMethod = !envSupportsMap && isEnvMapMethod(rawMethod) ? 'PCA' : rawMethod;
      const payload: any = {
        session_id: sessionId,
        projection_method: effectiveProjMethod,
        ...submitPayload,
      };
      if (appState.selectedCheckpoint !== undefined && appState.selectedCheckpoint !== null) {
        payload.checkpoint = Number(appState.selectedCheckpoint);
      }

      const response = await axios.post(getDemoSaveEndpoint(payload), payload);
      const data = response.data;

      if (data?.success && data.artifacts) {
        const artifacts = data.artifacts;
        const demoFilePath = artifacts.demo_file ?? data.file_path ?? null;
        const palette = ['#FF6B35', '#FFB703', '#8338EC', '#3A86FF', '#219EBC'];
        const color = palette[(activeLearningState.userGeneratedTrajectories.length) % palette.length];
        const trajectory: UserDemoTrajectory = {
          id: `${sessionId}-${Date.now()}`,
          projection: (artifacts.projection ?? []).map((pt: number[]) => [...pt]),
          episodeIndices: artifacts.episode_indices ?? [],
          rewards: artifacts.rewards ?? [],
          dones: artifacts.dones ?? [],
          videoPath: artifacts.video_path ?? null,
          metadata: {
            ...(artifacts.metadata ?? {}),
            textTrajectory: artifacts.text_trajectory ?? null,
            source,
            color,
            ...extraMetadata,
          },
          demoFile: demoFilePath,
          projectionFile: artifacts.projection_file ?? null,
          totalReward: artifacts.total_reward,
          source,
          phase: activeLearningState.currentPhase,
        };
        activeLearningDispatch({ type: 'ADD_USER_GENERATED_TRAJECTORY', payload: trajectory });

        if (artifacts.text_trajectory) {
          activeLearningDispatch({
            type: 'SET_SELECTION',
            payload: [{ type: 'user_demo', data: { trajectoryId: trajectory.id, trajectory } }],
          });
          return trajectory;
        }

        void (async () => {
          try {
            const videoReady = await waitForVideoAvailability(trajectory.videoPath);
            if (videoReady) {
              activeLearningDispatch({
                type: 'SET_SELECTION',
                payload: [{ type: 'user_demo', data: { trajectoryId: trajectory.id } }],
              });
            } else {
              console.warn('Demo video not ready yet; skipping immediate preview.');
            }
          } catch (checkError) {
            console.warn('Unable to verify demo video availability before preview.', checkError);
          }
        })();
        return trajectory;
      }

      console.error(data?.message || 'Failed to save demo data');
      return null;
    } catch (error) {
      console.error('Error saving demo data:', error);
      return null;
    } finally {
      setSavingDemo(false);
    }
  }, [activeLearningDispatch, activeLearningState.userGeneratedTrajectories.length, appState.selectedCheckpoint, waitForVideoAvailability]);

  const submitDemo = async (extraMetadata: Record<string, any> = {}, submitPayload?: Record<string, any>) => {
    const trajectory = await saveDemoAndIntegrate(appState.sessionId, 'generated', extraMetadata, submitPayload);
    const demoEpisode: Episode = {
      env_name: appState.selectedExperiment.env_id,
      benchmark_type: 'generated',
      benchmark_id: -1,
      checkpoint_step: -1,
      episode_num: Date.now(),
    } as any;
    const fb: Feedback = {
      feedback_type: FeedbackType.Demonstrative,
      targets: [{ target_id: IDfromEpisode(demoEpisode), reference: demoEpisode, origin: 'online', timestamp: Date.now() }],
      granularity: 'episode',
      timestamp: Date.now(),
      session_id: appState.sessionId,
      demonstration_path: trajectory?.demoFile ?? null,
    } as any;
    submitFeedback(fb);
  };

  // Get color for an episode based on its index
  const getEpisodeColor = useCallback(
    (episodeIdx: any) => {
      const color = getEpisodeColorFromUtil(episodeIdx, activeLearningState.trajectoryColors, false);
      if (color !== '#888888') return color;
      if (episodeIdx === -1) return '#888888';
      return d3.interpolateCool(episodeIdx / Math.max(1, allEpisodes.length - 1));
    },
    [activeLearningState.trajectoryColors, allEpisodes.length]
  );
  const { displayIndexByEpisode } = useMemo(
    () =>
      orderEpisodesBySimilarity(
        Array.from(new Set(activeLearningState.episodeIndices || [])),
        activeLearningState.trajectoryColors,
        activeLearningState.projectionStates,
        activeLearningState.episodeIndices
      ),
    [
      activeLearningState.episodeIndices,
      activeLearningState.trajectoryColors,
      activeLearningState.projectionStates,
    ]
  );
  const getDisplayEp = useCallback(
    (episodeIdx: number) => getEpisodeDisplayNumber(episodeIdx, displayIndexByEpisode),
    [displayIndexByEpisode]
  );
  const getEpisodeTrajectoryColor = useCallback((targetEpisode: Episode) => {
    const targetIndex = allEpisodes.findIndex((candidate) =>
      candidate.env_name === targetEpisode.env_name
      && candidate.benchmark_id === targetEpisode.benchmark_id
      && candidate.checkpoint_step === targetEpisode.checkpoint_step
      && candidate.episode_num === targetEpisode.episode_num
    );
    return targetIndex >= 0 ? getEpisodeColor(targetIndex) : '#9aa0a6';
  }, [allEpisodes, getEpisodeColor]);

  // Coalesce rapid H.264 seeks while `video.seeking` is true so hover scrubbing never aborts in-flight decodes
  const seekHtmlVideoSmoothly = useCallback((video: HTMLVideoElement, targetTime: number) => {
    if (!Number.isFinite(targetTime) || targetTime < 0) return;
    const duration = video.duration;
    if (!Number.isFinite(duration) || duration <= 0) return;
    const clampedTime = Math.min(Math.max(0, targetTime), Math.max(0, duration - 0.001));
    if (Math.abs(video.currentTime - clampedTime) <= 0.008) {
      return;
    }
    if (video.seeking) {
      (video as any).__pendingSeekTime = clampedTime;
      if (!(video as any).__seekListenerAttached) {
        (video as any).__seekListenerAttached = true;
        const onSeeked = () => {
          const nextT = (video as any).__pendingSeekTime;
          (video as any).__pendingSeekTime = undefined;
          if (typeof nextT === 'number' && Math.abs(video.currentTime - nextT) > 0.008) {
            video.currentTime = nextT;
          } else {
            (video as any).__seekListenerAttached = false;
            video.removeEventListener('seeked', onSeeked);
          }
        };
        video.addEventListener('seeked', onSeeked);
      }
      return;
    }
    video.currentTime = clampedTime;
  }, []);

  const syncVideoElementToStep = useCallback(
    (video: HTMLVideoElement | null, episodeIndex: number, stepToSync: number) => {
      if (!video) return;
      const episodeLength = Math.max(1, getEpisodeLength(episodeIndex));
      const clampedStep = Math.max(0, Math.min(stepToSync, episodeLength - 1));
      const duration = video.duration;
      if (!Number.isFinite(duration) || duration <= 0) return;
      const denominator = Math.max(episodeLength - 1, 1);
      const targetTime = denominator > 0 ? (clampedStep / denominator) * duration : 0;
      seekHtmlVideoSmoothly(video, targetTime);
    },
    [getEpisodeLength, seekHtmlVideoSmoothly]
  );

  const attachVideoRef = useCallback(
    (index: number) => {
      let cb = videoRefCallbacksRef.current.get(index);
      if (!cb) {
        cb = (el: HTMLVideoElement | null) => {
          videoRefs.current[index] = el;
          if (el) {
            if (isTileHoverActiveRef.current) {
              bindHoverVideoCallbackRef.current?.();
            } else if (el.readyState >= 1) {
              syncVideoElementToStep(el, index, activeDisplayStepRef.current);
            }
          }
        };
        videoRefCallbacksRef.current.set(index, cb);
      }
      return cb;
    },
    [syncVideoElementToStep]
  );

  const attachUserDemoVideoRef = useCallback((video: HTMLVideoElement | null) => {
    userDemoVideoRef.current = video;
  }, []);

  useEffect(() => {
    if (isTileHoverActive) return;
    const cleanupFns: Array<() => void> = [];
    const stateData = selectionData.type === 'state' ? selectionData.data[0] : null;
    const selectedEpIdx = typeof stateData === 'number' ? stateData : stateData?.episode;

    videoRefs.current.forEach((video, index) => {
      if (!video) return;

      if (selectedEpIdx !== index) {
        if (currentPlaying !== index) {
          try { video.pause(); } catch { /* noop */ }
        }
        return;
      }

      const syncVideoTime = () => {
        syncVideoElementToStep(video, index, activeDisplayStep);
      };

      if (currentPlaying === index) {
        video.play().catch((e) => console.log('Play failed:', e));
      } else {
        try { video.pause(); } catch { /* noop */ }
        if (video.readyState >= 1 && Number.isFinite(video.duration) && video.duration > 0) {
          syncVideoTime();
        } else {
          const handleLoadedMetadata = () => {
            syncVideoTime();
          };
          video.addEventListener('loadedmetadata', handleLoadedMetadata);
          cleanupFns.push(() => {
            video.removeEventListener('loadedmetadata', handleLoadedMetadata);
          });
        }
      }
    });

    return () => {
      cleanupFns.forEach((fn) => fn());
    };
  }, [isTileHoverActive, currentPlaying, activeDisplayStep, selectionData, syncVideoElementToStep]);

  const seekVideoToStep = useCallback((index: number, step: number, totalStepCount: number) => {
    const videoEl = videoRefs.current[index];
    const safeTotalStepCount = Math.max(1, totalStepCount);
    const maxStep = Math.max(0, safeTotalStepCount - 1);
    const clampedStep = Math.max(0, Math.min(maxStep, Math.round(step)));

    setVideoSteps((prev) => {
      if (prev.get(index) === clampedStep) return prev;
      const next = new Map(prev);
      next.set(index, clampedStep);
      return next;
    });

    if (!videoEl) {
      return;
    }

    const duration = videoEl.duration;
    if (!Number.isFinite(duration) || duration <= 0) {
      return;
    }

    const targetTime =
      maxStep > 0 ? (clampedStep / maxStep) * duration : 0;
    if (!Number.isFinite(targetTime)) {
      return;
    }

    if (Math.abs(videoEl.currentTime - targetTime) > 0.01) {
      videoEl.currentTime = targetTime;
    }

    const normalizedProgress =
      maxStep > 0 ? clampedStep / maxStep : 0;
    setVideoProgress((prev) => {
      if (Math.abs((prev.get(index) ?? -1) - normalizedProgress) < 0.0005) return prev;
      const next = new Map(prev);
      next.set(index, normalizedProgress);
      return next;
    });
  }, []);

  const getVideoElement = (
    episode: Episode,
    index: number,
    small = false,
    singleTrajectory = false,
    stepInVideo?: number,
    totalSteps?: number
  ) => {
    const episodeId = IDfromEpisode(episode);
    const videoUrl = videoURLs.get(episodeId) ?? appState.videoURLCache[episodeId];
    const episodeLength = Math.max(1, totalSteps || getEpisodeLength(index));
    const maxVideoStep = Math.max(0, episodeLength - 1);
    const currentVideoStep = Math.max(
      0,
      Math.min(maxVideoStep, Math.round(videoSteps.get(index) ?? 0)),
    );
    const tallRatioThreshold = 1 / 1.2;
    const nativeAspectRatio = videoAspectRatios.get(index) ?? (small ? 1 : 16 / 9);
    const isVeryTallVideo = nativeAspectRatio < tallRatioThreshold;
    const layoutAspectRatio = small
      ? (isVeryTallVideo ? tallRatioThreshold : nativeAspectRatio)
      : 16 / 9;

    return (
      <Box
        sx={{
          position: 'relative',
          width: '100%',
          border: `3px solid ${getEpisodeColor(index)}`,
          borderRadius: 2,
          overflow: 'hidden',
          aspectRatio: `${layoutAspectRatio}`,
          maxHeight: small && isVeryTallVideo ? 'min(52vh, 520px)' : undefined,
          bgcolor: '#000',
          mx: 'auto',
          boxShadow: currentPlaying === index ? '0 0 0 4px rgba(76, 175, 80, 0.25) inset' : 'none',
          transition: 'box-shadow 0.2s ease',
        }}
      >
        {videoUrl ? (
          <>
            <video
              key={episodeId}
              src={videoUrl}
              style={{ width: '100%', height: '100%', objectFit: 'contain' }}
              muted
              playsInline
              preload="auto"
              ref={attachVideoRef(index)}
              onLoadedMetadata={(event) => {
                const video = event.currentTarget;
                if (video.videoWidth > 0 && video.videoHeight > 0) {
                  const aspectRatio = video.videoWidth / video.videoHeight;
                  if (Number.isFinite(aspectRatio) && aspectRatio > 0) {
                    setVideoAspectRatios((prev) => {
                      if (Math.abs((prev.get(index) ?? -1) - aspectRatio) < 0.0005) return prev;
                      const next = new Map(prev);
                      next.set(index, aspectRatio);
                      return next;
                    });
                  }
                }
                if (!isTileHoverActiveRef.current && singleTrajectory && currentPlaying !== index) {
                  syncVideoElementToStep(video, index, activeDisplayStepRef.current);
                }
              }}
              onTimeUpdate={(e) => {
                const video = e.currentTarget;
                const duration = video.duration;
                if (!duration || duration <= 0) return;

                const normalizedProgress = Math.max(
                  0,
                  Math.min(1, video.currentTime / duration),
                );
                const newStep = Math.max(0, Math.min(maxVideoStep, Math.floor(normalizedProgress * maxVideoStep)));

                if (small) {
                  setVideoProgress((prev) => {
                    if (Math.abs((prev.get(index) ?? -1) - normalizedProgress) < 0.0005) return prev;
                    const next = new Map(prev);
                    next.set(index, normalizedProgress);
                    return next;
                  });
                  setVideoSteps((prev) => {
                    if (prev.get(index) === newStep) return prev;
                    const next = new Map(prev);
                    next.set(index, newStep);
                    return next;
                  });
                }

                if (isTileHoverActiveRef.current || !singleTrajectory || currentPlaying !== index) return;

                const singleSelectionStep = Math.max(
                  0,
                  Math.min(episodeLength - 1, Math.floor((video.currentTime / duration) * episodeLength)),
                );

                if (singleSelectionStep !== selectedStepRef.current) {
                  startTransition(() => {
                    setSelectedStep(singleSelectionStep);
                  });
                  if (selectionData.type === 'state') {
                    scheduleStateSelectionSync(index, singleSelectionStep, currentStateData, false);
                  }
                }
              }}
            />
            <IconButton
              size="small"
              sx={{
                position: 'absolute',
                top: small ? 6 : 'auto',
                bottom: small ? 'auto' : 6,
                right: 6,
                backgroundColor: currentPlaying === index ? 'rgba(76, 175, 80, 0.85)' : 'rgba(0,0,0,0.5)',
                color: 'white',
                '&:hover': {
                  backgroundColor: currentPlaying === index ? 'rgba(76, 175, 80, 0.95)' : 'rgba(0,0,0,0.7)',
                },
                p: 0.5,
              }}
              onClick={() => {
                const videoEl = videoRefs.current[index];
                if (videoEl) {
                  if (currentPlaying === index) {
                    videoEl.pause();
                    setCurrentPlaying(null);
                  } else {
                    videoRefs.current.forEach((video, i) => { if (video && i !== index) video.pause(); });
                    videoEl.play().catch(() => { });
                    setCurrentPlaying(index);
                  }
                }
              }}
            >
              {currentPlaying === index ? <Pause fontSize="small" /> : <PlayArrow fontSize="small" />}
            </IconButton>
            {small && (
              <Box
                sx={{
                  position: 'absolute',
                  left: 8,
                  right: 8,
                  bottom: 8,
                  px: 1,
                  py: 0.4,
                  borderRadius: 1,
                  backgroundColor: 'rgba(0, 0, 0, 0.45)',
                  backdropFilter: 'blur(1.5px)',
                }}
              >
                <Slider
                  size="small"
                  min={0}
                  max={maxVideoStep}
                  value={currentVideoStep}
                  onChange={(_, value) => {
                    const nextValue = Array.isArray(value) ? value[0] : value;
                    seekVideoToStep(index, Number(nextValue), episodeLength);
                  }}
                  sx={{
                    py: 0,
                    color: 'rgba(255,255,255,0.9)',
                    '& .MuiSlider-thumb': {
                      width: 10,
                      height: 10,
                    },
                    '& .MuiSlider-rail': {
                      opacity: 0.5,
                    },
                    '& .MuiSlider-track': {
                      border: 0,
                    },
                  }}
                />
                <Typography
                  variant="caption"
                  sx={{
                    display: 'block',
                    textAlign: 'center',
                    color: 'rgba(255,255,255,0.9)',
                    fontSize: '0.65rem',
                    lineHeight: 1.1,
                  }}
                >
                  Step {currentVideoStep} / {maxVideoStep}
                </Typography>
              </Box>
            )}
          </>
        ) : (
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', bgcolor: 'action.hover' }}>
            {loading ? <CircularProgress size={24} /> : 'No video available'}
          </Box>
        )}
        <Box
          sx={{
            position: 'absolute',
            top: 6,
            left: 6,
            backgroundColor: getEpisodeColor(index),
            color: 'white',
            borderRadius: 1,
            px: 1,
            py: 0.25,
            fontSize: '0.7rem',
          }}
        >
          Episode {getDisplayEp(index)}
        </Box>
      </Box>
    );
  };

  // Get title based on selection type
  const title = useMemo(() => {
    switch ((selectionData as any).type) {
      case 'none':
        return 'No Selection';
      case 'state':
        return 'Rate Entire Episode';
      case 'multi_trajectory':
        return 'Select the Best Episode';
      case 'cluster':
        return 'Rate this Cluster of States';
      case 'coordinate':
        return 'Demo from New Coordinate';
      case 'user_demo': {
        const traj = (selectionData as any)?.data?.trajectory;
        const src = traj?.source ?? traj?.metadata?.source;
        return src === 'latent_painter' ? 'Painted Trajectory' : 'User Generated Demo';
      }
      default:
        return 'Selection';
    }
  }, [selectionData]);

  // ————————————————————————————————————————————————————————————
  // Main render
  // ————————————————————————————————————————————————————————————
  const renderContent = () => {
    if (submitted) {
      return (
        <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%' }}>
          <Alert severity="success" sx={{ width: '100%', maxWidth: 560, textAlign: 'center' }}>
            Feedback submitted successfully!
          </Alert>
        </Box>
      );
    }

    const effectiveRenderMode = isTileHoverActive ? 'state' : (selectionData as any).type;

    switch (effectiveRenderMode) {
      case 'none':
        return (
          <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%' }}>
            <Typography variant="body2" color="text.secondary" align="center">
              Select items from the visualization to provide feedback (or hover an episode tile to preview)
            </Typography>
          </Box>
        );

      case 'multi_trajectory':
        return (
          <Box sx={{ display: 'flex', flexDirection: 'column' }}>
            <Typography variant="h6" gutterBottom>{title}</Typography>
            <Box sx={{ mb: 2 }}>
              <Grid container spacing={2}>
                {(selectionData as any).data.map((stateData: any, index: number) => {
                  // Handle both old number format and new object format
                  const episodeIdx = typeof stateData === 'number' ? stateData : stateData.episode;
                  if (typeof episodeIdx !== 'number') return null;
                  const episodeData = allEpisodes[episodeIdx];
                  if (!episodeData) return null;
                  const target = createTarget('trajectory', episodeIdx);
                  const id = (target as any).target_id;
                  return (
                    <Grid item xs={12} sm={6} key={id}>
                      <Paper
                        elevation={chosenId === id ? 3 : 0}
                        sx={{ p: 1.5, border: chosenId === id ? `2px solid ${getEpisodeColor(episodeIdx)}` : '1px solid', borderColor: 'divider', borderRadius: 2, height: '100%' }}
                      >
                        <Stack spacing={1.25}>
                          <Box>
                            {isTextEnv ? (
                              <TextTrajectoryViewer
                                episode={episodeData}
                                episodeBadgeLabel={`Episode ${getDisplayEp(episodeIdx)}`}
                                compact
                                trajectoryColor={getEpisodeColor(episodeIdx)}
                              />
                            ) : (
                              getVideoElement(episodeData, episodeIdx, true)
                            )}
                          </Box>
                          <Box sx={{ display: 'flex', alignItems: 'center', p: 0.5, borderRadius: 1, cursor: 'pointer', '&:hover': { backgroundColor: 'action.hover' } }} onClick={() => setChosenId(id)}>
                            <Radio checked={chosenId === id} onChange={() => setChosenId(id)} size="small" sx={{ p: 0.5 }} />
                            <Typography variant="body2" sx={{ ml: 0.5 }}>Episode {getDisplayEp(episodeIdx)}</Typography>
                          </Box>
                        </Stack>
                      </Paper>
                    </Grid>
                  );
                })}
              </Grid>
            </Box>
            <Box sx={{ display: 'flex', justifyContent: 'center', mt: 2 }}>
              <Button variant="contained" onClick={handleComparison} disabled={!chosenId} size="small">Submit Selection</Button>
            </Box>
          </Box>
        );

      case 'user_demo': {
        const data = (selectionData as any).data || {};
        const trajectory: UserDemoTrajectory | null = data?.trajectory ?? null;
        const trajectoryId: string | undefined = trajectory?.id ?? data?.trajectoryId;
        const pointIndex =
          typeof data?.pointIndex === 'number' && Number.isFinite(data.pointIndex)
            ? data.pointIndex
            : null;

        if (!trajectory) {
          return (
            <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%' }}>
              <Typography variant="body2" color="text.secondary">Select a user-generated demo to preview.</Typography>
            </Box>
          );
        }

        const rawVideoPath: string | undefined = data?.raw?.videoPath;
        const resolvedVideoURL =
          (trajectoryId ? videoURLs.get(trajectoryId) : undefined) ||
          (trajectory?.videoPath ? resolveDemoPath(trajectory.videoPath) : null) ||
          (rawVideoPath ? resolveDemoPath(rawVideoPath) : null);

        const isPaintedTrajectory =
          trajectory.source === 'latent_painter' || trajectory.metadata?.source === 'latent_painter';
        const previewFrames: string[] = Array.isArray(trajectory.metadata?.previewFrames)
          ? trajectory.metadata.previewFrames
          : [];
        const pathPts: number[][] = Array.isArray(trajectory.projection) ? trajectory.projection : [];
        const strokeColor = trajectory.metadata?.color || '#9C27B0';

        const renderPaintedPathMiniMap = () => {
          if (pathPts.length < 2) {
            return (
              <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: 160, bgcolor: 'action.hover', borderRadius: 1.5 }}>
                {loading ? <CircularProgress size={24} /> : 'No video available'}
              </Box>
            );
          }
          const xs = pathPts.map((p) => Number(p[0]));
          const ys = pathPts.map((p) => Number(p[1]));
          const minX = Math.min(...xs);
          const maxX = Math.max(...xs);
          const minY = Math.min(...ys);
          const maxY = Math.max(...ys);
          const spanX = Math.max(maxX - minX, 1e-4);
          const spanY = Math.max(maxY - minY, 1e-4);
          const pad = 20;
          const w = 320;
          const h = 150;
          const toSvgX = (x: number) => pad + ((x - minX) / spanX) * (w - 2 * pad);
          const toSvgY = (y: number) => h - pad - ((y - minY) / spanY) * (h - 2 * pad);
          const polyPoints = pathPts.map((p) => `${toSvgX(p[0]).toFixed(1)},${toSvgY(p[1]).toFixed(1)}`).join(' ');
          const startPt = pathPts[0];
          const endPt = pathPts[pathPts.length - 1];
          return (
            <Box
              sx={{
                borderRadius: 1.5,
                bgcolor: '#f8fafc',
                border: '1px solid',
                borderColor: 'divider',
                p: 1,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
              }}
            >
              <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', maxHeight: 150, display: 'block' }}>
                <polyline
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth="3.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  points={polyPoints}
                />
                <circle cx={toSvgX(startPt[0])} cy={toSvgY(startPt[1])} r="5" fill="#262626" stroke="#fff" strokeWidth="1.5" />
                <rect
                  x={toSvgX(endPt[0]) - 4.5}
                  y={toSvgY(endPt[1]) - 4.5}
                  width="9"
                  height="9"
                  rx="1.5"
                  fill={strokeColor}
                  stroke="#1f2937"
                  strokeWidth="1.5"
                />
              </svg>
              <Typography variant="caption" color="text.secondary">
                Inverse-projected trajectory ({pathPts.length} steps · start [{startPt[0].toFixed(2)}, {startPt[1].toFixed(2)}] → end [{endPt[0].toFixed(2)}, {endPt[1].toFixed(2)}])
              </Typography>
            </Box>
          );
        };

        const handleUsePaintedAsDemo = () => {
          if (!trajectory.demoFile) return;
          const demoEpisode: Episode = {
            env_name: appState.selectedExperiment.env_id,
            benchmark_type: 'generated',
            benchmark_id: -1,
            checkpoint_step: -1,
            episode_num: Date.now(),
          } as any;
          const fb: Feedback = {
            feedback_type: FeedbackType.Demonstrative,
            targets: [
              {
                target_id: `painted_demo_${trajectory.id}`,
                reference: demoEpisode,
                path: trajectory.demoFile,
                origin: 'online',
                timestamp: Date.now(),
              } as any,
            ],
            granularity: 'episode',
            timestamp: Date.now(),
            session_id: appState.sessionId,
            demonstration_path: trajectory.demoFile,
          } as any;
          submitFeedback(fb);
        };

        const handleRatePaintedTrajectory = () => {
          if (!trajectory.demoFile) return;
          const demoEpisode: Episode = {
            env_name: appState.selectedExperiment.env_id,
            benchmark_type: 'generated',
            benchmark_id: -1,
            checkpoint_step: -1,
            episode_num: Date.now(),
          } as any;
          const fb: Feedback = {
            feedback_type: FeedbackType.Evaluative,
            targets: [
              {
                target_id: `painted_eval_${trajectory.id}`,
                reference: demoEpisode,
                path: trajectory.demoFile,
                origin: 'online',
                timestamp: Date.now(),
              } as any,
            ],
            granularity: 'episode',
            timestamp: Date.now(),
            session_id: appState.sessionId,
            score: value,
            demonstration_path: trajectory.demoFile,
          } as any;
          submitFeedback(fb);
        };

        const handleDiscardPaintedTrajectory = () => {
          if (trajectory.id) {
            activeLearningDispatch({ type: 'REMOVE_USER_GENERATED_TRAJECTORY', payload: trajectory.id });
          }
          activeLearningDispatch({ type: 'SET_SELECTION', payload: [] });
        };

        return (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
              <Typography variant="h6">{title}</Typography>
              {isPaintedTrajectory && (
                <Button size="small" color="inherit" variant="text" onClick={handleDiscardPaintedTrajectory}>
                  Discard
                </Button>
              )}
            </Box>
            <Paper elevation={2} sx={{ p: 2, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
              {trajectory.metadata?.textTrajectory ? (
                <TextTrajectoryViewer
                  directTrajectory={trajectory.metadata.textTrajectory}
                  selectedStep={pointIndex ?? undefined}
                  trajectoryColor={trajectory.metadata?.color || '#FF6B35'}
                  episodeBadgeLabel="User Text Demo"
                />
              ) : resolvedVideoURL ? (
                <>
                  <video
                    key={trajectoryId}
                    controls
                    style={{ width: '100%', borderRadius: 8, display: userDemoVideoStatus === 'error' ? 'none' : 'block' }}
                    src={resolvedVideoURL}
                    ref={attachUserDemoVideoRef}
                    onLoadStart={() => setUserDemoVideoStatus('loading')}
                    onCanPlay={() => setUserDemoVideoStatus('ready')}
                    onLoadedData={() => setUserDemoVideoStatus('ready')}
                    onError={() => setUserDemoVideoStatus('error')}
                  >
                    Your browser does not support the video tag.
                  </video>
                  {userDemoVideoStatus === 'loading' && (
                    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', py: 4 }}>
                      <Stack spacing={1} alignItems="center">
                        <CircularProgress size={24} />
                        <Typography variant="body2" color="text.secondary">Preparing video preview…</Typography>
                      </Stack>
                    </Box>
                  )}
                  {userDemoVideoStatus === 'error' && (
                    previewFrames.length > 0 ? (
                      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 1 }}>
                        {previewFrames.slice(0, 6).map((src, fIdx) => (
                          <Box
                            key={`paint-frame-${fIdx}`}
                            component="img"
                            src={src}
                            alt={`Inverse-projected step ${fIdx + 1}`}
                            sx={{ width: '100%', aspectRatio: '4 / 3', objectFit: 'cover', borderRadius: 1, display: 'block' }}
                          />
                        ))}
                      </Box>
                    ) : (
                      renderPaintedPathMiniMap()
                    )
                  )}
                </>
              ) : previewFrames.length > 0 ? (
                <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 1 }}>
                  {previewFrames.slice(0, 6).map((src, fIdx) => (
                    <Box
                      key={`paint-frame-${fIdx}`}
                      component="img"
                      src={src}
                      alt={`Inverse-projected step ${fIdx + 1}`}
                      sx={{ width: '100%', aspectRatio: '4 / 3', objectFit: 'cover', borderRadius: 1, display: 'block' }}
                    />
                  ))}
                </Box>
              ) : isPaintedTrajectory ? (
                renderPaintedPathMiniMap()
              ) : (
                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: 200, bgcolor: 'action.hover' }}>
                  {loading ? <CircularProgress size={24} /> : 'No video available'}
                </Box>
              )}
              <Stack spacing={0.5}>
                {trajectory.totalReward !== undefined && (
                  <Typography variant="body2">Total reward: {Number(trajectory.totalReward ?? 0).toFixed(2)}</Typography>
                )}
                {isPaintedTrajectory ? (
                  <Typography variant="caption" color="text.secondary">
                    {isEnvMapMethod(trajectory.metadata?.projectionMethod)
                      ? 'Direct 2D coordinate reconstruction'
                      : `Learned inverse projection (${trajectory.metadata?.projectionMethod || 'PCA'})`}
                    {trajectory.metadata?.obsDim ? ` · obs ${trajectory.metadata.obsDim}D` : ''}
                    {trajectory.metadata?.actionDim ? `, act ${trajectory.metadata.actionDim}D` : ''}
                  </Typography>
                ) : (
                  trajectory.metadata?.source && (
                    <Typography variant="body2" color="text.secondary">
                      Source: {trajectory.metadata.source}
                    </Typography>
                  )
                )}
                {pointIndex !== null && (
                  <Typography variant="body2" color="text.secondary">
                    Selected step: {pointIndex}
                  </Typography>
                )}
              </Stack>
              {resolvedVideoURL && userDemoVideoStatus === 'ready' && (
                <Button
                  size="small"
                  variant="outlined"
                  href={resolvedVideoURL}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Open Video in New Tab
                </Button>
              )}
            </Paper>

            {isPaintedTrajectory && trajectory.demoFile && (
              <Box sx={{ ...sectionCardSx, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1 }}>
                  <Typography variant="subtitle2">Create Training Data</Typography>
                  <Button variant="contained" size="small" color="secondary" onClick={handleUsePaintedAsDemo}>
                    Use as Demonstration
                  </Button>
                </Box>
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} alignItems={{ xs: 'stretch', sm: 'center' }}>
                  <Stack direction="row" spacing={1} alignItems="center" sx={{ flex: 1, maxWidth: 520, mx: 'auto', width: '100%' }}>
                    <ThumbDown sx={{ cursor: 'pointer' }} fontSize="small" onClick={() => setValue((v) => Math.max(0, v - 1))} />
                    <Slider value={value} min={0} max={10} step={1} marks size="small" valueLabelDisplay="auto" onChange={(_, v) => setValue(v as number)} sx={evalSliderSx as any} />
                    <ThumbUp sx={{ cursor: 'pointer' }} fontSize="small" onClick={() => setValue((v) => Math.min(10, v + 1))} />
                    <Typography variant="body2" sx={{ minWidth: 36, textAlign: 'center' }}>{value}/10</Typography>
                  </Stack>
                  <Button variant="outlined" size="small" onClick={handleRatePaintedTrajectory}>
                    Submit Rating
                  </Button>
                </Stack>
              </Box>
            )}
          </Box>
        );
      }

      case 'state': {
        let episode: Episode;
        let episodeIdx: number;
        let episodeLength: number;

        if (isTileHoverActive && tileHoverEpisodeIdx !== null) {
          episodeIdx = tileHoverEpisodeIdx;
          episode = allEpisodes[episodeIdx];
          episodeLength = getEpisodeLength(episodeIdx);
        } else {
          const stateData: any = (selectionData as any).data[0];
          if (typeof stateData === 'number') {
            episodeIdx = stateData;
            episode = allEpisodes[episodeIdx];
            episodeLength = getEpisodeLength(episodeIdx);
          } else {
            episodeIdx = stateData.episode;
            episode = allEpisodes[episodeIdx];
            episodeLength = getEpisodeLength(episodeIdx);
          }
        }
        if (!episode) return <Typography color="error">Episode {episodeIdx} not found</Typography>;

        const maxEpisodeStep = Math.max(0, episodeLength - 1);
        const clampStep = (step: number) => Math.max(0, Math.min(step, maxEpisodeStep));
        const shownStep = isTileHoverActive
          ? clampStep(tileHoverDisplayStep)
          : activeDisplayStep;
        const isFiniteStep = (stepValue: number | null): stepValue is number =>
          typeof stepValue === 'number' && Number.isFinite(stepValue);
        const effectiveCorrectionStep = isFiniteStep(correctionStep)
          ? clampStep(correctionStep)
          : null;
        const correctionStepDisplay = effectiveCorrectionStep !== null
          ? effectiveCorrectionStep
          : '–';
        const updateSelectedStep = (nextStep: number) => {
          if (isTileHoverActive) return;
          const clamped = clampStep(nextStep);
          setHoverPreviewStep(null);
          if (clamped !== selectedStepRef.current) {
            setSelectedStep(clamped);
          }
          if (selectionData.type === 'state') {
            scheduleStateSelectionSync(episodeIdx, clamped, currentStateData, false);
          }
        };

        return (
          <Box sx={{ display: 'flex', flexDirection: 'column' }}>
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 2, gap: 1 }}>
              <Typography variant="h6">
                {isTileHoverActive ? `Previewing Episode ${getDisplayEp(episodeIdx)}` : title}
              </Typography>
              {isTileHoverActive && (
                <Box
                  sx={{
                    px: 1,
                    py: 0.3,
                    borderRadius: 1,
                    fontSize: '0.72rem',
                    fontWeight: 600,
                    bgcolor: (theme) => alpha(theme.palette.primary.main, 0.12),
                    color: 'primary.main',
                    border: (theme) => `1px solid ${alpha(theme.palette.primary.main, 0.35)}`,
                  }}
                >
                  Synced 2s Flow
                </Box>
              )}
            </Box>

            {/* Browser-side MuJoCo preview when compatible state data exists; video remains the fallback. */}
            <Box sx={{
              display: 'flex',
              justifyContent: 'center',
              alignItems: 'center',
              minHeight: !isTileHoverActive && showCorrectionInterface && useWebRTCCorrection ? 'min(200px, 25vh)' : 'min(280px, 35vh)',
              mb: 2
            }}>
              <Box sx={{ width: '100%' }}>
                {isTextEnv ? (
                  <TextTrajectoryViewer
                    episode={episode}
                    episodeBadgeLabel={`Episode ${getDisplayEp(episodeIdx)}`}
                    selectedStep={shownStep}
                    onStepChange={updateSelectedStep}
                    trajectoryColor={getEpisodeColor(episodeIdx)}
                    fallback={getVideoElement(episode, episodeIdx, false, true, shownStep, episodeLength)}
                  />
                ) : isBrowserMujocoEnvironment(episode.env_name) ? (
                  <React.Suspense fallback={getVideoElement(episode, episodeIdx, false, true, shownStep, episodeLength)}>
                    <MujocoTrajectoryViewer
                      episode={episode}
                      backgroundEpisodes={allEpisodes}
                      selectedStep={shownStep}
                      onStepChange={updateSelectedStep}
                      fallback={getVideoElement(episode, episodeIdx, false, true, shownStep, episodeLength)}
                      trajectoryColor={getEpisodeColor(episodeIdx)}
                      getBackgroundTrajectoryColor={getEpisodeTrajectoryColor}
                      viewerRef={mujocoViewerHandleRef}
                      onEpisodeReady={(readyEp) => {
                        if (
                          isTileHoverActiveRef.current &&
                          readyEp.episode_num === episode.episode_num
                        ) {
                          markEpisodeTileHoverMediaReady(tileHoverSnapshot.token);
                        }
                      }}
                    />
                  </React.Suspense>
                ) : (
                  getVideoElement(episode, episodeIdx, false, true, shownStep, episodeLength)
                )}
              </Box>
            </Box>

            {/* Timeline controls */}
            <Box sx={{ ...sectionCardSx, flexShrink: 0 }}>
              {!isTileHoverActive && (
                <Box sx={toolbarSx}>
                  <Stack direction="row" spacing={1} alignItems="center">
                    {currentPlaying === episodeIdx && (
                      <Box sx={{ display: 'flex', alignItems: 'center', backgroundColor: '#4CAF50', color: 'white', px: 1, py: 0.25, borderRadius: 1, fontSize: '0.75rem', gap: 0.5 }}>
                        <PlayArrow sx={{ fontSize: '0.875rem' }} /> Playing
                      </Box>
                    )}
                  </Stack>
                  <Button
                    variant="outlined"
                    size="small"
                    onClick={() => {
                      setShowCorrectionInterface((prev) => {
                        const next = !prev;
                        if (next) {
                          setIsCorrectionStepManual(true);
                        } else {
                          setIsCorrectionStepManual(false);
                        }
                        return next;
                      });
                    }}
                  >
                    <ModeEdit />
                    {showCorrectionInterface
                      ? 'Back to Selection'
                      : `Correct at Step ${correctionStepDisplay}`}
                  </Button>
                </Box>
              )}

              <Box sx={{ mt: isTileHoverActive ? 0 : 1 }} ref={timelineContainerRef}>
                <TimelineComponent
                  selectedEpisode={episodeIdx}
                  selectedStep={shownStep}
                  stepForCorrection={isTileHoverActive ? null : effectiveCorrectionStep}
                  interactionLocked={isTileHoverActive || showCorrectionInterface}
                  onClose={() => { /* inline usage: no-op */ }}
                  onStepHover={(newStep) => {
                    if (isTileHoverActive || showCorrectionInterface || currentPlaying === episodeIdx) return;
                    if (newStep === null) {
                      setHoverPreviewStep(null);
                      return;
                    }
                    const clamped = clampStep(newStep);
                    setHoverPreviewStep((prev) => (prev === clamped ? prev : clamped));
                  }}
                  onCorrectionStepSelect={(newStep) => {
                    if (isTileHoverActive) return;
                    const clamped = clampStep(newStep);
                    if (currentPlaying === episodeIdx) {
                      const playingVideo = videoRefs.current[episodeIdx];
                      if (playingVideo) {
                        try { playingVideo.pause(); } catch { /* noop */ }
                      }
                      setCurrentPlaying(null);
                    }
                    setHoverPreviewStep(null);
                    setCorrectionStep(clamped);
                    setIsCorrectionStepManual(true);
                    setSelectedStep(clamped);
                    syncVideoElementToStep(videoRefs.current[episodeIdx] ?? null, episodeIdx, clamped);
                    if (selectionData.type === 'state') {
                      scheduleStateSelectionSync(episodeIdx, clamped, currentStateData, true);
                    }
                  }}
                  width={Math.max(280, timelineWidth)}
                  height={218}
                  variant="inline"
                  showClose={false}
                />
                <Typography
                  variant="caption"
                  sx={{ display: 'block', mt: 0.5, textAlign: 'center', color: 'text.secondary' }}
                >
                  Trajectory step: {shownStep} / {maxEpisodeStep}
                </Typography>
              </Box>
            </Box>

            {/* Rating vs Correction (hidden during transient hover preview so underlying selection is preserved) */}
            {isTileHoverActive ? (
              <Typography
                variant="caption"
                color="text.secondary"
                align="center"
                sx={{ mt: 1.5 }}
              >
                Click the episode tile to select and rate this episode
              </Typography>
            ) : showCorrectionInterface ? (
              !useWebRTCCorrection ? (
                <Box sx={{ ...sectionCardSx, display: 'flex', flexDirection: 'column', alignItems: 'center', flexShrink: 0 }}>
                  <Typography variant="subtitle2" sx={{ mb: 1.5 }}>Correct behavior at Step {correctionStepDisplay}</Typography>
                  <Button variant="contained" size="medium" onClick={() => setUseWebRTCCorrection(true)} disabled={loading}>Start Correction Demo</Button>
                </Box>
              ) : (
                <Box sx={{
                  ...sectionCardSx,
                  minHeight: 300,
                  display: 'flex',
                  flexDirection: 'column'
                }}>
                  <WebRTCDemoComponent
                    sessionId={`${appState.sessionId}_correction`}
                    experimentId={appState.selectedExperiment.id.toString()}
                    environmentId={appState.selectedExperiment.env_id}
                    checkpoint={parseCheckpoint(appState.selectedCheckpoint) ?? undefined}
                    benchmarkId={episode.benchmark_id}
                    episodeNum={episode.episode_num}
                    startId={episode.start_id ?? activeLearningState.selectedStartId ?? 0}
                    step={effectiveCorrectionStep ?? selectedStep}
                    projectionMethod={
                      !hasSpatialEnvMap(appState.selectedExperiment.env_id) &&
                      isEnvMapMethod(activeLearningState.embeddingMethod)
                        ? 'PCA'
                        : activeLearningState.embeddingMethod || 'PCA'
                    }
                    isSubmitting={savingDemo}
                    onSubmit={async (submitPayload?: Record<string, any>) => {
                      const trajectory = await saveDemoAndIntegrate(`${appState.sessionId}_correction`, 'correction', {
                        episode: episode.episode_num,
                        step: effectiveCorrectionStep ?? selectedStep,
                      }, submitPayload);
                      const fb: Feedback = {
                        feedback_type: FeedbackType.Corrective,
                        targets: [{
                          target_id: `state_${episode.episode_num}_${effectiveCorrectionStep ?? selectedStep}`,
                          reference: episode,
                          origin: 'online',
                          timestamp: Date.now(),
                          step: effectiveCorrectionStep ?? selectedStep,
                        }],
                        granularity: 'state',
                        timestamp: Date.now(),
                        session_id: appState.sessionId,
                        correction: `Demo correction from episode ${episode.episode_num}, step ${effectiveCorrectionStep ?? selectedStep}`,
                        correction_path: trajectory?.demoFile ?? null,
                      } as any;
                      submitFeedback(fb);
                    }}
                    onCancel={() => { setUseWebRTCCorrection(false); setShowCorrectionInterface(false); }}
                  />
                </Box>
              )
            ) : (
              <Box sx={{ ...sectionCardSx, mt: 2 }}>
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} alignItems={{ xs: 'stretch', sm: 'center' }}>
                  <Stack direction="row" spacing={1} alignItems="center" sx={{ flex: 1, maxWidth: 560, mx: 'auto', width: '100%' }}>
                    <ThumbDown sx={{ cursor: 'pointer' }} fontSize="small" onClick={() => setValue((v) => Math.max(0, v - 1))} />
                    <Slider value={value} min={0} max={10} step={1} marks size="small" valueLabelDisplay="auto" onChange={(_, v) => setValue(v as number)} sx={evalSliderSx as any} />
                    <ThumbUp sx={{ cursor: 'pointer' }} fontSize="small" onClick={() => setValue((v) => Math.min(10, v + 1))} />
                    <Typography variant="body2" sx={{ minWidth: 36, textAlign: 'center' }}>{value}/10</Typography>
                  </Stack>
                  <Button variant="contained" size="small" onClick={handleRate}>Submit Rating</Button>
                </Stack>
              </Box>
            )}
          </Box>
        );
      }

      case 'cluster': {
        const clusterLabel = String((selectionData as any).label || 'Cluster');
        const formattedClusterHeading = /\bcluster\b/i.test(clusterLabel)
          ? clusterLabel
          : `Cluster ${clusterLabel}`;
        const clusterIndices: number[] = (selectionData as any).data;
        const maxSegmentsToShow = 9;
        return (
          <Box sx={{ display: 'flex', flexDirection: 'column' }}>
            <Typography variant="h6" gutterBottom>
              {formattedClusterHeading} Selected ({clusterIndices.length} states
              {totalClusterSegments > 0
                ? `, ${totalClusterSegments} ${totalClusterSegments === 1 ? 'segment' : 'segments'}`
                : ''})
            </Typography>
            <Box sx={{ mb: 2 }}>
              <Box
                sx={{
                  display: 'grid',
                  gridTemplateColumns: {
                    xs: '1fr',
                    sm: 'repeat(2, minmax(0, 1fr))',
                    md: 'repeat(3, minmax(0, 1fr))',
                  },
                  gap: 1,
                  mb: 1,
                }}
              >
                {clusterFrameSamples.map((sample, index) => (
                  <Box
                    key={`cluster-segment-${selectionInstance}-${sample.episodeKey}-${sample.startStep}-${sample.endStep}-${index}`}
                    sx={{
                      borderRadius: 1,
                      overflow: 'hidden',
                      border: '1px solid',
                      borderColor: 'divider',
                      bgcolor: 'background.default',
                    }}
                  >
                    {isTextEnv ? (
                      <Box
                        sx={{
                          p: 1,
                          minHeight: 130,
                          maxHeight: 175,
                          overflowY: 'auto',
                          bgcolor: '#f8fafc',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 0.5,
                        }}
                      >
                        {clusterTextStates[index]?.available ? (
                          <>
                            <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 0.5, flexWrap: 'wrap' }}>
                              <Typography variant="caption" sx={{ fontWeight: 700, color: '#334155', fontSize: '0.66rem' }}>
                                {clusterTextStates[index].stage_label}
                              </Typography>
                              {clusterTextStates[index].strategy_label && (
                                <Typography
                                  variant="caption"
                                  sx={{
                                    px: 0.6,
                                    py: 0.05,
                                    borderRadius: 0.75,
                                    bgcolor: '#e2e8f0',
                                    color: '#0f172a',
                                    fontWeight: 700,
                                    fontSize: '0.62rem',
                                  }}
                                >
                                  {clusterTextStates[index].strategy_label}
                                </Typography>
                              )}
                            </Box>
                            <Typography variant="body2" sx={{ fontSize: '0.73rem', color: '#0f172a', lineHeight: 1.35 }}>
                              {clusterTextStates[index].new_chunk ||
                                clusterTextStates[index].prompt ||
                                '(Initial prompt state)'}
                            </Typography>
                          </>
                        ) : (
                          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 1 }}>
                            <CircularProgress size={18} />
                          </Box>
                        )}
                      </Box>
                    ) : clusterFrameImages[index] ? (
                      <Box
                        component="img"
                        src={clusterFrameImages[index]}
                        alt={formatClusterSegmentCaption(sample, 'long')}
                        sx={{
                          width: '100%',
                          height: 'clamp(120px, 12vh, 160px)',
                          objectFit: 'cover',
                          display: 'block',
                        }}
                      />
                    ) : (
                      <Box
                        sx={{
                          width: '100%',
                          height: 'clamp(120px, 12vh, 160px)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: 'text.secondary',
                        }}
                      >
                        <ImageIcon sx={{ fontSize: 30 }} />
                      </Box>
                    )}
                    <Typography variant="caption" sx={{ display: 'block', textAlign: 'center', py: 0.25 }}>
                      {formatClusterSegmentCaption(sample, 'long')}
                    </Typography>
                  </Box>
                ))}
              </Box>
              {totalClusterSegments > maxSegmentsToShow && (
                <Typography variant="body2" color="text.secondary">
                  + {totalClusterSegments - maxSegmentsToShow} more segments not shown
                </Typography>
              )}
            </Box>
            <Box sx={{ ...sectionCardSx, mt: 2 }}>
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} alignItems={{ xs: 'stretch', sm: 'center' }}>
                <Stack direction="row" spacing={1} alignItems="center" sx={{ flex: 1, maxWidth: 560, mx: 'auto', width: '100%' }}>
                  <ThumbDown sx={{ cursor: 'pointer' }} onClick={() => setValue((v) => Math.max(0, v - 1))} />
                  <Slider value={value} min={0} max={10} step={1} marks valueLabelDisplay="auto" onChange={(_, v) => setValue(v as number)} sx={evalSliderSx as any} />
                  <ThumbUp sx={{ cursor: 'pointer' }} onClick={() => setValue((v) => Math.min(10, v + 1))} />
                  <Typography sx={{ minWidth: 36, textAlign: 'center' }}>{value}/10</Typography>
                </Stack>
                <Button variant="contained" onClick={handleClusterRate}>Submit Cluster Rating</Button>
              </Stack>
              <Typography variant="caption" display="block" sx={{ mt: 1, textAlign: 'center' }}>
                Rating applies to all {clusterIndices.length} states in the cluster
              </Typography>
            </Box>
          </Box>
        );
      }

      case 'coordinate': {
        const coordinate = (selectionData as any).data[0];
        return (
          <Box sx={{ display: 'flex', flexDirection: 'column' }}>
            <Typography variant="h6" gutterBottom fontSize="0.95rem">Generate Demo from New State</Typography>
            {!isTextEnv && (
              <Box sx={{ display: 'flex', justifyContent: 'center', mb: 2 }}>
                <Box sx={{
                  width: '100%',
                  maxWidth: useWebRTC ? 'min(320px, 50vw)' : 'min(420px, 60vw)',
                  aspectRatio: '16/9',
                  backgroundColor: 'rgba(0,0,0,0.05)',
                  borderRadius: 2,
                  overflow: 'hidden',
                  position: 'relative',
                  border: '3px solid #FF6B35',
                  mx: 'auto'
                }}>
                  {coordinateFrameImage ? (
                    <img src={coordinateFrameImage} alt={`Predicted state frame for coordinate [${coordinate.x.toFixed(2)}, ${coordinate.y.toFixed(2)}]`} style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
                  ) : (
                    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', bgcolor: 'rgba(0,0,0,0.05)' }}>
                      {loading ? <CircularProgress size={24} /> : <ImageIcon sx={{ fontSize: 60, color: 'text.secondary' }} />}
                    </Box>
                  )}
                  <Box sx={{ position: 'absolute', top: 6, left: 6, backgroundColor: '#FF6B35', color: 'white', borderRadius: 1, px: 1, py: 0.3, fontSize: '0.7rem' }}>Predicted State</Box>
                </Box>
              </Box>
            )}
            {isTextEnv && !useWebRTC && (
              <Box sx={{ p: 1.5, mb: 1.5, borderRadius: 2, bgcolor: '#f8fafc', border: '1px solid #cbd5e1' }}>
                <Typography variant="body2" sx={{ fontSize: '0.8rem', color: '#334155' }}>
                  Selected 2D projection coordinate <strong>[{coordinate.x.toFixed(2)}, {coordinate.y.toFixed(2)}]</strong>. Start an interactive text trajectory session to compose a response chunk-by-chunk in the browser.
                </Typography>
              </Box>
            )}
            <Box sx={{
              minHeight: useWebRTC ? 300 : 60
            }}>
              {!useWebRTC ? (
                <Box sx={{ display: 'flex', justifyContent: 'center', mt: 1 }}>
                  <Button variant="contained" onClick={() => setUseWebRTC(true)} disabled={loading} size="small">Start Demo</Button>
                </Box>
              ) : (
                <WebRTCDemoComponent
                  sessionId={appState.sessionId}
                  experimentId={appState.selectedExperiment.id.toString()}
                  environmentId={appState.selectedExperiment.env_id}
                  checkpoint={parseCheckpoint(appState.selectedCheckpoint) ?? undefined}
                  coordinate={coordinate}
                  startId={activeLearningState.selectedStartId ?? 0}
                  projectionMethod={
                    !hasSpatialEnvMap(appState.selectedExperiment.env_id) &&
                    isEnvMapMethod(activeLearningState.embeddingMethod)
                      ? 'PCA'
                      : activeLearningState.embeddingMethod || 'PCA'
                  }
                  isSubmitting={savingDemo}
                  onSubmit={(submitPayload?: Record<string, any>) => submitDemo({ coordinate }, submitPayload)}
                  onCancel={() => setUseWebRTC(false)}
                />
              )}
            </Box>
          </Box>
        );
      }

      default:
        return <Typography>Unsupported selection type: {(selectionData as any).type}</Typography>;
    }
  };

  return (
    <OnboardingHighlight stepId="provide-feedback" pulse preserveLayout>
      <Box ref={containerRef} sx={shellSx}>
        {loading && (
          <Box sx={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', bgcolor: 'rgba(255,255,255,0.6)', zIndex: 10 }}>
            <CircularProgress size={24} />
          </Box>
        )}
        {renderContent()}
      </Box>
    </OnboardingHighlight>
  );
};

export default MergedSelectionFeedback;
