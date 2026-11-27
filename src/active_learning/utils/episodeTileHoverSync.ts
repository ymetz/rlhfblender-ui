/**
 * Lightweight pub/sub coordinator synchronizing the 2D projection's Episode-Tile Hover
 * flow animation with the right-hand Episode Replay viewer (HTML5 Video, MuJoCo, or Text)
 * without triggering 60fps React Context re-renders across the application.
 */

export interface EpisodeTileHoverSnapshot {
    episodeIdx: number | null;
    token: number;
}

type SnapshotListener = () => void;
type MediaReadyListener = (token: number) => void;
type FrameProgressListener = (progress: number, token: number) => void;

let currentSnapshot: EpisodeTileHoverSnapshot = {
    episodeIdx: null,
    token: 0,
};

let mediaReadyForToken: number | null = null;
let liveProgressGetter: (() => number | null) | null = null;

const snapshotListeners = new Set<SnapshotListener>();
const mediaReadyListeners = new Set<MediaReadyListener>();
const frameListeners = new Set<FrameProgressListener>();

function notifySnapshotListeners() {
    snapshotListeners.forEach((fn) => fn());
}

export function subscribeEpisodeTileHover(listener: SnapshotListener): () => void {
    snapshotListeners.add(listener);
    return () => {
        snapshotListeners.delete(listener);
    };
}

export function getEpisodeTileHoverSnapshot(): EpisodeTileHoverSnapshot {
    return currentSnapshot;
}

/**
 * Start hovering an episode tile. Returns a unique monotonic `token` for this hover session.
 */
export function beginEpisodeTileHover(episodeIdx: number): number {
    const nextToken = currentSnapshot.token + 1;
    mediaReadyForToken = null;
    liveProgressGetter = null;
    currentSnapshot = {
        episodeIdx,
        token: nextToken,
    };
    notifySnapshotListeners();
    return nextToken;
}

/**
 * End the active episode-tile hover session (on mouseleave, click, or unmount).
 */
export function endEpisodeTileHover(episodeIdx?: number): void {
    if (currentSnapshot.episodeIdx === null) return;
    if (episodeIdx !== undefined && currentSnapshot.episodeIdx !== episodeIdx) return;

    mediaReadyForToken = null;
    liveProgressGetter = null;
    currentSnapshot = {
        episodeIdx: null,
        token: currentSnapshot.token + 1,
    };
    notifySnapshotListeners();
}

/**
 * Signal that the replay media (Video / MuJoCo / Text) for `token` is buffered and ready
 * to start synchronized playback from `t = 0`.
 * Optionally provides a `progressGetter` (e.g. `video.currentTime / video.duration`) so
 * the 2D projection wavefront locks directly to the hardware video clock.
 */
export function markEpisodeTileHoverMediaReady(
    token: number,
    progressGetter?: () => number | null
): void {
    if (currentSnapshot.token !== token || currentSnapshot.episodeIdx === null) {
        return;
    }
    liveProgressGetter = progressGetter ?? null;
    if (mediaReadyForToken === token) {
        return;
    }
    mediaReadyForToken = token;
    mediaReadyListeners.forEach((fn) => fn(token));
}

export function isEpisodeTileHoverMediaReady(token: number): boolean {
    return currentSnapshot.token === token && mediaReadyForToken === token;
}

export function onEpisodeTileHoverMediaReady(listener: MediaReadyListener): () => void {
    mediaReadyListeners.add(listener);
    return () => {
        mediaReadyListeners.delete(listener);
    };
}

/**
 * Read hardware-clock media progress in `[0, 1]` if the active media registered a live getter.
 */
export function readEpisodeTileLiveProgress(token: number): number | null {
    if (currentSnapshot.token !== token || !liveProgressGetter) {
        return null;
    }
    const val = liveProgressGetter();
    if (val === null || !Number.isFinite(val)) return null;
    return Math.min(1, Math.max(0, val));
}

/**
 * Broadcast the current animation frame's normalized `[0, 1]` progress to imperative
 * replay subscribers (such as `MujocoTrajectoryViewer` and timeline step indicators).
 */
export function emitEpisodeTileHoverFrame(token: number, progress: number): void {
    if (currentSnapshot.token !== token || currentSnapshot.episodeIdx === null) {
        return;
    }
    const clamped = Math.min(1, Math.max(0, progress));
    frameListeners.forEach((fn) => fn(clamped, token));
}

export function onEpisodeTileHoverFrame(listener: FrameProgressListener): () => void {
    frameListeners.add(listener);
    return () => {
        frameListeners.delete(listener);
    };
}
