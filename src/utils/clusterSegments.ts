import { IDfromEpisode } from "../id";
import { Episode } from "../types";

export interface ClusterStateInput<TEpisode extends Episode = Episode> {
  episode: TEpisode;
  step: number;
  episodeIdx?: number;
}

export interface ClusterSegment<TEpisode extends Episode = Episode> {
  episode: TEpisode;
  episodeKey: string;
  episodeIdx?: number;
  episodeNum: number;
  startStep: number;
  endStep: number;
  stepCount: number;
}

/**
 * Collapses individual cluster state references into consecutive [startStep, endStep]
 * segments per episode, preserving episode encounter order.
 */
export function groupStatesIntoSegments<TEpisode extends Episode = Episode>(
  states: ClusterStateInput<TEpisode>[],
): ClusterSegment<TEpisode>[] {
  if (!states.length) {
    return [];
  }

  const byEpisode = new Map<
    string,
    { episode: TEpisode; episodeIdx?: number; steps: number[] }
  >();

  for (const item of states) {
    if (!item?.episode || !Number.isFinite(item.step)) {
      continue;
    }
    const key = IDfromEpisode(item.episode);
    const existing = byEpisode.get(key);
    if (existing) {
      existing.steps.push(Math.max(0, Math.round(item.step)));
    } else {
      byEpisode.set(key, {
        episode: item.episode,
        episodeIdx: item.episodeIdx,
        steps: [Math.max(0, Math.round(item.step))],
      });
    }
  }

  const segments: ClusterSegment<TEpisode>[] = [];

  for (const [episodeKey, group] of byEpisode.entries()) {
    const sortedSteps = Array.from(new Set(group.steps)).sort((a, b) => a - b);
    if (!sortedSteps.length) {
      continue;
    }

    let startStep = sortedSteps[0];
    let prevStep = sortedSteps[0];

    for (let i = 1; i < sortedSteps.length; i += 1) {
      const step = sortedSteps[i];
      if (step === prevStep + 1) {
        prevStep = step;
        continue;
      }
      segments.push({
        episode: group.episode,
        episodeKey,
        episodeIdx: group.episodeIdx,
        episodeNum: group.episode.episode_num,
        startStep,
        endStep: prevStep,
        stepCount: prevStep - startStep + 1,
      });
      startStep = step;
      prevStep = step;
    }

    segments.push({
      episode: group.episode,
      episodeKey,
      episodeIdx: group.episodeIdx,
      episodeNum: group.episode.episode_num,
      startStep,
      endStep: prevStep,
      stepCount: prevStep - startStep + 1,
    });
  }

  return segments;
}

/**
 * Builds consecutive segments directly from global state indices (`clusterIndices`),
 * `episodeIndices`, and `allEpisodes` (used in the projection / lasso selection view).
 */
export function buildClusterSegmentsFromGlobalIndices(
  clusterIndices: number[],
  episodeIndices: number[],
  allEpisodes: Episode[],
): ClusterSegment<Episode>[] {
  if (!clusterIndices.length || !episodeIndices.length || !allEpisodes.length) {
    return [];
  }

  // Precompute first global index of each episode in O(N) instead of repeated indexOf
  const firstGlobalIndexByEpisode = new Map<number, number>();
  for (let i = 0; i < episodeIndices.length; i += 1) {
    const epIdx = episodeIndices[i];
    if (Number.isFinite(epIdx) && !firstGlobalIndexByEpisode.has(epIdx)) {
      firstGlobalIndexByEpisode.set(epIdx, i);
    }
  }

  const stateInputs: ClusterStateInput<Episode>[] = [];
  for (const globalIndex of clusterIndices) {
    const episodeIdx = episodeIndices[globalIndex];
    if (episodeIdx === undefined || episodeIdx === null) {
      continue;
    }
    const episode = allEpisodes[episodeIdx];
    const episodeStart = firstGlobalIndexByEpisode.get(episodeIdx);
    if (!episode || episodeStart === undefined) {
      continue;
    }
    const step = globalIndex - episodeStart;
    if (step >= 0) {
      stateInputs.push({
        episode,
        episodeIdx,
        step,
      });
    }
  }

  return groupStatesIntoSegments(stateInputs);
}

function pickEvenlySpacedIndices(total: number, count: number): number[] {
  if (count <= 0 || total <= 0) {
    return [];
  }
  if (count >= total) {
    return Array.from({ length: total }, (_, idx) => idx);
  }
  if (count === 1) {
    return [Math.floor((total - 1) / 2)];
  }

  const chosen = new Set<number>();
  for (let i = 0; i < count; i += 1) {
    const candidate = Math.round((i / (count - 1)) * (total - 1));
    chosen.add(candidate);
  }

  // Top up if rounding collided
  for (let idx = 0; chosen.size < count && idx < total; idx += 1) {
    chosen.add(idx);
  }

  return Array.from(chosen).sort((a, b) => a - b);
}

/**
 * Samples up to `maxSegments` (default 9) visible segments.
 * Prioritizes multi-frame consecutive segments over isolated 1-frame grazing states
 * when more than `maxSegments` segments exist, while preserving segment order.
 */
export function sampleClusterSegments<TEpisode extends Episode = Episode>(
  segments: ClusterSegment<TEpisode>[],
  maxSegments = 9,
): ClusterSegment<TEpisode>[] {
  if (segments.length <= maxSegments) {
    return segments;
  }

  const indexed = segments.map((segment, index) => ({ segment, index }));
  const multiFrame = indexed.filter((entry) => entry.segment.stepCount >= 2);
  const singleFrame = indexed.filter((entry) => entry.segment.stepCount < 2);

  if (multiFrame.length >= maxSegments) {
    return pickEvenlySpacedIndices(multiFrame.length, maxSegments).map(
      (idx) => multiFrame[idx].segment,
    );
  }

  if (multiFrame.length > 0) {
    const remainingSlots = maxSegments - multiFrame.length;
    const sampledSingles = pickEvenlySpacedIndices(
      singleFrame.length,
      remainingSlots,
    ).map((idx) => singleFrame[idx]);
    return [...multiFrame, ...sampledSingles]
      .sort((a, b) => a.index - b.index)
      .map((entry) => entry.segment);
  }

  return pickEvenlySpacedIndices(singleFrame.length, maxSegments).map(
    (idx) => singleFrame[idx].segment,
  );
}

export function formatClusterSegmentCaption(
  segment: Pick<ClusterSegment, "episodeNum" | "startStep" | "endStep">,
  style: "short" | "long" = "short",
): string {
  if (style === "long") {
    return segment.startStep === segment.endStep
      ? `Episode ${segment.episodeNum} • Step ${segment.startStep}`
      : `Episode ${segment.episodeNum} • Steps ${segment.startStep}–${segment.endStep}`;
  }

  return segment.startStep === segment.endStep
    ? `E${segment.episodeNum} • S${segment.startStep}`
    : `E${segment.episodeNum} • S${segment.startStep}–${segment.endStep}`;
}
