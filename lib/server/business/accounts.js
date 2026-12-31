/*
 * Athlevo Business workspace — every account that registered, read from the sign-in service.
 *
 * profiles gets its row only when a person opens the app for the first time after registering. Someone who
 * registered and stopped there has an account and no profile, so profiles alone would miss them.
 * Read only, with the service role. Nothing here decides who paid.
 */
const PER_PAGE = 1000, MAX_PAGES = 50, KEEP_MS = 60000;

export function makeAccountReader(config, { fetcher = (...a) => fetch(...a), clock = Date.now } = {}) {
  let kept = null;
  return async function accounts() {
    if (kept && clock() - kept.at < KEEP_MS) return kept.rows;
    const { url, key } = config();
    if (!url || !key) throw new Error("accounts not configured");
    const rows = [];
    for (let page = 1; ; page++) {
      if (page > MAX_PAGES) throw new Error("too many accounts");
      const r = await fetcher(`${url}/auth/v1/admin/users?page=${page}&per_page=${PER_PAGE}`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
      if (!r.ok) throw new Error("accounts " + r.status);
      const body = await r.json(), users = Array.isArray(body) ? body : body && body.users;
      if (!Array.isArray(users)) throw new Error("accounts unreadable");
      for (const u of users) if (u && u.id && !u.is_anonymous) rows.push({ id: String(u.id), email: u.email || null, name: (u.user_metadata && (u.user_metadata.full_name || u.user_metadata.name)) || null, created_at: u.created_at || null, confirmed: Boolean(u.email_confirmed_at || u.confirmed_at) });
      if (users.length < PER_PAGE) break;
    }
    kept = { at: clock(), rows };
    return rows;
  };
}

/**
 * Athlete profiles with the accounts that have no profile yet. The day someone registered is the day their
 * account was made, not the day the profile followed.
 * @param accounts rows from makeAccountReader, or null when they could not be read
 */
export function joinAccounts(profiles, accounts) {
  const byId = new Map((accounts || []).map(a => [a.id, a])), known = new Set(profiles.map(p => String(p.id)));
  const out = profiles.filter(p => (p.role || "athlete") === "athlete").map(p => {
    const a = byId.get(String(p.id));
    return { id: String(p.id), name: p.full_name || (a && a.name) || null, email: p.email || (a && a.email) || null, registered_at: (a && a.created_at) || p.created_at || null, profile: true, confirmed: a ? a.confirmed : null };
  });
  for (const a of accounts || []) if (!known.has(a.id)) out.push({ id: a.id, name: a.name, email: a.email, registered_at: a.created_at, profile: false, confirmed: a.confirmed });
  return out;
}
