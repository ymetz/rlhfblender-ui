import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  MenuItem,
  Select,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { alpha } from '@mui/material/styles';
import type { WebRTCDemoComponentProps } from './WebRTCDemoComponent';
import {
  TextTrajectoryPayload,
  TextTrajectoryStep,
  getStrategyColors,
} from './TextTrajectoryViewer';

interface RecordedTextStep {
  obs: number[];
  actionOneHot: number[];
  reward: number;
  done: boolean;
  envState: any;
  snapshot: TextTrajectoryStep;
  timestamp: number;
}

const TextTrajectoryDemoComponent: React.FC<WebRTCDemoComponentProps> = ({
  environmentId,
  experimentId,
  benchmarkId,
  checkpoint,
  episodeNum,
  startId = 0,
  step,
  onSubmit,
  onCancel,
  isSubmitting = false,
  footerContent,
}) => {
  const [loading, setLoading] = useState(true);
  const [stepping, setStepping] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [initialObs, setInitialObs] = useState<number[] | null>(null);
  const [initialEnvState, setInitialEnvState] = useState<any | null>(null);
  const [initialSnapshot, setInitialSnapshot] = useState<TextTrajectoryStep | null>(null);
  const [availableActions, setAvailableActions] = useState<
    Array<{ id: number; name: string; label: string }>
  >([]);
  const [allTasks, setAllTasks] = useState<
    Array<{ task_idx: number; domain: string; prompt: string }>
  >([]);
  const [recordedSteps, setRecordedSteps] = useState<RecordedTextStep[]>([]);

  const [customText, setCustomText] = useState('');
  const [customStrategyIdx, setCustomStrategyIdx] = useState<number>(0);

  const initSession = useCallback(
    async (overrideTaskIdx?: number) => {
      setLoading(true);
      setError(null);
      setRecordedSteps([]);
      setCustomText('');
      try {
        const res = await fetch('/demo_generation/init_text_demo', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            environment_id: environmentId,
            experiment_id: experimentId,
            benchmark_id: benchmarkId,
            checkpoint,
            episode_num: overrideTaskIdx !== undefined ? null : episodeNum,
            start_id: startId,
            step: overrideTaskIdx !== undefined ? null : step,
            task_index: overrideTaskIdx,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data?.success) {
          throw new Error(data?.detail || data?.message || 'Failed to initialize text composer');
        }
        setInitialObs(data.obs);
        setInitialEnvState(data.env_state);
        setInitialSnapshot(data.snapshot);
        setAvailableActions(data.available_actions || []);
        setAllTasks(data.all_tasks || []);
      } catch (err: any) {
        setError(err?.message || 'Could not initialize text trajectory session');
      } finally {
        setLoading(false);
      }
    },
    [environmentId, experimentId, benchmarkId, checkpoint, episodeNum, startId, step]
  );

  useEffect(() => {
    void initSession();
  }, [initSession]);

  const currentEnvState =
    recordedSteps.length > 0
      ? recordedSteps[recordedSteps.length - 1].envState
      : initialEnvState;
  const currentSnapshot =
    recordedSteps.length > 0
      ? recordedSteps[recordedSteps.length - 1].snapshot
      : initialSnapshot;
  const isFinished =
    recordedSteps.length > 0
      ? recordedSteps[recordedSteps.length - 1].done
      : Boolean(currentSnapshot && (currentSnapshot.candidate_options?.length ?? 0) === 0);

  const handleChooseChunk = async (actionIdx: number, customOverride?: string) => {
    if (!currentEnvState || stepping || isFinished) return;
    setStepping(true);
    setError(null);
    try {
      const res = await fetch('/demo_generation/step_text_demo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          environment_id: environmentId,
          env_state: currentEnvState,
          action: actionIdx,
          custom_text: customOverride,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        throw new Error(data?.detail || data?.message || 'Step failed');
      }
      setRecordedSteps((prev) => [
        ...prev,
        {
          obs: data.obs,
          actionOneHot: data.action_one_hot,
          reward: data.reward,
          done: Boolean(data.done),
          envState: data.env_state,
          snapshot: data.snapshot,
          timestamp: Date.now(),
        },
      ]);
      if (customOverride) {
        setCustomText('');
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to append response chunk');
    } finally {
      setStepping(false);
    }
  };

  const handleSubmitDemo = async () => {
    if (!initialObs || !initialSnapshot || recordedSteps.length === 0) return;

    const numActions = Math.max(4, availableActions.length);
    const defaultZeroOneHot = Array.from({ length: numActions }, (_, i) => (i === 0 ? 1.0 : 0.0));

    // Build step-aligned arrays (`initial state` + each authored step)
    const obsList: number[][] = [initialObs, ...recordedSteps.map((s) => s.obs)];
    const actionList: number[][] = [
      recordedSteps[0]?.actionOneHot ?? defaultZeroOneHot,
      ...recordedSteps.map((s) => s.actionOneHot),
    ];
    const rewardList: number[] = [0.0, ...recordedSteps.map((s) => s.reward)];
    const doneList: boolean[] = obsList.map((_, idx) => idx === obsList.length - 1);
    const envStatesList: any[] = [initialEnvState, ...recordedSteps.map((s) => s.envState)];
    const snapshotsList: TextTrajectoryStep[] = [
      { ...initialSnapshot, step: 0 },
      ...recordedSteps.map((s, idx) => ({ ...s.snapshot, step: idx + 1 })),
    ];

    const textTrajectory: TextTrajectoryPayload = {
      schema_version: 1,
      env_name: environmentId,
      episode_num: -1,
      task_id: initialSnapshot.task_id || 'user_text_demo',
      domain: initialSnapshot.domain || 'Text RL Demo',
      prompt: initialSnapshot.prompt || '',
      total_stages: initialSnapshot.total_stages || snapshotsList.length - 1,
      available_actions: availableActions,
      steps: snapshotsList,
    };

    await onSubmit({
      browser_text_demo: {
        source: 'browser_text',
        obs: obsList,
        actions: actionList,
        rewards: rewardList,
        dones: doneList,
        episode_steps: obsList.map((_, i) => i),
        infos: snapshotsList.map((snap) => ({
          domain: snap.domain,
          stage_label: snap.stage_label,
          full_text: snap.full_text,
        })),
        env_states: envStatesList,
        timestamps: [Date.now(), ...recordedSteps.map((s) => s.timestamp)],
        text_trajectory: textTrajectory,
        metadata: {
          source: episodeNum !== undefined ? 'text_correction' : 'text_demo',
          from_episode: episodeNum ?? null,
          from_step: step ?? null,
        },
      },
    });
  };

  if (loading) {
    return (
      <Stack spacing={1} alignItems="center" justifyContent="center" sx={{ py: 4 }}>
        <CircularProgress size={24} />
        <Typography variant="body2" color="text.secondary">
          Initializing interactive text composer…
        </Typography>
      </Stack>
    );
  }

  const candidateOptions = currentSnapshot?.candidate_options ?? [];
  const prefixCount = initialSnapshot?.chunks?.length ?? 0;

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      {error && <Alert severity="error">{error}</Alert>}

      {/* Optional task switcher when authoring a fresh coordinate demo */}
      {episodeNum === undefined && allTasks.length > 1 && recordedSteps.length === 0 && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Typography variant="caption" sx={{ fontWeight: 600, color: 'text.secondary' }}>
            Prompt Task:
          </Typography>
          <Select
            size="small"
            value={currentSnapshot?.task_idx ?? 0}
            onChange={(e) => void initSession(Number(e.target.value))}
            sx={{ fontSize: '0.76rem', flex: 1 }}
          >
            {allTasks.map((t) => (
              <MenuItem key={t.task_idx} value={t.task_idx} sx={{ fontSize: '0.76rem' }}>
                [{t.domain}] {t.prompt.slice(0, 72)}…
              </MenuItem>
            ))}
          </Select>
        </Box>
      )}

      {/* Prompt & Conversation Prefix so far */}
      {currentSnapshot && (
        <Box
          sx={{
            p: 1.25,
            borderRadius: 2,
            bgcolor: '#f8fafc',
            border: '1px solid #cbd5e1',
            maxHeight: 220,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 0.85,
          }}
        >
          <Box sx={{ p: 0.9, borderRadius: 1.25, bgcolor: '#ffffff', border: '1px solid #e2e8f0' }}>
            <Typography variant="caption" sx={{ fontWeight: 700, color: '#475569', display: 'block' }}>
              PROMPT ({currentSnapshot.domain})
            </Typography>
            <Typography variant="body2" sx={{ fontSize: '0.78rem', color: '#0f172a' }}>
              {currentSnapshot.prompt}
            </Typography>
          </Box>

          {(currentSnapshot.chunks ?? []).map((chunk, idx) => {
            const palette = getStrategyColors(chunk.action);
            const isUserAdded = idx >= prefixCount;
            return (
              <Box
                key={idx}
                sx={{
                  p: 0.85,
                  borderRadius: 1.25,
                  bgcolor: palette.bg,
                  border: `1.5px solid ${isUserAdded ? palette.border : alpha(palette.border, 0.4)}`,
                }}
              >
                <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.25 }}>
                  <Typography variant="caption" sx={{ fontWeight: 700, fontSize: '0.67rem' }}>
                    #{idx + 1} {chunk.stage_label} {isUserAdded ? ' (Your Choice)' : ' (Prefix)'}
                  </Typography>
                  <Typography
                    variant="caption"
                    sx={{ fontWeight: 700, fontSize: '0.65rem', color: palette.text }}
                  >
                    {chunk.strategy_label}
                  </Typography>
                </Box>
                <Typography variant="body2" sx={{ fontSize: '0.76rem', color: '#0f172a' }}>
                  {chunk.text}
                </Typography>
              </Box>
            );
          })}
        </Box>
      )}

      {/* Candidate Next Chunk Selection */}
      {!isFinished && candidateOptions.length > 0 ? (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.85 }}>
          <Typography variant="caption" sx={{ fontWeight: 700, color: 'text.secondary' }}>
            Select next response chunk ({candidateOptions[0]?.stage_label}):
          </Typography>
          <Stack spacing={0.75}>
            {candidateOptions.map((opt) => {
              const palette = getStrategyColors(opt.action);
              return (
                <Box
                  key={opt.action}
                  onClick={() => void handleChooseChunk(opt.action)}
                  sx={{
                    p: 0.9,
                    borderRadius: 1.5,
                    cursor: stepping ? 'wait' : 'pointer',
                    bgcolor: '#ffffff',
                    border: `1.5px solid ${alpha(palette.border, 0.55)}`,
                    transition: 'all 0.12s ease',
                    '&:hover': {
                      bgcolor: palette.bg,
                      borderColor: palette.border,
                    },
                  }}
                >
                  <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.25 }}>
                    <Typography
                      variant="caption"
                      sx={{
                        px: 0.7,
                        py: 0.1,
                        borderRadius: 0.75,
                        bgcolor: palette.badgeBg,
                        color: palette.text,
                        fontWeight: 700,
                        fontSize: '0.65rem',
                      }}
                    >
                      {opt.strategy_label}
                    </Typography>
                  </Box>
                  <Typography variant="body2" sx={{ fontSize: '0.76rem', color: '#0f172a' }}>
                    {opt.text}
                  </Typography>
                </Box>
              );
            })}
          </Stack>

          {/* Custom Free-Text Authoring Option */}
          <Box
            sx={{
              mt: 0.5,
              p: 1,
              borderRadius: 1.5,
              bgcolor: 'rgba(241, 245, 249, 0.7)',
              border: '1px dashed #94a3b8',
              display: 'flex',
              flexDirection: 'column',
              gap: 0.75,
            }}
          >
            <Typography variant="caption" sx={{ fontWeight: 600, color: '#475569' }}>
              Or write a custom chunk (embedded automatically into 2D projection space):
            </Typography>
            <TextField
              size="small"
              multiline
              minRows={2}
              placeholder="Write custom reasoning or response text for this stage…"
              value={customText}
              onChange={(e) => setCustomText(e.target.value)}
              sx={{ bgcolor: '#ffffff', '& .MuiInputBase-input': { fontSize: '0.78rem' } }}
            />
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
              <Select
                size="small"
                value={customStrategyIdx}
                onChange={(e) => setCustomStrategyIdx(Number(e.target.value))}
                sx={{ fontSize: '0.74rem', bgcolor: '#ffffff' }}
              >
                {availableActions.map((a) => (
                  <MenuItem key={a.id} value={a.id} sx={{ fontSize: '0.74rem' }}>
                    Style tag: {a.label}
                  </MenuItem>
                ))}
              </Select>
              <Button
                size="small"
                variant="outlined"
                disabled={!customText.trim() || stepping}
                onClick={() => void handleChooseChunk(customStrategyIdx, customText)}
              >
                Append Custom Chunk
              </Button>
            </Box>
          </Box>
        </Box>
      ) : (
        <Alert severity="success" sx={{ py: 0.5 }}>
          Response trajectory complete ({currentSnapshot?.chunks?.length ?? 0} chunks). Ready to submit!
        </Alert>
      )}

      {/* Action Footer */}
      {footerContent ? (
        footerContent({
          connected: true,
          isSubmitting,
          onCancel,
          onSubmit: () => handleSubmitDemo(),
          reset: () => initSession(),
        })
      ) : (
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', pt: 0.5 }}>
          <Stack direction="row" spacing={1}>
            <Button size="small" variant="outlined" onClick={onCancel} disabled={isSubmitting}>
              Cancel
            </Button>
            <Button
              size="small"
              variant="text"
              onClick={() => void initSession()}
              disabled={isSubmitting || recordedSteps.length === 0}
            >
              Reset
            </Button>
          </Stack>
          <Button
            size="small"
            variant="contained"
            onClick={() => void handleSubmitDemo()}
            disabled={isSubmitting || recordedSteps.length === 0}
          >
            {isSubmitting ? 'Saving…' : `Submit Text Trajectory (+${recordedSteps.length} steps)`}
          </Button>
        </Box>
      )}
    </Box>
  );
};

export default TextTrajectoryDemoComponent;
