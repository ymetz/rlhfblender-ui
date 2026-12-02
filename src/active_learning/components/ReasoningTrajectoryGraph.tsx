import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Chip, IconButton, Paper, Tooltip, Typography } from '@mui/material';
import { alpha, useTheme } from '@mui/material/styles';
import CenterFocusStrongIcon from '@mui/icons-material/CenterFocusStrong';
import LabelOutlinedIcon from '@mui/icons-material/LabelOutlined';
import * as d3 from 'd3';

import { UserDemoTrajectory } from '../../ActiveLearningContext';
import {
    SelectedCluster,
    SelectedState,
    SelectionItem,
} from '../types/stateSequenceProjectionTypes';
import {
    ActionSpaceSpec,
    DECISION_DIVERGENCE_ACCENT,
    UnselectedTrajectoryStyle,
    getDiscreteShapeSvgPath,
} from '../utils/actionEdgeEncoding';
import { endEpisodeTileHover } from '../utils/episodeTileHoverSync';
import {
    Point2D,
    computeLassoSelectedStateIndices,
    simplifyLassoPoints,
} from '../utils/lassoSelection';
import {
    CompactTextTrajectory,
    ReasoningGraphEdge,
    ReasoningGraphNode,
    buildReasoningTrajectoryGraph,
    distancePointToBezierEdge,
    evaluateCubicBezierPoint,
    evaluateCubicBezierTangent,
    interpolateEpisodeGraphWavefront,
} from '../utils/reasoningGraphLayout';
import { QUERY_ACCENT_COLOR } from '../utils/stateQueryEngine';
import { getFallbackColor } from '../utils/trajectoryColors';
import { TrajectoryDifferenceAnalysis } from '../utils/trajectoryDifference';
import {
    DEFAULT_VSUP_COLOR_SCALE,
    VsupColorScaleId,
    getContinuousVsupRgba,
} from '../utils/vsupColors';
import { QueryCanvasHighlight } from '../utils/drawStateSpace';

export interface ReasoningTrajectoryGraphProps {
    data: number[][];
    episodeIndices: number[];
    actionData: any[];
    doneData: any[];
    actionSpaceSpec: ActionSpaceSpec | null;
    predictedRewards: number[];
    predictedUncertainties: number[];
    globalRewardRange: [number, number] | null;
    globalUncertaintyRange: [number, number] | null;
    differenceAnalysis: TrajectoryDifferenceAnalysis | null;
    textTrajectories: Record<string, CompactTextTrajectory> | null;
    userGeneratedTrajectories: UserDemoTrajectory[];
    currentPhase: number;
    vsupColorScale: VsupColorScaleId;
    unselectedTrajectoryStyle: UnselectedTrajectoryStyle;
    showDecisionPoints: boolean;
    divergenceThreshold: number;
    semanticAnchorWeight: number;
    selectedState: SelectedState | null;
    selectedTrajectory: number | null;
    selectedEpisodesSet: Set<number>;
    selectedCluster: SelectedCluster | null;
    selectedUserTrajectoryId: string | null;
    multiSelectMode: boolean;
    trajectoryColors: Map<number, string>;
    displayIndexByEpisode?: Map<number, number>;
    feedbackHighlights?: {
        episodes: Set<number>;
        states: Set<number>;
        coordinates: Set<string>;
        clustersSignatures?: Set<string>;
        correctionEpisodes?: Set<number>;
    } | null;
    queryHighlight: QueryCanvasHighlight | null;
    hoveredEpisodeRef: React.MutableRefObject<number | null>;
    tileHoverFlowRef: React.MutableRefObject<{ episodeIdx: number; progress: number } | null>;
    redrawSignal: number;
    onSelectState: (state: SelectedState, additive: boolean, extraEpisodes?: number[]) => void;
    onSelectCluster: (cluster: SelectedCluster) => void;
    onSelectUserDemo: (trajectory: UserDemoTrajectory, pointIndex?: number) => void;
    onClearSelection: () => void;
    onDispatchTrajectoryColors?: (colors: Map<number, string>) => void;
}

function shortStrategyBadge(label: string): string {
    const first = label.split('/')[0]?.trim() || label;
    return first.length > 14 ? `${first.slice(0, 13)}…` : first;
}

const ReasoningTrajectoryGraph: React.FC<ReasoningTrajectoryGraphProps> = ({
    data,
    episodeIndices,
    actionData,
    doneData,
    actionSpaceSpec,
    predictedRewards,
    predictedUncertainties,
    globalRewardRange,
    globalUncertaintyRange,
    differenceAnalysis,
    textTrajectories,
    userGeneratedTrajectories,
    currentPhase,
    vsupColorScale = DEFAULT_VSUP_COLOR_SCALE,
    unselectedTrajectoryStyle,
    showDecisionPoints,
    divergenceThreshold,
    semanticAnchorWeight,
    selectedState,
    selectedTrajectory,
    selectedEpisodesSet,
    selectedCluster,
    selectedUserTrajectoryId,
    multiSelectMode,
    trajectoryColors,
    displayIndexByEpisode,
    feedbackHighlights,
    queryHighlight,
    hoveredEpisodeRef,
    tileHoverFlowRef,
    redrawSignal,
    onSelectState,
    onSelectCluster,
    onSelectUserDemo,
    onClearSelection,
    onDispatchTrajectoryColors,
}) => {
    const theme = useTheme();
    const containerRef = useRef<HTMLDivElement | null>(null);
    const svgRef = useRef<SVGSVGElement | null>(null);
    const zoomBehaviorRef = useRef<d3.ZoomBehavior<SVGSVGElement, unknown> | null>(null);

    const [dimensions, setDimensions] = useState<{ width: number; height: number }>({
        width: 920,
        height: 600,
    });
    const [zoomTransform, setZoomTransform] = useState<d3.ZoomTransform>(d3.zoomIdentity);
    const [showInlineSnippets, setShowInlineSnippets] = useState<boolean>(true);
    const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
    const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
    const [localHoveredEp, setLocalHoveredEp] = useState<number | null>(null);
    const [pointerPos, setPointerPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
    const [lassoPoints, setLassoPoints] = useState<Point2D[] | null>(null);
    const isLassoingRef = useRef<boolean>(false);
    const lassoPointsRef = useRef<Point2D[] | null>(null);
    const lastClickedCycleRef = useRef<{ nodeId: string; offset: number }>({ nodeId: '', offset: 0 });

    // Measure container responsively
    useEffect(() => {
        const el = containerRef.current;
        if (!el) return;
        const updateSize = () => {
            const rect = el.getBoundingClientRect();
            const nextW = Math.max(360, Math.round(rect.width || el.clientWidth || 900));
            const nextH = Math.max(300, Math.round(rect.height || el.clientHeight || 580));
            setDimensions((prev) =>
                Math.abs(prev.width - nextW) > 2 || Math.abs(prev.height - nextH) > 2
                    ? { width: nextW, height: nextH }
                    : prev
            );
        };
        updateSize();
        const ro = new ResizeObserver(updateSize);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    // Build deterministic projection-anchored force-directed DAG layout
    const graph = useMemo(
        () =>
            buildReasoningTrajectoryGraph({
                data,
                episodeIndices,
                actionData,
                doneData,
                actionSpaceSpec,
                predictedRewards,
                predictedUncertainties,
                differenceAnalysis,
                textTrajectories,
                userGeneratedTrajectories,
                currentPhase,
                width: dimensions.width,
                height: dimensions.height,
                semanticAnchorWeight,
            }),
        [
            data,
            episodeIndices,
            actionData,
            doneData,
            actionSpaceSpec,
            predictedRewards,
            predictedUncertainties,
            differenceAnalysis,
            textTrajectories,
            userGeneratedTrajectories,
            currentPhase,
            dimensions.width,
            dimensions.height,
            semanticAnchorWeight,
        ]
    );

    // Ensure top Ep tiles have distinct colors aligned with their terminal strategy/branch
    useEffect(() => {
        if (!onDispatchTrajectoryColors || graph.episodePaths.size === 0) return;
        const nextMap = new Map<number, string>();
        for (const [ep, path] of graph.episodePaths.entries()) {
            const existing = trajectoryColors.get(ep);
            if (existing) {
                nextMap.set(ep, existing);
            } else {
                const lastNodeId = path.nodeIds[path.nodeIds.length - 1];
                const lastNode = graph.nodeById.get(lastNodeId);
                nextMap.set(ep, lastNode?.subActionColor || getFallbackColor(ep));
            }
        }
        onDispatchTrajectoryColors(nextMap);
    }, [graph, onDispatchTrajectoryColors]);

    // Attach D3 pan/zoom (allowing Shift+drag for lasso selection)
    useEffect(() => {
        const svgEl = svgRef.current;
        if (!svgEl) return;

        const zoom = d3
            .zoom<SVGSVGElement, unknown>()
            .scaleExtent([0.45, 4.0])
            .filter((event: any) => {
                if (event.type === 'wheel') return true;
                if (event.type === 'dblclick') return false;
                if (event.shiftKey || multiSelectMode) return false;
                return !event.button;
            })
            .on('zoom', (event) => {
                setZoomTransform(event.transform);
            });

        zoomBehaviorRef.current = zoom;
        d3.select(svgEl).call(zoom);
        return () => {
            d3.select(svgEl).on('.zoom', null);
        };
    }, [multiSelectMode]);

    const handleResetView = useCallback(() => {
        const svgEl = svgRef.current;
        if (!svgEl || !zoomBehaviorRef.current) return;
        d3.select(svgEl)
            .transition()
            .duration(220)
            .call(zoomBehaviorRef.current.transform, d3.zoomIdentity);
    }, []);

    // Normalize reward & uncertainty to [0, 1] for VSUP rings
    const rewardBounds = useMemo<[number, number]>(() => {
        if (globalRewardRange && globalRewardRange[1] > globalRewardRange[0]) {
            return globalRewardRange;
        }
        const vals = graph.nodes.map((n) => n.meanReward).filter(Number.isFinite);
        if (vals.length === 0) return [-1, 1];
        const lo = Math.min(...vals);
        const hi = Math.max(...vals);
        return hi > lo ? [lo, hi] : [lo - 0.5, hi + 0.5];
    }, [globalRewardRange, graph.nodes]);

    const uncertaintyBounds = useMemo<[number, number]>(() => {
        if (globalUncertaintyRange && globalUncertaintyRange[1] > globalUncertaintyRange[0]) {
            return globalUncertaintyRange;
        }
        const vals = graph.nodes.map((n) => n.meanUncertainty).filter(Number.isFinite);
        if (vals.length === 0) return [0, 1];
        const lo = Math.min(...vals);
        const hi = Math.max(...vals);
        return hi > lo ? [lo, hi] : [0, Math.max(0.5, hi)];
    }, [globalUncertaintyRange, graph.nodes]);

    const getVsupNodeRing = useCallback(
        (reward: number, uncertainty: number) => {
            const rNorm = Math.min(
                1,
                Math.max(0, (reward - rewardBounds[0]) / Math.max(1e-6, rewardBounds[1] - rewardBounds[0]))
            );
            const uNorm = Math.min(
                1,
                Math.max(
                    0,
                    (uncertainty - uncertaintyBounds[0]) /
                        Math.max(1e-6, uncertaintyBounds[1] - uncertaintyBounds[0])
                )
            );
            return {
                vsup: getContinuousVsupRgba(rNorm, uNorm, vsupColorScale),
                rNorm,
                uNorm,
            };
        },
        [rewardBounds, uncertaintyBounds, vsupColorScale]
    );

    // Active hover state (combines local graph hover + external Ep tile hover)
    const externalTileHover = tileHoverFlowRef.current;
    const effectiveHoveredEp =
        externalTileHover?.episodeIdx ?? localHoveredEp ?? hoveredEpisodeRef.current;

    const hoveredNode = hoveredNodeId ? graph.nodeById.get(hoveredNodeId) ?? null : null;
    const hoveredEdge = hoveredEdgeId ? graph.edgeById.get(hoveredEdgeId) ?? null : null;

    // Determine highlighted episodes & nodes
    const highlightedEpisodeIds = useMemo(() => {
        const set = new Set<number>();
        if (typeof effectiveHoveredEp === 'number') {
            set.add(effectiveHoveredEp);
        }
        selectedEpisodesSet.forEach((ep) => set.add(ep));
        if (hoveredEdge) {
            hoveredEdge.episodes.forEach((ep) => set.add(ep));
        }
        return set;
    }, [effectiveHoveredEp, selectedEpisodesSet, hoveredEdge, redrawSignal]);

    const clusterIndexSet = useMemo(
        () => new Set<number>(selectedCluster?.indices || []),
        [selectedCluster]
    );

    const anySelectionOrHover =
        highlightedEpisodeIds.size > 0 ||
        hoveredNode !== null ||
        clusterIndexSet.size > 0 ||
        Boolean(selectedUserTrajectoryId) ||
        Boolean(queryHighlight?.active);

    // Compute 2s Episode Tile Hover animated wavefront cursor
    const activeWavefront = useMemo(() => {
        if (!externalTileHover) return null;
        const epPath = graph.episodePaths.get(externalTileHover.episodeIdx);
        if (!epPath) return null;
        return interpolateEpisodeGraphWavefront(epPath, graph.edgeById, externalTileHover.progress);
    }, [externalTileHover, graph, redrawSignal]);

    // Convert client pointer to graph space
    const clientToGraphPoint = useCallback(
        (clientX: number, clientY: number): [number, number] => {
            const rect = svgRef.current?.getBoundingClientRect();
            if (!rect) return [0, 0];
            const vx = clientX - rect.left;
            const vy = clientY - rect.top;
            return zoomTransform.invert([vx, vy]);
        },
        [zoomTransform]
    );

    // Shift + Drag Lasso handlers on background
    const handlePointerDownBg = useCallback(
        (e: React.PointerEvent<SVGRectElement>) => {
            const isShift = e.shiftKey || multiSelectMode;
            if (!isShift) return;
            e.preventDefault();
            e.stopPropagation();
            const pt = clientToGraphPoint(e.clientX, e.clientY);
            isLassoingRef.current = true;
            lassoPointsRef.current = [pt];
            setLassoPoints([pt]);
            (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
        },
        [clientToGraphPoint, multiSelectMode]
    );

    const handlePointerMoveSvg = useCallback(
        (e: React.PointerEvent<SVGSVGElement>) => {
            const rect = svgRef.current?.getBoundingClientRect();
            if (rect) {
                setPointerPos({ x: e.clientX - rect.left, y: e.clientY - rect.top });
            }

            if (isLassoingRef.current && lassoPointsRef.current) {
                const pt = clientToGraphPoint(e.clientX, e.clientY);
                const next = [...lassoPointsRef.current, pt];
                lassoPointsRef.current = next;
                setLassoPoints(next);
                return;
            }

            // Edge proximity hover when not directly over a node
            if (!hoveredNodeId) {
                const [gx, gy] = clientToGraphPoint(e.clientX, e.clientY);
                const threshold = 11 / Math.max(0.5, zoomTransform.k);
                let bestEdge: ReasoningGraphEdge | null = null;
                let bestDist = threshold;
                for (const edge of graph.edges) {
                    const { distance } = distancePointToBezierEdge(gx, gy, edge.controlPoints, 14);
                    if (distance < bestDist) {
                        bestDist = distance;
                        bestEdge = edge;
                    }
                }
                const nextEdgeId = bestEdge ? bestEdge.id : null;
                if (nextEdgeId !== hoveredEdgeId) {
                    setHoveredEdgeId(nextEdgeId);
                }
                const nextEp =
                    bestEdge && bestEdge.episodes.length === 1 ? bestEdge.episodes[0] : null;
                if (nextEp !== localHoveredEp) {
                    setLocalHoveredEp(nextEp);
                    hoveredEpisodeRef.current = nextEp;
                }
            }
        },
        [
            clientToGraphPoint,
            graph.edges,
            hoveredEdgeId,
            hoveredEpisodeRef,
            hoveredNodeId,
            localHoveredEp,
            zoomTransform.k,
        ]
    );

    const handlePointerUpBg = useCallback(
        (e: React.PointerEvent<SVGRectElement>) => {
            if (!isLassoingRef.current) return;
            isLassoingRef.current = false;
            const rawPoly = lassoPointsRef.current || [];
            lassoPointsRef.current = null;
            setLassoPoints(null);

            const poly = simplifyLassoPoints(rawPoly, 2.5);
            if (poly.length < 3) return;

            // Build per-episode graph-space polylines & global indices for lasso selection
            const epGraphPaths = new Map<number, number[][]>();
            const epGlobalIdxs = new Map<number, number[]>();
            for (const [ep, epPath] of graph.episodePaths.entries()) {
                epGraphPaths.set(
                    ep,
                    epPath.steps.map((st) => [st.x, st.y])
                );
                epGlobalIdxs.set(
                    ep,
                    epPath.steps.map((st) => st.globalIndex)
                );
            }

            const matchedIndices = computeLassoSelectedStateIndices(
                poly,
                epGraphPaths,
                epGlobalIdxs
            );
            if (matchedIndices.length === 0) return;

            onSelectCluster({
                indices: matchedIndices,
                label: `Lasso Reasoning Cluster (${matchedIndices.length} steps)`,
            });
            e.stopPropagation();
        },
        [graph.episodePaths, onSelectCluster]
    );

    const handleNodeClick = useCallback(
        (node: ReasoningGraphNode, e: React.MouseEvent) => {
            e.stopPropagation();
            if (tileHoverFlowRef.current) {
                tileHoverFlowRef.current = null;
                endEpisodeTileHover();
            }

            // User custom demo node
            if (node.episodes.length === 0 && node.userTrajectoryIds.length > 0) {
                const demoId = node.userTrajectoryIds[0];
                const demoPath = graph.userDemoPaths.get(demoId);
                if (demoPath) {
                    const ptIdx = node.userDemoStepMap.get(demoId) ?? node.stage;
                    onSelectUserDemo(demoPath.trajectory, ptIdx);
                }
                return;
            }

            if (node.episodes.length === 0) return;
            const isAdditive = e.shiftKey || multiSelectMode;

            // Choose which episode in `node.episodes` to focus:
            // 1) Keep `selectedTrajectory` if it passes through `node` and user didn't re-click the exact same node;
            // 2) Otherwise cycle cleanly on repeated clicks of the same merged node!
            let chosenEp = node.episodes[0];
            if (
                !isAdditive &&
                typeof selectedTrajectory === 'number' &&
                node.episodeStepMap.has(selectedTrajectory) &&
                (selectedState?.step !== node.stage || lastClickedCycleRef.current.nodeId !== node.id)
            ) {
                chosenEp = selectedTrajectory;
                lastClickedCycleRef.current = {
                    nodeId: node.id,
                    offset: Math.max(0, node.episodes.indexOf(chosenEp)),
                };
            } else if (!isAdditive && lastClickedCycleRef.current.nodeId === node.id && node.episodes.length > 1) {
                const nextOff = (lastClickedCycleRef.current.offset + 1) % node.episodes.length;
                lastClickedCycleRef.current = { nodeId: node.id, offset: nextOff };
                chosenEp = node.episodes[nextOff];
            } else {
                lastClickedCycleRef.current = { nodeId: node.id, offset: 0 };
            }

            const stepMeta = node.episodeStepMap.get(chosenEp)!;
            const stateObj: SelectedState = {
                episode: chosenEp,
                step: stepMeta.stepInEpisode,
                coords: [node.meanProjX, node.meanProjY],
                x: node.meanProjX,
                y: node.meanProjY,
                index: stepMeta.globalIndex,
            };

            onSelectState(stateObj, isAdditive, isAdditive ? node.episodes : undefined);
        },
        [
            graph.userDemoPaths,
            multiSelectMode,
            onSelectState,
            onSelectUserDemo,
            selectedState?.step,
            selectedTrajectory,
            tileHoverFlowRef,
        ]
    );

    const handleEdgeClick = useCallback(
        (edge: ReasoningGraphEdge, e: React.MouseEvent) => {
            e.stopPropagation();
            const dst = graph.nodeById.get(edge.targetId);
            if (!dst) return;
            if (edge.episodes.length === 0 && edge.userTrajectoryIds.length > 0) {
                const demoPath = graph.userDemoPaths.get(edge.userTrajectoryIds[0]);
                if (demoPath) {
                    onSelectUserDemo(demoPath.trajectory, dst.stage);
                }
                return;
            }
            if (edge.episodes.length === 0) return;
            const isAdditive = e.shiftKey || multiSelectMode;
            const chosenEp =
                typeof selectedTrajectory === 'number' && edge.episodes.includes(selectedTrajectory)
                    ? selectedTrajectory
                    : edge.episodes[0];
            const stepMeta = dst.episodeStepMap.get(chosenEp);
            if (!stepMeta) return;
            onSelectState(
                {
                    episode: chosenEp,
                    step: stepMeta.stepInEpisode,
                    coords: [dst.meanProjX, dst.meanProjY],
                    x: dst.meanProjX,
                    y: dst.meanProjY,
                    index: stepMeta.globalIndex,
                },
                isAdditive,
                isAdditive ? edge.episodes : undefined
            );
        },
        [graph.nodeById, graph.userDemoPaths, multiSelectMode, onSelectState, onSelectUserDemo, selectedTrajectory]
    );

    // Precompute active episode overlay edge chains so selected/hovered paths render crisp on top
    const highlightedEdgeEntries = useMemo(() => {
        const list: Array<{ ep: number; edge: ReasoningGraphEdge; color: string }> = [];
        for (const ep of highlightedEpisodeIds) {
            const epPath = graph.episodePaths.get(ep);
            if (!epPath) continue;
            const epColor = trajectoryColors.get(ep) || getFallbackColor(ep);
            for (const eid of epPath.edgeIds) {
                const edge = graph.edgeById.get(eid);
                if (edge) {
                    list.push({ ep, edge, color: epColor });
                }
            }
        }
        return list;
    }, [graph.edgeById, graph.episodePaths, highlightedEpisodeIds, trajectoryColors]);

    // Decide whether vertical density comfortably supports inline snippet cards on every node
    const maxNodesInAnyStage = useMemo(() => {
        const counts = new Map<number, number>();
        for (const n of graph.nodes) {
            counts.set(n.stage, (counts.get(n.stage) ?? 0) + 1);
        }
        return Math.max(1, ...Array.from(counts.values()));
    }, [graph.nodes]);

    const canShowAllSnippets = showInlineSnippets && (maxNodesInAnyStage <= 6 || zoomTransform.k >= 1.15);

    return (
        <Box
            ref={containerRef}
            sx={{
                position: 'relative',
                width: '100%',
                height: '100%',
                minHeight: 400,
                minWidth: 400,
                overflow: 'hidden',
                background:
                    'radial-gradient(circle at 50% 35%, #ffffff 0%, #f4f7fb 68%, #eaeff6 100%)',
                userSelect: 'none',
            }}
        >
            <svg
                ref={svgRef}
                width={dimensions.width}
                height={dimensions.height}
                onPointerMove={handlePointerMoveSvg}
                onMouseLeave={() => {
                    setHoveredNodeId(null);
                    setHoveredEdgeId(null);
                    if (localHoveredEp !== null) {
                        setLocalHoveredEp(null);
                        hoveredEpisodeRef.current = null;
                    }
                }}
                style={{
                    display: 'block',
                    width: '100%',
                    height: '100%',
                    cursor:
                        multiSelectMode
                            ? 'crosshair'
                            : hoveredNodeId || hoveredEdgeId
                                ? 'pointer'
                                : 'grab',
                }}
            >
                <defs>
                    <filter id="rg-node-shadow" x="-30%" y="-30%" width="160%" height="160%">
                        <feDropShadow dx="0" dy="1.5" stdDeviation="2.2" floodColor="#0f172a" floodOpacity="0.16" />
                    </filter>
                    <filter id="rg-active-glow" x="-45%" y="-45%" width="190%" height="190%">
                        <feDropShadow dx="0" dy="0" stdDeviation="3.5" floodColor="#2563eb" floodOpacity="0.45" />
                    </filter>
                </defs>

                {/* Background hit rect for click-to-clear & Shift+drag lasso */}
                <rect
                    x={0}
                    y={0}
                    width={dimensions.width}
                    height={dimensions.height}
                    fill="transparent"
                    onPointerDown={handlePointerDownBg}
                    onPointerUp={handlePointerUpBg}
                    onClick={(e) => {
                        if (e.shiftKey || multiSelectMode) return;
                        onClearSelection();
                    }}
                />

                <g transform={zoomTransform.toString()}>
                    {/* Stage Column Guides & Semantic Axis Hint */}
                    {graph.stageColumns.map((col) => (
                        <g key={`stage-col-${col.stage}`} style={{ pointerEvents: 'none' }}>
                            <line
                                x1={col.xCenter}
                                y1={86}
                                x2={col.xCenter}
                                y2={dimensions.height - 44}
                                stroke="rgba(148, 163, 184, 0.34)"
                                strokeWidth={1 / Math.max(0.5, zoomTransform.k)}
                                strokeDasharray="4 5"
                            />
                            <g transform={`translate(${col.xCenter}, 92)`}>
                                <rect
                                    x={-66}
                                    y={-11}
                                    width={132}
                                    height={21}
                                    rx={6}
                                    fill="rgba(255, 255, 255, 0.88)"
                                    stroke="rgba(148, 163, 184, 0.45)"
                                    strokeWidth={0.9}
                                />
                                <text
                                    x={0}
                                    y={3}
                                    textAnchor="middle"
                                    fontSize={10.5}
                                    fontWeight={700}
                                    fill="#334155"
                                    style={{ fontFamily: 'Inter, system-ui, sans-serif' }}
                                >
                                    {col.stage === 0
                                        ? '0 · Prompt'
                                        : `${col.stage} · ${
                                              col.label.length > 17
                                                  ? `${col.label.slice(0, 16)}…`
                                                  : col.label
                                          }`}
                                </text>
                            </g>
                        </g>
                    ))}

                    {/* Subtle Semantic Projection Axis Orientation Indicator on Left Margin */}
                    {graph.stageColumns.length > 0 && (
                        <g
                            transform={`translate(${Math.max(18, graph.stageColumns[0].xCenter - 44)}, ${
                                dimensions.height * 0.52
                            })`}
                            style={{ pointerEvents: 'none' }}
                        >
                            <line
                                x1={0}
                                y1={-95}
                                x2={0}
                                y2={95}
                                stroke="rgba(100, 116, 139, 0.28)"
                                strokeWidth={1.1}
                            />
                            <text
                                x={0}
                                y={0}
                                textAnchor="middle"
                                transform="rotate(-90)"
                                fontSize={9.5}
                                fontWeight={600}
                                fill="#64748b"
                                letterSpacing={0.5}
                            >
                                ← Semantic Similarity (2D Proj.) →
                            </text>
                        </g>
                    )}

                    {/* Base Bundled DAG Edges */}
                    {graph.edges.map((edge) => {
                        const isEdgeHovered = hoveredEdgeId === edge.id;
                        const hasFeedbackAll =
                            edge.episodes.length > 0 &&
                            edge.episodes.every((ep) => feedbackHighlights?.episodes?.has(ep));
                        const baseStrokeWidth = Math.min(8.5, 1.9 + edge.episodeCount * 0.82);

                        let strokeColor =
                            unselectedTrajectoryStyle === 'dark'
                                ? '#1e293b'
                                : unselectedTrajectoryStyle === 'episode'
                                    ? edge.subActionColor
                                    : alpha(edge.subActionColor, 0.62);
                        if (hasFeedbackAll) {
                            strokeColor = '#94a3b8';
                        }

                        const dimmed =
                            anySelectionOrHover &&
                            !isEdgeHovered &&
                            !edge.episodes.some((ep) => highlightedEpisodeIds.has(ep)) &&
                            !(
                                queryHighlight?.active &&
                                edge.episodes.some((ep) => queryHighlight.matchedEpisodes.has(ep))
                            );

                        const midPt = evaluateCubicBezierPoint(edge.controlPoints, 0.54);
                        const midTan = evaluateCubicBezierTangent(edge.controlPoints, 0.54);
                        const angleDeg = (Math.atan2(midTan[1], midTan[0]) * 180) / Math.PI;

                        return (
                            <g
                                key={edge.id}
                                onClick={(e) => handleEdgeClick(edge, e)}
                                style={{
                                    opacity: dimmed ? 0.2 : 0.92,
                                    transition: 'opacity 0.14s ease',
                                    cursor: 'pointer',
                                }}
                            >
                                {/* Invisible wide hit stroke */}
                                <path
                                    d={edge.pathD}
                                    fill="none"
                                    stroke="transparent"
                                    strokeWidth={14}
                                />
                                {/* Subtle white halo for readability at any remaining crossings */}
                                <path
                                    d={edge.pathD}
                                    fill="none"
                                    stroke="rgba(248, 250, 252, 0.92)"
                                    strokeWidth={baseStrokeWidth + 2.6}
                                    strokeLinecap="round"
                                />
                                {/* Main bundled edge */}
                                <path
                                    d={edge.pathD}
                                    fill="none"
                                    stroke={isEdgeHovered ? edge.subActionColor : strokeColor}
                                    strokeWidth={isEdgeHovered ? baseStrokeWidth + 1.4 : baseStrokeWidth}
                                    strokeLinecap="round"
                                />
                                {/* Directional mid-edge chevron */}
                                <path
                                    d="M -3.4 -2.8 L 2.8 0 L -3.4 2.8"
                                    fill="none"
                                    stroke={isEdgeHovered ? '#0f172a' : 'rgba(15, 23, 42, 0.55)'}
                                    strokeWidth={1.5}
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    transform={`translate(${midPt[0].toFixed(1)}, ${midPt[1].toFixed(
                                        1
                                    )}) rotate(${angleDeg.toFixed(1)})`}
                                />
                            </g>
                        );
                    })}

                    {/* Highlighted Selected / Hovered Episode Ribbons */}
                    {highlightedEdgeEntries.map(({ ep, edge, color }) => {
                        const midPt = evaluateCubicBezierPoint(edge.controlPoints, 0.54);
                        const midTan = evaluateCubicBezierTangent(edge.controlPoints, 0.54);
                        const angleDeg = (Math.atan2(midTan[1], midTan[0]) * 180) / Math.PI;
                        return (
                            <g key={`hl-${ep}-${edge.id}`} style={{ pointerEvents: 'none' }}>
                                <path
                                    d={edge.pathD}
                                    fill="none"
                                    stroke="#0f172a"
                                    strokeWidth={6.2}
                                    strokeLinecap="round"
                                />
                                <path
                                    d={edge.pathD}
                                    fill="none"
                                    stroke={color}
                                    strokeWidth={3.6}
                                    strokeLinecap="round"
                                />
                                <path
                                    d="M -4 -3.2 L 3.4 0 L -4 3.2"
                                    fill="none"
                                    stroke="#ffffff"
                                    strokeWidth={1.8}
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    transform={`translate(${midPt[0].toFixed(1)}, ${midPt[1].toFixed(
                                        1
                                    )}) rotate(${angleDeg.toFixed(1)})`}
                                />
                            </g>
                        );
                    })}

                    {/* User Demo Trajectories Overlay */}
                    {Array.from(graph.userDemoPaths.values()).map((demoPath) => {
                        const isDemoSelected = selectedUserTrajectoryId === demoPath.trajectoryId;
                        const demoColor = demoPath.trajectory.metadata?.color || '#FF6B35';
                        return (
                            <g key={`demo-path-${demoPath.trajectoryId}`} style={{ pointerEvents: 'none' }}>
                                {demoPath.edgeIds.map((eid) => {
                                    const edge = graph.edgeById.get(eid);
                                    if (!edge) return null;
                                    return (
                                        <g key={`demo-edge-${eid}`}>
                                            <path
                                                d={edge.pathD}
                                                fill="none"
                                                stroke="#0f172a"
                                                strokeWidth={isDemoSelected ? 6.2 : 4.5}
                                                strokeLinecap="round"
                                            />
                                            <path
                                                d={edge.pathD}
                                                fill="none"
                                                stroke={demoColor}
                                                strokeWidth={isDemoSelected ? 3.8 : 2.6}
                                                strokeDasharray="7 4"
                                                strokeLinecap="round"
                                            />
                                        </g>
                                    );
                                })}
                            </g>
                        );
                    })}

                    {/* Stage-Aligned Reasoning Chunk Nodes */}
                    {graph.nodes.map((node) => {
                        const isNodeHovered = hoveredNodeId === node.id;
                        const isExactSelectedStep =
                            selectedState !== null &&
                            typeof selectedState.episode === 'number' &&
                            node.episodeStepMap.get(selectedState.episode)?.stepInEpisode ===
                                (selectedState.step ?? 0);
                        const isOnHighlightedEpisode = node.episodes.some((ep) =>
                            highlightedEpisodeIds.has(ep)
                        );
                        const isInSelectedCluster = node.members.some((m) =>
                            clusterIndexSet.has(m.globalIndex)
                        );
                        const isQueryMatched =
                            Boolean(queryHighlight?.active) &&
                            (node.members.some((m) => queryHighlight!.matchedStates.has(m.globalIndex)) ||
                                (queryHighlight!.target === 'trajectories' &&
                                    node.episodes.some((ep) => queryHighlight!.matchedEpisodes.has(ep))));

                        const dimmed =
                            anySelectionOrHover &&
                            !isNodeHovered &&
                            !isExactSelectedStep &&
                            !isOnHighlightedEpisode &&
                            !isInSelectedCluster &&
                            !isQueryMatched &&
                            !(
                                selectedUserTrajectoryId &&
                                node.userTrajectoryIds.includes(selectedUserTrajectoryId)
                            );

                        const { vsup, uNorm } = getVsupNodeRing(node.meanReward, node.meanUncertainty);
                        const isDecisionFork =
                            showDecisionPoints &&
                            (node.outDegree >= 2 || node.maxDivergence >= divergenceThreshold);

                        const r = node.radius;
                        const shapePath = node.isRoot
                            ? `M ${-r * 1.15} ${-r * 0.78} Q ${-r * 1.15} ${-r * 0.95} ${-r * 0.95} ${
                                  -r * 0.95
                              } L ${r * 0.95} ${-r * 0.95} Q ${r * 1.15} ${-r * 0.95} ${r * 1.15} ${
                                  -r * 0.78
                              } L ${r * 1.15} ${r * 0.78} Q ${r * 1.15} ${r * 0.95} ${r * 0.95} ${
                                  r * 0.95
                              } L ${-r * 0.95} ${r * 0.95} Q ${-r * 1.15} ${r * 0.95} ${-r * 1.15} ${
                                  r * 0.78
                              } Z`
                            : getDiscreteShapeSvgPath(node.subActionShape, r);

                        const showSnippetForNode =
                            !node.isRoot &&
                            node.snippet.length > 0 &&
                            (canShowAllSnippets ||
                                isNodeHovered ||
                                isExactSelectedStep ||
                                isOnHighlightedEpisode);

                        return (
                            <g
                                key={node.id}
                                transform={`translate(${node.x.toFixed(1)}, ${node.y.toFixed(1)})`}
                                onMouseEnter={() => {
                                    setHoveredNodeId(node.id);
                                    setHoveredEdgeId(null);
                                    if (node.episodes.length === 1) {
                                        setLocalHoveredEp(node.episodes[0]);
                                        hoveredEpisodeRef.current = node.episodes[0];
                                    } else if (localHoveredEp !== null) {
                                        setLocalHoveredEp(null);
                                        hoveredEpisodeRef.current = null;
                                    }
                                }}
                                onMouseLeave={() => {
                                    setHoveredNodeId((prev) => (prev === node.id ? null : prev));
                                    if (localHoveredEp !== null) {
                                        setLocalHoveredEp(null);
                                        hoveredEpisodeRef.current = null;
                                    }
                                }}
                                onClick={(e) => handleNodeClick(node, e)}
                                style={{
                                    opacity: dimmed ? 0.28 : 1,
                                    transition: 'opacity 0.14s ease',
                                    cursor: 'pointer',
                                }}
                            >
                                {/* Decision Point Divergence Outer Beacon */}
                                {isDecisionFork && (
                                    <circle
                                        r={r + 9.2}
                                        fill={alpha(DECISION_DIVERGENCE_ACCENT, 0.08)}
                                        stroke={DECISION_DIVERGENCE_ACCENT}
                                        strokeWidth={1.6}
                                        strokeDasharray="3 2.5"
                                    />
                                )}

                                {/* VSUP Reward + Uncertainty Halo Ring on Every Reasoning Step */}
                                {!node.isRoot && (
                                    <>
                                        <circle
                                            r={r + 5.2}
                                            fill="#ffffff"
                                            stroke={vsup.cssOverWhite}
                                            strokeWidth={3.6}
                                        />
                                        {uNorm > 0.45 && (
                                            <circle
                                                r={r + 7.2}
                                                fill="none"
                                                stroke="rgba(71, 85, 105, 0.55)"
                                                strokeWidth={1.1}
                                                strokeDasharray="2 2"
                                            />
                                        )}
                                    </>
                                )}

                                {/* Query Match / Cluster / Active Step Focus Ring */}
                                {(isExactSelectedStep || isInSelectedCluster || isQueryMatched) && (
                                    <circle
                                        r={r + 10.5}
                                        fill="none"
                                        stroke={
                                            isExactSelectedStep
                                                ? '#f59e0b'
                                                : isQueryMatched
                                                    ? QUERY_ACCENT_COLOR
                                                    : '#2563eb'
                                        }
                                        strokeWidth={2.8}
                                        filter="url(#rg-active-glow)"
                                    />
                                )}

                                {/* Sub-Action Strategy Shape & Fill */}
                                <path
                                    d={shapePath}
                                    fill={node.isRoot ? '#0f172a' : node.subActionColor}
                                    stroke={isNodeHovered || isExactSelectedStep ? '#0f172a' : '#ffffff'}
                                    strokeWidth={isNodeHovered || isExactSelectedStep ? 2.4 : 1.9}
                                    filter="url(#rg-node-shadow)"
                                />

                                {/* Root Triangle / Episode Multiplicity Badge */}
                                {node.isRoot ? (
                                    <path d="M -4 -5 L 6 0 L -4 5 Z" fill="#f8fafc" />
                                ) : (
                                    node.episodeCount > 1 && (
                                        <g transform={`translate(${(r * 0.78).toFixed(1)}, ${(-r * 0.78).toFixed(1)})`}>
                                            <rect
                                                x={-10}
                                                y={-7.5}
                                                width={20}
                                                height={15}
                                                rx={7.5}
                                                fill="#0f172a"
                                                stroke="#ffffff"
                                                strokeWidth={1.3}
                                            />
                                            <text
                                                x={0}
                                                y={3.2}
                                                textAnchor="middle"
                                                fontSize={8.8}
                                                fontWeight={700}
                                                fill="#f8fafc"
                                                style={{ fontFamily: 'Inter, system-ui, sans-serif' }}
                                            >
                                                ×{node.episodeCount}
                                            </text>
                                        </g>
                                    )
                                )}

                                {/* Terminal Checkered / Square End-Cap Indicator */}
                                {node.isTerminal && !node.isRoot && (
                                    <circle r={3.1} fill="#ffffff" opacity={0.92} />
                                )}

                                {/* Compact Readable Chunk Snippet Card Below Node */}
                                {showSnippetForNode && (
                                    <g
                                        transform={`translate(0, ${(r + 17).toFixed(1)})`}
                                        style={{ pointerEvents: 'none' }}
                                    >
                                        <rect
                                            x={-72}
                                            y={-9}
                                            width={144}
                                            height={28}
                                            rx={5}
                                            fill={
                                                isExactSelectedStep || isNodeHovered
                                                    ? 'rgba(15, 23, 42, 0.94)'
                                                    : 'rgba(255, 255, 255, 0.92)'
                                            }
                                            stroke={
                                                isExactSelectedStep || isNodeHovered
                                                    ? node.subActionColor
                                                    : alpha(node.subActionColor, 0.45)
                                            }
                                            strokeWidth={isExactSelectedStep || isNodeHovered ? 1.5 : 1}
                                        />
                                        <text
                                            x={0}
                                            y={1.5}
                                            textAnchor="middle"
                                            fontSize={8.4}
                                            fontWeight={700}
                                            fill={
                                                isExactSelectedStep || isNodeHovered
                                                    ? '#93c5fd'
                                                    : node.subActionColor
                                            }
                                            style={{ fontFamily: 'Inter, system-ui, sans-serif' }}
                                        >
                                            {shortStrategyBadge(node.subActionLabel)}
                                        </text>
                                        <text
                                            x={0}
                                            y={12.5}
                                            textAnchor="middle"
                                            fontSize={8.5}
                                            fontWeight={500}
                                            fill={
                                                isExactSelectedStep || isNodeHovered
                                                    ? '#f8fafc'
                                                    : '#334155'
                                            }
                                            style={{ fontFamily: 'Inter, system-ui, sans-serif' }}
                                        >
                                            {node.snippet.length > 26
                                                ? `${node.snippet.slice(0, 25)}…`
                                                : node.snippet}
                                        </text>
                                    </g>
                                )}
                            </g>
                        );
                    })}

                    {/* Synced 2s Episode Tile Hover Animated Wavefront Cursor */}
                    {activeWavefront && externalTileHover && (
                        <g
                            transform={`translate(${activeWavefront.x.toFixed(1)}, ${activeWavefront.y.toFixed(
                                1
                            )})`}
                            style={{ pointerEvents: 'none' }}
                        >
                            <circle
                                r={13}
                                fill={alpha(
                                    trajectoryColors.get(externalTileHover.episodeIdx) || '#2563eb',
                                    0.22
                                )}
                            />
                            <circle
                                r={7.5}
                                fill={trajectoryColors.get(externalTileHover.episodeIdx) || '#2563eb'}
                                stroke="#ffffff"
                                strokeWidth={2.2}
                            />
                        </g>
                    )}

                    {/* Freehand Shift+Drag Lasso Overlay */}
                    {lassoPoints && lassoPoints.length >= 2 && (
                        <polygon
                            points={lassoPoints.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')}
                            fill="rgba(37, 99, 235, 0.12)"
                            stroke="#2563eb"
                            strokeWidth={1.8 / Math.max(0.5, zoomTransform.k)}
                            strokeDasharray="5 3"
                            style={{ pointerEvents: 'none' }}
                        />
                    )}
                </g>
            </svg>

            {/* Floating Mini Graph Controls (Docked cleanly left of the right-hand VSUP legend) */}
            <Paper
                elevation={2}
                sx={{
                    position: 'absolute',
                    bottom: 16,
                    right: 244,
                    zIndex: 16,
                    px: 1,
                    py: 0.35,
                    borderRadius: 2,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 0.75,
                    bgcolor: 'rgba(255, 255, 255, 0.92)',
                    backdropFilter: 'blur(6px)',
                    border: `1px solid ${alpha(theme.palette.divider, 0.9)}`,
                }}
            >
                <Typography variant="caption" sx={{ fontWeight: 700, color: '#334155', fontSize: '0.69rem' }}>
                    {graph.nodes.length} chunks · {graph.edges.length} transitions
                    {graph.crossingCount === 0 ? ' · 0 crossings' : ` · ${graph.crossingCount} crossings`}
                </Typography>
                <Tooltip title={showInlineSnippets ? 'Hide inline chunk text snippets' : 'Show inline chunk text snippets'}>
                    <IconButton
                        size="small"
                        onClick={() => setShowInlineSnippets((prev) => !prev)}
                        sx={{
                            p: 0.35,
                            color: showInlineSnippets ? 'primary.main' : 'text.secondary',
                            bgcolor: showInlineSnippets ? alpha(theme.palette.primary.main, 0.1) : 'transparent',
                        }}
                    >
                        <LabelOutlinedIcon sx={{ fontSize: 15 }} />
                    </IconButton>
                </Tooltip>
                <Tooltip title="Reset graph pan & zoom">
                    <IconButton size="small" onClick={handleResetView} sx={{ p: 0.35, color: 'text.secondary' }}>
                        <CenterFocusStrongIcon sx={{ fontSize: 15 }} />
                    </IconButton>
                </Tooltip>
            </Paper>

            {/* Rich Floating Hover Card for Reasoning Nodes & Transitions */}
            {(hoveredNode || hoveredEdge) && !isLassoingRef.current && (
                <Paper
                    elevation={6}
                    sx={{
                        position: 'absolute',
                        left: Math.min(dimensions.width - 318, Math.max(14, pointerPos.x + 16)),
                        top: Math.min(dimensions.height - 190, Math.max(88, pointerPos.y + 14)),
                        width: 300,
                        p: 1.25,
                        borderRadius: 2,
                        zIndex: 30,
                        pointerEvents: 'none',
                        bgcolor: 'rgba(15, 23, 42, 0.95)',
                        color: '#f8fafc',
                        border: `1.5px solid ${
                            hoveredNode ? hoveredNode.subActionColor : hoveredEdge?.subActionColor || '#475569'
                        }`,
                        boxShadow: '0 8px 24px rgba(15, 23, 42, 0.32)',
                    }}
                >
                    {hoveredNode ? (
                        <>
                            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 0.75, mb: 0.6 }}>
                                <Typography variant="caption" sx={{ fontWeight: 700, color: '#cbd5e1', fontSize: '0.7rem' }}>
                                    {hoveredNode.isRoot
                                        ? 'Step 0 · Initial Prompt'
                                        : `Stage ${hoveredNode.stage} · ${hoveredNode.stageLabel}`}
                                </Typography>
                                {!hoveredNode.isRoot && (
                                    <Chip
                                        size="small"
                                        label={hoveredNode.subActionLabel}
                                        sx={{
                                            height: 19,
                                            fontSize: '0.64rem',
                                            fontWeight: 700,
                                            bgcolor: alpha(hoveredNode.subActionColor, 0.24),
                                            color: '#ffffff',
                                            border: `1px solid ${hoveredNode.subActionColor}`,
                                        }}
                                    />
                                )}
                            </Box>

                            <Typography
                                variant="body2"
                                sx={{
                                    fontSize: '0.75rem',
                                    lineHeight: 1.4,
                                    color: '#f1f5f9',
                                    mb: 0.8,
                                    display: '-webkit-box',
                                    WebkitLineClamp: 4,
                                    WebkitBoxOrient: 'vertical',
                                    overflow: 'hidden',
                                }}
                            >
                                {hoveredNode.isRoot
                                    ? graph.promptText || 'Shared initial prompt across all rollouts in this start state.'
                                    : hoveredNode.chunkText || 'Click node to inspect reasoning chunk in the text viewer.'}
                            </Typography>

                            <Box
                                sx={{
                                    pt: 0.6,
                                    borderTop: '1px solid rgba(148, 163, 184, 0.24)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    fontSize: '0.68rem',
                                    color: '#94a3b8',
                                }}
                            >
                                <span>
                                    {hoveredNode.episodes.length > 0
                                        ? `${hoveredNode.episodes.length}/${graph.totalEpisodes} rollouts (Ep ${hoveredNode.episodes
                                              .map((ep) => displayIndexByEpisode?.get(ep) ?? ep)
                                              .sort((a, b) => a - b)
                                              .slice(0, 5)
                                              .join(', ')}${hoveredNode.episodes.length > 5 ? '…' : ''})`
                                        : 'Custom User Demo'}
                                </span>
                                <span>
                                    R: {hoveredNode.meanReward.toFixed(2)} · U: {hoveredNode.meanUncertainty.toFixed(2)}
                                </span>
                            </Box>
                        </>
                    ) : (
                        hoveredEdge && (
                            <>
                                <Typography variant="caption" sx={{ fontWeight: 700, color: '#cbd5e1', display: 'block', mb: 0.4 }}>
                                    Transition Stage {hoveredEdge.sourceStage} → Stage {hoveredEdge.targetStage}
                                </Typography>
                                <Typography variant="caption" sx={{ color: '#e2e8f0', display: 'block', mb: 0.5 }}>
                                    Chosen sub-action:{' '}
                                    <strong style={{ color: '#93c5fd' }}>
                                        {graph.nodeById.get(hoveredEdge.targetId)?.subActionLabel || 'Reasoning Step'}
                                    </strong>
                                </Typography>
                                <Typography variant="caption" sx={{ color: '#94a3b8', fontSize: '0.68rem' }}>
                                    Shared by {hoveredEdge.episodeCount} rollout{hoveredEdge.episodeCount > 1 ? 's' : ''} (Ep{' '}
                                    {hoveredEdge.episodes
                                        .map((ep) => displayIndexByEpisode?.get(ep) ?? ep)
                                        .sort((a, b) => a - b)
                                        .join(', ')}) · R: {hoveredEdge.meanReward.toFixed(2)}
                                </Typography>
                            </>
                        )
                    )}
                </Paper>
            )}
        </Box>
    );
};

export default ReasoningTrajectoryGraph;
