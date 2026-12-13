import { createTheme } from "@mui/material/styles";

// Linearity design tokens (styles.refero.design/style/a44424b2-...).
// Reference copy: reviews/refero-linearity-DESIGN.md
export const linearity = {
  void: "#000000",
  nearBlack: "#050505",
  carbon: "#292929",
  graphite: "#4d4d4d",
  ash: "#666666",
  steel: "#808080",
  fog: "#999999",
  silver: "#bfbfbf",
  white: "#ffffff",
  orange: "#ff4800",
  orangeInk: "#b83200",
  ember: "#ff5e23",
  burnt: "#ca4e17",
  yellow: "#ffd900",
  amberInk: "#92400e",
};

const display = (size, weight = 400) => ({
  fontFamily: '"Roboto Variable", Roboto, sans-serif',
  fontWeight: weight,
  fontSize: size,
  lineHeight: 1.1,
  letterSpacing: "-0.02em",
});

export const editorTheme = (mode) => {
  const dark = mode === "dark";
  const canvas = dark ? linearity.void : "#fdfcfc";
  const surface = dark ? linearity.nearBlack : linearity.white;
  const cut = {
    main: dark ? linearity.yellow : linearity.amberInk,
    contrastText: dark ? linearity.void : linearity.white,
  };
  return createTheme({
    palette: {
      mode,
      primary: { main: linearity.orange, contrastText: "#000000" },
      secondary: { main: dark ? linearity.silver : linearity.carbon },
      success: { ...cut },
      warning: { ...cut },
      error: { main: linearity.ember, contrastText: "#000000" },
      info: { main: dark ? linearity.silver : linearity.graphite },
      background: { default: canvas, paper: surface },
      text: {
        primary: dark ? linearity.white : linearity.nearBlack,
        secondary: dark ? linearity.silver : linearity.ash,
      },
      divider: dark ? linearity.carbon : "#e5e5e5",
    },
    shape: { borderRadius: 17 },
    typography: {
      fontFamily: '"Roboto Variable", Roboto, sans-serif',
      h1: display("clamp(2.2rem, 5.5vw, 3.4rem)"),
      h2: display("2.8rem"),
      h3: display("1.6rem"),
      h4: display("1.25rem"),
      subtitle1: { fontSize: "0.95rem", fontWeight: 500 },
      body1: { fontSize: "0.9rem", lineHeight: 1.5 },
      body2: { fontSize: "0.8rem", lineHeight: 1.5 },
      caption: { fontSize: "0.72rem" },
      overline: {
        fontSize: "0.65rem",
        letterSpacing: "0.18em",
        fontWeight: 500,
        textTransform: "uppercase",
      },
      button: { textTransform: "none", fontWeight: 500, letterSpacing: "0.01em" },
    },
    components: {
      MuiCssBaseline: {
        styleOverrides: {
          body: { backgroundColor: canvas },
          "::selection": { backgroundColor: linearity.orange, color: "#000" },
        },
      },
      MuiButton: {
        defaultProps: { disableElevation: true },
        styleOverrides: {
          root: {
            borderRadius: 9999, paddingInline: 16,
            variants: dark ? [] : [
              {
                props: ({ color, variant }) => color === "primary" && (variant === "text" || variant === "outlined"),
                style: { color: linearity.orangeInk },
              },
              {
                props: { color: "primary", variant: "contained" },
                style: { "@media (hover: hover)": { "&:hover:not(.Mui-disabled)": { backgroundColor: linearity.ember } } },
              },
            ],
          },
        },
      },
      MuiLink: { defaultProps: { color: dark ? "primary" : linearity.orangeInk } },
      MuiIconButton: { styleOverrides: { root: { borderRadius: 9999 } } },
      MuiChip: { styleOverrides: { root: { borderRadius: 9999 } } },
      MuiToggleButton: {
        styleOverrides: { root: { borderRadius: 9999, textTransform: "none" } },
      },
      MuiCard: {
        defaultProps: { variant: "outlined" },
        styleOverrides: { root: { borderRadius: 17, boxShadow: "none" } },
      },
      MuiPaper: { styleOverrides: { outlined: { boxShadow: "none" } } },
      MuiDialog: { styleOverrides: { paper: { borderRadius: 26 } } },
      MuiOutlinedInput: { styleOverrides: { root: { borderRadius: 17 } } },
      MuiAppBar: {
        defaultProps: { elevation: 0, color: "transparent" },
        styleOverrides: { root: { borderBottom: `1px solid ${dark ? linearity.carbon : "#e5e5e5"}` } },
      },
      MuiTooltip: { defaultProps: { arrow: true } },
      MuiLinearProgress: { styleOverrides: { root: { borderRadius: 9999 } } },
      MuiSlider: { styleOverrides: { root: { color: linearity.orange } } },
    },
  });
};
