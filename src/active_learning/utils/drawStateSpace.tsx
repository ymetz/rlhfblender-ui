import { Dispatch, MutableRefObject, RefObject, SetStateAction } from 'react';
import * as d3 from 'd3';

import { UserDemoTrajectory } from '../../ActiveLearningContext';
import { Color2D } from '../projection_utils/2dcolormaps';
import { SelectedCluster, SelectedCoordinate, SelectedState, SelectionItem } from '../types/stateSequenceProjectionTypes';
import { canvasImageCache } from './canvasCache';
import {
    computeTrajectoryColors,
    getEpisodeDisplayNumber,
    getFallbackColor,
    orderEpisodesBySimilarity,
} from './trajectoryColors';
import {
    ActionSpaceSpec,
    DECISION_DIVERGENCE_ACCENT,
    DEFAULT_UNSELECTED_TRAJECTORY_STYLE,
    UnselectedTrajectoryStyle,
    ZSTARD_RING_STROKE,
    ZStarDSvgGeometry,
    aggregateActionWindowValues,
    computeTrajectoryFlowWavefront,
    computeZStarDSvgGeometry,
    drawActionEncodedTrajectory,
    drawNeutralTrajectory,
    findClosestEpisodeToPointer,
} from './actionEdgeEncoding';
import {
    ActionGlyphEncodingMode,
    DEFAULT_DIVERGENCE_THRESHOLD,
    DecisionPointHotspot,
    TrajectoryDifferenceAnalysis,
    computeDivergenceVisualStrength,
} from './trajectoryDifference';
import { buildGridAxesFromBounds } from './projectionGrid';
import {
    ENV_MAP_METHOD,
    drawSpatialEnvironmentBackdrop,
    drawSpatialEnvironmentOverlayOutlines,
    getSpatialEnvSpec,
    isSpatialEnvMapActive,
} from './spatialEnvBackdrops';
import { QUERY_ACCENT_COLOR, QueryTarget } from './stateQueryEngine';
import {
    DEFAULT_VSUP_COLOR_SCALE,
    VsupColorScaleId,
    getContinuousVsupRgba,
} from './vsupColors';
import {
    Point2D,
    computeLassoSelectedStateIndices,
    simplifyLassoPoints,
} from './lassoSelection';
import { endEpisodeTileHover } from './episodeTileHoverSync';

export interface QueryCanvasHighlight {
    active: boolean;
    target: QueryTarget;
    matchedStates: Set<number>;
    matchedEpisodes: Set<number>;
    anchorStateIndex: number | null;
}

let lastTrajectoryDebugSignature = '';


export interface DrawStateSpaceArgs {
    data?: number[][];
    labels?: any[];
    actionData?: any[];
    actionSpaceSpec?: ActionSpaceSpec | null;
    differenceAnalysis?: TrajectoryDifferenceAnalysis | null;
    actionEncodingModeRef?: MutableRefObject<ActionGlyphEncodingMode>;
    showDecisionPointsRef?: MutableRefObject<boolean>;
    unselectedTrajectoryStyleRef?: MutableRefObject<UnselectedTrajectoryStyle>;
    doneData?: any[];
    labelInfos?: any[];
    episodeIndices?: number[];
    gridData?: { prediction_image: string | null; uncertainty_image: string | null; bounds: any };
    predicted_rewards?: number[];
    predicted_uncertainties?: number[];
    segments?: any[];
    props?: any;
    activeLearningDispatch: Dispatch<any>;
    embeddingRef: RefObject<HTMLDivElement | null>;
    selectedStateRef: MutableRefObject<SelectedState | null>;
    selectedTrajectoryRef: MutableRefObject<number | null>;
    selectedCoordinateRef: MutableRefObject<SelectedCoordinate | null>;
    selectedClusterRef: MutableRefObject<SelectedCluster | null>;
    lassoPolygonRef?: MutableRefObject<Point2D[] | null>;
    selectedUserTrajectoryIdRef: MutableRefObject<string | null>;
    hoveredEpisodeRef?: MutableRefObject<number | null>;
    tileHoverFlowRef?: MutableRefObject<{ episodeIdx: number; progress: number } | null>;
    multiSelectModeRef: MutableRefObject<boolean>;
    paintModeRef?: MutableRefObject<boolean>;
    onLatentTrajectoryPaintedRef?: MutableRefObject<((coordinates: number[][]) => void) | undefined>;
    currentSelectionRef: MutableRefObject<SelectionItem[]>;
    feedbackHighlightsRef: MutableRefObject<{
        episodes: Set<number>;
        states: Set<number>;
        coordinates: Set<string>;
        clustersSignatures?: Set<string>;
    } | null>;
    queryHighlightRef?: MutableRefObject<QueryCanvasHighlight | null>;
    currentTransformRef: MutableRefObject<d3.ZoomTransform | null>;
    zoomBehaviorRef: MutableRefObject<any>;
    zoomedFunctionRef: MutableRefObject<((event: any) => void) | null>;
    fitEpisodeInViewRef: MutableRefObject<((episodeIdx: number) => void) | null>;
    handleUserTrajectorySelection: (trajectory: UserDemoTrajectory, pointIndex?: number) => void;
    setSelectedState: Dispatch<SetStateAction<SelectedState | null>>;
    setSelectedTrajectory: Dispatch<SetStateAction<number | null>>;
    setSelectedCoordinate: Dispatch<SetStateAction<SelectedCoordinate>>;
    setSelectedCluster: Dispatch<SetStateAction<SelectedCluster | null>>;
    maxUncertaintySegments: number;
    userGeneratedTrajectories: UserDemoTrajectory[];
    userTrajectoryCoordinateTransform?: { sx: number; sy: number; tx: number; ty: number } | null;
    gridPredictionImage: string | null;
    currentPhase: number;
    vsupColorScale?: VsupColorScaleId;
    showRewardContours?: boolean;
    environmentId?: string;
    embeddingMethod?: string;
    showEnvBackdrop?: boolean;
    activeStartState?: any | null;
}


const drawTrajectory = (
    context: CanvasRenderingContext2D | null,
    points: number[][],
    color: string,
    lineWidth = 2
) => {
    if (!context || points.length < 2) return;

    //context.strokeStyle = color;
    context.strokeStyle = color;
    context.lineWidth = lineWidth;
    context.beginPath();
    context.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < points.length; i++) {
        context.lineTo(points[i][0], points[i][1]);
    }
    context.stroke();
};

let lastDispatchedTrajectoryColors: Map<number, string> | null = null;

function dispatchTrajectoryColorsIfChanged(
    dispatch: (action: any) => void,
    nextColors: Map<number, string>
) {
    if (
        lastDispatchedTrajectoryColors &&
        lastDispatchedTrajectoryColors.size === nextColors.size
    ) {
        let identical = true;
        for (const [ep, col] of nextColors.entries()) {
            if (lastDispatchedTrajectoryColors.get(ep) !== col) {
                identical = false;
                break;
            }
        }
        if (identical) return;
    }
    lastDispatchedTrajectoryColors = new Map(nextColors);
    dispatch({
        type: 'SET_TRAJECTORY_COLORS',
        payload: nextColors,
    });
}

export const drawStateSpaceVisualization = (args: DrawStateSpaceArgs) => {
    const {
        data = [],
        labels = [],
        actionData = [],
        actionSpaceSpec = null,
        differenceAnalysis = null,
        actionEncodingModeRef,
        showDecisionPointsRef,
        unselectedTrajectoryStyleRef,
        doneData = [],
        labelInfos = [],
        episodeIndices = [],
        gridData = { prediction_image: null, uncertainty_image: null, bounds: null },
        predicted_rewards = [],
        predicted_uncertainties = [],
        segments = [],
        props = {},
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
        userGeneratedTrajectories,
        userTrajectoryCoordinateTransform = null,
        gridPredictionImage,
        currentPhase = 0,
        vsupColorScale = DEFAULT_VSUP_COLOR_SCALE,
        showRewardContours = false,
        environmentId = '',
        embeddingMethod = ENV_MAP_METHOD,
        showEnvBackdrop = true,
        activeStartState = null,
    } = args;

    const spatialSpec = isSpatialEnvMapActive(environmentId, embeddingMethod)
        ? getSpatialEnvSpec(environmentId)
        : null;
    const isSpatialMap = Boolean(spatialSpec);



    const margin = { top: 0, right: 0, bottom: 0, left: 0 };
    const done_idx = doneData.reduce((a, elem, i) => (elem === true && a.push(i), a), []);

    if (!embeddingRef.current || !embeddingRef.current.parentElement) return;

    const containerElement = embeddingRef.current;
    const container = d3.select(containerElement);

    // Use the saved transform from currentTransformRef if available
    const savedTransform = currentTransformRef.current;

    // Clear any existing SVG/canvas content including segment overlays
    container.selectAll('*').remove();
    container.style('position', 'relative');

    const measuredRect = containerElement.getBoundingClientRect();
    const svgWidth =
        Math.round(measuredRect.width) ||
        containerElement.clientWidth ||
        (containerElement.parentElement?.clientWidth ?? 0);
    const svgHeight =
        Math.round(measuredRect.height) ||
        containerElement.clientHeight ||
        (containerElement.parentElement?.clientHeight ?? 0);

    if (svgWidth <= 0 || svgHeight <= 0) {
        console.warn('StateSequenceProjection: Invalid dimensions detected, skipping render', { svgWidth, svgHeight });
        return;
    }

    let processedData = data.map((k, i) => [...k, episodeIndices[i] || 0]);
    const userTrajectories = (userGeneratedTrajectories || [])
        .filter((trajectory) => trajectory.phase === currentPhase)
        .map((trajectory) => {
            const skipTransform =
                trajectory.source === 'latent_painter' ||
                trajectory.metadata?.source === 'latent_painter' ||
                trajectory.metadata?.coordinate_space === 'display';
            if (
                skipTransform ||
                !userTrajectoryCoordinateTransform ||
                !Array.isArray(trajectory.projection) ||
                trajectory.projection.length === 0
            ) {
                return trajectory;
            }

            const { sx, sy, tx, ty } = userTrajectoryCoordinateTransform;
            const transformedProjection = trajectory.projection.map((point: number[]) => [
                sx * Number(point[0]) + tx,
                sy * Number(point[1]) + ty,
            ]);

            return {
                ...trajectory,
                projection: transformedProjection,
            };
        });

    // Create quad tree for fast point lookup
    const quadTree = d3.quadtree(
        processedData.map((d, i) => [d[0], d[1], i]),
        (d) => d[0],
        (d) => d[1]
    );

    // Create canvas for background rendering
    const canvas = container.append('canvas')
        .attr('width', svgWidth)
        .attr('height', svgHeight)
        .style('position', 'absolute')
        .style('top', '0px')
        .style('left', '0px')
        .style('z-index', '1')
        .node();


    const context = canvas ? canvas.getContext('2d') : null;

    // Create SVG overlay directly as the canonical zoom/event host (no intermediate <g> wrapper)
    const svg = container
        .append('svg')
        .attr('width', svgWidth)
        .attr('height', svgHeight)
        .style('position', 'absolute')
        .style('top', '0px')
        .style('left', '0px')
        .style('z-index', '2')
        .style('user-select', 'none');

    // Set up scales
    // Prefer globally consistent bounds from gridData if available to ensure
    // a stable coordinate system and aspect ratio across checkpoints.
    const hasGlobalBounds = gridData && gridData.bounds &&
        typeof gridData.bounds.x_min === 'number' && typeof gridData.bounds.x_max === 'number' &&
        typeof gridData.bounds.y_min === 'number' && typeof gridData.bounds.y_max === 'number';

    let xDomain: [number, number];
    let yDomain: [number, number];

    if (isSpatialMap && spatialSpec) {
        // Frame the canonical 2D environment map bounds while preserving its physical/corridor aspect ratio
        // inside (svgWidth, svgHeight) so the environment backdrop and trajectories are never stretched.
        const bx0 = hasGlobalBounds ? Math.min(spatialSpec.xRange[0], gridData.bounds.x_min) : spatialSpec.xRange[0];
        const bx1 = hasGlobalBounds ? Math.max(spatialSpec.xRange[1], gridData.bounds.x_max) : spatialSpec.xRange[1];
        const by0 = hasGlobalBounds ? Math.min(spatialSpec.yRange[0], gridData.bounds.y_min) : spatialSpec.yRange[0];
        const by1 = hasGlobalBounds ? Math.max(spatialSpec.yRange[1], gridData.bounds.y_max) : spatialSpec.yRange[1];
        const cx = 0.5 * (bx0 + bx1);
        const cy = 0.5 * (by0 + by1);
        const targetAspect = spatialSpec.displayAspect;
        const panelAspect = svgWidth / Math.max(svgHeight, 1);
        let halfSpanX = 0.5 * (bx1 - bx0) * 1.06;
        let halfSpanY = 0.5 * (by1 - by0) * 1.06;
        if (panelAspect > targetAspect) {
            halfSpanX *= panelAspect / targetAspect;
        } else if (panelAspect > 0) {
            halfSpanY *= targetAspect / panelAspect;
        }
        xDomain = [cx - halfSpanX, cx + halfSpanX];
        yDomain = [cy - halfSpanY, cy + halfSpanY];
    } else if (hasGlobalBounds) {
        // Use the projection bounds coming from the backend image metadata
        xDomain = [gridData.bounds.x_min, gridData.bounds.x_max];
        yDomain = [gridData.bounds.y_min, gridData.bounds.y_max];
    } else {
        // Fallback to data-driven extents with modest padding
        const xExtent = d3.extent(processedData.map((d) => d[0])) as [
            number | undefined,
            number | undefined
        ];
        const yExtent = d3.extent(processedData.map((d) => d[1])) as [
            number | undefined,
            number | undefined
        ];
        const x0 = xExtent[0] ?? 0;
        const x1 = xExtent[1] ?? x0 + 1;
        const y0 = yExtent[0] ?? 0;
        const y1 = yExtent[1] ?? y0 + 1;
        const xPadding = (x1 - x0) * 0.1; // 10% padding
        const yPadding = (y1 - y0) * 0.1; // 10% padding
        xDomain = [x0 - xPadding, x1 + xPadding];
        yDomain = [y0 - yPadding, y1 + yPadding];
    }

    const xScale = d3.scaleLinear().domain(xDomain).range([0, svgWidth]);
    const yScale = d3.scaleLinear().range([svgHeight, 0]).domain(yDomain);
    const projectionGridAxes = buildGridAxesFromBounds(
        {
            x_min: xDomain[0],
            x_max: xDomain[1],
            y_min: yDomain[0],
            y_max: yDomain[1],
            grid_resolution: gridData?.bounds?.grid_resolution,
        },
        gridData?.bounds?.grid_resolution,
    );

    // Set up color mapping
    Color2D.ranges = { x: xDomain, y: yDomain };
    const colorMapInitiallyReady = Color2D.isReady();
    void Color2D.ensureReady();

    const localHoverFallbackRef: MutableRefObject<number | null> = { current: null };
    const activeHoverRef = hoveredEpisodeRef ?? localHoverFallbackRef;

    // Pre-build per-episode paths, actions, global indices, and scaled polylines
    const episodeToPaths = new Map<number, number[][]>();
    const episodeToActions = new Map<number, any[]>();
    const episodeGlobalIndices = new Map<number, number[]>();

    episodeIndices.forEach((episodeIdx, i) => {
        if (!episodeToPaths.has(episodeIdx)) {
            episodeToPaths.set(episodeIdx, []);
            episodeToActions.set(episodeIdx, []);
            episodeGlobalIndices.set(episodeIdx, []);
        }
        if (i < processedData.length) {
            episodeToPaths.get(episodeIdx)!.push(processedData[i]);
            episodeToActions.get(episodeIdx)!.push(i < actionData.length ? actionData[i] : null);
            episodeGlobalIndices.get(episodeIdx)!.push(i);
        }
    });

    // Trim trailing auto-reset observation from each trajectory (unless terminal step was restored, e.g. text trajectories)
    const preserveTerminalStep = Boolean(props?.preserveTerminalStep);
    episodeToPaths.forEach((pathPoints, episodeIdx) => {
        if (pathPoints.length > 1) {
            const firstPt = pathPoints[0];
            const lastPt = pathPoints[pathPoints.length - 1];
            const isAutoResetDuplicate =
                Math.hypot((lastPt?.[0] ?? 0) - (firstPt?.[0] ?? 0), (lastPt?.[1] ?? 0) - (firstPt?.[1] ?? 0)) < 1e-5;
            if (!preserveTerminalStep || isAutoResetDuplicate) {
                pathPoints.pop();
                const acts = episodeToActions.get(episodeIdx);
                if (acts && acts.length > 1) acts.pop();
                const gIdxs = episodeGlobalIndices.get(episodeIdx);
                if (gIdxs && gIdxs.length > 1) gIdxs.pop();
            }
        }
    });

    const episodeToScaledPaths = new Map<number, number[][]>();
    episodeToPaths.forEach((pathPoints, episodeIdx) => {
        episodeToScaledPaths.set(
            episodeIdx,
            pathPoints.map((p: number[]) => [xScale(p[0]), yScale(p[1])])
        );
    });

    // Compute 2D-colormap colors from trajectory endpoints (used for end-glyphs and Ep cards)
    let computedTrajectoryColors = computeTrajectoryColors(episodeToPaths);
    dispatchTrajectoryColorsIfChanged(activeLearningDispatch, computedTrajectoryColors);

    // Get grid data
    const grid_prediction_image = gridData.prediction_image || gridPredictionImage;

    // Pre-compute continuous VSUP colors (composited over white for solid point fills)
    const point_colors = processedData.map((_d, i) => {
        const reward = predicted_rewards[i] || 0;
        const uncertainty = predicted_uncertainties[i] || 0;
        return getContinuousVsupRgba(reward, uncertainty, vsupColorScale).cssOverWhite;
    });

    // Create unique cache keys based on current parameters + start position + VSUP visual config
    const cacheKey = `${props.benchmarkId}_${props.checkpointStep}_s${props.startId ?? 0}_${props.embeddingMethod}`;
    const predictionCacheKey = `prediction_${cacheKey}_${vsupColorScale}_${showRewardContours ? 'contours' : 'flat'}`;
    const uncertaintyCacheKey = `uncertainty_${cacheKey}`;

    // Preload and cache grid images with their bounds
    if (grid_prediction_image && !canvasImageCache.has(predictionCacheKey)) {
        const img = new Image();
        img.onload = () => {
            let matteCanvas: HTMLCanvasElement | null = null;
            if (typeof document !== 'undefined') {
                const mw = img.naturalWidth || img.width || 500;
                const mh = img.naturalHeight || img.height || 500;
                const mc = document.createElement('canvas');
                mc.width = mw;
                mc.height = mh;
                const mCtx = mc.getContext('2d');
                if (mCtx) {
                    // Composite VSUP onto pure white (#ffffff) so high uncertainty (low alpha)
                    // always shifts toward white/bright, matching the VSUP legend on every map!
                    mCtx.fillStyle = '#ffffff';
                    mCtx.fillRect(0, 0, mw, mh);
                    mCtx.drawImage(img, 0, 0, mw, mh);
                    matteCanvas = mc;
                }
            }
            canvasImageCache.set(predictionCacheKey, {
                image: img,
                matteCanvas,
                bounds: gridData.bounds,
            });

            // Trigger a redraw now that the image is available, using current transform
            if (context) {
                const svgNode = svg.node();
                if (svgNode) {
                    zoomed({ transform: d3.zoomTransform(svgNode as Element) });
                }
            }
        };

        img.onerror = (e) => {
            console.error('Failed to load grid prediction image:', e);
        };

        img.src = `data:image/png;base64,${grid_prediction_image}`;
    }

    // Similarly for uncertainty image
    if (gridData.uncertainty_image && !canvasImageCache.has(uncertaintyCacheKey)) {
        const img = new Image();
        img.onload = () => {
            canvasImageCache.set(uncertaintyCacheKey, {
                image: img,
                bounds: gridData.bounds
            });
        };

        img.onerror = (e) => {
            console.error('Failed to load grid uncertainty image:', e);
        };

        img.src = `data:image/png;base64,${gridData.uncertainty_image}`;
    }

    // Helper function to calculate image bounds matching the projection space
    function calculateImageBounds(
        xScale: d3.ScaleLinear<number, number>,
        yScale: d3.ScaleLinear<number, number>,
        bounds: any,
    ) {
        // If we have grid data with bounds, use them exactly (no additional padding)
        // Backend already applies consistent 15% margin in global bounds computation
        if (bounds) {
            return {
                x: xScale(bounds.x_min),
                y: yScale(bounds.y_max), // Note: y axis is flipped in SVG coordinate system
                width: xScale(bounds.x_max) - xScale(bounds.x_min),
                height: yScale(bounds.y_min) - yScale(bounds.y_max)
            };
        }

        // Fallback to using the chart dimensions
        return {
            x: 0,
            y: 0,
            width: svgWidth,
            height: svgHeight
        };
    }

    // Helper function to draw image to canvas with transform
    function drawImageToCanvas(
        ctx: CanvasRenderingContext2D | null,
        imageKey: string,
        transform: d3.ZoomTransform,
        width: number,
        height: number,
        opacityMultiplier = 1.0,
        preferWhiteMatte = false,
    ) {
        if (!ctx) return;

        const imgData = canvasImageCache.get(imageKey);
        if (!imgData || !imgData.image) return;
        const srcDrawable = preferWhiteMatte && imgData.matteCanvas ? imgData.matteCanvas : imgData.image;
        const srcW = srcDrawable.width;
        const srcH = srcDrawable.height;

        ctx.save();

        // Apply transformation (caller clears canvas once before compositing layers)
        ctx.translate(transform.x, transform.y);
        ctx.scale(transform.k, transform.k);

        // Calculate image bounds in projection space
        const imageBounds = calculateImageBounds(xScale, yScale, imgData.bounds);

        ctx.globalAlpha = opacityMultiplier;
        ctx.drawImage(
            srcDrawable,
            0, 0, srcW, srcH,
            imageBounds.x, imageBounds.y, imageBounds.width, imageBounds.height
        );

        ctx.restore();
    }

    function drawProjectionCrossGrid(
        ctx: CanvasRenderingContext2D | null,
        transform: d3.ZoomTransform,
    ) {
        if (!ctx || !projectionGridAxes) return;

        const { xValues, yValues } = projectionGridAxes;
        if (!xValues.length || !yValues.length) return;

        const xSpacing = xValues.length > 1 ? Math.abs(xScale(xValues[1]) - xScale(xValues[0])) : svgWidth;
        const ySpacing = yValues.length > 1 ? Math.abs(yScale(yValues[1]) - yScale(yValues[0])) : svgHeight;
        const minSpacingScreenPx = Math.max(1, Math.min(xSpacing, ySpacing) * transform.k);

        const targetMaxCrosses = 2000;
        const countStride = Math.max(1, Math.ceil(Math.sqrt((xValues.length * yValues.length) / targetMaxCrosses)));
        const spacingStride = Math.max(1, Math.ceil(8 / minSpacingScreenPx));
        const stride = Math.max(countStride, spacingStride);

        const crossHalfScreenPx = Math.max(1.4, Math.min(4.2, minSpacingScreenPx * 0.18));
        const crossHalfLocal = crossHalfScreenPx / Math.max(transform.k, 0.2);
        const majorGridInterval = 5;
        const maxMajorGridLines = 120;
        const zeroCoordEpsilon = 1e-9;

        ctx.save();
        ctx.globalAlpha = 1;

        const firstX = xScale(xValues[0]);
        const lastX = xScale(xValues[xValues.length - 1]);
        const firstY = yScale(yValues[0]);
        const lastY = yScale(yValues[yValues.length - 1]);

        const majorXIndices = xValues
            .map((_, index) => index)
            .filter((index) =>
                index > 0 &&
                index < xValues.length - 1 &&
                index % majorGridInterval === 0 &&
                Math.abs(xValues[index]) > zeroCoordEpsilon
            );
        const majorYIndices = yValues
            .map((_, index) => index)
            .filter((index) =>
                index > 0 &&
                index < yValues.length - 1 &&
                index % majorGridInterval === 0 &&
                Math.abs(yValues[index]) > zeroCoordEpsilon
            );
        const xLineStride = Math.max(1, Math.ceil(majorXIndices.length / maxMajorGridLines));
        const yLineStride = Math.max(1, Math.ceil(majorYIndices.length / maxMajorGridLines));

        // Major grid as full lines.
        ctx.beginPath();
        ctx.strokeStyle = 'rgba(86, 94, 102, 0.55)';
        ctx.lineWidth = 0.9 / Math.max(transform.k, 0.2);
        for (let idx = 0; idx < majorXIndices.length; idx += xLineStride) {
            const px = xScale(xValues[majorXIndices[idx]]);
            ctx.moveTo(px, firstY);
            ctx.lineTo(px, lastY);
        }
        for (let idx = 0; idx < majorYIndices.length; idx += yLineStride) {
            const py = yScale(yValues[majorYIndices[idx]]);
            ctx.moveTo(firstX, py);
            ctx.lineTo(lastX, py);
        }
        ctx.stroke();

        // Minor grid as crosses.
        ctx.beginPath();
        ctx.strokeStyle = 'rgba(150, 158, 166, 0.58)';
        ctx.lineWidth = 0.8 / Math.max(transform.k, 0.2);
        for (let xi = 0; xi < xValues.length; xi += stride) {
            for (let yi = 0; yi < yValues.length; yi += stride) {
                const px = xScale(xValues[xi]);
                const py = yScale(yValues[yi]);
                ctx.moveTo(px - crossHalfLocal, py);
                ctx.lineTo(px + crossHalfLocal, py);
                ctx.moveTo(px, py - crossHalfLocal);
                ctx.lineTo(px, py + crossHalfLocal);
            }
        }
        ctx.stroke();
        ctx.restore();
    }

    const firstEpisodePath = episodeToPaths.values().next().value as number[][] | undefined;
    const firstEpisodeStartXY: [number, number] | null =
        firstEpisodePath && firstEpisodePath.length > 0
            ? [Number(firstEpisodePath[0][0]), Number(firstEpisodePath[0][1])]
            : null;

    const MIN_ZOOM_SCALE = 0.2;
    const MAX_ZOOM_SCALE = 15;
    const translateMinX = -svgWidth * 2;
    const translateMinY = -svgHeight * 2;
    const translateMaxX = svgWidth * 3;
    const translateMaxY = svgHeight * 3;

    const constrainTransform = (t: d3.ZoomTransform): d3.ZoomTransform => {
        const dx0 = t.invertX(0) - translateMinX;
        const dx1 = t.invertX(svgWidth) - translateMaxX;
        const dy0 = t.invertY(0) - translateMinY;
        const dy1 = t.invertY(svgHeight) - translateMaxY;
        const adjustX = dx1 > dx0 ? (dx0 + dx1) / 2 : Math.min(0, dx0) || Math.max(0, dx1);
        const adjustY = dy1 > dy0 ? (dy0 + dy1) / 2 : Math.min(0, dy0) || Math.max(0, dy1);
        if (adjustX === 0 && adjustY === 0) {
            return t;
        }
        return t.translate(adjustX, adjustY);
    };

    // Fixed full-viewport backdrop rect directly on <svg> (outside .view) for hover & click hit-testing
    const view_rect = svg
        .append('rect')
        .attr('class', 'viewport-hit-rect')
        .attr('x', 0)
        .attr('y', 0)
        .attr('height', svgHeight)
        .attr('width', svgWidth)
        .style('fill', 'transparent')
        .style('pointer-events', 'all');

    // Create transformed view group above the fixed viewport backdrop
    const view = svg.append('g').attr('class', 'view');

    // Compute a comfortable trajectory-centered transform with ~20% padding on each side
    // so maps (especially large worlds like Dash driving or the full 1.4m MetaWorld table)
    // center on the active trajectories rather than starting completely zoomed out.
    const computeTrajectoryFitTransform = (
        pointsPx: number[][],
        paddingFraction = 0.20,
    ): d3.ZoomTransform => {
        if (!pointsPx.length) {
            return d3.zoomIdentity;
        }
        let minPxX = Infinity;
        let maxPxX = -Infinity;
        let minPxY = Infinity;
        let maxPxY = -Infinity;
        for (let i = 0; i < pointsPx.length; i += 1) {
            const px = pointsPx[i][0];
            const py = pointsPx[i][1];
            if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
            if (px < minPxX) minPxX = px;
            if (px > maxPxX) maxPxX = px;
            if (py < minPxY) minPxY = py;
            if (py > maxPxY) maxPxY = py;
        }
        if (!Number.isFinite(minPxX) || !Number.isFinite(minPxY)) {
            return d3.zoomIdentity;
        }

        // Minimum world-space span floor so tiny/stationary rollouts still show surrounding road/table context
        const minSpanFloor = Math.min(svgWidth, svgHeight) * (spatialSpec?.kind === 'dash' ? 0.10 : 0.18);
        const bboxW = Math.max(maxPxX - minPxX, minSpanFloor);
        const bboxH = Math.max(maxPxY - minPxY, minSpanFloor);

        // 20% padding on each side -> trajectories occupy the central (1 - 2 * 0.20) = 60% of the viewport
        const usableFrac = Math.max(0.2, 1 - 2 * paddingFraction);
        const availW = Math.max(1, svgWidth * usableFrac);
        const availH = Math.max(1, svgHeight * usableFrac);

        const maxAutoZoom = spatialSpec?.kind === 'dash' ? 5.5 : isSpatialMap ? 3.5 : 4.5;
        const minAutoZoom = isSpatialMap ? 1.0 : 0.85;
        const rawK = Math.min(availW / bboxW, availH / bboxH);
        const k = Math.max(minAutoZoom, Math.min(maxAutoZoom, rawK));

        const cx = 0.5 * (minPxX + maxPxX);
        const cy = 0.5 * (minPxY + maxPxY);
        const tx = svgWidth * 0.5 - k * cx;
        const ty = svgHeight * 0.5 - k * cy;
        return d3.zoomIdentity.translate(tx, ty).scale(k);
    };

    const allScaledTrajectoryPoints: number[][] = [];
    episodeToScaledPaths.forEach((scaledPts) => {
        for (let i = 0; i < scaledPts.length; i += 1) {
            allScaledTrajectoryPoints.push(scaledPts[i]);
        }
    });
    const defaultTrajectoryFitTransform = computeTrajectoryFitTransform(allScaledTrajectoryPoints, 0.20);

    // Apply saved transform when preserved (in-place visual toggles / resize), otherwise center on trajectories
    let transformToApply: d3.ZoomTransform | null = null;
    if (savedTransform && Number.isFinite(savedTransform.k) && savedTransform.k > 0) {
        transformToApply = savedTransform;
    }

    const finalTransform = constrainTransform(transformToApply || defaultTrajectoryFitTransform);
    currentTransformRef.current = finalTransform;
    const initialSvgEl = svg.node();
    if (initialSvgEl) {
        (initialSvgEl as any).__zoom = finalTransform;
    }
    let activeZoomTransform: d3.ZoomTransform = finalTransform;
    let isPointerDragging = false;
    let cleanupActiveDragListeners: (() => void) | null = null;

    const getViewportPointer = (event: MouseEvent | WheelEvent | PointerEvent | any): [number, number] => {
        const src = event?.sourceEvent ?? event;
        const rect = containerElement.getBoundingClientRect();
        return [
            (src?.clientX ?? 0) - rect.left,
            (src?.clientY ?? 0) - rect.top,
        ];
    };

    const getActiveZoomTransform = (): d3.ZoomTransform => activeZoomTransform;

    const applyZoomTransform = (nextTransform: d3.ZoomTransform) => {
        const constrained = constrainTransform(nextTransform);
        activeZoomTransform = constrained;
        currentTransformRef.current = constrained;
        const svgEl = svg.node();
        if (svgEl) {
            (svgEl as any).__zoom = constrained;
        }
        zoomed({ transform: constrained });
    };

    // Expose compatible zoomBehaviorRef for external callers
    zoomBehaviorRef.current = {
        transform: (_selection: any, nextT: d3.ZoomTransform) => {
            applyZoomTransform(nextT);
        },
    };

    const getPointerInViewSpace = (event: any): [number, number] => {
        const [vx, vy] = getViewportPointer(event);
        return activeZoomTransform.invert([vx, vy]);
    };

    const isDraggingZoom = (event?: any): boolean =>
        Boolean(isPointerDragging || (event && event.buttons !== 0));

    const userTrajectoryLayer = view.append('g').attr('class', 'user-trajectory-layer');
    const lassoLayer = view
        .append('g')
        .attr('class', 'lasso-selection-layer')
        .style('pointer-events', 'none');
    const paintLayer = view
        .append('g')
        .attr('class', 'latent-paint-layer')
        .style('pointer-events', 'none');

    const getIdleViewportCursor = (shiftHeld?: boolean, paintHeld?: boolean): string => {
        if (paintHeld ?? paintModeRef?.current) return 'crosshair';
        if (activeHoverRef.current !== null) return 'pointer';
        if (shiftHeld ?? multiSelectModeRef.current) return 'crosshair';
        return 'default';
    };

    // Add hover hit-testing on trajectories so action-encoded ribbons & edge glyphs appear on hover
    view_rect.on('mousemove', function (event) {
        if (isDraggingZoom(event)) return;

        const paintHeld = Boolean((event as any)?.altKey || paintModeRef?.current);
        if (paintHeld) {
            view_rect.style('cursor', 'crosshair');
            return;
        }

        const activeTransform = getActiveZoomTransform();
        const mouse = getPointerInViewSpace(event);
        const currentK = activeTransform.k || 1;
        const hit = findClosestEpisodeToPointer(mouse[0], mouse[1], episodeToScaledPaths, currentK, 13);
        const nextHovered = hit ? hit.episodeIdx : null;
        const shiftHeld = Boolean((event as any)?.shiftKey || multiSelectModeRef.current);

        view_rect.style(
            'cursor',
            nextHovered !== null ? 'pointer' : shiftHeld ? 'crosshair' : 'default'
        );

        if (hit && props.setHoverStep && props.infos) {
            const gIdxs = episodeGlobalIndices.get(hit.episodeIdx);
            const globalIdx = gIdxs ? gIdxs[Math.min(hit.stepIdx, gIdxs.length - 1)] : undefined;
            if (globalIdx !== undefined && props.infos[globalIdx]) {
                props.setHoverStep(props.infos[globalIdx]);
            }
        }

        if (activeHoverRef.current !== nextHovered) {
            if (tileHoverFlowRef?.current) {
                tileHoverFlowRef.current = null;
                endEpisodeTileHover();
            }
            activeHoverRef.current = nextHovered;
            zoomed({ transform: activeTransform });
        }
    });

    svg.on('mouseleave', function (event) {
        if (isDraggingZoom(event)) return;
        if (activeHoverRef.current !== null) {
            activeHoverRef.current = null;
            view_rect.style('cursor', getIdleViewportCursor(false));
            zoomed({ transform: getActiveZoomTransform() });
        }
    });

    view_rect.on('click', function (event) {
        if (event.defaultPrevented) return;
        if (Boolean((event as any)?.altKey || paintModeRef?.current)) {
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        // Prevent default to avoid any interference
        event.preventDefault();

        // Stop propagation to prevent zoom from catching it
        event.stopPropagation();
        const isMultiSelectEvent =
            multiSelectModeRef.current || Boolean((event as any)?.shiftKey);

        const activeTransform = getActiveZoomTransform();
        const mouse = getPointerInViewSpace(event);

        // Map the clicked point to the data space
        const xClicked = xScale.invert(mouse[0]);
        const yClicked = yScale.invert(mouse[1]);

        // Find the closest point in screen space via trajectory segment/node hit-testing first,
        // then quadtree fallback constrained to screen distance so small PCA domains don't over-capture
        const currentK = activeTransform.k || 1;
        let closest: number[] | undefined;
        const segHit = findClosestEpisodeToPointer(mouse[0], mouse[1], episodeToScaledPaths, currentK, 13);
        if (segHit) {
            const gIdxs = episodeGlobalIndices.get(segHit.episodeIdx);
            const gIdx = gIdxs ? gIdxs[Math.min(segHit.stepIdx, gIdxs.length - 1)] : undefined;
            if (gIdx !== undefined && processedData[gIdx]) {
                closest = [processedData[gIdx][0], processedData[gIdx][1], gIdx];
            }
        }
        if (!closest) {
            const qtCandidate = quadTree.find(xClicked, yClicked, 0.05);
            if (qtCandidate) {
                const dxPx = (xScale(qtCandidate[0]) - mouse[0]) * currentK;
                const dyPx = (yScale(qtCandidate[1]) - mouse[1]) * currentK;
                if (dxPx * dxPx + dyPx * dyPx <= 13 * 13) {
                    closest = qtCandidate;
                }
            }
        }

        if (closest) {
            // Find the correct episode index
            let episodeIdx = null;

            // Clear all other selections
            setSelectedCoordinate({ x: null, y: null });
            selectedCoordinateRef.current = { x: null, y: null };
            setSelectedCluster(null);
            selectedClusterRef.current = null;
            if (lassoPolygonRef) {
                lassoPolygonRef.current = null;
            }
            lassoLayer.selectAll('*').remove();

            // Clear any existing coordinate marker and selected state marker
            view.selectAll('.coordinate-marker').remove();
            view.selectAll('.selected-state-marker').remove();

            // First check if we have the episode directly in the processed data
            if (processedData[closest[2]] && processedData[closest[2]].length > 3) {
                episodeIdx = processedData[closest[2]][processedData[closest[2]].length - 1];
            }
            // Fall back to the episodeIndices array
            else if (episodeIndices && episodeIndices[closest[2]] !== undefined) {
                episodeIdx = episodeIndices[closest[2]];
            }
            // Get index within the selected episode (i.e. from start of episode)
            let episde_step = 0;
            if (episodeIdx !== null) {
                const episodeStart = episodeIndices.indexOf(episodeIdx);
                if (episodeStart !== -1) {
                    episde_step = closest[2] - episodeStart; // Adjust index to be relative to the episode start
                }
            }

            if (episodeIdx !== null && episodeIdx !== undefined) {
                // Create state selection (trajectory + step)
                const newStateSelection: SelectionItem = {
                    type: "state",
                    data: {
                        episode: episodeIdx,
                        step: episde_step,
                        coords: [closest[0], closest[1]],
                        x: xClicked,
                        y: yClicked,
                        index: closest[2]
                    }
                };
                const newSelectedState: SelectedState = {
                    episode: episodeIdx,
                    step: episde_step,
                    coords: [closest[0], closest[1]],
                    x: xClicked,
                    y: yClicked,
                    index: closest[2]
                };

                // In single select mode, update both local state and global selection
                setSelectedState(newSelectedState);
                selectedStateRef.current = newSelectedState;
                setSelectedTrajectory(episodeIdx);
                selectedTrajectoryRef.current = episodeIdx;

                if (isMultiSelectEvent) {
                    // Add to existing episode selection (replacing any prior non-episode selection such as cluster/coordinate)
                    const episodeSelections = (currentSelectionRef.current || []).filter(
                        (item) => item.type === 'state' || item.type === 'trajectory'
                    );
                    const alreadySelected = episodeSelections.some(item =>
                        (item.type === 'state' || item.type === 'trajectory') && item.data?.episode === episodeIdx
                    );
                    if (!alreadySelected) {
                        const newSelectionArray = [...episodeSelections, newStateSelection];
                        activeLearningDispatch({
                            type: 'SET_SELECTION',
                            payload: newSelectionArray
                        });
                    }
                } else {

                    // For single select, use state selection
                    activeLearningDispatch({
                        type: 'SET_SELECTION',
                        payload: [newStateSelection]
                    });
                }

                // Force a redraw to show the highlighted trajectory and state
                zoomed({ transform: getActiveZoomTransform() });
            }
        } else {
            // Skip coordinate selection in multi-select mode
            if (isMultiSelectEvent) {
                return;
            }

            // Clear all selections
            setSelectedTrajectory(null);
            selectedTrajectoryRef.current = null;
            setSelectedState(null);
            selectedStateRef.current = null;
            setSelectedCluster(null);
            selectedClusterRef.current = null;
            if (lassoPolygonRef) {
                lassoPolygonRef.current = null;
            }
            lassoLayer.selectAll('*').remove();
            //setClickedEpisode(null);

            // Reset cluster hull strokes
            /*d3.selectAll(".cluster_hull").style("stroke", function() {
                const center = d3.polygonCentroid(
                return Color2D.getColor(xScale.invert(center[0]), yScale.invert(center[1])) ?? '#888888';
            });*/

            // Clear any existing coordinate marker
            view.selectAll('.coordinate-marker').remove();

            // Save the coordinate and draw a cross marker
            setSelectedCoordinate({ x: xClicked, y: yClicked });
            selectedCoordinateRef.current = { x: xClicked, y: yClicked };

            // Directly propagate coordinate selection to context
            const newCoordinateSelection: SelectionItem = {
                type: "coordinate",
                data: { x: xClicked, y: yClicked }
            };

            // Replace selection
            activeLearningDispatch({
                type: 'SET_SELECTION',
                payload: [newCoordinateSelection]
            });

            // Draw a cross marker at the position
            const crossSize = 8;
            const markerGroup = view.append("g")
                .attr("class", "coordinate-marker");

            // Horizontal line
            markerGroup.append("line")
                .attr("x1", xScale(xClicked) - crossSize)
                .attr("y1", yScale(yClicked))
                .attr("x2", xScale(xClicked) + crossSize)
                .attr("y2", yScale(yClicked))
                .style("stroke", "black")
                .style("stroke-width", 2);

            // Vertical line
            markerGroup.append("line")
                .attr("x1", xScale(xClicked))
                .attr("y1", yScale(yClicked) - crossSize)
                .attr("x2", xScale(xClicked))
                .attr("y2", yScale(yClicked) + crossSize)
                .style("stroke", "black")
                .style("stroke-width", 2);
        }
    });

    svg.on('click', function (event) {
        if (event.defaultPrevented) return;
        // Only handle clicks directly on the SVG (not on points)
        if (event.target === this) {
            setSelectedTrajectory(null);

            // Force a redraw to update the visualization
            zoomed({ transform: getActiveZoomTransform() });
        }
    });

    // Create line function for curves
    const lineFunction = d3
        .line()
        .curve(d3.curveCatmullRom)
        .x(function (d) {
            return xScale(d[0]);
        })
        .y(function (d) {
            return yScale(d[1]);
        });

    // Create label data map (using episode boundaries cleanly with done_idx fallback)
    const label_data_map = new Map<number, string[]>();
    const addGlyphLabel = (idx: number, tag: string) => {
        const existing = label_data_map.get(idx);
        if (!existing) {
            label_data_map.set(idx, [tag]);
        } else if (!existing.includes(tag)) {
            existing.push(tag);
        }
    };

    if (episodeGlobalIndices.size > 0) {
        episodeGlobalIndices.forEach((gIdxs) => {
            if (!gIdxs || gIdxs.length === 0) return;
            addGlyphLabel(gIdxs[0], 'Start');
            addGlyphLabel(gIdxs[gIdxs.length - 1], 'Done');
        });
    } else {
        const start_label_data = [0].concat(done_idx.slice(0, -1).map((d: number) => d + 1));
        for (let i = 0; i < start_label_data.length; i++) {
            addGlyphLabel(start_label_data[i], 'Start');
        }
        for (let i = 0; i < done_idx.length; i++) {
            const donePosition = Math.max(0, done_idx[i] - 1);
            addGlyphLabel(donePosition, 'Done');
        }
    }

    for (let i = 0; i < labelInfos.length; i++) {
        const label = labelInfos[i].label;
        const ids = labelInfos[i].ids;

        for (let j = 0; j < ids.length; j++) {
            addGlyphLabel(ids[j], label);
        }
    }

    // Create glyph labels for start/end states
    const glyph_labels = view
        .selectAll('glyph-g')
        .data(processedData.map((d, i) => [d[0], d[1], i]).filter((d) => label_data_map.has(d[2])))
        .enter()
        .append('g')
        .attr('class', 'glyph-g')
        .attr('id', (d) => 'glyph-g_' + d[2])
        .attr('transform', (d) => `translate(${xScale(d[0])}, ${yScale(d[1])})`)
        .style('pointer-events', 'none');

    // Function to create start glyph (play triangle)
    const createStartGlyph = (container: any, size = 12, isHighlighted = false) => {
        const triangle = container.append('polygon')
            .attr('class', 'start-glyph')
            .attr('points', `${-size / 2},${-size / 2} ${size / 2},0 ${-size / 2},${size / 2}`)
            .attr('fill', '#262626')
            .attr('stroke', isHighlighted ? '#C62828' : '#ffffff')
            .attr('stroke-width', isHighlighted ? 3 : 1.8);

        return triangle;
    };

    // Function to create end glyph (square colored by 2D-colormap endpoint scheme)
    const createEndGlyph = (container: any, fillColor: string, size = 12, isHighlighted = false) => {
        const square = container.append('rect')
            .attr('class', 'end-glyph')
            .attr('x', -size / 2)
            .attr('y', -size / 2)
            .attr('width', size)
            .attr('height', size)
            .attr('rx', 1.5)
            .attr('ry', 1.5)
            .attr('fill', fillColor)
            .attr('stroke', isHighlighted ? '#C62828' : '#1f2937')
            .attr('stroke-width', isHighlighted ? 3 : 1.8);

        return square;
    };

    // Add appropriate glyphs based on label type
    glyph_labels.each(function (d) {
        const glyphTags = label_data_map.get(d[2]) ?? [];
        const container = d3.select(this);

        // Determine which episode this glyph belongs to
        const glyphEpisodeIdx = episodeIndices[d[2]] || 0;
        const isHighlighted = selectedTrajectoryRef.current === glyphEpisodeIdx;
        const endColor = computedTrajectoryColors.get(glyphEpisodeIdx) || getFallbackColor(glyphEpisodeIdx);

        if (glyphTags.includes('Start')) {
            createStartGlyph(container, 13, isHighlighted);
        }
        if (glyphTags.includes('Done')) {
            createEndGlyph(container, endColor, 12, isHighlighted);
        }
    });

    // If the 2D colormap PNG was still loading on cold start, refresh end-glyph colors as soon as it resolves
    if (!colorMapInitiallyReady) {
        void Color2D.ensureReady().then(() => {
            computedTrajectoryColors = computeTrajectoryColors(episodeToPaths);
            dispatchTrajectoryColorsIfChanged(activeLearningDispatch, computedTrajectoryColors);
            glyph_labels.each(function (d) {
                const glyphEpisodeIdx = episodeIndices[d[2]] || 0;
                const endColor = computedTrajectoryColors.get(glyphEpisodeIdx) || getFallbackColor(glyphEpisodeIdx);
                d3.select(this).selectAll('.end-glyph').attr('fill', endColor);
            });
            zoomed({ transform: getActiveZoomTransform() });
        });
    }


    // Styling helpers for cluster hulls so rated clusters can be visually muted
    const clusterHullStyles = {
        defaultStroke: '#333333',
        defaultWidth: 2,
        defaultOpacity: 0.7,
        selectedWidth: 4,
        selectedOpacity: 0.95,
        feedbackStroke: '#d3d3d3',
        feedbackWidth: 2.6,
        feedbackOpacity: 0.55,
    } as const;

    const buildClusterSignature = (indices: number[]) =>
        JSON.stringify(Array.from(new Set(indices)).sort((a, b) => a - b).slice(0, 200));

    // Render top K merged segments by uncertainty 
    const maxSegments = maxUncertaintySegments;
    if (maxSegments > 0 && segments.length > 0 && predicted_uncertainties.length > 0) {
        // Calculate average uncertainty for each merged segment
        const mergedSegmentsWithUncertainty = segments.map((mergedSegment: any) => {
            // Get uncertainty values for all points in this merged segment
            const segmentUncertainties: number[] = [];
            const segmentGlobalIndices: number[] = [];

            // Iterate through all inner segments within this merged segment
            mergedSegment.segments.forEach((innerSegment: any) => {
                // Map segment's episode and local indices to global state indices
                for (let i = 0; i < episodeIndices.length; i++) {
                    const stateEpisodeIdx = episodeIndices[i];

                    // Check if this state belongs to the inner segment's episode
                    if (stateEpisodeIdx === innerSegment.episodeIdx) {
                        // Find the position of this state within its episode
                        const statesInThisEpisode = episodeIndices.slice(0, i + 1).filter(eIdx => eIdx === stateEpisodeIdx);
                        const positionInEpisode = statesInThisEpisode.length - 1; // 0-based position

                        // Check if this position falls within the inner segment's range
                        if (positionInEpisode >= innerSegment.startIdx && positionInEpisode <= innerSegment.endIdx) {
                            segmentGlobalIndices.push(i);
                            if (predicted_uncertainties[i] !== undefined) {
                                segmentUncertainties.push(predicted_uncertainties[i]);
                            }
                        }
                    }
                }
            });

            // Calculate average uncertainty
            const avgUncertainty = segmentUncertainties.length > 0
                ? segmentUncertainties.reduce((sum, u) => sum + u, 0) / segmentUncertainties.length
                : 0;

            return { mergedSegment, avgUncertainty, globalIndices: segmentGlobalIndices };
        });

        // Sort by uncertainty (highest first)
        const sortedSegments = mergedSegmentsWithUncertainty
            .sort((a, b) => b.avgUncertainty - a.avgUncertainty);

        // Apply minimum distance constraint to avoid overlapping segments
        const selectedSegments: Array<{
            mergedSegment: any;
            avgUncertainty: number;
            globalIndices: number[];
        }> = [];
        const minDistance = 0.15; // Adjust based on your data scale

        for (const segmentData of sortedSegments) {
            const tooClose = selectedSegments.some((selected) => {
                const dx = segmentData.mergedSegment.centroid[0] - selected.mergedSegment.centroid[0];
                const dy = segmentData.mergedSegment.centroid[1] - selected.mergedSegment.centroid[1];
                return Math.sqrt(dx * dx + dy * dy) < minDistance;
            });

            if (!tooClose) {
                selectedSegments.push(segmentData);
                if (selectedSegments.length >= maxSegments) break;
            }
        }

        const topMergedSegments = selectedSegments;

        // Render the top merged segments
        const segmentGroup = view.append('g').attr('class', 'top-uncertainty-segments');

        topMergedSegments.forEach(({ mergedSegment }, index) => {
            if (!mergedSegment.convexHull || mergedSegment.convexHull.length < 3) return;

            // Hull growth is handled in stateSequenceProjectionHelpers to preserve concavity.
            const mappedHull = mergedSegment.convexHull.map((p: number[]) => [xScale(p[0]), yScale(p[1])]);

            const segmentElement = segmentGroup.append('g')
                .attr('class', 'uncertainty-segment')
                .attr('id', `uncertainty-segment-${mergedSegment.id}`);
            // Precompute a stable signature based on member indices for highlight matching
            const segmentIndices = topMergedSegments[index].globalIndices || [];
            const segmentSignature = buildClusterSignature(segmentIndices);
            segmentElement.attr('data-cluster-sig', segmentSignature);

            // Add invisible clickable area first
            segmentElement
                .append('path')
                .attr('class', 'uncertainty-segment-clickarea')
                .attr('d', 'M' + mappedHull.join('L') + 'Z')
                .attr('fill', 'none')
                .attr('stroke', 'transparent')
                .attr('stroke-width', 3) // Wide invisible stroke for easier clicking
                .style('cursor', 'pointer')
                .on('click', function (event) {
                    event.stopPropagation();
                    const isMultiSelectEvent =
                        multiSelectModeRef.current || Boolean((event as any)?.shiftKey);

                    // Skip cluster selection in multi-select mode
                    if (isMultiSelectEvent) {
                        return;
                    }

                    // Clear other selections
                    setSelectedTrajectory(null);
                    selectedTrajectoryRef.current = null;
                    setSelectedState(null);
                    selectedStateRef.current = null;
                    setSelectedCoordinate({ x: null, y: null });
                    selectedCoordinateRef.current = { x: null, y: null };
                    if (lassoPolygonRef) {
                        lassoPolygonRef.current = null;
                    }
                    lassoLayer.selectAll('*').remove();

                    // Clear any existing coordinate marker
                    view.selectAll('.coordinate-marker').remove();

                    // Reset all segment strokes
                    segmentGroup.selectAll('.uncertainty-segment-hull')
                        .attr('stroke', clusterHullStyles.defaultStroke)
                        .attr('opacity', clusterHullStyles.defaultOpacity)
                        .attr('stroke-width', clusterHullStyles.defaultWidth);

                    // Highlight this segment's visible hull
                    const parent = this.parentNode;
                    if (parent) {
                        d3.select(parent as unknown as Element)
                            .select('.uncertainty-segment-hull')
                            .attr('stroke-width', clusterHullStyles.selectedWidth)
                            .attr('opacity', clusterHullStyles.selectedOpacity);
                    }

                    // Get all indices belonging to this merged segment (precomputed)
                    const segmentIndices = topMergedSegments[index].globalIndices || [];

                    // Store segment selection with more detailed information
                    const clusterLabel = `Cluster ${index + 1}`;
                    const clusterInfo = { label: clusterLabel, indices: segmentIndices };
                    setSelectedCluster(clusterInfo);
                    selectedClusterRef.current = clusterInfo;

                    // Directly propagate cluster selection to context
                    const newClusterSelection: SelectionItem = {
                        type: "cluster",
                        data: segmentIndices,
                        label: clusterLabel
                    };
                    // Replace selection (no multi-select for clusters)
                    activeLearningDispatch({
                        type: 'SET_SELECTION',
                        payload: [newClusterSelection]
                    });

                    // Trigger immediate re-render to show cluster state highlights
                    zoomed({ transform: getActiveZoomTransform() });
                });

            // Add visible dashed hull path on top
            segmentElement
                .append('path')
                .attr('class', 'uncertainty-segment-hull')
                .attr('d', 'M' + mappedHull.join('L') + 'Z')
                .attr('fill', 'none')
                .attr('stroke', (function () {
                    const hl = feedbackHighlightsRef.current;
                    const isHighlighted = !!(hl && hl.clustersSignatures && hl.clustersSignatures.has(segmentSignature));
                    return isHighlighted ? clusterHullStyles.feedbackStroke : clusterHullStyles.defaultStroke;
                })())
                .attr('stroke-width', (function () {
                    const hl = feedbackHighlightsRef.current;
                    const isHighlighted = !!(hl && hl.clustersSignatures && hl.clustersSignatures.has(segmentSignature));
                    return isHighlighted ? clusterHullStyles.feedbackWidth : clusterHullStyles.defaultWidth;
                })())
                .attr('stroke-dasharray', '10,5') // Dashed line
                .attr('opacity', (function () {
                    const hl = feedbackHighlightsRef.current;
                    const isHighlighted = !!(hl && hl.clustersSignatures && hl.clustersSignatures.has(segmentSignature));
                    return isHighlighted ? clusterHullStyles.feedbackOpacity : clusterHullStyles.defaultOpacity;
                })())
                .style('pointer-events', 'none'); // Don't interfere with clicking

            // Add merged segment label (H1, H2, etc. for "High uncertainty")
            const center = mergedSegment.centroid;
            segmentElement
                .append('text')
                .attr('class', 'uncertainty-segment-label')
                .attr('x', xScale(center[0]))
                .attr('y', yScale(center[1]))
                .attr('text-anchor', 'middle')
                .attr('dy', '0.3em')
                .attr('font-size', '16px')
                .attr('font-weight', 'bold')
                .attr('fill', '#000000')
                .attr('stroke-width', 2)
                .attr('pointer-events', 'none')
            //.text(`${index + 1}`);
        });
    }

    // Interactive Decision Points: subtle light-purple state circle at s_t
    // paired with a purple-accented action glyph directly on the edge midpoint between s_t and s_{t+1}
    interface EnrichedDecisionHotspot {
        hotspot: DecisionPointHotspot;
        px0: number;
        py0: number;
        mx: number;
        my: number;
        hasActionGlyph: boolean;
        diffGeometry: ZStarDSvgGeometry;
        absGeometry: ZStarDSvgGeometry;
    }

    const decisionPointLayer = view.append('g').attr('class', 'decision-point-layer');
    const hotspots: DecisionPointHotspot[] = differenceAnalysis?.decisionPointHotspots ?? [];
    const enrichedHotspots: EnrichedDecisionHotspot[] = hotspots.map((d) => {
        const px0 = xScale(d.position[0]);
        const py0 = yScale(d.position[1]);
        const epScaled = episodeToScaledPaths.get(d.episodeIdx) || [];
        const stepRec = differenceAnalysis?.byGlobalIndex.get(d.globalIndex);

        // Place the action glyph directly on the trajectory segment midpoint between s_t and s_{t+1}
        let mx = px0;
        let my = py0;
        if (d.stepInEpisode >= 0 && d.stepInEpisode + 1 < epScaled.length) {
            const p0 = epScaled[d.stepInEpisode];
            const p1 = epScaled[d.stepInEpisode + 1];
            mx = 0.5 * (p0[0] + p1[0]);
            my = 0.5 * (p0[1] + p1[1]);
        }

        const rMax = 17.2;
        const rMin = 2.2;
        const rZeroDiff = 8.8;
        const diffGeometry = computeZStarDSvgGeometry(
            stepRec?.deltaActionValues ?? [],
            true,
            rZeroDiff,
            rMin,
            rMax
        );

        let absGeometry: ZStarDSvgGeometry = { rZero: rZeroDiff, lobes: [] };
        const epActions = episodeToActions.get(d.episodeIdx) || [];
        if (actionSpaceSpec && epActions.length > 0) {
            const agg = aggregateActionWindowValues(
                epActions,
                d.stepInEpisode,
                d.stepInEpisode,
                actionSpaceSpec
            );
            const rZeroAbs = actionSpaceSpec.kind === 'discrete' ? 6.4 : 8.8;
            absGeometry = computeZStarDSvgGeometry(
                agg.values,
                agg.signedZeroRing,
                rZeroAbs,
                rMin,
                rMax,
                agg.perSlotColors
            );
        }

        return {
            hotspot: d,
            px0,
            py0,
            mx,
            my,
            hasActionGlyph: Boolean(actionSpaceSpec),
            diffGeometry,
            absGeometry,
        };
    });

    const renderDecisionGlyphLobes = (
        calloutGroup: d3.Selection<SVGGElement, unknown, null, undefined>,
        geom: ZStarDSvgGeometry
    ) => {
        calloutGroup.attr('data-mode-rzero', geom.rZero.toFixed(2));
        calloutGroup.select('.decision-glyph-accent').attr('r', geom.rZero + 2.8);
        calloutGroup.select('.decision-glyph-bg').attr('r', geom.rZero);
        calloutGroup.select('.decision-glyph-zero-ring').attr('r', geom.rZero);
        calloutGroup
            .select('.decision-glyph-tick')
            .attr('y1', -geom.rZero - 1.35)
            .attr('y2', -geom.rZero + 1.35);

        const lobesGroup = calloutGroup.select<SVGGElement>('.decision-glyph-lobes');
        lobesGroup.selectAll('*').remove();
        for (const lobe of geom.lobes) {
            if (lobe.isPositive) {
                lobesGroup
                    .append('path')
                    .attr('d', lobe.fillPath)
                    .attr('fill', 'none')
                    .attr('stroke', 'rgba(255, 255, 255, 0.9)')
                    .attr('stroke-width', 1.5)
                    .attr('stroke-linejoin', 'round');
            }
            lobesGroup
                .append('path')
                .attr('d', lobe.fillPath)
                .attr('fill', lobe.fill)
                .attr('fill-rule', lobe.evenOdd ? 'evenodd' : 'nonzero');
            lobesGroup
                .append('path')
                .attr('d', lobe.contourPath)
                .attr('fill', 'none')
                .attr('stroke', ZSTARD_RING_STROKE)
                .attr('stroke-width', 0.9)
                .attr('stroke-linejoin', 'round');
        }
    };

    if (enrichedHotspots.length > 0) {
        const beaconGroups = decisionPointLayer
            .selectAll<SVGGElement, EnrichedDecisionHotspot>('g.decision-point-beacon')
            .data(enrichedHotspots, (item) => `${item.hotspot.globalIndex}`);

        const beaconEnter = beaconGroups
            .enter()
            .append('g')
            .attr('class', 'decision-point-beacon')
            .style('cursor', 'pointer')
            .on('mouseenter', function (event, item) {
                if (isDraggingZoom(event)) return;
                const d = item.hotspot;
                if (props.setHoverStep && props.infos && props.infos[d.globalIndex]) {
                    props.setHoverStep(props.infos[d.globalIndex]);
                }
                if (activeHoverRef.current !== d.episodeIdx) {
                    activeHoverRef.current = d.episodeIdx;
                    zoomed({ transform: getActiveZoomTransform() });
                }
            })
            .on('mouseleave', function (event) {
                if (isDraggingZoom(event)) return;
                if (activeHoverRef.current !== null) {
                    activeHoverRef.current = null;
                    zoomed({ transform: getActiveZoomTransform() });
                }
            })
            .on('click', function (event, item) {
                if (event.defaultPrevented) return;
                event.preventDefault();
                event.stopPropagation();
                const d = item.hotspot;
                const isMultiSelectEvent =
                    multiSelectModeRef.current || Boolean((event as any)?.shiftKey);

                setSelectedCoordinate({ x: null, y: null });
                selectedCoordinateRef.current = { x: null, y: null };
                setSelectedCluster(null);
                selectedClusterRef.current = null;
                if (lassoPolygonRef) {
                    lassoPolygonRef.current = null;
                }
                lassoLayer.selectAll('*').remove();
                view.selectAll('.coordinate-marker').remove();
                view.selectAll('.selected-state-marker').remove();

                const coords: [number, number] = [d.position[0], d.position[1]];
                const newSelectedState: SelectedState = {
                    episode: d.episodeIdx,
                    step: d.stepInEpisode,
                    coords,
                    x: coords[0],
                    y: coords[1],
                    index: d.globalIndex,
                };
                const newStateSelection: SelectionItem = {
                    type: 'state',
                    data: newSelectedState,
                };

                setSelectedState(newSelectedState);
                selectedStateRef.current = newSelectedState;
                setSelectedTrajectory(d.episodeIdx);
                selectedTrajectoryRef.current = d.episodeIdx;

                if (isMultiSelectEvent) {
                    const episodeSelections = (currentSelectionRef.current || []).filter(
                        (sel) => sel.type === 'state' || sel.type === 'trajectory'
                    );
                    const alreadySelected = episodeSelections.some(
                        (sel) =>
                            (sel.type === 'state' || sel.type === 'trajectory') &&
                            (sel.data?.episode === d.episodeIdx || sel.data === d.episodeIdx)
                    );
                    if (!alreadySelected) {
                        activeLearningDispatch({
                            type: 'SET_SELECTION',
                            payload: [...episodeSelections, newStateSelection],
                        });
                    }
                } else {
                    activeLearningDispatch({
                        type: 'SET_SELECTION',
                        payload: [newStateSelection],
                    });
                }

                zoomed({ transform: getActiveZoomTransform() });
            });

        // Subtle standard circle with light purple filling right at the decision state coordinate s_t
        beaconEnter
            .append('circle')
            .attr('class', 'decision-point-dot')
            .attr('cx', 0)
            .attr('cy', 0)
            .attr('r', 4.2)
            .attr('fill', '#e9d5ff')
            .attr('stroke', DECISION_DIVERGENCE_ACCENT)
            .attr('stroke-width', 1.35);

        // Purple-accented Action Glyph placed directly on the edge midpoint between s_t and s_{t+1}
        const calloutEnter = beaconEnter
            .append('g')
            .attr('class', 'decision-glyph-callout');

        calloutEnter
            .append('circle')
            .attr('class', 'decision-glyph-accent')
            .attr('cx', 0)
            .attr('cy', 0)
            .attr('r', (item) => item.diffGeometry.rZero + 2.8)
            .attr('fill', 'rgba(233, 213, 255, 0.55)')
            .attr('stroke', DECISION_DIVERGENCE_ACCENT)
            .attr('stroke-width', 1.8);

        calloutEnter
            .append('circle')
            .attr('class', 'decision-glyph-bg')
            .attr('cx', 0)
            .attr('cy', 0)
            .attr('r', (item) => item.diffGeometry.rZero)
            .attr('fill', '#ffffff');

        calloutEnter.append('g').attr('class', 'decision-glyph-lobes');

        calloutEnter
            .append('circle')
            .attr('class', 'decision-glyph-zero-ring')
            .attr('cx', 0)
            .attr('cy', 0)
            .attr('r', (item) => item.diffGeometry.rZero)
            .attr('fill', 'none')
            .attr('stroke', ZSTARD_RING_STROKE)
            .attr('stroke-width', 1.15);

        calloutEnter
            .append('line')
            .attr('class', 'decision-glyph-tick')
            .attr('x1', 0)
            .attr('y1', (item) => -item.diffGeometry.rZero - 1.35)
            .attr('x2', 0)
            .attr('y2', (item) => -item.diffGeometry.rZero + 1.35)
            .attr('stroke', ZSTARD_RING_STROKE)
            .attr('stroke-width', 1.1);

        beaconEnter.each(function (item) {
            const initMode = actionEncodingModeRef?.current ?? 'difference';
            const geom = initMode === 'difference' ? item.diffGeometry : item.absGeometry;
            const cg = d3.select(this).select<SVGGElement>('.decision-glyph-callout');
            cg.attr('data-rendered-mode', initMode);
            renderDecisionGlyphLobes(cg, geom);
        });

        const { displayIndexByEpisode } = orderEpisodesBySimilarity(
            Array.from(episodeToPaths.keys()),
            computedTrajectoryColors,
            data,
            episodeIndices
        );
        beaconEnter.append('title').text((item) => {
            const d = item.hotspot;
            const displayEp = getEpisodeDisplayNumber(d.episodeIdx, displayIndexByEpisode);
            const pct = Math.round(d.combinedDivergence * 100);
            const aPct = Math.round(d.actionDivergence * 100);
            const tPct = Math.round(d.transitionDivergence * 100);
            const nbLabel =
                d.neighborEpisodeCount === 1
                    ? '1 nearby episode'
                    : `${d.neighborEpisodeCount} nearby episodes`;
            return `Decision Point · Ep ${displayEp}, Step ${d.stepInEpisode}\nLocal Divergence: ${pct}% (Action Δ ${aPct}%, Transition Δ ${tPct}% vs. ${nbLabel})\nClick to jump to this step`;
        });
    }

    const normalTrajectoryEntry = Array.from(episodeToPaths.entries()).find(([, points]) => points.length >= 2);
    const userTrajectoryEntry = userTrajectories.find(
        (trajectory) => Array.isArray(trajectory.projection) && trajectory.projection.length >= 2
    );
    if (normalTrajectoryEntry && userTrajectoryEntry) {
        const [, normalPoints] = normalTrajectoryEntry;
        const userPoints = userTrajectoryEntry.projection || [];
        const sampleCount = 3;
        const normalRawSample = normalPoints.slice(0, sampleCount).map((point: number[]) => [Number(point[0]), Number(point[1])]);
        const userRawSample = userPoints.slice(0, sampleCount).map((point: number[]) => [Number(point[0]), Number(point[1])]);
        const toScaled = (point: number[]) => [xScale(point[0]), yScale(point[1])];
        const toZoomed = (point: number[]) => {
            const scaled = toScaled(point);
            return [finalTransform.applyX(scaled[0]), finalTransform.applyY(scaled[1])];
        };

        const payload = {
            phase: currentPhase,
            xDomain,
            yDomain,
            zoom: { x: finalTransform.x, y: finalTransform.y, k: finalTransform.k },
            userTrajectoryCoordinateTransform,
            normal: {
                episode: normalTrajectoryEntry[0],
                raw: normalRawSample,
                scaled: normalRawSample.map(toScaled),
                zoomed: normalRawSample.map(toZoomed),
            },
            user: {
                id: userTrajectoryEntry.id,
                raw: userRawSample,
                scaled: userRawSample.map(toScaled),
                zoomed: userRawSample.map(toZoomed),
            },
        };

        const signature = JSON.stringify({
            phase: payload.phase,
            normal: payload.normal.raw[0],
            user: payload.user.raw[0],
            zoom: payload.zoom,
            transform: payload.userTrajectoryCoordinateTransform,
        });
        if (signature !== lastTrajectoryDebugSignature) {
            lastTrajectoryDebugSignature = signature;
            console.log('[ProjectionDebug] normal vs user trajectory samples', payload);
        }
        if (typeof window !== 'undefined') {
            (window as any).__trajectoryProjectionDebug = payload;
        }
    }

    const buildEpisodeDrawOrder = () => {
        const highlightedEpisodes = feedbackHighlightsRef.current?.episodes ?? new Set<number>();
        return Array.from(episodeToPaths.keys()).sort((a, b) => {
            const aHighlighted = highlightedEpisodes.has(a);
            const bHighlighted = highlightedEpisodes.has(b);
            if (aHighlighted === bHighlighted) return 0;
            return aHighlighted ? -1 : 1;
        });
    };

    const getHighlightedEpisodes = () => {
        const episodes = new Set<number>();
        const selectionItems = currentSelectionRef.current || [];

        for (const item of selectionItems) {
            if (!item) continue;
            if (item.type === 'state' && item.data && typeof item.data.episode === 'number') {
                episodes.add(item.data.episode);
            } else if (item.type === 'trajectory' && typeof item.data === 'number') {
                episodes.add(item.data);
            }
        }

        const selectedTrajectoryIdx = selectedTrajectoryRef.current;
        if (typeof selectedTrajectoryIdx === 'number') {
            episodes.add(selectedTrajectoryIdx);
        }

        const selectedState = selectedStateRef.current;
        if (selectedState && typeof selectedState.episode === 'number') {
            episodes.add(selectedState.episode);
        }

        return episodes;
    };

    // Zoom handler function
    function zoomed(event: any) {

        const transform: d3.ZoomTransform = event.transform;
        activeZoomTransform = transform;
        view.attr('transform', transform.toString());

        // Store the current transform for future data reloads & external d3.zoomTransform() reads
        currentTransformRef.current = transform;
        const svgNodeForZoom = svg.node();
        if (svgNodeForZoom) {
            (svgNodeForZoom as any).__zoom = transform;
        }

        const queryHighlight = queryHighlightRef?.current ?? null;
        const hasActiveQuery = Boolean(queryHighlight?.active);

        const selectedEpisodes = getHighlightedEpisodes();
        const hoveredEpisode = activeHoverRef.current;
        const activeEpisodes = new Set<number>(selectedEpisodes);
        if (typeof hoveredEpisode === 'number') {
            activeEpisodes.add(hoveredEpisode);
        }
        if (hasActiveQuery && queryHighlight?.target === 'trajectories') {
            queryHighlight.matchedEpisodes.forEach((ep) => activeEpisodes.add(ep));
        }
        const hasAnyActiveEpisode = activeEpisodes.size > 0;
        const hasSelectedCluster = Boolean(selectedClusterRef.current?.indices?.length);
        const shouldDimBackground = hasAnyActiveEpisode || hasActiveQuery || hasSelectedCluster;

        const isZoomEnd = true;

        // Composite canvas layers in strict bottom-to-top order:
        //   1. White-matted VSUP reward & uncertainty colormap (high uncertainty -> bright white, high confidence -> saturated VSUP)
        //   2. Translucent 2D environment map backdrop (terrain / road / tabletop without darkening uncertain VSUP regions)
        //   3. Crisp landmark outlines (flags / robot arm / intersection curbs / top-view road & obstacles)
        //   4. Trajectories & Decision Point glyphs (top)
        if (context) {
            context.clearRect(0, 0, svgWidth, svgHeight);
            const imageKey = predictionCacheKey;
            const hasBackgroundMap = canvasImageCache.has(imageKey);
            const renderEnvBackdrop = Boolean(isSpatialMap && spatialSpec && showEnvBackdrop);

            const baseMapOpacity = shouldDimBackground ? 0.65 : 1.0;
            drawImageToCanvas(context, imageKey, transform, svgWidth, svgHeight, baseMapOpacity, true);

            if (renderEnvBackdrop && spatialSpec) {
                drawSpatialEnvironmentBackdrop(
                    context,
                    spatialSpec,
                    xScale,
                    yScale,
                    transform,
                    shouldDimBackground,
                    hasBackgroundMap,
                );
            }

            // Draw landmark outlines and trajectories on top
            if (isZoomEnd) {
                const r = Math.round((3 / transform.k) * 100) / 100;
                const width = Math.round((2.5 / transform.k) * 100) / 100;

                // Save current context
                context.save();

                // Apply the same transformation as the background image
                context.translate(transform.x, transform.y);
                context.scale(transform.k, transform.k);

                if (renderEnvBackdrop && spatialSpec) {
                    drawSpatialEnvironmentOverlayOutlines(
                        context,
                        spatialSpec,
                        xScale,
                        yScale,
                        transform,
                        activeStartState,
                        firstEpisodeStartXY,
                    );
                } else if (hasBackgroundMap) {
                    drawProjectionCrossGrid(context, transform);
                }

                const currentEncodingMode: ActionGlyphEncodingMode =
                    actionEncodingModeRef?.current ?? 'difference';
                const currentUnselectedStyle: UnselectedTrajectoryStyle =
                    unselectedTrajectoryStyleRef?.current ?? DEFAULT_UNSELECTED_TRAJECTORY_STYLE;
                const showDecisionPoints = showDecisionPointsRef?.current ?? true;
                const divThreshold =
                    differenceAnalysis?.divergenceThreshold ?? DEFAULT_DIVERGENCE_THRESHOLD;
                const tileFlow = tileHoverFlowRef?.current ?? null;
                const activeTileFlowEpisode =
                    tileFlow && tileFlow.progress < 1 - 1e-5 ? tileFlow.episodeIdx : null;
                const activeTileFlowWavefront =
                    activeTileFlowEpisode !== null && episodeToScaledPaths.has(activeTileFlowEpisode)
                        ? computeTrajectoryFlowWavefront(
                            episodeToScaledPaths.get(activeTileFlowEpisode) || [],
                            transform.k,
                            tileFlow!.progress
                        )
                        : null;

                // Pass 1: Draw unselected & unhovered episodes with configured styling (default: cased white).
                // Also draw the subtle guide track underneath an episode currently animating via episode-tile hover!
                buildEpisodeDrawOrder().forEach((episodeIdx) => {
                    if (activeEpisodes.has(episodeIdx) && episodeIdx !== activeTileFlowEpisode) return;
                    const scaledPoints = episodeToScaledPaths.get(episodeIdx);
                    if (!scaledPoints || scaledPoints.length < 2) return;
                    const epColor =
                        computedTrajectoryColors.get(episodeIdx) || getFallbackColor(episodeIdx);
                    drawNeutralTrajectory(context, scaledPoints, transform.k, shouldDimBackground, {
                        style: currentUnselectedStyle,
                        episodeColor: epColor,
                    });

                    if (showDecisionPoints && differenceAnalysis) {
                        const divSteps = differenceAnalysis.byEpisodeStep.get(episodeIdx);
                        if (divSteps && divSteps.length > 0) {
                            context.save();
                            context.lineCap = 'round';
                            context.lineWidth = 2.8 / Math.max(0.2, transform.k);
                            const alphaScale = shouldDimBackground ? 0.3 : 0.72;
                            for (let i = 0; i < scaledPoints.length - 1; i++) {
                                const rec = divSteps[i];
                                if (!rec) continue;
                                const strength = computeDivergenceVisualStrength(
                                    rec.combinedDivergence,
                                    divThreshold
                                );
                                if (strength >= 0.16) {
                                    context.strokeStyle = `rgba(124, 58, 237, ${(alphaScale * strength).toFixed(2)})`;
                                    context.beginPath();
                                    context.moveTo(scaledPoints[i][0], scaledPoints[i][1]);
                                    context.lineTo(scaledPoints[i + 1][0], scaledPoints[i + 1][1]);
                                    context.stroke();
                                }
                            }
                            context.restore();
                        }
                    }
                });

                // Determine which Decision Point Z-StarD action glyphs are visible at this zoom
                // and reserve their 2D screen positions so hovered trajectory glyphs never collide with them
                const visibleDecisionCalloutIds = new Set<number>();
                const occupiedGlyphScreenPoints: Array<[number, number]> = [];
                if (showDecisionPoints && transform.k > 0.2 && enrichedHotspots.length > 0) {
                    const prioritizedHotspots = [...enrichedHotspots].sort((a, b) => {
                        const aActive = activeEpisodes.has(a.hotspot.episodeIdx) ? 1 : 0;
                        const bActive = activeEpisodes.has(b.hotspot.episodeIdx) ? 1 : 0;
                        if (aActive !== bActive) return bActive - aActive;
                        return b.hotspot.combinedDivergence - a.hotspot.combinedDivergence;
                    });
                    const acceptedCalloutCenters: Array<[number, number]> = [];
                    for (const item of prioritizedHotspots) {
                        if (!item.hasActionGlyph) continue;
                        // During episode-tile flow reveal, reveal this episode's decision glyphs sequentially as the wavefront passes them
                        if (
                            activeTileFlowEpisode !== null &&
                            item.hotspot.episodeIdx === activeTileFlowEpisode &&
                            activeTileFlowWavefront &&
                            item.hotspot.stepInEpisode + 0.5 > activeTileFlowWavefront.revealedFloatEdge
                        ) {
                            continue;
                        }
                        const cxScaledK = item.mx * transform.k;
                        const cyScaledK = item.my * transform.k;
                        const isHoveredEp = item.hotspot.episodeIdx === hoveredEpisode;
                        const tooClose =
                            !isHoveredEp &&
                            acceptedCalloutCenters.some(
                                ([ax, ay]) => Math.hypot(cxScaledK - ax, cyScaledK - ay) < 52
                            );
                        if (!tooClose) {
                            visibleDecisionCalloutIds.add(item.hotspot.globalIndex);
                            acceptedCalloutCenters.push([cxScaledK, cyScaledK]);
                            occupiedGlyphScreenPoints.push([cxScaledK, cyScaledK]);
                        }
                    }
                }
                (decisionPointLayer.node() as any).__visibleCalloutIds = visibleDecisionCalloutIds;
                (decisionPointLayer.node() as any).__activeTileFlowEpisode = activeTileFlowEpisode;
                (decisionPointLayer.node() as any).__activeTileFlowRevealedEdge =
                    activeTileFlowWavefront?.revealedFloatEdge ?? Infinity;

                // Pass 2: Draw hovered and selected episodes on top with action/difference spines & Z-StarD glyphs
                const orderedActiveEpisodes = Array.from(activeEpisodes).sort((a, b) => {
                    if (a === hoveredEpisode) return 1;
                    if (b === hoveredEpisode) return -1;
                    return a - b;
                });
                orderedActiveEpisodes.forEach((episodeIdx) => {
                    const scaledPoints = episodeToScaledPaths.get(episodeIdx);
                    if (!scaledPoints || scaledPoints.length < 2) return;
                    if (
                        hasActiveQuery &&
                        queryHighlight?.target === 'trajectories' &&
                        queryHighlight.matchedEpisodes.has(episodeIdx)
                    ) {
                        context.save();
                        context.lineCap = 'round';
                        context.lineJoin = 'round';
                        context.strokeStyle = 'rgba(8, 145, 178, 0.38)';
                        context.lineWidth = 9.5 / Math.max(0.2, transform.k);
                        context.beginPath();
                        context.moveTo(scaledPoints[0][0], scaledPoints[0][1]);
                        for (let i = 1; i < scaledPoints.length; i++) {
                            context.lineTo(scaledPoints[i][0], scaledPoints[i][1]);
                        }
                        context.stroke();
                        context.restore();
                    }
                    const epActions = episodeToActions.get(episodeIdx) || [];
                    const fallbackColor = computedTrajectoryColors.get(episodeIdx) || getFallbackColor(episodeIdx);
                    const epFlowProgress =
                        episodeIdx === activeTileFlowEpisode && tileFlow
                            ? tileFlow.progress
                            : undefined;
                    drawActionEncodedTrajectory(
                        context,
                        scaledPoints,
                        epActions,
                        actionSpaceSpec ?? null,
                        transform.k,
                        fallbackColor,
                        occupiedGlyphScreenPoints,
                        {
                            mode: currentEncodingMode,
                            episodeDivergenceSteps: differenceAnalysis?.byEpisodeStep.get(episodeIdx),
                            xScale,
                            yScale,
                            divergenceThreshold: divThreshold,
                            flowProgress: epFlowProgress,
                        }
                    );
                });

                if (userTrajectories.length > 0) {
                    context.save();
                    context.globalAlpha = 0.92;
                    const overlayWidth = Math.max(2.5, width * 2.5);
                    userTrajectories.forEach((trajectory) => {
                        if (!trajectory.projection || trajectory.projection.length === 0) return;
                        const screenPoints = trajectory.projection.map((p: number[]) => [xScale(p[0]), yScale(p[1])]);
                        const trajectoryColor = (trajectory.metadata?.color as string) || '#FF6B35';
                        const isSelected = selectedUserTrajectoryIdRef.current === trajectory.id;
                        drawTrajectory(
                            context,
                            screenPoints,
                            trajectoryColor,
                            isSelected ? overlayWidth * 1.4 : overlayWidth
                        );
                    });
                    context.restore();

                    userTrajectoryLayer.raise();

                    const lineGenerator = d3
                        .line<number[]>()
                        .x((d) => xScale(d[0]))
                        .y((d) => yScale(d[1]));

                    const userPaths = userTrajectoryLayer
                        .selectAll<SVGPathElement, UserDemoTrajectory>('path.user-demo-path')
                        .data(userTrajectories, (d: any) => d.id);

                    userPaths
                        .enter()
                        .append('path')
                        .attr('class', 'user-demo-path')
                        .attr('fill', 'none')
                        .attr('pointer-events', 'stroke')
                        .style('cursor', 'pointer')
                        .on('click', (event, trajectory) => {
                            event.stopPropagation();
                            handleUserTrajectorySelection(trajectory);
                        })
                        .merge(userPaths as any)
                        .attr('stroke', (d: UserDemoTrajectory) => d.metadata?.color ?? '#2D2D2D')
                        .attr('stroke-width', (d: UserDemoTrajectory) =>
                            selectedUserTrajectoryIdRef.current === d.id ? overlayWidth * 1.4 : overlayWidth
                        )
                        .attr('opacity', (d: UserDemoTrajectory) =>
                            selectedUserTrajectoryIdRef.current === d.id ? 0.8 : 0.6
                        )
                        .attr('d', (d: UserDemoTrajectory) => lineGenerator(d.projection || []));

                    userPaths.exit().remove();

                    const userPointData = userTrajectories.flatMap((trajectory) =>
                        (trajectory.projection || []).map((coord, idx) => ({
                            trajectory,
                            idx,
                            coord,
                        }))
                    );

                    const userPoints = userTrajectoryLayer
                        .selectAll<SVGCircleElement, { trajectory: UserDemoTrajectory; idx: number; coord: number[] }>('circle.user-demo-point')
                        .data(userPointData, (d: any) => `${d.trajectory.id}-${d.idx}`);

                    userPoints
                        .enter()
                        .append('circle')
                        .attr('class', 'user-demo-point')
                        .attr('stroke', '#ffffff')
                        .attr('stroke-width', 0.8)
                        .style('cursor', 'pointer')
                        .on('click', (event, d) => {
                            event.stopPropagation();
                            handleUserTrajectorySelection(d.trajectory, d.idx);
                        })
                        .merge(userPoints as any)
                        .attr('fill', (d) => d.trajectory.metadata?.color ?? '#2D2D2D')
                        .attr('opacity', (d) =>
                            selectedUserTrajectoryIdRef.current === d.trajectory.id ? 0.95 : 0.75
                        )
                        .attr('cx', (d) => xScale(d.coord[0]))
                        .attr('cy', (d) => yScale(d.coord[1]))
                        .attr('r', (d) =>
                            selectedUserTrajectoryIdRef.current === d.trajectory.id
                                ? Math.max(r * 1.4, 3 / transform.k)
                                : Math.max(r * 0.9, 2 / transform.k)
                        );

                    userPoints.exit().remove();

                    const userStartGlyphData = userTrajectories.flatMap((trajectory) => {
                        const projection = trajectory.projection || [];
                        if (projection.length === 0) return [];
                        return [
                            {
                                trajectory,
                                idx: 0,
                                coord: projection[0],
                            },
                        ];
                    });

                    const userEndGlyphData = userTrajectories.flatMap((trajectory) => {
                        const projection = trajectory.projection || [];
                        if (projection.length === 0) return [];
                        const endIdx = projection.length - 1;
                        return [
                            {
                                trajectory,
                                idx: endIdx,
                                coord: projection[endIdx],
                            },
                        ];
                    });

                    const trianglePoints = (size: number) =>
                        `${-size / 2},${-size / 2} ${size / 2},0 ${-size / 2},${size / 2}`;

                    const userStartGlyphs = userTrajectoryLayer
                        .selectAll<
                            SVGGElement,
                            { trajectory: UserDemoTrajectory; idx: number; coord: number[] }
                        >('g.user-demo-start-glyph')
                        .data(userStartGlyphData, (d: any) => `${d.trajectory.id}-start`);

                    const userStartGlyphsEnter = userStartGlyphs
                        .enter()
                        .append('g')
                        .attr('class', 'user-demo-start-glyph')
                        .style('cursor', 'pointer')
                        .on('click', (event, d) => {
                            event.stopPropagation();
                            handleUserTrajectorySelection(d.trajectory, d.idx);
                        });

                    userStartGlyphsEnter
                        .append('polygon')
                        .attr('class', 'user-demo-start-glyph-shape');

                    userStartGlyphsEnter
                        .merge(userStartGlyphs as any)
                        .attr(
                            'transform',
                            (d) =>
                                `translate(${xScale(d.coord[0])}, ${yScale(d.coord[1])}) scale(${1 / transform.k})`
                        )
                        .select('.user-demo-start-glyph-shape')
                        .attr('points', (d) =>
                            trianglePoints(selectedUserTrajectoryIdRef.current === d.trajectory.id ? 15 : 13)
                        )
                        .attr('fill', (d) => d.trajectory.metadata?.color ?? '#2D2D2D')
                        .attr('stroke', (d) =>
                            selectedUserTrajectoryIdRef.current === d.trajectory.id ? '#C62828' : '#ffffff'
                        )
                        .attr('stroke-width', (d) =>
                            selectedUserTrajectoryIdRef.current === d.trajectory.id ? 3 : 2
                        )
                        .attr('opacity', (d) =>
                            selectedUserTrajectoryIdRef.current === d.trajectory.id ? 0.98 : 0.92
                        );

                    userStartGlyphs.exit().remove();

                    const userEndGlyphs = userTrajectoryLayer
                        .selectAll<
                            SVGGElement,
                            { trajectory: UserDemoTrajectory; idx: number; coord: number[] }
                        >('g.user-demo-end-glyph')
                        .data(userEndGlyphData, (d: any) => `${d.trajectory.id}-end`);

                    const userEndGlyphsEnter = userEndGlyphs
                        .enter()
                        .append('g')
                        .attr('class', 'user-demo-end-glyph')
                        .style('cursor', 'pointer')
                        .on('click', (event, d) => {
                            event.stopPropagation();
                            handleUserTrajectorySelection(d.trajectory, d.idx);
                        });

                    userEndGlyphsEnter
                        .append('rect')
                        .attr('class', 'user-demo-end-glyph-shape');

                    userEndGlyphsEnter
                        .merge(userEndGlyphs as any)
                        .attr(
                            'transform',
                            (d) =>
                                `translate(${xScale(d.coord[0])}, ${yScale(d.coord[1])}) scale(${1 / transform.k})`
                        )
                        .select('.user-demo-end-glyph-shape')
                        .attr('x', (d) =>
                            -(selectedUserTrajectoryIdRef.current === d.trajectory.id ? 6.5 : 5.5)
                        )
                        .attr('y', (d) =>
                            -(selectedUserTrajectoryIdRef.current === d.trajectory.id ? 6.5 : 5.5)
                        )
                        .attr('width', (d) =>
                            selectedUserTrajectoryIdRef.current === d.trajectory.id ? 13 : 11
                        )
                        .attr('height', (d) =>
                            selectedUserTrajectoryIdRef.current === d.trajectory.id ? 13 : 11
                        )
                        .attr('fill', (d) => d.trajectory.metadata?.color ?? '#2D2D2D')
                        .attr('stroke', (d) =>
                            selectedUserTrajectoryIdRef.current === d.trajectory.id ? '#C62828' : '#ffffff'
                        )
                        .attr('stroke-width', (d) =>
                            selectedUserTrajectoryIdRef.current === d.trajectory.id ? 3 : 2
                        )
                        .attr('opacity', (d) =>
                            selectedUserTrajectoryIdRef.current === d.trajectory.id ? 0.98 : 0.92
                        );

                    userEndGlyphs.exit().remove();
                } else {
                    userTrajectoryLayer.selectAll('.user-demo-path').remove();
                    userTrajectoryLayer.selectAll('.user-demo-point').remove();
                    userTrajectoryLayer.selectAll('.user-demo-start-glyph').remove();
                    userTrajectoryLayer.selectAll('.user-demo-end-glyph').remove();
                }

                // Draw selected cluster transition segments & state nodes (from lasso or pre-computed cluster)
                if (selectedClusterRef.current && selectedClusterRef.current.indices.length > 0) {
                    const clusterIndices = selectedClusterRef.current.indices;
                    const clusterSet = new Set<number>(clusterIndices);
                    const pxUnit = 1 / Math.max(0.2, transform.k);

                    context.save();
                    context.lineCap = 'round';
                    context.lineJoin = 'round';

                    // Pass A: Highlight outgoing transition segments (s_k -> s_{k+1}) belonging to the selected cluster
                    episodeToScaledPaths.forEach((scaledPts, epIdx) => {
                        const gIdxs = episodeGlobalIndices.get(epIdx);
                        if (!scaledPts || !gIdxs || scaledPts.length < 2) return;
                        const segLimit = Math.min(scaledPts.length - 1, gIdxs.length);
                        for (let k = 0; k < segLimit; k++) {
                            if (!clusterSet.has(gIdxs[k])) continue;
                            const p0 = scaledPts[k];
                            const p1 = scaledPts[k + 1];

                            context.strokeStyle = 'rgba(2, 132, 199, 0.42)';
                            context.lineWidth = 7.4 * pxUnit;
                            context.beginPath();
                            context.moveTo(p0[0], p0[1]);
                            context.lineTo(p1[0], p1[1]);
                            context.stroke();

                            context.strokeStyle = '#0284c7';
                            context.lineWidth = 3.8 * pxUnit;
                            context.beginPath();
                            context.moveTo(p0[0], p0[1]);
                            context.lineTo(p1[0], p1[1]);
                            context.stroke();

                            context.strokeStyle = '#ffffff';
                            context.lineWidth = 1.7 * pxUnit;
                            context.beginPath();
                            context.moveTo(p0[0], p0[1]);
                            context.lineTo(p1[0], p1[1]);
                            context.stroke();
                        }
                    });

                    // Pass B: Highlight state nodes inside the cluster with VSUP fill + crisp dual casing
                    for (const stateIndex of clusterIndices) {
                        if (stateIndex >= 0 && stateIndex < processedData.length) {
                            if (label_data_map.has(stateIndex)) continue;
                            const x = xScale(processedData[stateIndex][0]);
                            const y = yScale(processedData[stateIndex][1]);
                            const pointColor = point_colors[stateIndex] || '#38bdf8';

                            context.beginPath();
                            context.arc(x, y, 3.8 * pxUnit, 0, 2 * Math.PI);
                            context.fillStyle = pointColor;
                            context.globalAlpha = 0.96;
                            context.fill();
                            context.lineWidth = 2.2 * pxUnit;
                            context.strokeStyle = '#ffffff';
                            context.stroke();
                            context.lineWidth = 1.1 * pxUnit;
                            context.strokeStyle = '#0284c7';
                            context.stroke();
                        }
                    }

                    context.restore();
                }

                // Sync persisted SVG lasso outline when not actively drawing a new lasso
                if (!isPointerDragging) {
                    lassoLayer.selectAll('.persisted-lasso-path').remove();
                    const persistedPoly = lassoPolygonRef?.current;
                    if (
                        hasSelectedCluster &&
                        persistedPoly &&
                        persistedPoly.length >= 3
                    ) {
                        const kSafe = Math.max(0.2, transform.k);
                        const viewPoly = persistedPoly.map(
                            ([dx, dy]) => `${xScale(dx).toFixed(2)},${yScale(dy).toFixed(2)}`
                        );
                        lassoLayer
                            .append('path')
                            .attr('class', 'persisted-lasso-path')
                            .attr('d', `M${viewPoly.join('L')}Z`)
                            .attr('fill', 'rgba(2, 132, 199, 0.08)')
                            .attr('stroke', '#0284c7')
                            .attr('stroke-width', 1.8 / kSafe)
                            .attr('stroke-dasharray', `${6 / kSafe},${4 / kSafe}`)
                            .attr('stroke-linejoin', 'round');
                        lassoLayer.raise();
                    }
                }

                // Draw active query state / state-action transition highlights
                if (hasActiveQuery && queryHighlight) {
                    const pxUnit = 1 / Math.max(0.2, transform.k);

                    if (queryHighlight.target === 'transitions' && queryHighlight.matchedStates.size > 0) {
                        context.save();
                        context.lineCap = 'round';
                        context.lineJoin = 'round';

                        // Highlight matched outgoing transition segments (s_t -> s_{t+1}) and render Z-StarD glyphs on runs
                        let runStart: number | null = null;
                        for (let gi = 0; gi < processedData.length; gi++) {
                            const isMatched = queryHighlight.matchedStates.has(gi);
                            const sameNextEp =
                                gi + 1 < processedData.length &&
                                episodeIndices[gi + 1] === episodeIndices[gi];

                            if (isMatched && sameNextEp) {
                                if (runStart === null) runStart = gi;
                            } else if (runStart !== null) {
                                const runEndExclusive = Math.min(processedData.length, gi + 1);
                                const runPoints: number[][] = [];
                                const runActions: any[] = [];
                                for (let k = runStart; k < runEndExclusive; k++) {
                                    runPoints.push([xScale(processedData[k][0]), yScale(processedData[k][1])]);
                                    runActions.push(actionData[k]);
                                }
                                if (runPoints.length >= 2) {
                                    context.strokeStyle = 'rgba(8, 145, 178, 0.48)';
                                    context.lineWidth = 8.5 * pxUnit;
                                    context.beginPath();
                                    context.moveTo(runPoints[0][0], runPoints[0][1]);
                                    for (let p = 1; p < runPoints.length; p++) {
                                        context.lineTo(runPoints[p][0], runPoints[p][1]);
                                    }
                                    context.stroke();

                                    const epIdx = episodeIndices[runStart] || 0;
                                    drawActionEncodedTrajectory(
                                        context,
                                        runPoints,
                                        runActions,
                                        actionSpaceSpec ?? null,
                                        transform.k,
                                        computedTrajectoryColors.get(epIdx) || QUERY_ACCENT_COLOR,
                                        occupiedGlyphScreenPoints,
                                        {
                                            mode: currentEncodingMode,
                                            xScale,
                                            yScale,
                                            divergenceThreshold: divThreshold,
                                        }
                                    );
                                }
                                runStart = null;
                            }
                        }
                        context.restore();
                    }

                    if (
                        (queryHighlight.target === 'states' || queryHighlight.target === 'transitions') &&
                        queryHighlight.matchedStates.size > 0
                    ) {
                        context.save();
                        const nodeRadius = 4.2 * pxUnit;
                        const haloRadius = 6.0 * pxUnit;
                        for (const stateIndex of queryHighlight.matchedStates) {
                            if (stateIndex < 0 || stateIndex >= processedData.length) continue;
                            const sx = xScale(processedData[stateIndex][0]);
                            const sy = yScale(processedData[stateIndex][1]);
                            const fillCol = point_colors[stateIndex] || QUERY_ACCENT_COLOR;

                            // Cyan outer halo
                            context.globalAlpha = 0.92;
                            context.beginPath();
                            context.arc(sx, sy, haloRadius, 0, 2 * Math.PI);
                            context.strokeStyle = QUERY_ACCENT_COLOR;
                            context.lineWidth = 2.0 * pxUnit;
                            context.stroke();

                            // VSUP-colored state core + crisp white ring
                            context.beginPath();
                            context.arc(sx, sy, nodeRadius, 0, 2 * Math.PI);
                            context.fillStyle = fillCol;
                            context.fill();
                            context.strokeStyle = '#ffffff';
                            context.lineWidth = 1.2 * pxUnit;
                            context.stroke();
                        }
                        context.restore();
                    }

                    // Anchor state bullseye marker when comparing against `selected_state`
                    if (
                        queryHighlight.anchorStateIndex !== null &&
                        queryHighlight.anchorStateIndex >= 0 &&
                        queryHighlight.anchorStateIndex < processedData.length
                    ) {
                        const ai = queryHighlight.anchorStateIndex;
                        const ax = xScale(processedData[ai][0]);
                        const ay = yScale(processedData[ai][1]);
                        context.save();
                        context.globalAlpha = 0.98;
                        context.beginPath();
                        context.arc(ax, ay, 8.5 * pxUnit, 0, 2 * Math.PI);
                        context.strokeStyle = '#d97706';
                        context.lineWidth = 2.4 * pxUnit;
                        context.stroke();
                        context.beginPath();
                        context.arc(ax, ay, 5.0 * pxUnit, 0, 2 * Math.PI);
                        context.fillStyle = '#f59e0b';
                        context.fill();
                        context.strokeStyle = '#ffffff';
                        context.lineWidth = 1.5 * pxUnit;
                        context.stroke();
                        context.restore();
                    }
                }

                // Overlay highlights for feedback-marked items (current phase)
                try {
                    const highlights = feedbackHighlightsRef.current;

                    if (highlights) {
                        // Highlight already-rated episodes with a subtle muted overlay when not actively hovered/selected
                        if (highlights.episodes && highlights.episodes.size > 0) {
                            const highlightColor = 'rgba(172, 172, 172, 0.55)';
                            const overlayWidth = Math.max(1.2, width * 1.3);
                            highlights.episodes.forEach((ep: number) => {
                                if (activeEpisodes.has(ep)) return;
                                const scaledPoints = episodeToScaledPaths.get(ep);
                                if (!scaledPoints || scaledPoints.length === 0) return;
                                drawTrajectory(context, scaledPoints, highlightColor, overlayWidth);
                            });
                        }

                        // Highlight specific states with an outlined purple ring
                        if (highlights.states && highlights.states.size > 0) {
                            const ringColor = '#b1b1b1ff';
                            const ringWidth = Math.max(1.2, width * 1.5);
                            for (const gi of Array.from(highlights.states)) {
                                if (gi < 0 || gi >= processedData.length) continue;
                                const [sx, sy] = [xScale(processedData[gi][0]), yScale(processedData[gi][1])];
                                context.beginPath();
                                context.strokeStyle = ringColor;
                                context.lineWidth = ringWidth;
                                context.globalAlpha = 0.9;
                                context.arc(sx, sy, r * 1.8, 0, 2 * Math.PI);
                                context.stroke();
                                context.closePath();
                            }
                        }

                        // Draw small purple crosses for coordinates
                        if (highlights.coordinates && highlights.coordinates.size > 0) {
                            const crossColor = '#b1b1b1ff';
                            const cs = Math.max(6, 8 / Math.max(0.5, transform.k));
                            highlights.coordinates.forEach((key: string) => {
                                const parts = key.split(',');
                                if (parts.length !== 2) return;
                                const cx = parseFloat(parts[0]);
                                const cy = parseFloat(parts[1]);
                                if (Number.isNaN(cx) || Number.isNaN(cy)) return;
                                const px = xScale(cx);
                                const py = yScale(cy);
                                context.beginPath();
                                context.strokeStyle = crossColor;
                                context.lineWidth = Math.max(1, width * 1.2);
                                context.globalAlpha = 0.9;
                                context.moveTo(px - cs, py);
                                context.lineTo(px + cs, py);
                                context.moveTo(px, py - cs);
                                context.lineTo(px, py + cs);
                                context.stroke();
                                context.closePath();
                            });
                        }
                    }
                } catch (e) {
                    // noop
                }


                context.restore();
            }
        }


        if (selectedCoordinateRef.current?.x !== null && selectedCoordinateRef.current?.x !== undefined) {
            const crossSize = 10;
            const markerGroup = view.append("g")
                .attr("class", "coordinate-marker");

            const coordX = selectedCoordinateRef.current.x!;
            const coordY = selectedCoordinateRef.current.y!;

            // Horizontal line
            markerGroup.append("line")
                .attr("x1", xScale(coordX) - crossSize)
                .attr("y1", yScale(coordY))
                .attr("x2", xScale(coordX) + crossSize)
                .attr("y2", yScale(coordY))
                .style("stroke", "red")
                .style("stroke-width", 2);

            // Vertical line
            markerGroup.append("line")
                .attr("x1", xScale(coordX))
                .attr("y1", yScale(coordY) - crossSize)
                .attr("x2", xScale(coordX))
                .attr("y2", yScale(coordY) + crossSize)
                .style("stroke", "red")
                .style("stroke-width", 2);
        }

        // Highlight selected single state
        renderSelectedStateMarker(transform);

        if (transform.k > 0.2) {
            glyph_labels.attr('display', 'inline');
            view.selectAll('.segment-overlays').attr('display', 'inline');
        } else {
            glyph_labels.attr('display', 'none');
            view.selectAll('.segment-overlays').attr('display', 'none');
        }

        // Scale glyphs inversely to zoom level to maintain consistent size
        const glyphScale = 1 / transform.k;
        glyph_labels.selectAll('.start-glyph, .end-glyph')
            .attr('transform', `scale(${glyphScale})`);

        // Scale segment labels
        view.selectAll('.segment-label')
            .attr('font-size', `${12 * glyphScale}px`);

        // Update stroke width, 2D-colormap end-glyph fill, and highlighting based on hover/selection
        const tileFlowStatus = tileHoverFlowRef?.current ?? null;
        glyph_labels.each(function (d) {
            const glyphEpisodeIdx = episodeIndices[d[2]] || 0;
            const isSelected = selectedEpisodes.has(glyphEpisodeIdx);
            const isHovered = hoveredEpisode === glyphEpisodeIdx;
            const isFlowingThisEp =
                Boolean(tileFlowStatus && tileFlowStatus.episodeIdx === glyphEpisodeIdx && tileFlowStatus.progress < 0.96);
            const isEndHovered = isHovered && !isFlowingThisEp;
            const isActive = isSelected || isHovered;
            const endColor = computedTrajectoryColors.get(glyphEpisodeIdx) || getFallbackColor(glyphEpisodeIdx);

            const groupSel = d3.select(this);
            groupSel
                .selectAll('.start-glyph')
                .attr('fill', '#262626')
                .attr('stroke-width', isSelected ? 3.0 : isHovered ? 2.5 : 1.8)
                .attr('stroke', isSelected ? '#C62828' : isHovered ? '#111827' : '#ffffff')
                .attr('filter', null);

            groupSel
                .selectAll('.end-glyph')
                .attr('fill', endColor)
                .attr('stroke-width', isSelected ? 3.0 : isEndHovered ? 2.5 : 1.8)
                .attr('stroke', isSelected ? '#C62828' : '#1f2937')
                .attr('filter', null);

            groupSel.attr('opacity', hasAnyActiveEpisode && !isActive ? 0.8 : 1.0);
        })
            // raise if hovered or selected
            .filter(function (d) {
                const glyphEpisodeIdx = episodeIndices[d[2]] || 0;
                return activeEpisodes.has(glyphEpisodeIdx);
            })
            .raise();

        // Update Decision Points: subtle light-purple state circles + purple-accented Z-StarD action glyphs
        const activeEncodingMode: ActionGlyphEncodingMode =
            actionEncodingModeRef?.current ?? 'difference';
        const showDecisionBeacons = (showDecisionPointsRef?.current ?? true) && transform.k > 0.2;
        const visibleCalloutIds: Set<number> =
            ((decisionPointLayer.node() as any)?.__visibleCalloutIds as Set<number>) ??
            new Set<number>();

        decisionPointLayer.attr('display', showDecisionBeacons ? 'inline' : 'none');
        if (showDecisionBeacons) {
            const flowEpForBeacons: number | null =
                (decisionPointLayer.node() as any)?.__activeTileFlowEpisode ?? null;
            const flowRevealedEdgeForBeacons: number =
                (decisionPointLayer.node() as any)?.__activeTileFlowRevealedEdge ?? Infinity;
            decisionPointLayer.raise();
            decisionPointLayer
                .selectAll<SVGGElement, EnrichedDecisionHotspot>('g.decision-point-beacon')
                .each(function (item) {
                    const d = item.hotspot;
                    const isSelected = selectedEpisodes.has(d.episodeIdx);
                    const reachedInFlow =
                        flowEpForBeacons !== d.episodeIdx ||
                        d.stepInEpisode <= flowRevealedEdgeForBeacons;
                    const isHovered = hoveredEpisode === d.episodeIdx && reachedInFlow;
                    const isActive = isSelected || isHovered;
                    const showCallout = visibleCalloutIds.has(d.globalIndex);
                    const beaconSel = d3.select(this);

                    // Subtle standard circle with light purple filling pinned at state s_t (px0, py0)
                    beaconSel
                        .select('.decision-point-dot')
                        .attr(
                            'transform',
                            `translate(${item.px0.toFixed(2)}, ${item.py0.toFixed(2)}) scale(${glyphScale})`
                        )
                        .attr('r', isActive ? 4.8 : 4.2)
                        .attr('fill', isActive ? '#ddd6fe' : '#e9d5ff')
                        .attr('stroke', isSelected ? '#C62828' : DECISION_DIVERGENCE_ACCENT)
                        .attr('stroke-width', isActive ? 1.9 : 1.35);

                    // Purple-accented action glyph pinned directly on the edge midpoint (mx, my) between states
                    const calloutSel = beaconSel.select<SVGGElement>('.decision-glyph-callout');
                    const geom =
                        activeEncodingMode === 'difference' ? item.diffGeometry : item.absGeometry;
                    if (calloutSel.attr('data-rendered-mode') !== activeEncodingMode) {
                        calloutSel.attr('data-rendered-mode', activeEncodingMode);
                        renderDecisionGlyphLobes(calloutSel, geom);
                    }

                    calloutSel
                        .attr('display', showCallout ? 'inline' : 'none')
                        .attr(
                            'transform',
                            `translate(${item.mx.toFixed(2)}, ${item.my.toFixed(2)}) scale(${glyphScale})`
                        );
                    calloutSel
                        .select('.decision-glyph-accent')
                        .attr(
                            'fill',
                            isActive ? 'rgba(221, 214, 254, 0.78)' : 'rgba(233, 213, 255, 0.52)'
                        )
                        .attr('stroke', isSelected ? '#C62828' : DECISION_DIVERGENCE_ACCENT)
                        .attr('stroke-width', isActive ? 2.35 : 1.8);

                    beaconSel.attr('opacity', hasAnyActiveEpisode && !isActive ? 0.65 : 1.0);
                })
                .filter((item) => activeEpisodes.has(item.hotspot.episodeIdx))
                .raise();
        }

        // Update cluster hull highlighting based on current feedback highlights
        try {
            const hl = feedbackHighlightsRef.current;
            if (hl && hl.clustersSignatures && hl.clustersSignatures.size > 0) {
                view.selectAll('.uncertainty-segment').each(function () {
                    const seg = d3.select(this);
                    const sig = seg.attr('data-cluster-sig');
                    const highlighted = !!sig && hl.clustersSignatures!.has(sig);
                    seg.select('.uncertainty-segment-hull')
                        .attr('stroke', highlighted ? clusterHullStyles.feedbackStroke : clusterHullStyles.defaultStroke)
                        .attr('stroke-width', highlighted ? clusterHullStyles.feedbackWidth : clusterHullStyles.defaultWidth)
                        .attr('opacity', highlighted ? clusterHullStyles.feedbackOpacity : clusterHullStyles.defaultOpacity);
                });
            } else {
                // reset to default
                view.selectAll('.uncertainty-segment-hull')
                    .attr('stroke', clusterHullStyles.defaultStroke)
                    .attr('stroke-width', clusterHullStyles.defaultWidth)
                    .attr('opacity', clusterHullStyles.defaultOpacity);
            }
        } catch (e) {
            // noop
        }

        const selectedCluster = selectedClusterRef.current;
        if (selectedCluster?.indices?.length) {
            const selectedSignature = buildClusterSignature(selectedCluster.indices);
            const highlightSet = feedbackHighlightsRef.current?.clustersSignatures;
            view.selectAll('.uncertainty-segment').each(function () {
                const seg = d3.select(this);
                if (seg.attr('data-cluster-sig') === selectedSignature) {
                    const isRated = !!highlightSet && highlightSet.has(selectedSignature);
                    const baseWidth = isRated ? clusterHullStyles.feedbackWidth : clusterHullStyles.defaultWidth;
                    seg.select('.uncertainty-segment-hull')
                        .attr('stroke-width', Math.max(clusterHullStyles.selectedWidth, baseWidth))
                        .attr('opacity', isRated ? clusterHullStyles.feedbackOpacity : clusterHullStyles.selectedOpacity);
                }
            });
        }
    }

    function renderSelectedStateMarker(transform: d3.ZoomTransform) {
        view.selectAll('.selected-state-marker').remove();
        if (!selectedStateRef.current || !selectedStateRef.current.coords) {
            return;
        }

        const selectedStateX = selectedStateRef.current.coords[0];
        const selectedStateY = selectedStateRef.current.coords[1];
        const selectedStateIndex = selectedStateRef.current.index;

        const stateMarkerGroup = view.append("g")
            .attr("class", "selected-state-marker");

        const desiredScreenRadius = 5;
        const highlightRadius = desiredScreenRadius / Math.max(0.2, transform.k);
        const stateColor = point_colors[selectedStateIndex] || '#ff6b6b';

        stateMarkerGroup.append("circle")
            .attr("cx", xScale(selectedStateX))
            .attr("cy", yScale(selectedStateY))
            .attr("r", highlightRadius)
            .style("fill", stateColor)
            .style("stroke", "#000000")
            .style("stroke-width", 2 / Math.max(0.2, transform.k))
            .style("opacity", 0.9);

        stateMarkerGroup.insert("circle", ":first-child")
            .attr("cx", xScale(selectedStateX))
            .attr("cy", yScale(selectedStateY))
            .attr("r", (desiredScreenRadius * 1.6) / Math.max(0.2, transform.k))
            .style("fill", stateColor)
            .style("stroke", "none")
            .style("opacity", 0.3);
    }

    // Attach lightweight fast-path for single-step playback / timeline scrubbing within the same episode
    (zoomed as any).updateSelectedStateMarker = () => {
        renderSelectedStateMarker(getActiveZoomTransform());
    };

    // Store the zoomed function reference for external calls
    zoomedFunctionRef.current = zoomed;

    // Expose a helper to fit an episode's bounding box into view
    fitEpisodeInViewRef.current = (episodeToFit: number) => {
        try {
            const scaledPts = episodeToScaledPaths.get(episodeToFit);
            if (!scaledPts || scaledPts.length === 0) return;

            if (isSpatialMap) {
                // Keep the spatial map stable if the clicked episode is already comfortably visible;
                // otherwise smoothly frame the trajectory set with 20% padding
                const cur = getActiveZoomTransform();
                let inside = true;
                const padX = svgWidth * 0.08;
                const padY = svgHeight * 0.08;
                for (let i = 0; i < scaledPts.length; i += 1) {
                    const sx = cur.applyX(scaledPts[i][0]);
                    const sy = cur.applyY(scaledPts[i][1]);
                    if (sx < padX || sx > svgWidth - padX || sy < padY || sy > svgHeight - padY) {
                        inside = false;
                        break;
                    }
                }
                if (!inside) {
                    applyZoomTransform(computeTrajectoryFitTransform(scaledPts, 0.20));
                }
                return;
            }

            applyZoomTransform(computeTrajectoryFitTransform(scaledPts, 0.20));
        } catch (e) {
            console.warn('fitEpisodeInView failed:', e);
        }
    };

    // Zero-jump screen-delta pan, Shift+empty-space freehand Lasso Cluster Selection, & wheel/dblclick zoom
    const svgElement = svg.node();
    const suppressNextClickOnce = () => {
        const suppressClickOnce = (clickEvent: MouseEvent) => {
            clickEvent.preventDefault();
            clickEvent.stopImmediatePropagation();
            window.removeEventListener('click', suppressClickOnce, true);
        };
        window.addEventListener('click', suppressClickOnce, true);
        window.setTimeout(() => {
            window.removeEventListener('click', suppressClickOnce, true);
        }, 0);
    };

    const handleMouseDownPan = (event: MouseEvent) => {
        if (event.button !== 0) return;

        const isPaintActive = Boolean(event.altKey || paintModeRef?.current);
        if (isPaintActive) {
            event.preventDefault();
            cleanupActiveDragListeners?.();

            const downClientX = event.clientX;
            const downClientY = event.clientY;
            const startViewPt = getPointerInViewSpace(event);
            const rawPaintViewPoints: Point2D[] = [startViewPt];
            let draggedPastDeadzone = false;
            isPointerDragging = false;

            const smoothLineGen = d3
                .line<Point2D>()
                .x((d) => d[0])
                .y((d) => d[1])
                .curve(d3.curveCatmullRom.alpha(0.5));

            const onPaintMouseMove = (moveEvent: MouseEvent) => {
                if (!svgElement || !svgElement.isConnected) {
                    cleanupPaintDrag(false, false);
                    return;
                }
                const rawDx = moveEvent.clientX - downClientX;
                const rawDy = moveEvent.clientY - downClientY;
                if (!draggedPastDeadzone) {
                    if (rawDx * rawDx + rawDy * rawDy < 9) {
                        return;
                    }
                    draggedPastDeadzone = true;
                    isPointerDragging = true;
                    view_rect.style('cursor', 'crosshair');
                    paintLayer.selectAll('*').remove();
                    paintLayer.append('path').attr('class', 'active-paint-halo');
                    paintLayer.append('path').attr('class', 'active-paint-path');
                    paintLayer.append('circle').attr('class', 'active-paint-start');
                    paintLayer.append('circle').attr('class', 'active-paint-tip');
                    paintLayer.raise();
                }

                moveEvent.preventDefault();
                const ptView = getPointerInViewSpace(moveEvent);
                const kSafe = Math.max(0.2, activeZoomTransform.k || 1);
                const minDist = 2.5 / kSafe;
                const prevPt = rawPaintViewPoints[rawPaintViewPoints.length - 1];
                const ddx = ptView[0] - prevPt[0];
                const ddy = ptView[1] - prevPt[1];
                if (ddx * ddx + ddy * ddy >= minDist * minDist) {
                    rawPaintViewPoints.push(ptView);
                }

                const previewPts =
                    rawPaintViewPoints.length >= 2 && rawPaintViewPoints[rawPaintViewPoints.length - 1] !== ptView
                        ? [...rawPaintViewPoints, ptView]
                        : rawPaintViewPoints;

                if (previewPts.length >= 2) {
                    const dPath = smoothLineGen(previewPts) || '';
                    paintLayer
                        .select('.active-paint-halo')
                        .attr('d', dPath)
                        .attr('fill', 'none')
                        .attr('stroke', 'rgba(255, 255, 255, 0.9)')
                        .attr('stroke-width', 6.5 / kSafe)
                        .attr('stroke-linecap', 'round')
                        .attr('stroke-linejoin', 'round');
                    paintLayer
                        .select('.active-paint-path')
                        .attr('d', dPath)
                        .attr('fill', 'none')
                        .attr('stroke', '#9C27B0')
                        .attr('stroke-width', 3.6 / kSafe)
                        .attr('stroke-linecap', 'round')
                        .attr('stroke-linejoin', 'round');
                    paintLayer
                        .select('.active-paint-start')
                        .attr('cx', previewPts[0][0])
                        .attr('cy', previewPts[0][1])
                        .attr('r', 4.5 / kSafe)
                        .attr('fill', '#262626')
                        .attr('stroke', '#ffffff')
                        .attr('stroke-width', 1.5 / kSafe);
                    paintLayer
                        .select('.active-paint-tip')
                        .attr('cx', ptView[0])
                        .attr('cy', ptView[1])
                        .attr('r', 4.8 / kSafe)
                        .attr('fill', '#9C27B0')
                        .attr('stroke', '#ffffff')
                        .attr('stroke-width', 1.5 / kSafe);
                }
            };

            const onPaintMouseUp = (upEvent: MouseEvent) => {
                const wasDragging = draggedPastDeadzone;
                const finalPt = getPointerInViewSpace(upEvent);
                const prevPt = rawPaintViewPoints[rawPaintViewPoints.length - 1];
                if (Math.hypot(finalPt[0] - prevPt[0], finalPt[1] - prevPt[1]) > 1e-4) {
                    rawPaintViewPoints.push(finalPt);
                }
                cleanupPaintDrag(
                    Boolean(upEvent.shiftKey || multiSelectModeRef.current),
                    Boolean(upEvent.altKey || paintModeRef?.current)
                );

                if (!wasDragging || rawPaintViewPoints.length < 2) {
                    return;
                }

                suppressNextClickOnce();

                const paintedCoords: number[][] = rawPaintViewPoints.map(([vx, vy]) => [
                    xScale.invert(vx),
                    yScale.invert(vy),
                ]);
                onLatentTrajectoryPaintedRef?.current?.(paintedCoords);
            };

            function cleanupPaintDrag(shiftStillHeld: boolean, paintStillHeld: boolean) {
                isPointerDragging = false;
                paintLayer.selectAll('*').remove();
                view_rect.style('cursor', getIdleViewportCursor(shiftStillHeld, paintStillHeld));
                window.removeEventListener('mousemove', onPaintMouseMove, true);
                window.removeEventListener('mouseup', onPaintMouseUp, true);
                cleanupActiveDragListeners = null;
            }

            cleanupActiveDragListeners = () => cleanupPaintDrag(false, false);
            window.addEventListener('mousemove', onPaintMouseMove, true);
            window.addEventListener('mouseup', onPaintMouseUp, true);
            return;
        }

        const isShiftHeld = Boolean(event.shiftKey || multiSelectModeRef.current);

        if (isShiftHeld) {
            const targetEl = event.target as Element | null;
            const overInteractiveOverlay = Boolean(
                targetEl?.closest?.(
                    '.decision-point-beacon, .user-trajectory-layer, .uncertainty-segment-clickarea'
                )
            );
            const mouseView = getPointerInViewSpace(event);
            const currentK = activeZoomTransform.k || 1;
            const hitEpisode = findClosestEpisodeToPointer(
                mouseView[0],
                mouseView[1],
                episodeToScaledPaths,
                currentK,
                13
            );

            // Shift + hover/click on an episode trajectory or interactive beacon:
            // let the standard click handler add the episode to the multi-trajectory selection.
            if (overInteractiveOverlay || hitEpisode !== null) {
                return;
            }

            // Shift + press/drag on empty space: activate freehand Lasso Cluster Selection instead of panning!
            event.preventDefault();
            cleanupActiveDragListeners?.();

            const downClientX = event.clientX;
            const downClientY = event.clientY;
            const rawLassoViewPoints: Point2D[] = [mouseView];
            let draggedPastDeadzone = false;
            isPointerDragging = false;

            const onLassoMouseMove = (moveEvent: MouseEvent) => {
                if (!svgElement || !svgElement.isConnected) {
                    cleanupLassoDrag(false);
                    return;
                }
                const rawDx = moveEvent.clientX - downClientX;
                const rawDy = moveEvent.clientY - downClientY;
                if (!draggedPastDeadzone) {
                    if (rawDx * rawDx + rawDy * rawDy < 9) {
                        return;
                    }
                    draggedPastDeadzone = true;
                    isPointerDragging = true;
                    view_rect.style('cursor', 'crosshair');
                    lassoLayer.selectAll('*').remove();
                    lassoLayer.append('path').attr('class', 'active-lasso-path');
                    lassoLayer.raise();
                }

                moveEvent.preventDefault();
                const ptView = getPointerInViewSpace(moveEvent);
                const kSafe = Math.max(0.2, activeZoomTransform.k || 1);
                const minDist = 2.5 / kSafe;
                const prevPt = rawLassoViewPoints[rawLassoViewPoints.length - 1];
                const ddx = ptView[0] - prevPt[0];
                const ddy = ptView[1] - prevPt[1];
                if (ddx * ddx + ddy * ddy >= minDist * minDist) {
                    rawLassoViewPoints.push(ptView);
                }

                const previewPts =
                    rawLassoViewPoints.length >= 2 && rawLassoViewPoints[rawLassoViewPoints.length - 1] !== ptView
                        ? [...rawLassoViewPoints, ptView]
                        : rawLassoViewPoints;

                if (previewPts.length >= 2) {
                    const dAttr = `M${previewPts
                        .map(([px, py]) => `${px.toFixed(2)},${py.toFixed(2)}`)
                        .join('L')}Z`;
                    lassoLayer
                        .select('.active-lasso-path')
                        .attr('d', dAttr)
                        .attr('fill', 'rgba(2, 132, 199, 0.14)')
                        .attr('stroke', '#0284c7')
                        .attr('stroke-width', 2 / kSafe)
                        .attr('stroke-dasharray', `${6 / kSafe},${4 / kSafe}`)
                        .attr('stroke-linejoin', 'round');
                }
            };

            const onLassoMouseUp = (upEvent: MouseEvent) => {
                const wasDragging = draggedPastDeadzone;
                const finalPt = getPointerInViewSpace(upEvent);
                const kSafe = Math.max(0.2, activeZoomTransform.k || 1);
                const simplified = simplifyLassoPoints(
                    [...rawLassoViewPoints, finalPt],
                    2.0 / kSafe
                );
                cleanupLassoDrag(Boolean(upEvent.shiftKey || multiSelectModeRef.current));

                if (!wasDragging) {
                    return;
                }

                suppressNextClickOnce();

                const matchedIndices = computeLassoSelectedStateIndices(
                    simplified,
                    episodeToScaledPaths,
                    episodeGlobalIndices
                );

                if (matchedIndices.length > 0) {
                    if (lassoPolygonRef) {
                        lassoPolygonRef.current = simplified.map(([vx, vy]) => [
                            xScale.invert(vx),
                            yScale.invert(vy),
                        ]);
                    }

                    setSelectedTrajectory(null);
                    selectedTrajectoryRef.current = null;
                    setSelectedState(null);
                    selectedStateRef.current = null;
                    setSelectedCoordinate({ x: null, y: null });
                    selectedCoordinateRef.current = { x: null, y: null };
                    view.selectAll('.coordinate-marker').remove();
                    view.selectAll('.selected-state-marker').remove();

                    const clusterLabel = 'Lasso Cluster';
                    const clusterInfo: SelectedCluster = {
                        label: clusterLabel,
                        indices: matchedIndices,
                    };
                    setSelectedCluster(clusterInfo);
                    selectedClusterRef.current = clusterInfo;

                    activeLearningDispatch({
                        type: 'SET_SELECTION',
                        payload: [
                            {
                                type: 'cluster',
                                label: clusterLabel,
                                data: matchedIndices,
                            },
                        ],
                    });
                }

                zoomed({ transform: getActiveZoomTransform() });
            };

            function cleanupLassoDrag(shiftStillHeld: boolean) {
                isPointerDragging = false;
                lassoLayer.selectAll('.active-lasso-path').remove();
                view_rect.style('cursor', getIdleViewportCursor(shiftStillHeld));
                window.removeEventListener('mousemove', onLassoMouseMove, true);
                window.removeEventListener('mouseup', onLassoMouseUp, true);
                cleanupActiveDragListeners = null;
            }

            cleanupActiveDragListeners = () => cleanupLassoDrag(false);
            window.addEventListener('mousemove', onLassoMouseMove, true);
            window.addEventListener('mouseup', onLassoMouseUp, true);
            return;
        }

        // Prevent browser focus/scroll adjustment on mousedown which otherwise shifts viewport coordinates
        event.preventDefault();

        cleanupActiveDragListeners?.();

        const downClientX = event.clientX;
        const downClientY = event.clientY;
        let anchorClientX = downClientX;
        let anchorClientY = downClientY;
        const originTransform = activeZoomTransform;
        let draggedPastDeadzone = false;
        isPointerDragging = false;

        const onWindowMouseMove = (moveEvent: MouseEvent) => {
            if (!svgElement || !svgElement.isConnected) {
                cleanupDrag();
                return;
            }
            const rawDx = moveEvent.clientX - downClientX;
            const rawDy = moveEvent.clientY - downClientY;
            if (!draggedPastDeadzone) {
                if (rawDx * rawDx + rawDy * rawDy < 9) {
                    return;
                }
                draggedPastDeadzone = true;
                isPointerDragging = true;
                // Re-anchor at deadzone exit so the first rendered drag frame has (0, 0) delta — zero jump!
                anchorClientX = moveEvent.clientX;
                anchorClientY = moveEvent.clientY;
                view_rect.style('cursor', 'grabbing');
            }

            moveEvent.preventDefault();
            const panDx = moveEvent.clientX - anchorClientX;
            const panDy = moveEvent.clientY - anchorClientY;
            const nextT = d3.zoomIdentity
                .translate(originTransform.x + panDx, originTransform.y + panDy)
                .scale(originTransform.k);
            applyZoomTransform(nextT);
        };

        const onWindowMouseUp = (upEvent: MouseEvent) => {
            const wasDragging = draggedPastDeadzone;
            cleanupDrag(Boolean(upEvent.shiftKey || multiSelectModeRef.current));
            if (wasDragging) {
                suppressNextClickOnce();
            }
        };

        function cleanupDrag(shiftStillHeld = false) {
            isPointerDragging = false;
            view_rect.style('cursor', getIdleViewportCursor(shiftStillHeld));
            window.removeEventListener('mousemove', onWindowMouseMove, true);
            window.removeEventListener('mouseup', onWindowMouseUp, true);
            cleanupActiveDragListeners = null;
        }

        cleanupActiveDragListeners = () => cleanupDrag(false);
        window.addEventListener('mousemove', onWindowMouseMove, true);
        window.addEventListener('mouseup', onWindowMouseUp, true);
    };

    const handleWheelZoom = (event: WheelEvent) => {
        event.preventDefault();
        event.stopPropagation();
        const modeScale = event.deltaMode === 1 ? 0.05 : event.deltaMode ? 1 : 0.002;
        const wheelDelta = -event.deltaY * modeScale * (event.ctrlKey ? 10 : 1);
        const nextK = Math.max(
            MIN_ZOOM_SCALE,
            Math.min(MAX_ZOOM_SCALE, activeZoomTransform.k * Math.pow(2, wheelDelta))
        );
        if (nextK === activeZoomTransform.k) return;

        const [vx, vy] = getViewportPointer(event);
        const [px, py] = activeZoomTransform.invert([vx, vy]);
        const nextTx = vx - px * nextK;
        const nextTy = vy - py * nextK;
        applyZoomTransform(d3.zoomIdentity.translate(nextTx, nextTy).scale(nextK));
    };

    const handleDblClickZoom = (event: MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        const factor = event.shiftKey ? 0.5 : 2;
        const nextK = Math.max(
            MIN_ZOOM_SCALE,
            Math.min(MAX_ZOOM_SCALE, activeZoomTransform.k * factor)
        );
        if (nextK === activeZoomTransform.k) return;

        const [vx, vy] = getViewportPointer(event);
        const [px, py] = activeZoomTransform.invert([vx, vy]);
        const nextTx = vx - px * nextK;
        const nextTy = vy - py * nextK;
        applyZoomTransform(d3.zoomIdentity.translate(nextTx, nextTy).scale(nextK));
    };

    if (svgElement) {
        svgElement.addEventListener('mousedown', handleMouseDownPan);
        svgElement.addEventListener('wheel', handleWheelZoom, { passive: false });
        svgElement.addEventListener('dblclick', handleDblClickZoom);
    }

    // Initialize canonical zoom state and render initial frame
    applyZoomTransform(finalTransform);

    return () => {
        cleanupActiveDragListeners?.();
        if (svgElement) {
            svgElement.removeEventListener('mousedown', handleMouseDownPan);
            svgElement.removeEventListener('wheel', handleWheelZoom);
            svgElement.removeEventListener('dblclick', handleDblClickZoom);
        }
    };
};
