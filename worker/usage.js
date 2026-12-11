export const limits = { Free: 50, Pro: 1000 };

export function usageCycle(createdAt, now) {
  const anchor = new Date(createdAt);
  const month = (offset) => {
    const date = new Date(anchor);
    date.setUTCDate(1);
    date.setUTCMonth(anchor.getUTCMonth() + offset);
    const days = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCDate(Math.min(anchor.getUTCDate(), days));
    return date;
  };
  let cycle = Math.max(0, (now.getUTCFullYear() - anchor.getUTCFullYear()) * 12 + now.getUTCMonth() - anchor.getUTCMonth());
  if (cycle > 0 && month(cycle) > now) cycle--;
  return { cycle, resets_at: month(cycle + 1).toISOString() };
}

export function describeUsage(account, now, billingEnabled) {
  const { cycle, resets_at } = usageCycle(account.created_at, now);
  const used = account.cycle < cycle ? 0 : account.used;
  const limit = limits[account.plan];
  return {
    plan: account.plan, used, limit,
    percent: Math.min(100, Math.floor(100 * used / limit)), resets_at,
    billing_enabled: billingEnabled, can_manage_billing: billingEnabled && Boolean(account.stripe_customer),
  };
}

export function getAccount(db, subject) {
  return db.prepare("SELECT * FROM accounts WHERE subject = ?").bind(subject).first();
}

export async function ensureAccount(db, subject, now) {
  await db.prepare("INSERT OR IGNORE INTO accounts (subject, created_at) VALUES (?, ?)").bind(subject, now.toISOString()).run();
  return getAccount(db, subject);
}

export function increment(db, account, now, count = 1) {
  const { cycle } = usageCycle(account.created_at, now);
  return db.prepare(`
    UPDATE accounts SET used = CASE WHEN cycle < ?1 THEN ?5 ELSE used + ?5 END, cycle = ?1
    WHERE subject = ?2 AND cycle <= ?1
      AND (CASE WHEN cycle < ?1 THEN 0 ELSE used END) + ?5 <= CASE plan WHEN 'Pro' THEN ?3 ELSE ?4 END
    RETURNING *
  `).bind(cycle, account.subject, limits.Pro, limits.Free, count).first();
}

export function refund(db, { subject, cycle }, count) {
  return db.prepare("UPDATE accounts SET used = MAX(0, used - ?) WHERE subject = ? AND cycle = ?")
    .bind(count, subject, cycle).run();
}
