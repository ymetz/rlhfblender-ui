import { describe, expect, it } from 'vitest';
import {
  BackendQueryContext,
  buildLiveQueryContext,
  evaluateStructuredQuery,
  parseNaturalQuery,
} from './stateQueryEngine';

function createSyntheticRoboticsContext(): BackendQueryContext {
  // 2 episodes x 4 steps = 8 states total
  // Ep 0: arm on left (x = -0.15 .. -0.10), gripper closes near puck, reaches goal at step 3
  // Ep 1: arm on right (x = +0.20 .. +0.25), gripper stays open, far from goal
  return {
    env_id: 'metaworld-sweep-into-v3',
    is_robotics: true,
    physical_units: true,
    total_states: 8,
    episode_nums: [0, 1],
    episode_indices: [0, 0, 0, 0, 1, 1, 1, 1],
    features: {
      arm_x: [-0.15, -0.14, -0.12, -0.10, 0.20, 0.22, 0.24, 0.25],
      arm_y: [0.60, 0.65, 0.72, 0.80, 0.45, 0.46, 0.45, 0.44],
      arm_z: [0.18, 0.10, 0.09, 0.09, 0.20, 0.21, 0.22, 0.22],
      gripper_open: [0.95, 0.40, 0.35, 0.35, 1.0, 1.0, 0.98, 0.98],
      arm_speed: [0.0, 0.09, 0.07, 0.08, 0.0, 0.02, 0.02, 0.01],
      arm_to_puck_dist: [0.18, 0.06, 0.04, 0.04, 0.32, 0.34, 0.35, 0.36],
      puck_to_goal_dist: [0.22, 0.16, 0.09, 0.04, 0.24, 0.24, 0.24, 0.24],
      puck_x: [-0.08, -0.06, -0.03, 0.0, 0.05, 0.05, 0.05, 0.05],
      puck_y: [0.62, 0.68, 0.76, 0.83, 0.62, 0.62, 0.62, 0.62],
      puck_z: [0.07, 0.07, 0.07, 0.02, 0.07, 0.07, 0.07, 0.07],
      action_dx: [-0.5, -0.4, 0.1, 0.0, 0.6, 0.5, 0.4, 0.3],
      action_dy: [0.4, 0.6, 0.7, 0.5, -0.2, -0.1, 0.0, 0.0],
      action_dz: [-0.6, -0.2, 0.0, 0.0, 0.3, 0.2, 0.1, 0.0],
      action_gripper: [0.5, 0.8, 0.8, 0.8, -0.8, -0.8, -0.8, -0.8],
      action_magnitude: [0.9, 1.0, 1.07, 0.94, 1.06, 0.97, 0.9, 0.85],
      env_reward: [0.1, 0.4, 1.2, 8.5, 0.05, 0.04, 0.04, 0.03],
      step: [0, 1, 2, 3, 0, 1, 2, 3],
      episode_progress: [0, 0.333, 0.667, 1, 0, 0.333, 0.667, 1],
    },
    feature_specs: [
      { id: 'arm_x', label: 'Robot Arm Left/Right (X)', category: 'robotics_state', unit: 'm' },
      { id: 'gripper_open', label: 'Gripper Openness', category: 'robotics_state', unit: '0..1' },
      { id: 'arm_to_puck_dist', label: 'Gripper-to-Puck Distance', category: 'robotics_state', unit: 'm' },
      { id: 'puck_to_goal_dist', label: 'Puck-to-Goal Distance', category: 'robotics_state', unit: 'm' },
      { id: 'action_dx', label: 'Action Move Left/Right (ΔX)', category: 'action', unit: '-1..1' },
    ],
    feature_stats: {},
    state_vectors: [
      [-1.1, 0.0, 0.5],
      [-1.0, 0.4, -0.8],
      [-0.9, 0.8, -0.9],
      [-0.8, 1.2, -1.0],
      [1.0, -0.6, 0.9],
      [1.1, -0.6, 0.95],
      [1.2, -0.6, 1.0],
      [1.25, -0.6, 1.0],
    ],
    action_vectors: [
      [-0.5, 0.4, -0.6, 0.5],
      [-0.4, 0.6, -0.2, 0.8],
      [0.1, 0.7, 0.0, 0.8],
      [0.0, 0.5, 0.0, 0.8],
      [0.6, -0.2, 0.3, -0.8],
      [0.5, -0.1, 0.2, -0.8],
      [0.4, 0.0, 0.1, -0.8],
      [0.3, 0.0, 0.0, -0.8],
    ],
  };
}

describe('stateQueryEngine', () => {
  const backendCtx = createSyntheticRoboticsContext();
  const liveCtx = buildLiveQueryContext({
    envId: 'metaworld-sweep-into-v3',
    projectionStates: [
      [-2, 0],
      [-1.5, 0.5],
      [-1, 1],
      [-0.5, 1.5],
      [2, -1],
      [2.2, -1.1],
      [2.4, -1.2],
      [2.5, -1.2],
    ],
    episodeIndices: backendCtx.episode_indices,
    actionData: backendCtx.action_vectors,
    predictedRewards: [0.1, 0.5, 1.5, 9.0, 0.05, 0.04, 0.03, 0.02],
    predictedUncertainties: [0.2, 0.3, 0.8, 0.9, 0.1, 0.1, 0.15, 0.12],
    differenceAnalysis: null,
    backendContext: backendCtx,
  });

  it('parses and evaluates free-form robotics spatial queries ("robot arm on the left" vs "on the right")', () => {
    const leftAst = parseNaturalQuery('robot arm on the left', liveCtx);
    expect(leftAst.target).toBe('states');
    expect(leftAst.clauses[0].field).toBe('arm_x');
    expect(leftAst.clauses[0].operator).toBe('below');

    const leftEval = evaluateStructuredQuery(leftAst, liveCtx);
    expect(leftEval.matchedStateIndices).toEqual([0, 1, 2, 3]);
    expect(leftEval.matchedEpisodeIndices).toEqual([0]);

    const rightAst = parseNaturalQuery('robot arm on the right', liveCtx);
    const rightEval = evaluateStructuredQuery(rightAst, liveCtx);
    expect(rightEval.matchedStateIndices).toEqual([4, 5, 6, 7]);
    expect(rightEval.matchedEpisodeIndices).toEqual([1]);
  });

  it('parses compound robotics queries ("gripper closed and near puck")', () => {
    const ast = parseNaturalQuery('gripper closed and near puck', liveCtx);
    expect(ast.clauses).toHaveLength(2);
    const res = evaluateStructuredQuery(ast, liveCtx);
    // Steps 1, 2, 3 in Episode 0 have gripper_open < 0.5 and arm_to_puck_dist < 0.10
    expect(res.matchedStateIndices).toEqual([1, 2, 3]);
  });

  it('supports querying state-action transitions ("states with actions moving left")', () => {
    const ast = parseNaturalQuery('states with actions moving left', liveCtx);
    expect(ast.target).toBe('transitions');
    expect(ast.clauses[0].field).toBe('action_dx');
    const res = evaluateStructuredQuery(ast, liveCtx);
    expect(res.matchedStateIndices).toEqual([0, 1]);
  });

  it('supports trajectory-level queries ("trajectories where puck reaches goal")', () => {
    const ast = parseNaturalQuery('trajectories where puck reaches goal', liveCtx);
    expect(ast.target).toBe('trajectories');
    const res = evaluateStructuredQuery(ast, liveCtx);
    expect(res.matchedEpisodeIndices).toEqual([0]);
    expect(res.matchedStateIndices).toEqual([0, 1, 2, 3]);
  });

  it('evaluates structured metric & relational queries ("reward above 0.4", "similar to selected state", "action different from selected state")', () => {
    const rewardAst = parseNaturalQuery('all states with reward above 0.4', liveCtx);
    const rewardEval = evaluateStructuredQuery(rewardAst, liveCtx);
    expect(rewardEval.matchedStateIndices).toEqual([1, 2, 3]);

    const simSelectedAst = parseNaturalQuery('all states with state similar to selected state', liveCtx);
    // Without anchor state, reports missingSelectedState cleanly
    const missingAnchorEval = evaluateStructuredQuery(simSelectedAst, liveCtx, null);
    expect(missingAnchorEval.missingSelectedState).toBe(true);
    expect(missingAnchorEval.matchedStateIndices).toEqual([]);

    // With anchor state at index 6 (Episode 1 right-side cluster), matches nearby states in Ep 1
    const anchoredEval = evaluateStructuredQuery(simSelectedAst, liveCtx, 6);
    expect(anchoredEval.missingSelectedState).toBe(false);
    expect(anchoredEval.matchedStateIndices).toContain(6);
    expect(anchoredEval.matchedStateIndices.every((idx) => idx >= 4)).toBe(true);

    // Action different from selected state (anchor index 0 in Ep 0 has negative dx & closing gripper -> Ep 1 actions are furthest)
    const diffActionAst = parseNaturalQuery(
      'states with actions where action is different from selected state',
      liveCtx,
    );
    expect(diffActionAst.target).toBe('transitions');
    const diffActionEval = evaluateStructuredQuery(diffActionAst, liveCtx, 0);
    expect(diffActionEval.matchedStateIndices.every((idx) => idx >= 4)).toBe(true);
  });
});
