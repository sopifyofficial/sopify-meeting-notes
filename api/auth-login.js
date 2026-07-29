import { handleOptions, SUPABASE_URL, getHdrs, verifyPassword, createSession } from './_lib.js';

export default async function handler(req, res) {
  if (handleOptions(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ success: false, message: 'Method not allowed.' });

  const { email, password } = req.body || {};
  const cleanEmail = (email || '').trim().toLowerCase();
  if (!cleanEmail || !password) return res.status(200).json({ success: false, message: 'Email and password are required.' });

  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/users?email=eq.${encodeURIComponent(cleanEmail)}&select=*`, { headers: getHdrs() });
    const rows = await r.json();
    if (!rows?.length) return res.status(200).json({ success: false, message: 'Invalid email or password.' });

    const user = rows[0];
    if (!verifyPassword(password, user.password_hash, user.password_salt)) {
      return res.status(200).json({ success: false, message: 'Invalid email or password.' });
    }

    const token = await createSession(user.id);
    return res.status(200).json({ success: true, token, user: { id: user.id, email: user.email, username: user.username } });
  } catch (err) {
    console.error('auth-login error:', err);
    return res.status(500).json({ success: false, message: 'Service unavailable. Please try again.' });
  }
}
