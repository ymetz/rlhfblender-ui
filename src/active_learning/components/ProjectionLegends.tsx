import React, { useMemo, useState } from 'react';
import * as d3 from 'd3';
import { Box, Collapse, IconButton, Typography } from '@mui/material';
import { styled } from '@mui/material/styles';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import {
    DEFAULT_VSUP_COLOR_SCALE,
    VsupColorScaleId,
    interpolateVsupBaseRgb,
} from '../utils/vsupColors';
import {
    ActionSpaceSpec,
    computeZStarDSvgGeometry,
    DECISION_DIVERGENCE_ACCENT,
    DEFAULT_UNSELECTED_TRAJECTORY_STYLE,
    getStarSpokeAngle,
    NEUTRAL_TRAJECTORY_COLOR,
    UnselectedTrajectoryStyle,
    ZSTARD_NEGATIVE_FILL,
    ZSTARD_POSITIVE_FILL,
    ZSTARD_RING_STROKE,
} from '../utils/actionEdgeEncoding';
import { ActionGlyphEncodingMode } from '../utils/trajectoryDifference';

interface ColorLegendProps {
    minMax: [number, number] | null;
    width?: number;
    title: string;
    colorScale?: VsupColorScaleId;
    showContours?: boolean;
}

interface GlyphLegendProps {
    actionSpec?: ActionSpaceSpec | null;
    encodingMode?: ActionGlyphEncodingMode;
    showDecisionPoints?: boolean;
    unselectedTrajectoryStyle?: UnselectedTrajectoryStyle;
}

const LegendContainer = styled(Box)(({ theme }) => ({
    position: 'absolute',
    bottom: theme.spacing(2),
    width: '220px',
    backgroundColor: 'rgba(255, 255, 255, 0.92)',
    padding: theme.spacing(1),
    borderRadius: theme.shape.borderRadius,
    boxShadow: '0 2px 8px rgba(0, 0, 0, 0.12)',
}));

export const ObjectLegend = styled(LegendContainer)(({ theme }) => ({
    right: theme.spacing(1),
    zIndex: 15,
    width: '224px',
}));

export const GlyphLegend = styled(LegendContainer)(({ theme }) => ({
    left: theme.spacing(1),
    zIndex: 15,
    width: '216px',
    maxHeight: '56vh',
    overflowY: 'auto',
}));

export const ColorLegend: React.FC<ColorLegendProps> = ({
    minMax,
    title,
    colorScale = DEFAULT_VSUP_COLOR_SCALE,
    showContours = false,
}) => {
    const [expanded, setExpanded] = useState(true);

    const swatchW = 160;
    const swatchH = 88;
    const numTiers = 4; // 8 -> 4 -> 2 -> 1 hierarchical VSUP tree from top (high certainty) to bottom (uncertain)
    const leafBins = 1 << (numTiers - 1); // 8

    const vsupCells = useMemo(() => {
        const leafLabs = Array.from({ length: leafBins }, (_, i) => {
            const v = (i + 0.5) / leafBins;
            const [r, g, b] = interpolateVsupBaseRgb(v, colorScale);
            return d3.lab(d3.rgb(r, g, b));
        });

        const rowH = swatchH / numTiers;
        const cells: Array<{
            key: string;
            x: number;
            y: number;
            w: number;
            h: number;
            fill: string;
        }> = [];

        for (let tier = 0; tier < numTiers; tier += 1) {
            const cols = 1 << (numTiers - 1 - tier); // 8, 4, 2, 1
            const leavesPerCell = leafBins / cols;
            const cellW = swatchW / cols;
            // tier = 0 (top) -> u = 0 (highest certainty); tier = 3 (bottom) -> u = 1 (lowest certainty)
            const u = numTiers > 1 ? tier / (numTiers - 1) : 0;
            const lightnessPull = 0.68 * Math.pow(u, 1.05);
            const chromaKeep = 1 - 0.72 * Math.pow(u, 0.95);

            for (let col = 0; col < cols; col += 1) {
                let sumL = 0;
                let sumA = 0;
                let sumB = 0;
                const startLeaf = col * leavesPerCell;
                for (let k = 0; k < leavesPerCell; k += 1) {
                    const lab = leafLabs[startLeaf + k];
                    sumL += lab.l;
                    sumA += lab.a;
                    sumB += lab.b;
                }
                const meanL = sumL / leavesPerCell;
                const meanA = sumA / leavesPerCell;
                const meanB = sumB / leavesPerCell;

                const outL = meanL * (1 - lightnessPull) + 79 * lightnessPull;
                const outA = meanA * chromaKeep;
                const outB = meanB * chromaKeep;

                cells.push({
                    key: `vsup-${tier}-${col}`,
                    x: col * cellW,
                    y: tier * rowH,
                    w: cellW,
                    h: rowH,
                    fill: d3.lab(outL, outA, outB).formatHex(),
                });
            }
        }

        return cells;
    }, [colorScale, leafBins]);

    if (!minMax) return null;

    const midVal = 0.5 * (minMax[0] + minMax[1]);
    const formatTick = (val: number) => {
        const absV = Math.abs(val);
        if (absV >= 100) return val.toFixed(0);
        if (absV >= 10) return val.toFixed(1);
        return val.toFixed(2);
    };

    const contourLevels = [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875];

    return (
        <Box>
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <Typography variant="caption" fontWeight="bold" sx={{ color: '#1f2937', lineHeight: 1.2 }}>
                    {title}
                </Typography>
                <IconButton
                    size="small"
                    onClick={() => setExpanded((prev) => !prev)}
                    sx={{
                        p: 0.25,
                        transform: expanded ? 'rotate(180deg)' : 'rotate(0deg)',
                        transition: 'transform 0.2s ease',
                    }}
                    aria-label={expanded ? 'Collapse reward legend' : 'Expand reward legend'}
                >
                    <ExpandMoreIcon fontSize="small" />
                </IconButton>
            </Box>

            <Collapse in={expanded} collapsedSize={0}>
                <Box sx={{ pt: 0.6, display: 'flex', flexDirection: 'column', gap: 0.75 }}>
                    {/* 2D Hierarchical VSUP Tree Grid Swatch + Axes (High Certainty on top) */}
                    <Box sx={{ display: 'flex', alignItems: 'stretch', gap: 0.6 }}>
                        {/* Y-axis labels: Confident (top) <- Certainty ↑ <- Uncertain (bottom) */}
                        <Box
                            sx={{
                                display: 'flex',
                                flexDirection: 'column',
                                justifyContent: 'space-between',
                                alignItems: 'flex-end',
                                width: 42,
                                py: 0.1,
                                flexShrink: 0,
                            }}
                        >
                            <Typography variant="caption" sx={{ fontSize: '9.5px', color: '#1e293b', fontWeight: 600, lineHeight: 1 }}>
                                Conf.
                            </Typography>
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.2 }}>
                                <svg width="7" height="28" viewBox="0 0 7 28" style={{ display: 'block', flexShrink: 0 }}>
                                    <line x1="3.5" y1="26" x2="3.5" y2="4" stroke="#334155" strokeWidth="1.2" strokeLinecap="round" />
                                    <polygon points="3.5,1 0.8,5.5 6.2,5.5" fill="#334155" />
                                </svg>
                                <Typography
                                    variant="caption"
                                    sx={{
                                        fontSize: '8.8px',
                                        fontWeight: 700,
                                        color: '#334155',
                                        lineHeight: 1,
                                        writingMode: 'vertical-rl',
                                        transform: 'rotate(180deg)',
                                    }}
                                >
                                    Certainty
                                </Typography>
                            </Box>
                            <Typography variant="caption" sx={{ fontSize: '9.5px', color: '#475569', lineHeight: 1 }}>
                                Uncert.
                            </Typography>
                        </Box>

                        <Box sx={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
                            <svg
                                width={swatchW}
                                height={swatchH}
                                viewBox={`0 0 ${swatchW} ${swatchH}`}
                                style={{
                                    width: `${swatchW}px`,
                                    height: `${swatchH}px`,
                                    borderRadius: 3,
                                    border: '1px solid #475569',
                                    display: 'block',
                                    overflow: 'hidden',
                                }}
                            >
                                {vsupCells.map((cell) => (
                                    <rect
                                        key={cell.key}
                                        x={cell.x}
                                        y={cell.y}
                                        width={cell.w}
                                        height={cell.h}
                                        fill={cell.fill}
                                        stroke="rgba(255, 255, 255, 0.38)"
                                        strokeWidth="0.7"
                                    />
                                ))}
                                {showContours &&
                                    contourLevels.map((lvl) => {
                                        const xPos = lvl * swatchW;
                                        return (
                                            <line
                                                key={`contour-${lvl}`}
                                                x1={xPos}
                                                y1={0}
                                                x2={xPos}
                                                y2={swatchH * 0.75}
                                                stroke="rgba(20, 31, 46, 0.48)"
                                                strokeWidth="1"
                                                strokeDasharray="2,1.5"
                                            />
                                        );
                                    })}
                            </svg>
                            <Box
                                sx={{
                                    display: 'flex',
                                    justifyContent: 'space-between',
                                    width: `${swatchW}px`,
                                    mt: 0.3,
                                }}
                            >
                                <Typography variant="caption" sx={{ fontSize: '9.5px', color: '#334155', fontFamily: 'monospace' }}>
                                    {formatTick(minMax[0])}
                                </Typography>
                                <Typography variant="caption" sx={{ fontSize: '9.5px', color: '#64748b', fontFamily: 'monospace' }}>
                                    {formatTick(midVal)}
                                </Typography>
                                <Typography variant="caption" sx={{ fontSize: '9.5px', color: '#334155', fontFamily: 'monospace' }}>
                                    {formatTick(minMax[1])}
                                </Typography>
                            </Box>
                            <Typography
                                variant="caption"
                                sx={{
                                    width: `${swatchW}px`,
                                    textAlign: 'center',
                                    fontSize: '9.8px',
                                    fontWeight: 700,
                                    color: '#1f2937',
                                    lineHeight: 1.15,
                                    mt: 0.1,
                                }}
                            >
                                Predicted Reward →
                            </Typography>
                        </Box>
                    </Box>
                </Box>
            </Collapse>
        </Box>
    );
};

export const Legend: React.FC<GlyphLegendProps> = ({
    actionSpec = null,
    encodingMode = 'difference',
    showDecisionPoints = true,
    unselectedTrajectoryStyle = DEFAULT_UNSELECTED_TRAJECTORY_STYLE,
}) => {
    const [expanded, setExpanded] = useState(true);
    const isDiffMode = encodingMode === 'difference';

    // Build an environment-matched illustrative action glyph so the legend only shows
    // lobes on dimensions that actually exist in `actionSpec` (e.g. only Top & Right for 2D actions)
    const legendGlyphGeometry = useMemo(() => {
        const displayDims = actionSpec ? Math.min(Math.max(1, actionSpec.numDims), 8) : 3;
        if (!isDiffMode && actionSpec?.kind === 'discrete') {
            const discVals: Array<number | null> = Array.from({ length: displayDims }, (_, idx) =>
                idx === 0 ? 0.85 : idx === 1 ? 0.52 : null
            );
            return computeZStarDSvgGeometry(discVals, false, 7.8, 2.2, 18.5, actionSpec.colors);
        }

        const signed = isDiffMode || (actionSpec?.hasNegativeBounds ?? true);
        const demoVals: Array<number | null> = Array.from({ length: displayDims }, (_, idx) => {
            if (idx === 0) return 0.82;
            if (idx === 1) return signed ? -0.72 : 0.48;
            if (idx === 2) return 0.56;
            return 0;
        });
        return computeZStarDSvgGeometry(demoVals, signed, signed ? 9.6 : 7.6, 2.5, 19.0);
    }, [actionSpec, isDiffMode]);

    return (
        <Box>
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <Typography variant="caption" fontWeight="bold" sx={{ color: '#1f2937' }}>
                    Legend
                </Typography>
                <IconButton
                    size="small"
                    onClick={() => setExpanded((prev) => !prev)}
                    sx={{
                        p: 0.25,
                        transform: expanded ? 'rotate(180deg)' : 'rotate(0deg)',
                        transition: 'transform 0.2s ease',
                    }}
                    aria-label={expanded ? 'Collapse legend' : 'Expand legend'}
                >
                    <ExpandMoreIcon fontSize="small" />
                </IconButton>
            </Box>
            <Collapse in={expanded} collapsedSize={0}>
                <Box sx={{ pt: 0.5, display: 'flex', flexDirection: 'column', gap: 0.75 }}>
                    {/* Core trajectory & state markers */}
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25 }}>
                        <svg width="28" height="18" viewBox="-14 -9 28 18">
                            <polygon
                                points="-6,-6 6,0 -6,6"
                                fill="#262626"
                                stroke="#1f2937"
                                strokeWidth="1.5"
                            />
                        </svg>
                        <Typography variant="caption" sx={{ color: '#333333', fontSize: '11.5px' }}>
                            Start state
                        </Typography>
                    </Box>

                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25 }}>
                        <svg width="28" height="18" viewBox="-14 -9 28 18">
                            <defs>
                                <linearGradient id="endGlyph2dGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                                    <stop offset="0%" stopColor="#3b82f6" />
                                    <stop offset="50%" stopColor="#10b981" />
                                    <stop offset="100%" stopColor="#f59e0b" />
                                </linearGradient>
                            </defs>
                            <rect
                                x="-6"
                                y="-6"
                                width="12"
                                height="12"
                                rx="1.5"
                                fill="url(#endGlyph2dGrad)"
                                stroke="#1f2937"
                                strokeWidth="1.6"
                            />
                        </svg>
                        <Typography variant="caption" sx={{ color: '#333333', fontSize: '11.5px' }}>
                            End state (2D pos. color)
                        </Typography>
                    </Box>

                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25 }}>
                        <svg width="28" height="16" viewBox="-14 -8 28 16">
                            {unselectedTrajectoryStyle === 'episode' ? (
                                <line
                                    x1="-11"
                                    y1="0"
                                    x2="11"
                                    y2="0"
                                    stroke="url(#endGlyph2dGrad)"
                                    strokeWidth="2.6"
                                    strokeLinecap="round"
                                />
                            ) : unselectedTrajectoryStyle === 'dark' ? (
                                <line
                                    x1="-11"
                                    y1="0"
                                    x2="11"
                                    y2="0"
                                    stroke={NEUTRAL_TRAJECTORY_COLOR}
                                    strokeWidth="2.6"
                                    strokeLinecap="round"
                                />
                            ) : (
                                <>
                                    <line x1="-11" y1="0" x2="11" y2="0" stroke="#18212f" strokeWidth="3.8" strokeLinecap="round" />
                                    <line x1="-11" y1="0" x2="11" y2="0" stroke="#ffffff" strokeWidth="1.9" strokeLinecap="round" />
                                </>
                            )}
                        </svg>
                        <Typography variant="caption" sx={{ color: '#333333', fontSize: '11.5px' }}>
                            {unselectedTrajectoryStyle === 'episode'
                                ? 'Episode (2D pos. color)'
                                : 'Episode (unselected)'}
                        </Typography>
                    </Box>

                    {showDecisionPoints && (
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25 }}>
                            <svg width="28" height="22" viewBox="-14 -11 28 22">
                                {/* Trajectory segment between states */}
                                <line
                                    x1="-12.5"
                                    y1="0"
                                    x2="12.5"
                                    y2="0"
                                    stroke={NEUTRAL_TRAJECTORY_COLOR}
                                    strokeWidth="2.0"
                                    strokeLinecap="round"
                                />
                                {/* Subtle state circle with light purple filling at s_t */}
                                <circle
                                    cx="-9.2"
                                    cy="0"
                                    r="3.4"
                                    fill="#e9d5ff"
                                    stroke={DECISION_DIVERGENCE_ACCENT}
                                    strokeWidth="1.3"
                                />
                                {/* Purple-accented action glyph centered right on the line between states */}
                                <circle
                                    cx="3.5"
                                    cy="0"
                                    r="6.6"
                                    fill="rgba(233, 213, 255, 0.55)"
                                    stroke={DECISION_DIVERGENCE_ACCENT}
                                    strokeWidth="1.4"
                                />
                                <circle cx="3.5" cy="0" r="4.6" fill="#ffffff" />
                                <path
                                    d="M 0.2 -3.3 L 3.5 -7.8 L 6.8 -3.3 A 4.6 4.6 0 0 0 0.2 -3.3 Z"
                                    fill={ZSTARD_POSITIVE_FILL}
                                    stroke={ZSTARD_RING_STROKE}
                                    strokeWidth="0.65"
                                    strokeLinejoin="round"
                                />
                                <circle
                                    cx="3.5"
                                    cy="0"
                                    r="4.6"
                                    fill="none"
                                    stroke={ZSTARD_RING_STROKE}
                                    strokeWidth="0.95"
                                />
                            </svg>
                            <Typography variant="caption" sx={{ color: '#333333', fontSize: '11.5px', fontWeight: 600 }}>
                                Decision point & Δ glyph
                            </Typography>
                        </Box>
                    )}

                    {isDiffMode && (
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25 }}>
                            <svg width="28" height="16" viewBox="-14 -8 28 16">
                                <line
                                    x1="-11"
                                    y1="0"
                                    x2="7"
                                    y2="0"
                                    stroke="#334155"
                                    strokeWidth="1.7"
                                    strokeDasharray="3,2.2"
                                />
                                <polygon points="11,0 5.5,-3.2 5.5,3.2" fill="#334155" />
                            </svg>
                            <Typography variant="caption" sx={{ color: '#333333', fontSize: '11.5px' }}>
                                Nearby consensus flow
                            </Typography>
                        </Box>
                    )}

                    {/* Action glyph with solid zero-reference ring (shown on hover / select / decision points) */}
                    <Box
                        sx={{
                            mt: 0.25,
                            pt: 0.75,
                            borderTop: '1px solid rgba(0, 0, 0, 0.1)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 0.55,
                        }}
                    >
                        <Typography
                            variant="caption"
                            sx={{ fontWeight: 700, fontSize: '11px', color: '#1f2937', lineHeight: 1.2 }}
                        >
                            {isDiffMode ? 'Action Δ (vs. Nearby)' : 'Actions (Absolute)'}
                        </Typography>

                        {/* Dynamic schematic matched to the active environment's action dimensions */}
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                            <svg width="46" height="46" viewBox="-23 -23 46 46" style={{ flexShrink: 0 }}>
                                <circle cx="0" cy="0" r={legendGlyphGeometry.rZero} fill="#ffffff" />

                                {legendGlyphGeometry.lobes.map((lobe, idx) => (
                                    <React.Fragment key={`leg-lobe-${idx}`}>
                                        <path
                                            d={lobe.fillPath}
                                            fill={lobe.fill}
                                            fillRule={lobe.evenOdd ? 'evenodd' : 'nonzero'}
                                        />
                                        <path
                                            d={lobe.contourPath}
                                            fill="none"
                                            stroke={ZSTARD_RING_STROKE}
                                            strokeWidth="0.95"
                                            strokeLinejoin="round"
                                        />
                                    </React.Fragment>
                                ))}

                                {/* Solid Zero-Reference Ring + 12 o'clock tick */}
                                <circle
                                    cx="0"
                                    cy="0"
                                    r={legendGlyphGeometry.rZero}
                                    fill="none"
                                    stroke={ZSTARD_RING_STROKE}
                                    strokeWidth="1.3"
                                />
                                <line
                                    x1="0"
                                    y1={-legendGlyphGeometry.rZero - 1.5}
                                    x2="0"
                                    y2={-legendGlyphGeometry.rZero + 1.5}
                                    stroke={ZSTARD_RING_STROKE}
                                    strokeWidth="1.2"
                                />
                            </svg>
                            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.25 }}>
                                <Typography variant="caption" sx={{ fontSize: '10.2px', color: '#374151', lineHeight: 1.2 }}>
                                    {isDiffMode ? 'Solid ring = Δ0 (matches nearby)' : 'Solid ring = 0'}
                                </Typography>
                                {!isDiffMode && actionSpec?.kind === 'discrete' ? (
                                    <Typography variant="caption" sx={{ fontSize: '10px', color: '#4b5563', lineHeight: 1.2 }}>
                                        Outward wedge = action share
                                    </Typography>
                                ) : (
                                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.9 }}>
                                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.35 }}>
                                            <Box sx={{ width: 8, height: 8, bgcolor: ZSTARD_POSITIVE_FILL, border: '1px solid #1f2937', borderRadius: '1px' }} />
                                            <Typography variant="caption" sx={{ fontSize: '10px', color: '#374151' }}>
                                                {isDiffMode ? '+Δ (above)' : '+ (out)'}
                                            </Typography>
                                        </Box>
                                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.35 }}>
                                            <Box sx={{ width: 8, height: 8, bgcolor: ZSTARD_NEGATIVE_FILL, border: '1px solid #1f2937', borderRadius: '1px' }} />
                                            <Typography variant="caption" sx={{ fontSize: '10px', color: '#374151' }}>
                                                {isDiffMode ? '−Δ (below)' : '− (in)'}
                                            </Typography>
                                        </Box>
                                    </Box>
                                )}
                            </Box>
                        </Box>

                        {/* Per-dimension / per-action angular sector direction legend */}
                        {actionSpec && (
                            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.35, pl: 0.25 }}>
                                {actionSpec.labels.slice(0, 8).map((dimLabel, idx) => {
                                    const displayDims = Math.min(actionSpec.labels.length, 8);
                                    const ang = getStarSpokeAngle(idx, displayDims);
                                    const isDiscrete = actionSpec.kind === 'discrete';
                                    const indicatorColor = !isDiffMode && isDiscrete
                                        ? actionSpec.colors[idx % actionSpec.colors.length]
                                        : ZSTARD_POSITIVE_FILL;
                                    const rInner = 4.2;
                                    const rOuter = 7.6;
                                    const halfSpread = Math.PI / 4;
                                    const x0 = Math.cos(ang - halfSpread) * rInner;
                                    const y0 = Math.sin(ang - halfSpread) * rInner;
                                    const tipX = Math.cos(ang) * rOuter;
                                    const tipY = Math.sin(ang) * rOuter;
                                    const x1 = Math.cos(ang + halfSpread) * rInner;
                                    const y1 = Math.sin(ang + halfSpread) * rInner;

                                    return (
                                        <Box key={`spoke-${idx}`} sx={{ display: 'flex', alignItems: 'center', gap: 0.8 }}>
                                            <svg width="17" height="17" viewBox="-8.5 -8.5 17 17" style={{ flexShrink: 0 }}>
                                                <circle
                                                    cx="0"
                                                    cy="0"
                                                    r={rInner}
                                                    fill="#ffffff"
                                                    stroke={ZSTARD_RING_STROKE}
                                                    strokeWidth="1.0"
                                                />
                                                <path
                                                    d={`M ${x0.toFixed(2)} ${y0.toFixed(2)} L ${tipX.toFixed(2)} ${tipY.toFixed(2)} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${rInner.toFixed(2)} ${rInner.toFixed(2)} 0 0 0 ${x0.toFixed(2)} ${y0.toFixed(2)} Z`}
                                                    fill={indicatorColor}
                                                    stroke={ZSTARD_RING_STROKE}
                                                    strokeWidth="0.65"
                                                    strokeLinejoin="round"
                                                />
                                            </svg>
                                            <Typography
                                                variant="caption"
                                                sx={{
                                                    fontSize: '10.5px',
                                                    color: '#333333',
                                                    lineHeight: 1.2,
                                                    overflow: 'hidden',
                                                    textOverflow: 'ellipsis',
                                                    whiteSpace: 'nowrap',
                                                }}
                                                title={dimLabel}
                                            >
                                                {dimLabel}
                                            </Typography>
                                        </Box>
                                    );
                                })}
                            </Box>
                        )}
                    </Box>
                </Box>
            </Collapse>
        </Box>
    );
};
