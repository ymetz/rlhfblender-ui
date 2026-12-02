import React, { useRef, useState, useEffect, useCallback } from 'react';
import {
    Button,
    Box,
    Typography,
    CircularProgress,
    Alert,
    Tooltip,
    IconButton,
    Paper,
    Chip,
    Popover,
    Slider
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import BrushIcon from '@mui/icons-material/Brush';
import CloseIcon from '@mui/icons-material/Close';
import DeleteIcon from '@mui/icons-material/Delete';
import TuneIcon from '@mui/icons-material/Tune';
//import RebaseEditIcon from '@mui/icons-material/RebaseEdit';
import { styled, useTheme, alpha } from '@mui/material/styles';
import * as d3 from 'd3';
import axios from 'axios';
import { useActiveLearningState, useActiveLearningDispatch, UserDemoTrajectory } from '../ActiveLearningContext';
import { useAppState } from '../AppStateContext';
import {
    SelectedState,
    SelectedCoordinate,
    SelectedCluster,
    SelectionItem
} from './types/stateSequenceProjectionTypes';
import {
    extractSegments,
    mergeSegments
} from './utils/stateSequenceProjectionHelpers';
import {
    getEpisodeDisplayNumber,
    getFallbackColor,
    orderEpisodesBySimilarity,
} from './utils/trajectoryColors';
import { OnboardingHighlight } from './OnboardingSystem';
import { ColorLegend, GlyphLegend, Legend, ObjectLegend } from './components/ProjectionLegends';
import StateQueryBar, { AnchorStateInfo } from './components/StateQueryBar';
import { drawStateSpaceVisualization, QueryCanvasHighlight } from './utils/drawStateSpace';
import {
    ENV_MAP_METHOD,
    getSpatialEnvSpec,
    hasSpatialEnvMap,
    isEnvMapMethod,
    isSpatialEnvMapActive,
} from './utils/spatialEnvBackdrops';
import {
    BackendQueryContext,
    QUERY_ACCENT_COLOR,
    QueryEvaluationResult,
    StructuredQueryAST,
    buildLiveQueryContext,
    createClauseId,
    evaluateStructuredQuery,
} from './utils/stateQueryEngine';
import {
    ActionSpaceSpec,
    DECISION_DIVERGENCE_ACCENT,
    DEFAULT_UNSELECTED_TRAJECTORY_STYLE,
    UNSELECTED_TRAJECTORY_STYLE_OPTIONS,
    UnselectedTrajectoryStyle,
    resolveActionSpaceSpec,
} from './utils/actionEdgeEncoding';
import {
    ActionGlyphEncodingMode,
    DEFAULT_DIVERGENCE_THRESHOLD,
    DecisionPointHotspot,
    DivergenceMetricFocus,
    TrajectoryDifferenceAnalysis,
    computeTrajectoryDifferenceAnalysis,
} from './utils/trajectoryDifference';
import { clearCanvasImageCache } from './utils/canvasCache';
import { computeUserTrajectorySignature } from './utils/trajectorySignature';
import {
    DEFAULT_VSUP_COLOR_SCALE,
    VSUP_COLOR_SCALE_OPTIONS,
    VsupColorScaleId,
    getContinuousVsupRgba,
} from './utils/vsupColors';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import AccountTreeOutlinedIcon from '@mui/icons-material/AccountTreeOutlined';
import TimelineOutlinedIcon from '@mui/icons-material/TimelineOutlined';
import { buildEpisodeKeepMask } from '../trajectoryDisplayLimit';
import { postCached } from '../utils/cachedPostRequests';
import { parseCheckpoint } from '../checkpoint';
import {
    beginEpisodeTileHover,
    emitEpisodeTileHoverFrame,
    endEpisodeTileHover,
    isEpisodeTileHoverMediaReady,
    readEpisodeTileLiveProgress,
} from './utils/episodeTileHoverSync';
import {
    isBrowserLunarLanderEnvironment,
    isTextTrajectoryEnvironment,
} from './demoEnvironment';
import ReasoningTrajectoryGraph from './components/ReasoningTrajectoryGraph';
import { CompactTextTrajectory } from './utils/reasoningGraphLayout';
import { fetchTextTrajectory } from './TextTrajectoryViewer';

type LastDrawParams = {
    data: number[][];
    labels: any[];
    actionData: any[];
    actionSpaceSpec: ActionSpaceSpec | null;
    differenceAnalysis: TrajectoryDifferenceAnalysis | null;
    doneData: any[];
    labelInfos: any[];
    episodeIndices: number[];
    gridData: { prediction_image: string | null; uncertainty_image: string | null; bounds: any };
    predictedRewards: any[];
    predictedUncertainties: any[];
    segments: any[];
};

// Styled components
const EmbeddingWrapper = styled(Box)(() => ({
    display: 'flex',
    flexDirection: 'column',
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    width: '100%',
    height: '100%',
    position: 'relative',
}));

const EmbeddingContainer = styled(Box)(() => ({
    flexGrow: 1,
    position: 'relative',
    width: '100%',
    height: '100%',
    minHeight: '300px', // Fallback minimum height
    minWidth: '240px',  // Fallback minimum width
}));

const StateSequenceProjection = (props: any) => {
    // Get state and dispatch from context
    const activeLearningState = useActiveLearningState();
    const activeLearningDispatch = useActiveLearningDispatch();
    const appState = useAppState();
    const theme = useTheme();
    const currentEnvId = appState.selectedExperiment?.env_id || '';
    const isTextEnv = isTextTrajectoryEnvironment(currentEnvId);
    const [textVizMode, setTextVizMode] = useState<'graph' | 'projection_2d'>('graph');
    const isGraphModeActive = isTextEnv && textVizMode === 'graph';
    const isGraphModeActiveRef = useRef<boolean>(isGraphModeActive);
    isGraphModeActiveRef.current = isGraphModeActive;
    const [semanticAnchorWeight, setSemanticAnchorWeight] = useState<number>(0.55);
    const [textTrajectoriesMap, setTextTrajectoriesMap] = useState<Record<string, CompactTextTrajectory> | null>(null);
    const [graphRedrawSignal, setGraphRedrawSignal] = useState<number>(0);

    // Refs
    const embeddingRef = useRef<HTMLDivElement | null>(null);
    const propsRef = useRef<any>(props);
    propsRef.current = {
        ...props,
        startId: activeLearningState.selectedStartId ?? 0,
        preserveTerminalStep: isTextEnv,
    };

    const [minMaxScale, setMinMaxScale] = useState<[number, number] | null>(null);

    // Component state variables
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [selectedTrajectory, setSelectedTrajectory] = useState<number | null>(null);
    const [selectedState, setSelectedState] = useState<SelectedState | null>(null);
    const [selectedCoordinate, setSelectedCoordinate] = useState<SelectedCoordinate>({ x: null, y: null });
    const [selectedCluster, setSelectedCluster] = useState<SelectedCluster | null>(null);
    const [selectedUserTrajectoryId, setSelectedUserTrajectoryId] = useState<string | null>(null);
    const selectedUserTrajectoryIdRef = useRef<string | null>(null);
    const [selectedUserDemo, setSelectedUserDemo] = useState<UserDemoTrajectory | null>(null);
    const [multiSelectMode, setMultiSelectMode] = useState(false);
    const multiSelectModeRef = useRef(false);
    const [paintModePinned, setPaintModePinned] = useState(false);
    const [altKeyHeld, setAltKeyHeld] = useState(false);
    const [isSavingPaintedTrajectory, setIsSavingPaintedTrajectory] = useState(false);
    const latentPaintMode = paintModePinned || altKeyHeld;
    const paintModeRef = useRef(false);
    const onLatentTrajectoryPaintedRef = useRef<((coordinates: number[][]) => void) | undefined>(undefined);
    const currentSelectionRef = useRef<SelectionItem[]>([]);
    const [segmentSize, setSegmentSize] = useState(50);
    const [maxUncertaintySegments, setMaxUncertaintySegments] = useState(0);
    const selectedTrajectoryRef = useRef<number | null>(null);
    const selectedStateRef = useRef<SelectedState | null>(null);
    const selectedCoordinateRef = useRef<SelectedCoordinate | null>(null);
    const selectedClusterRef = useRef<SelectedCluster | null>(null);
    const lassoPolygonRef = useRef<Array<[number, number]> | null>(null);
    const hoveredEpisodeRef = useRef<number | null>(null);
    const tileHoverFlowRef = useRef<{ episodeIdx: number; progress: number } | null>(null);
    const tileHoverAnimRafRef = useRef<number | null>(null);
    const [actionSpaceSpec, setActionSpaceSpec] = useState<ActionSpaceSpec | null>(null);
    const actionEncodingMode: ActionGlyphEncodingMode =
        activeLearningState.actionEncodingMode === 'absolute' ? 'absolute' : 'difference';
    const actionEncodingModeRef = useRef<ActionGlyphEncodingMode>(actionEncodingMode);
    const vsupColorScale: VsupColorScaleId =
        activeLearningState.vsupColorScale ?? DEFAULT_VSUP_COLOR_SCALE;
    const showRewardContours: boolean =
        activeLearningState.showRewardContours ?? false;
    const unselectedTrajectoryStyle: UnselectedTrajectoryStyle =
        activeLearningState.unselectedTrajectoryStyle ?? DEFAULT_UNSELECTED_TRAJECTORY_STYLE;
    const unselectedTrajectoryStyleRef = useRef<UnselectedTrajectoryStyle>(unselectedTrajectoryStyle);
    unselectedTrajectoryStyleRef.current = unselectedTrajectoryStyle;
    const vsupSettingsRef = useRef<{
        colorScale: VsupColorScaleId;
        showContours: boolean;
    }>({
        colorScale: vsupColorScale,
        showContours: showRewardContours,
    });
    vsupSettingsRef.current = {
        colorScale: vsupColorScale,
        showContours: showRewardContours,
    };
    const [showDecisionPoints, setShowDecisionPoints] = useState<boolean>(true);
    const showDecisionPointsRef = useRef<boolean>(true);
    const [kernelRadiusScale, setKernelRadiusScale] = useState<number>(0.065);
    const [divergenceThreshold, setDivergenceThreshold] = useState<number>(DEFAULT_DIVERGENCE_THRESHOLD);
    const [divergenceFocus, setDivergenceFocus] = useState<DivergenceMetricFocus>('combined');
    const [differenceAnalysisState, setDifferenceAnalysisState] =
        useState<TrajectoryDifferenceAnalysis | null>(null);
    const [diffSettingsAnchorEl, setDiffSettingsAnchorEl] = useState<HTMLElement | null>(null);
    const diffSettingsRef = useRef<{
        kernelRadiusScale: number;
        divergenceThreshold: number;
        focus: DivergenceMetricFocus;
    }>({
        kernelRadiusScale: 0.065,
        divergenceThreshold: DEFAULT_DIVERGENCE_THRESHOLD,
        focus: 'combined',
    });
    diffSettingsRef.current = {
        kernelRadiusScale,
        divergenceThreshold,
        focus: divergenceFocus,
    };
    const zoomedFunctionRef = useRef<((event: any) => void) | null>(null);
    const currentTransformRef = useRef<d3.ZoomTransform | null>(null);
    const zoomBehaviorRef = useRef<any>(null);
    const fitEpisodeInViewRef = useRef<((episodeIdx: number) => void) | null>(null);
    const feedbackHighlightsRef = useRef<{
        episodes: Set<number>;
        states: Set<number>;
        coordinates: Set<string>;
        clustersSignatures?: Set<string>;
        correctionEpisodes?: Set<number>;
    } | null>(null);
    const lastDrawParamsRef = useRef<LastDrawParams | null>(null);
    const lastUserTrajectorySignatureRef = useRef<string>('');
    const userTrajectoryCoordinateTransformRef = useRef<{ sx: number; sy: number; tx: number; ty: number } | null>(null);
    const queryHighlightRef = useRef<QueryCanvasHighlight | null>(null);
    const projectionKeepMaskRef = useRef<boolean[] | null>(null);

    // State / Action / Trajectory Query state
    const [backendQueryContext, setBackendQueryContext] = useState<BackendQueryContext | null>(null);
    const [queryActive, setQueryActive] = useState<boolean>(false);
    const [autoSyncQueryPanel, setAutoSyncQueryPanel] = useState<boolean>(true);
    const [queryAnchorState, setQueryAnchorState] = useState<AnchorStateInfo | null>(null);
    const [queryAst, setQueryAst] = useState<StructuredQueryAST>(() => ({
        target: 'states',
        combinator: 'and',
        trajectoryAgg: 'any_step',
        clauses: [
            {
                id: createClauseId(),
                field: 'predicted_reward',
                operator: 'above',
                reference: 'median',
                value: 0,
                quantile: 0.2,
            },
        ],
    }));

    // Count currently selected trajectories (unique episodes) for multi-select helper text
    const selectedTrajectoriesCount = React.useMemo(() => {
        const sel = (activeLearningState.selection || []) as any[];
        const episodes = new Set<number>();
        for (const item of sel) {
            if (item?.type === 'state' && item.data && typeof item.data.episode === 'number') {
                episodes.add(item.data.episode);
            } else if (item?.type === 'trajectory' && typeof item.data === 'number') {
                episodes.add(item.data);
            }
        }
        return episodes.size;
    }, [activeLearningState.selection]);
    const selectedEpisodesSet = React.useMemo(() => {
        const selection = (activeLearningState.selection || []) as SelectionItem[];
        const episodes = new Set<number>();
        for (const item of selection) {
            if (item?.type === 'state' && item.data && typeof item.data.episode === 'number') {
                episodes.add(item.data.episode);
            } else if (item?.type === 'trajectory' && typeof item.data === 'number') {
                episodes.add(item.data);
            }
        }

        if (typeof selectedTrajectory === 'number') {
            episodes.add(selectedTrajectory);
        }
        if (selectedState && typeof selectedState.episode === 'number') {
            episodes.add(selectedState.episode);
        }

        return episodes;
    }, [activeLearningState.selection, selectedState, selectedTrajectory]);
    const lastLoadedInputKeyRef = useRef<string | null>(null);
    const lastHandledReloadCountRef = useRef<number>(appState.dataReloadCount ?? 0);
    const lastLoadedBenchmarkIdRef = useRef<number | null>(null);
    const loadRequestSeqRef = useRef<number>(0);
    const feedbackHighlights = (activeLearningState as any).feedbackHighlights;
    const highlightedEpisodesSet: Set<number> | undefined = feedbackHighlights?.episodes;
    const correctionEpisodesSet: Set<number> | undefined = feedbackHighlights?.correctionEpisodes;



    // Extract props from activeLearningState
    const {
        viewMode = 'state_space',
        embeddingSequenceLength = 1,
        showEnvBackdrop = true,
    } = activeLearningState;

    const currentSpatialSpec = React.useMemo(() => getSpatialEnvSpec(currentEnvId), [currentEnvId]);
    const supportsEnvMap = Boolean(currentSpatialSpec);
    const effectiveEmbeddingMethod = React.useMemo(() => {
        const raw = String(activeLearningState.embeddingMethod || props.embeddingMethod || ENV_MAP_METHOD);
        if (!supportsEnvMap && isEnvMapMethod(raw)) {
            return 'PCA';
        }
        return raw;
    }, [activeLearningState.embeddingMethod, props.embeddingMethod, supportsEnvMap]);
    const showEnvBackdropRef = useRef<boolean>(showEnvBackdrop);
    showEnvBackdropRef.current = showEnvBackdrop;


    useEffect(() => {
        selectedTrajectoryRef.current = selectedTrajectory;
    }, [selectedTrajectory]);

    const redrawRafRef = useRef<number | null>(null);
    const scheduleCanvasRedraw = useCallback(() => {
        if (redrawRafRef.current !== null) return;
        redrawRafRef.current = window.requestAnimationFrame(() => {
            redrawRafRef.current = null;
            if (isGraphModeActiveRef.current) {
                setGraphRedrawSignal((s) => (s + 1) & 4095);
            }
            if (zoomedFunctionRef.current) {
                const svgNode = embeddingRef.current
                    ? d3.select(embeddingRef.current).select('svg').node()
                    : null;
                const currentTransform = svgNode
                    ? d3.zoomTransform(svgNode as Element)
                    : currentTransformRef.current || d3.zoomIdentity;
                zoomedFunctionRef.current({ transform: currentTransform });
            }
        });
    }, []);

    const stopEpisodeTileFlowAnimation = useCallback((epToClear?: number) => {
        if (tileHoverAnimRafRef.current !== null) {
            window.cancelAnimationFrame(tileHoverAnimRafRef.current);
            tileHoverAnimRafRef.current = null;
        }
        tileHoverFlowRef.current = null;
        endEpisodeTileHover(epToClear);
    }, []);

    const startEpisodeTileFlowAnimation = useCallback(
        (ep: number) => {
            if (tileHoverAnimRafRef.current !== null) {
                window.cancelAnimationFrame(tileHoverAnimRafRef.current);
                tileHoverAnimRafRef.current = null;
            }
            hoveredEpisodeRef.current = ep;
            const hoverToken = beginEpisodeTileHover(ep);
            const durationMs = 2000;
            const maxMediaWaitMs = 2000;
            const hoverEnteredAt = performance.now();
            let playbackStartedAt: number | null = null;
            let lockedToLiveMedia = false;
            let lastProgress = 0;

            tileHoverFlowRef.current = { episodeIdx: ep, progress: 0 };
            emitEpisodeTileHoverFrame(hoverToken, 0);

            zoomedFunctionRef.current?.({
                transform: currentTransformRef.current || d3.zoomIdentity,
            });

            const tick = (now: number) => {
                if (hoveredEpisodeRef.current !== ep) {
                    tileHoverAnimRafRef.current = null;
                    tileHoverFlowRef.current = null;
                    endEpisodeTileHover(ep);
                    return;
                }

                // Wait for replay video / MuJoCo readiness before starting the 2s clock
                // (with a safety fallback timeout if an episode has no video asset).
                if (playbackStartedAt === null) {
                    const ready =
                        isEpisodeTileHoverMediaReady(hoverToken) ||
                        now - hoverEnteredAt >= maxMediaWaitMs;
                    if (!ready) {
                        tileHoverAnimRafRef.current = window.requestAnimationFrame(tick);
                        return;
                    }
                    playbackStartedAt = now;
                }

                const elapsed = now - playbackStartedAt;
                const wallProgress = Math.min(1, Math.max(0, elapsed / durationMs));
                const mediaProgress = readEpisodeTileLiveProgress(hoverToken);

                let progress = wallProgress;
                if (mediaProgress !== null) {
                    if (!lockedToLiveMedia) {
                        lockedToLiveMedia = true;
                        // If fallback wall-clock started just before <video> became ready, reset clock anchor
                        playbackStartedAt = now;
                    }
                    const mediaElapsed = now - playbackStartedAt;
                    if (mediaElapsed > durationMs + 2500) {
                        progress = 1;
                    } else if (mediaProgress > 0 || mediaElapsed < 750) {
                        // Lock 1-to-1 to the hardware <video> clock so cursor and frames never drift
                        progress = Math.max(lastProgress, mediaProgress);
                    } else {
                        progress = Math.max(lastProgress, Math.min(1, (mediaElapsed - 750) / durationMs));
                    }
                } else {
                    progress = Math.max(lastProgress, wallProgress);
                }
                lastProgress = progress;

                emitEpisodeTileHoverFrame(hoverToken, progress);

                if (progress < 1 - 1e-4) {
                    tileHoverFlowRef.current = { episodeIdx: ep, progress };
                    if (isGraphModeActiveRef.current) {
                        setGraphRedrawSignal((s) => (s + 1) & 4095);
                    }
                    zoomedFunctionRef.current?.({
                        transform: currentTransformRef.current || d3.zoomIdentity,
                    });
                    tileHoverAnimRafRef.current = window.requestAnimationFrame(tick);
                } else {
                    tileHoverAnimRafRef.current = null;
                    tileHoverFlowRef.current = null;
                    if (isGraphModeActiveRef.current) {
                        setGraphRedrawSignal((s) => (s + 1) & 4095);
                    }
                    zoomedFunctionRef.current?.({
                        transform: currentTransformRef.current || d3.zoomIdentity,
                    });
                }
            };

            tileHoverAnimRafRef.current = window.requestAnimationFrame(tick);
        },
        []
    );

    useEffect(() => {
        return () => {
            if (redrawRafRef.current !== null) {
                window.cancelAnimationFrame(redrawRafRef.current);
                redrawRafRef.current = null;
            }
            if (tileHoverAnimRafRef.current !== null) {
                window.cancelAnimationFrame(tileHoverAnimRafRef.current);
                tileHoverAnimRafRef.current = null;
            }
            tileHoverFlowRef.current = null;
            endEpisodeTileHover();
        };
    }, []);

    useEffect(() => {
        selectedStateRef.current = selectedState;
        if (
            selectedState &&
            typeof selectedState.index === 'number' &&
            selectedState.index >= 0 &&
            typeof selectedState.episode === 'number'
        ) {
            const anchorIndex = selectedState.index;
            const anchorEpisode = selectedState.episode;
            const anchorStep = selectedState.step ?? 0;
            setQueryAnchorState((prev) => {
                if (
                    prev &&
                    prev.globalIndex === anchorIndex &&
                    prev.episode === anchorEpisode &&
                    prev.step === anchorStep
                ) {
                    return prev;
                }
                return {
                    globalIndex: anchorIndex,
                    episode: anchorEpisode,
                    step: anchorStep,
                };
            });
        }
    }, [selectedState]);

    useEffect(() => {
        selectedCoordinateRef.current = selectedCoordinate;
    }, [selectedCoordinate]);

    useEffect(() => {
        selectedClusterRef.current = selectedCluster;
    }, [selectedCluster]);

    useEffect(() => {
        selectedUserTrajectoryIdRef.current = selectedUserTrajectoryId;
    }, [selectedUserTrajectoryId]);

    // Keep multiSelectModeRef and paintModeRef in sync with state
    useEffect(() => {
        multiSelectModeRef.current = multiSelectMode;
    }, [multiSelectMode]);

    useEffect(() => {
        paintModeRef.current = latentPaintMode;
        if (!embeddingRef.current) return;
        const hitRect = embeddingRef.current.querySelector<SVGRectElement>('.viewport-hit-rect');
        if (!hitRect || hitRect.style.cursor === 'grabbing') return;
        if (latentPaintMode) {
            hitRect.style.cursor = 'crosshair';
        } else if (hoveredEpisodeRef.current === null && hitRect.style.cursor !== 'pointer') {
            hitRect.style.cursor = multiSelectModeRef.current ? 'crosshair' : 'default';
        }
    }, [latentPaintMode]);

    // Hold-to-multiselect / lasso (Shift) & hold-to-paint trajectory (Alt/Option) keyboard modifiers
    useEffect(() => {
        const isEditableTarget = (target: EventTarget | null) => {
            const el = target as HTMLElement | null;
            if (!el) return false;
            const tag = el.tagName?.toLowerCase();
            return tag === 'input' || tag === 'textarea' || el.isContentEditable;
        };

        const syncIdleViewportCursor = (shiftHeld: boolean, paintActive: boolean) => {
            if (!embeddingRef.current) return;
            const hitRect = embeddingRef.current.querySelector<SVGRectElement>('.viewport-hit-rect');
            if (!hitRect) return;
            if (hitRect.style.cursor === 'grabbing') return;
            if (paintActive) {
                hitRect.style.cursor = 'crosshair';
                return;
            }
            if (hoveredEpisodeRef.current !== null || hitRect.style.cursor === 'pointer') return;
            hitRect.style.cursor = shiftHeld ? 'crosshair' : 'default';
        };

        const handleKeyDown = (event: KeyboardEvent) => {
            if (isEditableTarget(event.target)) return;
            if (event.key === 'Shift') {
                multiSelectModeRef.current = true;
                setMultiSelectMode(true);
                syncIdleViewportCursor(true, paintModeRef.current);
            } else if (event.key === 'Alt') {
                paintModeRef.current = true;
                setAltKeyHeld(true);
                syncIdleViewportCursor(multiSelectModeRef.current, true);
            } else if (event.key === 'Escape') {
                paintModeRef.current = false;
                setPaintModePinned(false);
                setAltKeyHeld(false);
                syncIdleViewportCursor(multiSelectModeRef.current, false);
            }
        };
        const handleKeyUp = (event: KeyboardEvent) => {
            if (event.key === 'Shift') {
                multiSelectModeRef.current = false;
                setMultiSelectMode(false);
                syncIdleViewportCursor(false, paintModeRef.current);
            } else if (event.key === 'Alt') {
                setAltKeyHeld(false);
                const stillPinned = paintModePinned;
                paintModeRef.current = stillPinned;
                syncIdleViewportCursor(multiSelectModeRef.current, stillPinned);
            }
        };
        const handleWindowBlur = () => {
            multiSelectModeRef.current = false;
            setMultiSelectMode(false);
            setAltKeyHeld(false);
            paintModeRef.current = paintModePinned;
            syncIdleViewportCursor(false, paintModePinned);
        };

        window.addEventListener('keydown', handleKeyDown);
        window.addEventListener('keyup', handleKeyUp);
        window.addEventListener('blur', handleWindowBlur);

        return () => {
            window.removeEventListener('keydown', handleKeyDown);
            window.removeEventListener('keyup', handleKeyUp);
            window.removeEventListener('blur', handleWindowBlur);
        };
    }, [paintModePinned]);

    const prevBenchmarkIdRef = useRef<number>(props.benchmarkId);
    const selectedStartId = activeLearningState.selectedStartId ?? 0;
    const availableStartStates = activeLearningState.availableStartStates || [];

    // Fetch available starting positions whenever benchmark or checkpoint changes,
    // and reset selectedStartId to 0 when switching to a different experiment.
    useEffect(() => {
        if (props.benchmarkId === -1) {
            return;
        }
        let targetStartId = activeLearningState.selectedStartId ?? 0;
        if (prevBenchmarkIdRef.current !== props.benchmarkId) {
            prevBenchmarkIdRef.current = props.benchmarkId;
            targetStartId = 0;
            if ((activeLearningState.selectedStartId ?? 0) !== 0) {
                activeLearningDispatch({ type: 'SET_SELECTED_START_ID', payload: 0 });
            }
        }
        let cancelled = false;
        axios
            .get('/data/get_start_states', {
                params: {
                    benchmark_id: props.benchmarkId,
                    checkpoint_step: props.checkpointStep,
                },
            })
            .then((res) => {
                if (cancelled) return;
                const starts = Array.isArray(res?.data)
                    ? res.data
                    : Array.isArray(res?.data?.start_states)
                        ? res.data.start_states
                        : [];
                if (starts.length > 0) {
                    activeLearningDispatch({
                        type: 'SET_AVAILABLE_START_STATES',
                        payload: starts,
                    });
                    if (!starts.some((s: any) => Number(s.start_id) === Number(targetStartId))) {
                        activeLearningDispatch({
                            type: 'SET_SELECTED_START_ID',
                            payload: Number(starts[0].start_id) || 0,
                        });
                    }
                }
            })
            .catch(() => {
                // Non-blocking fallback
            });
        return () => {
            cancelled = true;
        };
    }, [props.benchmarkId, props.checkpointStep, activeLearningDispatch]);

    // Clear selection when key props change (new checkpoint, benchmark, etc.)
    useEffect(() => {
        setSelectedState(null);
        setSelectedTrajectory(null);
        setSelectedCluster(null);
        selectedClusterRef.current = null;
        lassoPolygonRef.current = null;
        setSelectedCoordinate({ x: null, y: null });
        setQueryActive(false);
        setQueryAnchorState(null);
        setBackendQueryContext(null);
        queryHighlightRef.current = null;

        // Clear global selection when props change
        activeLearningDispatch({
            type: 'SET_SELECTION',
            payload: []
        });
    }, [props.benchmarkId, props.checkpointStep, selectedStartId, props.embeddingMethod, props.reproject, props.appendTimestamp, activeLearningDispatch]);

    // Keep feedback highlights in a ref for access inside draw/zoom closures
    useEffect(() => {
        feedbackHighlightsRef.current = (activeLearningState as any).feedbackHighlights || null;
    }, [(activeLearningState as any).feedbackHighlights]);

    const queryNeedsAnchor = React.useMemo(
        () => queryAst.clauses.some((clause) => clause.reference === 'selected_state'),
        [queryAst]
    );
    const effectiveQueryAnchorIndex = queryNeedsAnchor
        ? (queryAnchorState?.globalIndex ?? null)
        : null;

    // Unified selection sync: updates refs/state and uses the lightweight SVG marker fast-path
    // when only the timestep changes within the already-selected single episode (e.g. during video playback).
    useEffect(() => {
        const selection = (activeLearningState.selection || []) as SelectionItem[];
        const prevSelection = currentSelectionRef.current || [];
        currentSelectionRef.current = selection;

        if (selection.length === 0) {
            selectedTrajectoryRef.current = null;
            selectedStateRef.current = null;
            if (selectedClusterRef.current) {
                setSelectedCluster(null);
                selectedClusterRef.current = null;
            }
            lassoPolygonRef.current = null;
            if (selectedUserTrajectoryIdRef.current) {
                setSelectedUserTrajectoryId(null);
                setSelectedUserDemo(null);
                selectedUserTrajectoryIdRef.current = null;
            }
            scheduleCanvasRedraw();
            return;
        }

        if (selection.length === 1 && selection[0].type === 'user_demo') {
            const trajectoryId = selection[0].data?.trajectoryId;
            const trajectory = (activeLearningState.userGeneratedTrajectories || []).find(
                (t: UserDemoTrajectory) => t.id === trajectoryId
            ) || null;

            if (trajectory) {
                setSelectedUserTrajectoryId(trajectory.id);
                setSelectedUserDemo(trajectory);
                selectedUserTrajectoryIdRef.current = trajectory.id;

                if (selectedTrajectoryRef.current !== null) {
                    setSelectedTrajectory(null);
                    selectedTrajectoryRef.current = null;
                }
                if (selectedStateRef.current) {
                    setSelectedState(null);
                    selectedStateRef.current = null;
                }
                if (selectedClusterRef.current) {
                    setSelectedCluster(null);
                    selectedClusterRef.current = null;
                }
                lassoPolygonRef.current = null;
                setSelectedCoordinate({ x: null, y: null });
                selectedCoordinateRef.current = { x: null, y: null };
            }
            scheduleCanvasRedraw();
            return;
        }

        if (selectedUserTrajectoryIdRef.current) {
            setSelectedUserTrajectoryId(null);
            setSelectedUserDemo(null);
            selectedUserTrajectoryIdRef.current = null;
        }

        if (selection.some((item) => item.type !== 'cluster') && selectedClusterRef.current) {
            setSelectedCluster(null);
            selectedClusterRef.current = null;
            lassoPolygonRef.current = null;
        }

        if (selection.length === 1 && selection[0].type === 'state') {
            const stateData = selection[0].data;
            if (stateData) {
                const episodeIndices = activeLearningState.episodeIndices || [];
                const episodeStartIndex = episodeIndices.indexOf(stateData.episode);
                const globalIndex =
                    episodeStartIndex !== -1 ? episodeStartIndex + stateData.step : -1;

                const projectionStates = activeLearningState.projectionStates || [];
                let actualCoords: [number, number] = [
                    stateData.x || 0,
                    stateData.y || 0,
                ];

                if (globalIndex >= 0 && globalIndex < projectionStates.length) {
                    const candidate = projectionStates[globalIndex];
                    if (candidate && candidate.length >= 2) {
                        actualCoords = [candidate[0], candidate[1]];
                    }
                }

                const newSelectedState: SelectedState = {
                    episode: stateData.episode,
                    step: stateData.step,
                    coords: actualCoords,
                    x: actualCoords[0],
                    y: actualCoords[1],
                    index: globalIndex
                };

                const prevState = selectedStateRef.current;
                const prevEpisode = selectedTrajectoryRef.current;
                const wasSingleStateSameEpisode =
                    prevSelection.length === 1 &&
                    prevSelection[0]?.type === 'state' &&
                    prevSelection[0]?.data?.episode === stateData.episode &&
                    prevEpisode === stateData.episode &&
                    prevState !== null &&
                    prevState.episode === stateData.episode;

                if (
                    !prevState ||
                    prevState.episode !== newSelectedState.episode ||
                    prevState.step !== newSelectedState.step
                ) {
                    selectedStateRef.current = newSelectedState;
                    setSelectedState(newSelectedState);
                    if (prevEpisode !== stateData.episode) {
                        selectedTrajectoryRef.current = stateData.episode;
                        setSelectedTrajectory(stateData.episode);
                    }
                }

                // Fast path: if only `step` changed within the same already-selected episode
                // and no anchor-dependent query highlight is active, move ONLY the SVG state marker!
                const updateMarkerOnly = (zoomedFunctionRef.current as any)?.updateSelectedStateMarker;
                if (
                    wasSingleStateSameEpisode &&
                    (!queryActive || !queryNeedsAnchor) &&
                    typeof updateMarkerOnly === 'function'
                ) {
                    updateMarkerOnly();
                } else {
                    scheduleCanvasRedraw();
                }
                return;
            }
        }

        scheduleCanvasRedraw();
    }, [
        activeLearningState.selection,
        activeLearningState.episodeIndices,
        activeLearningState.projectionStates,
        activeLearningState.userGeneratedTrajectories,
        queryActive,
        queryNeedsAnchor,
        scheduleCanvasRedraw,
    ]);


    const handleUserTrajectorySelection = useCallback(
        (trajectory: UserDemoTrajectory, pointIndex?: number) => {
            if (!trajectory) return;

            setSelectedUserTrajectoryId(trajectory.id);
            selectedUserTrajectoryIdRef.current = trajectory.id;
            setSelectedUserDemo(trajectory);

            if (selectedTrajectoryRef.current !== null) {
                setSelectedTrajectory(null);
                selectedTrajectoryRef.current = null;
            }

            if (selectedStateRef.current) {
                setSelectedState(null);
                selectedStateRef.current = null;
            }

            if (selectedClusterRef.current) {
                setSelectedCluster(null);
                selectedClusterRef.current = null;
            }
            lassoPolygonRef.current = null;

            setSelectedCoordinate({ x: null, y: null });
            selectedCoordinateRef.current = { x: null, y: null };

            const selectionItem: SelectionItem = {
                type: 'user_demo',
                data: {
                    trajectoryId: trajectory.id,
                    pointIndex: pointIndex ?? null,
                },
            };

            activeLearningDispatch({
                type: 'SET_SELECTION',
                payload: [selectionItem],
            });
        },
        [activeLearningDispatch]
    );

    const handleLatentTrajectoryPainted = useCallback(
        async (coordinates: number[][]) => {
            const cleanedCoordinates = coordinates
                .map((point) => [Number(point?.[0]), Number(point?.[1])])
                .filter((point) => point.every((value) => Number.isFinite(value)));

            if (cleanedCoordinates.length < 2 || isSavingPaintedTrajectory) {
                return;
            }

            setIsSavingPaintedTrajectory(true);
            setError(null);

            try {
                const response = await axios.post('/demo_generation/paint_latent_trajectory', {
                    coordinates: cleanedCoordinates,
                    env_id: appState.selectedExperiment?.env_id,
                    exp_id: appState.selectedExperiment?.id ?? props.benchmarkId,
                    checkpoint: props.checkpointStep,
                    start_id: selectedStartId,
                    projection_method: effectiveEmbeddingMethod,
                    session_id: appState.sessionId,
                });

                const data = response.data || {};
                const palette = ['#9C27B0', '#FF6B35', '#FFB703', '#3A86FF', '#219EBC'];
                const color = palette[activeLearningState.userGeneratedTrajectories.length % palette.length];
                const trajectory: UserDemoTrajectory = {
                    id: data.trajectory_id || `painted_${Date.now()}`,
                    projection: (data.projection || cleanedCoordinates).map((pt: number[]) => [...pt]),
                    episodeIndices: data.episode_indices || cleanedCoordinates.map(() => 0),
                    rewards: data.rewards || cleanedCoordinates.map(() => 0),
                    dones:
                        data.dones ||
                        cleanedCoordinates.map((_, index) => index === cleanedCoordinates.length - 1),
                    videoPath: data.video_path || null,
                    demoFile: data.demo_file || undefined,
                    projectionFile: data.artifact_file || undefined,
                    source: 'latent_painter',
                    phase: activeLearningState.currentPhase,
                    metadata: {
                        ...(data.metadata || {}),
                        source: 'latent_painter',
                        coordinate_space: 'display',
                        color,
                        artifactFile: data.artifact_file || null,
                        inverseSource: data.inverse_source || null,
                        projectionMethod: data.projection_method || effectiveEmbeddingMethod,
                        previewFrames: Array.isArray(data.preview_frames) ? data.preview_frames : [],
                        stateKeys: data.state_keys || [],
                        numSteps: data.num_steps ?? cleanedCoordinates.length,
                        obsDim: data.obs_dim ?? null,
                        actionDim: data.action_dim ?? null,
                    },
                };

                activeLearningDispatch({ type: 'ADD_USER_GENERATED_TRAJECTORY', payload: trajectory });
                activeLearningDispatch({
                    type: 'SET_SELECTION',
                    payload: [{ type: 'user_demo', data: { trajectoryId: trajectory.id, trajectory } }],
                });
                setPaintModePinned(false);
            } catch (err: any) {
                const detail =
                    err?.response?.data?.detail ||
                    err?.message ||
                    'Failed to inverse-project painted trajectory.';
                setError(String(detail));
            } finally {
                setIsSavingPaintedTrajectory(false);
            }
        },
        [
            activeLearningDispatch,
            activeLearningState.currentPhase,
            activeLearningState.userGeneratedTrajectories.length,
            appState.selectedExperiment,
            appState.sessionId,
            effectiveEmbeddingMethod,
            isSavingPaintedTrajectory,
            props.benchmarkId,
            props.checkpointStep,
            selectedStartId,
        ]
    );
    onLatentTrajectoryPaintedRef.current = handleLatentTrajectoryPainted;

    const handleEpisodeTileClick = useCallback((ep: number, event?: React.MouseEvent<HTMLElement>) => {
        stopEpisodeTileFlowAnimation();
        const episodeIndices = activeLearningState.episodeIndices || [];
        const episodeStartIndex = episodeIndices.indexOf(ep);

        if (episodeStartIndex === -1) {
            return;
        }

        const coords = (activeLearningState.projectionStates || [])[episodeStartIndex] || [0, 0];
        const safeCoords: [number, number] = coords.length >= 2 ? [coords[0], coords[1]] : [0, 0];

        const newSelectedState: SelectedState = {
            episode: ep,
            step: 0,
            coords: safeCoords,
            x: safeCoords[0],
            y: safeCoords[1],
            index: episodeStartIndex,
        };

        setSelectedState(newSelectedState);
        selectedStateRef.current = newSelectedState;
        setSelectedTrajectory(ep);
        selectedTrajectoryRef.current = ep;
        if (selectedClusterRef.current) {
            setSelectedCluster(null);
            selectedClusterRef.current = null;
        }
        lassoPolygonRef.current = null;

        const newStateSelection: SelectionItem = { type: 'state', data: newSelectedState };
        const currentSelection = ((activeLearningState.selection || []) as SelectionItem[]).filter(
            (item) => item && (item.type === 'state' || item.type === 'trajectory')
        );
        const alreadySelected = currentSelection.some((item) => {
            if (!item) return false;
            if (item.type === 'state' && item.data && typeof item.data.episode === 'number') {
                return item.data.episode === ep;
            }
            if (item.type === 'trajectory' && typeof item.data === 'number') {
                return item.data === ep;
            }
            return false;
        });

        let nextSelection = currentSelection;

        const isAdditiveSelection = multiSelectMode || Boolean(event?.shiftKey);

        if (isAdditiveSelection) {
            if (!alreadySelected) {
                nextSelection = [...currentSelection, newStateSelection];
                activeLearningDispatch({
                    type: 'SET_SELECTION',
                    payload: nextSelection,
                });
            }
        } else {
            nextSelection = [newStateSelection];
            activeLearningDispatch({
                type: 'SET_SELECTION',
                payload: nextSelection,
            });

            if (fitEpisodeInViewRef.current) {
                fitEpisodeInViewRef.current(ep);
            }
        }

        currentSelectionRef.current = nextSelection;
    }, [
        activeLearningDispatch,
        activeLearningState.episodeIndices,
        activeLearningState.projectionStates,
        activeLearningState.selection,
        fitEpisodeInViewRef,
        multiSelectMode,
        setSelectedState,
        setSelectedTrajectory,
        stopEpisodeTileFlowAnimation,
    ]);

    const handleDecisionHotspotJump = useCallback(
        (hotspot: DecisionPointHotspot) => {
            const safeCoords: [number, number] = [hotspot.position[0], hotspot.position[1]];
            const newSelectedState: SelectedState = {
                episode: hotspot.episodeIdx,
                step: hotspot.stepInEpisode,
                coords: safeCoords,
                x: safeCoords[0],
                y: safeCoords[1],
                index: hotspot.globalIndex,
            };
            const newStateSelection: SelectionItem = { type: 'state', data: newSelectedState };
            setSelectedState(newSelectedState);
            selectedStateRef.current = newSelectedState;
            setSelectedTrajectory(hotspot.episodeIdx);
            selectedTrajectoryRef.current = hotspot.episodeIdx;
            if (selectedClusterRef.current) {
                setSelectedCluster(null);
                selectedClusterRef.current = null;
            }
            lassoPolygonRef.current = null;
            currentSelectionRef.current = [newStateSelection];
            activeLearningDispatch({
                type: 'SET_SELECTION',
                payload: [newStateSelection],
            });
            if (fitEpisodeInViewRef.current) {
                fitEpisodeInViewRef.current(hotspot.episodeIdx);
            }
        },
        [activeLearningDispatch]
    );

    useEffect(() => {
        actionEncodingModeRef.current = actionEncodingMode;
        if (zoomedFunctionRef.current) {
            zoomedFunctionRef.current({
                transform: currentTransformRef.current || d3.zoomIdentity,
            });
        }
    }, [actionEncodingMode]);

    useEffect(() => {
        showDecisionPointsRef.current = showDecisionPoints;
        if (zoomedFunctionRef.current) {
            zoomedFunctionRef.current({
                transform: currentTransformRef.current || d3.zoomIdentity,
            });
        }
    }, [showDecisionPoints]);

    const drawStateSpace = useCallback((
        data: number[][] = [],
        labels: any[] = [],
        actionData: any[] = [],
        actionSpaceSpecArg: ActionSpaceSpec | null = null,
        differenceAnalysisArg: TrajectoryDifferenceAnalysis | null = null,
        doneData: any[] = [],
        labelInfos: any[] = [],
        episodeIndices: number[] = [],
        gridData: { prediction_image: string | null; uncertainty_image: string | null; bounds: any } = {
            prediction_image: null,
            uncertainty_image: null,
            bounds: null,
        },
        predicted_rewards: any[] = [],
        predicted_uncertainties: any[] = [],
        segments: any[] = []
    ) => {
        drawStateSpaceVisualization({
            data,
            labels,
            actionData,
            actionSpaceSpec: actionSpaceSpecArg,
            differenceAnalysis: differenceAnalysisArg,
            actionEncodingModeRef,
            showDecisionPointsRef,
            unselectedTrajectoryStyleRef,
            doneData,
            labelInfos,
            episodeIndices,
            gridData,
            predicted_rewards,
            predicted_uncertainties,
            segments,
            props: propsRef.current,
            activeLearningDispatch,
            embeddingRef,
            selectedStateRef,
            selectedTrajectoryRef,
            selectedCoordinateRef,
            selectedClusterRef,
            lassoPolygonRef,
            selectedUserTrajectoryIdRef,
            hoveredEpisodeRef,
            tileHoverFlowRef,
            multiSelectModeRef,
            paintModeRef,
            onLatentTrajectoryPaintedRef,
            currentSelectionRef,
            feedbackHighlightsRef,
            queryHighlightRef,
            currentTransformRef,
            zoomBehaviorRef,
            zoomedFunctionRef,
            fitEpisodeInViewRef,
            handleUserTrajectorySelection,
            setSelectedState,
            setSelectedTrajectory,
            setSelectedCoordinate,
            setSelectedCluster,
            maxUncertaintySegments,
            userGeneratedTrajectories: activeLearningState.userGeneratedTrajectories || [],
            userTrajectoryCoordinateTransform: userTrajectoryCoordinateTransformRef.current,
            gridPredictionImage: activeLearningState.grid_prediction_image || null,
            currentPhase: activeLearningState.currentPhase,
            vsupColorScale: vsupSettingsRef.current.colorScale,
            showRewardContours: vsupSettingsRef.current.showContours,
            environmentId: appState.selectedExperiment?.env_id || '',
            embeddingMethod: effectiveEmbeddingMethod,
            showEnvBackdrop: showEnvBackdropRef.current,
            activeStartState:
                availableStartStates.find((s) => Number(s.start_id) === Number(selectedStartId)) || null,
        });
    }, [
        props.benchmarkId,
        props.checkpointStep,
        effectiveEmbeddingMethod,
        showEnvBackdrop,
        activeLearningDispatch,
        activeLearningState.grid_prediction_image,
        activeLearningState.userGeneratedTrajectories,
        activeLearningState.currentPhase,
        appState.selectedExperiment?.env_id,
        availableStartStates,
        selectedStartId,
        handleUserTrajectorySelection,
        maxUncertaintySegments,
    ]);

    // Drawing function dispatches to specific visualizations
    const drawChart = useCallback((
        mode = 'state_space',
        data: number[][] = [],
        labels: any[] = [],
        actionData: any[] = [],
        actionSpaceSpecArg: ActionSpaceSpec | null = null,
        differenceAnalysisArg: TrajectoryDifferenceAnalysis | null = null,
        doneData: any[] = [],
        episodeIndices: number[] = [],
        labelInfos: any[] = [],
        predictedRewards: any[] = [],
        predictedUncertainties: any[] = [],
        gridData: { prediction_image: string | null; uncertainty_image: string | null; bounds: any } = {
            prediction_image: null,
            uncertainty_image: null,
            bounds: null,
        },
        segments: any[] = []
    ) => {

        switch (mode) {
            case 'state_space':
                drawStateSpace(data, labels, actionData, actionSpaceSpecArg, differenceAnalysisArg, doneData, labelInfos, episodeIndices, gridData, predictedRewards, predictedUncertainties, segments);
                break;
            default:
                drawStateSpace(data, labels, actionData, actionSpaceSpecArg, differenceAnalysisArg, doneData, labelInfos, episodeIndices, gridData, predictedRewards, predictedUncertainties, segments);
        }
    }, [drawStateSpace]);

    // Load data from API
    const loadData = useCallback((overrideStartId?: number, overrideEmbeddingMethod?: string) => {
        const parsedCheckpoint = parseCheckpoint(props.checkpointStep);
        if (props.benchmarkId === -1 || parsedCheckpoint === null) {
            return;
        }
        const effectiveStartId =
            typeof overrideStartId === 'number' && Number.isFinite(overrideStartId)
                ? overrideStartId
                : selectedStartId;
        lastLoadedBenchmarkIdRef.current = props.benchmarkId;

        // Reset saved transform so drawStateSpace auto-centers on the newly loaded trajectories (with ~20% padding)
        currentTransformRef.current = null;

        const reqId = (loadRequestSeqRef.current += 1);
        setIsLoading(true);
        setError(null);

        // Clear the shouldLoadNewData flag when loading starts
        activeLearningDispatch({
            type: 'SET_SHOULD_LOAD_NEW_DATA',
            payload: false
        });

        // Clear selection state when loading new data
        stopEpisodeTileFlowAnimation();
        hoveredEpisodeRef.current = null;
        setSelectedState(null);
        setSelectedTrajectory(null);
        setSelectedCluster(null);
        selectedClusterRef.current = null;
        lassoPolygonRef.current = null;
        setSelectedCoordinate({ x: null, y: null });
        setQueryActive(false);
        setQueryAnchorState(null);
        setBackendQueryContext(null);
        queryHighlightRef.current = null;

        // Also clear the global selection
        activeLearningDispatch({
            type: 'SET_SELECTION',
            payload: []
        });

        // Clear feedback highlights for new data/phase
        activeLearningDispatch({ type: 'CLEAR_FEEDBACK_HIGHLIGHTS' } as any);

        // Clear image cache
        clearCanvasImageCache();
        userTrajectoryCoordinateTransformRef.current = null;

        const rawRequestedMethod = overrideEmbeddingMethod || effectiveEmbeddingMethod;
        const embedding_method =
            !hasSpatialEnvMap(appState.selectedExperiment?.env_id || '') && isEnvMapMethod(rawRequestedMethod)
                ? 'PCA'
                : rawRequestedMethod;
        const use_one_d_embedding = 0;
        const reproject = props.reproject ? 1 : 0;
        const append_time = props.appendTimestamp ? 1 : 0;

        lastLoadedInputKeyRef.current = [
            props.benchmarkId,
            parsedCheckpoint,
            effectiveStartId,
            embedding_method,
            embeddingSequenceLength,
            reproject,
            append_time,
        ].join('|');

        const url = '/projection/generate_projection';
        const grid_projection_url = '/projection/load_grid_projection_image';

        const params = {
            benchmark_id: props.benchmarkId,
            checkpoint_step: props.checkpointStep,
            start_id: effectiveStartId,
            projection_method: embedding_method,
            sequence_length: embeddingSequenceLength,
            step_range: '[]',
            reproject: reproject,
            use_one_d_projection: use_one_d_embedding,
            append_time: append_time,
            projection_props: props.embeddingSettings,
            map_type: 'both',
            color_scale: vsupSettingsRef.current.colorScale,
            show_contours: vsupSettingsRef.current.showContours,
        };

        // Convert params to query string
        const queryString = Object.entries(params)
            .map(([key, value]) => `${key}=${value}`)
            .join('&');

        // Load uncertainty grid projection
        const uncertainty_grid_projection_params = {
            ...params,
            map_type: 'uncertainty',
        };

        const uncertainty_grid_projection_queryString = Object.entries(uncertainty_grid_projection_params)
            .map(([key, value]) => `${key}=${value}`)
            .join('&');

        // Load semantic/kinematic query context alongside projection (non-blocking fallback on error)
        axios
            .get<BackendQueryContext>('/projection/query_context', {
                params: {
                    benchmark_id: props.benchmarkId,
                    checkpoint_step: props.checkpointStep,
                    start_id: effectiveStartId,
                },
            })
            .then((res) => {
                if (reqId !== loadRequestSeqRef.current) return;
                if (res?.data && res.data.total_states > 0) {
                    setBackendQueryContext(res.data);
                }
            })
            .catch(() => {
                if (reqId !== loadRequestSeqRef.current) return;
                setBackendQueryContext(null);
            });

        // Load all projection data
        Promise.all([
            postCached<any>(`${url}?${queryString}`, {
                benchmarks: props.benchmarkedModels,
                embedding_props: props.embeddingSettings
            }),
            postCached<any>(`${grid_projection_url}?${queryString}`),
            postCached<any>(`${grid_projection_url}?${uncertainty_grid_projection_queryString}`),
        ])
            .then(([projectionRes, gridRes, gridUncertaintyRes]) => {
                if (reqId !== loadRequestSeqRef.current) return;
                const data = projectionRes.data;
                const grid_data = gridRes.data;
                const grid_uncertainty_data = gridUncertaintyRes.data;

                if (Array.isArray(data?.available_start_states) && data.available_start_states.length > 0) {
                    activeLearningDispatch({
                        type: 'SET_AVAILABLE_START_STATES',
                        payload: data.available_start_states,
                    });
                }

                const forwardProjection = Array.isArray(data?.projection) ? data.projection : [];
                const gridProjection = Array.isArray(grid_data?.original_coordinates)
                    ? grid_data.original_coordinates
                    : [];
                const forwardEpisodeIndices = Array.isArray(data?.episode_indices) ? data.episode_indices : [];
                const gridEpisodeIndices = Array.isArray(grid_data?.episode_indices) ? grid_data.episode_indices : [];
                const forwardDones = Array.isArray(data?.dones) ? data.dones : [];
                const gridDones = Array.isArray(grid_data?.dones) ? grid_data.dones : [];

                const isSpatialMapMode = isSpatialEnvMapActive(
                    appState.selectedExperiment?.env_id || '',
                    embedding_method,
                );

                // Use grid-provided coordinates only when they can be aligned with sequence metadata.
                // In 2D Spatial Map (EnvMap) mode, always prefer authoritative forwardProjection coordinates
                // from generate_projection so stale grid_data.original_coordinates never misplace trajectories.
                const gridProjectionMatchesSequence =
                    (!isSpatialMapMode || forwardProjection.length === 0) &&
                    gridProjection.length > 0 &&
                    (
                        gridEpisodeIndices.length === gridProjection.length ||
                        gridDones.length === gridProjection.length ||
                        forwardProjection.length === gridProjection.length
                    );
                const effectiveProjection = gridProjectionMatchesSequence ? gridProjection : forwardProjection;

                if (!isSpatialMapMode && gridProjection.length > 0 && !gridProjectionMatchesSequence) {
                    console.warn(
                        "Ignoring grid original_coordinates for trajectory rendering because sequence metadata does not align.",
                        {
                            gridProjectionLength: gridProjection.length,
                            gridEpisodeIndicesLength: gridEpisodeIndices.length,
                            gridDonesLength: gridDones.length,
                            forwardProjectionLength: forwardProjection.length,
                        }
                    );
                }

                const effectiveEpisodeIndices =
                    gridEpisodeIndices.length === effectiveProjection.length
                        ? gridEpisodeIndices
                        : forwardEpisodeIndices.length === effectiveProjection.length
                            ? forwardEpisodeIndices
                            : gridEpisodeIndices.length === forwardProjection.length
                                ? gridEpisodeIndices
                                : forwardEpisodeIndices;

                const effectiveDones =
                    gridDones.length === effectiveProjection.length
                        ? gridDones
                        : forwardDones.length === effectiveProjection.length
                            ? forwardDones
                            : gridDones.length === forwardProjection.length
                                ? gridDones
                                : forwardDones;

                let normalizedEpisodeIndices = effectiveEpisodeIndices;
                if (normalizedEpisodeIndices.length !== effectiveProjection.length) {
                    if (effectiveDones.length === effectiveProjection.length) {
                        const rebuilt: number[] = [];
                        let currentEpisode = 0;
                        effectiveDones.forEach((doneFlag: any) => {
                            rebuilt.push(currentEpisode);
                            if (Boolean(doneFlag)) {
                                currentEpisode += 1;
                            }
                        });
                        normalizedEpisodeIndices = rebuilt;
                    } else if (effectiveProjection.length > 0) {
                        normalizedEpisodeIndices = Array.from({ length: effectiveProjection.length }, () => 0);
                    }
                }

                const projectionPoints: number[][] = Array.isArray(effectiveProjection)
                    ? effectiveProjection as number[][]
                    : [];
                const episodeIndexList: number[] = Array.isArray(normalizedEpisodeIndices)
                    ? normalizedEpisodeIndices as number[]
                    : [];
                const doneList: any[] = Array.isArray(effectiveDones) ? effectiveDones : [];
                const labelList: any[] = Array.isArray(data?.labels) ? data.labels : [];
                const forwardActions: any[] = Array.isArray(data?.actions) ? data.actions : [];
                const gridActions: any[] = Array.isArray(grid_data?.original_actions) ? grid_data.original_actions : [];
                const actionList: any[] =
                    forwardActions.length === projectionPoints.length
                        ? forwardActions
                        : gridActions.length === projectionPoints.length
                            ? gridActions
                            : forwardActions.length > 0
                                ? forwardActions
                                : gridActions;
                const rewardList: number[] = Array.isArray(grid_data?.original_predictions)
                    ? grid_data.original_predictions as number[]
                    : [];
                const uncertaintyList: number[] = Array.isArray(grid_data?.original_uncertainties)
                    ? grid_data.original_uncertainties as number[]
                    : [];

                const projectionKeepMask = episodeIndexList.length === projectionPoints.length
                    ? buildEpisodeKeepMask(episodeIndexList)
                    : Array.from({ length: projectionPoints.length }, () => true);
                projectionKeepMaskRef.current = projectionKeepMask;
                const applyKeepMask = <T,>(values: T[]): T[] => {
                    if (!Array.isArray(values) || values.length !== projectionKeepMask.length) {
                        return values;
                    }
                    return values.filter((_, index) => projectionKeepMask[index]);
                };

                const limitedProjection = applyKeepMask(projectionPoints);
                const limitedEpisodeIndices = applyKeepMask(episodeIndexList);
                const limitedDones = applyKeepMask(doneList);
                const limitedLabels = applyKeepMask(labelList);
                const limitedActions = applyKeepMask(actionList);
                const limitedPredictedRewards = applyKeepMask(rewardList);
                const limitedPredictedUncertainties = applyKeepMask(uncertaintyList);

                const computeExtent = (points: number[][], axis: 0 | 1): [number, number] | null => {
                    if (!Array.isArray(points) || points.length === 0) return null;
                    const values = points
                        .map((point) => Number(point?.[axis]))
                        .filter((value) => Number.isFinite(value));
                    if (values.length === 0) return null;
                    return [Math.min(...values), Math.max(...values)];
                };

                const sourceXExtent = computeExtent(forwardProjection as number[][], 0);
                const sourceYExtent = computeExtent(forwardProjection as number[][], 1);
                const targetXExtent = computeExtent(projectionPoints, 0);
                const targetYExtent = computeExtent(projectionPoints, 1);

                if (!isSpatialMapMode && sourceXExtent && sourceYExtent && targetXExtent && targetYExtent) {
                    const sourceXRange = sourceXExtent[1] - sourceXExtent[0];
                    const sourceYRange = sourceYExtent[1] - sourceYExtent[0];
                    const targetXRange = targetXExtent[1] - targetXExtent[0];
                    const targetYRange = targetYExtent[1] - targetYExtent[0];

                    const safeSourceXRange = Math.abs(sourceXRange) < 1e-9 ? 1 : sourceXRange;
                    const safeSourceYRange = Math.abs(sourceYRange) < 1e-9 ? 1 : sourceYRange;

                    const sx = targetXRange / safeSourceXRange;
                    const sy = targetYRange / safeSourceYRange;
                    const tx = targetXExtent[0] - sx * sourceXExtent[0];
                    const ty = targetYExtent[0] - sy * sourceYExtent[0];

                    userTrajectoryCoordinateTransformRef.current = { sx, sy, tx, ty };
                } else {
                    userTrajectoryCoordinateTransformRef.current = null;
                }

                if (gridProjection.length === 0 && effectiveProjection.length > 0) {
                    console.warn(
                        "grid original_coordinates unavailable; falling back to generate_projection output."
                    );
                }

                console.log("Loaded projection data:", grid_data.x_range, grid_data.y_range);
                const xs = limitedProjection.map((p: number[]) => p[0]);
                const ys = limitedProjection.map((p: number[]) => p[1]);

                // get min/max
                const minX = xs.length > 0 ? Math.min(...xs) : 0;
                const maxX = xs.length > 0 ? Math.max(...xs) : 0;
                const minY = ys.length > 0 ? Math.min(...ys) : 0;
                const maxY = ys.length > 0 ? Math.max(...ys) : 0;

                console.log({ minX, maxX, minY, maxY });

                // Update state with projection data
                activeLearningDispatch({ type: 'SET_EMBEDDING_DATA', payload: data.embedding });

                // Set projectionStates to be used across the UI (timeline, selections)
                // Use the API projection (expected to be joint/global if available)
                activeLearningDispatch({ type: 'SET_PROJECTION_STATES', payload: limitedProjection });

                // Update grid image data
                activeLearningDispatch({ type: 'SET_GRID_PREDICTION_IMAGE', payload: grid_data.image });
                activeLearningDispatch({ type: 'SET_GRID_UNCERTAINTY_IMAGE', payload: grid_uncertainty_data.image });

                const selected_points = props.infos
                    ? props.infos.map((i: any) => i['selected'])
                    : [];
                const highlighted_points = props.infos
                    ? props.infos.map((i: any) => i['highlighted'])
                    : [];

                // Update global state - projection data
                activeLearningDispatch({ type: 'SET_EMBEDDING_LABELS', payload: limitedLabels });
                activeLearningDispatch({ type: 'SET_CLUSTER_CENTROIDS', payload: data.centroids });
                activeLearningDispatch({ type: 'SET_MERGED_POINTS', payload: data.merged_points });
                activeLearningDispatch({ type: 'SET_POINT_CONNECTIONS', payload: data.connections });
                activeLearningDispatch({ type: 'SET_FEATURE_EMBEDDINGS', payload: data.feature_embedding });
                activeLearningDispatch({ type: 'SET_TRANSITION_EMBEDDINGS', payload: data.transition_embedding });
                const dataTimestamp = props.timeStamp ?? Date.now();
                activeLearningDispatch({ type: 'SET_LAST_DATA_UPDATE_TIMESTAMP', payload: dataTimestamp });
                activeLearningDispatch({ type: 'SET_SELECTED_POINTS', payload: selected_points });
                activeLearningDispatch({ type: 'SET_HIGHLIGHTED_POINTS', payload: highlighted_points });
                activeLearningDispatch({ type: 'SET_EPISODE_INDICES', payload: limitedEpisodeIndices || [] });
                activeLearningDispatch({ type: 'SET_PREDICTED_REWARDS', payload: limitedPredictedRewards || [] });
                activeLearningDispatch({ type: 'SET_PREDICTED_UNCERTAINTIES', payload: limitedPredictedUncertainties || [] });

                // Compute and store per-episode stats once on data load
                try {
                    const epiIdx = limitedEpisodeIndices || [];
                    const preds = limitedPredictedRewards || [];
                    const uncs = limitedPredictedUncertainties || [];
                    const statsMap = new Map<number, { avgReward: number | null; avgUncertainty: number | null; count: number }>();
                    const uniqueEpisodes = Array.from(new Set(epiIdx)) as number[];
                    uniqueEpisodes.forEach((ep: number) => {
                        const idxs: number[] = [];
                        for (let i = 0; i < epiIdx.length; i++) {
                            if (epiIdx[i] === ep) idxs.push(i);
                        }
                        const rVals = idxs.map(i => preds[i]).filter(v => typeof v === 'number');
                        const uVals = idxs.map(i => uncs[i]).filter(v => typeof v === 'number');
                        const avgR = rVals.length ? rVals.reduce((a, b) => a + b, 0) / rVals.length : null;
                        const avgU = uVals.length ? uVals.reduce((a, b) => a + b, 0) / uVals.length : null;
                        statsMap.set(ep, { avgReward: avgR, avgUncertainty: avgU, count: idxs.length });
                    });
                    activeLearningDispatch({ type: 'SET_EPISODE_STATS', payload: statsMap });
                } catch (e) {
                    console.warn('Failed computing episode stats:', e);
                }

                // Calculate and set global ranges for consistent timeline scaling
                const rewards = limitedPredictedRewards || [];
                const uncertainties = limitedPredictedUncertainties || [];

                if (rewards.length > 0) {
                    const rewardRange: [number, number] = [
                        Math.min(...rewards),
                        Math.max(...rewards)
                    ];
                    activeLearningDispatch({ type: 'SET_GLOBAL_REWARD_RANGE', payload: rewardRange });
                }

                if (uncertainties.length > 0) {
                    const uncertaintyRange: [number, number] = [
                        Math.min(...uncertainties),
                        Math.max(...uncertainties)
                    ];
                    activeLearningDispatch({ type: 'SET_GLOBAL_UNCERTAINTY_RANGE', payload: uncertaintyRange });
                }

                // Update global state - grid data
                // activeLearningDispatch({ type: 'SET_GRID_COORDINATES', payload: grid_coordinates });
                // activeLearningDispatch({ type: 'SET_GRID_PREDICTIONS', payload: grid_predictions });
                // activeLearningDispatch({ type: 'SET_GRID_UNCERTAINTIES', payload: grid_uncertainties });

                const grid_prediction_image_path = grid_data.image || '';
                const grid_uncertainty_image_path = grid_uncertainty_data.image || '';

                // Create color scales based on grid bounds
                if (grid_data.projection_bounds) {
                    const bounds = grid_data.projection_bounds;
                    setMinMaxScale([bounds.min_val, bounds.max_val]);
                }

                /*if (grid_uncertainty_data.projection_bounds) {
                    const uncertaintyBounds = grid_uncertainty_data.projection_bounds;
                    // Create a color scale for uncertainty (e.g., interpolateInferno)
                    const uncertaintyScale = d3.scaleSequential(d3.interpolateInferno)
                        .domain([uncertaintyBounds.min_val, uncertaintyBounds.max_val]);
                    setObjectColorScale(() => uncertaintyScale);
                }*/

                // Process segments with the loaded data (only when uncertainty hulls are enabled)
                let processedSegments: any[] = [];
                if (maxUncertaintySegments > 0 && limitedProjection && limitedEpisodeIndices && limitedProjection.length > 0) {
                    const episodeToPaths = new Map();
                    limitedEpisodeIndices.forEach((episodeIdx: number, i: number) => {
                        if (!episodeToPaths.has(episodeIdx)) {
                            episodeToPaths.set(episodeIdx, []);
                        }
                        if (i < limitedProjection.length) {
                            episodeToPaths.get(episodeIdx).push(limitedProjection[i]);
                        }
                    });

                    // Trim last observation from each trajectory
                    episodeToPaths.forEach((pathPoints, episodeIdx) => {
                        if (pathPoints.length > 1) {
                            pathPoints.pop();
                        }
                    });

                    // Process segments
                    try {
                        const segments = extractSegments(episodeToPaths, segmentSize);
                        processedSegments = mergeSegments(segments, 0.1);
                    } catch (error) {
                        console.error('Error processing segments:', error);
                    }
                }

                // Draw the chart with all data including segments
                // Use API projection coordinates (should be joint/global if available)
                const coordsForOverlay = limitedProjection;
                const resolvedActionSpec = resolveActionSpaceSpec(
                    limitedActions,
                    data?.action_space_info ?? grid_data?.action_space_info ?? null,
                    appState.actionLabels,
                    appState.selectedExperiment?.env_id || ''
                );
                const initialDiffAnalysis = computeTrajectoryDifferenceAnalysis(
                    coordsForOverlay || [],
                    limitedEpisodeIndices || [],
                    limitedActions || [],
                    resolvedActionSpec,
                    {
                        kernelRadiusScale: diffSettingsRef.current.kernelRadiusScale,
                        divergenceThreshold: diffSettingsRef.current.divergenceThreshold,
                        focus: diffSettingsRef.current.focus,
                    }
                );
                hoveredEpisodeRef.current = null;
                setActionSpaceSpec(resolvedActionSpec);
                setDifferenceAnalysisState(initialDiffAnalysis);
                activeLearningDispatch({ type: 'SET_ACTION_DATA', payload: limitedActions || [] });
                activeLearningDispatch({ type: 'SET_ACTION_SPACE_SPEC', payload: resolvedActionSpec });
                activeLearningDispatch({
                    type: 'SET_TRAJECTORY_DIFFERENCE_ANALYSIS',
                    payload: initialDiffAnalysis,
                });

                if (data?.text_trajectories && typeof data.text_trajectories === 'object') {
                    setTextTrajectoriesMap(data.text_trajectories as Record<string, CompactTextTrajectory>);
                } else if (isTextTrajectoryEnvironment(appState.selectedExperiment?.env_id || '')) {
                    const uniqueEps = Array.from(new Set(limitedEpisodeIndices || [])) as number[];
                    const envName = appState.selectedExperiment?.env_id || '';
                    Promise.all(
                        uniqueEps.map((epNum) =>
                            fetchTextTrajectory({
                                env_name: envName,
                                benchmark_type: 'trained',
                                benchmark_id: Number(props.benchmarkId),
                                checkpoint_step: Number(props.checkpointStep),
                                start_id: effectiveStartId,
                                episode_num: epNum,
                            })
                                .then((payload) => [String(epNum), payload] as const)
                                .catch(() => null)
                        )
                    ).then((entries) => {
                        const fallbackMap: Record<string, CompactTextTrajectory> = {};
                        for (const entry of entries) {
                            if (entry) {
                                fallbackMap[entry[0]] = entry[1];
                            }
                        }
                        if (Object.keys(fallbackMap).length > 0) {
                            setTextTrajectoriesMap(fallbackMap);
                        }
                    });
                } else {
                    setTextTrajectoriesMap(null);
                }

                drawChart(
                    viewMode,
                    coordsForOverlay,
                    limitedLabels,
                    limitedActions,
                    resolvedActionSpec,
                    initialDiffAnalysis,
                    limitedDones,
                    limitedEpisodeIndices,
                    [],
                    limitedPredictedRewards,
                    limitedPredictedUncertainties,
                    {
                        "prediction_image": grid_prediction_image_path,
                        "uncertainty_image": grid_uncertainty_image_path,
                        "bounds": grid_data.projection_bounds
                    },
                    processedSegments
                );

                lastDrawParamsRef.current = {
                    data: coordsForOverlay,
                    labels: limitedLabels || [],
                    actionData: limitedActions || [],
                    actionSpaceSpec: resolvedActionSpec,
                    differenceAnalysis: initialDiffAnalysis,
                    doneData: limitedDones || [],
                    labelInfos: [],
                    episodeIndices: limitedEpisodeIndices || [],
                    gridData: {
                        prediction_image: grid_prediction_image_path,
                        uncertainty_image: grid_uncertainty_image_path,
                        bounds: grid_data.projection_bounds,
                    },
                    predictedRewards: limitedPredictedRewards || [],
                    predictedUncertainties: limitedPredictedUncertainties || [],
                    segments: processedSegments,
                };
                lastUserTrajectorySignatureRef.current = computeUserTrajectorySignature(
                    activeLearningState.userGeneratedTrajectories || []
                ) + `|phase:${activeLearningState.currentPhase}`;

                setIsLoading(false);
            })
            .catch(err => {
                if (reqId !== loadRequestSeqRef.current) return;
                console.error("Error loading data:", err);
                setError("Failed to load data. Please try again.");
                setIsLoading(false);
            });
    }, [effectiveEmbeddingMethod, props.reproject, props.appendTimestamp, props.benchmarkId, props.checkpointStep, selectedStartId, props.embeddingSettings, props.benchmarkedModels, props.infos, props.timeStamp, embeddingSequenceLength, activeLearningDispatch, drawChart, viewMode, segmentSize, appState.actionLabels, appState.selectedExperiment?.env_id, stopEpisodeTileFlowAnimation]);

    // Auto-load projection when data/checkpoint/experiment changes or when the top toolbar Load button is clicked
    useEffect(() => {
        const sessionId = appState.sessionId;
        const parsedCheckpoint = parseCheckpoint(props.checkpointStep);
        if (!sessionId || sessionId === '-' || props.benchmarkId === -1 || parsedCheckpoint === null) {
            return;
        }

        const reloadCount = appState.dataReloadCount ?? 0;
        const explicitReloadRequested = reloadCount !== lastHandledReloadCountRef.current;

        const effectiveMethod =
            !hasSpatialEnvMap(appState.selectedExperiment?.env_id || '') && isEnvMapMethod(effectiveEmbeddingMethod)
                ? 'PCA'
                : effectiveEmbeddingMethod;
        const nextInputKey = [
            props.benchmarkId,
            parsedCheckpoint,
            selectedStartId,
            effectiveMethod,
            embeddingSequenceLength,
            props.reproject ? 1 : 0,
            props.appendTimestamp ? 1 : 0,
        ].join('|');

        if (explicitReloadRequested) {
            lastHandledReloadCountRef.current = reloadCount;
            loadData();
            return;
        }

        if (activeLearningState.shouldLoadNewData) {
            return;
        }

        if (lastLoadedInputKeyRef.current !== nextInputKey) {
            loadData();
        }
    }, [
        appState.sessionId,
        appState.dataReloadCount,
        appState.selectedExperiment?.env_id,
        props.benchmarkId,
        props.checkpointStep,
        selectedStartId,
        effectiveEmbeddingMethod,
        embeddingSequenceLength,
        props.reproject,
        props.appendTimestamp,
        activeLearningState.shouldLoadNewData,
        loadData,
    ]);

    useEffect(() => {
        const params = lastDrawParamsRef.current;
        if (!params) return;

        const signature = computeUserTrajectorySignature(
            activeLearningState.userGeneratedTrajectories || []
        ) + `|phase:${activeLearningState.currentPhase}`;

        if (signature === lastUserTrajectorySignatureRef.current) {
            return;
        }

        lastUserTrajectorySignatureRef.current = signature;

        drawStateSpace(
            params.data,
            params.labels,
            params.actionData,
            params.actionSpaceSpec,
            params.differenceAnalysis,
            params.doneData,
            params.labelInfos,
            params.episodeIndices,
            params.gridData,
            params.predictedRewards,
            params.predictedUncertainties,
            params.segments
        );
    }, [activeLearningState.userGeneratedTrajectories, drawStateSpace]);

    const lastAppliedVsupKeyRef = useRef<string>(
        `${vsupColorScale}|${showRewardContours}|${selectedStartId}`
    );
    const vsupRequestSeqRef = useRef<number>(0);

    const handleChangeVsupColorScale = useCallback(
        (nextScale: VsupColorScaleId) => {
            if (nextScale === vsupSettingsRef.current.colorScale) return;
            activeLearningDispatch({
                type: 'SET_VSUP_COLOR_SCALE',
                payload: nextScale,
            });
        },
        [activeLearningDispatch]
    );

    const handleToggleRewardContours = useCallback(
        (nextContours: boolean) => {
            if (nextContours === vsupSettingsRef.current.showContours) return;
            activeLearningDispatch({
                type: 'SET_SHOW_REWARD_CONTOURS',
                payload: nextContours,
            });
        },
        [activeLearningDispatch]
    );

    const handleChangeUnselectedTrajectoryStyle = useCallback(
        (nextStyle: UnselectedTrajectoryStyle) => {
            if (nextStyle === unselectedTrajectoryStyleRef.current) return;
            unselectedTrajectoryStyleRef.current = nextStyle;
            activeLearningDispatch({
                type: 'SET_UNSELECTED_TRAJECTORY_STYLE',
                payload: nextStyle,
            });
            scheduleCanvasRedraw();
        },
        [activeLearningDispatch, scheduleCanvasRedraw]
    );

    useEffect(() => {
        unselectedTrajectoryStyleRef.current = unselectedTrajectoryStyle;
        scheduleCanvasRedraw();
    }, [unselectedTrajectoryStyle, scheduleCanvasRedraw]);

    const handleChangeEmbeddingMethod = useCallback(
        (nextMethod: string) => {
            const resolvedNext = !supportsEnvMap && isEnvMapMethod(nextMethod) ? 'PCA' : nextMethod;
            if (resolvedNext === effectiveEmbeddingMethod) return;
            activeLearningDispatch({
                type: 'SET_EMBEDDING_METHOD',
                payload: resolvedNext,
            });
            loadData(selectedStartId, resolvedNext);
        },
        [activeLearningDispatch, effectiveEmbeddingMethod, loadData, selectedStartId, supportsEnvMap]
    );

    const handleToggleEnvBackdrop = useCallback(
        (nextVal: boolean) => {
            showEnvBackdropRef.current = nextVal;
            activeLearningDispatch({
                type: 'SET_SHOW_ENV_BACKDROP',
                payload: nextVal,
            });
            const params = lastDrawParamsRef.current;
            if (params) {
                drawStateSpace(
                    params.data,
                    params.labels,
                    params.actionData,
                    params.actionSpaceSpec,
                    params.differenceAnalysis,
                    params.doneData,
                    params.labelInfos,
                    params.episodeIndices,
                    params.gridData,
                    params.predictedRewards,
                    params.predictedUncertainties,
                    params.segments
                );
            }
        },
        [activeLearningDispatch, drawStateSpace]
    );

    // Refresh ONLY the background VSUP image in-place when color scale or contour toggle changes
    useEffect(() => {
        const nextKey = `${vsupColorScale}|${showRewardContours}|${selectedStartId}|${effectiveEmbeddingMethod}`;
        if (lastAppliedVsupKeyRef.current === nextKey) return;
        lastAppliedVsupKeyRef.current = nextKey;

        const params = lastDrawParamsRef.current;
        if (
            !params ||
            !params.data ||
            params.data.length === 0 ||
            props.benchmarkId === -1 ||
            parseCheckpoint(props.checkpointStep) === null
        ) {
            return;
        }

        const reqSeq = (vsupRequestSeqRef.current += 1);
        const gridParams = {
            benchmark_id: props.benchmarkId,
            checkpoint_step: props.checkpointStep,
            start_id: selectedStartId,
            projection_method: effectiveEmbeddingMethod,
            map_type: 'both',
            color_scale: vsupColorScale,
            show_contours: showRewardContours,
        };
        const qs = Object.entries(gridParams)
            .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
            .join('&');

        postCached<any>(`/projection/load_grid_projection_image?${qs}`)
            .then((res) => {
                if (reqSeq !== vsupRequestSeqRef.current) return;
                const gridResData = res?.data;
                if (!gridResData?.image) return;

                const currentParams = lastDrawParamsRef.current;
                if (!currentParams) return;

                const nextGridData = {
                    ...currentParams.gridData,
                    prediction_image: gridResData.image,
                    bounds: gridResData.projection_bounds ?? currentParams.gridData.bounds,
                };
                currentParams.gridData = nextGridData;

                if (gridResData.projection_bounds) {
                    setMinMaxScale([
                        gridResData.projection_bounds.min_val,
                        gridResData.projection_bounds.max_val,
                    ]);
                }
                activeLearningDispatch({
                    type: 'SET_GRID_PREDICTION_IMAGE',
                    payload: gridResData.image,
                });

                drawStateSpace(
                    currentParams.data,
                    currentParams.labels,
                    currentParams.actionData,
                    currentParams.actionSpaceSpec,
                    currentParams.differenceAnalysis,
                    currentParams.doneData,
                    currentParams.labelInfos,
                    currentParams.episodeIndices,
                    nextGridData,
                    currentParams.predictedRewards,
                    currentParams.predictedUncertainties,
                    currentParams.segments
                );
            })
            .catch((err) => {
                console.warn('Failed to refresh VSUP background map:', err);
            });
    }, [
        vsupColorScale,
        showRewardContours,
        selectedStartId,
        props.benchmarkId,
        props.checkpointStep,
        activeLearningDispatch,
        drawStateSpace,
    ]);

    const lastAppliedDiffSettingsKeyRef = useRef<string>(
        `${kernelRadiusScale}|${divergenceThreshold}|${divergenceFocus}`
    );

    // Recompute local trajectory differences & Decision Point Beacons ONLY when kernel/threshold/focus controls change
    useEffect(() => {
        const nextKey = `${kernelRadiusScale}|${divergenceThreshold}|${divergenceFocus}`;
        if (lastAppliedDiffSettingsKeyRef.current === nextKey) return;
        lastAppliedDiffSettingsKeyRef.current = nextKey;

        const params = lastDrawParamsRef.current;
        if (!params || !params.data || params.data.length === 0) return;

        const nextDiff = computeTrajectoryDifferenceAnalysis(
            params.data,
            params.episodeIndices,
            params.actionData,
            params.actionSpaceSpec,
            {
                kernelRadiusScale,
                divergenceThreshold,
                focus: divergenceFocus,
            }
        );
        params.differenceAnalysis = nextDiff;
        setDifferenceAnalysisState(nextDiff);
        activeLearningDispatch({
            type: 'SET_TRAJECTORY_DIFFERENCE_ANALYSIS',
            payload: nextDiff,
        });

        drawStateSpace(
            params.data,
            params.labels,
            params.actionData,
            params.actionSpaceSpec,
            nextDiff,
            params.doneData,
            params.labelInfos,
            params.episodeIndices,
            params.gridData,
            params.predictedRewards,
            params.predictedUncertainties,
            params.segments
        );
    }, [kernelRadiusScale, divergenceThreshold, divergenceFocus, activeLearningDispatch, drawStateSpace]);

    const liveQueryContext = React.useMemo(
        () =>
            buildLiveQueryContext({
                envId: appState.selectedExperiment?.env_id || '',
                projectionStates: activeLearningState.projectionStates || [],
                episodeIndices: activeLearningState.episodeIndices || [],
                actionData: activeLearningState.actionData || [],
                predictedRewards: activeLearningState.predicted_rewards || [],
                predictedUncertainties: activeLearningState.predicted_uncertainties || [],
                differenceAnalysis: differenceAnalysisState,
                backendContext: backendQueryContext,
                keepMask: projectionKeepMaskRef.current,
            }),
        [
            appState.selectedExperiment?.env_id,
            activeLearningState.projectionStates,
            activeLearningState.episodeIndices,
            activeLearningState.actionData,
            activeLearningState.predicted_rewards,
            activeLearningState.predicted_uncertainties,
            differenceAnalysisState,
            backendQueryContext,
        ]
    );

    const queryEvaluation: QueryEvaluationResult | null = React.useMemo(() => {
        if (liveQueryContext.totalStates === 0) return null;
        return evaluateStructuredQuery(
            queryAst,
            liveQueryContext,
            effectiveQueryAnchorIndex
        );
    }, [queryAst, liveQueryContext, effectiveQueryAnchorIndex]);

    const syncQueryResultsToFeedbackPanel = useCallback(
        (evalRes: QueryEvaluationResult | null) => {
            if (!evalRes || evalRes.missingSelectedState || evalRes.matchedStateIndices.length === 0) {
                return;
            }

            if (evalRes.target === 'trajectories') {
                const eps = evalRes.matchedEpisodeIndices.slice(0, 4);
                const episodeIndices = activeLearningState.episodeIndices || [];
                const projStates = activeLearningState.projectionStates || [];
                const items: SelectionItem[] = [];
                for (const ep of eps) {
                    const startIdx = episodeIndices.indexOf(ep);
                    if (startIdx >= 0) {
                        const coord = projStates[startIdx] || [0, 0];
                        items.push({
                            type: 'state',
                            data: {
                                episode: ep,
                                step: 0,
                                index: startIdx,
                                coords: [coord[0] ?? 0, coord[1] ?? 0],
                                x: coord[0] ?? 0,
                                y: coord[1] ?? 0,
                            },
                        });
                    }
                }
                if (items.length > 0) {
                    setSelectedCluster(null);
                    selectedClusterRef.current = null;
                    lassoPolygonRef.current = null;
                    activeLearningDispatch({
                        type: 'SET_SELECTION',
                        payload: items as any,
                    });
                }
            } else {
                // States or State-Action Transitions: populate MergedSelectionFeedback as a query cluster
                setSelectedState(null);
                selectedStateRef.current = null;
                setSelectedTrajectory(null);
                selectedTrajectoryRef.current = null;
                lassoPolygonRef.current = null;
                const clusterObj: SelectedCluster = {
                    label: evalRes.summaryLabel,
                    indices: evalRes.matchedStateIndices,
                };
                setSelectedCluster(clusterObj);
                selectedClusterRef.current = clusterObj;
                activeLearningDispatch({
                    type: 'SET_SELECTION',
                    payload: [
                        {
                            type: 'cluster',
                            label: evalRes.summaryLabel,
                            data: evalRes.matchedStateIndices,
                        } as any,
                    ],
                });
            }
        },
        [activeLearningDispatch, activeLearningState.episodeIndices, activeLearningState.projectionStates]
    );

    const handleChangeQueryAst = useCallback(
        (nextAst: StructuredQueryAST, activate = true) => {
            setQueryAst(nextAst);
            if (activate) {
                setQueryActive(true);
            }
            if ((activate || queryActive) && autoSyncQueryPanel && liveQueryContext.totalStates > 0) {
                const nextEval = evaluateStructuredQuery(
                    nextAst,
                    liveQueryContext,
                    queryAnchorState?.globalIndex ?? null
                );
                syncQueryResultsToFeedbackPanel(nextEval);
            }
        },
        [queryActive, autoSyncQueryPanel, liveQueryContext, queryAnchorState, syncQueryResultsToFeedbackPanel]
    );

    const handleClearQuery = useCallback(() => {
        setQueryActive(false);
        queryHighlightRef.current = null;
        lassoPolygonRef.current = null;
        if (selectedClusterRef.current) {
            setSelectedCluster(null);
            selectedClusterRef.current = null;
            activeLearningDispatch({
                type: 'SET_SELECTION',
                payload: [],
            });
        }
        zoomedFunctionRef.current?.({
            transform: currentTransformRef.current || d3.zoomIdentity,
        });
    }, [activeLearningDispatch]);

    // Keep queryHighlightRef synchronized & redraw canvas ONLY when active query state actually changes
    useEffect(() => {
        const prevHighlight = queryHighlightRef.current;
        if (!queryActive || !queryEvaluation || queryEvaluation.missingSelectedState) {
            if (prevHighlight === null) {
                return;
            }
            queryHighlightRef.current = null;
            scheduleCanvasRedraw();
            return;
        }

        queryHighlightRef.current = {
            active: true,
            target: queryEvaluation.target,
            matchedStates: queryEvaluation.matchedStateSet,
            matchedEpisodes: queryEvaluation.matchedEpisodeSet,
            anchorStateIndex: queryEvaluation.requiresSelectedState
                ? effectiveQueryAnchorIndex
                : null,
        };
        scheduleCanvasRedraw();
    }, [queryActive, queryEvaluation, effectiveQueryAnchorIndex, scheduleCanvasRedraw]);

    // When switching from Graph mode back to 2D Map mode, trigger a fresh 2D canvas layout & draw
    useEffect(() => {
        if (isGraphModeActive) return;
        const params = lastDrawParamsRef.current;
        if (!params || !params.data || params.data.length === 0) return;
        const raf = window.requestAnimationFrame(() => {
            drawStateSpace(
                params.data,
                params.labels,
                params.actionData,
                params.actionSpaceSpec,
                params.differenceAnalysis,
                params.doneData,
                params.labelInfos,
                params.episodeIndices,
                params.gridData,
                params.predictedRewards,
                params.predictedUncertainties,
                params.segments
            );
        });
        return () => window.cancelAnimationFrame(raf);
    }, [isGraphModeActive, drawStateSpace]);

    // Keep 2D projection sized accurately when container dimensions change
    useEffect(() => {
        const el = embeddingRef.current;
        if (!el || typeof ResizeObserver === 'undefined') return;
        let prevW = Math.round(el.getBoundingClientRect().width);
        let prevH = Math.round(el.getBoundingClientRect().height);
        let resizeRaf: number | null = null;

        const ro = new ResizeObserver(() => {
            if (isGraphModeActiveRef.current) return;
            const rect = el.getBoundingClientRect();
            const nextW = Math.round(rect.width);
            const nextH = Math.round(rect.height);
            if (nextW <= 0 || nextH <= 0) return;
            if (Math.abs(nextW - prevW) < 2 && Math.abs(nextH - prevH) < 2) return;
            prevW = nextW;
            prevH = nextH;
            if (resizeRaf !== null) window.cancelAnimationFrame(resizeRaf);
            resizeRaf = window.requestAnimationFrame(() => {
                resizeRaf = null;
                const params = lastDrawParamsRef.current;
                if (!params || !params.data || params.data.length === 0) return;
                drawStateSpace(
                    params.data,
                    params.labels,
                    params.actionData,
                    params.actionSpaceSpec,
                    params.differenceAnalysis,
                    params.doneData,
                    params.labelInfos,
                    params.episodeIndices,
                    params.gridData,
                    params.predictedRewards,
                    params.predictedUncertainties,
                    params.segments
                );
            });
        });

        ro.observe(el);
        return () => {
            ro.disconnect();
            if (resizeRaf !== null) window.cancelAnimationFrame(resizeRaf);
        };
    }, [drawStateSpace]);

    const handleGraphSelectState = useCallback(
        (stateObj: SelectedState, additive: boolean, extraEpisodes?: number[]) => {
            if (stateObj.episode === null) return;
            const targetEpisode: number = stateObj.episode;
            setSelectedCoordinate({ x: null, y: null });
            selectedCoordinateRef.current = { x: null, y: null };
            setSelectedCluster(null);
            selectedClusterRef.current = null;
            lassoPolygonRef.current = null;

            setSelectedState(stateObj);
            selectedStateRef.current = stateObj;
            setSelectedTrajectory(targetEpisode);
            selectedTrajectoryRef.current = targetEpisode;

            const currentSelection = ((activeLearningState.selection || []) as SelectionItem[]).filter(
                (item) => item && (item.type === 'state' || item.type === 'trajectory')
            );

            if (additive) {
                const existingEps = new Set<number>();
                for (const item of currentSelection) {
                    if (item.type === 'state' && typeof item.data?.episode === 'number') {
                        existingEps.add(item.data.episode);
                    } else if (item.type === 'trajectory' && typeof item.data === 'number') {
                        existingEps.add(item.data);
                    }
                }
                const nextSelection = [...currentSelection];
                const candidates: number[] =
                    extraEpisodes && extraEpisodes.length > 0 ? extraEpisodes : [targetEpisode];
                const episodeIndices = activeLearningState.episodeIndices || [];
                const projStates = activeLearningState.projectionStates || [];

                for (const ep of candidates) {
                    if (existingEps.has(ep)) continue;
                    existingEps.add(ep);
                    if (ep === targetEpisode) {
                        nextSelection.push({ type: 'state', data: stateObj });
                    } else {
                        const startIdx = episodeIndices.indexOf(ep);
                        const globalIdx = startIdx >= 0 ? startIdx + (stateObj.step ?? 0) : 0;
                        const coord = projStates[globalIdx] || [stateObj.x ?? 0, stateObj.y ?? 0];
                        nextSelection.push({
                            type: 'state',
                            data: {
                                episode: ep,
                                step: stateObj.step ?? 0,
                                coords: [coord[0] ?? 0, coord[1] ?? 0],
                                x: coord[0] ?? 0,
                                y: coord[1] ?? 0,
                                index: globalIdx,
                            },
                        });
                    }
                }
                currentSelectionRef.current = nextSelection;
                activeLearningDispatch({
                    type: 'SET_SELECTION',
                    payload: nextSelection,
                });
            } else {
                const nextSelection: SelectionItem[] = [{ type: 'state', data: stateObj }];
                currentSelectionRef.current = nextSelection;
                activeLearningDispatch({
                    type: 'SET_SELECTION',
                    payload: nextSelection,
                });
            }
        },
        [activeLearningDispatch, activeLearningState.episodeIndices, activeLearningState.projectionStates, activeLearningState.selection]
    );

    const handleGraphSelectCluster = useCallback(
        (clusterObj: SelectedCluster) => {
            setSelectedState(null);
            selectedStateRef.current = null;
            setSelectedTrajectory(null);
            selectedTrajectoryRef.current = null;
            setSelectedCoordinate({ x: null, y: null });
            selectedCoordinateRef.current = { x: null, y: null };
            setSelectedCluster(clusterObj);
            selectedClusterRef.current = clusterObj;
            activeLearningDispatch({
                type: 'SET_SELECTION',
                payload: [
                    {
                        type: 'cluster',
                        label: clusterObj.label,
                        data: clusterObj.indices,
                    } as any,
                ],
            });
        },
        [activeLearningDispatch]
    );

    const handleGraphClearSelection = useCallback(() => {
        activeLearningDispatch({
            type: 'SET_SELECTION',
            payload: [],
        });
        setSelectedState(null);
        selectedStateRef.current = null;
        setSelectedTrajectory(null);
        selectedTrajectoryRef.current = null;
        setSelectedCluster(null);
        selectedClusterRef.current = null;
        lassoPolygonRef.current = null;
        setSelectedCoordinate({ x: null, y: null });
        selectedCoordinateRef.current = { x: null, y: null };
        setSelectedUserTrajectoryId(null);
        setSelectedUserDemo(null);
        selectedUserTrajectoryIdRef.current = null;
    }, [activeLearningDispatch]);

    const handleGraphDispatchColors = useCallback(
        (nextColors: Map<number, string>) => {
            const current = activeLearningState.trajectoryColors;
            if (current && current.size === nextColors.size) {
                let same = true;
                for (const [k, v] of nextColors.entries()) {
                    if (current.get(k) !== v) {
                        same = false;
                        break;
                    }
                }
                if (same) return;
            }
            activeLearningDispatch({
                type: 'SET_TRAJECTORY_COLORS',
                payload: nextColors,
            });
        },
        [activeLearningDispatch, activeLearningState.trajectoryColors]
    );

    const uniqueEpisodes = React.useMemo(
        () => Array.from(new Set(activeLearningState.episodeIndices || [])),
        [activeLearningState.episodeIndices]
    );
    const { orderedEpisodes, displayIndexByEpisode } = React.useMemo(
        () =>
            orderEpisodesBySimilarity(
                uniqueEpisodes,
                activeLearningState.trajectoryColors,
                activeLearningState.projectionStates,
                activeLearningState.episodeIndices
            ),
        [
            uniqueEpisodes,
            activeLearningState.trajectoryColors,
            activeLearningState.projectionStates,
            activeLearningState.episodeIndices,
        ]
    );

    return (
        <Box sx={{ display: 'flex', flexDirection: 'row', width: '100%', height: '100%', minHeight: 0, gap: 1 }}>
            {/* Left sidebar column for Start State selection and Episode overview */}
            <Box
                sx={{
                    width: 'clamp(116px, 9.5vw, 156px)',
                    flexShrink: 0,
                    boxSizing: 'border-box',
                    height: '100%',
                    minHeight: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 0.6,
                    pr: 0.75,
                    borderRight: `1px solid ${theme.palette.divider}`,
                    overflow: 'hidden',
                }}
            >
                {availableStartStates.length > 0 && (
                    <Box
                        sx={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 0.45,
                            maxHeight: '34%',
                            flexShrink: 0,
                            pb: 0.65,
                            borderBottom: `1px solid ${alpha(theme.palette.divider, 0.8)}`,
                        }}
                    >
                        <Typography
                            variant="caption"
                            sx={{
                                fontWeight: 700,
                                fontSize: '0.66rem',
                                textTransform: 'uppercase',
                                letterSpacing: '0.04em',
                                color: 'text.secondary',
                                px: 0.25,
                                lineHeight: 1.2,
                            }}
                        >
                            Start States
                        </Typography>
                        <Box
                            role="tablist"
                            aria-label="Starting positions"
                            sx={{
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'stretch',
                                gap: 0.45,
                                overflowY: 'auto',
                                overflowX: 'hidden',
                                px: 0.2,
                                py: 0.1,
                            }}
                        >
                            {availableStartStates.map((startInfo, idx) => {
                                const sid = Number(startInfo.start_id ?? idx);
                                const isActive = sid === selectedStartId;
                                const isPromptStart = startInfo.kind === 'prompt' || Boolean(startInfo.prompt);
                                const baseTitle = startInfo.label || (isPromptStart ? `Prompt ${sid + 1}` : `Start ${sid + 1}`);
                                const shortSubtitle = startInfo.subtitle
                                    ? startInfo.subtitle.length > 26
                                        ? `${startInfo.subtitle.slice(0, 24)}…`
                                        : startInfo.subtitle
                                    : '';
                                const tabDisplay = shortSubtitle && !baseTitle.includes(shortSubtitle)
                                    ? `${baseTitle} · ${shortSubtitle}`
                                    : baseTitle;
                                const tooltipText = startInfo.prompt
                                    ? `${baseTitle}: ${startInfo.prompt}`
                                    : startInfo.subtitle
                                        ? `${baseTitle} (${startInfo.subtitle})`
                                        : `${baseTitle} — shared initial state`;
                                return (
                                    <Tooltip key={`start-tab-${sid}`} title={tooltipText} placement="right" arrow>
                                        <Box
                                            component="button"
                                            type="button"
                                            role="tab"
                                            aria-selected={isActive}
                                            disabled={isLoading}
                                            onClick={() => {
                                                if (sid === selectedStartId) return;
                                                activeLearningDispatch({
                                                    type: 'SET_SELECTED_START_ID',
                                                    payload: sid,
                                                });
                                                loadData(sid);
                                            }}
                                            sx={{
                                                boxSizing: 'border-box',
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'space-between',
                                                gap: 0.4,
                                                width: '100%',
                                                minWidth: 0,
                                                px: 0.7,
                                                py: 0.4,
                                                borderRadius: 1,
                                                border: '1.5px solid',
                                                borderColor: isActive
                                                    ? theme.palette.primary.main
                                                    : alpha(theme.palette.divider, 0.9),
                                                bgcolor: isActive
                                                    ? alpha(theme.palette.primary.main, theme.palette.mode === 'dark' ? 0.24 : 0.12)
                                                    : theme.palette.background.paper,
                                                color: isActive
                                                    ? theme.palette.primary.main
                                                    : theme.palette.text.secondary,
                                                fontWeight: isActive ? 700 : 600,
                                                fontSize: '0.72rem',
                                                lineHeight: 1.25,
                                                cursor: isLoading ? 'default' : 'pointer',
                                                boxShadow: isActive ? theme.shadows[1] : 'none',
                                                transition: 'all 0.15s ease',
                                                '&:hover': {
                                                    borderColor: theme.palette.primary.main,
                                                    bgcolor: isActive
                                                        ? alpha(theme.palette.primary.main, theme.palette.mode === 'dark' ? 0.3 : 0.16)
                                                        : theme.palette.action.hover,
                                                },
                                            }}
                                        >
                                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.55, minWidth: 0, flex: 1 }}>
                                                <Box
                                                    component="span"
                                                    sx={{
                                                        width: 7,
                                                        height: 7,
                                                        borderRadius: '50%',
                                                        bgcolor: isActive ? theme.palette.primary.main : alpha(theme.palette.text.secondary, 0.45),
                                                        flexShrink: 0,
                                                    }}
                                                />
                                                <Box
                                                    component="span"
                                                    sx={{
                                                        overflow: 'hidden',
                                                        textOverflow: 'ellipsis',
                                                        whiteSpace: 'nowrap',
                                                        textAlign: 'left',
                                                    }}
                                                >
                                                    {tabDisplay}
                                                </Box>
                                            </Box>
                                            {typeof startInfo.episode_count === 'number' && startInfo.episode_count > 0 && (
                                                <Box
                                                    component="span"
                                                    sx={{
                                                        px: 0.45,
                                                        py: 0.05,
                                                        borderRadius: 0.75,
                                                        fontSize: '0.62rem',
                                                        fontWeight: 700,
                                                        flexShrink: 0,
                                                        bgcolor: isActive
                                                            ? alpha(theme.palette.primary.main, 0.16)
                                                            : alpha(theme.palette.grey[500], 0.14),
                                                        color: isActive
                                                            ? theme.palette.primary.main
                                                            : theme.palette.text.secondary,
                                                    }}
                                                >
                                                    {startInfo.episode_count}x
                                                </Box>
                                            )}
                                        </Box>
                                    </Tooltip>
                                );
                            })}
                        </Box>
                    </Box>
                )}

                <Typography
                    variant="caption"
                    sx={{
                        fontWeight: 700,
                        fontSize: '0.66rem',
                        textTransform: 'uppercase',
                        letterSpacing: '0.04em',
                        color: 'text.secondary',
                        px: 0.25,
                        lineHeight: 1.2,
                        flexShrink: 0,
                    }}
                >
                    Episodes{uniqueEpisodes.length > 0 ? ` (${uniqueEpisodes.length})` : ''}
                </Typography>

                <Box
                    sx={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'stretch',
                        gap: 0.55,
                        overflowY: 'auto',
                        overflowX: 'hidden',
                        flex: 1,
                        minHeight: 0,
                        px: 0.2,
                        py: 0.15,
                    }}
                >
                    {orderedEpisodes.map((ep: number) => {
                        const displayEp = getEpisodeDisplayNumber(ep, displayIndexByEpisode);
                        const color = (activeLearningState.trajectoryColors && activeLearningState.trajectoryColors.get(ep)) || getFallbackColor(ep);
                        const stat = (activeLearningState as any).episodeStats?.get(ep);
                        const avgR = stat?.avgReward ?? null;
                        const avgU = stat?.avgUncertainty ?? null;
                        const maxEpDiv = differenceAnalysisState?.episodeMaxDivergence.get(ep) ?? 0;
                        const hasStrongDivergence = maxEpDiv >= divergenceThreshold;

                        let indicatorColor = '#bbb';
                        if (avgR !== null && avgU !== null && activeLearningState.globalRewardRange && activeLearningState.globalUncertaintyRange) {
                            const [rMin, rMax] = activeLearningState.globalRewardRange;
                            const [uMin, uMax] = activeLearningState.globalUncertaintyRange;
                            const rNorm = (rMax > rMin) ? Math.min(1, Math.max(0, (avgR - rMin) / (rMax - rMin))) : 0.5;
                            const uNorm = (uMax > uMin) ? Math.min(1, Math.max(0, (avgU - uMin) / (uMax - uMin))) : 0.5;
                            indicatorColor = getContinuousVsupRgba(rNorm, uNorm, vsupColorScale).cssOverWhite;
                        }

                        const isSelected = selectedEpisodesSet.has(ep);
                        const hasFeedback = highlightedEpisodesSet?.has(ep) ?? false;
                        const hasCorrection = correctionEpisodesSet?.has(ep) ?? false;
                        const epQueryMatches =
                            queryActive && queryEvaluation && !queryEvaluation.missingSelectedState
                                ? queryEvaluation.episodeMatchCounts.get(ep) ?? 0
                                : null;
                        const dimmedByQuery = epQueryMatches !== null && epQueryMatches === 0 && !isSelected;
                        const ratedBorderColor = theme.palette.mode === 'dark' ? theme.palette.grey[600] : theme.palette.grey[400];
                        const borderColor =
                            epQueryMatches !== null && epQueryMatches > 0
                                ? QUERY_ACCENT_COLOR
                                : hasFeedback
                                    ? ratedBorderColor
                                    : color;
                        const indicatorDisplayColor = hasFeedback ? ratedBorderColor : indicatorColor;
                        const cardTextColor = hasFeedback ? theme.palette.text.secondary : theme.palette.text.primary;
                        const tooltipParts: string[] = [];
                        if (hasFeedback) tooltipParts.push('Feedback recorded for this episode');
                        if (hasStrongDivergence) {
                            tooltipParts.push(`Peak local divergence: ${Math.round(maxEpDiv * 100)}% vs. nearby trajectories`);
                        }
                        const tooltipTitle = tooltipParts.length > 0 ? tooltipParts.join(' · ') : undefined;
                        const baseBackground = hasFeedback ? theme.palette.action.hover : theme.palette.background.paper;
                        const backgroundColor = isSelected ? theme.palette.action.selected : baseBackground;
                        const boxShadowValue = isSelected ? theme.shadows[3] : theme.shadows[1];
                        const hoverShadowValue = isSelected ? theme.shadows[5] : theme.shadows[2];

                        return (
                            <Tooltip
                                key={`ep-tile-${ep}`}
                                title={tooltipTitle}
                                placement="right"
                                disableHoverListener={!tooltipTitle}
                                arrow
                            >
                                <Box
                                    onClick={(event) => handleEpisodeTileClick(ep, event)}
                                    onMouseEnter={() => {
                                        startEpisodeTileFlowAnimation(ep);
                                    }}
                                    onMouseLeave={() => {
                                        if (hoveredEpisodeRef.current === ep) {
                                            stopEpisodeTileFlowAnimation(ep);
                                            hoveredEpisodeRef.current = null;
                                            if (isGraphModeActiveRef.current) {
                                                setGraphRedrawSignal((s) => (s + 1) & 4095);
                                            }
                                            zoomedFunctionRef.current?.({
                                                transform: currentTransformRef.current || d3.zoomIdentity,
                                            });
                                        }
                                    }}
                                    sx={{
                                        boxSizing: 'border-box',
                                        cursor: 'pointer',
                                        border: '2px solid',
                                        borderColor,
                                        borderRadius: 1,
                                        px: 0.75,
                                        py: 0.5,
                                        bgcolor: backgroundColor,
                                        color: cardTextColor,
                                        boxShadow: boxShadowValue,
                                        width: '100%',
                                        minWidth: 0,
                                        flexShrink: 0,
                                        opacity: dimmedByQuery ? 0.45 : 1,
                                        transition: 'box-shadow 0.2s ease, transform 0.05s ease, opacity 0.15s ease',
                                        '&:hover': { boxShadow: hoverShadowValue },
                                    }}
                                >
                                    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 0.4, flexWrap: 'wrap' }}>
                                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.6, minWidth: 0 }}>
                                            <Box sx={{ width: 9, height: 9, borderRadius: '50%', bgcolor: indicatorDisplayColor, border: '1px solid #999', flexShrink: 0 }} />
                                            <Typography variant="caption" sx={{ fontWeight: 700, lineHeight: 1.2, whiteSpace: 'nowrap' }}>Ep {displayEp}</Typography>
                                        </Box>
                                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.35, flexWrap: 'wrap' }}>
                                            {epQueryMatches !== null && epQueryMatches > 0 && (
                                                <Box
                                                    component="span"
                                                    sx={{
                                                        px: 0.45,
                                                        py: 0.05,
                                                        borderRadius: 0.75,
                                                        fontSize: '0.62rem',
                                                        fontWeight: 700,
                                                        lineHeight: 1.25,
                                                        color: QUERY_ACCENT_COLOR,
                                                        bgcolor: alpha(QUERY_ACCENT_COLOR, 0.12),
                                                        border: `1px solid ${alpha(QUERY_ACCENT_COLOR, 0.4)}`,
                                                    }}
                                                >
                                                    {queryEvaluation?.target === 'trajectories'
                                                        ? 'Match'
                                                        : `${epQueryMatches} st`}
                                                </Box>
                                            )}
                                            {hasStrongDivergence && (
                                                <Box
                                                    component="span"
                                                    sx={{
                                                        px: 0.45,
                                                        py: 0.05,
                                                        borderRadius: 0.75,
                                                        fontSize: '0.62rem',
                                                        fontWeight: 700,
                                                        lineHeight: 1.25,
                                                        color: DECISION_DIVERGENCE_ACCENT,
                                                        bgcolor: alpha(DECISION_DIVERGENCE_ACCENT, 0.12),
                                                        border: `1px solid ${alpha(DECISION_DIVERGENCE_ACCENT, 0.38)}`,
                                                    }}
                                                >
                                                    Δ{Math.round(maxEpDiv * 100)}%
                                                </Box>
                                            )}
                                            {hasCorrection && (
                                                <Chip
                                                    size="small"
                                                    variant="outlined"
                                                    icon={<EditOutlinedIcon sx={{ fontSize: 14 }} />}
                                                    label="Corr."
                                                    sx={{
                                                        height: 19,
                                                        '& .MuiChip-label': { px: 0.5, fontSize: '0.6rem' },
                                                        '& .MuiChip-icon': { ml: 0.25 },
                                                    }}
                                                />
                                            )}
                                        </Box>
                                    </Box>
                                    <Typography variant="caption" sx={{ display: 'block', opacity: 0.9, fontSize: '0.68rem', mt: 0.15, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                        {avgR !== null ? `R: ${avgR.toFixed(2)}` : 'R: -'}{` `}|{` `}{avgU !== null ? `U: ${avgU.toFixed(2)}` : 'U: -'}
                                    </Typography>
                                </Box>
                            </Tooltip>
                        );
                    })}
                </Box>
            </Box>

            <EmbeddingWrapper>
                {/* Error alert */}
                {error && (
                    <Box
                        position="absolute"
                        top="50%"
                        left="50%"
                        sx={{ transform: 'translate(-50%, -50%)', zIndex: 20 }}
                    >
                        <Alert severity="error">{error}</Alert>
                    </Box>
                )}

                {/* Loading indicator */}
                {isLoading && (
                    <Box
                        position="absolute"
                        top="50%"
                        left="50%"
                        sx={{ transform: 'translate(-50%, -50%)', zIndex: 20 }}
                    >
                        <CircularProgress />
                    </Box>
                )}

                {/* Main visualization area */}
                <OnboardingHighlight stepId="select-trajectory" pulse={true} preserveLayout={true}>
                    <Box sx={{ flexGrow: 1, position: 'relative', width: '100%', height: '100%', minHeight: 300, minWidth: 240 }}>
                        <EmbeddingContainer
                            ref={embeddingRef}
                            sx={{ display: isGraphModeActive ? 'none' : 'block' }}
                        />
                        {isGraphModeActive && (activeLearningState.projectionStates || []).length > 0 && (
                            <ReasoningTrajectoryGraph
                                data={activeLearningState.projectionStates || []}
                                episodeIndices={activeLearningState.episodeIndices || []}
                                actionData={activeLearningState.actionData || []}
                                doneData={lastDrawParamsRef.current?.doneData || []}
                                actionSpaceSpec={actionSpaceSpec}
                                predictedRewards={activeLearningState.predicted_rewards || []}
                                predictedUncertainties={activeLearningState.predicted_uncertainties || []}
                                globalRewardRange={activeLearningState.globalRewardRange}
                                globalUncertaintyRange={activeLearningState.globalUncertaintyRange}
                                differenceAnalysis={differenceAnalysisState}
                                textTrajectories={textTrajectoriesMap}
                                userGeneratedTrajectories={activeLearningState.userGeneratedTrajectories || []}
                                currentPhase={activeLearningState.currentPhase}
                                vsupColorScale={vsupColorScale}
                                unselectedTrajectoryStyle={unselectedTrajectoryStyle}
                                showDecisionPoints={showDecisionPoints}
                                divergenceThreshold={divergenceThreshold}
                                semanticAnchorWeight={semanticAnchorWeight}
                                selectedState={selectedState}
                                selectedTrajectory={selectedTrajectory}
                                selectedEpisodesSet={selectedEpisodesSet}
                                selectedCluster={selectedCluster}
                                selectedUserTrajectoryId={selectedUserTrajectoryId}
                                multiSelectMode={multiSelectMode}
                                trajectoryColors={activeLearningState.trajectoryColors || new Map()}
                                displayIndexByEpisode={displayIndexByEpisode}
                                feedbackHighlights={feedbackHighlights || null}
                                queryHighlight={queryHighlightRef.current}
                                hoveredEpisodeRef={hoveredEpisodeRef}
                                tileHoverFlowRef={tileHoverFlowRef}
                                redrawSignal={graphRedrawSignal}
                                onSelectState={handleGraphSelectState}
                                onSelectCluster={handleGraphSelectCluster}
                                onSelectUserDemo={handleUserTrajectorySelection}
                                onClearSelection={handleGraphClearSelection}
                                onDispatchTrajectoryColors={handleGraphDispatchColors}
                            />
                        )}
                    </Box>
                </OnboardingHighlight>

                <Box
                    position="absolute"
                    bottom="20px"
                    left="50%"
                    sx={{
                        transform: 'translateX(-50%)',
                        zIndex: 10,
                        display: 'flex',
                        visibility: isLoading ? 'hidden' : 'visible'
                    }}
                >
                    {/* Fixed-width control group to prevent layout shift */}
                    <Box sx={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: 1.5 }}>
                        <Tooltip title="Clear Selection">
                            <IconButton
                                color="default"
                                sx={(theme) => ({
                                    width: 52,
                                    height: 52,
                                    backgroundColor: alpha(theme.palette.grey[500], 0.4),
                                    color: theme.palette.text.primary,
                                    border: `1px solid ${alpha(theme.palette.grey[500], 0.5)}`,
                                    boxShadow: `0 2px 8px ${alpha(theme.palette.grey[700], 0.2)}`,
                                    transition: 'background-color 0.2s ease, box-shadow 0.2s ease',
                                    '&:hover': {
                                        backgroundColor: alpha(theme.palette.grey[600], 0.55),
                                        boxShadow: `0 3px 10px ${alpha(theme.palette.grey[700], 0.3)}`,
                                    },
                                    '& .MuiSvgIcon-root': { fontSize: 24 },
                                })}
                                onClick={() => {
                                    activeLearningDispatch({
                                        type: 'SET_SELECTION',
                                        payload: []
                                    });
                                    // Clear local selection state
                                    setSelectedState(null);
                                    setSelectedTrajectory(null);
                                    setSelectedCluster(null);
                                    selectedClusterRef.current = null;
                                    lassoPolygonRef.current = null;
                                    setSelectedCoordinate({ x: null, y: null });
                                    setSelectedUserTrajectoryId(null);
                                    setSelectedUserDemo(null);
                                    selectedUserTrajectoryIdRef.current = null;
                                    // Ensure hold-to-multiselect and paint visual states are reset
                                    multiSelectModeRef.current = false;
                                    setMultiSelectMode(false);
                                    paintModeRef.current = false;
                                    setPaintModePinned(false);
                                    setAltKeyHeld(false);
                                }}
                            >
                                <DeleteIcon />
                            </IconButton>
                        </Tooltip>

                        <OnboardingHighlight stepId="multi-select-mode" pulse={true}>
                            <Tooltip
                                title={
                                    multiSelectMode
                                        ? 'Shift pressed: click trajectory to add, or drag empty space to lasso a cluster'
                                        : 'Hold Shift: click trajectories to multi-select, or drag empty space to lasso a cluster'
                                }
                            >
                                <Box
                                    sx={(theme) => {
                                        const activeColor = theme.palette.primary.main;
                                        return {
                                            width: 52,
                                            height: 52,
                                            borderRadius: '50%',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            backgroundColor: multiSelectMode
                                                ? alpha(activeColor, 0.95)
                                                : alpha(theme.palette.primary.main, 0.15),
                                            color: multiSelectMode ? theme.palette.common.white : theme.palette.primary.main,
                                            border: `1px solid ${alpha(activeColor, multiSelectMode ? 0.6 : 0.35)}`,
                                            boxShadow: multiSelectMode
                                                ? `0 3px 10px ${alpha(activeColor, 0.35)}`
                                                : `0 2px 8px ${alpha(theme.palette.grey[700], 0.25)}`,
                                            transition: 'background-color 0.2s ease, box-shadow 0.2s ease',
                                            '& .MuiSvgIcon-root': { fontSize: 24 },
                                        };
                                    }}
                                >
                                    <AddIcon />
                                </Box>
                            </Tooltip>
                        </OnboardingHighlight>

                        <Tooltip
                            title={
                                isGraphModeActive
                                    ? 'Switch to 2D Map / Projection view to paint trajectories'
                                    : latentPaintMode
                                        ? 'Trajectory Painter active: drag in projection to inverse-project new training data (click or Esc to exit)'
                                        : 'Paint Trajectory (click button or hold Alt/Option + drag in projection)'
                            }
                        >
                            <span>
                                <IconButton
                                    color="default"
                                    disabled={isSavingPaintedTrajectory || isGraphModeActive}
                                    sx={(theme) => {
                                        const activeColor = theme.palette.secondary.main;
                                        return {
                                            width: 52,
                                            height: 52,
                                            backgroundColor: latentPaintMode
                                                ? alpha(activeColor, 0.95)
                                                : alpha(activeColor, 0.15),
                                            color: latentPaintMode ? theme.palette.common.white : activeColor,
                                            border: `1px solid ${alpha(activeColor, latentPaintMode ? 0.65 : 0.35)}`,
                                            boxShadow: latentPaintMode
                                                ? `0 3px 10px ${alpha(activeColor, 0.35)}`
                                                : `0 2px 8px ${alpha(theme.palette.grey[700], 0.25)}`,
                                            transition: 'background-color 0.2s ease, box-shadow 0.2s ease',
                                            '&:hover': {
                                                backgroundColor: latentPaintMode
                                                    ? activeColor
                                                    : alpha(activeColor, 0.26),
                                            },
                                            '& .MuiSvgIcon-root': { fontSize: 23 },
                                        };
                                    }}
                                    onClick={() => {
                                        setPaintModePinned((active) => {
                                            const next = !active;
                                            paintModeRef.current = next || altKeyHeld;
                                            return next;
                                        });
                                        multiSelectModeRef.current = false;
                                        setMultiSelectMode(false);
                                    }}
                                >
                                    {isSavingPaintedTrajectory ? (
                                        <CircularProgress size={20} color="inherit" />
                                    ) : (
                                        <BrushIcon />
                                    )}
                                </IconButton>
                            </span>
                        </Tooltip>

                        <Typography
                            variant="caption"
                            component="div"
                            sx={{
                                position: 'absolute',
                                left: 'calc(100% + 10px)',
                                top: '50%',
                                transform: 'translateY(-50%)',
                                px: 1,
                                py: 0.4,
                                borderRadius: 1,
                                bgcolor:
                                    latentPaintMode || isSavingPaintedTrajectory
                                        ? 'rgba(156,39,176,0.10)'
                                        : 'rgba(25,118,210,0.08)',
                                color: 'text.secondary',
                                lineHeight: 1.25,
                                whiteSpace: 'nowrap',
                                pointerEvents: 'none',
                            }}
                        >
                            {latentPaintMode || isSavingPaintedTrajectory ? (
                                <>
                                    <Box component="span" sx={{ display: 'block', fontWeight: 600 }}>
                                        Paint: drag path in projection
                                    </Box>
                                    <Box component="span" sx={{ display: 'block' }}>
                                        {isSavingPaintedTrajectory
                                            ? 'Inverse-projecting path…'
                                            : 'Release to inverse-project'}
                                    </Box>
                                </>
                            ) : multiSelectMode ? (
                                <>
                                    <Box component="span" sx={{ display: 'block', fontWeight: 600 }}>
                                        Shift: click to add ({selectedTrajectoriesCount})
                                    </Box>
                                    <Box component="span" sx={{ display: 'block' }}>
                                        Drag empty space to lasso
                                    </Box>
                                </>
                            ) : (
                                <>
                                    <Box component="span" sx={{ display: 'block' }}>
                                        Shift: click add · drag lasso
                                    </Box>
                                    <Box component="span" sx={{ display: 'block' }}>
                                        Alt / Brush: paint trajectory
                                    </Box>
                                </>
                            )}
                        </Typography>
                    </Box>
                </Box>

                {/* Top-right Difference Analysis / Query Controls */}
                <Box
                    position="absolute"
                    top="10px"
                    right="12px"
                    sx={{ zIndex: 20, display: 'flex', gap: 1.5, alignItems: 'flex-start', pointerEvents: 'none' }}
                >
                    {/* Right-hand stack: Control Bar on top, Selected Cluster / Query Summary below */}
                    <Box
                        sx={{
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'flex-end',
                            gap: 0.75,
                            flexShrink: 0,
                            pointerEvents: 'auto',
                        }}
                    >
                        {/* Difference Visualization & Query Control Bar */}
                        {(activeLearningState.projectionStates || []).length > 0 && (
                            <Paper
                                elevation={2}
                                sx={{
                                    mt: 0.5,
                                    px: 1,
                                    py: 0.6,
                                    borderRadius: 1.5,
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 0.75,
                                    flexShrink: 0,
                                    backgroundColor: 'rgba(255, 255, 255, 0.95)',
                                    backdropFilter: 'blur(6px)',
                                    border: `1px solid ${actionEncodingMode === 'difference'
                                            ? alpha(DECISION_DIVERGENCE_ACCENT, 0.45)
                                            : alpha(theme.palette.divider, 0.9)
                                        }`,
                                }}
                            >
                                {/* Reasoning Graph vs. 2D Projection Toggle (Text Environments) */}
                                {isTextEnv && (
                                    <Box
                                        sx={{
                                            display: 'inline-flex',
                                            borderRadius: 1,
                                            p: 0.25,
                                            bgcolor: alpha(theme.palette.primary.main, 0.1),
                                            border: `1px solid ${alpha(theme.palette.primary.main, 0.25)}`,
                                        }}
                                    >
                                        <Tooltip title="Stage-aligned force-directed Reasoning Graph (nodes shaped/colored by sub-action, anchored by semantic projection)">
                                            <Box
                                                component="button"
                                                type="button"
                                                onClick={() => setTextVizMode('graph')}
                                                sx={{
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    gap: 0.4,
                                                    border: 'none',
                                                    borderRadius: 0.75,
                                                    px: 0.9,
                                                    py: 0.35,
                                                    fontSize: '0.72rem',
                                                    fontWeight: 700,
                                                    cursor: 'pointer',
                                                    bgcolor: textVizMode === 'graph' ? theme.palette.primary.main : 'transparent',
                                                    color: textVizMode === 'graph' ? '#ffffff' : theme.palette.text.secondary,
                                                    transition: 'all 0.15s ease',
                                                }}
                                            >
                                                <AccountTreeOutlinedIcon sx={{ fontSize: 14 }} />
                                                Graph
                                            </Box>
                                        </Tooltip>
                                        <Tooltip title="Continuous 2D state-space projection over the VSUP reward & uncertainty surface">
                                            <Box
                                                component="button"
                                                type="button"
                                                onClick={() => setTextVizMode('projection_2d')}
                                                sx={{
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    gap: 0.4,
                                                    border: 'none',
                                                    borderRadius: 0.75,
                                                    px: 0.9,
                                                    py: 0.35,
                                                    fontSize: '0.72rem',
                                                    fontWeight: 700,
                                                    cursor: 'pointer',
                                                    bgcolor: textVizMode === 'projection_2d' ? theme.palette.grey[800] : 'transparent',
                                                    color: textVizMode === 'projection_2d' ? '#ffffff' : theme.palette.text.secondary,
                                                    transition: 'all 0.15s ease',
                                                }}
                                            >
                                                <TimelineOutlinedIcon sx={{ fontSize: 14 }} />
                                                2D Map
                                            </Box>
                                        </Tooltip>
                                    </Box>
                                )}

                                {/* Segmented toggle: Δ Difference vs. Absolute */}
                                <Box
                                    sx={{
                                        display: 'inline-flex',
                                        borderRadius: 1,
                                        p: 0.25,
                                        bgcolor: alpha(theme.palette.grey[500], 0.14),
                                    }}
                                >
                                    <Tooltip title="Encode action glyphs & trajectory spines by local difference (Δ) from nearby trajectories">
                                        <Box
                                            component="button"
                                            type="button"
                                            onClick={() =>
                                                activeLearningDispatch({
                                                    type: 'SET_ACTION_ENCODING_MODE',
                                                    payload: 'difference',
                                                })
                                            }
                                            sx={{
                                                border: 'none',
                                                borderRadius: 0.75,
                                                px: 1,
                                                py: 0.35,
                                                fontSize: '0.72rem',
                                                fontWeight: 700,
                                                cursor: 'pointer',
                                                bgcolor:
                                                    actionEncodingMode === 'difference'
                                                        ? DECISION_DIVERGENCE_ACCENT
                                                        : 'transparent',
                                                color:
                                                    actionEncodingMode === 'difference'
                                                        ? '#ffffff'
                                                        : theme.palette.text.secondary,
                                                transition: 'all 0.15s ease',
                                            }}
                                        >
                                            Δ Diff
                                        </Box>
                                    </Tooltip>
                                    <Tooltip title="Encode action glyphs & trajectory spines by absolute action values">
                                        <Box
                                            component="button"
                                            type="button"
                                            onClick={() =>
                                                activeLearningDispatch({
                                                    type: 'SET_ACTION_ENCODING_MODE',
                                                    payload: 'absolute',
                                                })
                                            }
                                            sx={{
                                                border: 'none',
                                                borderRadius: 0.75,
                                                px: 1,
                                                py: 0.35,
                                                fontSize: '0.72rem',
                                                fontWeight: 700,
                                                cursor: 'pointer',
                                                bgcolor:
                                                    actionEncodingMode === 'absolute'
                                                        ? theme.palette.grey[800]
                                                        : 'transparent',
                                                color:
                                                    actionEncodingMode === 'absolute'
                                                        ? '#ffffff'
                                                        : theme.palette.text.secondary,
                                                transition: 'all 0.15s ease',
                                            }}
                                        >
                                            Absolute
                                        </Box>
                                    </Tooltip>
                                </Box>

                                {/* Decision Points visibility toggle */}
                                <Tooltip title="Show or hide Decision Point beacons where nearby trajectories diverge in action or state transition">
                                    <Box
                                        component="button"
                                        type="button"
                                        onClick={() => setShowDecisionPoints((prev) => !prev)}
                                        sx={{
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: 0.5,
                                            px: 0.9,
                                            py: 0.35,
                                            borderRadius: 1,
                                            cursor: 'pointer',
                                            fontSize: '0.72rem',
                                            fontWeight: 600,
                                            border: `1px solid ${showDecisionPoints
                                                    ? alpha(DECISION_DIVERGENCE_ACCENT, 0.55)
                                                    : alpha(theme.palette.grey[500], 0.35)
                                                }`,
                                            bgcolor: showDecisionPoints
                                                ? alpha(DECISION_DIVERGENCE_ACCENT, 0.1)
                                                : 'transparent',
                                            color: showDecisionPoints
                                                ? DECISION_DIVERGENCE_ACCENT
                                                : theme.palette.text.secondary,
                                        }}
                                    >
                                        <svg width="12" height="12" viewBox="-6 -6 12 12">
                                            <circle
                                                cx="0"
                                                cy="0"
                                                r="4.3"
                                                fill={showDecisionPoints ? '#e9d5ff' : '#f3f4f6'}
                                                stroke={
                                                    showDecisionPoints
                                                        ? DECISION_DIVERGENCE_ACCENT
                                                        : '#9ca3af'
                                                }
                                                strokeWidth="1.5"
                                            />
                                        </svg>
                                        Decision Pts ({differenceAnalysisState?.decisionPointHotspots.length ?? 0})
                                    </Box>
                                </Tooltip>

                                {/* Settings popover button */}
                                <Tooltip title="Configure VSUP background color scale, contours, and local trajectory difference settings">
                                    <IconButton
                                        size="small"
                                        onClick={(e) => setDiffSettingsAnchorEl(e.currentTarget)}
                                        sx={{
                                            p: 0.4,
                                            color: Boolean(diffSettingsAnchorEl)
                                                ? DECISION_DIVERGENCE_ACCENT
                                                : theme.palette.text.secondary,
                                        }}
                                    >
                                        <TuneIcon sx={{ fontSize: 17 }} />
                                    </IconButton>
                                </Tooltip>

                                {/* Natural-Language & Composable Block Query Bar */}
                                <StateQueryBar
                                    queryActive={queryActive}
                                    queryAst={queryAst}
                                    evaluation={queryEvaluation}
                                    queryContext={liveQueryContext}
                                    anchorState={queryAnchorState}
                                    displayIndexByEpisode={displayIndexByEpisode}
                                    autoSyncPanel={autoSyncQueryPanel}
                                    onChangeAst={handleChangeQueryAst}
                                    onToggleActive={setQueryActive}
                                    onClearQuery={handleClearQuery}
                                    onChangeAutoSyncPanel={setAutoSyncQueryPanel}
                                    onSyncToFeedbackPanel={() => syncQueryResultsToFeedbackPanel(queryEvaluation)}
                                />
                            </Paper>
                        )}

                        {/* Selected cluster / query summary card docked cleanly below the control bar */}
                        {selectedCluster && (
                            <Box
                                sx={{
                                    maxWidth: 340,
                                    backgroundColor: 'rgba(38, 41, 46, 0.88)',
                                    backdropFilter: 'blur(6px)',
                                    color: '#ffffff',
                                    px: 1.5,
                                    py: 1,
                                    borderRadius: 1.5,
                                    border: `1.5px solid ${queryActive ? alpha(QUERY_ACCENT_COLOR, 0.75) : 'rgba(255, 255, 255, 0.18)'
                                        }`,
                                    boxShadow: '0 4px 12px rgba(0, 0, 0, 0.24)',
                                    display: 'flex',
                                    alignItems: 'flex-start',
                                    justifyContent: 'space-between',
                                    gap: 1,
                                }}
                            >
                                <Box sx={{ minWidth: 0 }}>
                                    <Typography
                                        variant="subtitle2"
                                        sx={{
                                            fontWeight: 700,
                                            fontSize: '0.8rem',
                                            lineHeight: 1.3,
                                            wordBreak: 'break-word',
                                        }}
                                    >
                                        {selectedCluster.label}
                                    </Typography>
                                    <Typography variant="caption" sx={{ display: 'block', opacity: 0.85, mt: 0.25 }}>
                                        {selectedCluster.indices.length} states
                                    </Typography>
                                </Box>
                                <Tooltip title="Dismiss selection card">
                                    <IconButton
                                        size="small"
                                        onClick={() => {
                                            if (queryActive) {
                                                handleClearQuery();
                                            } else {
                                                setSelectedCluster(null);
                                                selectedClusterRef.current = null;
                                                lassoPolygonRef.current = null;
                                                activeLearningDispatch({
                                                    type: 'SET_SELECTION',
                                                    payload: [],
                                                });
                                                zoomedFunctionRef.current?.({
                                                    transform: currentTransformRef.current || d3.zoomIdentity,
                                                });
                                            }
                                        }}
                                        sx={{
                                            p: 0.25,
                                            mt: -0.2,
                                            mr: -0.4,
                                            color: 'rgba(255, 255, 255, 0.75)',
                                            '&:hover': { color: '#ffffff', bgcolor: 'rgba(255, 255, 255, 0.12)' },
                                        }}
                                    >
                                        <CloseIcon sx={{ fontSize: 15 }} />
                                    </IconButton>
                                </Tooltip>
                            </Box>
                        )}
                    </Box>

                    <Popover
                        open={Boolean(diffSettingsAnchorEl)}
                        anchorEl={diffSettingsAnchorEl}
                        onClose={() => setDiffSettingsAnchorEl(null)}
                        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
                        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
                        PaperProps={{
                            sx: {
                                mt: 0.75,
                                p: 2,
                                width: 318,
                                maxHeight: '78vh',
                                overflowY: 'auto',
                                borderRadius: 2,
                                boxShadow: '0 8px 24px rgba(15, 23, 42, 0.18)',
                            },
                        }}
                    >
                        {isTextEnv && (
                            <Box sx={{ mb: 1.75, pb: 1.5, borderBottom: `1px solid ${theme.palette.divider}` }}>
                                <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 0.4 }}>
                                    <Typography variant="subtitle2" sx={{ fontWeight: 700, fontSize: '0.82rem' }}>
                                        Reasoning Graph Layout Balance
                                    </Typography>
                                    <Typography variant="caption" sx={{ color: 'text.secondary', fontFamily: 'monospace' }}>
                                        {Math.round(semanticAnchorWeight * 100)}% proj.
                                    </Typography>
                                </Box>
                                <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mb: 0.8, lineHeight: 1.3 }}>
                                    Trade off untangled graph readability (left) vs. strict 2D projection similarity anchoring (right):
                                </Typography>
                                <Slider
                                    size="small"
                                    min={0}
                                    max={1}
                                    step={0.05}
                                    value={semanticAnchorWeight}
                                    onChange={(_e, val) => setSemanticAnchorWeight(val as number)}
                                    sx={{ mb: 0.25 }}
                                />
                                <Box sx={{ display: 'flex', justifyContent: 'space-between' }}>
                                    <Typography variant="caption" sx={{ fontSize: '0.65rem', color: 'text.secondary' }}>
                                        Max Readability
                                    </Typography>
                                    <Typography variant="caption" sx={{ fontSize: '0.65rem', color: 'text.secondary' }}>
                                        Projection Similarity
                                    </Typography>
                                </Box>
                            </Box>
                        )}

                        <Box sx={{ mb: 1.75, pb: 1.5, borderBottom: `1px solid ${theme.palette.divider}` }}>
                            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 0.6 }}>
                                <Typography variant="subtitle2" sx={{ fontWeight: 700, fontSize: '0.82rem' }}>
                                    Projection Space
                                </Typography>
                                {supportsEnvMap && effectiveEmbeddingMethod === ENV_MAP_METHOD && (
                                    <Box
                                        component="button"
                                        type="button"
                                        onClick={() => handleToggleEnvBackdrop(!showEnvBackdrop)}
                                        sx={{
                                            borderRadius: 1,
                                            px: 0.8,
                                            py: 0.25,
                                            fontSize: '0.68rem',
                                            fontWeight: 600,
                                            cursor: 'pointer',
                                            border: `1px solid ${showEnvBackdrop ? '#0f766e' : alpha(theme.palette.divider, 0.9)}`,
                                            bgcolor: showEnvBackdrop ? alpha('#0f766e', 0.1) : 'transparent',
                                            color: showEnvBackdrop ? '#0f766e' : theme.palette.text.secondary,
                                        }}
                                    >
                                        Map Backdrop: {showEnvBackdrop ? 'On' : 'Off'}
                                    </Box>
                                )}
                            </Box>
                            <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mb: 0.8, lineHeight: 1.3 }}>
                                Switch between direct 2D physical map coordinates and learned embeddings:
                            </Typography>
                            <Box
                                sx={{
                                    display: 'grid',
                                    gridTemplateColumns: supportsEnvMap ? 'repeat(4, 1fr)' : 'repeat(3, 1fr)',
                                    gap: 0.55,
                                }}
                            >
                                {(
                                    [
                                        ...(supportsEnvMap
                                            ? [{ id: ENV_MAP_METHOD, label: '2D Map' }]
                                            : []),
                                        { id: 'PCA', label: 'PCA' },
                                        { id: 'UMAP', label: 'UMAP' },
                                        { id: 't-SNE', label: 't-SNE' },
                                    ] as Array<{ id: string; label: string }>
                                ).map((opt) => {
                                    const active = effectiveEmbeddingMethod === opt.id;
                                    return (
                                        <Box
                                            key={`popover-proj-${opt.id}`}
                                            component="button"
                                            type="button"
                                            onClick={() => handleChangeEmbeddingMethod(opt.id)}
                                            sx={{
                                                py: 0.55,
                                                px: 0.4,
                                                borderRadius: 1,
                                                cursor: 'pointer',
                                                fontSize: '0.72rem',
                                                fontWeight: active ? 700 : 600,
                                                border: `1.5px solid ${active ? theme.palette.grey[900] : alpha(theme.palette.divider, 0.9)}`,
                                                bgcolor: active ? alpha(theme.palette.grey[900], 0.07) : '#ffffff',
                                                color: active ? theme.palette.text.primary : theme.palette.text.secondary,
                                            }}
                                        >
                                            {opt.label}
                                        </Box>
                                    );
                                })}
                            </Box>
                        </Box>

                        <Box sx={{ mb: 1.75, pb: 1.5, borderBottom: `1px solid ${theme.palette.divider}` }}>
                            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 0.6 }}>
                                <Typography variant="subtitle2" sx={{ fontWeight: 700, fontSize: '0.82rem' }}>
                                    Background VSUP Map
                                </Typography>
                                <Box
                                    component="button"
                                    type="button"
                                    onClick={() => handleToggleRewardContours(!showRewardContours)}
                                    sx={{
                                        borderRadius: 1,
                                        px: 0.8,
                                        py: 0.25,
                                        fontSize: '0.68rem',
                                        fontWeight: 600,
                                        cursor: 'pointer',
                                        border: `1px solid ${showRewardContours
                                                ? theme.palette.grey[800]
                                                : alpha(theme.palette.divider, 0.9)
                                            }`,
                                        bgcolor: showRewardContours
                                            ? alpha(theme.palette.grey[900], 0.08)
                                            : 'transparent',
                                        color: showRewardContours
                                            ? theme.palette.text.primary
                                            : theme.palette.text.secondary,
                                    }}
                                >
                                    Iso-Contours: {showRewardContours ? 'On' : 'Off'}
                                </Box>
                            </Box>
                            <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mb: 0.9, lineHeight: 1.3 }}>
                                Continuous RGBA opacity encodes reward confidence; choose the reward color scale:
                            </Typography>
                            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 0.65 }}>
                                {VSUP_COLOR_SCALE_OPTIONS.map((opt) => {
                                    const isSelectedScale = vsupColorScale === opt.id;
                                    return (
                                        <Box
                                            key={`popover-scale-${opt.id}`}
                                            component="button"
                                            type="button"
                                            onClick={() => handleChangeVsupColorScale(opt.id)}
                                            sx={{
                                                p: 0.65,
                                                borderRadius: 1,
                                                cursor: 'pointer',
                                                textAlign: 'left',
                                                border: `1.5px solid ${isSelectedScale
                                                        ? theme.palette.grey[900]
                                                        : alpha(theme.palette.divider, 0.9)
                                                    }`,
                                                bgcolor: isSelectedScale
                                                    ? alpha(theme.palette.grey[900], 0.05)
                                                    : '#ffffff',
                                                display: 'flex',
                                                flexDirection: 'column',
                                                gap: 0.35,
                                            }}
                                        >
                                            <Box
                                                sx={{
                                                    width: '100%',
                                                    height: 7,
                                                    borderRadius: 0.5,
                                                    background: opt.gradientCss,
                                                }}
                                            />
                                            <Typography
                                                variant="caption"
                                                sx={{
                                                    fontSize: '0.7rem',
                                                    fontWeight: isSelectedScale ? 700 : 600,
                                                    color: isSelectedScale
                                                        ? theme.palette.text.primary
                                                        : theme.palette.text.secondary,
                                                    lineHeight: 1.15,
                                                }}
                                            >
                                                {opt.label}
                                            </Typography>
                                        </Box>
                                    );
                                })}
                            </Box>
                        </Box>

                        <Box sx={{ mb: 1.75, pb: 1.5, borderBottom: `1px solid ${theme.palette.divider}` }}>
                            <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 0.4, fontSize: '0.82rem' }}>
                                Unselected Trajectory Contrast
                            </Typography>
                            <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mb: 0.9, lineHeight: 1.3 }}>
                                Choose how unselected episode lines contrast against the VSUP background:
                            </Typography>
                            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 0.6 }}>
                                {UNSELECTED_TRAJECTORY_STYLE_OPTIONS.map((opt) => {
                                    const activeStyle = unselectedTrajectoryStyle === opt.id;
                                    return (
                                        <Tooltip key={`traj-style-${opt.id}`} title={opt.description} placement="top">
                                            <Box
                                                component="button"
                                                type="button"
                                                onClick={() => handleChangeUnselectedTrajectoryStyle(opt.id)}
                                                sx={{
                                                    py: 0.6,
                                                    px: 0.5,
                                                    borderRadius: 1,
                                                    cursor: 'pointer',
                                                    border: `1.5px solid ${activeStyle
                                                            ? theme.palette.grey[900]
                                                            : alpha(theme.palette.divider, 0.9)
                                                        }`,
                                                    bgcolor: activeStyle
                                                        ? alpha(theme.palette.grey[900], 0.05)
                                                        : '#ffffff',
                                                    display: 'flex',
                                                    flexDirection: 'column',
                                                    alignItems: 'center',
                                                    gap: 0.35,
                                                }}
                                            >
                                                <svg width="28" height="10" viewBox="-14 -5 28 10" style={{ flexShrink: 0 }}>
                                                    {opt.id === 'light' ? (
                                                        <>
                                                            <line x1="-11" y1="0" x2="11" y2="0" stroke="#18212f" strokeWidth="3.6" strokeLinecap="round" />
                                                            <line x1="-11" y1="0" x2="11" y2="0" stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" />
                                                        </>
                                                    ) : opt.id === 'episode' ? (
                                                        <>
                                                            <defs>
                                                                <linearGradient id="popoverEpGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                                                                    <stop offset="0%" stopColor="#3b82f6" />
                                                                    <stop offset="50%" stopColor="#10b981" />
                                                                    <stop offset="100%" stopColor="#f59e0b" />
                                                                </linearGradient>
                                                            </defs>
                                                            <line x1="-11" y1="0" x2="11" y2="0" stroke="url(#popoverEpGrad)" strokeWidth="2.6" strokeLinecap="round" />
                                                        </>
                                                    ) : (
                                                        <line x1="-11" y1="0" x2="11" y2="0" stroke="#141b29" strokeWidth="2.4" strokeLinecap="round" />
                                                    )}
                                                </svg>
                                                <Typography
                                                    variant="caption"
                                                    sx={{
                                                        fontSize: '0.68rem',
                                                        fontWeight: activeStyle ? 700 : 600,
                                                        color: activeStyle
                                                            ? theme.palette.text.primary
                                                            : theme.palette.text.secondary,
                                                        lineHeight: 1.15,
                                                    }}
                                                >
                                                    {opt.label}
                                                </Typography>
                                            </Box>
                                        </Tooltip>
                                    );
                                })}
                            </Box>
                        </Box>

                        <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 0.5, fontSize: '0.82rem' }}>
                            Local Trajectory Difference Settings
                        </Typography>
                        <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mb: 1.5, lineHeight: 1.3 }}>
                            Compares each step against nearby trajectories using a spatial Gaussian fall-off kernel.
                        </Typography>

                        {/* Metric Focus */}
                        <Typography variant="caption" sx={{ fontWeight: 600, display: 'block', mb: 0.5 }}>
                            Divergence Signal
                        </Typography>
                        <Box sx={{ display: 'flex', gap: 0.5, mb: 1.5 }}>
                            {(
                                [
                                    { id: 'combined', label: 'Action + Trans.' },
                                    { id: 'action', label: 'Action Δ' },
                                    { id: 'transition', label: 'Transition Δ' },
                                ] as Array<{ id: DivergenceMetricFocus; label: string }>
                            ).map((opt) => (
                                <Box
                                    key={opt.id}
                                    component="button"
                                    type="button"
                                    onClick={() => setDivergenceFocus(opt.id)}
                                    sx={{
                                        flex: 1,
                                        py: 0.45,
                                        px: 0.5,
                                        borderRadius: 1,
                                        fontSize: '0.68rem',
                                        fontWeight: 600,
                                        cursor: 'pointer',
                                        border: `1px solid ${divergenceFocus === opt.id
                                                ? DECISION_DIVERGENCE_ACCENT
                                                : alpha(theme.palette.divider, 0.9)
                                            }`,
                                        bgcolor:
                                            divergenceFocus === opt.id
                                                ? alpha(DECISION_DIVERGENCE_ACCENT, 0.12)
                                                : 'transparent',
                                        color:
                                            divergenceFocus === opt.id
                                                ? DECISION_DIVERGENCE_ACCENT
                                                : theme.palette.text.secondary,
                                    }}
                                >
                                    {opt.label}
                                </Box>
                            ))}
                        </Box>

                        {/* Kernel Bandwidth Slider */}
                        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <Typography variant="caption" sx={{ fontWeight: 600 }}>
                                Neighborhood Radius (σ)
                            </Typography>
                            <Typography variant="caption" sx={{ color: 'text.secondary', fontFamily: 'monospace' }}>
                                {(kernelRadiusScale * 100).toFixed(1)}% span
                            </Typography>
                        </Box>
                        <Slider
                            size="small"
                            min={0.02}
                            max={0.18}
                            step={0.005}
                            value={kernelRadiusScale}
                            onChange={(_e, val) => setKernelRadiusScale(val as number)}
                            sx={{ color: DECISION_DIVERGENCE_ACCENT, mb: 1 }}
                        />

                        {/* Divergence Threshold Slider */}
                        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <Typography variant="caption" sx={{ fontWeight: 600 }}>
                                Decision Point Threshold
                            </Typography>
                            <Typography variant="caption" sx={{ color: 'text.secondary', fontFamily: 'monospace' }}>
                                {Math.round(divergenceThreshold * 100)}%
                            </Typography>
                        </Box>
                        <Slider
                            size="small"
                            min={0.15}
                            max={0.75}
                            step={0.02}
                            value={divergenceThreshold}
                            onChange={(_e, val) => setDivergenceThreshold(val as number)}
                            sx={{ color: DECISION_DIVERGENCE_ACCENT, mb: 1 }}
                        />

                        {/* Quick Jump List to Top Decision Points */}
                        {differenceAnalysisState && differenceAnalysisState.decisionPointHotspots.length > 0 && (
                            <Box sx={{ mt: 0.75, pt: 1, borderTop: `1px solid ${theme.palette.divider}` }}>
                                <Typography variant="caption" sx={{ fontWeight: 700, display: 'block', mb: 0.6 }}>
                                    Top Decision Forks (Click to Inspect)
                                </Typography>
                                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, maxHeight: 148, overflowY: 'auto' }}>
                                    {differenceAnalysisState.decisionPointHotspots.slice(0, 5).map((hp) => (
                                        <Box
                                            key={`hp-jump-${hp.globalIndex}`}
                                            onClick={() => {
                                                handleDecisionHotspotJump(hp);
                                                setDiffSettingsAnchorEl(null);
                                            }}
                                            sx={{
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'space-between',
                                                px: 0.9,
                                                py: 0.5,
                                                borderRadius: 1,
                                                cursor: 'pointer',
                                                bgcolor: alpha(DECISION_DIVERGENCE_ACCENT, 0.06),
                                                border: `1px solid ${alpha(DECISION_DIVERGENCE_ACCENT, 0.2)}`,
                                                '&:hover': {
                                                    bgcolor: alpha(DECISION_DIVERGENCE_ACCENT, 0.14),
                                                },
                                            }}
                                        >
                                            <Typography variant="caption" sx={{ fontWeight: 600, fontSize: '0.72rem' }}>
                                                Ep {getEpisodeDisplayNumber(hp.episodeIdx, displayIndexByEpisode)} · Step {hp.stepInEpisode}
                                            </Typography>
                                            <Typography
                                                variant="caption"
                                                sx={{
                                                    fontFamily: 'monospace',
                                                    fontWeight: 700,
                                                    fontSize: '0.7rem',
                                                    color: DECISION_DIVERGENCE_ACCENT,
                                                }}
                                            >
                                                Δ{Math.round(hp.combinedDivergence * 100)}% ({hp.neighborEpisodeCount} nb)
                                            </Typography>
                                        </Box>
                                    ))}
                                </Box>
                            </Box>
                        )}
                    </Popover>
                </Box>

                {/* Legend for object color */}
                {minMaxScale && (
                    <ObjectLegend>
                        <ColorLegend
                            minMax={minMaxScale}
                            title="Reward & Uncertainty (VSUP)"
                            colorScale={vsupColorScale}
                            showContours={showRewardContours}
                        />
                    </ObjectLegend>
                )}

                {/* Glyph legend */}
                <GlyphLegend>
                    <Legend
                        actionSpec={actionSpaceSpec}
                        encodingMode={actionEncodingMode}
                        showDecisionPoints={showDecisionPoints}
                        unselectedTrajectoryStyle={unselectedTrajectoryStyle}
                    />
                </GlyphLegend>

                {/* Load Data Hint Overlay */}
                {activeLearningState.shouldLoadNewData && (
                    <Box
                        sx={{
                            position: 'absolute',
                            top: 0,
                            left: 0,
                            right: 0,
                            bottom: 0,
                            backgroundColor: 'rgba(0, 0, 0, 0.4)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            zIndex: 1000,
                            backdropFilter: 'blur(2px)',
                        }}
                    >
                        <Paper
                            elevation={8}
                            sx={{
                                p: 3,
                                maxWidth: 400,
                                textAlign: 'center',
                                backgroundColor: 'rgba(255, 255, 255, 0.95)',
                                borderRadius: 2,
                            }}
                        >
                            <Typography variant="h6" sx={{ mb: 2, color: 'primary.main', fontWeight: 'bold' }}>
                                Training Stage Complete
                            </Typography>
                            <Typography variant="body1" sx={{ mb: 3, color: 'text.primary' }}>
                                Based on your feedback, the model has been updated. Continue with new data from the updated model.
                            </Typography>
                            <Button
                                variant="contained"
                                color="primary"
                                onClick={() => loadData()}
                                disabled={isLoading}
                                size="large"
                                sx={{
                                    px: 4,
                                    py: 1.5,
                                    fontSize: '1.1rem',
                                    fontWeight: 'bold',
                                }}
                            >
                                {isLoading ? 'Loading...' : 'Continue To Next Phase'}
                            </Button>
                        </Paper>
                    </Box>
                )}
            </EmbeddingWrapper>

        </Box>
    );

};

export default StateSequenceProjection;
