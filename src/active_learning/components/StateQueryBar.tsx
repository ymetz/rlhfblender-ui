import React, { useState, useMemo } from 'react';
import {
  Box,
  Paper,
  Typography,
  Popover,
  TextField,
  IconButton,
  Button,
  Chip,
  Tooltip,
  Switch,
  FormControlLabel,
  Divider,
} from '@mui/material';
import { alpha, useTheme } from '@mui/material/styles';
import SearchIcon from '@mui/icons-material/Search';
import AddCircleOutlineIcon from '@mui/icons-material/AddCircleOutline';
import CloseIcon from '@mui/icons-material/Close';
import AutoFixHighIcon from '@mui/icons-material/AutoFixHigh';
import MyLocationIcon from '@mui/icons-material/MyLocation';
import RateReviewOutlinedIcon from '@mui/icons-material/RateReviewOutlined';

import {
  StructuredQueryAST,
  QueryClause,
  QueryTarget,
  QueryCombinator,
  TrajectoryAggregator,
  QueryOperator,
  QueryReference,
  LiveQueryContext,
  QueryEvaluationResult,
  QUERY_ACCENT_COLOR,
  createClauseId,
  getQueryPresets,
  isVectorField,
  parseNaturalQuery,
} from '../utils/stateQueryEngine';

export interface AnchorStateInfo {
  globalIndex: number;
  episode: number;
  step: number;
}

interface StateQueryBarProps {
  queryActive: boolean;
  queryAst: StructuredQueryAST;
  evaluation: QueryEvaluationResult | null;
  queryContext: LiveQueryContext;
  anchorState: AnchorStateInfo | null;
  displayIndexByEpisode?: Map<number, number>;
  autoSyncPanel: boolean;
  onChangeAst: (nextAst: StructuredQueryAST, activate?: boolean) => void;
  onToggleActive: (active: boolean) => void;
  onClearQuery: () => void;
  onChangeAutoSyncPanel: (enabled: boolean) => void;
  onSyncToFeedbackPanel: () => void;
}

const SCALAR_OPERATORS: Array<{ value: QueryOperator; label: string }> = [
  { value: 'above', label: 'above (>)' },
  { value: 'below', label: 'below (<)' },
  { value: 'equal', label: 'equal to (≈)' },
  { value: 'similar_to', label: 'similar to' },
  { value: 'different_from', label: 'different from' },
];

const VECTOR_OPERATORS: Array<{ value: QueryOperator; label: string }> = [
  { value: 'similar_to', label: 'similar to' },
  { value: 'different_from', label: 'different from' },
];

const ALL_REFERENCES: Array<{ value: QueryReference; label: string; scalarOnly?: boolean }> = [
  { value: 'value', label: 'number', scalarOnly: true },
  { value: 'median', label: 'median state' },
  { value: 'mean', label: 'mean state' },
  { value: 'selected_state', label: 'selected state' },
  { value: 'initial_state', label: 'initial state' },
  { value: 'goal_state', label: 'goal state' },
  { value: 'p75', label: 'top 25% (p75)', scalarOnly: true },
  { value: 'p25', label: 'bottom 25% (p25)', scalarOnly: true },
];

const QUANTILE_CHOICES: Array<{ value: number; label: string }> = [
  { value: 0.1, label: '10%' },
  { value: 0.15, label: '15%' },
  { value: 0.2, label: '20%' },
  { value: 0.25, label: '25%' },
  { value: 0.35, label: '35%' },
];

const compactSelectStyle: React.CSSProperties = {
  fontSize: '0.74rem',
  fontWeight: 600,
  padding: '4px 6px',
  borderRadius: 6,
  border: '1px solid rgba(148, 163, 184, 0.55)',
  backgroundColor: '#ffffff',
  color: '#0f172a',
  cursor: 'pointer',
  outline: 'none',
};

const StateQueryBar: React.FC<StateQueryBarProps> = ({
  queryActive,
  queryAst,
  evaluation,
  queryContext,
  anchorState,
  displayIndexByEpisode,
  autoSyncPanel,
  onChangeAst,
  onClearQuery,
  onChangeAutoSyncPanel,
  onSyncToFeedbackPanel,
}) => {
  const theme = useTheme();
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const [nlInput, setNlInput] = useState<string>('');

  const presets = useMemo(
    () => getQueryPresets(queryContext.isRobotics),
    [queryContext.isRobotics],
  );

  const handleParseNaturalText = () => {
    const trimmed = nlInput.trim();
    if (!trimmed) return;
    const parsed = parseNaturalQuery(trimmed, queryContext);
    onChangeAst(parsed, true);
  };

  const handleApplyPreset = (presetId: string) => {
    const preset = presets.find((p) => p.id === presetId);
    if (!preset) return;
    setNlInput(preset.naturalQuery);
    const nextAst: StructuredQueryAST = {
      target: preset.ast.target,
      combinator: preset.ast.combinator,
      trajectoryAgg: preset.ast.trajectoryAgg,
      clauses: preset.ast.clauses.map((c) => ({
        ...c,
        id: createClauseId(),
      })),
    };
    onChangeAst(nextAst, true);
  };

  const handleClausePatch = (clauseId: string, patch: Partial<QueryClause>) => {
    const nextClauses = queryAst.clauses.map((clause) => {
      if (clause.id !== clauseId) return clause;
      const merged: QueryClause = { ...clause, ...patch };

      // Ensure operator & reference stay valid when switching between vector and scalar fields
      if (isVectorField(merged.field)) {
        if (merged.operator !== 'similar_to' && merged.operator !== 'different_from') {
          merged.operator = 'similar_to';
        }
        if (
          merged.reference === 'value' ||
          merged.reference === 'p75' ||
          merged.reference === 'p25'
        ) {
          merged.reference = 'median';
        }
      } else if (
        (merged.operator === 'similar_to' || merged.operator === 'different_from') &&
        merged.reference === 'value'
      ) {
        merged.reference = 'median';
      } else if (patch.field && merged.reference === 'value') {
        const stats = queryContext.featureStats[merged.field];
        if (stats) {
          merged.value = Number(stats.median.toFixed(3));
        }
      }
      return merged;
    });

    onChangeAst({ ...queryAst, clauses: nextClauses }, true);
  };

  const handleAddClause = () => {
    const defaultField = queryContext.isRobotics ? 'arm_x' : 'predicted_reward';
    const defaultStats = queryContext.featureStats[defaultField];
    const nextClause: QueryClause = {
      id: createClauseId(),
      field: defaultField,
      operator: 'above',
      reference: 'median',
      value: defaultStats ? Number(defaultStats.median.toFixed(3)) : 0,
      quantile: 0.2,
    };
    onChangeAst(
      {
        ...queryAst,
        clauses: [...queryAst.clauses, nextClause],
      },
      true,
    );
  };

  const handleRemoveClause = (clauseId: string) => {
    if (queryAst.clauses.length <= 1) {
      onClearQuery();
      return;
    }
    onChangeAst(
      {
        ...queryAst,
        clauses: queryAst.clauses.filter((c) => c.id !== clauseId),
      },
      queryActive,
    );
  };

  const matchBadgeText = useMemo(() => {
    if (!queryActive || !evaluation) return null;
    if (evaluation.missingSelectedState) return 'Pick State';
    if (evaluation.target === 'trajectories') {
      return `${evaluation.matchedEpisodeIndices.length} ep`;
    }
    return `${evaluation.matchedStateIndices.length} st`;
  }, [queryActive, evaluation]);

  return (
    <>
      <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.35 }}>
        <Tooltip
          title={
            queryActive && evaluation
              ? `Active Query: ${evaluation.summaryLabel}`
              : 'Query states, state-action transitions, or trajectories using natural language or structured blocks'
          }
        >
          <Box
            component="button"
            type="button"
            onClick={(e) => setAnchorEl(e.currentTarget)}
            sx={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 0.55,
              px: 0.95,
              py: 0.35,
              borderRadius: 1,
              cursor: 'pointer',
              fontSize: '0.72rem',
              fontWeight: 700,
              border: `1px solid ${
                queryActive
                  ? QUERY_ACCENT_COLOR
                  : alpha(theme.palette.grey[500], 0.4)
              }`,
              bgcolor: queryActive
                ? alpha(QUERY_ACCENT_COLOR, 0.14)
                : 'transparent',
              color: queryActive ? QUERY_ACCENT_COLOR : theme.palette.text.primary,
              transition: 'all 0.15s ease',
            }}
          >
            <SearchIcon sx={{ fontSize: 15 }} />
            Query
            {matchBadgeText && (
              <Box
                component="span"
                sx={{
                  ml: 0.25,
                  px: 0.55,
                  py: 0.05,
                  borderRadius: 0.75,
                  bgcolor: QUERY_ACCENT_COLOR,
                  color: '#ffffff',
                  fontSize: '0.65rem',
                  fontWeight: 700,
                  lineHeight: 1.35,
                }}
              >
                {matchBadgeText}
              </Box>
            )}
          </Box>
        </Tooltip>

        {queryActive && (
          <Tooltip title="Clear active query filter">
            <IconButton
              size="small"
              onClick={onClearQuery}
              sx={{
                p: 0.25,
                color: QUERY_ACCENT_COLOR,
                '&:hover': { bgcolor: alpha(QUERY_ACCENT_COLOR, 0.12) },
              }}
            >
              <CloseIcon sx={{ fontSize: 15 }} />
            </IconButton>
          </Tooltip>
        )}
      </Box>

      <Popover
        open={Boolean(anchorEl)}
        anchorEl={anchorEl}
        onClose={() => setAnchorEl(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        sx={{ zIndex: 1400 }}
        PaperProps={{
          sx: {
            mt: 0.75,
            p: 2,
            width: 560,
            maxWidth: '92vw',
            borderRadius: 2,
            boxShadow: '0 12px 32px rgba(15, 23, 42, 0.22)',
            border: `1px solid ${alpha(QUERY_ACCENT_COLOR, 0.28)}`,
          },
        }}
      >
        {/* Header */}
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 1 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
            <SearchIcon sx={{ fontSize: 18, color: QUERY_ACCENT_COLOR }} />
            <Typography variant="subtitle2" sx={{ fontWeight: 700, fontSize: '0.86rem' }}>
              State, Action & Trajectory Query
            </Typography>
            {queryContext.isRobotics && (
              <Chip
                size="small"
                label="Robotics Kinematics"
                sx={{
                  height: 20,
                  fontSize: '0.65rem',
                  fontWeight: 700,
                  bgcolor: alpha(QUERY_ACCENT_COLOR, 0.12),
                  color: QUERY_ACCENT_COLOR,
                }}
              />
            )}
          </Box>
          {anchorState ? (
            <Tooltip title="Current reference state for 'selected state' comparisons (click any state on the map to update)">
              <Chip
                size="small"
                icon={<MyLocationIcon sx={{ fontSize: '13px !important' }} />}
                label={`Anchor: Ep ${displayIndexByEpisode?.get(anchorState.episode) ?? anchorState.episode} · Step ${anchorState.step}`}
                sx={{
                  height: 21,
                  fontSize: '0.66rem',
                  fontWeight: 600,
                  bgcolor: alpha('#d97706', 0.12),
                  color: '#b45309',
                  border: `1px solid ${alpha('#d97706', 0.35)}`,
                }}
              />
            </Tooltip>
          ) : (
            <Typography variant="caption" sx={{ color: 'text.secondary', fontSize: '0.68rem' }}>
              Tip: click a state on the map to set an anchor
            </Typography>
          )}
        </Box>

        {/* Natural-Language Free-Form Input */}
        <Box sx={{ display: 'flex', gap: 0.75, mb: 1.25 }}>
          <TextField
            size="small"
            fullWidth
            value={nlInput}
            onChange={(e) => setNlInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleParseNaturalText();
              }
            }}
            placeholder={
              queryContext.isRobotics
                ? 'e.g. "robot arm on the left and gripper closed" or "states similar to median state"'
                : 'e.g. "all states with reward above median" or "states different from selected state"'
            }
            sx={{
              '& .MuiOutlinedInput-root': {
                fontSize: '0.78rem',
                borderRadius: 1.5,
              },
            }}
          />
          <Button
            variant="contained"
            size="small"
            onClick={handleParseNaturalText}
            startIcon={<AutoFixHighIcon sx={{ fontSize: 15 }} />}
            sx={{
              flexShrink: 0,
              textTransform: 'none',
              fontWeight: 700,
              fontSize: '0.75rem',
              px: 1.5,
              borderRadius: 1.5,
              bgcolor: QUERY_ACCENT_COLOR,
              '&:hover': { bgcolor: '#0e7490' },
            }}
          >
            Parse
          </Button>
        </Box>

        {/* Pre-generated Quick Presets */}
        <Box sx={{ mb: 1.5 }}>
          <Typography
            variant="caption"
            sx={{ display: 'block', color: 'text.secondary', fontWeight: 600, mb: 0.5, fontSize: '0.68rem' }}
          >
            Quick Templates (click to populate blocks)
          </Typography>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
            {presets.map((preset) => (
              <Tooltip key={preset.id} title={preset.description} arrow>
                <Chip
                  size="small"
                  label={preset.label}
                  onClick={() => handleApplyPreset(preset.id)}
                  sx={{
                    height: 22,
                    fontSize: '0.68rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    bgcolor:
                      preset.category === 'robotics'
                        ? alpha(QUERY_ACCENT_COLOR, 0.09)
                        : alpha(theme.palette.grey[600], 0.09),
                    color:
                      preset.category === 'robotics'
                        ? '#0e7490'
                        : theme.palette.text.primary,
                    border: `1px solid ${
                      preset.category === 'robotics'
                        ? alpha(QUERY_ACCENT_COLOR, 0.3)
                        : alpha(theme.palette.grey[500], 0.28)
                    }`,
                    '&:hover': {
                      bgcolor: alpha(QUERY_ACCENT_COLOR, 0.18),
                    },
                  }}
                />
              </Tooltip>
            ))}
          </Box>
        </Box>

        <Divider sx={{ mb: 1.25 }} />

        {/* Structured Block Builder */}
        <Box sx={{ mb: 1 }}>
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 0.75,
              mb: 1,
            }}
          >
            <Typography variant="caption" sx={{ fontWeight: 700, fontSize: '0.74rem' }}>
              All
            </Typography>
            <select
              aria-label="Query Target"
              style={{
                ...compactSelectStyle,
                borderColor: alpha(QUERY_ACCENT_COLOR, 0.6),
                color: '#0e7490',
              }}
              value={queryAst.target}
              onChange={(e) =>
                onChangeAst({ ...queryAst, target: e.target.value as QueryTarget }, true)
              }
            >
              <option value="states">states</option>
              <option value="transitions">states with actions</option>
              <option value="trajectories">trajectories</option>
            </select>

            {queryAst.target === 'trajectories' && (
              <select
                aria-label="Trajectory Quantifier"
                style={compactSelectStyle}
                value={queryAst.trajectoryAgg}
                onChange={(e) =>
                  onChangeAst(
                    { ...queryAst, trajectoryAgg: e.target.value as TrajectoryAggregator },
                    true,
                  )
                }
              >
                <option value="any_step">with any step having</option>
                <option value="at_least_25pct">with ≥25% of steps having</option>
                <option value="final_step">ending with</option>
                <option value="episode_mean">with episode average</option>
              </select>
            )}

            {queryAst.target !== 'trajectories' && (
              <Typography variant="caption" sx={{ fontWeight: 600, fontSize: '0.74rem' }}>
                with
              </Typography>
            )}

            {queryAst.clauses.length > 1 && (
              <>
                <select
                  aria-label="Clause Combinator"
                  style={compactSelectStyle}
                  value={queryAst.combinator}
                  onChange={(e) =>
                    onChangeAst(
                      { ...queryAst, combinator: e.target.value as QueryCombinator },
                      true,
                    )
                  }
                >
                  <option value="and">ALL (AND)</option>
                  <option value="or">ANY (OR)</option>
                </select>
                <Typography variant="caption" sx={{ fontSize: '0.72rem', color: 'text.secondary' }}>
                  of:
                </Typography>
              </>
            )}
          </Box>

          {/* Clauses */}
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75, maxHeight: 190, overflowY: 'auto' }}>
            {queryAst.clauses.map((clause, index) => {
              const vecField = isVectorField(clause.field);
              const operators = vecField ? VECTOR_OPERATORS : SCALAR_OPERATORS;
              const isRelOp =
                clause.operator === 'similar_to' || clause.operator === 'different_from';
              const availableRefs = ALL_REFERENCES.filter((r) =>
                vecField || isRelOp ? !r.scalarOnly : true,
              );
              const stats = queryContext.featureStats[clause.field];

              return (
                <Paper
                  key={clause.id}
                  variant="outlined"
                  sx={{
                    p: 0.75,
                    borderRadius: 1.5,
                    display: 'flex',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 0.6,
                    bgcolor: alpha(QUERY_ACCENT_COLOR, 0.03),
                    borderColor: alpha(QUERY_ACCENT_COLOR, 0.22),
                  }}
                >
                  {index > 0 && (
                    <Typography
                      variant="caption"
                      sx={{
                        fontWeight: 700,
                        fontSize: '0.66rem',
                        color: QUERY_ACCENT_COLOR,
                        textTransform: 'uppercase',
                        px: 0.4,
                      }}
                    >
                      {queryAst.combinator}
                    </Typography>
                  )}

                  {/* Field block */}
                  <select
                    aria-label={`Clause ${index + 1} field`}
                    style={compactSelectStyle}
                    value={clause.field}
                    onChange={(e) => handleClausePatch(clause.id, { field: e.target.value })}
                  >
                    {queryContext.featureSpecs.map((spec) => (
                      <option key={spec.id} value={spec.id}>
                        {spec.label}
                      </option>
                    ))}
                  </select>

                  {/* Operator block */}
                  <select
                    aria-label={`Clause ${index + 1} operator`}
                    style={compactSelectStyle}
                    value={clause.operator}
                    onChange={(e) =>
                      handleClausePatch(clause.id, { operator: e.target.value as QueryOperator })
                    }
                  >
                    {operators.map((op) => (
                      <option key={op.value} value={op.value}>
                        {op.label}
                      </option>
                    ))}
                  </select>

                  {/* Reference block */}
                  <select
                    aria-label={`Clause ${index + 1} reference`}
                    style={compactSelectStyle}
                    value={clause.reference}
                    onChange={(e) =>
                      handleClausePatch(clause.id, { reference: e.target.value as QueryReference })
                    }
                  >
                    {availableRefs.map((ref) => (
                      <option key={ref.value} value={ref.value}>
                        {ref.label}
                      </option>
                    ))}
                  </select>

                  {/* Numeric literal input */}
                  {!isRelOp && clause.reference === 'value' && (
                    <Tooltip
                      title={
                        stats
                          ? `Range: [${stats.min.toFixed(2)}, ${stats.max.toFixed(2)}] · Median: ${stats.median.toFixed(2)}`
                          : 'Numeric threshold'
                      }
                    >
                      <input
                        aria-label={`Clause ${index + 1} threshold value`}
                        type="number"
                        step="0.02"
                        value={Number.isFinite(clause.value) ? clause.value : 0}
                        onChange={(e) => {
                          const parsed = parseFloat(e.target.value);
                          handleClausePatch(clause.id, {
                            value: Number.isFinite(parsed) ? parsed : 0,
                          });
                        }}
                        style={{
                          ...compactSelectStyle,
                          width: 72,
                          fontFamily: 'monospace',
                        }}
                      />
                    </Tooltip>
                  )}

                  {/* Tightness quantile selector for similar_to / different_from */}
                  {isRelOp && (
                    <Tooltip title="Fraction of closest / furthest states to match">
                      <select
                        aria-label={`Clause ${index + 1} similarity quantile`}
                        style={compactSelectStyle}
                        value={
                          QUANTILE_CHOICES.some((q) => Math.abs(q.value - clause.quantile) < 0.01)
                            ? QUANTILE_CHOICES.find((q) => Math.abs(q.value - clause.quantile) < 0.01)!.value
                            : 0.2
                        }
                        onChange={(e) =>
                          handleClausePatch(clause.id, { quantile: parseFloat(e.target.value) })
                        }
                      >
                        {QUANTILE_CHOICES.map((q) => (
                          <option key={q.value} value={q.value}>
                            {clause.operator === 'similar_to'
                              ? `closest ${q.label}`
                              : `furthest ${q.label}`}
                          </option>
                        ))}
                      </select>
                    </Tooltip>
                  )}

                  <Box sx={{ flex: 1 }} />

                  <Tooltip title="Remove block">
                    <IconButton
                      size="small"
                      onClick={() => handleRemoveClause(clause.id)}
                      sx={{ p: 0.25, color: 'text.secondary' }}
                    >
                      <CloseIcon sx={{ fontSize: 15 }} />
                    </IconButton>
                  </Tooltip>
                </Paper>
              );
            })}
          </Box>

          <Button
            size="small"
            startIcon={<AddCircleOutlineIcon sx={{ fontSize: 15 }} />}
            onClick={handleAddClause}
            sx={{
              mt: 0.6,
              textTransform: 'none',
              fontSize: '0.73rem',
              fontWeight: 600,
              color: QUERY_ACCENT_COLOR,
            }}
          >
            Add condition block
          </Button>
        </Box>

        <Divider sx={{ my: 1 }} />

        {/* Live Result Summary & Feedback Sync Controls */}
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 1,
          }}
        >
          <Box>
            {evaluation?.missingSelectedState ? (
              <Typography variant="caption" sx={{ color: '#b45309', fontWeight: 700 }}>
                Click any state on the 2D projection first to use "selected state".
              </Typography>
            ) : queryActive && evaluation ? (
              <Typography variant="caption" sx={{ fontWeight: 700, color: 'text.primary' }}>
                {evaluation.target === 'trajectories'
                  ? `${evaluation.matchedEpisodeIndices.length} / ${evaluation.totalEpisodes} trajectories matched`
                  : `${evaluation.matchedStateIndices.length} / ${evaluation.totalStates} ${
                      evaluation.target === 'transitions' ? 'state-actions' : 'states'
                    } across ${evaluation.matchedEpisodeIndices.length} / ${evaluation.totalEpisodes} episodes`}
              </Typography>
            ) : (
              <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                No active filter — pick a preset, type a query, or edit blocks above.
              </Typography>
            )}
          </Box>

          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <FormControlLabel
              sx={{
                mr: 0,
                '& .MuiFormControlLabel-label': { fontSize: '0.7rem', color: 'text.secondary' },
              }}
              control={
                <Switch
                  size="small"
                  checked={autoSyncPanel}
                  onChange={(e) => onChangeAutoSyncPanel(e.target.checked)}
                />
              }
              label="Auto-sync panel"
            />

            <Button
              size="small"
              variant="outlined"
              disabled={!queryActive || !evaluation || evaluation.matchedStateIndices.length === 0}
              startIcon={<RateReviewOutlinedIcon sx={{ fontSize: 15 }} />}
              onClick={() => {
                onSyncToFeedbackPanel();
                setAnchorEl(null);
              }}
              sx={{
                textTransform: 'none',
                fontSize: '0.72rem',
                fontWeight: 700,
                borderRadius: 1.25,
                borderColor: QUERY_ACCENT_COLOR,
                color: QUERY_ACCENT_COLOR,
              }}
            >
              Inspect & Rate
            </Button>

            {queryActive && (
              <Button
                size="small"
                color="inherit"
                onClick={onClearQuery}
                sx={{ textTransform: 'none', fontSize: '0.72rem' }}
              >
                Clear
              </Button>
            )}
          </Box>
        </Box>
      </Popover>
    </>
  );
};

export default StateQueryBar;
