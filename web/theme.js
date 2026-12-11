import { createTheme } from "@mui/material/styles";

export const editorTheme = (mode) => {
  const dark = mode === "dark";
  return createTheme({
    palette: {
      mode,
      primary: { main: dark ? "#d0bcff" : "#65558f", contrastText: dark ? "#381e72" : "#fff" },
      secondary: { main: dark ? "#ccc2dc" : "#625b71" },
      success: { main: dark ? "#a8d5ba" : "#38664d", contrastText: dark ? "#102b1d" : "#fff" },
      error: { main: dark ? "#f2b8b5" : "#b3261e" },
      background: { default: dark ? "#141218" : "#fdf8fd", paper: dark ? "#211f26" : "#fff" },
      text: { primary: dark ? "#e6e0e9" : "#1d1b20", secondary: dark ? "#cac4d0" : "#49454f" },
      divider: dark ? "#49454f" : "#ded8e3",
    },
    shape: { borderRadius: 16 },
    typography: {
      fontFamily: '"Roboto Variable", Roboto, sans-serif',
      h1: { fontSize: "clamp(2.4rem, 6vw, 3.7rem)", lineHeight: 1.05, fontWeight: 500 },
      h2: { fontSize: "1.4rem", fontWeight: 600 },
      h3: { fontSize: "1.15rem", fontWeight: 500 },
      overline: { fontSize: "0.72rem", letterSpacing: "0.1em", fontWeight: 700, lineHeight: 1.5 },
      button: { textTransform: "none", fontWeight: 600, letterSpacing: "0.01em" },
    },
    components: {
      MuiButton: { defaultProps: { disableElevation: true }, styleOverrides: { root: { borderRadius: 100 } } },
      MuiChip: { styleOverrides: { root: { borderRadius: 8 } } },
      MuiCard: { defaultProps: { variant: "outlined" }, styleOverrides: { root: { borderRadius: 24 } } },
      MuiDialog: { styleOverrides: { paper: { borderRadius: 28 } } },
      MuiTooltip: { defaultProps: { arrow: true } },
    },
  });
};
