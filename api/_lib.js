// Shared helpers used by every /api/*.js file in this project.
// Plain Node crypto only — no npm dependencies, matches the rest of the project.
import crypto from 'crypto';

export const SUPABASE_URL = process.env.SUPABASE_URL;
export const SUPABASE_KEY = process.env.SUPABASE_SERVICE_KEY;

export const getHdrs = () => ({
  apikey: SUPABASE_KEY,
  Authorization: `Bearer ${SUPABASE_KEY}`,
});
export const writeHdrs = () => ({
  apikey: SUPABASE_KEY,
  Authorization: `Bearer ${SUPABASE_KEY}`,
  'Content-Type': 'application/json',
});

export function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
}

export function handleOptions(req, res) {
  setCors(res);
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return true;
  }
  return false;
}

// ─── Password hashing (scrypt, salted, never reversible) ───
export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash, salt };
}

export function verifyPassword(password, hash, salt) {
  const check = crypto.scryptSync(password, salt, 64).toString('hex');
  // constant-time compare
  const a = Buffer.from(check, 'hex');
  const b = Buffer.from(hash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// ─── Sessions ───
const SESSION_DAYS = 90;

export async function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  await fetch(`${SUPABASE_URL}/rest/v1/sessions`, {
    method: 'POST',
    headers: { ...writeHdrs(), Prefer: 'return=minimal' },
    body: JSON.stringify({ token, user_id: userId, expires_at: expiresAt }),
  });
  return token;
}

// Returns { id, email, username } or null
export async function getUserFromToken(token) {
  if (!token) return null;
  const r = await fetch(
    `${SUPABASE_URL}/rest/v1/sessions?token=eq.${encodeURIComponent(token)}&select=user_id,expires_at`,
    { headers: getHdrs() }
  );
  const rows = await r.json();
  if (!rows?.length) return null;
  const session = rows[0];
  if (new Date(session.expires_at) < new Date()) return null;

  const ur = await fetch(
    `${SUPABASE_URL}/rest/v1/users?id=eq.${encodeURIComponent(session.user_id)}&select=id,email,username`,
    { headers: getHdrs() }
  );
  const urows = await ur.json();
  if (!urows?.length) return null;
  return urows[0];
}

export function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || '');
}

// ─── Login brute-force lockout ───
const MAX_FAILED_ATTEMPTS = 8;
const LOCKOUT_MINUTES = 15;

// Returns { locked: boolean, minutesLeft?: number }
export async function checkLoginLock(email) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/auth_attempts?email=eq.${encodeURIComponent(email)}&select=*`, { headers: getHdrs() });
  const rows = await r.json();
  const row = rows?.[0];
  if (!row || !row.locked_until) return { locked: false };
  const lockedUntil = new Date(row.locked_until);
  if (lockedUntil <= new Date()) return { locked: false };
  const minutesLeft = Math.ceil((lockedUntil - new Date()) / 60000);
  return { locked: true, minutesLeft };
}

export async function recordFailedLogin(email) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/auth_attempts?email=eq.${encodeURIComponent(email)}&select=*`, { headers: getHdrs() });
  const rows = await r.json();
  const row = rows?.[0];
  const failedCount = (row?.failed_count || 0) + 1;
  const lockedUntil = failedCount >= MAX_FAILED_ATTEMPTS
    ? new Date(Date.now() + LOCKOUT_MINUTES * 60000).toISOString()
    : null;

  await fetch(`${SUPABASE_URL}/rest/v1/auth_attempts`, {
    method: 'POST',
    headers: { ...writeHdrs(), Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ email, failed_count: failedCount, locked_until: lockedUntil, updated_at: new Date().toISOString() }),
  }).catch(err => console.error('recordFailedLogin error:', err));
}

export async function clearLoginAttempts(email) {
  await fetch(`${SUPABASE_URL}/rest/v1/auth_attempts?email=eq.${encodeURIComponent(email)}`, {
    method: 'DELETE', headers: writeHdrs(),
  }).catch(err => console.error('clearLoginAttempts error:', err));
}

// ─── Tool access row (per user, per tool) ───
export async function getToolAccess(userId, tool) {
  const r = await fetch(
    `${SUPABASE_URL}/rest/v1/tool_access?user_id=eq.${encodeURIComponent(userId)}&tool=eq.${encodeURIComponent(tool)}&select=*`,
    { headers: getHdrs() }
  );
  const rows = await r.json();
  return rows?.[0] || null;
}

export async function createToolAccess(userId, tool) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/tool_access`, {
    method: 'POST',
    headers: { ...writeHdrs(), Prefer: 'return=representation' },
    body: JSON.stringify({ user_id: userId, tool }),
  });
  const rows = await r.json();
  return rows?.[0] || null;
}

export async function getOrCreateToolAccess(userId, tool) {
  const existing = await getToolAccess(userId, tool);
  if (existing) return existing;
  return createToolAccess(userId, tool);
}
