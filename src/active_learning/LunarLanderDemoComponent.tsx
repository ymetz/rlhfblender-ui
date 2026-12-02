import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Button, CircularProgress, Divider, Paper, Tooltip, Typography } from '@mui/material';
import { ChevronLeft, ChevronRight, PlayArrow, Replay } from '@mui/icons-material';
import type { WebRTCDemoComponentProps, WebRTCFooterControls } from './WebRTCDemoComponent';

// Exact Gymnasium LunarLander constants
const FPS = 50.0;
const SCALE = 30.0;
const VIEWPORT_W = 600;
const VIEWPORT_H = 400;
const W = VIEWPORT_W / SCALE; // 20.0 m
const H = VIEWPORT_H / SCALE; // 13.3333 m

const GRAVITY = -10.0;
const MAIN_ENGINE_POWER = 13.0;
const SIDE_ENGINE_POWER = 0.6;
const INITIAL_RANDOM = 1000.0; // Exact Gymnasium initial random force magnitude

const LANDER_POLY: Array<[number, number]> = [
  [-14, 17],
  [-17, 0],
  [-17, -10],
  [17, -10],
  [17, 0],
  [14, 17],
];
const LEG_AWAY = 20;
const LEG_DOWN = 18;
const LEG_W = 2;
const LEG_H = 8;
const SIDE_ENGINE_HEIGHT = 14;
const SIDE_ENGINE_AWAY = 12;
const MAIN_ENGINE_Y_LOCATION = 4;

// Box2D mass & rotational inertia of LANDER_POLY (density=5.0) + 2 legs (density=1.0)
const LANDER_MASS = 4.95;
const LANDER_INERTIA = 0.85;

// Interactive control rate (25 Hz gives human operators comfortable reaction time while stepping 1/50s physics)
const CONTROL_HZ = 25;
const MAX_DEMO_STEPS = 400;

interface LunarLegState {
  position: [number, number];
  angle: number;
  ground_contact: boolean;
}

interface LunarPhysicsState {
  lander: {
    position: [number, number];
    angle: number;
    linearVelocity: [number, number];
    angularVelocity: number;
  };
  legs: [LunarLegState, LunarLegState];
  helipad_y: number;
  helipad_x1: number;
  helipad_x2: number;
  prev_shaping: number | null;
  sky_polys: number[][][];
  observation?: number[];
  game_over?: boolean;
  landed?: boolean;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  ttl: number;
  radius: number;
}

interface LunarSample {
  observation: number[];
  action: number[];
  reward: number;
  done: boolean;
  step: number;
  timestamp: number;
  envState: {
    state: LunarPhysicsState;
    observation: number[];
    elapsed_steps: number;
  };
}

function buildDefaultSkyPolys(
  helipadY: number,
  randomizeTerrain = false,
): {
  skyPolys: number[][][];
  helipadX1: number;
  helipadX2: number;
} {
  const CHUNKS = 11;
  // Gymnasium samples 12 heights in Uniform(0, H/2) and flattens the middle 5 chunks to helipad_y = H/4
  const deterministicMultipliers = [1.45, 0.95, 1.65, 1, 1, 1, 1, 1, 1.55, 1.05, 1.4, 1.2];
  const rawHeights = Array.from({ length: CHUNKS + 1 }, (_, i) =>
    randomizeTerrain ? Math.random() * (H / 2.0) : helipadY * deterministicMultipliers[i],
  );
  const mid = Math.floor(CHUNKS / 2);
  rawHeights[mid - 2] = helipadY;
  rawHeights[mid - 1] = helipadY;
  rawHeights[mid + 0] = helipadY;
  rawHeights[mid + 1] = helipadY;
  rawHeights[mid + 2] = helipadY;

  const chunkX = Array.from({ length: CHUNKS }, (_, i) => (W / (CHUNKS - 1)) * i);
  const helipadX1 = chunkX[mid - 1];
  const helipadX2 = chunkX[mid + 1];
  const smoothY = Array.from({ length: CHUNKS }, (_, i) => {
    const hPrev = rawHeights[(i - 1 + rawHeights.length) % rawHeights.length];
    const hCur = rawHeights[i];
    const hNext = rawHeights[(i + 1) % rawHeights.length];
    return 0.33 * (hPrev + hCur + hNext);
  });
  const skyPolys: number[][][] = [];
  for (let i = 0; i < CHUNKS - 1; i += 1) {
    const p1 = [chunkX[i], smoothY[i]];
    const p2 = [chunkX[i + 1], smoothY[i + 1]];
    skyPolys.push([p1, p2, [p2[0], H], [p1[0], H]]);
  }
  return { skyPolys, helipadX1, helipadX2 };
}

function cloneLunarState(st: LunarPhysicsState): LunarPhysicsState {
  return {
    lander: {
      position: [st.lander.position[0], st.lander.position[1]],
      angle: st.lander.angle,
      linearVelocity: [st.lander.linearVelocity[0], st.lander.linearVelocity[1]],
      angularVelocity: st.lander.angularVelocity,
    },
    legs: [
      {
        position: [st.legs[0].position[0], st.legs[0].position[1]],
        angle: st.legs[0].angle,
        ground_contact: st.legs[0].ground_contact,
      },
      {
        position: [st.legs[1].position[0], st.legs[1].position[1]],
        angle: st.legs[1].angle,
        ground_contact: st.legs[1].ground_contact,
      },
    ],
    helipad_y: st.helipad_y,
    helipad_x1: st.helipad_x1,
    helipad_x2: st.helipad_x2,
    prev_shaping: st.prev_shaping,
    sky_polys: st.sky_polys,
    observation: st.observation ? [...st.observation] : undefined,
    game_over: Boolean(st.game_over),
    landed: Boolean(st.landed),
  };
}

function groundHeightAt(x: number, skyPolys: number[][][], fallbackY: number): number {
  for (const poly of skyPolys) {
    if (!Array.isArray(poly) || poly.length < 2) continue;
    const p1 = poly[0];
    const p2 = poly[1];
    const x1 = p1[0];
    const x2 = p2[0];
    if ((x >= x1 && x <= x2) || (x >= x2 && x <= x1)) {
      const span = x2 - x1;
      if (Math.abs(span) < 1e-6) return p1[1];
      const t = (x - x1) / span;
      return p1[1] + t * (p2[1] - p1[1]);
    }
  }
  return fallbackY;
}

function syncLegPositionsFromLander(state: LunarPhysicsState) {
  const [px, py] = state.lander.position;
  const angle = state.lander.angle;
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  const legSigns = [-1, 1];
  for (let idx = 0; idx < 2; idx += 1) {
    const iSign = legSigns[idx];
    const localX = (-iSign * LEG_AWAY) / SCALE;
    const localY = -LEG_DOWN / SCALE;
    const legX = px + localX * cosA - localY * sinA;
    const legY = py + localX * sinA + localY * cosA;
    state.legs[idx] = {
      position: [legX, legY],
      angle: angle + iSign * 0.05,
      ground_contact: Boolean(state.legs[idx]?.ground_contact),
    };
  }
}

function createFreshInitialState(deterministicForceX?: number): LunarPhysicsState {
  const helipadY = H / 4.0;
  const isGoalPreview = deterministicForceX !== undefined;
  const { skyPolys, helipadX1, helipadX2 } = buildDefaultSkyPolys(helipadY, !isGoalPreview);

  // Exact Gymnasium LunarLander.reset():
  // Spawns at top-center (W/2, H) with angle=0, applies a random force in [-INITIAL_RANDOM, INITIAL_RANDOM]^2
  // to the lander center, and advances one no-op step (dt = 1 / FPS).
  const dt = 1.0 / FPS;
  const fx = isGoalPreview
    ? deterministicForceX!
    : (Math.random() * 2 - 1) * INITIAL_RANDOM;
  const fy = isGoalPreview
    ? -250.0
    : (Math.random() * 2 - 1) * INITIAL_RANDOM;

  const vx = (fx / LANDER_MASS) * dt;
  const vy = (fy / LANDER_MASS + GRAVITY) * dt;
  const posX = W / 2.0 + vx * dt;
  const posY = H - 0.5 + vy * dt;
  // Reaction torque from the hanging legs during the first step impulse
  const initialOmega = (-fx / LANDER_MASS) * 0.015;
  const initialAngle = initialOmega * dt;

  const state: LunarPhysicsState = {
    lander: {
      position: [posX, posY],
      angle: initialAngle,
      linearVelocity: [vx, vy],
      angularVelocity: initialOmega,
    },
    legs: [
      {
        position: [posX + LEG_AWAY / SCALE, posY - LEG_DOWN / SCALE],
        angle: initialAngle - 0.05,
        ground_contact: false,
      },
      {
        position: [posX - LEG_AWAY / SCALE, posY - LEG_DOWN / SCALE],
        angle: initialAngle + 0.05,
        ground_contact: false,
      },
    ],
    helipad_y: helipadY,
    helipad_x1: helipadX1,
    helipad_x2: helipadX2,
    prev_shaping: null,
    sky_polys: skyPolys,
    game_over: false,
    landed: false,
  };
  syncLegPositionsFromLander(state);
  state.observation = computeLunarObservation(state);
  state.prev_shaping = computeShaping(state.observation);
  return state;
}

function sanitizeInitialState(state: LunarPhysicsState, isCoordinateDemo: boolean): LunarPhysicsState {
  // Ensure the starting state is strictly inside the playable viewport and above the terrain
  // so that the episode never immediately terminates on step 1.
  const marginX = isCoordinateDemo ? W * 0.16 : W * 0.08;
  let [px, py] = state.lander.position;
  let [vx, vy] = state.lander.linearVelocity;
  let angle = state.lander.angle;
  let omega = state.lander.angularVelocity;

  if (!Number.isFinite(px)) px = W / 2;
  if (!Number.isFinite(py)) py = H * 0.78;
  if (!Number.isFinite(vx)) vx = 0;
  if (!Number.isFinite(vy)) vy = -0.6;
  if (!Number.isFinite(angle)) angle = 0;
  if (!Number.isFinite(omega)) omega = 0;

  px = Math.max(marginX, Math.min(W - marginX, px));
  const groundY = groundHeightAt(px, state.sky_polys, state.helipad_y);
  const minClearance = isCoordinateDemo ? (LEG_DOWN + LEG_H) / SCALE + 1.4 : (LEG_DOWN + LEG_H) / SCALE + 0.35;
  py = Math.max(groundY + minClearance, Math.min(H - 0.6, py));

  if (isCoordinateDemo) {
    vx = Math.max(-2.2, Math.min(2.2, vx));
    vy = Math.max(-2.2, Math.min(1.2, vy));
    angle = Math.max(-0.45, Math.min(0.45, angle));
    omega = Math.max(-0.8, Math.min(0.8, omega));
    state.legs[0].ground_contact = false;
    state.legs[1].ground_contact = false;
  } else {
    // Even for step-level corrections, prevent immediate crash if the user picked a near-terminal step
    vy = Math.max(-3.6, Math.min(2.5, vy));
    angle = Math.max(-0.7, Math.min(0.7, angle));
  }

  state.lander.position = [px, py];
  state.lander.linearVelocity = [vx, vy];
  state.lander.angle = angle;
  state.lander.angularVelocity = omega;
  state.game_over = false;
  state.landed = false;
  syncLegPositionsFromLander(state);
  state.observation = computeLunarObservation(state);
  state.prev_shaping = computeShaping(state.observation);
  return state;
}

function normalizeServerLunarState(raw: any, isCoordinateDemo: boolean): LunarPhysicsState {
  if (!raw || typeof raw !== 'object' || !raw.lander) {
    return createFreshInitialState();
  }
  const helipadY = typeof raw.helipad_y === 'number' ? raw.helipad_y : H / 4.0;
  const defaults = buildDefaultSkyPolys(helipadY);
  const skyPolys =
    Array.isArray(raw.sky_polys) && raw.sky_polys.length > 0 ? raw.sky_polys : defaults.skyPolys;
  const helipadX1 = typeof raw.helipad_x1 === 'number' && raw.helipad_x1 > 0 ? raw.helipad_x1 : defaults.helipadX1;
  const helipadX2 = typeof raw.helipad_x2 === 'number' && raw.helipad_x2 > 0 ? raw.helipad_x2 : defaults.helipadX2;

  const pos: [number, number] = [
    Number(raw.lander.position?.[0] ?? W / 2),
    Number(raw.lander.position?.[1] ?? H * 0.78),
  ];
  const vel: [number, number] = [
    Number(raw.lander.linearVelocity?.[0] ?? 0),
    Number(raw.lander.linearVelocity?.[1] ?? 0),
  ];
  const angle = Number(raw.lander.angle ?? 0);
  const angVel = Number(raw.lander.angularVelocity ?? 0);

  const legsRaw = Array.isArray(raw.legs) ? raw.legs : [];
  const leg0: LunarLegState = {
    position: [
      Number(legsRaw[0]?.position?.[0] ?? pos[0] + LEG_AWAY / SCALE),
      Number(legsRaw[0]?.position?.[1] ?? pos[1] - LEG_DOWN / SCALE),
    ],
    angle: Number(legsRaw[0]?.angle ?? angle - 0.05),
    ground_contact: Boolean(legsRaw[0]?.ground_contact ?? false),
  };
  const leg1: LunarLegState = {
    position: [
      Number(legsRaw[1]?.position?.[0] ?? pos[0] - LEG_AWAY / SCALE),
      Number(legsRaw[1]?.position?.[1] ?? pos[1] - LEG_DOWN / SCALE),
    ],
    angle: Number(legsRaw[1]?.angle ?? angle + 0.05),
    ground_contact: Boolean(legsRaw[1]?.ground_contact ?? false),
  };

  const state: LunarPhysicsState = {
    lander: {
      position: pos,
      angle,
      linearVelocity: vel,
      angularVelocity: angVel,
    },
    legs: [leg0, leg1],
    helipad_y: helipadY,
    helipad_x1: helipadX1,
    helipad_x2: helipadX2,
    prev_shaping: typeof raw.prev_shaping === 'number' ? raw.prev_shaping : null,
    sky_polys: skyPolys,
    game_over: false,
    landed: false,
  };
  return sanitizeInitialState(state, isCoordinateDemo);
}

export function computeLunarObservation(state: LunarPhysicsState): number[] {
  const halfW = W / 2.0;
  const halfH = H / 2.0;
  const [px, py] = state.lander.position;
  const [vx, vy] = state.lander.linearVelocity;
  return [
    (px - halfW) / halfW,
    (py - (state.helipad_y + LEG_DOWN / SCALE)) / halfH,
    (vx * halfW) / FPS,
    (vy * halfH) / FPS,
    state.lander.angle,
    (20.0 * state.lander.angularVelocity) / FPS,
    state.legs[0].ground_contact ? 1.0 : 0.0,
    state.legs[1].ground_contact ? 1.0 : 0.0,
  ];
}

function computeShaping(obs: number[]): number {
  return (
    -100.0 * Math.hypot(obs[0], obs[1]) -
    100.0 * Math.hypot(obs[2], obs[3]) -
    100.0 * Math.abs(obs[4]) +
    10.0 * obs[6] +
    10.0 * obs[7]
  );
}

function computeHeuristicAction(obs: number[]): [number, number] {
  let angleTarg = obs[0] * 0.5 + obs[2] * 1.0;
  if (angleTarg > 0.4) angleTarg = 0.4;
  if (angleTarg < -0.4) angleTarg = -0.4;
  const hoverTarg = 0.55 * Math.abs(obs[0]);

  let angleTodo = (angleTarg - obs[4]) * 0.5 - obs[5] * 1.0;
  let hoverTodo = (hoverTarg - obs[1]) * 0.5 - obs[3] * 0.5;

  if (obs[6] > 0.5 || obs[7] > 0.5) {
    angleTodo = 0;
    hoverTodo = -obs[3] * 0.5;
  }

  const main = Math.max(-1, Math.min(1, hoverTodo * 20 - 1));
  const lateral = Math.max(-1, Math.min(1, -angleTodo * 20));
  return [main, lateral];
}

function stepLunarPhysics(
  state: LunarPhysicsState,
  continuousAction: [number, number],
  particles: Particle[],
): { reward: number; done: boolean; observation: number[] } {
  const dt = 1.0 / FPS;
  const mainAct = Math.max(-1.0, Math.min(1.0, continuousAction[0]));
  const latAct = Math.max(-1.0, Math.min(1.0, continuousAction[1]));

  const angle = state.lander.angle;
  const tip: [number, number] = [Math.sin(angle), Math.cos(angle)];
  const side: [number, number] = [-tip[1], tip[0]];
  const dispersion: [number, number] = [
    ((Math.random() * 2 - 1) * 0.35) / SCALE,
    ((Math.random() * 2 - 1) * 0.35) / SCALE,
  ];

  let [px, py] = state.lander.position;
  let [vx, vy] = state.lander.linearVelocity;
  let omega = state.lander.angularVelocity;

  // Main engine impulse
  let mPower = 0.0;
  if (mainAct > 0.0) {
    mPower = (Math.min(1.0, Math.max(0.0, mainAct)) + 1.0) * 0.5; // 0.5 .. 1.0
    const ox = tip[0] * (MAIN_ENGINE_Y_LOCATION / SCALE + 2 * dispersion[0]) + side[0] * dispersion[1];
    const oy = -tip[1] * (MAIN_ENGINE_Y_LOCATION / SCALE + 2 * dispersion[0]) - side[1] * dispersion[1];
    const impX = -ox * MAIN_ENGINE_POWER * mPower;
    const impY = -oy * MAIN_ENGINE_POWER * mPower;

    vx += impX / LANDER_MASS;
    vy += impY / LANDER_MASS;
    omega += (ox * impY - oy * impX) / LANDER_INERTIA;

    particles.push({
      x: px + ox,
      y: py + oy,
      vx: vx + (ox * MAIN_ENGINE_POWER * mPower) / 3.5,
      vy: vy + (oy * MAIN_ENGINE_POWER * mPower) / 3.5,
      ttl: mPower,
      radius: 2.5 / SCALE,
    });
  }

  // Side orientation engine impulse
  let sPower = 0.0;
  if (Math.abs(latAct) > 0.5) {
    const direction = Math.sign(latAct);
    sPower = Math.min(1.0, Math.max(0.5, Math.abs(latAct)));
    const ox = tip[0] * dispersion[0] + side[0] * (3 * dispersion[1] + (direction * SIDE_ENGINE_AWAY) / SCALE);
    const oy = -tip[1] * dispersion[0] - side[1] * (3 * dispersion[1] + (direction * SIDE_ENGINE_AWAY) / SCALE);
    const rX = ox - (tip[0] * 17) / SCALE;
    const rY = oy + (tip[1] * SIDE_ENGINE_HEIGHT) / SCALE;
    const impX = -ox * SIDE_ENGINE_POWER * sPower;
    const impY = -oy * SIDE_ENGINE_POWER * sPower;

    vx += impX / LANDER_MASS;
    vy += impY / LANDER_MASS;
    omega += (rX * impY - rY * impX) / LANDER_INERTIA;

    particles.push({
      x: px + rX,
      y: py + rY,
      vx: vx + (ox * SIDE_ENGINE_POWER * sPower) / 0.7,
      vy: vy + (oy * SIDE_ENGINE_POWER * sPower) / 0.7,
      ttl: sPower * 0.85,
      radius: 1.8 / SCALE,
    });
  }

  // Gravity & integration
  vy += GRAVITY * dt;
  px += vx * dt;
  py += vy * dt;
  // Soft top-of-viewport ceiling so thrusting upward at spawn never causes out-of-bounds
  if (py > H + 0.4) {
    py = H + 0.4;
    if (vy > 0) vy = 0;
  }
  let nextAngle = angle + omega * dt;

  // Update leg positions and ground contacts
  const cosA = Math.cos(nextAngle);
  const sinA = Math.sin(nextAngle);
  const legSigns = [-1, 1];
  const legContacts: [boolean, boolean] = [false, false];

  for (let idx = 0; idx < 2; idx += 1) {
    const iSign = legSigns[idx];
    const localX = (-iSign * LEG_AWAY) / SCALE;
    const localY = -LEG_DOWN / SCALE;
    const legX = px + localX * cosA - localY * sinA;
    const legY = py + localX * sinA + localY * cosA;
    const footY = legY - LEG_H / SCALE;
    const gY = groundHeightAt(legX, state.sky_polys, state.helipad_y);

    if (footY <= gY + 0.04) {
      legContacts[idx] = true;
      const penetration = gY + 0.04 - footY;
      // If descending too fast or heavily tilted on touchdown, it's a crash
      if (vy < -4.5 || Math.abs(nextAngle) > 0.9) {
        state.game_over = true;
      } else {
        py += penetration * 0.55;
        if (vy < 0) vy *= 0.25;
        vx *= 0.82;
        // Righting torque when one leg touches before the other
        omega += iSign * 1.4 * dt;
        omega *= 0.75;
      }
    }

    state.legs[idx] = {
      position: [legX, Math.max(legY, gY + LEG_H / SCALE)],
      angle: nextAngle + iSign * 0.05,
      ground_contact: legContacts[idx],
    };
  }

  // Check hull vertices against terrain
  for (const [lxPx, lyPx] of LANDER_POLY) {
    const lx = lxPx / SCALE;
    const ly = lyPx / SCALE;
    const wx = px + lx * cosA - ly * sinA;
    const wy = py + lx * sinA + ly * cosA;
    const gY = groundHeightAt(wx, state.sky_polys, state.helipad_y);
    if (wy <= gY) {
      state.game_over = true;
      break;
    }
  }

  // Check landing sleep condition (both legs on ground, upright, near-zero velocity)
  if (
    !state.game_over &&
    legContacts[0] &&
    legContacts[1] &&
    Math.abs(vx) < 0.25 &&
    Math.abs(vy) < 0.25 &&
    Math.abs(omega) < 0.28 &&
    Math.abs(nextAngle) < 0.35
  ) {
    vx = 0;
    vy = 0;
    omega = 0;
    nextAngle *= 0.5;
    state.landed = true;
  }

  state.lander.position = [px, py];
  state.lander.linearVelocity = [vx, vy];
  state.lander.angle = nextAngle;
  state.lander.angularVelocity = omega;

  // Step decorative exhaust particles
  for (let i = particles.length - 1; i >= 0; i -= 1) {
    const p = particles[i];
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.ttl -= 0.15;
    if (p.ttl <= 0) {
      particles.splice(i, 1);
    }
  }

  const obs = computeLunarObservation(state);
  state.observation = obs;

  let reward = 0.0;
  const shaping = computeShaping(obs);
  if (state.prev_shaping !== null) {
    reward = shaping - state.prev_shaping;
  }
  state.prev_shaping = shaping;
  reward -= mPower * 0.3;
  reward -= sPower * 0.03;

  // Exact Gymnasium termination condition: crash or horizontal x out-of-bounds (|state[0]| >= 1.0)
  let done = false;
  if (state.game_over || Math.abs(obs[0]) >= 1.0) {
    done = true;
    state.game_over = true;
    reward = -100.0;
  } else if (state.landed) {
    done = true;
    reward = 100.0;
  }

  return { reward, done, observation: obs };
}

function renderLunarScene(
  ctx: CanvasRenderingContext2D,
  state: LunarPhysicsState,
  particles: Particle[],
  path: Array<[number, number]>,
  activeAction: [number, number],
  totalReward: number,
  started: boolean,
  bannerOverride?: string,
) {
  ctx.save();
  ctx.clearRect(0, 0, VIEWPORT_W, VIEWPORT_H);

  // Gymnasium renders with y=0 at bottom and flips vertically; helper to convert world (m) -> canvas (px)
  const toCanvasX = (wx: number) => wx * SCALE;
  const toCanvasY = (wy: number) => VIEWPORT_H - wy * SCALE;

  // 1. White moon ground fill
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, VIEWPORT_W, VIEWPORT_H);

  // 2. Black space sky polygons
  ctx.fillStyle = '#07090e';
  for (const poly of state.sky_polys) {
    if (!Array.isArray(poly) || poly.length < 3) continue;
    ctx.beginPath();
    poly.forEach((pt, idx) => {
      const cx = toCanvasX(pt[0]);
      const cy = toCanvasY(pt[1]);
      if (idx === 0) ctx.moveTo(cx, cy);
      else ctx.lineTo(cx, cy);
    });
    ctx.closePath();
    ctx.fill();
  }

  // 3. Trajectory trail
  if (path.length > 1) {
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 107, 53, 0.85)';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    path.forEach(([wx, wy], idx) => {
      const cx = toCanvasX(wx);
      const cy = toCanvasY(wy);
      if (idx === 0) ctx.moveTo(cx, cy);
      else ctx.lineTo(cx, cy);
    });
    ctx.stroke();
    ctx.restore();
  }

  // 4. Helipad flags & landing zone marker
  const flagXs = [state.helipad_x1, state.helipad_x2];
  for (const hx of flagXs) {
    const cx = toCanvasX(hx);
    const flagY1 = toCanvasY(state.helipad_y);
    const flagY2 = flagY1 - 50;

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx, flagY1);
    ctx.lineTo(cx, flagY2);
    ctx.stroke();

    ctx.fillStyle = '#cccc00';
    ctx.beginPath();
    ctx.moveTo(cx, flagY2);
    ctx.lineTo(cx, flagY2 + 10);
    ctx.lineTo(cx + 25, flagY2 + 5);
    ctx.closePath();
    ctx.fill();
  }

  // 5. Exhaust particles
  for (const p of particles) {
    const r = Math.floor(Math.max(0.2, 0.15 + p.ttl) * 255);
    const g = Math.floor(Math.max(0.2, 0.5 * p.ttl) * 255);
    const b = Math.floor(Math.max(0.2, 0.5 * p.ttl) * 255);
    ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
    ctx.beginPath();
    ctx.arc(toCanvasX(p.x), toCanvasY(p.y), Math.max(2, p.radius * SCALE), 0, Math.PI * 2);
    ctx.fill();
  }

  // 6. Lander legs
  for (const leg of state.legs) {
    const [lx, ly] = leg.position;
    const lAngle = leg.angle;
    const cosL = Math.cos(lAngle);
    const sinL = Math.sin(lAngle);
    const boxVerts: Array<[number, number]> = [
      [-LEG_W / SCALE, -LEG_H / SCALE],
      [LEG_W / SCALE, -LEG_H / SCALE],
      [LEG_W / SCALE, LEG_H / SCALE],
      [-LEG_W / SCALE, LEG_H / SCALE],
    ];
    ctx.fillStyle = leg.ground_contact ? '#22c55e' : 'rgb(128, 102, 230)';
    ctx.strokeStyle = 'rgb(77, 77, 128)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    boxVerts.forEach(([vx, vy], idx) => {
      const wx = lx + vx * cosL - vy * sinL;
      const wy = ly + vx * sinL + vy * cosL;
      const cx = toCanvasX(wx);
      const cy = toCanvasY(wy);
      if (idx === 0) ctx.moveTo(cx, cy);
      else ctx.lineTo(cx, cy);
    });
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  // 7. Lander body polygon
  const [px, py] = state.lander.position;
  const angle = state.lander.angle;
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);

  ctx.fillStyle = state.game_over
    ? '#ef4444'
    : state.landed
      ? '#22c55e'
      : 'rgb(128, 102, 230)';
  ctx.strokeStyle = 'rgb(77, 77, 128)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  LANDER_POLY.forEach(([vxPx, vyPx], idx) => {
    const vx = vxPx / SCALE;
    const vy = vyPx / SCALE;
    const wx = px + vx * cosA - vy * sinA;
    const wy = py + vx * sinA + vy * cosA;
    const cx = toCanvasX(wx);
    const cy = toCanvasY(wy);
    if (idx === 0) ctx.moveTo(cx, cy);
    else ctx.lineTo(cx, cy);
  });
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // 8. Telemetry HUD overlay
  const obs = state.observation ?? computeLunarObservation(state);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
  ctx.fillRect(10, 10, 225, 64);
  ctx.fillStyle = '#e2e8f0';
  ctx.font = '11px monospace';
  ctx.fillText(
    `Pos: (${obs[0].toFixed(2)}, ${obs[1].toFixed(2)})  Tilt: ${((obs[4] * 180) / Math.PI).toFixed(0)}°`,
    18,
    28,
  );
  ctx.fillText(
    `Vel: (${obs[2].toFixed(2)}, ${obs[3].toFixed(2)})  Legs: ${obs[6] > 0.5 ? 'L' : '-'}${obs[7] > 0.5 ? 'R' : '-'}`,
    18,
    45,
  );
  ctx.fillText(
    `Return: ${totalReward >= 0 ? '+' : ''}${totalReward.toFixed(1)}  Thrusters: ${activeAction[0] > 0 ? 'MAIN ' : ''}${
      activeAction[1] < -0.5 ? 'LEFT' : activeAction[1] > 0.5 ? 'RIGHT' : ''
    }`,
    18,
    62,
  );

  if (bannerOverride) {
    ctx.fillStyle = state.landed ? 'rgba(22, 163, 74, 0.88)' : 'rgba(15, 23, 42, 0.78)';
    ctx.fillRect(VIEWPORT_W - 250, 12, 240, 28);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 12px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(bannerOverride, VIEWPORT_W - 130, 30);
  } else if (!started && !state.game_over && !state.landed) {
    ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
    ctx.fillRect(VIEWPORT_W / 2 - 155, 12, 310, 32);
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 12px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Press W / A / D or Arrow Keys to fly', VIEWPORT_W / 2, 32);
  } else if (state.landed || state.game_over) {
    ctx.fillStyle = state.landed ? 'rgba(22, 163, 74, 0.88)' : 'rgba(220, 38, 38, 0.88)';
    ctx.fillRect(VIEWPORT_W / 2 - 140, 14, 280, 34);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 13px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(
      state.landed ? 'Landed Safely! (+100) — Click Submit' : 'Crashed / Out of Bounds — Reset or Submit',
      VIEWPORT_W / 2,
      36,
    );
  }

  ctx.restore();
}

/**
 * Self-contained looping goal-episode visualization for the Study Instructions "Your Task" screen.
 * Shows an expert LunarLander trajectory descending and touching down smoothly between the flags.
 */
export const LunarLanderGoalPreview: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [runIndex, setRunIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(true);

  useEffect(() => {
    const forceSamples = [720, -680, 560];
    const state = createFreshInitialState(forceSamples[runIndex % forceSamples.length]);
    const particles: Particle[] = [];
    const path: Array<[number, number]> = [[state.lander.position[0], state.lander.position[1]]];
    let totalReward = 0;
    let pauseTicksAfterLanding = 0;

    const draw = (act: [number, number]) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      renderLunarScene(
        ctx,
        state,
        particles,
        path,
        act,
        totalReward,
        true,
        state.landed ? 'Goal Achieved: Upright Landing!' : 'Desired Goal: Land Between Flags',
      );
    };

    draw([-1, 0]);
    if (!isPlaying) return undefined;

    const interval = window.setInterval(() => {
      if (state.landed || state.game_over || path.length > 320) {
        pauseTicksAfterLanding += 1;
        draw([-1, 0]);
        if (pauseTicksAfterLanding >= 35) {
          setRunIndex((prev) => prev + 1);
        }
        return;
      }
      const obs = state.observation ?? computeLunarObservation(state);
      const act = computeHeuristicAction(obs);
      const { reward } = stepLunarPhysics(state, act, particles);
      totalReward += reward;
      path.push([state.lander.position[0], state.lander.position[1]]);
      draw(act);
    }, 1000 / 35);

    return () => window.clearInterval(interval);
  }, [runIndex, isPlaying]);

  return (
    <Box sx={{ width: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1 }}>
      <canvas
        ref={canvasRef}
        width={VIEWPORT_W}
        height={VIEWPORT_H}
        style={{
          width: '100%',
          maxWidth: 495,
          height: 'auto',
          aspectRatio: '3 / 2',
          borderRadius: 6,
          backgroundColor: '#07090e',
          display: 'block',
        }}
      />
      <Box sx={{ display: 'flex', gap: 1 }}>
        <Button
          size="small"
          variant="outlined"
          startIcon={<PlayArrow fontSize="small" />}
          onClick={() => setIsPlaying((prev) => !prev)}
        >
          {isPlaying ? 'Pause' : 'Play'}
        </Button>
        <Button
          size="small"
          variant="outlined"
          startIcon={<Replay fontSize="small" />}
          onClick={() => {
            setIsPlaying(true);
            setRunIndex((prev) => prev + 1);
          }}
        >
          Replay Goal Episode
        </Button>
      </Box>
    </Box>
  );
};

const LunarLanderDemoComponent: React.FC<WebRTCDemoComponentProps> = ({
  sessionId,
  experimentId,
  environmentId,
  coordinate,
  checkpoint,
  benchmarkId,
  episodeNum,
  startId = 0,
  step,
  projectionMethod,
  initialStateMode,
  onSubmit,
  onCancel,
  isSubmitting = false,
  sideBySideControls = false,
  footerContent,
}) => {
  const isContinuous = useMemo(
    () => environmentId.toLowerCase().includes('continuous'),
    [environmentId],
  );
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const initialStateRef = useRef<LunarPhysicsState | null>(null);
  const currentStateRef = useRef<LunarPhysicsState | null>(null);
  const particlesRef = useRef<Particle[]>([]);
  const samplesRef = useRef<LunarSample[]>([]);
  const pathRef = useRef<Array<[number, number]>>([]);
  const pressedKeysRef = useRef(new Set<string>());
  const startedRef = useRef(false);
  const totalRewardRef = useRef(0);

  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [stepCount, setStepCount] = useState(0);
  const [episodeDone, setEpisodeDone] = useState(false);
  const [infoPanelCollapsed, setInfoPanelCollapsed] = useState(false);

  const drawCurrent = useCallback((activeAction: [number, number] = [-1, 0]) => {
    const canvas = canvasRef.current;
    const state = currentStateRef.current;
    if (!canvas || !state) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    renderLunarScene(
      ctx,
      state,
      particlesRef.current,
      pathRef.current,
      activeAction,
      totalRewardRef.current,
      startedRef.current,
    );
  }, []);

  const resetLocalDemo = useCallback(async () => {
    const base =
      initialStateMode === 'reset'
        ? createFreshInitialState()
        : (initialStateRef.current ?? createFreshInitialState());
    if (initialStateMode === 'reset') {
      initialStateRef.current = cloneLunarState(base);
    }
    const cloned = cloneLunarState(base);
    currentStateRef.current = cloned;
    particlesRef.current = [];
    samplesRef.current = [];
    pathRef.current = [[cloned.lander.position[0], cloned.lander.position[1]]];
    pressedKeysRef.current.clear();
    startedRef.current = false;
    totalRewardRef.current = 0;
    setStepCount(0);
    setEpisodeDone(false);
    drawCurrent([-1, 0]);
  }, [drawCurrent, initialStateMode]);

  useEffect(() => {
    let disposed = false;

    const initialize = async () => {
      setStatus('loading');
      setError(null);
      try {
        let resolvedState: LunarPhysicsState | null = null;
        const isCoordinateDemo = Boolean(coordinate) && episodeNum === undefined;
        if (initialStateMode !== 'reset') {
          const response = await fetch('/demo_generation/browser_demo_initial_state', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              environment_id: environmentId,
              experiment_id: Number(experimentId),
              benchmark_id: benchmarkId,
              checkpoint,
              episode_num: episodeNum,
              start_id: startId,
              step,
              coordinate,
              projection_method: projectionMethod || 'EnvMap',
            }),
          });
          if (response.ok) {
            const payload = await response.json();
            resolvedState = normalizeServerLunarState(payload.state, isCoordinateDemo);
          }
        }
        if (disposed) return;
        const init = resolvedState ?? createFreshInitialState();
        initialStateRef.current = cloneLunarState(init);
        currentStateRef.current = cloneLunarState(init);
        particlesRef.current = [];
        samplesRef.current = [];
        pathRef.current = [[init.lander.position[0], init.lander.position[1]]];
        startedRef.current = false;
        totalRewardRef.current = 0;
        setStepCount(0);
        setEpisodeDone(false);
        setStatus('ready');
        requestAnimationFrame(() => drawCurrent([-1, 0]));
      } catch (err) {
        if (!disposed) {
          setStatus('error');
          setError(err instanceof Error ? err.message : String(err));
        }
      }
    };

    void initialize();
    return () => {
      disposed = true;
    };
  }, [
    benchmarkId,
    checkpoint,
    coordinate,
    drawCurrent,
    environmentId,
    episodeNum,
    experimentId,
    initialStateMode,
    startId,
    step,
  ]);

  const resolveCurrentAction = useCallback((): {
    continuousAction: [number, number];
    recordedAction: number[];
    anyInput: boolean;
  } => {
    const keys = pressedKeysRef.current;

    const fireMain = keys.has('w') || keys.has('arrowup') || keys.has(' ');
    const fireLeft = keys.has('a') || keys.has('arrowleft');
    const fireRight = keys.has('d') || keys.has('arrowright');
    const gentle = keys.has('shift');
    const coast = keys.has('s') || keys.has('arrowdown');

    const mainVal = fireMain ? (gentle ? 0.4 : 1.0) : -1.0;
    let latVal = 0.0;
    if (fireLeft && !fireRight) {
      latVal = gentle ? -0.65 : -1.0;
    } else if (fireRight && !fireLeft) {
      latVal = gentle ? 0.65 : 1.0;
    }

    const anyInput = fireMain || fireLeft || fireRight || coast;
    if (isContinuous) {
      return {
        continuousAction: [mainVal, latVal],
        recordedAction: [mainVal, latVal],
        anyInput,
      };
    }

    let disc = 0;
    if (fireMain) disc = 2;
    else if (fireLeft) disc = 1;
    else if (fireRight) disc = 3;
    const oneHot = [0, 0, 0, 0];
    oneHot[disc] = 1;
    return {
      continuousAction: [mainVal, latVal],
      recordedAction: oneHot,
      anyInput,
    };
  }, [isContinuous]);

  const performStep = useCallback(() => {
    const state = currentStateRef.current;
    if (!state || state.game_over || state.landed || samplesRef.current.length >= MAX_DEMO_STEPS) {
      return;
    }
    const { continuousAction, recordedAction, anyInput } = resolveCurrentAction();
    if (!startedRef.current && !anyInput) {
      return;
    }
    startedRef.current = true;

    const preStepObs = state.observation ? [...state.observation] : computeLunarObservation(state);
    const { reward, done } = stepLunarPhysics(state, continuousAction, particlesRef.current);
    totalRewardRef.current += reward;
    const nextIdx = samplesRef.current.length;

    samplesRef.current.push({
      observation: preStepObs,
      action: recordedAction,
      reward,
      done,
      step: nextIdx,
      timestamp: Date.now(),
      envState: {
        state: cloneLunarState(state),
        observation: state.observation ? [...state.observation] : preStepObs,
        elapsed_steps: nextIdx + 1,
      },
    });
    pathRef.current.push([state.lander.position[0], state.lander.position[1]]);
    setStepCount(samplesRef.current.length);
    if (done || samplesRef.current.length >= MAX_DEMO_STEPS) {
      setEpisodeDone(true);
    }
    drawCurrent(continuousAction);
  }, [drawCurrent, resolveCurrentAction]);

  useEffect(() => {
    if (status !== 'ready') return;
    const allowedKeys = new Set([
      'w',
      'a',
      's',
      'd',
      ' ',
      'shift',
      'arrowup',
      'arrowdown',
      'arrowleft',
      'arrowright',
    ]);

    const updateKey = (event: KeyboardEvent, pressed: boolean) => {
      const key = event.key.toLowerCase();
      if (!allowedKeys.has(key)) return;
      const target = event.target as HTMLElement | null;
      if (target?.matches('input, textarea, select, [contenteditable="true"]')) return;
      event.preventDefault();
      if (pressed) {
        pressedKeysRef.current.add(key);
      } else {
        pressedKeysRef.current.delete(key);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => updateKey(event, true);
    const onKeyUp = (event: KeyboardEvent) => updateKey(event, false);
    const clearKeys = () => pressedKeysRef.current.clear();

    const interval = window.setInterval(() => {
      performStep();
    }, 1000 / CONTROL_HZ);

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', clearKeys);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', clearKeys);
      clearKeys();
    };
  }, [performStep, status]);

  const handleSubmit = useCallback(async () => {
    const samples = samplesRef.current;
    if (samples.length === 0) return;
    const payload = {
      session_id: sessionId,
      experiment_id: Number(experimentId),
      environment_id: environmentId,
      checkpoint,
      browser_lunar_demo: {
        source: 'browser_lunar_lander',
        obs: samples.map((s) => s.observation),
        actions: samples.map((s) => s.action),
        rewards: samples.map((s) => s.reward),
        dones: samples.map((s, idx) => s.done || idx === samples.length - 1),
        infos: samples.map(() => ({})),
        env_states: samples.map((s) => s.envState),
        episode_steps: samples.map((s) => s.step),
        timestamps: samples.map((s) => s.timestamp),
        metadata: {
          source: 'browser_lunar_lander',
          coordinate: coordinate ?? null,
          correction_episode_num: episodeNum ?? null,
          correction_step: step ?? null,
          rendered_frames_saved: false,
        },
      },
    };
    await onSubmit(payload);
  }, [checkpoint, coordinate, environmentId, episodeNum, experimentId, onSubmit, sessionId, step]);

  const controls: WebRTCFooterControls = useMemo(
    () => ({
      connected: status === 'ready',
      isSubmitting,
      onCancel,
      onSubmit: () => {
        void handleSubmit();
      },
      reset: resetLocalDemo,
    }),
    [handleSubmit, isSubmitting, onCancel, resetLocalDemo, status],
  );

  const holdVirtualKey = (key: string, pressed: boolean) => {
    if (pressed) {
      pressedKeysRef.current.add(key);
    } else {
      pressedKeysRef.current.delete(key);
    }
  };

  if (status === 'error') {
    return (
      <Box sx={{ p: 2, textAlign: 'center' }}>
        <Typography color="error" variant="body2">
          {error}
        </Typography>
        <Button sx={{ mt: 1 }} variant="outlined" onClick={onCancel}>
          Close
        </Button>
      </Box>
    );
  }

  const lunarControls: Record<string, string> = {
    'W / ↑ / Space': 'Main Engine (Upward Thrust)',
    'A / ←': 'Left Thruster (Tilt Right)',
    'D / →': 'Right Thruster (Tilt Left)',
    'S / ↓': 'Coast (Free Fall)',
    Shift: 'Gentle Thrust (Fine Landing)',
  };

  return (
    <Box sx={{ width: '100%', height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <Paper sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <Box sx={{ px: 1.5, py: 0.75, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1 }}>
          <Typography
            variant="body2"
            sx={{ fontWeight: sideBySideControls ? 600 : 400 }}
            color={sideBySideControls ? 'text.primary' : 'text.secondary'}
          >
            {sideBySideControls
              ? step !== undefined && step > 0
                ? `Interactive Correction (from Step ${step})`
                : 'Live Demonstration'
              : 'Browser LunarLander demo (W/A/S/D or Arrow Keys)'}
          </Typography>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Typography variant="caption" color="text.secondary">
              Steps: {stepCount}
            </Typography>
            {sideBySideControls && (
              <Tooltip title={infoPanelCollapsed ? 'Show controls panel' : 'Collapse controls panel'}>
                <Button
                  size="small"
                  variant="text"
                  onClick={() => setInfoPanelCollapsed((prev) => !prev)}
                  endIcon={infoPanelCollapsed ? <ChevronLeft fontSize="small" /> : <ChevronRight fontSize="small" />}
                  sx={{ textTransform: 'none', fontSize: '0.75rem', py: 0.25 }}
                >
                  {infoPanelCollapsed ? 'Show Controls' : 'Hide Controls'}
                </Button>
              </Tooltip>
            )}
          </Box>
        </Box>
        <Divider />
        <Box
          sx={{
            display: 'flex',
            flexDirection: sideBySideControls ? { xs: 'column', sm: 'row' } : 'column',
            flex: 1,
            minHeight: 280,
            overflow: 'hidden',
          }}
        >
          <Box
            sx={{
              position: 'relative',
              flex: 1,
              minWidth: 0,
              minHeight: 260,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              bgcolor: '#07090e',
              p: 1,
            }}
          >
            <canvas
              ref={canvasRef}
              width={VIEWPORT_W}
              height={VIEWPORT_H}
              style={{
                width: '100%',
                maxWidth: 540,
                height: 'auto',
                aspectRatio: '3 / 2',
                borderRadius: 6,
                display: 'block',
                boxShadow: '0 2px 10px rgba(0,0,0,0.35)',
              }}
            />
            <Box sx={{ display: 'flex', gap: 1, mt: 1, flexWrap: 'wrap', justifyContent: 'center' }}>
              <Button
                size="small"
                variant="outlined"
                disabled={episodeDone}
                onMouseDown={() => holdVirtualKey('a', true)}
                onMouseUp={() => holdVirtualKey('a', false)}
                onMouseLeave={() => holdVirtualKey('a', false)}
                sx={{ color: '#e2e8f0', borderColor: 'rgba(226,232,240,0.35)', fontSize: '0.72rem', py: 0.25 }}
              >
                ← Left Thruster (A)
              </Button>
              <Button
                size="small"
                variant="outlined"
                disabled={episodeDone}
                onMouseDown={() => holdVirtualKey('w', true)}
                onMouseUp={() => holdVirtualKey('w', false)}
                onMouseLeave={() => holdVirtualKey('w', false)}
                sx={{ color: '#f97316', borderColor: 'rgba(249,115,22,0.55)', fontSize: '0.72rem', py: 0.25 }}
              >
                ↑ Main Engine (W)
              </Button>
              <Button
                size="small"
                variant="outlined"
                disabled={episodeDone}
                onMouseDown={() => holdVirtualKey('d', true)}
                onMouseUp={() => holdVirtualKey('d', false)}
                onMouseLeave={() => holdVirtualKey('d', false)}
                sx={{ color: '#e2e8f0', borderColor: 'rgba(226,232,240,0.35)', fontSize: '0.72rem', py: 0.25 }}
              >
                Right Thruster (D) →
              </Button>
            </Box>
            {status === 'loading' && (
              <Box
                sx={{
                  position: 'absolute',
                  inset: 0,
                  display: 'flex',
                  gap: 1,
                  alignItems: 'center',
                  justifyContent: 'center',
                  bgcolor: 'rgba(255,255,255,0.82)',
                }}
              >
                <CircularProgress size={22} />
                <Typography variant="body2">Loading browser LunarLander…</Typography>
              </Box>
            )}
          </Box>
          {sideBySideControls && !infoPanelCollapsed && (
            <Box
              sx={{
                width: { xs: '100%', sm: 245, md: 265 },
                flexShrink: 0,
                borderLeft: { sm: '1px solid' },
                borderTop: { xs: '1px solid', sm: 'none' },
                borderColor: 'divider',
                p: 1.5,
                overflowY: 'auto',
                minHeight: 0,
              }}
            >
              <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 1 }}>
                Keyboard Controls
              </Typography>
              <Box sx={{ display: 'grid', gap: 0.85, mb: 1.5 }}>
                {Object.entries(lunarControls).map(([keys, description]) => (
                  <Box key={keys} sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 1 }}>
                    <Typography
                      variant="caption"
                      sx={{
                        fontFamily: 'monospace',
                        fontWeight: 'bold',
                        px: 0.6,
                        py: 0.15,
                        borderRadius: 0.75,
                        bgcolor: 'action.hover',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {keys}
                    </Typography>
                    <Typography variant="caption" sx={{ textAlign: 'right', color: 'text.secondary' }}>
                      {description}
                    </Typography>
                  </Box>
                ))}
              </Box>
              <Divider sx={{ my: 1 }} />
              <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.35 }}>
                <Typography variant="caption" color="text.secondary">
                  Environment: {environmentId}
                </Typography>
                {episodeNum !== undefined && step !== undefined && (
                  <Typography variant="caption" color="text.secondary">
                    Episode {episodeNum}, Step {step}
                  </Typography>
                )}
                <Typography variant="caption" color="text.secondary">
                  Recorded steps: {stepCount}
                </Typography>
              </Box>
            </Box>
          )}
        </Box>
        <Divider />
        <Box sx={{ p: 1, display: 'flex', justifyContent: 'space-between', gap: 1 }}>
          {footerContent ? (
            footerContent(controls)
          ) : (
            <>
              <Button size="small" onClick={onCancel}>
                Cancel
              </Button>
              <Box sx={{ display: 'flex', gap: 1 }}>
                <Button size="small" variant="outlined" onClick={() => void resetLocalDemo()}>
                  Reset
                </Button>
                <Button
                  size="small"
                  variant="contained"
                  disabled={isSubmitting || stepCount === 0}
                  onClick={() => void handleSubmit()}
                >
                  {isSubmitting ? <CircularProgress size={16} sx={{ mr: 1 }} color="inherit" /> : null}
                  Submit Demo
                </Button>
              </Box>
            </>
          )}
        </Box>
      </Paper>
    </Box>
  );
};

export default LunarLanderDemoComponent;
