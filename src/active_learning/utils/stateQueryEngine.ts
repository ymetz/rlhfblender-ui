import type { TrajectoryDifferenceAnalysis } from './trajectoryDifference';

export type QueryTarget = 'states' | 'transitions' | 'trajectories';
export type QueryCombinator = 'and' | 'or';
export type TrajectoryAggregator = 'any_step' | 'at_least_25pct' | 'final_step' | 'episode_mean';

export type QueryOperator =
  | 'above'
  | 'below'
  | 'equal'
  | 'between'
  | 'similar_to'
  | 'different_from';

export type QueryReference =
  | 'value'
  | 'median'
  | 'mean'
  | 'p75'
  | 'p25'
  | 'selected_state'
  | 'initial_state'
  | 'goal_state';

export interface QueryClause {
  id: string;
  field: string;
  operator: QueryOperator;
  reference: QueryReference;
  value: number;
  valueTo?: number;
  quantile: number; // 0.05..0.60 for similar_to / different_from
}

export interface StructuredQueryAST {
  target: QueryTarget;
  combinator: QueryCombinator;
  trajectoryAgg: TrajectoryAggregator;
  clauses: QueryClause[];
}

export interface QueryFeatureSpec {
  id: string;
  label: string;
  category: 'robotics_state' | 'action' | 'metric' | 'vector' | 'state';
  unit: string;
}

export interface QueryFeatureStats {
  min: number;
  max: number;
  mean: number;
  median: number;
  p25: number;
  p75: number;
  std: number;
}

export interface BackendQueryContext {
  env_id: string;
  is_robotics: boolean;
  physical_units: boolean;
  total_states: number;
  episode_nums: number[];
  episode_indices: number[];
  features: Record<string, number[]>;
  feature_specs: QueryFeatureSpec[];
  feature_stats: Record<string, QueryFeatureStats>;
  state_vectors: number[][];
  action_vectors: number[][];
}

export interface LiveQueryContext {
  envId: string;
  isRobotics: boolean;
  physicalUnits: boolean;
  totalStates: number;
  episodeIndices: number[];
  features: Record<string, number[]>;
  featureSpecs: QueryFeatureSpec[];
  featureStats: Record<string, QueryFeatureStats>;
  stateVectors: number[][];
  actionVectors: number[][];
  projectionCoords: number[][];
}

export interface QueryEvaluationResult {
  target: QueryTarget;
  matchedStateIndices: number[];
  matchedStateSet: Set<number>;
  matchedEpisodeIndices: number[];
  matchedEpisodeSet: Set<number>;
  episodeMatchCounts: Map<number, number>;
  totalStates: number;
  totalEpisodes: number;
  summaryLabel: string;
  requiresSelectedState: boolean;
  missingSelectedState: boolean;
}

export interface QueryPreset {
  id: string;
  label: string;
  category: 'robotics' | 'relational' | 'metric';
  description: string;
  naturalQuery: string;
  ast: Omit<StructuredQueryAST, 'clauses'> & {
    clauses: Array<Omit<QueryClause, 'id'>>;
  };
}

export const QUERY_ACCENT_COLOR = '#0891b2'; // Crisp cyan-teal distinct from purple Decision Points & red selection

let clauseCounter = 0;
export function createClauseId(): string {
  clauseCounter += 1;
  return `qclause-${Date.now()}-${clauseCounter}`;
}

export function isVectorField(field: string): boolean {
  return field === 'state' || field === 'action' || field === 'projection_2d';
}

export function computeStatsForArray(values: number[]): QueryFeatureStats {
  const clean = values.filter((v) => Number.isFinite(v));
  if (clean.length === 0) {
    return { min: 0, max: 0, mean: 0, median: 0, p25: 0, p75: 0, std: 0 };
  }
  const sorted = [...clean].sort((a, b) => a - b);
  const n = sorted.length;
  const quantileAt = (q: number): number => {
    if (n === 1) return sorted[0];
    const pos = q * (n - 1);
    const lo = Math.floor(pos);
    const hi = Math.min(n - 1, Math.ceil(pos));
    const frac = pos - lo;
    return sorted[lo] * (1 - frac) + sorted[hi] * frac;
  };
  const mean = clean.reduce((acc, v) => acc + v, 0) / n;
  const variance = clean.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / n;
  return {
    min: Number(sorted[0].toFixed(5)),
    max: Number(sorted[n - 1].toFixed(5)),
    mean: Number(mean.toFixed(5)),
    median: Number(quantileAt(0.5).toFixed(5)),
    p25: Number(quantileAt(0.25).toFixed(5)),
    p75: Number(quantileAt(0.75).toFixed(5)),
    std: Number(Math.sqrt(Math.max(0, variance)).toFixed(5)),
  };
}

/**
 * Combine backend kinematic/state features with live frontend projection & reward-model arrays.
 * Gracefully works even before the backend `/projection/query_context` call finishes.
 */
export function buildLiveQueryContext(params: {
  envId: string;
  projectionStates: number[][];
  episodeIndices: number[];
  actionData: any[];
  predictedRewards: number[];
  predictedUncertainties: number[];
  differenceAnalysis: TrajectoryDifferenceAnalysis | null;
  backendContext?: BackendQueryContext | null;
  keepMask?: boolean[] | null;
}): LiveQueryContext {
  const {
    envId,
    projectionStates = [],
    episodeIndices = [],
    actionData = [],
    predictedRewards = [],
    predictedUncertainties = [],
    differenceAnalysis = null,
    backendContext = null,
    keepMask = null,
  } = params;

  const n = projectionStates.length;
  const normEnv = (envId || backendContext?.env_id || '').toLowerCase();
  const isRobotics = Boolean(
    backendContext?.is_robotics ||
      normEnv.includes('metaworld') ||
      normEnv.includes('sawyer') ||
      normEnv.includes('fetch') ||
      normEnv.includes('panda'),
  );

  const applyKeep = <T>(arr: T[] | undefined): T[] => {
    if (!Array.isArray(arr)) return [];
    if (arr.length === n) return arr;
    if (keepMask && arr.length === keepMask.length) {
      const filtered = arr.filter((_, idx) => keepMask[idx]);
      if (filtered.length === n) return filtered;
    }
    return arr.slice(0, n);
  };

  const features: Record<string, number[]> = {};
  const featureStats: Record<string, QueryFeatureStats> = {};

  // 1. Copy backend features if aligned
  if (backendContext && backendContext.features) {
    for (const [key, rawArr] of Object.entries(backendContext.features)) {
      const aligned = applyKeep(rawArr);
      if (aligned.length === n) {
        features[key] = aligned;
      }
    }
  }

  // 2. Build step & episode progress if not present
  if (!features.step || features.step.length !== n) {
    const stepArr = new Array<number>(n).fill(0);
    const progArr = new Array<number>(n).fill(0);
    let start = 0;
    while (start < n) {
      const ep = episodeIndices[start] ?? 0;
      let end = start;
      while (end + 1 < n && (episodeIndices[end + 1] ?? 0) === ep) {
        end += 1;
      }
      const len = Math.max(1, end - start);
      for (let i = start; i <= end; i++) {
        stepArr[i] = i - start;
        progArr[i] = (i - start) / len;
      }
      start = end + 1;
    }
    features.step = stepArr;
    features.episode_progress = progArr;
  }

  // 3. Build action vectors & action features from live actionData if missing
  const parsedActionVectors: number[][] = new Array(n);
  let actionDim = 0;
  for (let i = 0; i < n; i++) {
    const raw = actionData[i];
    if (Array.isArray(raw)) {
      const vec = raw.map((v) => (Number.isFinite(Number(v)) ? Number(v) : 0));
      parsedActionVectors[i] = vec;
      actionDim = Math.max(actionDim, vec.length);
    } else if (typeof raw === 'number' && Number.isFinite(raw)) {
      parsedActionVectors[i] = [raw];
      actionDim = Math.max(actionDim, 1);
    } else {
      parsedActionVectors[i] = [];
    }
  }
  for (let i = 0; i < n; i++) {
    if (parsedActionVectors[i].length < actionDim) {
      parsedActionVectors[i] = [
        ...parsedActionVectors[i],
        ...new Array(actionDim - parsedActionVectors[i].length).fill(0),
      ];
    }
  }

  const backendActionVectors = applyKeep(backendContext?.action_vectors);
  const actionVectors =
    backendActionVectors.length === n && backendActionVectors[0]?.length > 0
      ? backendActionVectors
      : parsedActionVectors;

  if (!features.action_magnitude && actionDim > 0) {
    features.action_magnitude = actionVectors.map((vec) =>
      Math.hypot(...vec.map((v) => Number(v) || 0)),
    );
  }
  if (isRobotics && actionDim >= 4 && !features.action_dx) {
    features.action_dx = actionVectors.map((v) => v[0] ?? 0);
    features.action_dy = actionVectors.map((v) => v[1] ?? 0);
    features.action_dz = actionVectors.map((v) => v[2] ?? 0);
    features.action_gripper = actionVectors.map((v) => v[3] ?? 0);
  }

  // 4. Live RLHF model predictions & local trajectory divergence
  if (predictedRewards.length === n) {
    features.predicted_reward = predictedRewards;
  } else if (features.env_reward) {
    features.predicted_reward = features.env_reward;
  } else {
    features.predicted_reward = new Array(n).fill(0);
  }

  if (predictedUncertainties.length === n) {
    features.uncertainty = predictedUncertainties;
  } else {
    features.uncertainty = new Array(n).fill(0);
  }

  const divArr = new Array<number>(n).fill(0);
  if (differenceAnalysis?.byGlobalIndex) {
    differenceAnalysis.byGlobalIndex.forEach((rec, globalIdx) => {
      if (globalIdx >= 0 && globalIdx < n) {
        divArr[globalIdx] = rec.combinedDivergence;
      }
    });
  }
  features.divergence = divArr;

  // 5. State vectors (use standardized backend state vectors when available, else 2D projection)
  const backendStateVectors = applyKeep(backendContext?.state_vectors);
  const stateVectors =
    backendStateVectors.length === n && backendStateVectors[0]?.length > 0
      ? backendStateVectors
      : projectionStates.map((pt) => [Number(pt?.[0]) || 0, Number(pt?.[1]) || 0]);

  // 6. Build unified feature specifications in clean UI display order
  const seenIds = new Set<string>();
  const featureSpecs: QueryFeatureSpec[] = [];
  const pushSpec = (spec: QueryFeatureSpec) => {
    if (seenIds.has(spec.id)) return;
    seenIds.add(spec.id);
    featureSpecs.push(spec);
  };

  // Primary RLHF & Relational vectors first
  pushSpec({ id: 'predicted_reward', label: 'Predicted Reward', category: 'metric', unit: '' });
  pushSpec({ id: 'uncertainty', label: 'Uncertainty', category: 'metric', unit: '' });
  pushSpec({ id: 'divergence', label: 'Decision Divergence (Δ)', category: 'metric', unit: '0..1' });
  pushSpec({ id: 'state', label: 'State (Full Kinematic)', category: 'vector', unit: 'vec' });
  pushSpec({ id: 'action', label: 'Action (Full Vector)', category: 'vector', unit: 'vec' });
  pushSpec({ id: 'projection_2d', label: '2D Projection Position', category: 'vector', unit: 'xy' });

  if (backendContext?.feature_specs) {
    for (const spec of backendContext.feature_specs) {
      if (spec.id === 'state' || spec.id === 'action') continue;
      if (features[spec.id] && features[spec.id].length === n) {
        pushSpec(spec);
      }
    }
  } else {
    if (isRobotics && features.action_dx) {
      pushSpec({ id: 'action_dx', label: 'Action Move Left/Right (ΔX)', category: 'action', unit: '-1..1' });
      pushSpec({ id: 'action_dy', label: 'Action Move Back/Forward (ΔY)', category: 'action', unit: '-1..1' });
      pushSpec({ id: 'action_dz', label: 'Action Move Down/Up (ΔZ)', category: 'action', unit: '-1..1' });
      pushSpec({ id: 'action_gripper', label: 'Action Gripper Open/Close', category: 'action', unit: '-1..1' });
    }
    if (features.action_magnitude) {
      pushSpec({ id: 'action_magnitude', label: 'Action Magnitude', category: 'action', unit: 'L2' });
    }
    pushSpec({ id: 'episode_progress', label: 'Episode Progress', category: 'metric', unit: '0..1' });
  }
  if (features.step) {
    pushSpec({ id: 'step', label: 'Step in Episode', category: 'metric', unit: 't' });
  }

  for (const [key, arr] of Object.entries(features)) {
    featureStats[key] = computeStatsForArray(arr);
  }

  return {
    envId: backendContext?.env_id || envId || '',
    isRobotics,
    physicalUnits: Boolean(backendContext?.physical_units),
    totalStates: n,
    episodeIndices,
    features,
    featureSpecs,
    featureStats,
    stateVectors,
    actionVectors,
    projectionCoords: projectionStates,
  };
}

// ============================================================================
// Deterministic Semantic + Kinematic Natural-Language Parser
// ============================================================================

const FIELD_SYNONYMS: Array<[RegExp, string]> = [
  [/\b(predicted\s+reward|reward\s+prediction)\b/i, 'predicted_reward'],
  [/\b(env(?:ironment)?\s+reward|true\s+reward)\b/i, 'env_reward'],
  [/\brewards?\b/i, 'predicted_reward'],
  [/\buncertaint(?:y|ies)\b/i, 'uncertainty'],
  [/\b(divergence|decision\s+fork)\b/i, 'divergence'],
  [/\b(gripper[- ]to[- ]puck|arm[- ]to[- ]puck|distance\s+to\s+(?:puck|object))\b/i, 'arm_to_puck_dist'],
  [/\b(puck[- ]to[- ]goal|distance\s+to\s+(?:goal|hole))\b/i, 'puck_to_goal_dist'],
  [/\b(arm\s*x|tcp\s*x|hand\s*x)\b/i, 'arm_x'],
  [/\b(arm\s*y|tcp\s*y|hand\s*y|reach\s+depth)\b/i, 'arm_y'],
  [/\b(arm\s*z|tcp\s*z|hand\s*z|arm\s+height|gripper\s+height)\b/i, 'arm_z'],
  [/\b(gripper|claw)\b/i, 'gripper_open'],
  [/\b(arm\s+speed|hand\s+speed|speed|velocity)\b/i, 'arm_speed'],
  [/\b(puck\s*x|object\s*x)\b/i, 'puck_x'],
  [/\b(puck\s*y|object\s*y)\b/i, 'puck_y'],
  [/\b(puck\s*z|object\s*z|puck\s+height)\b/i, 'puck_z'],
  [/\b(action\s+magnitude|action\s+norm|effort)\b/i, 'action_magnitude'],
  [/\b(action\s*dx|action\s*x)\b/i, 'action_dx'],
  [/\b(action\s*dy|action\s*y)\b/i, 'action_dy'],
  [/\b(action\s*dz|action\s*z)\b/i, 'action_dz'],
  [/\b(2d\s+position|map\s+position|projection)\b/i, 'projection_2d'],
  [/\bactions?\b/i, 'action'],
  [/\bstates?\b/i, 'state'],
  [/\bsteps?\b/i, 'step'],
];

function parseReferenceToken(raw: string): { reference: QueryReference; value: number } {
  const s = raw.trim().toLowerCase();
  if (/\b(selected|current|clicked|anchor)\b/.test(s)) {
    return { reference: 'selected_state', value: 0 };
  }
  if (/\bmedian\b/.test(s)) {
    return { reference: 'median', value: 0 };
  }
  if (/\b(mean|average|avg)\b/.test(s)) {
    return { reference: 'mean', value: 0 };
  }
  if (/\b(initial|start|first|beginning)\b/.test(s)) {
    return { reference: 'initial_state', value: 0 };
  }
  if (/\b(goal|best|target|optimal)\b/.test(s)) {
    return { reference: 'goal_state', value: 0 };
  }
  if (/\b(p75|75th|top\s*25%|upper\s*quartile)\b/.test(s)) {
    return { reference: 'p75', value: 0 };
  }
  if (/\b(p25|25th|bottom\s*25%|lower\s*quartile)\b/.test(s)) {
    return { reference: 'p25', value: 0 };
  }
  const numMatch = s.match(/[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?/);
  if (numMatch) {
    return { reference: 'value', value: parseFloat(numMatch[0]) };
  }
  return { reference: 'median', value: 0 };
}

function makeClause(
  field: string,
  operator: QueryOperator,
  reference: QueryReference,
  value = 0,
  quantile = 0.2,
): QueryClause {
  return {
    id: createClauseId(),
    field,
    operator,
    reference,
    value,
    quantile,
  };
}

function parseSingleClauseSegment(
  seg: string,
  isRobotics: boolean,
  physicalUnits: boolean,
): QueryClause[] {
  const s = seg.trim().toLowerCase();
  if (!s) return [];

  if (isRobotics) {
    // Object / puck spatial phrases
    if (
      /\b(puck|object|block)\b.*\b(in\s+hole|near\s+goal|at\s+goal|reaches?\s+goal|swept|goal)\b/.test(s) ||
      /\b(reaches?\s+goal|task\s+solved|in\s+the\s+hole|swept\s+into)\b/.test(s)
    ) {
      return [makeClause('puck_to_goal_dist', 'below', physicalUnits ? 'value' : 'p25', 0.08)];
    }
    if (/\b(puck|object|block)\b.*\bfar\s+from\s+goal\b/.test(s)) {
      return [makeClause('puck_to_goal_dist', 'above', physicalUnits ? 'value' : 'p75', 0.18)];
    }
    if (/\b(puck|object|block)\b.*\bleft\b/.test(s)) {
      return [makeClause('puck_x', 'below', physicalUnits ? 'value' : 'median', -0.02)];
    }
    if (/\b(puck|object|block)\b.*\bright\b/.test(s)) {
      return [makeClause('puck_x', 'above', physicalUnits ? 'value' : 'median', 0.02)];
    }

    // Action / motion phrases
    if (/\b(moving|action|pushing|pulling|going)\s+left\b/.test(s)) {
      return [makeClause('action_dx', 'below', 'value', -0.25)];
    }
    if (/\b(moving|action|pushing|pulling|going)\s+right\b/.test(s)) {
      return [makeClause('action_dx', 'above', 'value', 0.25)];
    }
    if (/\b(moving|action|pushing|reaching)\s+(forward|ahead)\b/.test(s)) {
      return [makeClause('action_dy', 'above', 'value', 0.25)];
    }
    if (/\b(moving|action|pulling|retracting)\s+(back|backward)\b/.test(s)) {
      return [makeClause('action_dy', 'below', 'value', -0.25)];
    }
    if (/\b(moving\s+up|lifting|raising)\b/.test(s)) {
      return [makeClause('action_dz', 'above', 'value', 0.25)];
    }
    if (/\b(moving\s+down|lowering|descending)\b/.test(s)) {
      return [makeClause('action_dz', 'below', 'value', -0.25)];
    }
    if (/\bclosing\s+(?:the\s+)?(gripper|claw)\b/.test(s)) {
      return [makeClause('action_gripper', 'above', 'value', 0.25)];
    }
    if (/\bopening\s+(?:the\s+)?(gripper|claw)\b/.test(s)) {
      return [makeClause('action_gripper', 'below', 'value', -0.25)];
    }

    // Combined phrase e.g. "gripper closed near puck"
    if (/\b(gripper|claw)\s+(?:is\s+)?closed\b.*\bnear\s+(?:the\s+)?(puck|object)\b/.test(s)) {
      return [
        makeClause('gripper_open', 'below', physicalUnits ? 'value' : 'p25', 0.5),
        makeClause('arm_to_puck_dist', 'below', physicalUnits ? 'value' : 'p25', 0.1),
      ];
    }

    // Robot arm pose phrases ("robot arm on the left", "arm on the right", etc.)
    if (/\b(arm|robot|gripper|hand|end[- ]effector)?\s*(?:is\s+)?(?:on\s+the\s+|to\s+the\s+|at\s+the\s+)?left(?:\s+side)?\b/.test(s)) {
      return [makeClause('arm_x', 'below', physicalUnits ? 'value' : 'median', -0.02)];
    }
    if (/\b(arm|robot|gripper|hand|end[- ]effector)?\s*(?:is\s+)?(?:on\s+the\s+|to\s+the\s+|at\s+the\s+)?right(?:\s+side)?\b/.test(s)) {
      return [makeClause('arm_x', 'above', physicalUnits ? 'value' : 'median', 0.02)];
    }
    if (/\b(arm|robot|gripper|hand)\b.*\b(center(?:ed)?|middle)\b/.test(s)) {
      return [makeClause('arm_x', 'equal', physicalUnits ? 'value' : 'median', 0.0)];
    }
    if (/\b(gripper|claw)\s+(?:is\s+)?(closed|shut|pinching)\b|\b(grasping|holding)\b/.test(s)) {
      return [makeClause('gripper_open', 'below', physicalUnits ? 'value' : 'p25', 0.5)];
    }
    if (/\b(gripper|claw)\s+(?:is\s+)?open\b/.test(s)) {
      return [makeClause('gripper_open', 'above', physicalUnits ? 'value' : 'median', 0.75)];
    }
    if (/\b(near|close\s+to|touching|at)\s+(?:the\s+)?(puck|object|block)\b/.test(s)) {
      return [makeClause('arm_to_puck_dist', 'below', physicalUnits ? 'value' : 'p25', 0.1)];
    }
    if (/\bfar\s+from\s+(?:the\s+)?(puck|object|block)\b/.test(s)) {
      return [makeClause('arm_to_puck_dist', 'above', physicalUnits ? 'value' : 'p75', 0.2)];
    }
    if (/\b(arm|gripper|hand)\s+(?:is\s+)?(high|raised|up|elevated)\b|\babove\s+table\b/.test(s)) {
      return [makeClause('arm_z', 'above', physicalUnits ? 'value' : 'p75', 0.14)];
    }
    if (/\b(arm|gripper|hand)\s+(?:is\s+)?(low|down)\b|\bnear\s+table\b/.test(s)) {
      return [makeClause('arm_z', 'below', physicalUnits ? 'value' : 'p25', 0.105)];
    }
    if (/\b(arm|gripper|hand)\s+(?:is\s+)?(forward|far|extended)\b/.test(s)) {
      return [makeClause('arm_y', 'above', physicalUnits ? 'value' : 'p75', 0.68)];
    }
    if (/\b(arm|gripper|hand)\s+(?:is\s+)?(back|retracted|close\s+to\s+base)\b/.test(s)) {
      return [makeClause('arm_y', 'below', physicalUnits ? 'value' : 'p25', 0.55)];
    }
    if (/\b(moving\s+fast|fast\s+arm|high\s+speed)\b/.test(s)) {
      return [makeClause('arm_speed', 'above', 'p75', 0)];
    }
    if (/\b(stationary|stopped|still|slow)\b/.test(s)) {
      return [makeClause('arm_speed', 'below', 'p25', 0)];
    }
  }

  // Metric adjectives
  if (/\bhigh\s+uncertaint/.test(s) || s === 'uncertain' || s === 'most uncertain') {
    return [makeClause('uncertainty', 'above', 'p75', 0)];
  }
  if (/\blow\s+uncertaint/.test(s) || s === 'confident' || s === 'certain') {
    return [makeClause('uncertainty', 'below', 'p25', 0)];
  }
  if (/\bhigh\s+reward/.test(s)) {
    return [makeClause('predicted_reward', 'above', 'p75', 0)];
  }
  if (/\blow\s+reward/.test(s)) {
    return [makeClause('predicted_reward', 'below', 'p25', 0)];
  }
  if (/\b(high\s+divergence|decision\s+points?|divergent)\b/.test(s)) {
    return [makeClause('divergence', 'above', 'value', 0.28)];
  }

  // Structured relational expressions:
  // e.g. "reward above 0.0", "state similar to median state", "action different from selected state"
  const relMatch = s.match(
    /^(.*?)\s*(?:is\s+|are\s+)?(similar\s+to|close\s+to|like|near|different\s+from|far\s+from|unlike|!=|above|greater\s+than|more\s+than|over|>=|>|below|less\s+than|under|<=|<|equal\s+to|equals?|==|=|around|approximately)\s+(.+)$/,
  );
  if (relMatch) {
    const lhs = relMatch[1].trim();
    const opRaw = relMatch[2].trim();
    const rhs = relMatch[3].trim();

    let field = 'state';
    for (const [pattern, mapped] of FIELD_SYNONYMS) {
      if (pattern.test(lhs)) {
        field = mapped;
        break;
      }
    }
    if (!lhs && /\baction\b/.test(rhs)) {
      field = 'action';
    }

    let operator: QueryOperator = 'equal';
    if (/^(similar|close|like|near)/.test(opRaw)) {
      operator = 'similar_to';
    } else if (/^(different|far|unlike|!=)/.test(opRaw)) {
      operator = 'different_from';
    } else if (/^(above|greater|more|over|>)/.test(opRaw)) {
      operator = 'above';
    } else if (/^(below|less|under|<)/.test(opRaw)) {
      operator = 'below';
    }

    let { reference, value } = parseReferenceToken(rhs);
    if ((operator === 'similar_to' || operator === 'different_from') && reference === 'value') {
      reference = 'median';
    }
    const defaultQuantile = operator === 'different_from' ? 0.25 : 0.2;
    return [makeClause(field, operator, reference, value, defaultQuantile)];
  }

  return [];
}

export function parseNaturalQuery(
  queryText: string,
  context?: Pick<LiveQueryContext, 'isRobotics' | 'physicalUnits'> | null,
): StructuredQueryAST {
  const isRobotics = context?.isRobotics ?? true;
  const physicalUnits = context?.physicalUnits ?? true;
  const raw = (queryText || '').trim();
  const lower = raw.toLowerCase();

  let target: QueryTarget = 'states';
  let trajectoryAgg: TrajectoryAggregator = 'any_step';

  if (/\b(trajector(?:y|ies)|episodes?)\b/.test(lower)) {
    target = 'trajectories';
    if (/\b(end(?:s|ing)?|final|finish(?:es|ing)?)\b/.test(lower)) {
      trajectoryAgg = 'final_step';
    } else if (/\b(most|majority|mostly|at least 25%|sustained)\b/.test(lower)) {
      trajectoryAgg = 'at_least_25pct';
    } else if (/\b(average|avg|mean|total)\b/.test(lower)) {
      trajectoryAgg = 'episode_mean';
    }
  } else if (/\b(states?\s+with\s+actions?|state[- ]actions?|transitions?)\b/.test(lower)) {
    target = 'transitions';
  }

  const combinator: QueryCombinator =
    /\s+or\s+/.test(lower) && !/\s+and\s+/.test(lower) ? 'or' : 'and';

  const cleaned = lower
    .replace(
      /^(?:find\s+|show\s+|select\s+|get\s+)?(?:all\s+)?(?:states?\s+with\s+actions?|state[- ]actions?|transitions?|trajector(?:y|ies)|episodes?|states?)(?:\s+(?:where|with|having|that\s+have|in\s+which|ending\s+with))?\s*/,
      '',
    )
    .trim();

  const segments = (cleaned || lower)
    .split(/\s+(?:and|or)\s+|,\s*(?=[a-z])/i)
    .map((part) => part.trim())
    .filter(Boolean);

  const clauses: QueryClause[] = [];
  let hasActionField = false;

  for (const seg of segments) {
    const parsed = parseSingleClauseSegment(seg, isRobotics, physicalUnits);
    for (const c of parsed) {
      if (c.field.startsWith('action')) {
        hasActionField = true;
      }
      clauses.push(c);
    }
  }

  if (clauses.length === 0) {
    clauses.push(makeClause('predicted_reward', 'above', 'median', 0));
  }

  if (hasActionField && target === 'states' && !/^\s*(?:all\s+)?states\b/.test(lower)) {
    target = 'transitions';
  }

  return {
    target,
    combinator,
    trajectoryAgg,
    clauses,
  };
}

// ============================================================================
// Client-Side Structured AST Evaluator (< 1 ms for 2,500 states)
// ============================================================================

function computePercentile(values: number[], pct: number): number {
  const clean = values.filter((v) => Number.isFinite(v));
  if (clean.length === 0) return 0;
  const sorted = [...clean].sort((a, b) => a - b);
  const pos = Math.max(0, Math.min(1, pct / 100)) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(sorted.length - 1, Math.ceil(pos));
  const frac = pos - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

function resolveVectorAnchor(
  matrix: number[][],
  reference: QueryReference,
  stepArr: number[],
  rewardArr: number[],
  selectedStateIndex: number | null,
): number[] {
  const n = matrix.length;
  const dim = matrix[0]?.length ?? 0;
  if (n === 0 || dim === 0) return [];

  if (
    reference === 'selected_state' &&
    selectedStateIndex !== null &&
    selectedStateIndex >= 0 &&
    selectedStateIndex < n
  ) {
    return matrix[selectedStateIndex];
  }

  const subsetMedian = (indices: number[]): number[] => {
    const useIndices = indices.length > 0 ? indices : Array.from({ length: n }, (_, i) => i);
    const out = new Array<number>(dim).fill(0);
    for (let d = 0; d < dim; d++) {
      const col = useIndices.map((idx) => matrix[idx]?.[d] ?? 0);
      out[d] = computePercentile(col, 50);
    }
    return out;
  };

  if (reference === 'mean') {
    const out = new Array<number>(dim).fill(0);
    for (let i = 0; i < n; i++) {
      for (let d = 0; d < dim; d++) {
        out[d] += matrix[i]?.[d] ?? 0;
      }
    }
    return out.map((s) => s / n);
  }

  if (reference === 'initial_state') {
    const initIdxs: number[] = [];
    for (let i = 0; i < n; i++) {
      if ((stepArr[i] ?? 0) === 0) initIdxs.push(i);
    }
    return subsetMedian(initIdxs);
  }

  if (reference === 'goal_state') {
    const p95 = computePercentile(rewardArr, 95);
    const goalIdxs: number[] = [];
    for (let i = 0; i < n; i++) {
      if ((rewardArr[i] ?? -Infinity) >= p95) goalIdxs.push(i);
    }
    return subsetMedian(goalIdxs);
  }

  return subsetMedian([]);
}

function resolveScalarAnchor(
  arr: number[],
  reference: QueryReference,
  literalValue: number,
  stepArr: number[],
  rewardArr: number[],
  selectedStateIndex: number | null,
): number {
  if (reference === 'value') return literalValue;
  if (
    reference === 'selected_state' &&
    selectedStateIndex !== null &&
    selectedStateIndex >= 0 &&
    selectedStateIndex < arr.length
  ) {
    return arr[selectedStateIndex];
  }
  if (reference === 'mean') {
    const clean = arr.filter((v) => Number.isFinite(v));
    return clean.length ? clean.reduce((a, b) => a + b, 0) / clean.length : 0;
  }
  if (reference === 'p75') return computePercentile(arr, 75);
  if (reference === 'p25') return computePercentile(arr, 25);
  if (reference === 'initial_state') {
    const initVals = arr.filter((_, idx) => (stepArr[idx] ?? 0) === 0);
    return initVals.length ? computePercentile(initVals, 50) : computePercentile(arr, 50);
  }
  if (reference === 'goal_state') {
    const p95 = computePercentile(rewardArr, 95);
    const goalVals = arr.filter((_, idx) => (rewardArr[idx] ?? -Infinity) >= p95);
    return goalVals.length ? computePercentile(goalVals, 50) : computePercentile(arr, 50);
  }
  return computePercentile(arr, 50);
}

export function evaluateStructuredQuery(
  ast: StructuredQueryAST,
  context: LiveQueryContext,
  selectedStateIndex: number | null = null,
): QueryEvaluationResult {
  const n = context.totalStates;
  const episodeIndices = context.episodeIndices;
  const uniqueEpisodes = Array.from(new Set(episodeIndices)).sort((a, b) => a - b);

  const requiresSelectedState = ast.clauses.some((c) => c.reference === 'selected_state');
  const missingSelectedState =
    requiresSelectedState &&
    (selectedStateIndex === null || selectedStateIndex < 0 || selectedStateIndex >= n);

  if (n === 0 || episodeIndices.length !== n || missingSelectedState) {
    return {
      target: ast.target,
      matchedStateIndices: [],
      matchedStateSet: new Set(),
      matchedEpisodeIndices: [],
      matchedEpisodeSet: new Set(),
      episodeMatchCounts: new Map(),
      totalStates: n,
      totalEpisodes: uniqueEpisodes.length,
      summaryLabel: missingSelectedState
        ? 'Click any state on the map to set the reference anchor'
        : 'No states loaded',
      requiresSelectedState,
      missingSelectedState,
    };
  }

  const epToIndices = new Map<number, number[]>();
  uniqueEpisodes.forEach((ep) => epToIndices.set(ep, []));
  for (let i = 0; i < n; i++) {
    const ep = episodeIndices[i] ?? 0;
    epToIndices.get(ep)?.push(i);
  }

  const stepArr = context.features.step || new Array(n).fill(0);
  const rewardArr =
    context.features.predicted_reward || context.features.env_reward || new Array(n).fill(0);

  const useEpisodeMean = ast.target === 'trajectories' && ast.trajectoryAgg === 'episode_mean';

  const clauseMasks: boolean[][] = ast.clauses.map((clause) => {
    const { field, operator, reference, value } = clause;
    const quantile = Math.max(0.02, Math.min(0.8, Number(clause.quantile) || 0.2));

    if (
      isVectorField(field) ||
      operator === 'similar_to' ||
      operator === 'different_from'
    ) {
      let matrix: number[][] = [];
      if (field === 'action') {
        matrix = context.actionVectors;
      } else if (field === 'projection_2d') {
        matrix = context.projectionCoords;
      } else if (context.features[field]) {
        matrix = context.features[field].map((v) => [v]);
      } else {
        matrix = context.stateVectors;
      }

      if (matrix.length !== n || (matrix[0]?.length ?? 0) === 0) {
        return new Array<boolean>(n).fill(false);
      }

      const anchor = resolveVectorAnchor(
        matrix,
        reference,
        stepArr,
        rewardArr,
        selectedStateIndex,
      );
      const dists = new Array<number>(n);
      for (let i = 0; i < n; i++) {
        let sumSq = 0;
        const row = matrix[i];
        for (let d = 0; d < anchor.length; d++) {
          const diff = (row[d] ?? 0) - anchor[d];
          sumSq += diff * diff;
        }
        dists[i] = Math.sqrt(sumSq);
      }

      if (operator === 'different_from') {
        const cutoff = computePercentile(dists, (1 - quantile) * 100);
        return dists.map((d) => d >= cutoff);
      }
      const cutoff = computePercentile(dists, quantile * 100);
      return dists.map((d) => d <= cutoff);
    }

    const baseArr = context.features[field];
    if (!baseArr || baseArr.length !== n) {
      return new Array<boolean>(n).fill(false);
    }

    let evalArr = baseArr;
    if (useEpisodeMean) {
      evalArr = [...baseArr];
      epToIndices.forEach((idxs) => {
        if (idxs.length === 0) return;
        const meanVal = idxs.reduce((acc, idx) => acc + (baseArr[idx] ?? 0), 0) / idxs.length;
        idxs.forEach((idx) => {
          evalArr[idx] = meanVal;
        });
      });
    }

    const anchorVal = resolveScalarAnchor(
      evalArr,
      reference,
      value,
      stepArr,
      rewardArr,
      selectedStateIndex,
    );

    if (operator === 'above') {
      return evalArr.map((v) => v > anchorVal);
    }
    if (operator === 'below') {
      return evalArr.map((v) => v < anchorVal);
    }
    if (operator === 'between') {
      const hiVal = Number.isFinite(clause.valueTo) ? Number(clause.valueTo) : anchorVal;
      const lo = Math.min(anchorVal, hiVal);
      const hi = Math.max(anchorVal, hiVal);
      return evalArr.map((v) => v >= lo && v <= hi);
    }
    const stats = context.featureStats[field] ?? computeStatsForArray(evalArr);
    const tol = Math.max(1e-4, 0.05 * (stats.max - stats.min));
    return evalArr.map((v) => Math.abs(v - anchorVal) <= tol);
  });

  const combinedMask = new Array<boolean>(n).fill(clauseMasks.length === 0);
  if (clauseMasks.length > 0) {
    for (let i = 0; i < n; i++) {
      if (ast.combinator === 'or') {
        combinedMask[i] = clauseMasks.some((m) => m[i]);
      } else {
        combinedMask[i] = clauseMasks.every((m) => m[i]);
      }
    }
  }

  const matchedStateIndices: number[] = [];
  const matchedEpisodeIndices: number[] = [];
  const episodeMatchCounts = new Map<number, number>();

  if (ast.target === 'trajectories') {
    uniqueEpisodes.forEach((ep) => {
      const idxs = epToIndices.get(ep) || [];
      if (idxs.length === 0) return;
      let stepMatches = 0;
      for (const idx of idxs) {
        if (combinedMask[idx]) stepMatches += 1;
      }

      let epMatched = false;
      if (ast.trajectoryAgg === 'final_step') {
        epMatched = Boolean(combinedMask[idxs[idxs.length - 1]]);
      } else if (ast.trajectoryAgg === 'at_least_25pct') {
        epMatched = stepMatches / idxs.length >= 0.25;
      } else {
        epMatched = stepMatches > 0;
      }

      episodeMatchCounts.set(ep, epMatched ? stepMatches : 0);
      if (epMatched) {
        matchedEpisodeIndices.push(ep);
        matchedStateIndices.push(...idxs);
      }
    });
  } else {
    for (let i = 0; i < n; i++) {
      if (combinedMask[i]) {
        matchedStateIndices.push(i);
      }
    }
    uniqueEpisodes.forEach((ep) => {
      const idxs = epToIndices.get(ep) || [];
      let cnt = 0;
      for (const idx of idxs) {
        if (combinedMask[idx]) cnt += 1;
      }
      episodeMatchCounts.set(ep, cnt);
      if (cnt > 0) {
        matchedEpisodeIndices.push(ep);
      }
    });
  }

  const summaryLabel = formatQuerySummary(ast, context.featureSpecs);

  return {
    target: ast.target,
    matchedStateIndices,
    matchedStateSet: new Set(matchedStateIndices),
    matchedEpisodeIndices,
    matchedEpisodeSet: new Set(matchedEpisodeIndices),
    episodeMatchCounts,
    totalStates: n,
    totalEpisodes: uniqueEpisodes.length,
    summaryLabel,
    requiresSelectedState,
    missingSelectedState: false,
  };
}

// ============================================================================
// Formatting & Preset Helpers
// ============================================================================

const SHORT_FIELD_LABELS: Record<string, string> = {
  predicted_reward: 'Reward',
  env_reward: 'Env Reward',
  uncertainty: 'Uncertainty',
  divergence: 'Divergence Δ',
  state: 'State',
  action: 'Action',
  projection_2d: '2D Position',
  arm_x: 'Arm X (L/R)',
  arm_y: 'Arm Y (Depth)',
  arm_z: 'Arm Z (Height)',
  gripper_open: 'Gripper Open',
  arm_speed: 'Arm Speed',
  arm_to_puck_dist: 'Arm↔Puck Dist',
  puck_to_goal_dist: 'Puck↔Goal Dist',
  puck_x: 'Puck X (L/R)',
  puck_y: 'Puck Y',
  puck_z: 'Puck Z',
  action_dx: 'Act ΔX (L/R)',
  action_dy: 'Act ΔY (B/F)',
  action_dz: 'Act ΔZ (D/U)',
  action_gripper: 'Act Gripper',
  action_magnitude: 'Action Mag',
  episode_progress: 'Progress',
  step: 'Step',
};

const SHORT_OP_LABELS: Record<QueryOperator, string> = {
  above: '>',
  below: '<',
  equal: '≈',
  between: 'in',
  similar_to: 'similar to',
  different_from: 'different from',
};

const SHORT_REF_LABELS: Record<QueryReference, string> = {
  value: '',
  median: 'median',
  mean: 'mean',
  p75: 'top 25% (p75)',
  p25: 'bottom 25% (p25)',
  selected_state: 'selected state',
  initial_state: 'initial state',
  goal_state: 'goal state',
};

export function formatClauseChipLabel(
  clause: QueryClause,
  specs?: QueryFeatureSpec[],
): string {
  const specLabel = specs?.find((s) => s.id === clause.field)?.label;
  const fieldName = SHORT_FIELD_LABELS[clause.field] || specLabel || clause.field;
  const opLabel = SHORT_OP_LABELS[clause.operator] || clause.operator;
  const refText =
    clause.reference === 'value'
      ? Number(clause.value).toFixed(2)
      : SHORT_REF_LABELS[clause.reference] || clause.reference;
  return `${fieldName} ${opLabel} ${refText}`;
}

export function formatQuerySummary(
  ast: StructuredQueryAST,
  specs?: QueryFeatureSpec[],
): string {
  const prefix =
    ast.target === 'trajectories'
      ? 'Trajectories'
      : ast.target === 'transitions'
        ? 'State-Actions'
        : 'States';
  const joiner = ast.combinator === 'or' ? ' OR ' : ' & ';
  const body = ast.clauses.map((c) => formatClauseChipLabel(c, specs)).join(joiner);
  return `${prefix}: ${body}`;
}

export function getQueryPresets(isRobotics: boolean): QueryPreset[] {
  const presets: QueryPreset[] = [];

  if (isRobotics) {
    presets.push(
      {
        id: 'arm_left',
        label: 'Arm on Left',
        category: 'robotics',
        description: 'States where the robot end-effector is on the left side of the table (X < -0.02m)',
        naturalQuery: 'robot arm on the left',
        ast: {
          target: 'states',
          combinator: 'and',
          trajectoryAgg: 'any_step',
          clauses: [{ field: 'arm_x', operator: 'below', reference: 'value', value: -0.02, quantile: 0.2 }],
        },
      },
      {
        id: 'arm_right',
        label: 'Arm on Right',
        category: 'robotics',
        description: 'States where the robot end-effector is on the right side of the table (X > 0.02m)',
        naturalQuery: 'robot arm on the right',
        ast: {
          target: 'states',
          combinator: 'and',
          trajectoryAgg: 'any_step',
          clauses: [{ field: 'arm_x', operator: 'above', reference: 'value', value: 0.02, quantile: 0.2 }],
        },
      },
      {
        id: 'grasp_puck',
        label: 'Gripper Closed Near Puck',
        category: 'robotics',
        description: 'States where the gripper is closed (< 0.50) within 10 cm of the puck',
        naturalQuery: 'gripper closed and near puck',
        ast: {
          target: 'states',
          combinator: 'and',
          trajectoryAgg: 'any_step',
          clauses: [
            { field: 'gripper_open', operator: 'below', reference: 'value', value: 0.5, quantile: 0.2 },
            { field: 'arm_to_puck_dist', operator: 'below', reference: 'value', value: 0.1, quantile: 0.2 },
          ],
        },
      },
      {
        id: 'puck_goal',
        label: 'Puck Near Goal',
        category: 'robotics',
        description: 'States where the puck is within 8 cm of the goal hole',
        naturalQuery: 'puck near goal',
        ast: {
          target: 'states',
          combinator: 'and',
          trajectoryAgg: 'any_step',
          clauses: [{ field: 'puck_to_goal_dist', operator: 'below', reference: 'value', value: 0.08, quantile: 0.2 }],
        },
      },
      {
        id: 'act_move_left',
        label: 'Action Moving Left',
        category: 'robotics',
        description: 'State-action transitions commanding a leftward arm move (ΔX < -0.25)',
        naturalQuery: 'states with actions moving left',
        ast: {
          target: 'transitions',
          combinator: 'and',
          trajectoryAgg: 'any_step',
          clauses: [{ field: 'action_dx', operator: 'below', reference: 'value', value: -0.25, quantile: 0.2 }],
        },
      },
      {
        id: 'traj_goal',
        label: 'Trajectories Reaching Goal',
        category: 'robotics',
        description: 'Episodes where the puck reaches within 8 cm of the goal hole',
        naturalQuery: 'trajectories where puck reaches goal',
        ast: {
          target: 'trajectories',
          combinator: 'and',
          trajectoryAgg: 'any_step',
          clauses: [{ field: 'puck_to_goal_dist', operator: 'below', reference: 'value', value: 0.08, quantile: 0.2 }],
        },
      },
    );
  }

  presets.push(
    {
      id: 'reward_above_median',
      label: 'Reward > Median',
      category: 'metric',
      description: 'All states with predicted reward above the checkpoint median',
      naturalQuery: 'all states with reward above median',
      ast: {
        target: 'states',
        combinator: 'and',
        trajectoryAgg: 'any_step',
        clauses: [{ field: 'predicted_reward', operator: 'above', reference: 'median', value: 0, quantile: 0.2 }],
      },
    },
    {
      id: 'high_uncertainty',
      label: 'High Uncertainty',
      category: 'metric',
      description: 'Top 25% most uncertain states under the reward ensemble',
      naturalQuery: 'all states with high uncertainty',
      ast: {
        target: 'states',
        combinator: 'and',
        trajectoryAgg: 'any_step',
        clauses: [{ field: 'uncertainty', operator: 'above', reference: 'p75', value: 0, quantile: 0.25 }],
      },
    },
    {
      id: 'state_sim_median',
      label: 'Similar to Median State',
      category: 'relational',
      description: 'Top 20% states closest to the median kinematic state',
      naturalQuery: 'all states with state similar to median state',
      ast: {
        target: 'states',
        combinator: 'and',
        trajectoryAgg: 'any_step',
        clauses: [{ field: 'state', operator: 'similar_to', reference: 'median', value: 0, quantile: 0.2 }],
      },
    },
    {
      id: 'state_diff_median',
      label: 'Different from Median',
      category: 'relational',
      description: 'Top 25% outlier states furthest from the median state',
      naturalQuery: 'all states with state different from median state',
      ast: {
        target: 'states',
        combinator: 'and',
        trajectoryAgg: 'any_step',
        clauses: [{ field: 'state', operator: 'different_from', reference: 'median', value: 0, quantile: 0.25 }],
      },
    },
    {
      id: 'state_sim_selected',
      label: 'Similar to Selected State',
      category: 'relational',
      description: 'States kinematically similar to the state clicked on the map',
      naturalQuery: 'all states with state similar to selected state',
      ast: {
        target: 'states',
        combinator: 'and',
        trajectoryAgg: 'any_step',
        clauses: [{ field: 'state', operator: 'similar_to', reference: 'selected_state', value: 0, quantile: 0.15 }],
      },
    },
    {
      id: 'action_diff_selected',
      label: 'Action ≠ Selected State',
      category: 'relational',
      description: 'State-action transitions whose action differs strongly from the selected state',
      naturalQuery: 'states with actions where action is different from selected state',
      ast: {
        target: 'transitions',
        combinator: 'and',
        trajectoryAgg: 'any_step',
        clauses: [{ field: 'action', operator: 'different_from', reference: 'selected_state', value: 0, quantile: 0.25 }],
      },
    },
  );

  return presets;
}
