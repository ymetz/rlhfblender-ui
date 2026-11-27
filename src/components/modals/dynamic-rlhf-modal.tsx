import React, { useState, useEffect } from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  TextField,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  Typography,
  Box,
  Alert,
  Checkbox,
  FormControlLabel,
  CircularProgress,
  LinearProgress,
} from '@mui/material';
import { SelectChangeEvent } from '@mui/material/Select';
import axios from 'axios';
import { useAppState } from '../../AppStateContext';
import { runLiveTrainingRound } from '../../liveTraining';

interface Environment {
  registration_id: string;
  env_name: string;
  description: string;
}

interface DynamicRLHFModalProps {
  open: boolean;
  onClose: () => void;
  onTrainingStarted: (sessionData: any) => void;
}

const DynamicRLHFModal: React.FC<DynamicRLHFModalProps> = ({
  open,
  onClose,
  onTrainingStarted,
}) => {
  const state = useAppState();
  const [experimentName, setExperimentName] = useState('');
  const [selectedEnvironment, setSelectedEnvironment] = useState('');
  const [selectedCloneExperiment, setSelectedCloneExperiment] = useState('');
  const [useCloning, setUseCloning] = useState(true);
  const [environments, setEnvironments] = useState<Environment[]>([]);
  const [loading, setLoading] = useState(false);
  const [phase0Progress, setPhase0Progress] = useState<number>(0);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Load environments when modal opens
  useEffect(() => {
    if (open) {
      loadEnvironments();
    }
  }, [open]);

  const loadEnvironments = async () => {
    try {
      const response = await axios.get('/get_all?model_name=environment');
      setEnvironments(response.data);
    } catch (error) {
      console.error('Error loading environments:', error);
      setError('Failed to load environments');
    }
  };

  const handleStartTraining = async () => {
    if (!experimentName) {
      setError('Please provide experiment name');
      return;
    }

    if (!useCloning && !selectedEnvironment) {
      setError('Please select an environment when not cloning');
      return;
    }

    if (useCloning && !selectedCloneExperiment) {
      setError('Please select an experiment to clone');
      return;
    }

    setLoading(true);
    setError('');
    setSuccess('');

    try {
      const requestData = {
        num_iterations: 5, // Default value for now
        experiment_name: experimentName,
        environment_id: useCloning ? null : selectedEnvironment,
        clone_from_experiment: useCloning ? selectedCloneExperiment : null,
      };

      const response = await axios.post('/dynamic_rlhf/start_dynamic_rlhf_training', requestData);
      
      if (response.data.status === 'success') {
        const sessionData = response.data;
        setPhase0Progress(0.05);
        setSuccess('Collecting initial trajectories and building 2D projection...');

        // Run initial data collection + projection (phase 0) in live mode and wait until
        // files exist on disk BEFORE selecting the experiment in the main UI.
        const round0Result = await runLiveTrainingRound({
          trainingSessionId: sessionData.session_id,
          feedbackSessionId: sessionData.session_id,
          experimentId: Number(sessionData.experiment_id),
          iteration: 0,
          computeProjections: true,
          pollIntervalMs: 1500,
          onStatus: (status) => {
            setPhase0Progress(status.progress);
            if (status.message) {
              setSuccess(status.message);
            }
          },
        });

        setPhase0Progress(1);
        setSuccess(
          `Initial data ready! Loading experiment "${sessionData.experiment_name}"...`,
        );

        await Promise.resolve(
          onTrainingStarted({
            ...sessionData,
            checkpoint: round0Result.checkpoint ?? 0,
          }),
        );
        setTimeout(() => {
          onClose();
          resetForm();
        }, 800);
      } else {
        setError(response.data.message || 'Failed to start training');
      }
    } catch (error: any) {
      console.error('Error starting training:', error);
      setError(error.response?.data?.message || 'Failed to start training');
    } finally {
      setLoading(false);
    }
  };

  const resetForm = () => {
    setExperimentName('');
    setSelectedEnvironment('');
    setSelectedCloneExperiment('');
    setUseCloning(false);
    setPhase0Progress(0);
    setError('');
    setSuccess('');
  };

  const handleClose = () => {
    resetForm();
    onClose();
  };

  return (
    <Dialog open={open} onClose={handleClose} maxWidth="md" fullWidth>
      <DialogTitle>
        <Typography variant="h6">Start DynamicRLHF Training</Typography>
        <Typography variant="body2" color="text.secondary">
          Create a new experiment and start human-in-the-loop training
        </Typography>
      </DialogTitle>
      
      <DialogContent>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, mt: 1 }}>
          {error && (
            <Alert severity="error" onClose={() => setError('')}>
              {error}
            </Alert>
          )}
          
          {success && (
            <Alert severity="info">
              <Box sx={{ width: '100%' }}>
                <Typography variant="body2">{success}</Typography>
                {loading && (
                  <LinearProgress
                    variant={phase0Progress > 0 ? 'determinate' : 'indeterminate'}
                    value={Math.min(100, Math.max(5, Math.round(phase0Progress * 100)))}
                    sx={{ mt: 1, borderRadius: 1 }}
                  />
                )}
              </Box>
            </Alert>
          )}

          <TextField
            label="Experiment Name"
            value={experimentName}
            onChange={(e) => setExperimentName(e.target.value)}
            fullWidth
            required
            placeholder="Enter a unique experiment name"
          />

          <FormControlLabel
            control={
              <Checkbox
                checked={useCloning}
                onChange={(e) => setUseCloning(e.target.checked)}
              />
            }
            label="Clone from existing experiment (recommended)"
          />

          {useCloning ? (
            <FormControl fullWidth required>
              <InputLabel>Clone from Experiment</InputLabel>
              <Select
                value={selectedCloneExperiment}
                onChange={(e: SelectChangeEvent) => setSelectedCloneExperiment(e.target.value)}
                label="Clone from Experiment"
              >
                {state.experiments.map((exp) => (
                  <MenuItem key={exp.id} value={exp.exp_name}>
                    {exp.exp_name} ({exp.env_id}) - {exp.framework}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          ) : (
            <FormControl fullWidth required>
              <InputLabel>Environment</InputLabel>
              <Select
                value={selectedEnvironment}
                onChange={(e: SelectChangeEvent) => setSelectedEnvironment(e.target.value)}
                label="Environment"
              >
                {environments.map((env) => (
                  <MenuItem key={env.registration_id} value={env.registration_id}>
                    {env.env_name} ({env.registration_id})
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          )}

          <Typography variant="body2" color="text.secondary">
            This will create a new experiment and start a DynamicRLHF training session.
            The training will use human feedback collected through the interface.
          </Typography>
        </Box>
      </DialogContent>
      
      <DialogActions>
        <Button onClick={handleClose} disabled={loading}>
          Cancel
        </Button>
        <Button
          onClick={handleStartTraining}
          variant="contained"
          disabled={loading || !experimentName || (useCloning ? !selectedCloneExperiment : !selectedEnvironment)}
          startIcon={loading ? <CircularProgress size={20} /> : undefined}
        >
          {loading ? 'Starting...' : 'Start Training'}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default DynamicRLHFModal;