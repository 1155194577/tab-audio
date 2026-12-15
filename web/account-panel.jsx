import { Alert, Avatar, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Divider, LinearProgress, ListItemIcon, Menu, MenuItem, Stack, TextField, Typography } from "@mui/material";
import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import CreditCardOutlinedIcon from "@mui/icons-material/CreditCardOutlined";
import KeyboardArrowDownRoundedIcon from "@mui/icons-material/KeyboardArrowDownRounded";
import LoginRoundedIcon from "@mui/icons-material/LoginRounded";
import LogoutRoundedIcon from "@mui/icons-material/LogoutRounded";
import VpnKeyOutlinedIcon from "@mui/icons-material/VpnKeyOutlined";
import { useTheme } from "@mui/material/styles";
import { useEffect, useRef, useState } from "react";
import { mcpKey } from "./account.js";
import ShinyText from "./react-bits/ShinyText.jsx";

const formatStorage = bytes => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.ceil(bytes / 1e6)} MB`;
const identity = (source, vars) => source.replace(/\{(\w+)\}/g, (match, key) => vars?.[key] ?? match);
const formatCredits = new Intl.NumberFormat();

function Usage({ usage, t }) {
  if (!usage) return <Typography color="text.secondary" variant="body2">{t("Account usage is not available yet.")}</Typography>;
  const resets = new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric" }).format(new Date(usage.resets_at));
  return <Stack spacing={1} sx={{ p: 1.5, borderRadius: 2.5, border: 1, borderColor: "divider", bgcolor: "background.paper" }}>
    <Stack direction="row" sx={{ justifyContent: "space-between", alignItems: "baseline" }}>
      <Typography sx={{ fontWeight: 500, letterSpacing: "0.02em" }}>{t(usage.plan)}</Typography>
      <Typography variant="body2" sx={{ color: "text.secondary" }}>{t("{percent}% used", { percent: usage.percent })}</Typography>
    </Stack>
    <LinearProgress aria-label={t("Monthly plan credit usage")} variant="determinate" value={usage.percent}
      sx={{ height: 4, borderRadius: 9999, bgcolor: "divider", "& .MuiLinearProgress-bar": { borderRadius: 9999 } }} />
    <Typography color="text.secondary" variant="caption">
      {t("{remaining} of {limit} monthly AI credits left · Resets {resets}", {
        remaining: formatCredits.format(Math.max(0, usage.limit - usage.used)),
        limit: formatCredits.format(usage.limit),
        resets,
      })}
    </Typography>
    {usage.storage && <Typography color="text.secondary" variant="caption">
      {t("Cloud storage:")} {formatStorage(usage.storage.used)} / {formatStorage(usage.storage.limit)}
      {usage.storage.raw_video_days ? ` · ${t("Raw video kept {days} days", { days: usage.storage.raw_video_days })}` : ""}
    </Typography>}
  </Stack>;
}

function McpKeyDialog({ close, t }) {
  const [key, setKey] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef(null);
  useEffect(() => () => clearTimeout(copiedTimer.current), []);
  const change = async (method, confirmation) => {
    if (!window.confirm(t(confirmation))) return;
    setBusy(true);
    setError(null);
    try {
      setKey((await mcpKey(method)).key ?? null);
    } catch (error) {
      setError(error.message);
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(key);
      else {
        const field = document.createElement("textarea");
        field.value = key;
        field.style.position = "fixed";
        field.style.opacity = "0";
        document.body.append(field);
        field.select();
        try {
          if (!document.execCommand("copy")) throw new Error("copy rejected");
        } finally {
          field.remove();
        }
      }
      setCopied(true);
      clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("Could not copy the key. Select it and copy manually.");
    }
  };
  return <Dialog open onClose={busy ? undefined : close} aria-labelledby="mcp-key-title" fullWidth maxWidth="xs"
    slotProps={{ paper: { sx: { bgcolor: "background.paper", border: 1, borderColor: "divider", boxShadow: "none" } } }}>
    <DialogTitle id="mcp-key-title">{t("MCP API key")}</DialogTitle>
    <DialogContent>
      <Stack spacing={2}>
        <Typography variant="body2">{t("Use this key to connect an AI agent to Tab Audio. Generating a key replaces any existing key. Copy the new key before closing; it won’t be shown again.")}</Typography>
        {key && <Stack direction="row" spacing={1}>
          <TextField label={t("New MCP API key")} value={key} fullWidth sx={{ minWidth: 0 }} slotProps={{ input: { readOnly: true } }} />
          <Button variant="outlined" disabled={busy} onClick={copy} startIcon={<ContentCopyRoundedIcon />}
            sx={{ whiteSpace: "nowrap", borderColor: "divider", color: "text.primary", "&:hover": { borderColor: "text.secondary" } }}>
            {copied ? t("Copied") : t("Copy")}
          </Button>
        </Stack>}
        {error && <Alert severity="warning">{t(error)}</Alert>}
      </Stack>
    </DialogContent>
    <DialogActions>
      <Button disabled={busy} onClick={close}>{t("Close")}</Button>
      <Button disabled={busy} onClick={() => change("DELETE", "Revoke the current MCP API key? Anything using this key will lose access immediately.")}>{t("Revoke key")}</Button>
      <Button variant="contained" disabled={busy} onClick={() => change("POST", "Generate a new MCP API key? This replaces and invalidates the existing key immediately.")}>{t("Generate key")}</Button>
    </DialogActions>
  </Dialog>;
}

export function AccountPanel({ account, open, setOpen, t = identity }) {
  const { user, usage, ready, busy, error, restoreFailed } = account;
  const theme = useTheme();
  const shineColor = theme.palette.mode === "light" ? theme.palette.text.primary : "#ffffff";
  const [anchor, setAnchor] = useState(null);
  const billing = open === "billing" && !!user;
  const menu = open === "menu" && !!user;
  const name = user?.name || user?.email?.split("@")[0] || t("Tab Audio account");
  const initials = name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase();
  const avatar = <Avatar variant="rounded" sx={{ width: 32, height: 32, borderRadius: 9999, bgcolor: "primary.main", color: "primary.contrastText", fontSize: 13, fontWeight: 600 }}>{initials}</Avatar>;
  const close = () => setOpen(null);

  return <Box role="group" aria-label={t("Account")} data-account-controls sx={{ minWidth: 0 }}>
    {!user ? <Button variant="contained" disabled={!ready || busy} startIcon={<LoginRoundedIcon />}
      onClick={restoreFailed ? account.retryRestore : account.signIn} sx={{ whiteSpace: "nowrap" }}>
      {!ready ? t("Checking account…") : restoreFailed ? t("Retry account check") : t("Sign in")}
    </Button>
    : <Button variant="outlined" color="inherit" ref={setAnchor}
      aria-label={t("Account menu")} aria-haspopup="menu" aria-expanded={menu}
      aria-controls={menu ? "account-menu" : undefined}
      startIcon={avatar} endIcon={<KeyboardArrowDownRoundedIcon />} onClick={() => {
        if (!menu) void account.refreshUsage();
        setOpen(menu ? null : "menu");
      }} sx={{
        textAlign: "left", gap: 0.5, minWidth: 0, borderColor: "divider", color: "text.primary",
        "&:hover": { borderColor: "text.secondary", bgcolor: "action.hover" },
      }}>
      <Box className="account-pill-label" sx={{ display: { xs: "none", sm: "block" }, minWidth: 0, maxWidth: 180 }}>
        <Typography noWrap variant="body2" sx={{ fontWeight: 500 }}>{name}</Typography>
        {usage && <Typography component="span" variant="caption" color="text.secondary">
          <ShinyText text={t(usage.plan)} speed={4} color={theme.palette.text.secondary} shineColor={shineColor} />
        </Typography>}
      </Box>
    </Button>}
    <Menu id="account-menu" anchorEl={anchor} open={menu} onClose={close}
      anchorOrigin={{ vertical: "bottom", horizontal: "right" }} transformOrigin={{ vertical: "top", horizontal: "right" }}
      slotProps={{ paper: { sx: {
        width: 304, maxWidth: "calc(100vw - 24px)", mt: 1, bgcolor: "background.paper",
        border: 1, borderColor: "divider", borderRadius: 2.5, boxShadow: "none",
      } } }}>
      <Box sx={{ px: 1.5, py: 1 }}>
        <Stack direction="row" spacing={1.5} sx={{ alignItems: "center", mb: 1.5 }}>
          {avatar}
          <Box sx={{ minWidth: 0 }}>
            <Typography noWrap sx={{ fontWeight: 500 }}>{name}</Typography>
            {user?.email && <Typography noWrap color="text.secondary" variant="body2">{user.email}</Typography>}
          </Box>
        </Stack>
        <Usage usage={usage} t={t} />
        {error && <Alert severity="warning" sx={{ mt: 1 }}>{t(error)}</Alert>}
      </Box>
      <Divider />
      <MenuItem onClick={() => setOpen("billing")} sx={{ borderRadius: 2, mx: 0.5 }}><ListItemIcon><CreditCardOutlinedIcon fontSize="small" /></ListItemIcon>{t("Plan & billing")}</MenuItem>
      <MenuItem onClick={() => setOpen("mcp-key")} sx={{ borderRadius: 2, mx: 0.5 }}><ListItemIcon><VpnKeyOutlinedIcon fontSize="small" /></ListItemIcon>{t("MCP API key")}</MenuItem>
      <MenuItem disabled={busy} onClick={account.signOut} sx={{ borderRadius: 2, mx: 0.5 }}><ListItemIcon><LogoutRoundedIcon fontSize="small" /></ListItemIcon>{t("Sign out")}</MenuItem>
    </Menu>
    <Dialog open={billing} onClose={close} aria-labelledby="billing-title" fullWidth maxWidth="xs"
      slotProps={{ paper: { sx: { bgcolor: "background.paper", border: 1, borderColor: "divider", boxShadow: "none" } } }}>
      <DialogTitle id="billing-title">{t("Plan & billing")}</DialogTitle>
      <DialogContent>
        <Usage usage={usage} t={t} />
        {usage && !usage.billing_enabled && <Typography color="text.secondary" sx={{ mt: 2 }}>{t("Billing not set up yet.")}</Typography>}
        {error && <Alert severity="warning" sx={{ mt: 2 }}>{t(error)}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={close}>{t("Close")}</Button>
        {usage?.can_manage_billing && <Button variant="outlined" disabled={busy}
          sx={{ borderColor: "divider", color: "text.primary", "&:hover": { borderColor: "text.secondary" } }}
          onClick={() => account.openBilling("portal")}>{t("Manage billing")}</Button>}
        {usage?.plan !== "Pro" && <Button variant="contained" disabled={busy || !usage?.billing_enabled}
          onClick={() => account.openBilling("checkout")}>{t("Upgrade to Pro · 20 GB")}</Button>}
      </DialogActions>
    </Dialog>
    {open === "mcp-key" && user && <McpKeyDialog close={close} t={t} />}
  </Box>;
}
