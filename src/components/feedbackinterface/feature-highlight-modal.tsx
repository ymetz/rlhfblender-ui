import React, { useState, useEffect, useRef } from "react";
import { ReactSketchCanvas, ReactSketchCanvasRef } from "react-sketch-canvas";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import Typography from "@mui/material/Typography";
import Close from "@mui/icons-material/Close";
import Redo from "@mui/icons-material/Redo";
import Undo from "@mui/icons-material/Undo";
import Delete from "@mui/icons-material/Delete";
import Send from "@mui/icons-material/Send";
import Tooltip from "@mui/material/Tooltip";
import axios from "axios";
import { Feedback, FeedbackType } from "../../types";
import { EpisodeFromID } from "../../id";

interface FeatureHighlightModalProps {
  episodeId: string;
  getThumbnailURL: (episodeId: string) => Promise<string | undefined>;
  onClose: () => void;
  onCloseSubmit: (feedback: Feedback) => void;
  sessionId: string;
}

const MAX_CANVAS_WIDTH = 440;
const MAX_CANVAS_HEIGHT = 340;

const FeatureHighlightModal: React.FC<FeatureHighlightModalProps> = ({
  episodeId,
  getThumbnailURL,
  onClose,
  onCloseSubmit,
  sessionId,
}) => {
  const canvasRef = useRef<ReactSketchCanvasRef>(null);

  const [thumbnailURL, setThumbnailURL] = useState("");
  const [canvasSize, setCanvasSize] = useState({ width: 350, height: 300 });

  useEffect(() => {
    let active = true;
    getThumbnailURL(episodeId).then((url) => {
      if (!active || url === undefined) {
        return;
      }
      const img = new Image();
      img.onload = () => {
        if (!active) return;
        const natW = img.naturalWidth || 350;
        const natH = img.naturalHeight || 350;
        const scale = Math.min(
          MAX_CANVAS_WIDTH / natW,
          MAX_CANVAS_HEIGHT / natH,
          1.5,
        );
        setCanvasSize({
          width: Math.max(240, Math.round(natW * scale)),
          height: Math.max(200, Math.round(natH * scale)),
        });
        setThumbnailURL(url);
      };
      img.onerror = () => {
        if (!active) return;
        setThumbnailURL(url);
      };
      img.src = url;
    });
    return () => {
      active = false;
    };
  }, [episodeId, getThumbnailURL]);

  const onSubmitFeedback = () => {
    const saveImageName = (
      "feature_selection_" +
      sessionId +
      "_" +
      episodeId
    ).replace(/[^a-zA-Z0-9]/g, "_");

    canvasRef.current
      ?.exportImage("png")
      .then((data) => {
        const file = new File([data], "image.png", { type: "image/png" });
        const formData = new FormData();
        formData.append("image", file);

        axios({
          method: "post",
          url: "/data/save_feature_feedback?save_image_name=" + saveImageName,
          data: formData,
          headers: {
            Accept: "application/json",
            "Content-Type": "multipart/form-data",
          },
        }).catch((error) => {
          console.log("Error saving image:", error);
        });
      })
      .catch((e) => {
        console.log("Error exporting image:", e);
      });

    onCloseSubmit({
      feedback_type: FeedbackType.FeatureSelection,
      targets: [
        {
          target_id: episodeId,
          reference: EpisodeFromID(episodeId),
          origin: "offline",
          timestamp: Date.now(),
        },
      ],
      granularity: "entire",
      timestamp: Date.now(),
      session_id: sessionId,
      feature_selection: saveImageName,
    } as Feedback);

    onClose();
  };

  return (
    <Box
      sx={{
        display: "flex",
        flexDirection: "column",
        width: "100%",
        boxSizing: "border-box",
        bgcolor: "background.paper",
        borderRadius: 1.5,
        overflow: "hidden",
      }}
    >
      {/* Dedicated header toolbar so controls never clip or overlap the canvas */}
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 1,
          px: 1.25,
          py: 0.75,
          borderBottom: 1,
          borderColor: "divider",
          bgcolor: "background.default",
          flexShrink: 0,
          flexWrap: "wrap",
        }}
      >
        <Typography variant="caption" sx={{ fontWeight: 600, color: "text.secondary" }}>
          Brush Annotation
        </Typography>
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.25 }}>
          <Tooltip title="Undo last stroke">
            <IconButton size="small" onClick={() => canvasRef.current?.undo()}>
              <Undo fontSize="small" />
            </IconButton>
          </Tooltip>
          <Tooltip title="Redo stroke">
            <IconButton size="small" onClick={() => canvasRef.current?.redo()}>
              <Redo fontSize="small" />
            </IconButton>
          </Tooltip>
          <Tooltip title="Clear canvas">
            <IconButton size="small" onClick={() => canvasRef.current?.clearCanvas()}>
              <Delete fontSize="small" />
            </IconButton>
          </Tooltip>
          <Tooltip title="Exit without saving">
            <IconButton size="small" onClick={onClose}>
              <Close fontSize="small" />
            </IconButton>
          </Tooltip>
          <Button
            size="small"
            variant="contained"
            color="primary"
            endIcon={<Send sx={{ fontSize: 14 }} />}
            onClick={onSubmitFeedback}
            sx={{ ml: 0.5, textTransform: "none", py: 0.25, px: 1.25 }}
          >
            Save
          </Button>
        </Box>
      </Box>

      <Box
        sx={{
          display: "flex",
          justifyContent: "center",
          alignItems: "center",
          p: 1,
          bgcolor: "grey.900",
        }}
      >
        <ReactSketchCanvas
          ref={canvasRef}
          width={`${canvasSize.width}px`}
          height={`${canvasSize.height}px`}
          style={{
            width: canvasSize.width,
            height: canvasSize.height,
            borderRadius: 4,
          }}
          strokeWidth={Math.max(14, Math.round(Math.min(canvasSize.width, canvasSize.height) / 10))}
          strokeColor="rgba(255, 255, 0, 0.5)"
          canvasColor="transparent"
          backgroundImage={thumbnailURL}
          exportWithBackgroundImage={false}
          preserveBackgroundImageAspectRatio="xMidYMid meet"
        />
      </Box>
    </Box>
  );
};

export default FeatureHighlightModal;
