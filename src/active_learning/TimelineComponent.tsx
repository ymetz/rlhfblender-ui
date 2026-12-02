import React, { useMemo, useCallback, useState, useEffect, useRef } from "react";
import { Box, Typography, IconButton } from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import { Line, Bar, LinePath, AreaClosed } from "@visx/shape";
import { AxisLeft, AxisBottom } from "@visx/axis";
import { curveMonotoneX } from "@visx/curve";
import { GridRows, GridColumns } from "@visx/grid";
import { scaleLinear } from "@visx/scale";
import { Group } from "@visx/group";
import { withTooltip, TooltipWithBounds, defaultStyles } from "@visx/tooltip";
//@ts-ignore // no types for withTooltip
import { WithTooltipProvidedProps } from "@visx/tooltip/lib/enhancers/withTooltip";
import { localPoint } from "@visx/event";
import { useTheme, alpha } from "@mui/material/styles";
import { useActiveLearningState, useActiveLearningDispatch } from "../ActiveLearningContext";
import { useAppState } from "../AppStateContext";
import {
  getEpisodeColor,
  getEpisodeDisplayNumber,
  orderEpisodesBySimilarity,
} from "./utils/trajectoryColors";
import {
  ActionSpaceSpec,
  DECISION_DIVERGENCE_ACCENT,
  ZStarDSvgGeometry,
  ZSTARD_NEGATIVE_FILL,
  ZSTARD_POSITIVE_FILL,
  ZSTARD_RING_STROKE,
  aggregateActionWindowValues,
  computeZStarDSvgGeometry,
  formatSingleStepActionItems,
  resolveActionSpaceSpec,
} from "./utils/actionEdgeEncoding";
import {
  DEFAULT_DIVERGENCE_THRESHOLD,
  StepDivergenceRecord,
  TrajectoryDifferenceAnalysis,
  aggregateDifferenceWindowValues,
  computeDivergenceVisualStrength,
} from "./utils/trajectoryDifference";

type TimelineComponentProps = {
  selectedEpisode: number;
  selectedStep: number | null;
  stepForCorrection?: number | null;
  onClose: () => void;
  onStepHover?: (step: number | null) => void;
  onCorrectionStepSelect?: (step: number) => void;
  interactionLocked?: boolean;
  width?: number;
  height?: number;
  margin?: { top: number; right: number; bottom: number; left: number };
  variant?: "overlay" | "inline";
  showClose?: boolean;
};

type TooltipProps = {
  value: number;
  index: number;
  uncertainty?: number;
};

const clampNum = (v: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, v));

// choose ~2–3 clean ticks regardless of height
function pickTicks(scale: any, desired = 3): number[] {
  const t = scale.ticks(6);
  if (t.length <= desired) return t;
  const out = [t[0]];
  const step = (t.length - 1) / (desired - 1);
  for (let i = 1; i < desired - 1; i++) out.push(t[Math.round(i * step)]);
  out.push(t[t.length - 1]);
  return Array.from(new Set(out)).sort((a, b) => a - b);
}

function estimateLabelWidth(values: number[], digits = 2) {
  if (!values || values.length === 0) return 44;
  const labels = values.map((v) => Number(v).toFixed(digits));
  const charW = 6.5;
  const pad = 12;
  return Math.ceil(Math.max(...labels.map((s) => s.length)) * charW + pad);
}

const ZStarDGlyphGroup: React.FC<{
  cx: number;
  cy: number;
  geometry: ZStarDSvgGeometry;
  highlighted?: boolean;
  highlightStrength?: number;
  highlightColor?: string;
}> = React.memo(
  ({
    cx,
    cy,
    geometry,
    highlighted = false,
    highlightStrength = 0,
    highlightColor = "#0288d1",
  }) => {
    const { rZero, lobes } = geometry;
    const effectiveStrength = highlighted ? 1 : clampNum(highlightStrength, 0, 1);
    const showHalo = highlighted || effectiveStrength >= 0.15;
    return (
      <g transform={`translate(${cx.toFixed(2)}, ${cy.toFixed(2)})`} pointerEvents="none">
        {showHalo && (
          <circle
            cx={0}
            cy={0}
            r={rZero + 4.2}
            fill={alpha(highlightColor, highlighted ? 0.14 : 0.16 * effectiveStrength)}
            stroke={alpha(highlightColor, highlighted ? 1 : 0.85 * effectiveStrength)}
            strokeWidth={highlighted ? 1.35 : 1.2}
          />
        )}
      {/* Clean white interior inside the solid Zero-Reference Ring */}
      <circle cx={0} cy={0} r={rZero} fill="#ffffff" />

      {lobes.map((lobe, idx) => (
        <React.Fragment key={idx}>
          {lobe.isPositive && (
            <path
              d={lobe.fillPath}
              fill="none"
              stroke="rgba(255, 255, 255, 0.9)"
              strokeWidth={1.6}
              strokeLinejoin="round"
            />
          )}
          <path
            d={lobe.fillPath}
            fill={lobe.fill}
            fillRule={lobe.evenOdd ? "evenodd" : "nonzero"}
          />
          <path
            d={lobe.contourPath}
            fill="none"
            stroke={ZSTARD_RING_STROKE}
            strokeWidth={0.9}
            strokeLinejoin="round"
          />
        </React.Fragment>
      ))}

      {/* Solid Zero-Reference Ring + 12 o'clock reference tick */}
      <circle
        cx={0}
        cy={0}
        r={rZero}
        fill="none"
        stroke={ZSTARD_RING_STROKE}
        strokeWidth={1.15}
      />
      <line
        x1={0}
        y1={-rZero - 1.3}
        x2={0}
        y2={-rZero + 1.3}
        stroke={ZSTARD_RING_STROKE}
        strokeWidth={1.1}
      />
    </g>
  );
});

const TimelineComponent = withTooltip<TimelineComponentProps, TooltipProps>(
  ({
    selectedEpisode,
    selectedStep,
    stepForCorrection,
    onClose,
    onStepHover,
    onCorrectionStepSelect,
    interactionLocked = false,
    width = 600,
    height = 218,
    margin = { top: 10, right: 12, bottom: 28, left: 50 },
    variant = "overlay",
    showClose = true,
    showTooltip,
    hideTooltip,
    tooltipData,
    tooltipTop = 0,
    tooltipLeft = 0,
  }: TimelineComponentProps & WithTooltipProvidedProps<TooltipProps>) => {
    const theme = useTheme();
    const appState = useAppState();
    const activeLearningDispatch = useActiveLearningDispatch();
    const {
      episodeIndices,
      projectionStates,
      predicted_rewards,
      predicted_uncertainties,
      actionData,
      actionSpaceSpec,
      actionEncodingMode,
      trajectoryDifferenceAnalysis,
      trajectoryColors,
      globalRewardRange,
      globalUncertaintyRange,
    } = useActiveLearningState();

    const episodeColor = getEpisodeColor(selectedEpisode, trajectoryColors, true);
    const displayEpisodeNumber = useMemo(() => {
      const { displayIndexByEpisode } = orderEpisodesBySimilarity(
        Array.from(new Set(episodeIndices || [])),
        trajectoryColors,
        projectionStates,
        episodeIndices
      );
      return getEpisodeDisplayNumber(selectedEpisode, displayIndexByEpisode);
    }, [episodeIndices, projectionStates, selectedEpisode, trajectoryColors]);
    const svgRef = useRef<SVGSVGElement | null>(null);
    const dragStateRef = useRef<{
      active: boolean;
      startClientX: number;
      initialDomain: [number, number];
      moved: boolean;
    }>({
      active: false,
      startClientX: 0,
      initialDomain: [0, 1],
      moved: false,
    });

    const [hoverStep, setHoverStep] = useState<number | null>(null);
    const hoverStepRef = useRef<number | null>(null);
    const tooltipVisibleRef = useRef<boolean>(false);
    const [viewDomain, setViewDomain] = useState<[number, number] | null>(null);

    useEffect(() => {
      hoverStepRef.current = null;
      tooltipVisibleRef.current = false;
      setHoverStep(null);
      setViewDomain(null);
    }, [selectedEpisode]);

    useEffect(() => {
      if (interactionLocked) {
        hoverStepRef.current = null;
        tooltipVisibleRef.current = false;
        setHoverStep(null);
      }
    }, [interactionLocked]);

    // Extract per-episode slices for rewards, uncertainties, and actions
    const episodeData = useMemo(() => {
      if (!episodeIndices || episodeIndices.length === 0) {
        return { rewards: [] as number[], uncertainties: [] as number[], actions: [] as any[] };
      }
      const start = episodeIndices.findIndex((idx) => idx === selectedEpisode);
      if (start === -1) {
        return { rewards: [] as number[], uncertainties: [] as number[], actions: [] as any[] };
      }
      let end = start;
      for (let i = start + 1; i < episodeIndices.length; i++) {
        if (episodeIndices[i] !== selectedEpisode) break;
        end = i;
      }
      return {
        rewards: predicted_rewards.slice(start, end + 1),
        uncertainties: predicted_uncertainties.slice(start, end + 1),
        actions: Array.isArray(actionData) && actionData.length > start
          ? actionData.slice(start, end + 1)
          : [],
      };
    }, [selectedEpisode, episodeIndices, predicted_rewards, predicted_uncertainties, actionData]);

    const { rewards, uncertainties, actions: episodeActions } = episodeData;

    const resolvedSpec: ActionSpaceSpec | null = useMemo(() => {
      if (actionSpaceSpec) return actionSpaceSpec as ActionSpaceSpec;
      if (episodeActions.length > 0) {
        return resolveActionSpaceSpec(episodeActions, null, appState.actionLabels);
      }
      return null;
    }, [actionSpaceSpec, episodeActions, appState.actionLabels]);

    const hasActionTrack = Boolean(resolvedSpec && episodeActions.length > 0);
    const diffAnalysis = (trajectoryDifferenceAnalysis as TrajectoryDifferenceAnalysis | null) ?? null;
    const epDivSteps: StepDivergenceRecord[] | undefined =
      diffAnalysis?.byEpisodeStep?.get(selectedEpisode);
    const divThreshold = diffAnalysis?.divergenceThreshold ?? DEFAULT_DIVERGENCE_THRESHOLD;
    const isDiffMode = actionEncodingMode !== "absolute";
    const useTimelineDiffMode = Boolean(
      isDiffMode && hasActionTrack && epDivSteps && epDivSteps.length > 0
    );
    const maxStep = Math.max(0, rewards.length - 1);
    const maxActionStep = rewards.length > 1 ? rewards.length - 2 : 0;

    // Effective zoomed step domain `[vStart, vEnd]`
    const effectiveDomain: [number, number] = useMemo(() => {
      if (!viewDomain || maxStep <= 1) {
        return [0, Math.max(1, maxStep)];
      }
      const span = clampNum(viewDomain[1] - viewDomain[0], 1, maxStep);
      const s0 = clampNum(viewDomain[0], 0, Math.max(0, maxStep - span));
      return [s0, s0 + span];
    }, [viewDomain, maxStep]);

    const visibleSpan = Math.max(1, effectiveDomain[1] - effectiveDomain[0]);
    const isZoomed = maxStep > 1 && visibleSpan < maxStep - 0.05;
    const zoomRatio = maxStep > 0 ? maxStep / visibleSpan : 1;

    // Vertical track layout: [Action Z-StarD Track] -> [Reward] -> [Uncertainty]
    const innerHeight = Math.max(60, height - margin.top - margin.bottom);
    const panelGap = 8;
    const actionTrackHeight = hasActionTrack
      ? Math.max(40, Math.min(54, Math.round(innerHeight * 0.31)))
      : 0;
    const chartsTop = margin.top + (hasActionTrack ? actionTrackHeight + panelGap : 0);
    const chartsAvailHeight = Math.max(
      40,
      innerHeight - (hasActionTrack ? actionTrackHeight + panelGap : 0)
    );
    const topPanelHeight = Math.floor((chartsAvailHeight - panelGap) / 2);
    const bottomPanelHeight = chartsAvailHeight - topPanelHeight - panelGap;
    const topPanelTop = chartsTop;
    const bottomPanelTop = chartsTop + topPanelHeight + panelGap;
    const actionCenterY = margin.top + actionTrackHeight * 0.5;

    // Colors
    const rewardColor = theme.palette.success.main;
    const rewardFill = alpha(rewardColor, 0.18);
    const uncertColor = theme.palette.warning.main;
    const uncertFill = alpha(uncertColor, 0.18);

    // Domains
    const rewardDomain: [number, number] = useMemo(() => {
      if (globalRewardRange) return globalRewardRange;
      if (rewards.length === 0) return [0, 1];
      const lo = Math.min(...rewards);
      const hi = Math.max(...rewards);
      return lo === hi ? [lo - 0.5, hi + 0.5] : [lo, hi];
    }, [globalRewardRange, rewards]);

    const uncertaintyDomain: [number, number] = useMemo(() => {
      if (globalUncertaintyRange) return globalUncertaintyRange;
      if (uncertainties.length === 0) return [0, 1];
      const hi = Math.max(...uncertainties);
      return [0, hi > 0 ? hi : 1];
    }, [globalUncertaintyRange, uncertainties]);

    const rewardScale = useMemo(
      () =>
        scaleLinear<number>({
          range: [topPanelTop + topPanelHeight, topPanelTop],
          domain: rewardDomain,
          nice: true,
        }),
      [topPanelTop, topPanelHeight, rewardDomain]
    );

    const uncertaintyScale = useMemo(
      () =>
        scaleLinear<number>({
          range: [bottomPanelTop + bottomPanelHeight, bottomPanelTop],
          domain: uncertaintyDomain,
          nice: true,
        }),
      [bottomPanelTop, bottomPanelHeight, uncertaintyDomain]
    );

    const rewardTicks = useMemo(() => pickTicks(rewardScale, 3), [rewardScale]);
    const uncertTicks = useMemo(() => pickTicks(uncertaintyScale, 3), [uncertaintyScale]);

    const neededLeft = Math.max(
      hasActionTrack ? 52 : 44,
      estimateLabelWidth(rewardTicks),
      estimateLabelWidth(uncertTicks)
    );
    const m = useMemo(
      () => ({ ...margin, left: Math.max(margin.left, neededLeft) }),
      [margin, neededLeft]
    );
    const innerWidth = Math.max(40, width - m.left - m.right);

    // Shared x-scale driven by `effectiveDomain` (zoomable & pannable!)
    const stepScale = useMemo(
      () =>
        scaleLinear<number>({
          range: [m.left, innerWidth + m.left],
          domain: maxStep > 0 ? effectiveDomain : [0, 1],
        }),
      [m.left, innerWidth, effectiveDomain, maxStep]
    );

    // Glyph sizing & adaptive multi-scale step bucketing for the Action Z-StarD track
    const glyphRMax = Math.min(16.5, Math.max(12.0, actionTrackHeight * 0.44));
    const glyphRZero =
      !useTimelineDiffMode && resolvedSpec?.kind === "discrete"
        ? glyphRMax * 0.42
        : glyphRMax * 0.51;
    const glyphRMin = Math.max(1.8, glyphRMax * 0.15);
    const minSlotWidthPx = Math.max(35, glyphRMax * 2.28);
    const maxVisibleGlyphs = Math.max(1, Math.floor(innerWidth / minSlotWidthPx));

    const { actionBuckets, bucketSize } = useMemo(() => {
      if (!hasActionTrack || !resolvedSpec || rewards.length === 0) {
        return {
          actionBuckets: [] as Array<{
            key: string;
            startStep: number;
            endStep: number;
            anchorStep: number;
            geometry: ZStarDSvgGeometry;
            divergenceStrength: number;
          }>,
          bucketSize: 1,
        };
      }

      const visFirst = clampNum(Math.floor(effectiveDomain[0]), 0, maxActionStep);
      const visLast = clampNum(Math.ceil(effectiveDomain[1]), 0, maxActionStep);
      const visCount = Math.max(1, visLast - visFirst + 1);
      const bSize = Math.max(1, Math.ceil(visCount / maxVisibleGlyphs));

      // Align buckets to multiples of `bSize` so glyphs glide smoothly without flicker during panning
      const alignedFirst = Math.floor(visFirst / bSize) * bSize;
      const buckets: Array<{
        key: string;
        startStep: number;
        endStep: number;
        anchorStep: number;
        geometry: ZStarDSvgGeometry;
        divergenceStrength: number;
      }> = [];

      for (let s0 = alignedFirst; s0 <= visLast; s0 += bSize) {
        const clampedStart = Math.max(0, s0);
        const clampedEnd = Math.min(maxActionStep, s0 + bSize - 1);
        if (clampedStart > clampedEnd) continue;
        const anchorStep = 0.5 * (clampedStart + clampedEnd);

        if (useTimelineDiffMode && epDivSteps) {
          const diffAgg = aggregateDifferenceWindowValues(
            epDivSteps,
            clampedStart,
            clampedEnd,
            resolvedSpec.numDims
          );
          const geometry = computeZStarDSvgGeometry(
            diffAgg.values,
            true,
            glyphRZero,
            glyphRMin,
            glyphRMax
          );
          buckets.push({
            key: `diff-${clampedStart}-${clampedEnd}`,
            startStep: clampedStart,
            endStep: clampedEnd,
            anchorStep,
            geometry,
            divergenceStrength: computeDivergenceVisualStrength(
              diffAgg.representativeDivergence,
              divThreshold
            ),
          });
        } else {
          const agg = aggregateActionWindowValues(
            episodeActions,
            clampedStart,
            clampedEnd,
            resolvedSpec
          );
          const geometry = computeZStarDSvgGeometry(
            agg.values,
            agg.signedZeroRing,
            glyphRZero,
            glyphRMin,
            glyphRMax,
            agg.perSlotColors
          );
          buckets.push({
            key: `abs-${clampedStart}-${clampedEnd}`,
            startStep: clampedStart,
            endStep: clampedEnd,
            anchorStep,
            geometry,
            divergenceStrength: 0,
          });
        }
      }

      return { actionBuckets: buckets, bucketSize: bSize };
    }, [
      hasActionTrack,
      resolvedSpec,
      rewards.length,
      effectiveDomain,
      maxActionStep,
      maxVisibleGlyphs,
      episodeActions,
      useTimelineDiffMode,
      epDivSteps,
      divThreshold,
      glyphRZero,
      glyphRMin,
      glyphRMax,
    ]);

    // Native `{ passive: false }` wheel handler for cursor-anchored scroll-zoom & horizontal trackpad pan
    const latestZoomParamsRef = useRef({
      maxStep,
      innerWidth,
      leftMargin: m.left,
      effectiveDomain,
    });
    latestZoomParamsRef.current = {
      maxStep,
      innerWidth,
      leftMargin: m.left,
      effectiveDomain,
    };

    useEffect(() => {
      const svgEl = svgRef.current;
      if (!svgEl) return;

      const handleWheel = (event: WheelEvent) => {
        const {
          maxStep: curMaxStep,
          innerWidth: curInnerW,
          leftMargin: curLeft,
          effectiveDomain: curDom,
        } = latestZoomParamsRef.current;
        if (curMaxStep <= 2) return;

        event.preventDefault();
        event.stopPropagation();

        const rect = svgEl.getBoundingClientRect();
        const mouseX = event.clientX - rect.left;
        const curSpan = Math.max(1, curDom[1] - curDom[0]);
        const curZoomed = curSpan < curMaxStep - 0.05;

        // Horizontal two-finger trackpad scroll pans when zoomed in
        if (curZoomed && Math.abs(event.deltaX) > Math.abs(event.deltaY) * 1.15) {
          const stepShift = (event.deltaX / Math.max(1, curInnerW)) * curSpan;
          const nextStart = clampNum(curDom[0] + stepShift, 0, curMaxStep - curSpan);
          setViewDomain([nextStart, nextStart + curSpan]);
          return;
        }

        // Cursor-anchored vertical wheel zoom
        const cursorRatio = clampNum((mouseX - curLeft) / Math.max(1, curInnerW), 0, 1);
        const anchorStep = curDom[0] + cursorRatio * curSpan;
        const zoomDelta = Math.exp(event.deltaY * 0.0018);
        const minAllowedSpan = Math.min(
          curMaxStep,
          Math.max(3, Math.floor(curInnerW / 68))
        );
        const nextSpan = clampNum(curSpan * zoomDelta, minAllowedSpan, curMaxStep);

        if (nextSpan >= curMaxStep - 0.02) {
          setViewDomain(null);
          return;
        }

        const nextStart = clampNum(
          anchorStep - cursorRatio * nextSpan,
          0,
          curMaxStep - nextSpan
        );
        setViewDomain([nextStart, nextStart + nextSpan]);
      };

      svgEl.addEventListener("wheel", handleWheel, { passive: false });
      return () => {
        svgEl.removeEventListener("wheel", handleWheel);
      };
    }, [rewards.length]);

    // Tooltip + drag-pan interaction handlers
    const updateHoverFromPointer = useCallback(
      (
        event:
          | React.TouchEvent<SVGRectElement>
          | React.MouseEvent<SVGRectElement>
      ) => {
        if (interactionLocked || rewards.length === 0) return;
        const pt = localPoint(event);
        if (!pt) return;

        if (dragStateRef.current.active && "clientX" in event) {
          const dxPx = event.clientX - dragStateRef.current.startClientX;
          if (Math.abs(dxPx) > 3) {
            dragStateRef.current.moved = true;
            const initDom = dragStateRef.current.initialDomain;
            const span = initDom[1] - initDom[0];
            const stepShift = -(dxPx / Math.max(1, innerWidth)) * span;
            const nextStart = clampNum(initDom[0] + stepShift, 0, Math.max(0, maxStep - span));
            setViewDomain([nextStart, nextStart + span]);
            tooltipVisibleRef.current = false;
            hideTooltip();
            return;
          }
        }

        const x0 = stepScale.invert(pt.x);
        const idx = clampNum(Math.round(x0), 0, rewards.length - 1);
        if (idx === hoverStepRef.current && tooltipVisibleRef.current) {
          return;
        }
        hoverStepRef.current = idx;
        tooltipVisibleRef.current = true;
        setHoverStep(idx);
        onStepHover?.(idx);
        showTooltip({
          tooltipData: {
            value: rewards[idx],
            index: idx,
            uncertainty: uncertainties[idx],
          },
          tooltipLeft: clampNum(stepScale(idx), m.left, m.left + innerWidth),
          tooltipTop: rewardScale(rewards[idx]),
        });
      },
      [
        interactionLocked,
        rewards,
        uncertainties,
        innerWidth,
        maxStep,
        stepScale,
        onStepHover,
        showTooltip,
        hideTooltip,
        m.left,
        rewardScale,
      ]
    );

    const handleMouseDown = useCallback(
      (event: React.MouseEvent<SVGRectElement>) => {
        if (!isZoomed) return;
        dragStateRef.current = {
          active: true,
          startClientX: event.clientX,
          initialDomain: [effectiveDomain[0], effectiveDomain[1]],
          moved: false,
        };
      },
      [isZoomed, effectiveDomain]
    );

    const endDrag = useCallback(() => {
      dragStateRef.current.active = false;
    }, []);

    const handleClick = useCallback(
      (event: React.MouseEvent<SVGRectElement>) => {
        if (dragStateRef.current.moved) {
          dragStateRef.current.moved = false;
          return;
        }
        if (interactionLocked || rewards.length === 0) return;
        const pt = localPoint(event);
        if (!pt) return;
        const idx = clampNum(Math.round(stepScale.invert(pt.x)), 0, rewards.length - 1);
        hoverStepRef.current = idx;
        setHoverStep(idx);
        onCorrectionStepSelect?.(idx);
      },
      [interactionLocked, stepScale, rewards.length, onCorrectionStepSelect]
    );

    // Single-step action glyph geometry & values for the hovered step tooltip (memoized on primitive step index)
    const tooltipStepIdx = tooltipData ? tooltipData.index : null;
    const tooltipActionInfo = useMemo(() => {
      if (tooltipStepIdx === null || !resolvedSpec || episodeActions.length === 0) return null;
      const idx = tooltipStepIdx;
      const stepDivRec: StepDivergenceRecord | null =
        epDivSteps && idx >= 0 && idx < epDivSteps.length ? epDivSteps[idx] : null;
      const rawItems = formatSingleStepActionItems(episodeActions, idx, resolvedSpec);

      if (useTimelineDiffMode && stepDivRec) {
        const geometry = computeZStarDSvgGeometry(
          stepDivRec.deltaActionValues,
          true,
          8.5,
          2.0,
          15.0
        );
        const deltaItems = resolvedSpec.labels
          .slice(0, Math.min(resolvedSpec.numDims, 8))
          .map((label, d) => {
            const dv = stepDivRec.deltaActionValues[d];
            if (dv === null || dv === undefined || !Number.isFinite(dv)) {
              return { label: `Δ ${label}`, valueText: "—", color: "#6b7280" };
            }
            const sign = dv >= 0 ? "+" : "";
            const color =
              dv > 0.04
                ? ZSTARD_POSITIVE_FILL
                : dv < -0.04
                  ? ZSTARD_NEGATIVE_FILL
                  : "#6b7280";
            return {
              label: `Δ ${label}`,
              valueText: `${sign}${dv.toFixed(2)}`,
              color,
            };
          });
        return { geometry, items: deltaItems, rawItems, stepDivRec };
      }

      const agg = aggregateActionWindowValues(episodeActions, idx, idx, resolvedSpec);
      const geometry = computeZStarDSvgGeometry(
        agg.values,
        agg.signedZeroRing,
        8.5,
        2.0,
        15.0,
        agg.perSlotColors
      );
      return { geometry, items: rawItems, rawItems: [], stepDivRec };
    }, [tooltipStepIdx, resolvedSpec, episodeActions, epDivSteps, useTimelineDiffMode]);

    const clipId = `timeline-clip-${selectedEpisode}`;
    const rewardBaselineY =
      rewardDomain[0] <= 0 && rewardDomain[1] >= 0
        ? rewardScale(0)
        : rewardScale(rewardDomain[0]);
    const uncertaintyBaselineY = uncertaintyScale(uncertaintyDomain[0]);

    // Memoize background divergence wash so hover/playback updates never recompute per-step rects
    const divergenceWashLayer = useMemo(() => {
      if (!isDiffMode || !epDivSteps || epDivSteps.length === 0 || innerWidth <= 0) {
        return null;
      }
      const rects: React.ReactNode[] = [];
      for (let i = 0; i < epDivSteps.length; i++) {
        const rec = epDivSteps[i];
        if (!rec) continue;
        const strength = computeDivergenceVisualStrength(
          rec.combinedDivergence,
          divThreshold
        );
        if (strength < 0.02) continue;
        const sx = stepScale(rec.stepInEpisode);
        if (sx < m.left - 8 || sx > m.left + innerWidth + 8) continue;
        const rawStepW = Math.abs(stepScale(rec.stepInEpisode + 1) - sx);
        const stepW = Math.max(0.8, Math.min(18, rawStepW + 0.35));
        rects.push(
          <rect
            key={`dp-band-${rec.stepInEpisode}`}
            x={sx - stepW * 0.5}
            y={m.top}
            width={stepW}
            height={innerHeight}
            fill={alpha(DECISION_DIVERGENCE_ACCENT, 0.3 * strength)}
          />
        );
      }
      if (rects.length === 0) return null;
      return (
        <g clipPath={`url(#${clipId})`} pointerEvents="none">
          {rects}
        </g>
      );
    }, [
      isDiffMode,
      epDivSteps,
      divThreshold,
      stepScale,
      m.left,
      m.top,
      innerWidth,
      innerHeight,
      clipId,
    ]);

    // Memoize static Visx spline curves, grids, and axes so hover/playback frames only update the crosshair
    const staticMetricTracks = useMemo(() => {
      if (width < 10 || rewards.length === 0) return null;
      return (
        <>
          <GridRows
            left={m.left}
            scale={rewardScale}
            width={innerWidth}
            numTicks={rewardTicks.length}
            strokeDasharray="1,3"
            stroke={theme.palette.divider}
            strokeOpacity={0.35}
            pointerEvents="none"
          />
          <g clipPath={`url(#${clipId})`}>
            <AreaClosed
              data={rewards}
              x={(_, i) => stepScale(i)}
              y={(d) => rewardScale(d)}
              yScale={rewardScale}
              y0={() => rewardBaselineY}
              curve={curveMonotoneX}
              fill={rewardFill}
              stroke="none"
            />
            <LinePath
              data={rewards}
              x={(_, i) => stepScale(i)}
              y={(d) => rewardScale(d)}
              strokeWidth={2}
              stroke={rewardColor}
              curve={curveMonotoneX}
            />
          </g>
          {rewardDomain[0] <= 0 && rewardDomain[1] >= 0 && (
            <Line
              from={{ x: m.left, y: rewardScale(0) }}
              to={{ x: innerWidth + m.left, y: rewardScale(0) }}
              stroke={theme.palette.text.secondary}
              strokeWidth={1}
              strokeDasharray="4,4"
            />
          )}
          <AxisLeft
            scale={rewardScale}
            left={m.left}
            tickValues={rewardTicks}
            tickFormat={(v) => `${Number(v).toFixed(2)}`}
            tickLabelProps={{ fill: theme.palette.text.primary, fontSize: 10.5 }}
            tickLineProps={{ stroke: theme.palette.text.secondary }}
            stroke={theme.palette.text.secondary}
          />

          <GridRows
            left={m.left}
            scale={uncertaintyScale}
            width={innerWidth}
            numTicks={uncertTicks.length}
            strokeDasharray="1,3"
            stroke={theme.palette.divider}
            strokeOpacity={0.35}
            pointerEvents="none"
          />
          <g clipPath={`url(#${clipId})`}>
            <AreaClosed
              data={uncertainties}
              x={(_, i) => stepScale(i)}
              y={(d) => uncertaintyScale(d)}
              yScale={uncertaintyScale}
              y0={() => uncertaintyBaselineY}
              curve={curveMonotoneX}
              fill={uncertFill}
              stroke="none"
            />
            <LinePath
              data={uncertainties}
              x={(_, i) => stepScale(i)}
              y={(d) => uncertaintyScale(d)}
              strokeWidth={2}
              stroke={uncertColor}
              curve={curveMonotoneX}
            />
          </g>
          <AxisLeft
            scale={uncertaintyScale}
            left={m.left}
            tickValues={uncertTicks}
            tickFormat={(v) => `${Number(v).toFixed(2)}`}
            tickLabelProps={{ fill: theme.palette.text.primary, fontSize: 10.5 }}
            tickLineProps={{ stroke: theme.palette.text.secondary }}
            stroke={theme.palette.text.secondary}
          />

          <AxisBottom
            scale={stepScale}
            top={innerHeight + m.top}
            numTicks={Math.min(10, Math.max(2, Math.ceil(visibleSpan) + 1))}
            tickFormat={(v) => `${Math.round(Number(v))}`}
            stroke={theme.palette.text.secondary}
            tickLabelProps={{ fill: theme.palette.text.primary, fontSize: 10 }}
            tickLineProps={{ stroke: theme.palette.text.secondary }}
          />
        </>
      );
    }, [
      width,
      rewards,
      uncertainties,
      stepScale,
      rewardScale,
      uncertaintyScale,
      rewardDomain,
      rewardBaselineY,
      uncertaintyBaselineY,
      rewardTicks,
      uncertTicks,
      rewardColor,
      rewardFill,
      uncertColor,
      uncertFill,
      m.left,
      m.top,
      innerWidth,
      innerHeight,
      visibleSpan,
      clipId,
      theme,
    ]);

    if (width < 10 || rewards.length === 0) return null;

    const highlightedStep = hoverStep !== null ? hoverStep : selectedStep;
    const correctionCandidate =
      typeof stepForCorrection === "number" && Number.isFinite(stepForCorrection)
        ? stepForCorrection
        : null;
    const hasCorrectionStep =
      correctionCandidate !== null &&
      correctionCandidate >= 0 &&
      correctionCandidate < rewards.length;
    const correctionIndicatorX =
      hasCorrectionStep && correctionCandidate !== null
        ? stepScale(correctionCandidate)
        : null;
    const correctionInView =
      correctionIndicatorX !== null &&
      correctionIndicatorX >= m.left &&
      correctionIndicatorX <= m.left + innerWidth;
    const correctionIndicatorBaseY = innerHeight + m.top + 6;
    const correctionIndicatorTipY = innerHeight + m.top - 2;

    return (
      <Box
        sx={
          variant === "overlay"
            ? {
                position: "absolute",
                bottom: 60,
                left: "50%",
                transform: "translateX(-50%)",
                zIndex: 1000,
                backgroundColor: "rgba(255,255,255,0.95)",
                border: "2px solid",
                borderColor: episodeColor,
                borderRadius: 2,
                boxShadow: "0 8px 32px rgba(0,0,0,0.2)",
                backdropFilter: "blur(8px)",
              }
            : { width: "100%" }
        }
      >
        <Box sx={{ p: variant === "overlay" ? 0.5 : 0, position: "relative" }}>
          {variant === "overlay" && showClose && (
            <IconButton
              onClick={onClose}
              size="small"
              sx={{
                position: "absolute",
                top: -8,
                right: -8,
                zIndex: 1001,
                backgroundColor: "rgba(255,255,255,0.9)",
                "&:hover": { backgroundColor: "rgba(255,255,255,1)" },
                width: 20,
                height: 20,
                border: `1px solid ${episodeColor}`,
              }}
            >
              <CloseIcon sx={{ fontSize: 12 }} />
            </IconButton>
          )}

          {/* Header row: Title + Action Resolution / Reset Zoom controls */}
          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              px: 1,
              pt: variant === "overlay" ? 0.5 : 0,
              pb: 0.25,
              gap: 1,
              flexWrap: "wrap",
            }}
          >
            <Typography
              variant="subtitle2"
              sx={{ color: theme.palette.text.secondary, fontSize: "0.8rem" }}
            >
              Episode {displayEpisodeNumber} Timeline
            </Typography>

            <Box sx={{ display: "flex", alignItems: "center", gap: 0.9 }}>
              {hasActionTrack && epDivSteps && epDivSteps.length > 0 && (
                <Box
                  sx={{
                    display: "inline-flex",
                    borderRadius: 1,
                    p: 0.15,
                    bgcolor: alpha(theme.palette.grey[500], 0.14),
                  }}
                >
                  <Box
                    component="button"
                    type="button"
                    onClick={() =>
                      activeLearningDispatch({
                        type: "SET_ACTION_ENCODING_MODE",
                        payload: "difference",
                      })
                    }
                    sx={{
                      border: "none",
                      borderRadius: 0.75,
                      px: 0.65,
                      py: 0.15,
                      fontSize: "0.66rem",
                      fontWeight: 700,
                      cursor: "pointer",
                      bgcolor: isDiffMode ? DECISION_DIVERGENCE_ACCENT : "transparent",
                      color: isDiffMode ? "#ffffff" : theme.palette.text.secondary,
                    }}
                  >
                    Δ Diff
                  </Box>
                  <Box
                    component="button"
                    type="button"
                    onClick={() =>
                      activeLearningDispatch({
                        type: "SET_ACTION_ENCODING_MODE",
                        payload: "absolute",
                      })
                    }
                    sx={{
                      border: "none",
                      borderRadius: 0.75,
                      px: 0.65,
                      py: 0.15,
                      fontSize: "0.66rem",
                      fontWeight: 700,
                      cursor: "pointer",
                      bgcolor: !isDiffMode ? theme.palette.grey[800] : "transparent",
                      color: !isDiffMode ? "#ffffff" : theme.palette.text.secondary,
                    }}
                  >
                    Abs
                  </Box>
                </Box>
              )}
              {hasActionTrack && (
                <Typography
                  variant="caption"
                  sx={{ color: theme.palette.text.secondary, fontSize: "0.7rem" }}
                >
                  {bucketSize > 1
                    ? `~${bucketSize} steps/glyph · Scroll to zoom`
                    : maxStep > maxVisibleGlyphs
                      ? "1 step/glyph (fine view)"
                      : "1 step/glyph"}
                </Typography>
              )}
              {isZoomed && (
                <Box
                  component="button"
                  type="button"
                  onClick={() => setViewDomain(null)}
                  sx={{
                    border: `1px solid ${alpha(theme.palette.primary.main, 0.45)}`,
                    backgroundColor: alpha(theme.palette.primary.main, 0.08),
                    color: theme.palette.primary.main,
                    borderRadius: 1,
                    px: 0.75,
                    py: 0.1,
                    fontSize: "0.68rem",
                    fontWeight: 600,
                    cursor: "pointer",
                    "&:hover": {
                      backgroundColor: alpha(theme.palette.primary.main, 0.16),
                    },
                  }}
                >
                  Reset Zoom ({zoomRatio.toFixed(1)}×)
                </Box>
              )}
            </Box>
          </Box>

          <svg
            ref={svgRef}
            width={width}
            height={height}
            style={{ borderRadius: 8, overflow: "hidden", display: "block", userSelect: "none" }}
          >
            <defs>
              <clipPath id={clipId}>
                <rect x={m.left} y={0} width={innerWidth} height={height} />
              </clipPath>
            </defs>

            <rect x={0} y={0} width={width} height={height} fill={theme.palette.background.paper} />

            <Group left={0} top={0}>
              {/* shared vertical step grid */}
              <GridColumns
                top={m.top}
                scale={stepScale}
                height={innerHeight}
                strokeDasharray="1,3"
                stroke={theme.palette.divider}
                strokeOpacity={0.35}
                pointerEvents="none"
              />

              {/* Smooth white-to-purple background wash ONLY where local divergence from surrounding trajectories is strong */}
              {divergenceWashLayer}

              {/* === TRACK 1 (TOP): Action Glyphs === */}
              {hasActionTrack && (
                <Group>
                  <text
                    x={m.left - 6}
                    y={actionCenterY}
                    textAnchor="end"
                    dominantBaseline="middle"
                    fontSize={10}
                    fontWeight={600}
                    fill={
                      useTimelineDiffMode
                        ? DECISION_DIVERGENCE_ACCENT
                        : theme.palette.text.secondary
                    }
                  >
                    {useTimelineDiffMode ? "Action Δ" : "Actions"}
                  </text>

                  {/* Center reference rail & subtle track separator */}
                  <Line
                    from={{ x: m.left, y: actionCenterY }}
                    to={{ x: m.left + innerWidth, y: actionCenterY }}
                    stroke={theme.palette.divider}
                    strokeOpacity={0.6}
                    strokeWidth={1}
                    pointerEvents="none"
                  />
                  <Line
                    from={{ x: m.left, y: m.top + actionTrackHeight + panelGap * 0.5 }}
                    to={{ x: m.left + innerWidth, y: m.top + actionTrackHeight + panelGap * 0.5 }}
                    stroke={theme.palette.divider}
                    strokeOpacity={0.45}
                    strokeDasharray="2,3"
                    strokeWidth={1}
                    pointerEvents="none"
                  />

                  <g clipPath={`url(#${clipId})`}>
                    {actionBuckets.map((bucket) => {
                      const cx = stepScale(bucket.anchorStep);
                      if (
                        cx < m.left + glyphRMax * 0.55 ||
                        cx > m.left + innerWidth - glyphRMax * 0.55
                      ) {
                        return null;
                      }
                      const isBucketActive =
                        highlightedStep !== null &&
                        highlightedStep >= bucket.startStep &&
                        highlightedStep <= bucket.endStep;
                      const x0 = Math.max(m.left + 1, stepScale(bucket.startStep));
                      const x1 = Math.min(m.left + innerWidth - 1, stepScale(bucket.endStep));
                      const bracketY = m.top + actionTrackHeight - 1.5;

                      return (
                        <React.Fragment key={bucket.key}>
                          {bucketSize > 1 && x1 - x0 > 6 ? (
                            <g opacity={isBucketActive ? 0.95 : 0.45} pointerEvents="none">
                              <line
                                x1={x0}
                                y1={bracketY}
                                x2={x1}
                                y2={bracketY}
                                stroke={
                                  isBucketActive
                                    ? theme.palette.info.main
                                    : theme.palette.text.secondary
                                }
                                strokeWidth={isBucketActive ? 1.5 : 1}
                              />
                              <line
                                x1={x0}
                                y1={bracketY - 2.5}
                                x2={x0}
                                y2={bracketY + 1}
                                stroke={
                                  isBucketActive
                                    ? theme.palette.info.main
                                    : theme.palette.text.secondary
                                }
                                strokeWidth={1}
                              />
                              <line
                                x1={x1}
                                y1={bracketY - 2.5}
                                x2={x1}
                                y2={bracketY + 1}
                                stroke={
                                  isBucketActive
                                    ? theme.palette.info.main
                                    : theme.palette.text.secondary
                                }
                                strokeWidth={1}
                              />
                            </g>
                          ) : (
                            <line
                              x1={cx}
                              y1={actionCenterY + glyphRZero}
                              x2={cx}
                              y2={m.top + actionTrackHeight + 2}
                              stroke={
                                isBucketActive
                                  ? theme.palette.info.main
                                  : alpha(theme.palette.text.secondary, 0.3)
                              }
                              strokeWidth={isBucketActive ? 1.4 : 0.9}
                              pointerEvents="none"
                            />
                          )}
                          <ZStarDGlyphGroup
                            cx={cx}
                            cy={actionCenterY}
                            geometry={bucket.geometry}
                            highlighted={isBucketActive}
                            highlightStrength={
                              useTimelineDiffMode ? bucket.divergenceStrength : 0
                            }
                            highlightColor={
                              isBucketActive
                                ? theme.palette.info.main
                                : DECISION_DIVERGENCE_ACCENT
                            }
                          />
                        </React.Fragment>
                      );
                    })}
                  </g>
                </Group>
              )}

              {/* === TRACKS 2 & 3 (Reward + Uncertainty + X-Axis, memoized) === */}
              {staticMetricTracks}

              {/* Mini zoom position scrollbar at the bottom when zoomed in */}
              {isZoomed && maxStep > 0 && (
                <g pointerEvents="none">
                  <rect
                    x={m.left}
                    y={height - 4}
                    width={innerWidth}
                    height={3}
                    rx={1.5}
                    fill={alpha(theme.palette.text.secondary, 0.16)}
                  />
                  <rect
                    x={m.left + (effectiveDomain[0] / maxStep) * innerWidth}
                    y={height - 4}
                    width={Math.max(8, ((effectiveDomain[1] - effectiveDomain[0]) / maxStep) * innerWidth)}
                    height={3}
                    rx={1.5}
                    fill={theme.palette.primary.main}
                  />
                </g>
              )}

              {/* crosshair */}
              {highlightedStep !== null &&
                highlightedStep >= 0 &&
                highlightedStep < rewards.length &&
                stepScale(highlightedStep) >= m.left &&
                stepScale(highlightedStep) <= m.left + innerWidth && (
                  <Line
                    from={{ x: stepScale(highlightedStep), y: m.top }}
                    to={{ x: stepScale(highlightedStep), y: innerHeight + m.top }}
                    stroke={theme.palette.info.dark}
                    strokeWidth={2}
                    strokeDasharray="4,4"
                    pointerEvents="none"
                  />
                )}

              {/* correction indicator */}
              {correctionInView && correctionIndicatorX !== null && (
                <polygon
                  points={`${correctionIndicatorX - 6},${correctionIndicatorBaseY} ${correctionIndicatorX + 6},${correctionIndicatorBaseY} ${correctionIndicatorX},${correctionIndicatorTipY}`}
                  fill={theme.palette.info.main}
                  stroke={alpha(theme.palette.background.paper, 0.9)}
                  strokeWidth={1}
                  pointerEvents="none"
                />
              )}
            </Group>

            {/* interaction layer (hover scrub, click-to-select, drag-to-pan when zoomed, double-click reset) */}
            <Bar
              x={m.left}
              y={m.top}
              width={innerWidth}
              height={innerHeight}
              fill="transparent"
              onTouchStart={updateHoverFromPointer}
              onTouchMove={updateHoverFromPointer}
              onTouchEnd={() => {
                hoverStepRef.current = null;
                tooltipVisibleRef.current = false;
                hideTooltip();
                setHoverStep(null);
                onStepHover?.(null);
              }}
              onMouseDown={handleMouseDown}
              onMouseMove={updateHoverFromPointer}
              onMouseUp={endDrag}
              onClick={handleClick}
              onDoubleClick={() => {
                if (isZoomed) setViewDomain(null);
              }}
              onMouseLeave={() => {
                endDrag();
                hoverStepRef.current = null;
                tooltipVisibleRef.current = false;
                hideTooltip();
                setHoverStep(null);
                onStepHover?.(null);
              }}
              style={{
                cursor: interactionLocked
                  ? "default"
                  : isZoomed && dragStateRef.current.active
                    ? "grabbing"
                    : "pointer",
              }}
            />
          </svg>

          {/* Rich Single-Step Tooltip with exact Z-StarD Mini-Glyph + Action Values */}
          {tooltipData && (
            <TooltipWithBounds
              key={`timeline-tooltip-${selectedEpisode}-${tooltipData.index}`}
              top={tooltipTop - 12}
              left={tooltipLeft + 12}
              style={{
                ...defaultStyles,
                backgroundColor: theme.palette.background.paper,
                color: theme.palette.text.primary,
                border: `1px solid ${theme.palette.divider}`,
                padding: "8px 10px",
                zIndex: 1200,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                {tooltipActionInfo && (
                  <svg width={34} height={34} viewBox="-17 -17 34 34" style={{ flexShrink: 0 }}>
                    <ZStarDGlyphGroup cx={0} cy={0} geometry={tooltipActionInfo.geometry} />
                  </svg>
                )}
                <div>
                  <div style={{ fontWeight: 700, fontSize: 12 }}>Step {tooltipData.index}</div>
                  <div style={{ color: theme.palette.success.main, fontSize: 11.5 }}>
                    Reward: {tooltipData.value.toFixed(3)}
                  </div>
                  {tooltipData.uncertainty !== undefined && (
                    <div style={{ color: theme.palette.warning.main, fontSize: 11.5 }}>
                      Uncertainty: {tooltipData.uncertainty.toFixed(3)}
                    </div>
                  )}
                  {tooltipActionInfo?.stepDivRec &&
                    tooltipActionInfo.stepDivRec.neighborEpisodeCount > 0 && (
                      <div
                        style={{
                          color: DECISION_DIVERGENCE_ACCENT,
                          fontWeight: 600,
                          fontSize: 11,
                          marginTop: 1,
                        }}
                      >
                        Local Δ:{" "}
                        {Math.round(tooltipActionInfo.stepDivRec.combinedDivergence * 100)}% (Act{" "}
                        {Math.round(tooltipActionInfo.stepDivRec.actionDivergence * 100)}% · Trans{" "}
                        {Math.round(tooltipActionInfo.stepDivRec.transitionDivergence * 100)}% vs.{" "}
                        {tooltipActionInfo.stepDivRec.neighborEpisodeCount} ep)
                      </div>
                    )}
                </div>
              </div>

              {tooltipActionInfo && tooltipActionInfo.items.length > 0 && (
                <div
                  style={{
                    borderTop: `1px solid ${theme.palette.divider}`,
                    paddingTop: 4,
                    marginTop: 2,
                    display: "flex",
                    flexDirection: "column",
                    gap: 2,
                    fontSize: 11,
                  }}
                >
                  {tooltipActionInfo.items.map((item, idx) => (
                    <div
                      key={idx}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 10,
                      }}
                    >
                      <span style={{ color: theme.palette.text.secondary }}>{item.label}:</span>
                      <strong style={{ color: item.color, fontFamily: "monospace" }}>
                        {item.valueText}
                      </strong>
                    </div>
                  ))}
                  {tooltipActionInfo.rawItems && tooltipActionInfo.rawItems.length > 0 && (
                    <div
                      style={{
                        marginTop: 2,
                        paddingTop: 2,
                        borderTop: `1px dashed ${theme.palette.divider}`,
                        color: theme.palette.text.secondary,
                        fontSize: 10.2,
                      }}
                    >
                      Raw:{" "}
                      {tooltipActionInfo.rawItems
                        .map((ri) => `${ri.label}=${ri.valueText}`)
                        .join(", ")}
                    </div>
                  )}
                </div>
              )}
            </TooltipWithBounds>
          )}

          {/* Legend */}
          <Box
            sx={
              variant === "overlay"
                ? {
                    position: "absolute",
                    top: 8,
                    right: 28,
                    display: "flex",
                    gap: 1.5,
                    fontSize: "12px",
                  }
                : {
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 1.75,
                    fontSize: "12px",
                    mt: 0.5,
                    justifyContent: "flex-end",
                  }
            }
          >
            {hasActionTrack && (useTimelineDiffMode || resolvedSpec?.kind !== "discrete") && (
              <>
                <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
                  <Box
                    sx={{
                      width: 10,
                      height: 10,
                      bgcolor: ZSTARD_POSITIVE_FILL,
                      border: `1px solid ${ZSTARD_RING_STROKE}`,
                      borderRadius: "2px",
                    }}
                  />
                  <Typography variant="caption">
                    {useTimelineDiffMode ? "+Δ vs. nearby (out)" : "Action + (out)"}
                  </Typography>
                </Box>
                <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
                  <Box
                    sx={{
                      width: 10,
                      height: 10,
                      bgcolor: ZSTARD_NEGATIVE_FILL,
                      border: `1px solid ${ZSTARD_RING_STROKE}`,
                      borderRadius: "2px",
                    }}
                  />
                  <Typography variant="caption">
                    {useTimelineDiffMode ? "−Δ vs. nearby (in)" : "Action − (in)"}
                  </Typography>
                </Box>
              </>
            )}
            {isDiffMode && epDivSteps && epDivSteps.length > 0 && (
              <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
                <Box
                  sx={{
                    width: 16,
                    height: 10,
                    background: `linear-gradient(90deg, #ffffff 0%, ${alpha(
                      DECISION_DIVERGENCE_ACCENT,
                      0.45
                    )} 100%)`,
                    border: `1px solid ${alpha(DECISION_DIVERGENCE_ACCENT, 0.65)}`,
                    borderRadius: "2px",
                  }}
                />
                <Typography variant="caption">Local Divergence (vs. nearby)</Typography>
              </Box>
            )}
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
              <Box sx={{ width: 12, height: 12, bgcolor: theme.palette.success.main, opacity: 0.9 }} />
              <Typography variant="caption">Predicted Reward</Typography>
            </Box>
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
              <Box sx={{ width: 12, height: 12, bgcolor: theme.palette.warning.main, opacity: 0.9 }} />
              <Typography variant="caption">Uncertainty</Typography>
            </Box>
          </Box>
        </Box>
      </Box>
    );
  }
);

export default TimelineComponent;
