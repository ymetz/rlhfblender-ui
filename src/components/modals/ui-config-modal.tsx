import * as React from "react";

// MUI components
import Button from "@mui/material/Button";
import TextField from "@mui/material/TextField";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import FormGroup from "@mui/material/FormGroup";
import FormControlLabel from "@mui/material/FormControlLabel";
import Select, { SelectChangeEvent } from "@mui/material/Select";
import DialogContent from "@mui/material/DialogContent";
import DialogContentText from "@mui/material/DialogContentText";
import DialogTitle from "@mui/material/DialogTitle";
import Checkbox from "@mui/material/Checkbox";
import { FormControl, InputLabel, MenuItem, Stack } from "@mui/material";
import UploadIcon from "@mui/icons-material/Upload";

// A list of all available custom inputs
import { AvailableCustomInputs } from "../../custom_env_inputs/custom_input_mapping";

// Our types
import { UIConfig } from "../../types";

export type ConfigModalProps = {
  config: UIConfig;
  open: boolean;
  onClose: (newConfig: null | UIConfig) => void;
};

export default function ConfigModal(props: ConfigModalProps) {
  /* Dynamically create a form based on the config object */
  const config: UIConfig = props.config;

  const availableCustomInputs = AvailableCustomInputs();

  // Copy the config object, make it mutable and addressable as state,
  const [new_config, setNewConfig] = React.useState(Object.assign({}, config));
  const [filePath, setFilePath] = React.useState(null as File | null);

  const handleChange = (newValue: File | null) => {
    setFilePath(newValue);
  };

  const handleFileInputChange = (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0] ?? null;
    handleChange(file);
  };

  const upload = () => {
    if (filePath === null) {
      return;
    }
    const reader = new FileReader();
    reader.onload = (event) => {
      const config = JSON.parse(event.target?.result as string);
      setNewConfig(config);
    };
    reader.readAsText(filePath);
  };

  const formChangeHandler = (
    event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => {
    const overwrite_config = Object.assign({}, new_config);
    const value = event.target.value;
    // @ts-ignore
    overwrite_config[event.target?.id] = value;
    setNewConfig(overwrite_config);
  };

  const formChangeHandlerCheckbox = (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const overwrite_config = Object.assign({}, new_config);
    const key = event.target.id.split("_")[0];
    const component = event.target.id.split("_")[1];
    const value = event.target.checked;
    // @ts-ignore
    overwrite_config[key as keyof UIConfig][component] = value;
    setNewConfig(overwrite_config);
  };

  const formDropdownHandler = (event: SelectChangeEvent<string>) => {
    const overwrite_config = Object.assign({}, new_config);
    const value = event.target.value as string;
    overwrite_config.customInput = value;
    setNewConfig(overwrite_config);
  };

  return (
    <div>
      <Dialog
        open={props.open}
        onClose={() => props.onClose(null)}
        PaperProps={{
          style: {
            minHeight: "50%",
            maxHeight: "50%",
          },
        }}
      >
        <DialogTitle>RLHF-Blender: UI Configuration</DialogTitle>
        <DialogContent>
          <DialogContentText>
            Create a new UI experiment configuration.
          </DialogContentText>
          <hr />
          <DialogContentText>
            Upload a config file to copy the settings from an existing
            experiment.
          </DialogContentText>
          <Stack direction="row" spacing={1} alignItems="center">
            <TextField
              fullWidth
              margin="dense"
              value={filePath?.name ?? ""}
              placeholder="No file selected"
              InputProps={{ readOnly: true }}
            />
            <Button component="label" variant="outlined">
              Choose File
              <input
                hidden
                type="file"
                accept="application/json"
                onChange={handleFileInputChange}
              />
            </Button>
            <Button
              variant="outlined"
              startIcon={<UploadIcon />}
              onClick={() => upload()}
            >
              Upload
            </Button>
          </Stack>
          <DialogContentText>
            Adapt the settings below to your needs.
          </DialogContentText>
          {Object.keys(new_config).map((key: string, index: number) => {
            if (
              key === "id" ||
              key === "customInput" ||
              key === "interfaceMode" ||
              key === "created_at"
            ) {
              return <div key={`empty-${key}`}></div>;
            } else if (key === "uiComponents" || key === "feedbackComponents") {
              return (
                <div key={index}>
                  <DialogContentText>
                    Choose which {key} to include in the experiment.
                  </DialogContentText>
                  <FormGroup>
                    {Object.keys(new_config[key] || {}).map(
                      (component: string) => {
                        const element =
                          new_config[key][
                            component as keyof UIConfig[typeof key]
                          ];
                        return (
                          <div key={`${key}-${component}`}>
                            <FormControlLabel
                              control={
                                <Checkbox
                                  id={key + "_" + component}
                                  onChange={formChangeHandlerCheckbox}
                                  checked={element}
                                />
                              }
                              label={component}
                            />
                          </div>
                        );
                      },
                    )}
                  </FormGroup>
                </div>
              );
            } else if (typeof new_config[key as keyof UIConfig] === "string") {
              return (
                <TextField
                  margin="dense"
                  key={key}
                  id={key}
                  label={key}
                  type="text"
                  fullWidth
                  value={new_config[key as keyof UIConfig]}
                  onChange={formChangeHandler}
                />
              );
            } else if (typeof new_config[key as keyof UIConfig] === "number") {
              return (
                <TextField
                  margin="dense"
                  key={key}
                  id={key}
                  label={key}
                  type="number"
                  fullWidth
                  value={new_config[key as keyof UIConfig]}
                  onChange={formChangeHandler}
                />
              );
            } else {
              return <div key={`empty-${key}-${index}`}></div>;
            }
          })}
          <FormControl fullWidth margin="dense">
            <InputLabel id="custom-environment-input-label">
              Custom Environment Input
            </InputLabel>
            <Select
              id="customInput"
              labelId="custom-environment-input-label"
              value={"customInput" in new_config ? new_config.customInput : ""}
              onChange={formDropdownHandler}
            >
              {availableCustomInputs.map((element: string) => {
                return (
                  <MenuItem key={"customInput" + element} value={element}>
                    {element}
                  </MenuItem>
                );
              })}
            </Select>
          </FormControl>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => props.onClose(null)}>Cancel</Button>
          <Button onClick={() => props.onClose(new_config)}>Add Config</Button>
        </DialogActions>
      </Dialog>
    </div>
  );
}
