import { Alert, Avatar, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Divider, LinearProgress, ListItemIcon, Menu, MenuItem, Stack, TextField, Typography } from "@mui/material";
import CreditCardOutlinedIcon from "@mui/icons-material/CreditCardOutlined";
import KeyboardArrowDownRoundedIcon from "@mui/icons-material/KeyboardArrowDownRounded";
import LoginRoundedIcon from "@mui/icons-material/LoginRounded";
import LogoutRoundedIcon from "@mui/icons-material/LogoutRounded";
import VpnKeyOutlinedIcon from "@mui/icons-material/VpnKeyOutlined";
import { useState } from "react";
import { mcpKey } from "./account.js";

function Usage({ usage }) {
  if (!usage) return <Typography color="text.secondary" variant="body2">Account usage is not available yet.</Typography>;
  const resets = new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric" }).format(new Date(usage.resets_at));
  return <Stack spacing={1} sx={{ p: 1.5, borderRadius: 2, bgcolor: "action.hover" }}>
    <Stack direction="row" sx={{ justifyContent: "space-between", alignItems: "baseline" }}>
      <Typography fontWeight={700}>{usage.plan}</Typography>
      <Typography variant="body2">{usage.percent}% used</Typography>
    </Stack>
    <LinearProgress aria-label="Monthly plan credit usage" variant="determinate" value={usage.percent} sx={{ borderRadius: 1 }} />
    <Typography color="text.secondary" variant="caption">
      {usage.used} / {usage.limit} credits · Resets {resets}
    </Typography>
  </Stack>;
}

function McpKeyDialog({ close }) {
  const [key, setKey] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const change = async method => {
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
  return <Dialog open onClose={busy ? undefined : close} aria-labelledby="mcp-key-title" fullWidth maxWidth="xs">
    <DialogTitle id="mcp-key-title">MCP API key</DialogTitle>
    <DialogContent>
      <Stack spacing={2}>
        <Typography variant="body2">Use this key to connect an AI agent to Tab Audio. Generating a key replaces any existing key. Copy the new key before closing; it won’t be shown again.</Typography>
        {key && <TextField label="New MCP API key" value={key} fullWidth slotProps={{ input: { readOnly: true } }} />}
        {error && <Alert severity="warning">{error}</Alert>}
      </Stack>
    </DialogContent>
    <DialogActions>
      <Button disabled={busy} onClick={close}>Close</Button>
      <Button disabled={busy} onClick={() => change("DELETE")}>Revoke key</Button>
      <Button variant="contained" disabled={busy} onClick={() => change("POST")}>Generate key</Button>
    </DialogActions>
  </Dialog>;
}

export function AccountPanel({ account, open, setOpen }) {
  const { user, usage, ready, busy, error } = account;
  const [anchor, setAnchor] = useState(null);
  const billing = open === "billing" && !!user;
  const menu = open === "menu" && !!user;
  const name = user?.name || user?.email?.split("@")[0] || "Tab Audio account";
  const initials = name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase();
  const avatar = <Avatar variant="rounded" sx={{ width: 32, height: 32, bgcolor: "primary.main", color: "primary.contrastText", fontSize: 13 }}>{initials}</Avatar>;
  const close = () => setOpen(null);

  return <Box role="group" aria-label="Account" data-account-controls sx={{ minWidth: 0 }}>
    {!user ? <Button variant="contained" disabled={!ready || busy} startIcon={<LoginRoundedIcon />}
      onClick={account.signIn} sx={{ whiteSpace: "nowrap" }}>Sign in</Button>
    : <Button variant="outlined" color="inherit" ref={setAnchor}
      aria-label="Account menu" aria-haspopup="menu" aria-expanded={menu}
      aria-controls={menu ? "account-menu" : undefined}
      startIcon={avatar} endIcon={<KeyboardArrowDownRoundedIcon />} onClick={() => {
        if (!usage) void account.refreshUsage();
        setOpen(menu ? null : "menu");
      }} sx={{ textAlign: "left", gap: 0.5, minWidth: 0 }}>
      <Box sx={{ display: { xs: "none", sm: "block" }, minWidth: 0, maxWidth: 180 }}>
        <Typography noWrap variant="body2" fontWeight={700}>{name}</Typography>
        {usage && <Typography component="span" variant="caption" color="text.secondary">{usage.plan}</Typography>}
      </Box>
    </Button>}
    <Menu id="account-menu" anchorEl={anchor} open={menu} onClose={close}
      anchorOrigin={{ vertical: "bottom", horizontal: "right" }} transformOrigin={{ vertical: "top", horizontal: "right" }}
      slotProps={{ paper: { sx: { width: 304, maxWidth: "calc(100vw - 24px)", mt: 1 } } }}>
      <Box sx={{ px: 1.5, py: 1 }}>
        <Stack direction="row" spacing={1.5} sx={{ alignItems: "center", mb: 1.5 }}>
          {avatar}
          <Box sx={{ minWidth: 0 }}>
            <Typography noWrap fontWeight={700}>{name}</Typography>
            {user?.email && <Typography noWrap color="text.secondary" variant="body2">{user.email}</Typography>}
          </Box>
        </Stack>
        <Usage usage={usage} />
        {error && <Alert severity="warning" sx={{ mt: 1 }}>{error}</Alert>}
      </Box>
      <Divider />
      <MenuItem onClick={() => setOpen("billing")}><ListItemIcon><CreditCardOutlinedIcon fontSize="small" /></ListItemIcon>Plan &amp; billing</MenuItem>
      <MenuItem onClick={() => setOpen("mcp-key")}><ListItemIcon><VpnKeyOutlinedIcon fontSize="small" /></ListItemIcon>MCP API key</MenuItem>
      <MenuItem disabled={busy} onClick={account.signOut}><ListItemIcon><LogoutRoundedIcon fontSize="small" /></ListItemIcon>Sign out</MenuItem>
    </Menu>
    <Dialog open={billing} onClose={close} aria-labelledby="billing-title" fullWidth maxWidth="xs">
      <DialogTitle id="billing-title">Plan &amp; billing</DialogTitle>
      <DialogContent>
        <Usage usage={usage} />
        {usage && !usage.billing_enabled && <Typography color="text.secondary" sx={{ mt: 2 }}>Billing not set up yet.</Typography>}
        {error && <Alert severity="warning" sx={{ mt: 2 }}>{error}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={close}>Close</Button>
        {usage?.can_manage_billing && <Button disabled={busy} onClick={() => account.openBilling("portal")}>Manage billing</Button>}
        {usage?.plan !== "Pro" && <Button variant="contained" disabled={busy || !usage?.billing_enabled}
          onClick={() => account.openBilling("checkout")}>Upgrade to Pro</Button>}
      </DialogActions>
    </Dialog>
    {open === "mcp-key" && user && <McpKeyDialog close={close} />}
  </Box>;
}
