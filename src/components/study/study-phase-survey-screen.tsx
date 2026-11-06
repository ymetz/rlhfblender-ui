import React, { useState } from "react";
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  FormControl,
  FormControlLabel,
  FormHelperText,
  FormLabel,
  MenuItem,
  Paper,
  Radio,
  RadioGroup,
  Select,
  TextField,
  Typography,
} from "@mui/material";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";

export type StudySurveyKind = "demographics" | "phase" | "overall";

export type StudySurveyResponses = {
  age?: number;
  gender?: string;
  visualImpairments?: string;
  reinforcementLearningExperience?: number;
  visualizationExperience?: number;
  interfaceEase?: number;
  feedbackImpact?: number;
  feedbackFrustration?: number;
  favoritePhase?: string;
  mostImpactfulPhase?: string;
  mostTransparentPhase?: string;
  visualInteractiveDeployment?: string;
  additionalComments?: string;
};

type StudyPhaseSurveyScreenProps = {
  surveyKind: StudySurveyKind;
  phaseLabel?: string;
  phaseIndex?: number;
  totalPhases?: number;
  phaseOptions?: string[];
  loading?: boolean;
  errorMessage?: string | null;
  onSubmit: (responses: StudySurveyResponses) => void;
};

type PhaseVisualMeta = {
  imageSrc: string;
  subtitle: string;
};

const PHASE_VISUAL_META: Record<string, PhaseVisualMeta> = {
  "Preference-Only Baseline": {
    imageSrc: "/files/phase_baseline.png",
    subtitle: "Pairwise trajectory comparison only",
  },
  "Mixed Feedback (Alternating)": {
    imageSrc: "/files/phase_mixed.png",
    subtitle: "Sequential alternating feedback types",
  },
  "Visual Interactive Feedback Generation": {
    imageSrc: "/files/phase_active_learning.png",
    subtitle: "2D projection with interactive selection & multi-type feedback",
  },
};

const resolvePhaseVisualMeta = (phaseLabel: string): PhaseVisualMeta => {
  if (PHASE_VISUAL_META[phaseLabel]) {
    return PHASE_VISUAL_META[phaseLabel];
  }
  const normalized = phaseLabel.toLowerCase();
  if (normalized.includes("baseline") || normalized.includes("preference")) {
    return PHASE_VISUAL_META["Preference-Only Baseline"];
  }
  if (normalized.includes("mixed") || normalized.includes("alternating")) {
    return PHASE_VISUAL_META["Mixed Feedback (Alternating)"];
  }
  return PHASE_VISUAL_META["Visual Interactive Feedback Generation"];
};

type PhaseTileQuestionProps = {
  label: string;
  value: string;
  options: string[];
  error?: boolean;
  onChange: (value: string) => void;
};

const PhaseTileQuestion: React.FC<PhaseTileQuestionProps> = ({
  label,
  value,
  options,
  error = false,
  onChange,
}) => (
  <FormControl required error={error} fullWidth>
    <FormLabel
      sx={{
        color: "text.primary",
        fontWeight: 600,
        fontSize: "1rem",
        mb: 1.25,
      }}
    >
      {label}
    </FormLabel>
    <Box
      role="radiogroup"
      aria-label={label}
      sx={{
        display: "grid",
        gridTemplateColumns: { xs: "1fr", md: "repeat(3, minmax(0, 1fr))" },
        gap: 2,
      }}
    >
      {options.map((phase, index) => {
        const selected = value === phase;
        const meta = resolvePhaseVisualMeta(phase);
        return (
          <ButtonBase
            key={phase}
            disableRipple
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(phase)}
            sx={{
              display: "flex",
              flexDirection: "column",
              alignItems: "stretch",
              textAlign: "left",
              borderRadius: 2.5,
              p: 1.5,
              border: "2px solid",
              borderColor: selected
                ? "primary.main"
                : error
                  ? "error.main"
                  : "divider",
              bgcolor: selected ? "action.selected" : "background.paper",
              boxShadow: selected ? 2 : 0,
              transition:
                "border-color 0.15s ease, box-shadow 0.15s ease, background-color 0.15s ease",
              "&:hover": {
                borderColor: selected ? "primary.main" : "text.secondary",
                bgcolor: selected ? "action.selected" : "action.hover",
              },
            }}
          >
            <Box
              sx={{
                width: "100%",
                aspectRatio: "16 / 10",
                borderRadius: 1.5,
                overflow: "hidden",
                border: "1px solid",
                borderColor: "divider",
                bgcolor: "grey.100",
                mb: 1.25,
              }}
            >
              <Box
                component="img"
                src={meta.imageSrc}
                alt={`Screenshot of ${phase}`}
                sx={{
                  width: "100%",
                  height: "100%",
                  objectFit: "cover",
                  objectPosition: "top center",
                  display: "block",
                }}
              />
            </Box>
            <Box
              sx={{
                display: "flex",
                alignItems: "flex-start",
                gap: 1,
                width: "100%",
              }}
            >
              <Radio
                checked={selected}
                size="small"
                tabIndex={-1}
                inputProps={{ "aria-hidden": true }}
                sx={{ p: 0.25, mt: 0.1 }}
              />
              <Box sx={{ minWidth: 0, flex: 1 }}>
                <Typography
                  variant="caption"
                  color="primary"
                  sx={{ fontWeight: 700, display: "block", lineHeight: 1.2 }}
                >
                  Phase {index + 1}
                </Typography>
                <Typography
                  variant="subtitle2"
                  sx={{ fontWeight: 700, lineHeight: 1.3, mt: 0.25 }}
                >
                  {phase}
                </Typography>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ display: "block", mt: 0.25, lineHeight: 1.35 }}
                >
                  {meta.subtitle}
                </Typography>
              </Box>
            </Box>
          </ButtonBase>
        );
      })}
    </Box>
    {error && (
      <FormHelperText error sx={{ mt: 0.75 }}>
        Please select one of the phases above.
      </FormHelperText>
    )}
  </FormControl>
);

type LikertQuestionProps = {
  label: string;
  value: number | null;
  lowLabel: string;
  highLabel: string;
  error?: boolean;
  onChange: (value: number) => void;
};

const LikertQuestion: React.FC<LikertQuestionProps> = ({
  label,
  value,
  lowLabel,
  highLabel,
  error = false,
  onChange,
}) => (
  <FormControl required error={error} fullWidth>
    <FormLabel
      sx={{ color: "text.primary", fontWeight: 600, fontSize: "0.875rem" }}
    >
      {label}
    </FormLabel>
    <Box
      sx={{
        mt: 0.5,
        display: "grid",
        gridTemplateColumns: { xs: "1fr", sm: "105px 1fr 105px" },
        alignItems: "center",
        gap: 0.5,
      }}
    >
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ textAlign: { sm: "right" } }}
      >
        {lowLabel}
      </Typography>
      <RadioGroup
        row
        value={value === null ? "" : String(value)}
        onChange={(event) => onChange(Number(event.target.value))}
        sx={{ justifyContent: "space-evenly", flexWrap: "nowrap" }}
      >
        {[1, 2, 3, 4, 5].map((option) => (
          <FormControlLabel
            key={option}
            value={String(option)}
            control={<Radio size="small" sx={{ p: 0.5 }} />}
            label={String(option)}
            labelPlacement="bottom"
            slotProps={{ typography: { variant: "caption" } }}
            sx={{ m: 0 }}
          />
        ))}
      </RadioGroup>
      <Typography variant="caption" color="text.secondary">
        {highLabel}
      </Typography>
    </Box>
    {error && (
      <Typography variant="caption" color="error" sx={{ mt: 0.25 }}>
        Please select a response.
      </Typography>
    )}
  </FormControl>
);

const StudyPhaseSurveyScreen: React.FC<StudyPhaseSurveyScreenProps> = ({
  surveyKind,
  phaseLabel = "this phase",
  phaseIndex = 1,
  totalPhases = 1,
  phaseOptions = [],
  loading = false,
  errorMessage = null,
  onSubmit,
}) => {
  const [age, setAge] = useState("");
  const [gender, setGender] = useState("");
  const [visualImpairments, setVisualImpairments] = useState("");
  const [rlExperience, setRlExperience] = useState<number | null>(null);
  const [visualizationExperience, setVisualizationExperience] = useState<
    number | null
  >(null);
  const [interfaceEase, setInterfaceEase] = useState<number | null>(null);
  const [feedbackImpact, setFeedbackImpact] = useState<number | null>(null);
  const [feedbackFrustration, setFeedbackFrustration] = useState<number | null>(
    null,
  );
  const [favoritePhase, setFavoritePhase] = useState("");
  const [mostImpactfulPhase, setMostImpactfulPhase] = useState("");
  const [mostTransparentPhase, setMostTransparentPhase] = useState("");
  const [visualInteractiveDeployment, setVisualInteractiveDeployment] =
    useState("");
  const [additionalComments, setAdditionalComments] = useState("");
  const [attemptedSubmit, setAttemptedSubmit] = useState(false);

  const parsedAge = Number(age);
  const formValid =
    surveyKind === "demographics"
      ? Number.isInteger(parsedAge) &&
        parsedAge >= 18 &&
        parsedAge <= 100 &&
        Boolean(gender) &&
        Boolean(visualImpairments.trim()) &&
        rlExperience !== null &&
        visualizationExperience !== null
      : surveyKind === "phase"
        ? interfaceEase !== null &&
          feedbackImpact !== null &&
          feedbackFrustration !== null
        : Boolean(favoritePhase) &&
          Boolean(mostImpactfulPhase) &&
          Boolean(mostTransparentPhase);

  const header =
    surveyKind === "demographics"
      ? {
          eyebrow: "Before you begin",
          title: "About you",
          description:
            "Complete these questions once before starting the first phase. Your responses are saved with your anonymous study session.",
        }
      : surveyKind === "overall"
        ? {
            eyebrow: "Final questionnaire",
            title: "Compare the phases",
            description:
              "Reflect on the three feedback approaches before completing the study.",
          }
        : {
            eyebrow: `Phase ${phaseIndex} of ${totalPhases} · Exit survey`,
            title: `Tell us about ${phaseLabel}`,
            description:
              "Complete this short questionnaire before continuing to the next part of the study.",
          };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    setAttemptedSubmit(true);
    if (!formValid || loading) {
      return;
    }

    if (surveyKind === "demographics") {
      onSubmit({
        age: parsedAge,
        gender,
        visualImpairments: visualImpairments.trim(),
        reinforcementLearningExperience: rlExperience ?? undefined,
        visualizationExperience: visualizationExperience ?? undefined,
      });
      return;
    }

    if (surveyKind === "overall") {
      onSubmit({
        favoritePhase,
        mostImpactfulPhase,
        mostTransparentPhase,
        visualInteractiveDeployment:
          visualInteractiveDeployment.trim() || undefined,
        additionalComments: additionalComments.trim() || undefined,
      });
      return;
    }

    onSubmit({
      interfaceEase: interfaceEase ?? undefined,
      feedbackImpact: feedbackImpact ?? undefined,
      feedbackFrustration: feedbackFrustration ?? undefined,
    });
  };

  const submitLabel =
    surveyKind === "demographics"
      ? "Save and view phase instructions"
      : surveyKind === "overall"
        ? "Submit final survey"
        : "Submit and continue";

  return (
    <Box
      component="main"
      aria-labelledby="study-survey-title"
      sx={{
        flex: 1,
        minHeight: 0,
        overflow: "auto",
        bgcolor: "background.default",
      }}
    >
      <Box
        component="form"
        onSubmit={handleSubmit}
        noValidate
        sx={{
          width: "min(1180px, calc(100% - 32px))",
          minHeight: "100%",
          mx: "auto",
          py: surveyKind === "overall" ? { xs: 2.5, md: 4 } : { xs: 1.5, md: 2 },
          display: "flex",
          flexDirection: "column",
          justifyContent: surveyKind === "overall" ? "flex-start" : "center",
        }}
      >
        <Typography
          variant="overline"
          color="primary"
          sx={{
            fontWeight: 700,
            letterSpacing: 1.1,
            fontSize: "0.7rem",
            lineHeight: 1.5,
          }}
        >
          {header.eyebrow}
        </Typography>
        <Typography
          id="study-survey-title"
          component="h1"
          variant="h3"
          sx={{
            fontWeight: 700,
            mt: 0.5,
            fontSize: { xs: "1.75rem", sm: "2.25rem" },
            lineHeight: 1.08,
          }}
        >
          {header.title}
        </Typography>
        <Typography
          variant="body2"
          color="text.secondary"
          sx={{ mt: 0.5, mb: surveyKind === "overall" ? 2.5 : 1.5 }}
        >
          {header.description}
        </Typography>

        {surveyKind === "demographics" && (
          <Paper
            variant="outlined"
            sx={{ p: { xs: 1.5, md: 2 }, borderRadius: 2, mb: 1.5 }}
          >
            <Box
              sx={{
                display: "grid",
                gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" },
                gap: 1.5,
                alignItems: "start",
              }}
            >
              <FormControl
                required
                error={
                  attemptedSubmit &&
                  (!Number.isInteger(parsedAge) ||
                    parsedAge < 18 ||
                    parsedAge > 100)
                }
                fullWidth
              >
                <FormLabel>What is your age?</FormLabel>
                <TextField
                  required
                  size="small"
                  type="number"
                  placeholder="Enter your age (18–100)"
                  value={age}
                  onChange={(event) => setAge(event.target.value)}
                  error={
                    attemptedSubmit &&
                    (!Number.isInteger(parsedAge) ||
                      parsedAge < 18 ||
                      parsedAge > 100)
                  }
                  helperText={
                    attemptedSubmit &&
                    (!Number.isInteger(parsedAge) ||
                      parsedAge < 18 ||
                      parsedAge > 100)
                      ? "Enter an age between 18 and 100."
                      : " "
                  }
                  inputProps={{
                    min: 18,
                    max: 100,
                    "aria-label": "What is your age?",
                  }}
                  sx={{ mt: 0.5 }}
                />
              </FormControl>
              <FormControl
                required
                error={attemptedSubmit && !gender}
                fullWidth
              >
                <FormLabel>Please indicate your gender.</FormLabel>
                <Select
                  size="small"
                  value={gender}
                  displayEmpty
                  onChange={(event) => setGender(event.target.value)}
                  inputProps={{ "aria-label": "Please indicate your gender." }}
                  sx={{ mt: 0.5 }}
                >
                  <MenuItem value="" disabled>
                    Select an option
                  </MenuItem>
                  <MenuItem value="Female">Female</MenuItem>
                  <MenuItem value="Male">Male</MenuItem>
                  <MenuItem value="Non-binary">Non-binary</MenuItem>
                  <MenuItem value="Prefer not to say">
                    Prefer not to say
                  </MenuItem>
                  <MenuItem value="Self-described">Self-described</MenuItem>
                </Select>
                <FormHelperText>
                  {attemptedSubmit && !gender ? "Please select an option." : " "}
                </FormHelperText>
              </FormControl>
            </Box>
            <FormControl
              required
              error={attemptedSubmit && !visualImpairments.trim()}
              fullWidth
              sx={{ mt: 1 }}
            >
              <FormLabel>
                Do you have any visual impairments (for example a color vision
                deficiency) that may affect your ability to participate in this
                study? If yes, please state the kind of visual impairment.
              </FormLabel>
              <TextField
                required
                fullWidth
                multiline
                minRows={1}
                maxRows={2}
                size="small"
                placeholder='For example, "No" or the kind of visual impairment.'
                value={visualImpairments}
                onChange={(event) => setVisualImpairments(event.target.value)}
                error={attemptedSubmit && !visualImpairments.trim()}
                helperText={
                  attemptedSubmit && !visualImpairments.trim()
                    ? 'Enter "No" if none apply.'
                    : " "
                }
                inputProps={{
                  "aria-label":
                    "Do you have any visual impairments (for example a color vision deficiency) that may affect your ability to participate in this study? If yes, please state the kind of visual impairment.",
                }}
                sx={{ mt: 0.5 }}
              />
            </FormControl>
            <Box
              sx={{
                display: "grid",
                gridTemplateColumns: { xs: "1fr", lg: "1fr 1fr" },
                gap: 2,
                mt: 1,
              }}
            >
              <LikertQuestion
                label="How much experience do you have in Reinforcement Learning/RLHF?"
                value={rlExperience}
                lowLabel="No experience"
                highLabel="Very experienced"
                error={attemptedSubmit && rlExperience === null}
                onChange={setRlExperience}
              />
              <LikertQuestion
                label="How much experience do you have with information visualization?"
                value={visualizationExperience}
                lowLabel="No experience"
                highLabel="Very experienced"
                error={attemptedSubmit && visualizationExperience === null}
                onChange={setVisualizationExperience}
              />
            </Box>
          </Paper>
        )}

        {surveyKind === "phase" && (
          <Paper
            variant="outlined"
            sx={{ p: { xs: 1.5, md: 2 }, borderRadius: 2, mb: 1.5 }}
          >
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
              Section completed: <strong>{phaseLabel}</strong>
            </Typography>
            <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <LikertQuestion
                label="The user interface is easy to use."
                value={interfaceEase}
                lowLabel="Strongly disagree"
                highLabel="Strongly agree"
                error={attemptedSubmit && interfaceEase === null}
                onChange={setInterfaceEase}
              />
              <LikertQuestion
                label="The generated feedback felt impactful."
                value={feedbackImpact}
                lowLabel="Strongly disagree"
                highLabel="Strongly agree"
                error={attemptedSubmit && feedbackImpact === null}
                onChange={setFeedbackImpact}
              />
              <LikertQuestion
                label="The feedback generation process was frustrating."
                value={feedbackFrustration}
                lowLabel="Strongly disagree"
                highLabel="Strongly agree"
                error={attemptedSubmit && feedbackFrustration === null}
                onChange={setFeedbackFrustration}
              />
            </Box>
          </Paper>
        )}

        {surveyKind === "overall" && (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 3, mb: 2.5 }}>
            <Paper
              variant="outlined"
              sx={{
                p: { xs: 2, md: 3 },
                borderRadius: 2.5,
                display: "flex",
                flexDirection: "column",
                gap: 3.5,
              }}
            >
              {[
                {
                  label: "Which phase did you like the most?",
                  value: favoritePhase,
                  setter: setFavoritePhase,
                },
                {
                  label: "Which phase felt most impactful?",
                  value: mostImpactfulPhase,
                  setter: setMostImpactfulPhase,
                },
                {
                  label: "Which phase felt most transparent?",
                  value: mostTransparentPhase,
                  setter: setMostTransparentPhase,
                },
              ].map(({ label, value, setter }) => (
                <PhaseTileQuestion
                  key={label}
                  label={label}
                  value={value}
                  options={phaseOptions}
                  error={attemptedSubmit && !value}
                  onChange={setter}
                />
              ))}
            </Paper>

            <Paper
              variant="outlined"
              sx={{
                p: { xs: 2, md: 3 },
                borderRadius: 2.5,
                display: "flex",
                flexDirection: "column",
                gap: 2.5,
              }}
            >
              <FormControl fullWidth>
                <FormLabel sx={{ color: "text.primary", fontWeight: 600 }}>
                  Imagine you are tasked with collecting feedback for a domain
                  application you are working on. Can you imagine deploying a
                  version of Visual Interactive Feedback Generation for this
                  domain? (Optional)
                </FormLabel>
                <TextField
                  fullWidth
                  multiline
                  minRows={3}
                  maxRows={6}
                  size="small"
                  placeholder="Share your thoughts on where and how this approach would or would not fit..."
                  value={visualInteractiveDeployment}
                  onChange={(event) =>
                    setVisualInteractiveDeployment(event.target.value)
                  }
                  inputProps={{
                    "aria-label":
                      "Imagine you are tasked with collecting feedback for a domain application you are working on? Can you imagine to deploy a version of Visual Interactive Feedback Generation for this domain? (Optional)",
                  }}
                  sx={{ mt: 1 }}
                />
              </FormControl>
              <FormControl fullWidth>
                <FormLabel sx={{ color: "text.primary", fontWeight: 600 }}>
                  Additional Comments (Optional)
                </FormLabel>
                <TextField
                  fullWidth
                  multiline
                  minRows={3}
                  maxRows={6}
                  size="small"
                  placeholder="Any other feedback or observations about the interfaces or study..."
                  value={additionalComments}
                  onChange={(event) => setAdditionalComments(event.target.value)}
                  inputProps={{
                    "aria-label": "Additional Comments",
                  }}
                  sx={{ mt: 1 }}
                />
              </FormControl>
            </Paper>
          </Box>
        )}

        {attemptedSubmit && !formValid && (
          <Alert severity="warning" sx={{ mb: 1 }}>
            Please answer all required questions before continuing.
          </Alert>
        )}
        {errorMessage && (
          <Alert severity="error" sx={{ mb: 1 }}>
            {errorMessage}
          </Alert>
        )}
        <Box
          sx={{
            position: "sticky",
            bottom: 0,
            zIndex: 2,
            display: "flex",
            justifyContent: "flex-end",
            py: 1.25,
            mt: 1,
            borderTop: surveyKind === "overall" ? 1 : 0,
            borderColor: "divider",
            bgcolor: "background.default",
          }}
        >
          <Button
            type="submit"
            variant="contained"
            disabled={loading}
            endIcon={<ArrowForwardIcon />}
          >
            {loading ? "Saving responses…" : submitLabel}
          </Button>
        </Box>
      </Box>
    </Box>
  );
};

export default StudyPhaseSurveyScreen;
