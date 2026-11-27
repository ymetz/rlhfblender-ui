import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Collapse, IconButton, Tooltip, Typography } from '@mui/material';
import { alpha, styled } from '@mui/material/styles';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import {
    DEFAULT_VSUP_COLOR_SCALE,
    VSUP_COLOR_SCALE_OPTIONS,
    VsupColorScaleId,
    computeVsupConfidenceAlpha,
    interpolateVsupBaseRgb,
} from '../utils/vsupColors';
import {
    ActionSpaceSpec,
    computeZStarDSvgGeometry,
    DECISION_DIVERGENCE_ACCENT,
    DEFAULT_UNSELECTED_TRAJECTORY_STYLE,
    getStarSpokeAngle,
    NEUTRAL_TRAJECTORY_COLOR,
    UNSELECTED_TRAJECTORY_STYLE_OPTIONS,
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
    onChangeColorScale?: (next: VsupColorScaleId) => void;
    onToggleContours?: (next: boolean) => void;
}

interface GlyphLegendProps {
    actionSpec?: ActionSpaceSpec | null;
    encodingMode?: ActionGlyphEncodingMode;
    showDecisionPoints?: boolean;
    unselectedTrajectoryStyle?: UnselectedTrajectoryStyle;
    onChangeUnselectedTrajectoryStyle?: (next: UnselectedTrajectoryStyle) => void;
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
    onChangeColorScale,
    onToggleContours,
}) => {
    const [expanded, setExpanded] = useState(true);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    const swatchW = 156;
    const swatchH = 74;

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || !minMax) return;

        const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
        const pxW = Math.round(swatchW * dpr);
        const pxH = Math.round(swatchH * dpr);
        canvas.width = pxW;
        canvas.height = pxH;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const imgData = ctx.createImageData(pxW, pxH);
        const buf = imgData.data;
        const checkerPx = Math.max(4, Math.round(8 * dpr));
        const contourLevels = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];

        for (let py = 0; py < pxH; py += 1) {
            // Top row (py = 0) is u = 1 (uncertain); bottom row (py = pxH - 1) is u = 0 (confident)
            const u = pxH > 1 ? 1 - py / (pxH - 1) : 0;
            const fillAlpha = computeVsupConfidenceAlpha(u);
            const confContourWeight = Math.pow(Math.max(0, 1 - u), 1.4);

            for (let px = 0; px < pxW; px += 1) {
                const v = pxW > 1 ? px / (pxW - 1) : 0.5;
                const [r, g, b] = interpolateVsupBaseRgb(v, colorScale);

                // Subtle micro-checkerboard backdrop to make RGBA confidence transparency clear
                const isEvenCell = (Math.floor(px / checkerPx) + Math.floor(py / checkerPx)) % 2 === 0;
                const bg = isEvenCell ? 253 : 228;

                let fgR = r;
                let fgG = g;
                let fgB = b;
                let fgA = fillAlpha;

                if (showContours) {
                    let minDistPx = Infinity;
                    for (let k = 0; k < contourLevels.length; k += 1) {
                        const dPx = Math.abs(v - contourLevels[k]) * (pxW - 1);
                        if (dPx < minDistPx) minDistPx = dPx;
                    }
                    const lineStrength = Math.max(0, Math.min(1, 1.1 * dpr - minDistPx));
                    if (lineStrength > 0) {
                        const strokeA = 0.52 * lineStrength * confContourWeight;
                        const outA = strokeA + fgA * (1 - strokeA);
                        if (outA > 1e-6) {
                            fgR = Math.round((20 * strokeA + fgR * fgA * (1 - strokeA)) / outA);
                            fgG = Math.round((31 * strokeA + fgG * fgA * (1 - strokeA)) / outA);
                            fgB = Math.round((46 * strokeA + fgB * fgA * (1 - strokeA)) / outA);
                            fgA = outA;
                        }
                    }
                }

                const outR = Math.round(fgA * fgR + (1 - fgA) * bg);
                const outG = Math.round(fgA * fgG + (1 - fgA) * bg);
                const outB = Math.round(fgA * fgB + (1 - fgA) * bg);

                const offset = (py * pxW + px) * 4;
                buf[offset] = outR;
                buf[offset + 1] = outG;
                buf[offset + 2] = outB;
                buf[offset + 3] = 255;
            }
        }

        ctx.putImageData(imgData, 0, 0);
    }, [minMax, colorScale, showContours]);

    if (!minMax) return null;

    const midVal = 0.5 * (minMax[0] + minMax[1]);
    const formatTick = (val: number) => {
        const absV = Math.abs(val);
        if (absV >= 100) return val.toFixed(0);
        if (absV >= 10) return val.toFixed(1);
        return val.toFixed(2);
    };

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
                    {/* 2D Continuous RGBA Opacity VSUP Swatch + Axes */}
                    <Box sx={{ display: 'flex', alignItems: 'stretch', gap: 0.6 }}>
                        {/* Y-axis labels: Uncertain (top) -> Confident (bottom) */}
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
                            <Typography variant="caption" sx={{ fontSize: '9.5px', color: '#475569', lineHeight: 1 }}>
                                Uncert.
                            </Typography>
                            <Typography
                                variant="caption"
                                sx={{
                                    fontSize: '9px',
                                    fontWeight: 700,
                                    color: '#334155',
                                    lineHeight: 1,
                                    writingMode: 'vertical-rl',
                                    transform: 'rotate(180deg)',
                                }}
                            >
                                Opacity ↑
                            </Typography>
                            <Typography variant="caption" sx={{ fontSize: '9.5px', color: '#1e293b', fontWeight: 600, lineHeight: 1 }}>
                                Conf.
                            </Typography>
                        </Box>

                        <Box sx={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
                            <canvas
                                ref={canvasRef}
                                style={{
                                    width: `${swatchW}px`,
                                    height: `${swatchH}px`,
                                    borderRadius: 3,
                                    border: '1px solid #475569',
                                    display: 'block',
                                }}
                            />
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

                    {/* Quick Color Scale & Contour Selector */}
                    {onChangeColorScale && (
                        <Box
                            sx={{
                                pt: 0.6,
                                borderTop: '1px solid rgba(0, 0, 0, 0.08)',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 0.45,
                            }}
                        >
                            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                                <Typography variant="caption" sx={{ fontSize: '9.8px', fontWeight: 700, color: '#374151' }}>
                                    Color Scale
                                </Typography>
                                {onToggleContours && (
                                    <Tooltip title="Toggle confidence-fading iso-reward contour lines">
                                        <Box
                                            component="button"
                                            type="button"
                                            onClick={() => onToggleContours(!showContours)}
                                            sx={{
                                                border: `1px solid ${showContours ? '#334155' : '#cbd5e1'}`,
                                                bgcolor: showContours ? alpha('#334155', 0.1) : 'transparent',
                                                color: showContours ? '#1e293b' : '#64748b',
                                                borderRadius: 0.75,
                                                px: 0.6,
                                                py: 0.1,
                                                fontSize: '9px',
                                                fontWeight: 600,
                                                cursor: 'pointer',
                                            }}
                                        >
                                            Contours {showContours ? 'On' : 'Off'}
                                        </Box>
                                    </Tooltip>
                                )}
                            </Box>
                            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 0.45 }}>
                                {VSUP_COLOR_SCALE_OPTIONS.map((opt) => {
                                    const active = opt.id === colorScale;
                                    return (
                                        <Tooltip key={opt.id} title={`${opt.label}: ${opt.description}`} placement="top">
                                            <Box
                                                component="button"
                                                type="button"
                                                onClick={() => onChangeColorScale(opt.id)}
                                                sx={{
                                                    p: 0.35,
                                                    borderRadius: 0.75,
                                                    cursor: 'pointer',
                                                    border: active ? '1.5px solid #0f172a' : '1px solid #cbd5e1',
                                                    bgcolor: active ? 'rgba(15, 23, 42, 0.06)' : '#ffffff',
                                                    display: 'flex',
                                                    flexDirection: 'column',
                                                    alignItems: 'center',
                                                    gap: 0.25,
                                                }}
                                            >
                                                <Box
                                                    sx={{
                                                        width: '100%',
                                                        height: 6,
                                                        borderRadius: 0.4,
                                                        background: opt.gradientCss,
                                                    }}
                                                />
                                                <Typography
                                                    variant="caption"
                                                    sx={{
                                                        fontSize: '8.5px',
                                                        fontWeight: active ? 700 : 500,
                                                        color: active ? '#0f172a' : '#475569',
                                                        lineHeight: 1,
                                                        whiteSpace: 'nowrap',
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
                    )}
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
    onChangeUnselectedTrajectoryStyle,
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

                    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.45 }}>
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
                        {onChangeUnselectedTrajectoryStyle && (
                            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 0.45 }}>
                                {(
                                    [
                                        { id: 'light', shortLabel: 'White' },
                                        { id: 'episode', shortLabel: 'Colored' },
                                        { id: 'dark', shortLabel: 'Black' },
                                    ] as Array<{ id: UnselectedTrajectoryStyle; shortLabel: string }>
                                ).map((item) => {
                                    const fullOpt = UNSELECTED_TRAJECTORY_STYLE_OPTIONS.find((o) => o.id === item.id);
                                    const active = unselectedTrajectoryStyle === item.id;
                                    return (
                                        <Tooltip key={item.id} title={fullOpt?.description ?? item.shortLabel} placement="top">
                                            <Box
                                                component="button"
                                                type="button"
                                                onClick={() => onChangeUnselectedTrajectoryStyle(item.id)}
                                                sx={{
                                                    py: 0.3,
                                                    px: 0.4,
                                                    borderRadius: 0.75,
                                                    cursor: 'pointer',
                                                    border: active ? '1.5px solid #0f172a' : '1px solid #cbd5e1',
                                                    bgcolor: active ? 'rgba(15, 23, 42, 0.08)' : '#ffffff',
                                                    fontSize: '9px',
                                                    fontWeight: active ? 700 : 500,
                                                    color: active ? '#0f172a' : '#475569',
                                                    lineHeight: 1.1,
                                                }}
                                            >
                                                {item.shortLabel}
                                            </Box>
                                        </Tooltip>
                                    );
                                })}
                            </Box>
                        )}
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
