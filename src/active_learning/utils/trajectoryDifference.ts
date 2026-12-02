import {
    ActionSpaceSpec,
    normalizeContinuousAction,
    parseDiscreteActionIndex,
} from './actionEdgeEncoding';

export type ActionGlyphEncodingMode = 'difference' | 'absolute';
export type DivergenceMetricFocus = 'combined' | 'action' | 'transition';

export interface StepDivergenceRecord {
    globalIndex: number;
    episodeIdx: number;
    stepInEpisode: number;
    position: [number, number];
    transitionVec: [number, number];
    meanNeighborTransition: [number, number];
    neighborWeightSum: number;
    neighborEpisodeCount: number;
    supportConfidence: number;
    actionDivergence: number;
    transitionDivergence: number;
    combinedDivergence: number;
    deltaActionValues: Array<number | null>;
    meanNeighborAction: Array<number | null>;
    selfNormalizedAction: Array<number | null>;
}

export interface DecisionPointHotspot {
    globalIndex: number;
    episodeIdx: number;
    stepInEpisode: number;
    position: [number, number];
    combinedDivergence: number;
    actionDivergence: number;
    transitionDivergence: number;
    neighborEpisodeCount: number;
    dominantReason: 'action' | 'transition' | 'both';
}

export interface TrajectoryDifferenceOptions {
    kernelRadiusScale?: number; // Fraction of 2D domain diagonal (default 0.065)
    divergenceThreshold?: number; // Minimum score [0, 1] to flag as a decision point (default 0.28)
    focus?: DivergenceMetricFocus;
    maxHotspots?: number;
}

export interface TrajectoryDifferenceAnalysis {
    byGlobalIndex: Map<number, StepDivergenceRecord>;
    byEpisodeStep: Map<number, StepDivergenceRecord[]>;
    episodeMaxDivergence: Map<number, number>;
    decisionPointHotspots: DecisionPointHotspot[];
    kernelBandwidthData: number;
    kernelRadiusScale: number;
    divergenceThreshold: number;
    focus: DivergenceMetricFocus;
}

export const DEFAULT_DIVERGENCE_THRESHOLD = 0.42;

const clamp = (v: number, lo: number, hi: number): number =>
    Math.min(hi, Math.max(lo, v));

/**
 * Map a raw `[0, 1]` divergence score into a visual highlight intensity `[0, 1]`
 * with a clean deadzone (pure white / `0` below ~85% of threshold) and a steep
 * non-linear drop-off (`power = 2.15`) so only genuinely strong divergences turn purple.
 */
export function computeDivergenceVisualStrength(
    divergence: number,
    threshold: number = DEFAULT_DIVERGENCE_THRESHOLD
): number {
    if (!Number.isFinite(divergence) || divergence <= 0) return 0;
    const deadzone = clamp(threshold * 0.85, 0.06, 0.88);
    if (divergence <= deadzone) return 0;
    const normalized = clamp((divergence - deadzone) / Math.max(0.1, 1 - deadzone), 0, 1);
    return Math.pow(normalized, 2.15);
}

interface InternalSample {
    sampleIdx: number;
    globalIndex: number;
    episodeIdx: number;
    stepInEpisode: number;
    x: number;
    y: number;
    vx: number;
    vy: number;
    stepSpeed: number;
    hasTransition: boolean;
    normAction: Array<number | null>;
}

function encodeNormalizedStepAction(
    rawAction: any,
    spec: ActionSpaceSpec | null
): Array<number | null> {
    if (!spec) return [];
    if (spec.kind === 'discrete') {
        const kCount = Math.min(spec.numDims, 8);
        if (rawAction === null || rawAction === undefined) {
            return new Array<number | null>(kCount).fill(null);
        }
        const chosen = parseDiscreteActionIndex(rawAction, spec);
        return Array.from({ length: kCount }, (_, idx) => (idx === chosen ? 1 : 0));
    }
    return normalizeContinuousAction(rawAction, spec).slice(0, 8);
}

/**
 * Compute kernel-weighted local action & state-transition differences against surrounding trajectories
 * at nearby 2D projection coordinates.
 */
export function computeTrajectoryDifferenceAnalysis(
    projectionPoints: number[][],
    episodeIndices: number[],
    actionData: any[],
    actionSpec: ActionSpaceSpec | null,
    options: TrajectoryDifferenceOptions = {}
): TrajectoryDifferenceAnalysis {
    const kernelRadiusScale = clamp(options.kernelRadiusScale ?? 0.065, 0.015, 0.25);
    const divergenceThreshold = clamp(
        options.divergenceThreshold ?? DEFAULT_DIVERGENCE_THRESHOLD,
        0.05,
        0.9
    );
    const focus: DivergenceMetricFocus = options.focus ?? 'combined';
    const maxHotspots = options.maxHotspots ?? 18;

    const byGlobalIndex = new Map<number, StepDivergenceRecord>();
    const byEpisodeStep = new Map<number, StepDivergenceRecord[]>();
    const episodeMaxDivergence = new Map<number, number>();

    if (!Array.isArray(projectionPoints) || projectionPoints.length === 0) {
        return {
            byGlobalIndex,
            byEpisodeStep,
            episodeMaxDivergence,
            decisionPointHotspots: [],
            kernelBandwidthData: 0.1,
            kernelRadiusScale,
            divergenceThreshold,
            focus,
        };
    }

    // Group global indices per episode and trim trailing auto-reset observation (matching drawStateSpace)
    const epToGlobal = new Map<number, number[]>();
    const nTotal = Math.min(projectionPoints.length, episodeIndices.length);
    for (let i = 0; i < nTotal; i++) {
        const ep = episodeIndices[i] ?? 0;
        let arr = epToGlobal.get(ep);
        if (!arr) {
            arr = [];
            epToGlobal.set(ep, arr);
        }
        arr.push(i);
    }
    epToGlobal.forEach((gIdxs) => {
        if (gIdxs.length > 1) {
            gIdxs.pop();
        }
    });

    // Compute 2D bounding diagonal for scale-invariant kernel bandwidth
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    const samples: InternalSample[] = [];
    const speeds: number[] = [];
    const actionDims = actionSpec ? Math.min(actionSpec.numDims, 8) : 0;

    epToGlobal.forEach((gIdxs, epIdx) => {
        const m = gIdxs.length;
        for (let s = 0; s < m; s++) {
            const gIdx = gIdxs[s];
            const pt = projectionPoints[gIdx];
            if (!pt || pt.length < 2) continue;
            const x = Number(pt[0]);
            const y = Number(pt[1]);
            if (!Number.isFinite(x) || !Number.isFinite(y)) continue;

            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;

            let vx = 0;
            let vy = 0;
            let hasTransition = false;
            if (s < m - 1) {
                // Use an adaptive forward lookahead horizon (~6% of episode length, 2..7 steps) so both
                // smooth 2D Newtonian position maps and projected embeddings capture genuine path divergence
                const targetHorizon = Math.min(7, Math.max(2, Math.round(m * 0.06)));
                const horizon = Math.min(targetHorizon, m - 1 - s);
                const nextPt = projectionPoints[gIdxs[s + horizon]];
                if (nextPt && nextPt.length >= 2) {
                    const nx = Number(nextPt[0]);
                    const ny = Number(nextPt[1]);
                    if (Number.isFinite(nx) && Number.isFinite(ny)) {
                        vx = (nx - x) / horizon;
                        vy = (ny - y) / horizon;
                        hasTransition = true;
                    }
                }
            }
            const stepSpeed = Math.hypot(vx, vy);
            if (hasTransition && stepSpeed > 1e-9) {
                speeds.push(stepSpeed);
            }

            const rawAct = gIdx < actionData.length ? actionData[gIdx] : null;
            const normAction = encodeNormalizedStepAction(rawAct, actionSpec);

            samples.push({
                sampleIdx: samples.length,
                globalIndex: gIdx,
                episodeIdx: epIdx,
                stepInEpisode: s,
                x,
                y,
                vx,
                vy,
                stepSpeed,
                hasTransition,
                normAction,
            });
        }
    });

    if (samples.length === 0 || !Number.isFinite(minX)) {
        return {
            byGlobalIndex,
            byEpisodeStep,
            episodeMaxDivergence,
            decisionPointHotspots: [],
            kernelBandwidthData: 0.1,
            kernelRadiusScale,
            divergenceThreshold,
            focus,
        };
    }

    const diagSpan = Math.max(1e-4, Math.hypot(maxX - minX, maxY - minY));
    const sigma = Math.max(1e-5, diagSpan * kernelRadiusScale);
    const twoSigmaSq = 2 * sigma * sigma;
    const cutoffRadius = 2.6 * sigma;
    const cutoffSq = cutoffRadius * cutoffRadius;

    // Characteristic step speed (median) to avoid directional angle noise on stationary steps
    let refStepSpeed = diagSpan * 0.02;
    if (speeds.length > 0) {
        const sortedSpeeds = [...speeds].sort((a, b) => a - b);
        refStepSpeed = Math.max(1e-6, sortedSpeeds[Math.floor(sortedSpeeds.length * 0.5)]);
    }

    // Spatial hash grid with cell width = cutoffRadius for O(1) cell neighbor queries
    const cellSize = Math.max(1e-5, cutoffRadius);
    const grid = new Map<string, InternalSample[]>();
    const cellKey = (cx: number, cy: number) => `${cx},${cy}`;

    for (const sample of samples) {
        if (!sample.hasTransition) continue;
        const cx = Math.floor((sample.x - minX) / cellSize);
        const cy = Math.floor((sample.y - minY) / cellSize);
        const key = cellKey(cx, cy);
        let bucket = grid.get(key);
        if (!bucket) {
            bucket = [];
            grid.set(key, bucket);
        }
        bucket.push(sample);
    }

    const isDiscrete = actionSpec?.kind === 'discrete';

    for (const s of samples) {
        if (!s.hasTransition) {
            // Terminal plotted vertex: neutral zero-difference record
            const rec: StepDivergenceRecord = {
                globalIndex: s.globalIndex,
                episodeIdx: s.episodeIdx,
                stepInEpisode: s.stepInEpisode,
                position: [s.x, s.y],
                transitionVec: [0, 0],
                meanNeighborTransition: [0, 0],
                neighborWeightSum: 0,
                neighborEpisodeCount: 0,
                supportConfidence: 0,
                actionDivergence: 0,
                transitionDivergence: 0,
                combinedDivergence: 0,
                deltaActionValues: new Array<number | null>(actionDims).fill(0),
                meanNeighborAction: new Array<number | null>(actionDims).fill(null),
                selfNormalizedAction: s.normAction,
            };
            byGlobalIndex.set(s.globalIndex, rec);
            let epArr = byEpisodeStep.get(s.episodeIdx);
            if (!epArr) {
                epArr = [];
                byEpisodeStep.set(s.episodeIdx, epArr);
            }
            epArr[s.stepInEpisode] = rec;
            continue;
        }

        const cx = Math.floor((s.x - minX) / cellSize);
        const cy = Math.floor((s.y - minY) / cellSize);

        let weightSum = 0;
        let sumVx = 0;
        let sumVy = 0;
        let sumSpeed = 0;
        const sumAct = new Array<number>(actionDims).fill(0);
        const weightAct = new Array<number>(actionDims).fill(0);
        const neighborEps = new Set<number>();

        for (let dxCell = -1; dxCell <= 1; dxCell++) {
            for (let dyCell = -1; dyCell <= 1; dyCell++) {
                const cellSamples = grid.get(cellKey(cx + dxCell, cy + dyCell));
                if (!cellSamples) continue;

                for (let k = 0; k < cellSamples.length; k++) {
                    const nb = cellSamples[k];
                    // Compare strictly against OTHER surrounding trajectories so hovering trajectories never self-flag
                    if (nb.episodeIdx === s.episodeIdx) {
                        continue;
                    }

                    const ddx = s.x - nb.x;
                    const ddy = s.y - nb.y;
                    const distSq = ddx * ddx + ddy * ddy;
                    if (distSq > cutoffSq) continue;

                    const w = Math.exp(-distSq / twoSigmaSq);
                    if (w < 1e-3) continue;

                    weightSum += w;
                    neighborEps.add(nb.episodeIdx);
                    sumVx += w * nb.vx;
                    sumVy += w * nb.vy;
                    sumSpeed += w * nb.stepSpeed;

                    for (let d = 0; d < actionDims; d++) {
                        const nv = nb.normAction[d];
                        if (nv !== null && nv !== undefined && Number.isFinite(nv)) {
                            sumAct[d] += w * nv;
                            weightAct[d] += w;
                        }
                    }
                }
            }
        }

        // Smooth confidence gate so isolated or weakly supported points don't produce noisy differences
        const supportConfidence =
            neighborEps.size === 0 || weightSum < 0.12
                ? 0
                : 1 - Math.exp(-weightSum / 0.55);

        const meanVx = weightSum > 1e-6 ? sumVx / weightSum : 0;
        const meanVy = weightSum > 1e-6 ? sumVy / weightSum : 0;
        const meanSpeedAvg = weightSum > 1e-6 ? sumSpeed / weightSum : 0;
        const meanVecMag = Math.hypot(meanVx, meanVy);

        const meanNeighborAction: Array<number | null> = new Array(actionDims).fill(null);
        const deltaActionValues: Array<number | null> = new Array(actionDims).fill(0);

        let actionDivergence = 0;
        if (supportConfidence > 0 && actionDims > 0) {
            if (isDiscrete) {
                let tvSum = 0;
                for (let d = 0; d < actionDims; d++) {
                    const meanProb = weightAct[d] > 1e-6 ? sumAct[d] / weightAct[d] : 0;
                    meanNeighborAction[d] = meanProb;
                    const selfProb = s.normAction[d] ?? 0;
                    const rawDiff = (selfProb - meanProb) * supportConfidence;
                    deltaActionValues[d] = clamp(rawDiff, -1, 1);
                    tvSum += Math.abs(selfProb - meanProb);
                }
                actionDivergence = clamp(0.5 * tvSum * supportConfidence, 0, 1);
            } else {
                let sqDiffSum = 0;
                let maxDimScore = 0;
                let validCount = 0;
                for (let d = 0; d < actionDims; d++) {
                    const selfVal = s.normAction[d];
                    if (selfVal === null || selfVal === undefined || !Number.isFinite(selfVal) || weightAct[d] <= 1e-6) {
                        deltaActionValues[d] = null;
                        continue;
                    }
                    const meanVal = sumAct[d] / weightAct[d];
                    meanNeighborAction[d] = meanVal;
                    const rawDiff = (selfVal - meanVal) * supportConfidence;
                    // Normalize by each actuator's effective range: [-1, +1] spans 2.0, while [0, 1] (e.g. LunarLander thrusters, gas/brake) spans 1.0
                    const dimLow = actionSpec?.low?.[d];
                    const hasNegDim = dimLow !== undefined ? dimLow < -1e-6 : Boolean(actionSpec?.hasNegativeBounds);
                    const deltaGain = hasNegDim ? 0.88 : 1.35;
                    const normDivisor = hasNegDim ? 1.42 : 0.72;
                    deltaActionValues[d] = clamp(rawDiff * deltaGain, -1, 1);
                    const dimScore = Math.abs(rawDiff) / normDivisor;
                    if (dimScore > maxDimScore) maxDimScore = dimScore;
                    sqDiffSum += dimScore * dimScore;
                    validCount += 1;
                }
                if (validCount > 0) {
                    const rmsScore = Math.sqrt(sqDiffSum / validCount);
                    // Blend peak single-actuator divergence with RMS so multi-dim spaces (e.g. 3 thrusters or steer+gas+brake) don't dilute genuine decision points
                    actionDivergence = clamp(0.70 * maxDimScore + 0.30 * rmsScore, 0, 1);
                }
            }
        }

        let transitionDivergence = 0;
        if (supportConfidence > 0) {
            // Require meaningful net motion AND coherent neighborhood flow direction so hovering/jitter stays ~0
            const motionSalience =
                1 - Math.exp(-Math.max(s.stepSpeed, meanVecMag) / (0.65 * refStepSpeed + 1e-9));
            const flowCoherence = clamp(
                meanVecMag / (meanSpeedAvg + 0.25 * refStepSpeed + 1e-9),
                0,
                1
            );

            let dirScore = 0;
            if (s.stepSpeed > 1e-8 && meanVecMag > 1e-8) {
                const cosSim = clamp(
                    (s.vx * meanVx + s.vy * meanVy) / (s.stepSpeed * meanVecMag),
                    -1,
                    1
                );
                dirScore = flowCoherence * Math.pow(0.5 * (1 - cosSim), 0.8);
            } else if (Math.abs(s.stepSpeed - meanVecMag) > 0.65 * refStepSpeed) {
                // One trajectory moves briskly while coherent nearby trajectories stay parked (or vice versa)
                dirScore = 0.65;
            }
            const speedScore = clamp(
                Math.abs(s.stepSpeed - meanSpeedAvg) /
                    (s.stepSpeed + meanSpeedAvg + 0.6 * refStepSpeed + 1e-9),
                0,
                1
            );
            transitionDivergence = clamp(
                supportConfidence * motionSalience * Math.max(dirScore, 0.55 * speedScore),
                0,
                1
            );
        }

        let combinedDivergence = 0;
        if (focus === 'action') {
            combinedDivergence = actionDivergence;
        } else if (focus === 'transition') {
            combinedDivergence = transitionDivergence;
        } else {
            combinedDivergence = clamp(
                0.62 * Math.max(actionDivergence, transitionDivergence) +
                    0.38 * (0.55 * actionDivergence + 0.45 * transitionDivergence),
                0,
                1
            );
        }

        const rec: StepDivergenceRecord = {
            globalIndex: s.globalIndex,
            episodeIdx: s.episodeIdx,
            stepInEpisode: s.stepInEpisode,
            position: [s.x, s.y],
            transitionVec: [s.vx, s.vy],
            meanNeighborTransition: [meanVx, meanVy],
            neighborWeightSum: weightSum,
            neighborEpisodeCount: neighborEps.size,
            supportConfidence,
            actionDivergence,
            transitionDivergence,
            combinedDivergence,
            deltaActionValues,
            meanNeighborAction,
            selfNormalizedAction: s.normAction,
        };

        byGlobalIndex.set(s.globalIndex, rec);
        let epArr = byEpisodeStep.get(s.episodeIdx);
        if (!epArr) {
            epArr = [];
            byEpisodeStep.set(s.episodeIdx, epArr);
        }
        epArr[s.stepInEpisode] = rec;

        const prevMax = episodeMaxDivergence.get(s.episodeIdx) ?? 0;
        if (combinedDivergence > prevMax) {
            episodeMaxDivergence.set(s.episodeIdx, combinedDivergence);
        }
    }

    // Extract spatially non-overlapping Decision Point Hotspots (2D NMS)
    const candidates: StepDivergenceRecord[] = [];
    byGlobalIndex.forEach((rec) => {
        if (
            rec.combinedDivergence >= divergenceThreshold &&
            rec.neighborEpisodeCount >= 1
        ) {
            candidates.push(rec);
        }
    });
    candidates.sort((a, b) => b.combinedDivergence - a.combinedDivergence);

    const minHotspotDist = diagSpan * 0.045;
    const minHotspotDistSq = minHotspotDist * minHotspotDist;
    const decisionPointHotspots: DecisionPointHotspot[] = [];

    for (const cand of candidates) {
        if (decisionPointHotspots.length >= maxHotspots) break;
        const tooClose = decisionPointHotspots.some((kept) => {
            const dx = cand.position[0] - kept.position[0];
            const dy = cand.position[1] - kept.position[1];
            return dx * dx + dy * dy < minHotspotDistSq;
        });
        if (tooClose) continue;

        const dominantReason: 'action' | 'transition' | 'both' =
            cand.actionDivergence >= divergenceThreshold &&
            cand.transitionDivergence >= divergenceThreshold
                ? 'both'
                : cand.actionDivergence >= cand.transitionDivergence
                  ? 'action'
                  : 'transition';

        decisionPointHotspots.push({
            globalIndex: cand.globalIndex,
            episodeIdx: cand.episodeIdx,
            stepInEpisode: cand.stepInEpisode,
            position: cand.position,
            combinedDivergence: cand.combinedDivergence,
            actionDivergence: cand.actionDivergence,
            transitionDivergence: cand.transitionDivergence,
            neighborEpisodeCount: cand.neighborEpisodeCount,
            dominantReason,
        });
    }

    return {
        byGlobalIndex,
        byEpisodeStep,
        episodeMaxDivergence,
        decisionPointHotspots,
        kernelBandwidthData: sigma,
        kernelRadiusScale,
        divergenceThreshold,
        focus,
    };
}

/**
 * Aggregate signed action-difference vectors (`deltaActionValues`) across a step window `[startStep, endStep]`
 * for Z-StarD difference glyphs (used on both the 2D trajectory view and the zoomed episode timeline).
 */
export function aggregateDifferenceWindowValues(
    episodeDivergenceSteps: StepDivergenceRecord[] | undefined,
    startStep: number,
    endStep: number,
    numDims: number
): {
    values: Array<number | null>;
    maxDivergence: number;
    avgDivergence: number;
    representativeDivergence: number;
} {
    const dims = Math.min(Math.max(1, numDims), 8);
    if (!episodeDivergenceSteps || episodeDivergenceSteps.length === 0) {
        return {
            values: new Array<number | null>(dims).fill(0),
            maxDivergence: 0,
            avgDivergence: 0,
            representativeDivergence: 0,
        };
    }

    const maxIdx = Math.max(0, episodeDivergenceSteps.length - 1);
    const s0 = clamp(Math.min(startStep, endStep), 0, maxIdx);
    const s1 = clamp(Math.max(startStep, endStep), 0, maxIdx);

    // Weight slightly toward high-divergence steps within an aggregated bucket so sharp decision forks aren't washed out!
    const sums = new Array<number>(dims).fill(0);
    const weights = new Array<number>(dims).fill(0);
    const stepDivs: number[] = [];
    let maxDiv = 0;
    let sumDiv = 0;
    let divCount = 0;

    for (let s = s0; s <= s1; s++) {
        const rec = episodeDivergenceSteps[s];
        if (!rec) continue;
        const div = rec.combinedDivergence;
        stepDivs.push(div);
        if (div > maxDiv) maxDiv = div;
        sumDiv += div;
        divCount += 1;

        const stepWeight = 0.25 + div;
        for (let d = 0; d < dims; d++) {
            const dv = rec.deltaActionValues[d];
            if (dv !== null && dv !== undefined && Number.isFinite(dv)) {
                sums[d] += stepWeight * dv;
                weights[d] += stepWeight;
            }
        }
    }

    const avgDiv = divCount > 0 ? sumDiv / divCount : 0;
    let representativeDivergence = avgDiv;
    if (stepDivs.length > 0) {
        stepDivs.sort((a, b) => b - a);
        const topK = Math.max(1, Math.ceil(stepDivs.length * 0.25));
        let topSum = 0;
        for (let i = 0; i < topK; i++) topSum += stepDivs[i];
        representativeDivergence = 0.65 * (topSum / topK) + 0.35 * avgDiv;
    }

    const values = sums.map((sum, d) =>
        weights[d] > 1e-6 ? clamp(sum / weights[d], -1, 1) : 0
    );
    return {
        values,
        maxDivergence: maxDiv,
        avgDivergence: avgDiv,
        representativeDivergence,
    };
}
