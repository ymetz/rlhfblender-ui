import React, { useEffect, useRef, useState } from "react";
import {
  Box,
  Button,
  Chip,
  CircularProgress,
  Paper,
  Skeleton,
  Typography,
} from "@mui/material";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";
import PauseIcon from "@mui/icons-material/Pause";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import { Episode } from "../../types";
import { IDfromEpisode } from "../../id";
import { useGetter } from "../../getter-context";
import { isTextTrajectoryEnvironment } from "../../active_learning/demoEnvironment";
import TextTrajectoryViewer from "../../active_learning/TextTrajectoryViewer";

export type CheckpointUpdateData = {
  previousLabel: string;
  followingLabel: string;
  previousEpisodes: Episode[];
  followingExperimentId: number;
  followingCheckpoint: number;
};

export function sampleCheckpointComparisonEpisodes(
  episodes: Episode[],
  maxEpisodes = 9,
): Episode[] {
  if (!Array.isArray(episodes) || episodes.length === 0 || maxEpisodes <= 0) {
    return [];
  }

  const sorted = [...episodes].sort((left, right) => {
    const startDiff = Number(left.start_id ?? 0) - Number(right.start_id ?? 0);
    if (startDiff !== 0) {
      return startDiff;
    }
    return Number(left.episode_num ?? 0) - Number(right.episode_num ?? 0);
  });

  if (sorted.length <= maxEpisodes) {
    return sorted;
  }

  if (maxEpisodes === 1) {
    return [sorted[0]];
  }

  const chosen = new Set<number>();
  for (let i = 0; i < maxEpisodes; i += 1) {
    const idx = Math.round((i / (maxEpisodes - 1)) * (sorted.length - 1));
    chosen.add(idx);
  }
  for (let idx = 0; chosen.size < maxEpisodes && idx < sorted.length; idx += 1) {
    chosen.add(idx);
  }

  return Array.from(chosen)
    .sort((a, b) => a - b)
    .map((idx) => sorted[idx]);
}

export function resolveNextTileMediaState(
  prevUrl: string,
  prevLoaded: boolean,
  nextUrl: string | undefined,
): { videoURL: string; loaded: boolean; failed: boolean } {
  if (!nextUrl) {
    return { videoURL: "", loaded: false, failed: true };
  }
  if (nextUrl === prevUrl) {
    return { videoURL: prevUrl, loaded: prevLoaded, failed: false };
  }
  return { videoURL: nextUrl, loaded: false, failed: false };
}

interface EpisodeTileProps {
  episode: Episode;
  playing: boolean;
}

const EpisodeGridTile: React.FC<EpisodeTileProps> = React.memo(
  ({ episode, playing }) => {
    const { getVideoURL } = useGetter();
    const getVideoURLRef = useRef(getVideoURL);
    getVideoURLRef.current = getVideoURL;

    const episodeId = IDfromEpisode(episode);
    const isTextEnv = isTextTrajectoryEnvironment(episode.env_name);
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const [mediaState, setMediaState] = useState<{
      videoURL: string;
      loaded: boolean;
      failed: boolean;
    }>({
      videoURL: "",
      loaded: false,
      failed: false,
    });
    const { videoURL, loaded, failed } = mediaState;

    useEffect(() => {
      if (isTextEnv) {
        return;
      }
      let active = true;
      setMediaState((prev) =>
        prev.videoURL === ""
          ? { videoURL: "", loaded: false, failed: false }
          : { ...prev, failed: false },
      );

      getVideoURLRef
        .current(episodeId)
        .then((url) => {
          if (!active) return;
          setMediaState((prev) =>
            resolveNextTileMediaState(prev.videoURL, prev.loaded, url),
          );
        })
        .catch(() => {
          if (active) {
            setMediaState({ videoURL: "", loaded: false, failed: true });
          }
        });

      return () => {
        active = false;
      };
    }, [episodeId, isTextEnv]);

    useEffect(() => {
      const video = videoRef.current;
      if (video && videoURL && video.readyState >= 2) {
        setMediaState((prev) =>
          prev.loaded ? prev : { ...prev, loaded: true },
        );
      }
    }, [videoURL]);

    useEffect(() => {
      const video = videoRef.current;
      if (!video || !loaded) {
        return;
      }
      if (playing) {
        video.play().catch(() => {
          // Ignore browser autoplay restrictions if any
        });
      } else {
        video.pause();
      }
    }, [playing, loaded]);

    if (isTextEnv) {
      return (
        <Box
          sx={{
            borderRadius: 1.5,
            overflow: "hidden",
            border: "1px solid",
            borderColor: "divider",
            bgcolor: "background.paper",
            maxHeight: 170,
            overflowY: "auto",
          }}
        >
          <TextTrajectoryViewer episode={episode} compact />
        </Box>
      );
    }

    return (
      <Box
        sx={{
          position: "relative",
          aspectRatio: "4 / 3",
          borderRadius: 1.5,
          overflow: "hidden",
          border: "1px solid",
          borderColor: "divider",
          bgcolor: "grey.900",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {!loaded && !failed && (
          <Skeleton
            variant="rectangular"
            width="100%"
            height="100%"
            animation="wave"
            sx={{ position: "absolute", inset: 0 }}
          />
        )}
        {failed && (
          <Typography variant="caption" sx={{ color: "grey.400", px: 1, textAlign: "center" }}>
            Unavailable
          </Typography>
        )}
        {videoURL && !failed && (
          <video
            ref={videoRef}
            src={videoURL}
            autoPlay={playing}
            loop
            muted
            playsInline
            onLoadedMetadata={() =>
              setMediaState((prev) =>
                prev.loaded ? prev : { ...prev, loaded: true },
              )
            }
            onLoadedData={() =>
              setMediaState((prev) =>
                prev.loaded ? prev : { ...prev, loaded: true },
              )
            }
            onCanPlay={() =>
              setMediaState((prev) =>
                prev.loaded ? prev : { ...prev, loaded: true },
              )
            }
            onError={() =>
              setMediaState({ videoURL: "", loaded: false, failed: true })
            }
            style={{
              width: "100%",
              height: "100%",
              objectFit: "contain",
              display: "block",
              opacity: loaded ? 1 : 0,
              transition: "opacity 0.2s ease-in-out",
            }}
          />
        )}
        <Box
          sx={{
            position: "absolute",
            top: 4,
            left: 4,
            px: 0.75,
            py: 0.15,
            borderRadius: 0.75,
            bgcolor: "rgba(0, 0, 0, 0.65)",
            color: "common.white",
            fontSize: "0.68rem",
            fontWeight: 600,
            pointerEvents: "none",
          }}
        >
          Ep {episode.episode_num}
        </Box>
      </Box>
    );
  },
);

EpisodeGridTile.displayName = "EpisodeGridTile";

interface CheckpointEpisodeGridCardProps {
  title: string;
  badgeLabel: string;
  episodes: Episode[];
  playing: boolean;
  loading?: boolean;
  highlight?: boolean;
}

const CheckpointEpisodeGridCard: React.FC<CheckpointEpisodeGridCardProps> = ({
  title,
  badgeLabel,
  episodes,
  playing,
  loading = false,
  highlight = false,
}) => (
  <Paper
    variant="outlined"
    sx={{
      p: 2,
      borderRadius: 2.5,
      borderColor: highlight ? "primary.main" : "divider",
      display: "flex",
      flexDirection: "column",
      gap: 1.5,
    }}
  >
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 1,
        flexWrap: "wrap",
      }}
    >
      <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
        {title}
      </Typography>
      <Chip
        size="small"
        label={badgeLabel}
        color={highlight ? "primary" : "default"}
        variant="outlined"
      />
    </Box>

    {loading && episodes.length === 0 ? (
      <Box
        sx={{
          minHeight: 280,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 1.5,
        }}
      >
        <CircularProgress size={28} />
        <Typography variant="body2" color="text.secondary">
          Loading updated checkpoint episodes…
        </Typography>
      </Box>
    ) : episodes.length === 0 ? (
      <Box
        sx={{
          minHeight: 220,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Typography variant="body2" color="text.secondary">
          No episodes available for this checkpoint.
        </Typography>
      </Box>
    ) : (
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
          gap: 1,
        }}
      >
        {episodes.map((episode, idx) => (
          <EpisodeGridTile
            key={`${IDfromEpisode(episode)}-${idx}`}
            episode={episode}
            playing={playing}
          />
        ))}
      </Box>
    )}
  </Paper>
);

interface CheckpointUpdateViewProps {
  data: CheckpointUpdateData;
  followingEpisodes: Episode[];
  loadingFollowing?: boolean;
  onContinue: () => void;
}

const CheckpointUpdateView: React.FC<CheckpointUpdateViewProps> = ({
  data,
  followingEpisodes,
  loadingFollowing = false,
  onContinue,
}) => {
  const [playing, setPlaying] = useState<boolean>(true);

  return (
    <Box
      component="main"
      aria-labelledby="checkpoint-update-title"
      sx={{
        flex: 1,
        minHeight: 0,
        overflow: "auto",
        bgcolor: "background.default",
        p: { xs: 2, md: 3 },
      }}
    >
      <Box
        sx={{
          width: "min(1360px, 100%)",
          mx: "auto",
          display: "flex",
          flexDirection: "column",
          gap: 2.5,
        }}
      >
        <Box
          sx={{
            display: "flex",
            alignItems: { xs: "flex-start", sm: "center" },
            justifyContent: "space-between",
            flexDirection: { xs: "column", sm: "row" },
            gap: 1.5,
          }}
        >
          <Box>
            <Typography id="checkpoint-update-title" variant="h5" sx={{ fontWeight: 700 }}>
              Checkpoint Update
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Compare up to 9 episodes from the previous and updated checkpoints before continuing.
            </Typography>
          </Box>

          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            <Button
              variant="outlined"
              size="small"
              startIcon={playing ? <PauseIcon fontSize="small" /> : <PlayArrowIcon fontSize="small" />}
              onClick={() => setPlaying((prev) => !prev)}
            >
              {playing ? "Pause All" : "Play All"}
            </Button>
            <Button
              variant="contained"
              endIcon={<ArrowForwardIcon />}
              onClick={onContinue}
            >
              Continue
            </Button>
          </Box>
        </Box>

        <Box
          sx={{
            display: "grid",
            gridTemplateColumns: { xs: "1fr", lg: "1fr 1fr" },
            gap: 2.5,
            alignItems: "start",
          }}
        >
          <CheckpointEpisodeGridCard
            title="Previous Checkpoint"
            badgeLabel={data.previousLabel}
            episodes={data.previousEpisodes}
            playing={playing}
          />
          <CheckpointEpisodeGridCard
            title="Following Checkpoint"
            badgeLabel={data.followingLabel}
            episodes={followingEpisodes}
            playing={playing}
            loading={loadingFollowing}
            highlight
          />
        </Box>
      </Box>
    </Box>
  );
};

export default CheckpointUpdateView;
