// video-playback-container.tsx
import React, { useState, useEffect, useCallback, useMemo } from "react";
import { Box } from "@mui/material";
import EnvRender from "./env-render";
import TimelineSection from "./timeline-section";
import { EpisodeFromID } from "../../../id";
import { isTextTrajectoryEnvironment } from "../../../active_learning/demoEnvironment";
import TextTrajectoryViewer from "../../../active_learning/TextTrajectoryViewer";

interface VideoPlaybackContainerProps {
  episodeID: string;
  videoURL: string;
  rewards: number[];
  uncertainty: number[];
  actions: number[];
  actionLabels: any[];
  mission?: string;
  onCorrectionClick: (step: number) => void;
  givenFeedbackMarkers: any[];
  proposedFeedbackMarkers: any[];
  hasCorrectiveFeedback: boolean;
  hasFeatureSelectionFeedback: boolean;
  showFeatureSelection: boolean;
  onFeatureSelect: () => void;
  useCorrectiveFeedback: boolean;
  videoRef: React.RefObject<HTMLVideoElement>;
  toolControls?: React.ReactNode;
  overlayContent?: React.ReactNode;
  onPlaybackStepChange?: (step: number) => void;
  timelineInteractionLocked?: boolean;
  correctionStep?: number | null;
}

const VideoPlaybackContainer: React.FC<VideoPlaybackContainerProps> = React.memo(({
  episodeID,
  videoURL,
  rewards,
  uncertainty,
  actions,
  actionLabels,
  mission,
  onCorrectionClick,
  givenFeedbackMarkers,
  proposedFeedbackMarkers,
  hasCorrectiveFeedback,
  hasFeatureSelectionFeedback,
  showFeatureSelection,
  onFeatureSelect,
  useCorrectiveFeedback,
  videoRef,
  toolControls,
  overlayContent,
  onPlaybackStepChange,
  timelineInteractionLocked = false,
  correctionStep = null,
}) => {
  // Local state for video playback - isolated from parent component
  const [playing, setPlaying] = useState(false);
  const [videoDuration, setVideoDuration] = useState(0);
  const [videoSliderValue, setVideoSliderValue] = useState(0);
  
  // Reset playback state when video URL changes
  useEffect(() => {
    setPlaying(false);
    setVideoSliderValue(0);
    // Don't reset duration here - let it update on metadata load
  }, [videoURL]);

  const parsedEpisode = useMemo(() => {
    try {
      return EpisodeFromID(episodeID);
    } catch {
      return null;
    }
  }, [episodeID]);
  const isTextEnv = Boolean(parsedEpisode && isTextTrajectoryEnvironment(parsedEpisode.env_name));
  const [textSelectedStep, setTextSelectedStep] = useState<number>(0);

  useEffect(() => {
    setTextSelectedStep(0);
  }, [episodeID]);

  // Handle video playback state without recreating the interval on every tick
  useEffect(() => {
    if (!playing) return;

    const interval = setInterval(() => {
      if (videoRef.current) {
        const currentTime = videoRef.current.currentTime;
        if (!Number.isNaN(currentTime)) {
          setVideoSliderValue((prev) =>
            Math.abs(currentTime - prev) > 0.01 ? currentTime : prev,
          );
        }
      }
    }, 33); // ~30fps UI timeline update rate

    return () => clearInterval(interval);
  }, [playing, videoRef]);

  // Memoized handlers to prevent recreation on each render
  const onLoadMetaDataHandler = useCallback(() => {
    if (videoRef.current && Number.isFinite(videoRef.current.duration)) {
      setVideoDuration(videoRef.current.duration);
    }
  }, [videoRef]);

  const playButtonHandler = useCallback(() => {
    if (!videoRef.current) return;

    if (playing) {
      videoRef.current.pause();
      setPlaying(false);
    } else {
      if (videoRef.current.ended || videoRef.current.currentTime >= videoDuration - 0.1) {
        videoRef.current.currentTime = 0;
      }

      videoRef.current.play()
        .then(() => setPlaying(true))
        .catch(err => {
          console.error("Could not play video:", err);
          setPlaying(false);
        });
    }
  }, [playing, videoRef, videoDuration]);

  const videoSliderHandler = useCallback((value: number | number[]) => {
    const rawVal = Array.isArray(value) ? value[0] : value;
    const newTime = Number.isNaN(rawVal) ? 0 : rawVal;

    if (isTextEnv) {
      const dataLength = Math.max(rewards.length, actions.length, 1);
      const safeDur = videoDuration > 0 ? videoDuration : 1;
      const step = Math.max(
        0,
        Math.min(dataLength - 1, Math.round((newTime / safeDur) * (dataLength - 1))),
      );
      setTextSelectedStep(step);
      setVideoSliderValue(newTime);
      onPlaybackStepChange?.(step);
      return;
    }

    const video = videoRef.current as (HTMLVideoElement & {
      __pendingSeekTime?: number | null;
      __seekListenerAttached?: boolean;
    }) | null;
    if (!video) return;

    setVideoSliderValue(newTime);
    if (Math.abs(video.currentTime - newTime) <= 0.008) {
      return;
    }

    if (video.seeking) {
      video.__pendingSeekTime = newTime;
      if (!video.__seekListenerAttached) {
        video.__seekListenerAttached = true;
        const onSeeked = () => {
          const pending = video.__pendingSeekTime;
          video.__pendingSeekTime = null;
          if (pending !== null && pending !== undefined && Math.abs(video.currentTime - pending) > 0.008) {
            video.currentTime = pending;
          } else {
            video.__seekListenerAttached = false;
            video.removeEventListener("seeked", onSeeked);
          }
        };
        video.addEventListener("seeked", onSeeked);
      }
      return;
    }

    video.currentTime = newTime;
  }, [videoRef, isTextEnv, rewards.length, actions.length, videoDuration, onPlaybackStepChange]);

  useEffect(() => {
    if (!onPlaybackStepChange || isTextEnv) return;
    const dataLength = Math.max(rewards.length, actions.length, 0);
    if (dataLength <= 0 || videoDuration <= 0) {
      onPlaybackStepChange(0);
      return;
    }
    const normalized = Math.max(0, Math.min(1, videoSliderValue / videoDuration));
    const step = Math.max(0, Math.min(dataLength - 1, Math.round(normalized * (dataLength - 1))));
    onPlaybackStepChange(step);
  }, [
    onPlaybackStepChange,
    isTextEnv,
    rewards.length,
    actions.length,
    videoDuration,
    videoSliderValue,
  ]);

  return (
    <>
      {isTextEnv && parsedEpisode ? (
        <Box sx={{ gridArea: "envRender", width: "100%", mt: 1 }}>
          <TextTrajectoryViewer
            episode={parsedEpisode}
            selectedStep={textSelectedStep}
            onStepChange={(nextStep) => {
              setTextSelectedStep(nextStep);
              onPlaybackStepChange?.(nextStep);
            }}
          />
        </Box>
      ) : (
        <EnvRender
          videoRef={videoRef}
          videoURL={videoURL}
          onLoadMetadata={onLoadMetaDataHandler}
          hasFeatureSelectionFeedback={hasFeatureSelectionFeedback}
          showFeatureSelection={showFeatureSelection}
          onFeatureSelect={onFeatureSelect}
          playButtonHandler={playButtonHandler}
          videoSliderHandler={videoSliderHandler}
          playing={playing}
          mission={mission}
          toolControls={toolControls}
          overlayContent={overlayContent}
        />
      )}
      
      <TimelineSection
        rewards={rewards}
        uncertainty={uncertainty}
        actions={actions}
        actionLabels={actionLabels}
        videoDuration={videoDuration}
        videoSliderValue={videoSliderValue}
        givenFeedbackMarkers={givenFeedbackMarkers}
        proposedFeedbackMarkers={proposedFeedbackMarkers}
        onSliderChange={videoSliderHandler}
        onCorrectionClick={onCorrectionClick}
        hasCorrectiveFeedback={hasCorrectiveFeedback}
        useCorrectiveFeedback={useCorrectiveFeedback}
        interactionLocked={timelineInteractionLocked}
        correctionStep={correctionStep}
      />
    </>
  );
});

export default VideoPlaybackContainer;
