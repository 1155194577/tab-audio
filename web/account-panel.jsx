import { Alert, Avatar, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Divider, LinearProgress, ListItemIcon, Menu, MenuItem, Stack, Typography } from "@mui/material";
import CreditCardOutlinedIcon from "@mui/icons-material/CreditCardOutlined";
import KeyboardArrowUpRoundedIcon from "@mui/icons-material/KeyboardArrowUpRounded";
import LoginRoundedIcon from "@mui/icons-material/LoginRounded";
import LogoutRoundedIcon from "@mui/icons-material/LogoutRounded";
import { useState } from "react";

function Usage({ usage }) {
  if (!usage) return <Typography color="text.secondary" variant="body2">Account usage is not available yet.</Typography>;
  const resets = new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric" }).format(new Date(usage.resets_at));
  return <Stack spacing={1} sx={{ p: 1.5, borderRadius: 2, bgcolor: "action.hover" }}>
    <Stack direction="row" sx={{ justifyContent: "space-between", alignItems: "baseline" }}>
      <Typography fontWeight={700}>{usage.plan}</Typography>
      <Typography variant="body2">{usage.percent}% used</Typography>
    </Stack>
    <LinearProgress aria-label="Monthly planner usage" variant="determinate" value={usage.percent} sx={{ borderRadius: 1 }} />
    <Typography color="text.secondary" variant="caption">
      {usage.used} / {usage.limit} planner runs · Resets {resets}
    </Typography>
  </Stack>;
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

  return <Box component="aside" aria-label="Account" data-account-controls sx={{
    position: "fixed", left: { xs: 12, sm: 24 }, bottom: { xs: 12, sm: 20 }, zIndex: "appBar",
    maxWidth: "calc(100vw - 24px)",
  }}>
    {!user ? <>
      {error && <Alert severity="warning" sx={{ mb: 1 }}>{error}</Alert>}
      <Button variant="contained" disabled={!ready || busy} startIcon={<LoginRoundedIcon />} onClick={account.signIn}>Sign in</Button>
    </> : <Button variant="outlined" color="inherit" ref={setAnchor}
      aria-label="Account menu" aria-haspopup="menu" aria-expanded={menu}
      aria-controls={menu ? "account-menu" : undefined}
      startIcon={avatar} endIcon={<KeyboardArrowUpRoundedIcon />} onClick={() => {
        if (!usage) void account.refreshUsage();
        setOpen(menu ? null : "menu");
      }} sx={{ bgcolor: "background.paper", textAlign: "left", boxShadow: 1, gap: 0.5 }}>
      <Box sx={{ minWidth: 0, maxWidth: 180 }}>
        <Typography noWrap variant="body2" fontWeight={700}>{name}</Typography>
        {usage && <Typography component="span" variant="caption" color="text.secondary">{usage.plan}</Typography>}
      </Box>
    </Button>}
    <Menu id="account-menu" anchorEl={anchor} open={menu} onClose={close}
      anchorOrigin={{ vertical: "top", horizontal: "left" }} transformOrigin={{ vertical: "bottom", horizontal: "left" }}
      slotProps={{ paper: { sx: { width: 304, maxWidth: "calc(100vw - 24px)", mb: 1 } } }}>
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
  </Box>;
}
