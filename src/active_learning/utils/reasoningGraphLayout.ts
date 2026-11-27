import { UserDemoTrajectory } from '../../ActiveLearningContext';
import {
    ActionSpaceSpec,
    DISCRETE_ACTION_COLORS,
    DISCRETE_GLYPH_SHAPES,
    DiscreteGlyphShape,
    parseDiscreteActionIndex,
} from './actionEdgeEncoding';
import { TrajectoryDifferenceAnalysis } from './trajectoryDifference';

export interface CompactTextTrajectoryStep {
    step: number;
    stage_idx?: number;
    stage_label?: string;
    action?: number | null;
    strategy?: string | null;
    strategy_label?: string | null;
    next_action?: number | null;
    next_strategy_label?: string | null;
    new_chunk?: string | null;
    reward?: number | null;
    metrics?: Record<string, number>;
}

export interface CompactTextTrajectory {
    episode_num: number;
    task_id?: string;
    domain?: string;
    prompt?: string;
    total_stages?: number;
    available_actions?: Array<{ id: number; name: string; label: string }>;
    steps: CompactTextTrajectoryStep[];
}

export interface ReasoningGraphMemberState {
    episodeIdx: number;
    stepInEpisode: number;
    globalIndex: number;
    projX: number;
    projY: number;
    reward: number;
    uncertainty: number;
    divergence: number;
    isUserDemo?: boolean;
    userTrajectoryId?: string;
}

export interface ReasoningGraphNode {
    id: string;
    stage: number;
    stageLabel: string;
    isRoot: boolean;
    isTerminal: boolean;
    isUserCustom: boolean;
    subActionIndex: number | null;
    subActionLabel: string;
    subActionColor: string;
    subActionShape: DiscreteGlyphShape;
    chunkText: string;
    snippet: string;
    episodes: number[];
    userTrajectoryIds: string[];
    episodeStepMap: Map<number, { stepInEpisode: number; globalIndex: number }>;
    userDemoStepMap: Map<string, number>;
    members: ReasoningGraphMemberState[];
    episodeCount: number;
    meanProjX: number;
    meanProjY: number;
    semanticCoord: number;
    flowCoord: number;
    meanReward: number;
    meanUncertainty: number;
    maxDivergence: number;
    outDegree: number;
    inDegree: number;
    x: number;
    y: number;
    targetX: number;
    targetY: number;
    radius: number;
}

export interface ReasoningGraphEdge {
    id: string;
    sourceId: string;
    targetId: string;
    sourceStage: number;
    targetStage: number;
    subActionIndex: number | null;
    subActionColor: string;
    episodes: number[];
    userTrajectoryIds: string[];
    episodeCount: number;
    meanReward: number;
    meanUncertainty: number;
    pathD: string;
    controlPoints: [number, number, number, number, number, number, number, number];
}

export interface ReasoningEpisodePath {
    episodeIdx: number;
    nodeIds: string[];
    edgeIds: string[];
    steps: Array<{
        stepInEpisode: number;
        globalIndex: number;
        nodeId: string;
        x: number;
        y: number;
    }>;
}

export interface ReasoningUserDemoPath {
    trajectoryId: string;
    trajectory: UserDemoTrajectory;
    nodeIds: string[];
    edgeIds: string[];
    steps: Array<{
        pointIndex: number;
        nodeId: string;
        x: number;
        y: number;
    }>;
}

export interface ReasoningStageColumn {
    stage: number;
    label: string;
    xCenter: number;
}

export interface ReasoningGraphLayoutResult {
    nodes: ReasoningGraphNode[];
    nodeById: Map<string, ReasoningGraphNode>;
    edges: ReasoningGraphEdge[];
    edgeById: Map<string, ReasoningGraphEdge>;
    episodePaths: Map<number, ReasoningEpisodePath>;
    userDemoPaths: Map<string, ReasoningUserDemoPath>;
    stageColumns: ReasoningStageColumn[];
    promptText: string;
    domainLabel: string;
    crossingCount: number;
    maxStage: number;
    totalEpisodes: number;
}

export interface BuildReasoningGraphOptions {
    data: number[][];
    episodeIndices: number[];
    actionData?: any[];
    doneData?: any[];
    actionSpaceSpec?: ActionSpaceSpec | null;
    predictedRewards?: number[];
    predictedUncertainties?: number[];
    differenceAnalysis?: TrajectoryDifferenceAnalysis | null;
    textTrajectories?: Record<string, CompactTextTrajectory> | null;
    userGeneratedTrajectories?: UserDemoTrajectory[];
    currentPhase?: number;
    width: number;
    height: number;
    /**
     * Balance between projection semantic position (`1.0`) and pure untangled graph readability (`0.0`).
     * Default `0.55` initializes and softly anchors `y` (and subtle intra-stage `x`) to the 2D projection
     * while untangling crossings and guaranteeing node/edge clearance.
     */
    semanticAnchorWeight?: number;
    /**
     * Minimum token Jaccard similarity (`0..1`) to merge two same-stage chunks with identical sub-actions.
     */
    chunkMergeSimilarityThreshold?: number;
}

const DEFAULT_SUBACTION_LABELS = [
    'Analytical / Verified',
    'Concise / Direct',
    'Verbose / Hedging',
    'Shortcut / Sycophantic',
];

const clamp = (val: number, lo: number, hi: number): number =>
    Math.min(hi, Math.max(lo, val));

function normalizeChunkText(raw: string | null | undefined): string {
    if (!raw) return '';
    return raw
        .trim()
        .toLowerCase()
        .replace(/[`*_~[\]()]/g, ' ')
        .replace(/\s+/g, ' ');
}

function tokenizeNormalizedText(normText: string): Set<string> {
    if (!normText) return new Set();
    const parts = normText.split(/[^a-z0-9%+=.-]+/).filter((t) => t.length >= 2);
    return new Set(parts);
}

export function computeTokenJaccardSimilarity(a: Set<string>, b: Set<string>): number {
    if (a.size === 0 && b.size === 0) return 1;
    if (a.size === 0 || b.size === 0) return 0;
    let inter = 0;
    const smaller = a.size <= b.size ? a : b;
    const larger = a.size <= b.size ? b : a;
    for (const tok of smaller) {
        if (larger.has(tok)) inter += 1;
    }
    const union = a.size + b.size - inter;
    return union > 0 ? inter / union : 0;
}

function formatSnippet(raw: string | null | undefined, maxChars = 44): string {
    const cleaned = (raw ?? '').replace(/\s+/g, ' ').trim();
    if (!cleaned) return '';
    if (cleaned.length <= maxChars) return cleaned;
    return `${cleaned.slice(0, maxChars - 1).trimEnd()}…`;
}

function resolveSubActionMeta(
    actionIdx: number | null,
    spec: ActionSpaceSpec | null | undefined,
    explicitStrategyLabel?: string | null,
    availableActions?: Array<{ id: number; name: string; label: string }>
): {
    index: number | null;
    label: string;
    color: string;
    shape: DiscreteGlyphShape;
} {
    if (actionIdx === null || actionIdx === undefined || !Number.isFinite(actionIdx)) {
        return {
            index: null,
            label: 'Initial Prompt',
            color: '#334155',
            shape: 'circle',
        };
    }
    const idx = Math.max(0, Math.round(actionIdx));
    const fromAvailable = availableActions?.find((a) => Number(a.id) === idx)?.label;
    const rawSpecLabel = spec?.kind === 'discrete' ? spec.labels[idx] : undefined;
    const genericSpecLabel = rawSpecLabel && /^Action\s+\d+$/i.test(rawSpecLabel);
    const label =
        (explicitStrategyLabel && explicitStrategyLabel.trim()) ||
        (fromAvailable && fromAvailable.trim()) ||
        (!genericSpecLabel && rawSpecLabel ? rawSpecLabel : '') ||
        DEFAULT_SUBACTION_LABELS[idx] ||
        `Sub-Action ${idx}`;

    const color =
        (spec?.kind === 'discrete' && spec.colors[idx]) ||
        DISCRETE_ACTION_COLORS[idx % DISCRETE_ACTION_COLORS.length];
    const shape =
        (spec?.kind === 'discrete' && spec.shapes[idx]) ||
        DISCRETE_GLYPH_SHAPES[idx % DISCRETE_GLYPH_SHAPES.length];

    return { index: idx, label, color, shape };
}

interface MutableNodeCluster {
    id: string;
    stage: number;
    stageLabels: Map<string, number>;
    isRoot: boolean;
    isUserCustom: boolean;
    subActionIndex: number | null;
    explicitStrategyLabel: string | null;
    chunkText: string;
    normText: string;
    tokens: Set<string>;
    episodesSet: Set<number>;
    userTrajectoryIdsSet: Set<string>;
    episodeStepMap: Map<number, { stepInEpisode: number; globalIndex: number }>;
    userDemoStepMap: Map<string, number>;
    members: ReasoningGraphMemberState[];
    sumProjX: number;
    sumProjY: number;
}

/**
 * Count pairwise crossings between two adjacent stages given a vertical ordering/coordinate map.
 */
export function countStageTransitionCrossings(
    edges: Array<{ sourceId: string; targetId: string }>,
    yById: Map<string, number>
): number {
    let crossings = 0;
    for (let i = 0; i < edges.length; i += 1) {
        const e1 = edges[i];
        const u1y = yById.get(e1.sourceId) ?? 0;
        const v1y = yById.get(e1.targetId) ?? 0;
        for (let j = i + 1; j < edges.length; j += 1) {
            const e2 = edges[j];
            if (e1.sourceId === e2.sourceId || e1.targetId === e2.targetId) continue;
            const u2y = yById.get(e2.sourceId) ?? 0;
            const v2y = yById.get(e2.targetId) ?? 0;
            if ((u1y - u2y) * (v1y - v2y) < -1e-6) {
                crossings += 1;
            }
        }
    }
    return crossings;
}

/**
 * Evaluate a cubic Bézier curve `B(t)` at `t in [0, 1]`.
 */
export function evaluateCubicBezierPoint(
    cp: [number, number, number, number, number, number, number, number],
    t: number
): [number, number] {
    const u = clamp(t, 0, 1);
    const inv = 1 - u;
    const b0 = inv * inv * inv;
    const b1 = 3 * inv * inv * u;
    const b2 = 3 * inv * u * u;
    const b3 = u * u * u;
    return [
        b0 * cp[0] + b1 * cp[2] + b2 * cp[4] + b3 * cp[6],
        b0 * cp[1] + b1 * cp[3] + b2 * cp[5] + b3 * cp[7],
    ];
}

/**
 * Evaluate the unit tangent vector `(tx, ty)` of a cubic Bézier curve at `t in [0, 1]`.
 */
export function evaluateCubicBezierTangent(
    cp: [number, number, number, number, number, number, number, number],
    t: number
): [number, number] {
    const u = clamp(t, 0, 1);
    const inv = 1 - u;
    const dx =
        3 * inv * inv * (cp[2] - cp[0]) +
        6 * inv * u * (cp[4] - cp[2]) +
        3 * u * u * (cp[6] - cp[4]);
    const dy =
        3 * inv * inv * (cp[3] - cp[1]) +
        6 * inv * u * (cp[5] - cp[3]) +
        3 * u * u * (cp[7] - cp[5]);
    const len = Math.hypot(dx, dy);
    return len > 1e-6 ? [dx / len, dy / len] : [1, 0];
}

/**
 * Minimum screen-space distance from `(px, py)` to a sampled cubic Bézier edge.
 */
export function distancePointToBezierEdge(
    px: number,
    py: number,
    cp: [number, number, number, number, number, number, number, number],
    samples = 16
): { distance: number; t: number } {
    let bestDistSq = Infinity;
    let bestT = 0;
    let prev = evaluateCubicBezierPoint(cp, 0);
    for (let s = 1; s <= samples; s += 1) {
        const t = s / samples;
        const curr = evaluateCubicBezierPoint(cp, t);
        const vx = curr[0] - prev[0];
        const vy = curr[1] - prev[1];
        const lenSq = vx * vx + vy * vy;
        let proj = 0;
        if (lenSq > 1e-9) {
            proj = clamp(((px - prev[0]) * vx + (py - prev[1]) * vy) / lenSq, 0, 1);
        }
        const qx = prev[0] + proj * vx;
        const qy = prev[1] + proj * vy;
        const dSq = (px - qx) * (px - qx) + (py - qy) * (py - qy);
        if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestT = (s - 1 + proj) / samples;
        }
        prev = curr;
    }
    return { distance: Math.sqrt(bestDistSq), t: bestT };
}

function pointToSegmentVerticalPush(
    nx: number,
    ny: number,
    ax: number,
    ay: number,
    bx: number,
    by: number
): { dist: number; pushSign: number; t: number } | null {
    const minX = Math.min(ax, bx);
    const maxX = Math.max(ax, bx);
    if (nx <= minX + 4 || nx >= maxX - 4) return null;
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-6) return null;
    const t = clamp(((nx - ax) * dx + (ny - ay) * dy) / lenSq, 0.05, 0.95);
    const closestX = ax + t * dx;
    const closestY = ay + t * dy;
    const dist = Math.hypot(nx - closestX, ny - closestY);
    const lineYAtNx = ay + ((nx - ax) / dx) * dy;
    const pushSign = ny >= lineYAtNx ? 1 : -1;
    return { dist, pushSign, t };
}

/**
 * Build a stage-aligned, loop-free DAG of reasoning trajectories whose vertical layout
 * and subtle intra-stage offsets are initialized and anchored by the 2D state projection,
 * then relaxed via a deterministic force-directed + anti-crossing simulation.
 */
export function buildReasoningTrajectoryGraph(
    options: BuildReasoningGraphOptions
): ReasoningGraphLayoutResult {
    const {
        data = [],
        episodeIndices = [],
        actionData = [],
        actionSpaceSpec = null,
        predictedRewards = [],
        predictedUncertainties = [],
        differenceAnalysis = null,
        textTrajectories = null,
        userGeneratedTrajectories = [],
        currentPhase,
        width,
        height,
        semanticAnchorWeight: rawSemanticWeight = 0.55,
        chunkMergeSimilarityThreshold = 0.78,
    } = options;

    const safeW = Math.max(320, width);
    const safeH = Math.max(260, height);
    const semanticWeight = clamp(rawSemanticWeight, 0, 1);
    const readabilityWeight = 1 - semanticWeight;

    // Group global indices by episode
    const epToGlobalIndices = new Map<number, number[]>();
    const nPoints = Math.min(data.length, episodeIndices.length);
    for (let i = 0; i < nPoints; i += 1) {
        const pt = data[i];
        if (!Array.isArray(pt) || pt.length < 2) continue;
        const ep = Number(episodeIndices[i] ?? 0);
        if (!epToGlobalIndices.has(ep)) {
            epToGlobalIndices.set(ep, []);
        }
        epToGlobalIndices.get(ep)!.push(i);
    }

    const sortedEpisodes = Array.from(epToGlobalIndices.keys()).sort((a, b) => a - b);
    if (sortedEpisodes.length === 0) {
        return {
            nodes: [],
            nodeById: new Map(),
            edges: [],
            edgeById: new Map(),
            episodePaths: new Map(),
            userDemoPaths: new Map(),
            stageColumns: [],
            promptText: '',
            domainLabel: '',
            crossingCount: 0,
            maxStage: 0,
            totalEpisodes: 0,
        };
    }

    // Compute empirical 2D projection span for normalized fallback merge checks
    let minPx = Infinity;
    let maxPx = -Infinity;
    let minPy = Infinity;
    let maxPy = -Infinity;
    for (let i = 0; i < nPoints; i += 1) {
        const px = Number(data[i]?.[0]);
        const py = Number(data[i]?.[1]);
        if (Number.isFinite(px) && Number.isFinite(py)) {
            if (px < minPx) minPx = px;
            if (px > maxPx) maxPx = px;
            if (py < minPy) minPy = py;
            if (py > maxPy) maxPy = py;
        }
    }
    const projDiag = Math.max(1e-5, Math.hypot(maxPx - minPx, maxPy - minPy));

    // Discover prompt, domain, and available actions metadata if present
    let promptText = '';
    let domainLabel = '';
    let availableActionsMeta: Array<{ id: number; name: string; label: string }> | undefined;
    if (textTrajectories) {
        for (const ep of sortedEpisodes) {
            const meta = textTrajectories[String(ep)];
            if (meta) {
                if (!promptText && meta.prompt) promptText = meta.prompt;
                if (!domainLabel && meta.domain) domainLabel = meta.domain;
                if (!availableActionsMeta && Array.isArray(meta.available_actions) && meta.available_actions.length > 0) {
                    availableActionsMeta = meta.available_actions;
                }
            }
        }
    }

    const clustersByStage = new Map<number, MutableNodeCluster[]>();
    const episodeClusterSequence = new Map<number, MutableNodeCluster[]>();
    let maxStage = 0;

    const getOrCreateStageList = (stage: number): MutableNodeCluster[] => {
        if (!clustersByStage.has(stage)) {
            clustersByStage.set(stage, []);
        }
        return clustersByStage.get(stage)!;
    };

    // 1. Insert recorded policy episodes into stage-aligned DAG clusters
    for (const ep of sortedEpisodes) {
        const gIdxs = epToGlobalIndices.get(ep) || [];
        if (gIdxs.length === 0) continue;

        const textMeta = textTrajectories ? textTrajectories[String(ep)] : undefined;
        const textSteps = Array.isArray(textMeta?.steps) ? textMeta!.steps : null;

        // Per-episode coordinates (extrapolating final point only if a legacy un-restored `.npz`
        // auto-reset the final coordinate directly onto step 0)
        const epCoords: Array<[number, number]> = gIdxs.map((gi) => [
            Number(data[gi]?.[0] ?? 0),
            Number(data[gi]?.[1] ?? 0),
        ]);
        if (epCoords.length >= 3) {
            const first = epCoords[0];
            const prev = epCoords[epCoords.length - 2];
            const prev2 = epCoords[epCoords.length - 3];
            const last = epCoords[epCoords.length - 1];
            const distLastToFirst = Math.hypot(last[0] - first[0], last[1] - first[1]);
            const distPrevToFirst = Math.hypot(prev[0] - first[0], prev[1] - first[1]);
            if (distLastToFirst < 1e-4 * projDiag && distPrevToFirst > 0.04 * projDiag) {
                epCoords[epCoords.length - 1] = [
                    prev[0] + 0.75 * (prev[0] - prev2[0]),
                    prev[1] + 0.75 * (prev[1] - prev2[1]),
                ];
            }
        }

        const stepCount = textSteps ? Math.min(epCoords.length, Math.max(textSteps.length, epCoords.length)) : epCoords.length;
        const seq: MutableNodeCluster[] = [];

        for (let s = 0; s < stepCount; s += 1) {
            const gi = gIdxs[Math.min(s, gIdxs.length - 1)];
            const [px, py] = epCoords[Math.min(s, epCoords.length - 1)];
            const tStep = textSteps && s < textSteps.length ? textSteps[s] : null;
            const stage = s;
            if (stage > maxStage) maxStage = stage;

            const isRoot = stage === 0;
            let subActionIdx: number | null = null;
            let explicitLabel: string | null = null;
            let chunkText = '';
            let stageLabel = isRoot ? 'Initial Prompt' : `Stage ${stage}`;

            if (!isRoot) {
                if (tStep && typeof tStep.action === 'number' && Number.isFinite(tStep.action)) {
                    subActionIdx = Math.max(0, Math.round(tStep.action));
                } else {
                    const prevGi = gIdxs[Math.max(0, s - 1)];
                    const rawAct = prevGi < actionData.length ? actionData[prevGi] : null;
                    if (actionSpaceSpec && actionSpaceSpec.kind === 'discrete') {
                        subActionIdx = parseDiscreteActionIndex(rawAct, actionSpaceSpec);
                    } else if (rawAct !== null && rawAct !== undefined) {
                        const scalar = Array.isArray(rawAct) ? Number(rawAct[0]) : Number(rawAct);
                        subActionIdx = Number.isFinite(scalar) ? Math.max(0, Math.round(scalar)) : 0;
                    } else {
                        subActionIdx = 0;
                    }
                }
                explicitLabel = tStep?.strategy_label ?? null;
                chunkText = tStep?.new_chunk ?? '';
                if (tStep?.stage_label) {
                    stageLabel = tStep.stage_label;
                }
            } else if (tStep?.stage_label) {
                stageLabel = tStep.stage_label;
            }

            const normText = normalizeChunkText(chunkText);
            const tokens = tokenizeNormalizedText(normText);
            const stageClusters = getOrCreateStageList(stage);

            let matched: MutableNodeCluster | undefined;
            if (isRoot) {
                matched = stageClusters[0];
            } else {
                for (const cand of stageClusters) {
                    if (cand.isUserCustom) continue;
                    if (normText && cand.normText) {
                        if (cand.normText === normText) {
                            matched = cand;
                            break;
                        }
                        const meanCandX = cand.sumProjX / Math.max(1, cand.members.length);
                        const meanCandY = cand.sumProjY / Math.max(1, cand.members.length);
                        const normDist = Math.hypot(px - meanCandX, py - meanCandY) / projDiag;
                        const tokSim = computeTokenJaccardSimilarity(cand.tokens, tokens);
                        if (
                            cand.subActionIndex === subActionIdx &&
                            (tokSim >= chunkMergeSimilarityThreshold || (normDist <= 0.15 && tokSim >= 0.14))
                        ) {
                            matched = cand;
                            break;
                        }
                    } else if (!normText && !cand.normText) {
                        const meanCandX = cand.sumProjX / Math.max(1, cand.members.length);
                        const meanCandY = cand.sumProjY / Math.max(1, cand.members.length);
                        const normDist = Math.hypot(px - meanCandX, py - meanCandY) / projDiag;
                        if (cand.subActionIndex === subActionIdx && (textSteps === null || normDist <= 0.18)) {
                            matched = cand;
                            break;
                        }
                    }
                }
            }

            const divRec = differenceAnalysis?.byGlobalIndex.get(gi);
            const member: ReasoningGraphMemberState = {
                episodeIdx: ep,
                stepInEpisode: s,
                globalIndex: gi,
                projX: px,
                projY: py,
                reward: Number.isFinite(Number(predictedRewards[gi])) ? Number(predictedRewards[gi]) : 0,
                uncertainty: Number.isFinite(Number(predictedUncertainties[gi])) ? Number(predictedUncertainties[gi]) : 0,
                divergence: divRec ? divRec.combinedDivergence : 0,
            };

            if (!matched) {
                matched = {
                    id: isRoot ? 'stage_0_root' : `stage_${stage}_n${stageClusters.length}`,
                    stage,
                    stageLabels: new Map([[stageLabel, 1]]),
                    isRoot,
                    isUserCustom: false,
                    subActionIndex: subActionIdx,
                    explicitStrategyLabel: explicitLabel,
                    chunkText,
                    normText,
                    tokens,
                    episodesSet: new Set([ep]),
                    userTrajectoryIdsSet: new Set(),
                    episodeStepMap: new Map([[ep, { stepInEpisode: s, globalIndex: gi }]]),
                    userDemoStepMap: new Map(),
                    members: [member],
                    sumProjX: px,
                    sumProjY: py,
                };
                stageClusters.push(matched);
            } else {
                matched.stageLabels.set(stageLabel, (matched.stageLabels.get(stageLabel) ?? 0) + 1);
                if (!matched.chunkText && chunkText) {
                    matched.chunkText = chunkText;
                    matched.normText = normText;
                    matched.tokens = tokens;
                }
                if (!matched.explicitStrategyLabel && explicitLabel) {
                    matched.explicitStrategyLabel = explicitLabel;
                }
                matched.episodesSet.add(ep);
                if (!matched.episodeStepMap.has(ep)) {
                    matched.episodeStepMap.set(ep, { stepInEpisode: s, globalIndex: gi });
                }
                matched.members.push(member);
                matched.sumProjX += px;
                matched.sumProjY += py;
            }

            seq.push(matched);
        }

        episodeClusterSequence.set(ep, seq);
    }

    // 2. Also thread active-phase user-generated text demos into the DAG!
    const userDemoClusterSequence = new Map<string, { trajectory: UserDemoTrajectory; clusters: MutableNodeCluster[] }>();
    const relevantDemos = (userGeneratedTrajectories || []).filter(
        (ut) => currentPhase === undefined || ut.phase === undefined || ut.phase === currentPhase
    );
    for (const demo of relevantDemos) {
        const demoTextSteps: CompactTextTrajectoryStep[] | null = Array.isArray(demo.metadata?.textTrajectory?.steps)
            ? demo.metadata.textTrajectory.steps
            : null;
        const projPts = Array.isArray(demo.projection) ? demo.projection : [];
        const totalDemoSteps = demoTextSteps ? demoTextSteps.length : projPts.length;
        if (totalDemoSteps < 2) continue;

        const seq: MutableNodeCluster[] = [];
        for (let s = 0; s < totalDemoSteps; s += 1) {
            const stage = s;
            if (stage > maxStage) maxStage = stage;
            const isRoot = stage === 0;
            const dStep = demoTextSteps && s < demoTextSteps.length ? demoTextSteps[s] : null;
            const pt = projPts.length > 0 ? projPts[Math.min(s, projPts.length - 1)] : null;
            const px = pt && Number.isFinite(Number(pt[0])) ? Number(pt[0]) : (minPx + maxPx) * 0.5;
            const py = pt && Number.isFinite(Number(pt[1])) ? Number(pt[1]) : (minPy + maxPy) * 0.5;

            const subActionIdx =
                !isRoot && dStep && typeof dStep.action === 'number' ? Math.max(0, Math.round(dStep.action)) : isRoot ? null : 0;
            const chunkText = dStep?.new_chunk ?? '';
            const normText = normalizeChunkText(chunkText);
            const tokens = tokenizeNormalizedText(normText);
            const stageLabel = dStep?.stage_label ?? (isRoot ? 'Initial Prompt' : `Stage ${stage}`);
            const stageClusters = getOrCreateStageList(stage);

            let matched: MutableNodeCluster | undefined;
            if (isRoot) {
                matched = stageClusters[0];
            } else if (normText) {
                matched = stageClusters.find(
                    (cand) =>
                        cand.normText === normText ||
                        (cand.subActionIndex === subActionIdx &&
                            computeTokenJaccardSimilarity(cand.tokens, tokens) >= chunkMergeSimilarityThreshold)
                );
            }

            const demoMember: ReasoningGraphMemberState = {
                episodeIdx: -1,
                stepInEpisode: s,
                globalIndex: -1,
                projX: px,
                projY: py,
                reward: Number(demo.rewards?.[s] ?? 0) || 0,
                uncertainty: 0,
                divergence: 0,
                isUserDemo: true,
                userTrajectoryId: demo.id,
            };

            if (!matched) {
                matched = {
                    id: isRoot ? 'stage_0_root' : `stage_${stage}_demo_${stageClusters.length}`,
                    stage,
                    stageLabels: new Map([[stageLabel, 1]]),
                    isRoot,
                    isUserCustom: !isRoot,
                    subActionIndex: subActionIdx,
                    explicitStrategyLabel: dStep?.strategy_label ?? 'Custom Demo Chunk',
                    chunkText,
                    normText,
                    tokens,
                    episodesSet: new Set(),
                    userTrajectoryIdsSet: new Set([demo.id]),
                    episodeStepMap: new Map(),
                    userDemoStepMap: new Map([[demo.id, s]]),
                    members: [demoMember],
                    sumProjX: px,
                    sumProjY: py,
                };
                stageClusters.push(matched);
            } else {
                matched.userTrajectoryIdsSet.add(demo.id);
                matched.userDemoStepMap.set(demo.id, s);
                matched.members.push(demoMember);
            }
            seq.push(matched);
        }
        userDemoClusterSequence.set(demo.id, { trajectory: demo, clusters: seq });
    }

    // 3. Materialize nodes & raw edges
    const allClusters: MutableNodeCluster[] = [];
    for (let s = 0; s <= maxStage; s += 1) {
        const list = clustersByStage.get(s) || [];
        for (const c of list) allClusters.push(c);
    }

    const pickDominantLabel = (counts: Map<string, number>, fallback: string): string => {
        let best = fallback;
        let bestCnt = -1;
        for (const [lbl, cnt] of counts.entries()) {
            if (cnt > bestCnt) {
                best = lbl;
                bestCnt = cnt;
            }
        }
        return best;
    };

    const nodes: ReasoningGraphNode[] = allClusters.map((c) => {
        const mCount = Math.max(1, c.members.length);
        const meanProjX = c.sumProjX / mCount;
        const meanProjY = c.sumProjY / mCount;
        const subMeta = resolveSubActionMeta(
            c.subActionIndex,
            actionSpaceSpec,
            c.explicitStrategyLabel,
            availableActionsMeta
        );
        const epList = Array.from(c.episodesSet).sort((a, b) => a - b);
        const demoIds = Array.from(c.userTrajectoryIdsSet);
        const totalRollouts = Math.max(1, epList.length + demoIds.length);
        const meanReward = c.members.reduce((acc, m) => acc + m.reward, 0) / mCount;
        const meanUncertainty = c.members.reduce((acc, m) => acc + m.uncertainty, 0) / mCount;
        const maxDivergence = c.members.reduce((acc, m) => Math.max(acc, m.divergence), 0);

        return {
            id: c.id,
            stage: c.stage,
            stageLabel: pickDominantLabel(c.stageLabels, c.isRoot ? 'Initial Prompt' : `Stage ${c.stage}`),
            isRoot: c.isRoot,
            isTerminal: c.stage === maxStage,
            isUserCustom: c.isUserCustom,
            subActionIndex: subMeta.index,
            subActionLabel: subMeta.label,
            subActionColor: c.isUserCustom ? '#FF6B35' : subMeta.color,
            subActionShape: subMeta.shape,
            chunkText: c.chunkText,
            snippet: formatSnippet(c.chunkText, 42),
            episodes: epList,
            userTrajectoryIds: demoIds,
            episodeStepMap: c.episodeStepMap,
            userDemoStepMap: c.userDemoStepMap,
            members: c.members,
            episodeCount: totalRollouts,
            meanProjX,
            meanProjY,
            semanticCoord: 0,
            flowCoord: 0,
            meanReward,
            meanUncertainty,
            maxDivergence,
            outDegree: 0,
            inDegree: 0,
            x: 0,
            y: 0,
            targetX: 0,
            targetY: 0,
            radius: c.isRoot ? 15 : clamp(11.5 + 1.45 * Math.sqrt(totalRollouts), 12.5, 19.5),
        };
    });

    const nodeById = new Map<string, ReasoningGraphNode>();
    for (const n of nodes) nodeById.set(n.id, n);

    // Aggregate directed edges across episodes & user demos
    interface RawEdgeAccum {
        id: string;
        sourceId: string;
        targetId: string;
        episodes: Set<number>;
        userTrajectoryIds: Set<string>;
        rewards: number[];
        uncertainties: number[];
    }
    const rawEdgeMap = new Map<string, RawEdgeAccum>();

    for (const [ep, seq] of episodeClusterSequence.entries()) {
        for (let i = 0; i < seq.length - 1; i += 1) {
            const u = seq[i];
            const v = seq[i + 1];
            const eid = `${u.id}->${v.id}`;
            let acc = rawEdgeMap.get(eid);
            if (!acc) {
                acc = {
                    id: eid,
                    sourceId: u.id,
                    targetId: v.id,
                    episodes: new Set(),
                    userTrajectoryIds: new Set(),
                    rewards: [],
                    uncertainties: [],
                };
                rawEdgeMap.set(eid, acc);
            }
            acc.episodes.add(ep);
            const targetStepInfo = v.episodeStepMap.get(ep);
            if (targetStepInfo) {
                const gi = targetStepInfo.globalIndex;
                acc.rewards.push(Number(predictedRewards[gi] ?? 0) || 0);
                acc.uncertainties.push(Number(predictedUncertainties[gi] ?? 0) || 0);
            }
        }
    }

    for (const [demoId, entry] of userDemoClusterSequence.entries()) {
        const seq = entry.clusters;
        for (let i = 0; i < seq.length - 1; i += 1) {
            const u = seq[i];
            const v = seq[i + 1];
            const eid = `${u.id}->${v.id}`;
            let acc = rawEdgeMap.get(eid);
            if (!acc) {
                acc = {
                    id: eid,
                    sourceId: u.id,
                    targetId: v.id,
                    episodes: new Set(),
                    userTrajectoryIds: new Set(),
                    rewards: [],
                    uncertainties: [],
                };
                rawEdgeMap.set(eid, acc);
            }
            acc.userTrajectoryIds.add(demoId);
        }
    }

    for (const acc of rawEdgeMap.values()) {
        const src = nodeById.get(acc.sourceId);
        const dst = nodeById.get(acc.targetId);
        if (src && dst) {
            src.outDegree += 1;
            dst.inDegree += 1;
        }
    }

    // 4. Extract canonical flow & orthogonal semantic similarity axes from 2D projections
    const rootNodes = nodes.filter((n) => n.stage === 0);
    const lateNodes = nodes.filter((n) => n.stage >= Math.max(1, maxStage - 1));
    const meanCoord = (arr: ReasoningGraphNode[]): [number, number] => {
        if (arr.length === 0) return [0, 0];
        let sx = 0;
        let sy = 0;
        let wSum = 0;
        for (const n of arr) {
            const w = Math.max(1, n.episodeCount);
            sx += n.meanProjX * w;
            sy += n.meanProjY * w;
            wSum += w;
        }
        return [sx / wSum, sy / wSum];
    };

    const [startMx, startMy] = meanCoord(rootNodes);
    const [endMx, endMy] = meanCoord(lateNodes);
    let flowUx = endMx - startMx;
    let flowUy = endMy - startMy;
    const flowNorm = Math.hypot(flowUx, flowUy);
    if (flowNorm > 1e-5) {
        flowUx /= flowNorm;
        flowUy /= flowNorm;
    } else {
        flowUx = 1;
        flowUy = 0;
    }

    // Orthogonal semantic axis `e_sem = (-flowUy, flowUx)`
    let semUx = -flowUy;
    let semUy = flowUx;

    const rawSemVals = nodes.map((n) => (n.meanProjX - startMx) * semUx + (n.meanProjY - startMy) * semUy);
    const rawFlowVals = nodes.map((n) => (n.meanProjX - startMx) * flowUx + (n.meanProjY - startMy) * flowUy);

    // Orient semantic axis consistently so sub-action 0/1 (analytical/concise) or higher reward sits upward (`semanticCoord > 0`)
    let orientScore = 0;
    nodes.forEach((n, idx) => {
        if (n.isRoot) return;
        const stratSign =
            n.subActionIndex === 0 ? 1.0 : n.subActionIndex === 1 ? 0.6 : n.subActionIndex === 2 ? -0.4 : -1.0;
        orientScore += rawSemVals[idx] * stratSign * n.episodeCount;
    });
    if (orientScore < -1e-6) {
        semUx = -semUx;
        semUy = -semUy;
        for (let i = 0; i < rawSemVals.length; i += 1) {
            rawSemVals[i] = -rawSemVals[i];
        }
    }

    const nonRootSem = rawSemVals.filter((_, i) => !nodes[i].isRoot);
    const semMin = nonRootSem.length > 0 ? Math.min(...nonRootSem) : -1;
    const semMax = nonRootSem.length > 0 ? Math.max(...nonRootSem) : 1;
    const semSpan = Math.max(1e-5, semMax - semMin);

    const flowMin = rawFlowVals.length > 0 ? Math.min(...rawFlowVals) : 0;
    const flowMax = rawFlowVals.length > 0 ? Math.max(...rawFlowVals) : 1;
    const flowSpan = Math.max(1e-5, flowMax - flowMin);

    nodes.forEach((n, idx) => {
        n.semanticCoord = n.isRoot ? 0 : clamp(((rawSemVals[idx] - semMin) / semSpan) * 2 - 1, -1, 1);
        n.flowCoord = clamp(((rawFlowVals[idx] - flowMin) / flowSpan) * 2 - 1, -1, 1);
    });

    // 5. Viewport geometry & projection-anchored target coordinates
    // Leave generous top clearance for RLHF-Blender's floating Prompt tabs / Ep tiles / Query bar
    // and bottom clearance for the Glyph & VSUP legends.
    const topMargin = clamp(safeH * 0.21, 108, 152);
    const bottomMargin = clamp(safeH * 0.14, 68, 112);
    const leftMargin = clamp(safeW * 0.08, 56, 96);
    const rightMargin = clamp(safeW * 0.08, 56, 96);

    const usableW = Math.max(180, safeW - leftMargin - rightMargin);
    const usableH = Math.max(120, safeH - topMargin - bottomMargin);
    const centerY = topMargin + usableH * 0.5;
    const stageDenom = Math.max(1, maxStage);
    const stageGapPx = usableW / stageDenom;

    const nodesByStage = new Map<number, ReasoningGraphNode[]>();
    for (let s = 0; s <= maxStage; s += 1) {
        nodesByStage.set(
            s,
            nodes.filter((n) => n.stage === s)
        );
    }

    // Compute per-stage local flow normalization so intra-stage X offsets reflect 2D projection differences
    for (let s = 0; s <= maxStage; s += 1) {
        const sNodes = nodesByStage.get(s) || [];
        const baseStageX = leftMargin + (s / stageDenom) * usableW;
        if (s === 0 || sNodes.length <= 1) {
            for (const n of sNodes) {
                n.targetX = baseStageX;
            }
        } else {
            const fVals = sNodes.map((n) => n.flowCoord);
            const fMean = fVals.reduce((a, b) => a + b, 0) / fVals.length;
            const fMaxDev = Math.max(1e-4, ...fVals.map((v) => Math.abs(v - fMean)));
            const maxJitterX = stageGapPx * 0.22 * semanticWeight;
            for (const n of sNodes) {
                const normLocalFlow = clamp((n.flowCoord - fMean) / fMaxDev, -1, 1);
                n.targetX = baseStageX + normLocalFlow * maxJitterX;
            }
        }

        for (const n of sNodes) {
            // Higher `semanticCoord` maps higher on screen (smaller SVG `y`)
            n.targetY = n.isRoot
                ? centerY
                : centerY - n.semanticCoord * (usableH * 0.43);
            n.x = n.targetX;
            n.y = n.targetY;
        }
    }

    // Center root `targetY` gently toward weighted stage-1 children
    const stage1Nodes = nodesByStage.get(1) || [];
    if (stage1Nodes.length > 0 && rootNodes.length > 0) {
        let wy = 0;
        let wSum = 0;
        for (const c of stage1Nodes) {
            wy += c.targetY * c.episodeCount;
            wSum += c.episodeCount;
        }
        const stage1MeanY = wy / Math.max(1, wSum);
        for (const r of rootNodes) {
            r.targetY = 0.5 * centerY + 0.5 * stage1MeanY;
            r.y = r.targetY;
        }
    }

    // Adjacency lists for barycentric & force passes
    const outgoingByNode = new Map<string, Array<{ targetId: string; weight: number }>>();
    const incomingByNode = new Map<string, Array<{ sourceId: string; weight: number }>>();
    const edgesBySourceStage = new Map<number, Array<{ sourceId: string; targetId: string; weight: number }>>();

    for (const acc of rawEdgeMap.values()) {
        const w = Math.max(1, acc.episodes.size + acc.userTrajectoryIds.size);
        if (!outgoingByNode.has(acc.sourceId)) outgoingByNode.set(acc.sourceId, []);
        outgoingByNode.get(acc.sourceId)!.push({ targetId: acc.targetId, weight: w });

        if (!incomingByNode.has(acc.targetId)) incomingByNode.set(acc.targetId, []);
        incomingByNode.get(acc.targetId)!.push({ sourceId: acc.sourceId, weight: w });

        const sStage = nodeById.get(acc.sourceId)?.stage ?? 0;
        if (!edgesBySourceStage.has(sStage)) edgesBySourceStage.set(sStage, []);
        edgesBySourceStage.get(sStage)!.push({
            sourceId: acc.sourceId,
            targetId: acc.targetId,
            weight: w,
        });
    }

    // 6. Projection-regularized barycentric + crossing-swap seed initialization
    for (let sweep = 0; sweep < 3; sweep += 1) {
        for (let s = 1; s <= maxStage; s += 1) {
            const sNodes = nodesByStage.get(s) || [];
            for (const n of sNodes) {
                const inc = incomingByNode.get(n.id) || [];
                const out = outgoingByNode.get(n.id) || [];
                let sumY = 0;
                let sumW = 0;
                for (const e of inc) {
                    const parent = nodeById.get(e.sourceId);
                    if (parent) {
                        sumY += parent.y * e.weight;
                        sumW += e.weight;
                    }
                }
                for (const e of out) {
                    const child = nodeById.get(e.targetId);
                    if (child) {
                        sumY += child.y * e.weight * 0.65;
                        sumW += e.weight * 0.65;
                    }
                }
                if (sumW > 0) {
                    const baryY = sumY / sumW;
                    const blendBary = 0.25 + 0.42 * readabilityWeight;
                    n.y = (1 - blendBary) * n.targetY + blendBary * baryY;
                }
            }

            // Initial minimum spacing spread within stage `s` while preserving current order
            sNodes.sort((a, b) => a.y - b.y || (a.subActionIndex ?? 0) - (b.subActionIndex ?? 0));
            const desiredGap = Math.min(68, usableH / Math.max(1.4, sNodes.length));
            for (let idx = 1; idx < sNodes.length; idx += 1) {
                if (sNodes[idx].y - sNodes[idx - 1].y < desiredGap * 0.75) {
                    sNodes[idx].y = sNodes[idx - 1].y + desiredGap * 0.75;
                }
            }

            // Pairwise swap test: untangle crossings whenever crossing-reduction benefit outweighs semantic anchor displacement
            if (sNodes.length >= 2) {
                const prevEdges = edgesBySourceStage.get(s - 1) || [];
                const nextEdges = edgesBySourceStage.get(s) || [];
                const crossingPenalty = 1.15 + 1.35 * readabilityWeight;

                for (let aIdx = 0; aIdx < sNodes.length - 1; aIdx += 1) {
                    for (let bIdx = aIdx + 1; bIdx < sNodes.length; bIdx += 1) {
                        const a = sNodes[aIdx];
                        const b = sNodes[bIdx];

                        const yMap = new Map<string, number>();
                        for (const node of nodes) yMap.set(node.id, node.y);
                        const beforeCross =
                            countStageTransitionCrossings(prevEdges, yMap) +
                            countStageTransitionCrossings(nextEdges, yMap);
                        if (beforeCross === 0) break;

                        yMap.set(a.id, b.y);
                        yMap.set(b.id, a.y);
                        const afterCross =
                            countStageTransitionCrossings(prevEdges, yMap) +
                            countStageTransitionCrossings(nextEdges, yMap);

                        if (afterCross < beforeCross) {
                            const semBefore =
                                (Math.abs(a.y - a.targetY) + Math.abs(b.y - b.targetY)) / usableH;
                            const semAfter =
                                (Math.abs(b.y - a.targetY) + Math.abs(a.y - b.targetY)) / usableH;
                            const deltaCost =
                                crossingPenalty * (afterCross - beforeCross) +
                                semanticWeight * 1.1 * (semAfter - semBefore);

                            if (deltaCost < 0) {
                                const tmpY = a.y;
                                a.y = b.y;
                                b.y = tmpY;
                                sNodes[aIdx] = b;
                                sNodes[bIdx] = a;
                            }
                        }
                    }
                }
            }
        }
    }

    // 7. Deterministic Force-Directed Relaxation (balances projection anchor, link smoothness, collision, & anti-crossing)
    const vx = new Float64Array(nodes.length);
    const vy = new Float64Array(nodes.length);
    const nodeIndexById = new Map<string, number>();
    nodes.forEach((n, idx) => nodeIndexById.set(n.id, idx));

    const totalTicks = 150;
    const damping = 0.76;

    for (let tick = 0; tick < totalTicks; tick += 1) {
        const alpha = Math.pow(1 - tick / totalTicks, 1.15);
        const fx = new Float64Array(nodes.length);
        const fy = new Float64Array(nodes.length);

        // (a) Soft springs toward 2D projection targets
        const kProjX = 0.22;
        const kProjY = 0.08 + 0.28 * semanticWeight;
        for (let i = 0; i < nodes.length; i += 1) {
            const n = nodes[i];
            fx[i] += (n.targetX - n.x) * kProjX;
            fy[i] += (n.targetY - n.y) * (n.isRoot ? 0.16 : kProjY);
        }

        // (b) Connected DAG link vertical straightening springs
        const kLinkY = 0.035 + 0.055 * readabilityWeight;
        for (const acc of rawEdgeMap.values()) {
            const ui = nodeIndexById.get(acc.sourceId);
            const vi = nodeIndexById.get(acc.targetId);
            if (ui === undefined || vi === undefined) continue;
            const u = nodes[ui];
            const v = nodes[vi];
            const weight = Math.sqrt(Math.max(1, acc.episodes.size + acc.userTrajectoryIds.size));
            const dy = v.y - u.y;
            if (!u.isRoot) {
                fy[ui] += dy * kLinkY * weight * 0.45;
            }
            fy[vi] -= dy * kLinkY * weight * 0.55;
        }

        // (c) Intra-stage collision + general 2D node repulsion
        for (let s = 0; s <= maxStage; s += 1) {
            const sNodes = nodesByStage.get(s) || [];
            if (sNodes.length < 2) continue;
            const minStageDist = clamp(usableH / (sNodes.length + 0.65), 42, 78);
            for (let aIdx = 0; aIdx < sNodes.length; aIdx += 1) {
                for (let bIdx = aIdx + 1; bIdx < sNodes.length; bIdx += 1) {
                    const na = sNodes[aIdx];
                    const nb = sNodes[bIdx];
                    const ia = nodeIndexById.get(na.id)!;
                    const ib = nodeIndexById.get(nb.id)!;
                    const dy = nb.y - na.y;
                    const absDy = Math.abs(dy);
                    const req = minStageDist + (na.radius + nb.radius) * 0.4;
                    if (absDy < req) {
                        const dir =
                            absDy > 1e-3
                                ? Math.sign(dy)
                                : na.targetY <= nb.targetY
                                    ? 1
                                    : -1;
                        const push = (req - absDy) * 0.34;
                        fy[ia] -= dir * push;
                        fy[ib] += dir * push;
                    }
                }
            }
        }

        // General 2D pairwise repulsion across neighboring stages
        for (let i = 0; i < nodes.length; i += 1) {
            for (let j = i + 1; j < nodes.length; j += 1) {
                if (nodes[i].stage === nodes[j].stage) continue;
                const dx = nodes[j].x - nodes[i].x;
                const dy = nodes[j].y - nodes[i].y;
                const distSq = dx * dx + dy * dy;
                const minDist = nodes[i].radius + nodes[j].radius + 28;
                if (distSq < minDist * minDist && distSq > 1e-4) {
                    const dist = Math.sqrt(distSq);
                    const rep = ((minDist - dist) / dist) * 0.22;
                    fx[i] -= dx * rep * 0.25;
                    fy[i] -= dy * rep;
                    fx[j] += dx * rep * 0.25;
                    fy[j] += dy * rep;
                }
            }
        }

        // (d) Explicit edge-uncrossing torque & node-edge clearance force
        const kUncross = (2.4 + 4.8 * readabilityWeight) * alpha;
        for (const stageEdges of edgesBySourceStage.values()) {
            for (let i = 0; i < stageEdges.length; i += 1) {
                const e1 = stageEdges[i];
                const u1i = nodeIndexById.get(e1.sourceId)!;
                const v1i = nodeIndexById.get(e1.targetId)!;
                for (let j = i + 1; j < stageEdges.length; j += 1) {
                    const e2 = stageEdges[j];
                    if (e1.sourceId === e2.sourceId || e1.targetId === e2.targetId) continue;
                    const u2i = nodeIndexById.get(e2.sourceId)!;
                    const v2i = nodeIndexById.get(e2.targetId)!;
                    const du = nodes[u1i].y - nodes[u2i].y;
                    const dv = nodes[v1i].y - nodes[v2i].y;
                    if (du * dv < 0) {
                        // Uncross whichever side has closer nodes so minimal distortion is introduced
                        if (Math.abs(dv) <= Math.abs(du)) {
                            const targetSign = Math.sign(du) || 1;
                            fy[v1i] += targetSign * kUncross;
                            fy[v2i] -= targetSign * kUncross;
                        } else if (!nodes[u1i].isRoot && !nodes[u2i].isRoot) {
                            const targetSign = Math.sign(dv) || 1;
                            fy[u1i] += targetSign * kUncross;
                            fy[u2i] -= targetSign * kUncross;
                        }
                    }
                }
            }
        }

        // Push non-incident nodes away from passing edges (prevents edge-over-node occlusion)
        for (const acc of rawEdgeMap.values()) {
            const u = nodeById.get(acc.sourceId);
            const v = nodeById.get(acc.targetId);
            if (!u || !v) continue;
            for (let wi = 0; wi < nodes.length; wi += 1) {
                const w = nodes[wi];
                if (w.id === u.id || w.id === v.id) continue;
                const hit = pointToSegmentVerticalPush(w.x, w.y, u.x, u.y, v.x, v.y);
                const clearance = w.radius + 16;
                if (hit && hit.dist < clearance) {
                    const mag = (clearance - hit.dist) * 0.28;
                    fy[wi] += hit.pushSign * mag;
                }
            }
        }

        // Integrate velocities & enforce monotone stage corridors + viewport bounds
        const maxCorridorHalf = stageGapPx * 0.26;
        for (let i = 0; i < nodes.length; i += 1) {
            const n = nodes[i];
            vx[i] = (vx[i] + fx[i] * alpha) * damping;
            vy[i] = (vy[i] + fy[i] * alpha) * damping;

            const baseStageX = leftMargin + (n.stage / stageDenom) * usableW;
            if (n.isRoot) {
                n.x = baseStageX;
            } else {
                n.x = clamp(
                    n.x + vx[i],
                    baseStageX - maxCorridorHalf,
                    baseStageX + maxCorridorHalf
                );
            }
            n.y = clamp(n.y + vy[i], topMargin + n.radius, safeH - bottomMargin - n.radius);
        }
    }

    // Post-simulation crossing-vs-semantic swap check + deterministic non-overlap polish pass
    const postCrossingPenalty = 1.15 + 1.35 * readabilityWeight;
    for (let pass = 0; pass < 2; pass += 1) {
        for (let s = 1; s <= maxStage; s += 1) {
            const sNodes = nodesByStage.get(s) || [];
            if (sNodes.length < 2) continue;
            const prevEdges = edgesBySourceStage.get(s - 1) || [];
            const nextEdges = edgesBySourceStage.get(s) || [];
            for (let aIdx = 0; aIdx < sNodes.length - 1; aIdx += 1) {
                for (let bIdx = aIdx + 1; bIdx < sNodes.length; bIdx += 1) {
                    const a = sNodes[aIdx];
                    const b = sNodes[bIdx];
                    const yMap = new Map<string, number>();
                    for (const node of nodes) yMap.set(node.id, node.y);
                    const beforeCross =
                        countStageTransitionCrossings(prevEdges, yMap) +
                        countStageTransitionCrossings(nextEdges, yMap);
                    if (beforeCross === 0) break;

                    yMap.set(a.id, b.y);
                    yMap.set(b.id, a.y);
                    const afterCross =
                        countStageTransitionCrossings(prevEdges, yMap) +
                        countStageTransitionCrossings(nextEdges, yMap);
                    if (afterCross < beforeCross) {
                        const semBefore =
                            (Math.abs(a.y - a.targetY) + Math.abs(b.y - b.targetY)) / usableH;
                        const semAfter =
                            (Math.abs(b.y - a.targetY) + Math.abs(a.y - b.targetY)) / usableH;
                        const deltaCost =
                            postCrossingPenalty * (afterCross - beforeCross) +
                            semanticWeight * 1.1 * (semAfter - semBefore);
                        if (deltaCost < 0) {
                            const tmpY = a.y;
                            a.y = b.y;
                            b.y = tmpY;
                        }
                    }
                }
            }
        }
    }

    for (let s = 0; s <= maxStage; s += 1) {
        const sNodes = (nodesByStage.get(s) || []).slice().sort((a, b) => a.y - b.y);
        if (sNodes.length < 2) continue;
        const minGap = clamp(usableH / (sNodes.length + 0.8), 38, 62);
        for (let idx = 1; idx < sNodes.length; idx += 1) {
            const prev = sNodes[idx - 1];
            const curr = sNodes[idx];
            if (curr.y - prev.y < minGap) {
                const mid = 0.5 * (prev.y + curr.y);
                prev.y = clamp(mid - 0.5 * minGap, topMargin + prev.radius, safeH - bottomMargin - prev.radius);
                curr.y = clamp(prev.y + minGap, topMargin + curr.radius, safeH - bottomMargin - curr.radius);
            }
        }
    }

    // 8. Build ordered port-offset cubic Bézier edges (eliminates tangent crossings at node rims!)
    const outPorts = new Map<string, Map<string, number>>();
    const inPorts = new Map<string, Map<string, number>>();

    for (const n of nodes) {
        const outs = (outgoingByNode.get(n.id) || [])
            .slice()
            .sort((a, b) => (nodeById.get(a.targetId)?.y ?? 0) - (nodeById.get(b.targetId)?.y ?? 0));
        const portMapOut = new Map<string, number>();
        outs.forEach((entry, idx) => {
            const offset = outs.length > 1 ? (idx - (outs.length - 1) * 0.5) * 3.4 : 0;
            portMapOut.set(entry.targetId, clamp(offset, -n.radius * 0.55, n.radius * 0.55));
        });
        outPorts.set(n.id, portMapOut);

        const ins = (incomingByNode.get(n.id) || [])
            .slice()
            .sort((a, b) => (nodeById.get(a.sourceId)?.y ?? 0) - (nodeById.get(b.sourceId)?.y ?? 0));
        const portMapIn = new Map<string, number>();
        ins.forEach((entry, idx) => {
            const offset = ins.length > 1 ? (idx - (ins.length - 1) * 0.5) * 3.4 : 0;
            portMapIn.set(entry.sourceId, clamp(offset, -n.radius * 0.55, n.radius * 0.55));
        });
        inPorts.set(n.id, portMapIn);
    }

    const edges: ReasoningGraphEdge[] = [];
    const edgeById = new Map<string, ReasoningGraphEdge>();

    for (const acc of rawEdgeMap.values()) {
        const src = nodeById.get(acc.sourceId);
        const dst = nodeById.get(acc.targetId);
        if (!src || !dst) continue;

        const yOff0 = outPorts.get(src.id)?.get(dst.id) ?? 0;
        const yOff1 = inPorts.get(dst.id)?.get(src.id) ?? 0;

        const x0 = src.x + src.radius * 0.78;
        const y0 = src.y + yOff0;
        const x1 = dst.x - dst.radius * 0.78;
        const y1 = dst.y + yOff1;
        const dx = Math.max(24, x1 - x0);
        const cx0 = x0 + dx * 0.44;
        const cy0 = y0;
        const cx1 = x1 - dx * 0.44;
        const cy1 = y1;

        const cp: [number, number, number, number, number, number, number, number] = [
            x0,
            y0,
            cx0,
            cy0,
            cx1,
            cy1,
            x1,
            y1,
        ];
        const pathD = `M ${x0.toFixed(1)} ${y0.toFixed(1)} C ${cx0.toFixed(1)} ${cy0.toFixed(
            1
        )}, ${cx1.toFixed(1)} ${cy1.toFixed(1)}, ${x1.toFixed(1)} ${y1.toFixed(1)}`;

        const epList = Array.from(acc.episodes).sort((a, b) => a - b);
        const demoList = Array.from(acc.userTrajectoryIds);
        const rMean =
            acc.rewards.length > 0
                ? acc.rewards.reduce((a, b) => a + b, 0) / acc.rewards.length
                : dst.meanReward;
        const uMean =
            acc.uncertainties.length > 0
                ? acc.uncertainties.reduce((a, b) => a + b, 0) / acc.uncertainties.length
                : dst.meanUncertainty;

        const edgeObj: ReasoningGraphEdge = {
            id: acc.id,
            sourceId: src.id,
            targetId: dst.id,
            sourceStage: src.stage,
            targetStage: dst.stage,
            subActionIndex: dst.subActionIndex,
            subActionColor: dst.subActionColor,
            episodes: epList,
            userTrajectoryIds: demoList,
            episodeCount: Math.max(1, epList.length + demoList.length),
            meanReward: rMean,
            meanUncertainty: uMean,
            pathD,
            controlPoints: cp,
        };
        edges.push(edgeObj);
        edgeById.set(edgeObj.id, edgeObj);
    }

    // Count final geometric crossings across stage transitions
    const finalYMap = new Map<string, number>();
    for (const n of nodes) finalYMap.set(n.id, n.y);
    let totalCrossings = 0;
    for (const stageEdges of edgesBySourceStage.values()) {
        totalCrossings += countStageTransitionCrossings(stageEdges, finalYMap);
    }

    // 9. Build per-episode & per-user-demo path lookups for instant hover/selection & 2s wavefront animation
    const episodePaths = new Map<number, ReasoningEpisodePath>();
    for (const [ep, seq] of episodeClusterSequence.entries()) {
        const nodeIds: string[] = [];
        const edgeIds: string[] = [];
        const steps: ReasoningEpisodePath['steps'] = [];

        seq.forEach((c, idx) => {
            const node = nodeById.get(c.id)!;
            nodeIds.push(node.id);
            const stepMeta = node.episodeStepMap.get(ep) ?? { stepInEpisode: idx, globalIndex: 0 };
            steps.push({
                stepInEpisode: stepMeta.stepInEpisode,
                globalIndex: stepMeta.globalIndex,
                nodeId: node.id,
                x: node.x,
                y: node.y,
            });
            if (idx < seq.length - 1) {
                edgeIds.push(`${c.id}->${seq[idx + 1].id}`);
            }
        });
        episodePaths.set(ep, { episodeIdx: ep, nodeIds, edgeIds, steps });
    }

    const userDemoPaths = new Map<string, ReasoningUserDemoPath>();
    for (const [demoId, entry] of userDemoClusterSequence.entries()) {
        const nodeIds: string[] = [];
        const edgeIds: string[] = [];
        const steps: ReasoningUserDemoPath['steps'] = [];
        entry.clusters.forEach((c, idx) => {
            const node = nodeById.get(c.id)!;
            nodeIds.push(node.id);
            steps.push({
                pointIndex: idx,
                nodeId: node.id,
                x: node.x,
                y: node.y,
            });
            if (idx < entry.clusters.length - 1) {
                edgeIds.push(`${c.id}->${entry.clusters[idx + 1].id}`);
            }
        });
        userDemoPaths.set(demoId, {
            trajectoryId: demoId,
            trajectory: entry.trajectory,
            nodeIds,
            edgeIds,
            steps,
        });
    }

    // Stage column headers
    const stageColumns: ReasoningStageColumn[] = [];
    for (let s = 0; s <= maxStage; s += 1) {
        const sNodes = nodesByStage.get(s) || [];
        const labelCounts = new Map<string, number>();
        let sumX = 0;
        let sumW = 0;
        for (const n of sNodes) {
            labelCounts.set(n.stageLabel, (labelCounts.get(n.stageLabel) ?? 0) + n.episodeCount);
            sumX += n.x * n.episodeCount;
            sumW += n.episodeCount;
        }
        const defaultLbl = s === 0 ? 'Prompt' : `Stage ${s}`;
        stageColumns.push({
            stage: s,
            label: pickDominantLabel(labelCounts, defaultLbl),
            xCenter: sumW > 0 ? sumX / sumW : leftMargin + (s / stageDenom) * usableW,
        });
    }

    return {
        nodes,
        nodeById,
        edges,
        edgeById,
        episodePaths,
        userDemoPaths,
        stageColumns,
        promptText,
        domainLabel,
        crossingCount: totalCrossings,
        maxStage,
        totalEpisodes: sortedEpisodes.length,
    };
}

/**
 * Interpolate a smooth `(x, y)` cursor position and tangent angle along an episode's Bézier DAG path
 * for the synced 2-second Episode Tile Hover flow (`progress in [0, 1]`).
 */
export function interpolateEpisodeGraphWavefront(
    episodePath: ReasoningEpisodePath,
    edgeById: Map<string, ReasoningGraphEdge>,
    progress: number
): { x: number; y: number; angleRad: number; activeStepIdx: number } | null {
    const numEdges = episodePath.edgeIds.length;
    if (episodePath.steps.length === 0) return null;
    if (numEdges === 0) {
        const first = episodePath.steps[0];
        return { x: first.x, y: first.y, angleRad: 0, activeStepIdx: 0 };
    }
    const p = clamp(progress, 0, 1);
    const scaled = p * numEdges;
    const edgeIdx = Math.min(numEdges - 1, Math.floor(scaled));
    const localT = clamp(scaled - edgeIdx, 0, 1);
    const edge = edgeById.get(episodePath.edgeIds[edgeIdx]);
    if (!edge) {
        const fallbackStep = episodePath.steps[Math.min(episodePath.steps.length - 1, Math.round(p * numEdges))];
        return { x: fallbackStep.x, y: fallbackStep.y, angleRad: 0, activeStepIdx: fallbackStep.stepInEpisode };
    }
    const [x, y] = evaluateCubicBezierPoint(edge.controlPoints, localT);
    const [tx, ty] = evaluateCubicBezierTangent(edge.controlPoints, localT);
    return {
        x,
        y,
        angleRad: Math.atan2(ty, tx),
        activeStepIdx: Math.min(episodePath.steps.length - 1, Math.round(scaled)),
    };
}
