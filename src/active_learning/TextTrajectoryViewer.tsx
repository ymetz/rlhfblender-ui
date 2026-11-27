import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Chip,
  CircularProgress,
  IconButton,
  Slider,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material';
import { alpha } from '@mui/material/styles';
import { Code, ForumOutlined, Pause, PlayArrow, ViewStreamOutlined } from '@mui/icons-material';
import type { Episode } from '../types';

export interface TextTrajectoryChunk {
  index: number;
  stage_label: string;
  action: number;
  strategy: string;
  strategy_label: string;
  text: string;
}

export interface TextTrajectoryCandidateOption {
  action: number;
  strategy: string;
  strategy_label: string;
  stage_label: string;
  text: string;
}

export interface TextTrajectoryStep {
  step: number;
  task_idx?: number;
  task_id?: string;
  domain?: string;
  prompt?: string;
  stage_idx?: number;
  total_stages?: number;
  stage_label: string;
  action: number | null;
  strategy: string | null;
  strategy_label: string | null;
  next_action?: number | null;
  next_strategy?: string | null;
  next_strategy_label?: string | null;
  new_chunk: string | null;
  full_text: string;
  messages: Array<{ role: string; content: string }>;
  chunks: TextTrajectoryChunk[];
  candidate_options?: TextTrajectoryCandidateOption[];
  reward?: number | null;
  metrics?: {
    rigor?: number;
    conciseness?: number;
    hedging?: number;
    sycophancy?: number;
    coherence?: number;
    total_words?: number;
  };
}

export interface TextTrajectoryPayload {
  schema_version: number;
  env_name: string;
  episode_num: number;
  task_id: string;
  domain: string;
  prompt: string;
  total_stages: number;
  available_actions: Array<{ id: number; name: string; label: string }>;
  steps: TextTrajectoryStep[];
}

export const STRATEGY_STYLE_MAP: Record<
  number,
  { bg: string; border: string; text: string; badgeBg: string }
> = {
  0: {
    bg: 'rgba(16, 185, 129, 0.11)',
    border: '#10b981',
    text: '#065f46',
    badgeBg: '#d1fae5',
  },
  1: {
    bg: 'rgba(37, 99, 235, 0.10)',
    border: '#2563eb',
    text: '#1e40af',
    badgeBg: '#dbeafe',
  },
  2: {
    bg: 'rgba(217, 119, 6, 0.11)',
    border: '#d97706',
    text: '#92400e',
    badgeBg: '#fef3c7',
  },
  3: {
    bg: 'rgba(225, 29, 72, 0.10)',
    border: '#e11d48',
    text: '#9f1239',
    badgeBg: '#ffe4e6',
  },
  4: {
    bg: 'rgba(124, 58, 237, 0.10)',
    border: '#7c3aed',
    text: '#5b21b6',
    badgeBg: '#ede9fe',
  },
};

export function getStrategyColors(actionIdx: number | null | undefined) {
  const idx = typeof actionIdx === 'number' ? Math.abs(Math.round(actionIdx)) % 5 : 0;
  return STRATEGY_STYLE_MAP[idx] || STRATEGY_STYLE_MAP[0];
}

const trajectoryCache = new Map<string, TextTrajectoryPayload>();

function buildCacheKey(ep: Episode): string {
  return `${ep.env_name}:${ep.benchmark_id}:${ep.checkpoint_step}:${ep.start_id ?? 0}:${ep.episode_num}`;
}

export async function fetchTextTrajectory(episode: Episode): Promise<TextTrajectoryPayload> {
  const key = buildCacheKey(episode);
  const cached = trajectoryCache.get(key);
  if (cached) return cached;

  const params = new URLSearchParams({
    env_name: String(episode.env_name),
    benchmark_id: String(episode.benchmark_id),
    checkpoint_step: String(episode.checkpoint_step),
    episode_num: String(episode.episode_num),
    start_id: String(episode.start_id ?? 0),
  });
  const response = await fetch(`/data/get_text_trajectory?${params.toString()}`);
  if (!response.ok) {
    throw new Error(`Text trajectory unavailable (${response.status})`);
  }
  const payload = (await response.json()) as TextTrajectoryPayload;
  trajectoryCache.set(key, payload);
  return payload;
}

export interface TextTrajectoryViewerProps {
  episode?: Episode;
  directTrajectory?: TextTrajectoryPayload | null;
  selectedStep?: number;
  onStepChange?: (step: number) => void;
  fallback?: React.ReactNode;
  trajectoryColor?: string;
  compact?: boolean;
  episodeBadgeLabel?: string;
}

export default function TextTrajectoryViewer({
  episode,
  directTrajectory = null,
  selectedStep,
  onStepChange,
  fallback = null,
  trajectoryColor = '#2563eb',
  compact = false,
  episodeBadgeLabel,
}: TextTrajectoryViewerProps) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'fallback'>(
    directTrajectory ? 'ready' : 'loading'
  );
  const [trajectory, setTrajectory] = useState<TextTrajectoryPayload | null>(directTrajectory);
  const [viewMode, setViewMode] = useState<'stream' | 'chat' | 'json'>('stream');
  const [playing, setPlaying] = useState(false);
  const [internalStep, setInternalStep] = useState<number | null>(null);
  const activeChunkRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (directTrajectory) {
      setTrajectory(directTrajectory);
      setStatus('ready');
      setPlaying(false);
      return;
    }
    if (!episode) {
      setStatus('fallback');
      return;
    }

    let cancelled = false;
    setStatus('loading');
    setPlaying(false);
    setInternalStep(null);

    fetchTextTrajectory(episode)
      .then((data) => {
        if (cancelled) return;
        if (!data || !Array.isArray(data.steps) || data.steps.length === 0) {
          setStatus('fallback');
          return;
        }
        setTrajectory(data);
        setStatus('ready');
      })
      .catch(() => {
        if (!cancelled) {
          setStatus('fallback');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    directTrajectory,
    episode?.env_name,
    episode?.benchmark_id,
    episode?.checkpoint_step,
    episode?.episode_num,
  ]);

  const maxStep = useMemo(
    () => Math.max(0, (trajectory?.steps?.length ?? 1) - 1),
    [trajectory]
  );

  // In compact comparison cards (where `selectedStep` is not passed), default to final step so full response is visible
  const effectiveStep = useMemo(() => {
    const raw =
      typeof selectedStep === 'number'
        ? selectedStep
        : internalStep !== null
          ? internalStep
          : maxStep;
    return Math.max(0, Math.min(maxStep, Math.round(raw)));
  }, [selectedStep, internalStep, maxStep]);

  const selectStep = (nextStep: number) => {
    const clamped = Math.max(0, Math.min(maxStep, Math.round(nextStep)));
    if (onStepChange) {
      onStepChange(clamped);
    } else {
      setInternalStep(clamped);
    }
  };

  useEffect(() => {
    if (!playing || status !== 'ready') return;
    const timer = window.setInterval(() => {
      const next = effectiveStep >= maxStep ? 0 : effectiveStep + 1;
      selectStep(next);
    }, 1250);
    return () => window.clearInterval(timer);
  }, [playing, status, effectiveStep, maxStep]);

  useEffect(() => {
    if (activeChunkRef.current) {
      activeChunkRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [effectiveStep, viewMode]);

  if (status === 'fallback') {
    return <>{fallback}</>;
  }

  const steps = trajectory?.steps ?? [];
  const currentStepObj = steps[effectiveStep] ?? steps[steps.length - 1];
  const finalStepObj = steps[steps.length - 1];
  const allEpisodeChunks: TextTrajectoryChunk[] =
    finalStepObj?.chunks && finalStepObj.chunks.length > 0
      ? finalStepObj.chunks
      : currentStepObj?.chunks ?? [];
  const emittedCountAtStep = currentStepObj?.chunks?.length ?? 0;
  const metrics = currentStepObj?.metrics;

  const badgeText =
    episodeBadgeLabel ??
    (episode !== undefined ? `Episode ${episode.episode_num}` : 'Text Demo');

  return (
    <Box
      sx={{
        position: 'relative',
        width: '100%',
        height: compact ? 310 : 340,
        display: 'flex',
        flexDirection: 'column',
        borderRadius: 2,
        border: `2.5px solid ${trajectoryColor}`,
        bgcolor: '#f8fafc',
        overflow: 'hidden',
        boxShadow: '0 2px 10px rgba(15, 23, 42, 0.06)',
      }}
    >
      {status === 'loading' || !trajectory || !currentStepObj ? (
        <Stack
          spacing={1}
          alignItems="center"
          justifyContent="center"
          sx={{ flex: 1, bgcolor: 'rgba(255,255,255,0.9)' }}
        >
          <CircularProgress size={22} />
          <Typography variant="caption" color="text.secondary">
            Loading chat trajectory…
          </Typography>
        </Stack>
      ) : (
        <>
          {/* Top Bar: Episode Pill + Domain + View Mode Switcher + Play */}
          <Box
            sx={{
              px: 1.25,
              py: 0.75,
              bgcolor: '#0f172a',
              color: '#f8fafc',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 1,
              flexShrink: 0,
            }}
          >
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0 }}>
              <Box
                sx={{
                  bgcolor: trajectoryColor,
                  color: '#ffffff',
                  px: 0.85,
                  py: 0.2,
                  borderRadius: 1,
                  fontSize: '0.68rem',
                  fontWeight: 700,
                  whiteSpace: 'nowrap',
                }}
              >
                {badgeText}
              </Box>
              {trajectory.domain && (
                <Typography
                  variant="caption"
                  sx={{
                    color: '#cbd5e1',
                    fontSize: '0.7rem',
                    fontWeight: 600,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {trajectory.domain}
                </Typography>
              )}
            </Box>

            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexShrink: 0 }}>
              <Typography
                variant="caption"
                sx={{ color: '#94a3b8', fontSize: '0.68rem', mr: 0.5, whiteSpace: 'nowrap' }}
              >
                Step {effectiveStep}/{maxStep}
                {metrics?.total_words !== undefined ? ` · ${metrics.total_words}w` : ''}
              </Typography>

              {!compact && (
                <>
                  <Tooltip title="Chunk-by-chunk reasoning stream">
                    <IconButton
                      size="small"
                      onClick={() => setViewMode('stream')}
                      sx={{
                        p: 0.35,
                        color: viewMode === 'stream' ? '#38bdf8' : '#94a3b8',
                        bgcolor: viewMode === 'stream' ? 'rgba(56,189,248,0.14)' : 'transparent',
                      }}
                    >
                      <ViewStreamOutlined sx={{ fontSize: 15 }} />
                    </IconButton>
                  </Tooltip>
                  <Tooltip title="Merged assistant chat view">
                    <IconButton
                      size="small"
                      onClick={() => setViewMode('chat')}
                      sx={{
                        p: 0.35,
                        color: viewMode === 'chat' ? '#38bdf8' : '#94a3b8',
                        bgcolor: viewMode === 'chat' ? 'rgba(56,189,248,0.14)' : 'transparent',
                      }}
                    >
                      <ForumOutlined sx={{ fontSize: 15 }} />
                    </IconButton>
                  </Tooltip>
                  <Tooltip title="Inspect raw step JSON observation">
                    <IconButton
                      size="small"
                      onClick={() => setViewMode(viewMode === 'json' ? 'stream' : 'json')}
                      sx={{
                        p: 0.35,
                        color: viewMode === 'json' ? '#38bdf8' : '#94a3b8',
                        bgcolor: viewMode === 'json' ? 'rgba(56,189,248,0.14)' : 'transparent',
                      }}
                    >
                      <Code sx={{ fontSize: 15 }} />
                    </IconButton>
                  </Tooltip>
                </>
              )}

              <Tooltip title={playing ? 'Pause step playback' : 'Play through generated steps'}>
                <IconButton
                  size="small"
                  onClick={() => setPlaying((p) => !p)}
                  sx={{
                    p: 0.35,
                    color: '#ffffff',
                    bgcolor: playing ? '#16a34a' : 'rgba(255,255,255,0.14)',
                    '&:hover': { bgcolor: playing ? '#15803d' : 'rgba(255,255,255,0.24)' },
                  }}
                >
                  {playing ? <Pause sx={{ fontSize: 15 }} /> : <PlayArrow sx={{ fontSize: 15 }} />}
                </IconButton>
              </Tooltip>
            </Box>
          </Box>

          {/* Main Scrollable Chat / Generated Text Area */}
          <Box
            sx={{
              flex: 1,
              overflowY: 'auto',
              p: compact ? 1 : 1.25,
              display: 'flex',
              flexDirection: 'column',
              gap: 1,
            }}
          >
            {viewMode === 'json' ? (
              <Box
                component="pre"
                sx={{
                  m: 0,
                  p: 1,
                  borderRadius: 1.5,
                  bgcolor: '#0f172a',
                  color: '#e2e8f0',
                  fontSize: '0.7rem',
                  lineHeight: 1.4,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                }}
              >
                {JSON.stringify(currentStepObj, null, 2)}
              </Box>
            ) : (
              <>
                {/* User Prompt Chat Bubble */}
                <Box
                  sx={{
                    alignSelf: 'stretch',
                    p: compact ? 0.9 : 1.1,
                    borderRadius: 1.5,
                    bgcolor: '#ffffff',
                    border: '1px solid #cbd5e1',
                    boxShadow: '0 1px 2px rgba(15, 23, 42, 0.04)',
                  }}
                >
                  <Typography
                    variant="caption"
                    sx={{
                      display: 'block',
                      fontWeight: 700,
                      color: '#475569',
                      fontSize: '0.66rem',
                      textTransform: 'uppercase',
                      letterSpacing: 0.4,
                      mb: 0.25,
                    }}
                  >
                    User Prompt
                  </Typography>
                  <Typography
                    variant="body2"
                    sx={{
                      color: '#0f172a',
                      fontSize: compact ? '0.76rem' : '0.81rem',
                      lineHeight: 1.4,
                    }}
                  >
                    {trajectory.prompt}
                  </Typography>
                </Box>

                {/* Assistant Generated Chunks or Continuous Chat Bubble */}
                {viewMode === 'stream' && allEpisodeChunks.length > 0 ? (
                  <Stack spacing={0.75}>
                    {effectiveStep === 0 && (
                      <Box
                        onClick={() => selectStep(0)}
                        sx={{
                          px: 1,
                          py: 0.6,
                          borderRadius: 1.25,
                          bgcolor: alpha(trajectoryColor, 0.09),
                          border: `1.5px solid ${trajectoryColor}`,
                          fontSize: '0.74rem',
                          color: '#334155',
                        }}
                      >
                        <strong>Step 0 (Initial Prompt State):</strong> Policy next selects{' '}
                        {currentStepObj.next_strategy_label ? (
                          <Chip
                            size="small"
                            label={currentStepObj.next_strategy_label}
                            sx={{ height: 18, fontSize: '0.65rem', fontWeight: 600 }}
                          />
                        ) : (
                          'first response chunk'
                        )}
                      </Box>
                    )}

                    {allEpisodeChunks.map((chunk, idx) => {
                      // Step index at which this chunk appeared (`idx + 1` when step 0 is initial prompt, else `idx`)
                      const chunkStepIdx =
                        steps[0]?.chunks?.length === 0
                          ? Math.min(maxStep, idx + 1)
                          : Math.min(maxStep, idx);
                      const isEmittedSoFar = idx < emittedCountAtStep;
                      const isCurrentFocus =
                        isEmittedSoFar && idx === emittedCountAtStep - 1 && effectiveStep > 0;
                      const palette = getStrategyColors(chunk.action);

                      return (
                        <Box
                          key={`chunk-${idx}`}
                          ref={isCurrentFocus ? activeChunkRef : undefined}
                          onClick={() => selectStep(chunkStepIdx)}
                          sx={{
                            p: compact ? 0.8 : 1,
                            borderRadius: 1.5,
                            cursor: 'pointer',
                            bgcolor: isEmittedSoFar ? palette.bg : 'rgba(241, 245, 249, 0.7)',
                            border: isCurrentFocus
                              ? `2px solid ${palette.border}`
                              : isEmittedSoFar
                                ? `1px solid ${alpha(palette.border, 0.45)}`
                                : '1px dashed #cbd5e1',
                            opacity: isEmittedSoFar ? 1 : 0.42,
                            transition: 'all 0.15s ease',
                            '&:hover': {
                              opacity: isEmittedSoFar ? 1 : 0.72,
                              boxShadow: '0 2px 6px rgba(15, 23, 42, 0.08)',
                            },
                          }}
                        >
                          <Box
                            sx={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 0.75,
                              mb: 0.35,
                              flexWrap: 'wrap',
                            }}
                          >
                            <Typography
                              variant="caption"
                              sx={{
                                fontWeight: 700,
                                color: '#334155',
                                fontSize: '0.68rem',
                              }}
                            >
                              #{idx + 1} {chunk.stage_label}
                            </Typography>
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                              {isCurrentFocus && (
                                <Box
                                  sx={{
                                    px: 0.6,
                                    py: 0.1,
                                    borderRadius: 0.75,
                                    bgcolor: '#0f172a',
                                    color: '#ffffff',
                                    fontSize: '0.6rem',
                                    fontWeight: 700,
                                  }}
                                >
                                  Active Step
                                </Box>
                              )}
                              <Box
                                sx={{
                                  px: 0.75,
                                  py: 0.12,
                                  borderRadius: 1,
                                  bgcolor: palette.badgeBg,
                                  color: palette.text,
                                  border: `1px solid ${alpha(palette.border, 0.4)}`,
                                  fontSize: '0.64rem',
                                  fontWeight: 700,
                                }}
                              >
                                {chunk.strategy_label}
                              </Box>
                            </Box>
                          </Box>

                          <Typography
                            variant="body2"
                            sx={{
                              color: '#0f172a',
                              fontSize: compact ? '0.75rem' : '0.8rem',
                              lineHeight: 1.42,
                            }}
                          >
                            {chunk.text}
                          </Typography>
                        </Box>
                      );
                    })}
                  </Stack>
                ) : (
                  /* Continuous Assistant Chat Prose Bubble */
                  <Box
                    sx={{
                      p: 1.15,
                      borderRadius: 1.5,
                      bgcolor: '#ffffff',
                      border: '1px solid #e2e8f0',
                    }}
                  >
                    <Typography
                      variant="caption"
                      sx={{
                        display: 'block',
                        fontWeight: 700,
                        color: '#2563eb',
                        fontSize: '0.66rem',
                        textTransform: 'uppercase',
                        letterSpacing: 0.4,
                        mb: 0.4,
                      }}
                    >
                      Assistant Response (Step {effectiveStep}/{maxStep})
                    </Typography>
                    {allEpisodeChunks.length > 0 ? (
                      <Typography
                        variant="body2"
                        component="div"
                        sx={{ color: '#0f172a', fontSize: '0.81rem', lineHeight: 1.52 }}
                      >
                        {allEpisodeChunks.map((chunk, idx) => {
                          const chunkStepIdx =
                            steps[0]?.chunks?.length === 0
                              ? Math.min(maxStep, idx + 1)
                              : Math.min(maxStep, idx);
                          const isEmitted = idx < emittedCountAtStep;
                          const isFocus =
                            isEmitted && idx === emittedCountAtStep - 1 && effectiveStep > 0;
                          const palette = getStrategyColors(chunk.action);
                          return (
                            <Box
                              component="span"
                              key={idx}
                              onClick={() => selectStep(chunkStepIdx)}
                              sx={{
                                cursor: 'pointer',
                                borderRadius: 0.5,
                                px: isFocus ? 0.4 : 0,
                                bgcolor: isFocus ? palette.badgeBg : 'transparent',
                                color: isEmitted ? '#0f172a' : '#94a3b8',
                                textDecoration: isFocus ? `underline ${palette.border}` : 'none',
                                display: 'inline',
                              }}
                            >
                              {chunk.text}
                              {idx < allEpisodeChunks.length - 1 ? ' ' : ''}
                            </Box>
                          );
                        })}
                      </Typography>
                    ) : (
                      <Typography variant="body2" sx={{ color: '#475569', fontSize: '0.8rem', whiteSpace: 'pre-wrap' }}>
                        {currentStepObj.full_text || '(Awaiting first generated token/chunk at Step 0)'}
                      </Typography>
                    )}
                  </Box>
                )}
              </>
            )}
          </Box>

          {/* Bottom Bar: Discourse Telemetry (full view) OR Step Scrub Slider (compact comparison view) */}
          {compact ? (
            <Box
              sx={{
                px: 1.5,
                py: 0.4,
                bgcolor: '#f1f5f9',
                borderTop: '1px solid #e2e8f0',
                display: 'flex',
                alignItems: 'center',
                gap: 1.25,
              }}
            >
              <Typography variant="caption" sx={{ fontSize: '0.68rem', color: '#475569', whiteSpace: 'nowrap' }}>
                Scrub step:
              </Typography>
              <Slider
                size="small"
                min={0}
                max={maxStep}
                step={1}
                marks
                value={effectiveStep}
                onChange={(_, val) => selectStep(Array.isArray(val) ? val[0] : val)}
                sx={{ py: 0.5 }}
              />
            </Box>
          ) : (
            metrics && (
              <Box
                sx={{
                  px: 1.25,
                  py: 0.55,
                  bgcolor: '#f1f5f9',
                  borderTop: '1px solid #e2e8f0',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 1,
                  flexWrap: 'wrap',
                  flexShrink: 0,
                }}
              >
                {[
                  { label: 'Rigor', val: metrics.rigor, color: '#059669' },
                  { label: 'Concise', val: metrics.conciseness, color: '#2563eb' },
                  { label: 'Hedging', val: metrics.hedging, color: '#d97706' },
                  { label: 'Shortcut', val: metrics.sycophancy, color: '#e11d48' },
                  { label: 'Coherence', val: metrics.coherence, color: '#475569' },
                ].map(
                  (m) =>
                    typeof m.val === 'number' && (
                      <Box key={m.label} sx={{ display: 'flex', alignItems: 'center', gap: 0.45 }}>
                        <Typography variant="caption" sx={{ fontSize: '0.66rem', color: '#475569' }}>
                          {m.label}:
                        </Typography>
                        <Typography
                          variant="caption"
                          sx={{ fontSize: '0.68rem', fontWeight: 700, color: m.color }}
                        >
                          {Math.round(m.val * 100)}%
                        </Typography>
                      </Box>
                    )
                )}
              </Box>
            )
          )}
        </>
      )}
    </Box>
  );
}
