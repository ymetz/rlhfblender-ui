import { describe, expect, it } from 'vitest';
import {
  getDemoSaveEndpoint,
  isBrowserMujocoEnvironment,
  isTextTrajectoryEnvironment,
} from './demoEnvironment';

describe('demoEnvironment', () => {
  it('detects text-based RL environments and browser demo save endpoints', () => {
    expect(isTextTrajectoryEnvironment('llm-chunk-traj-v0')).toBe(true);
    expect(isTextTrajectoryEnvironment('llm_chunk_traj_v0')).toBe(true);
    expect(isTextTrajectoryEnvironment('LunarLanderContinuous-v3')).toBe(false);
    expect(isBrowserMujocoEnvironment('metaworld-sweep-into-v3')).toBe(true);

    expect(getDemoSaveEndpoint({ browser_text_demo: { obs: [[0]] } })).toBe(
      '/demo_generation/save_browser_demo'
    );
    expect(getDemoSaveEndpoint({ browser_mujoco_demo: { obs: [[0]] } })).toBe(
      '/demo_generation/save_browser_demo'
    );
    expect(getDemoSaveEndpoint({})).toBe('/demo_generation/save_webrtc_demo');
  });
});
