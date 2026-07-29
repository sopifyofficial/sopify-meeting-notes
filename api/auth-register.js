import { handleOptions, SUPABASE_URL, getHdrs, writeHdrs, hashPassword, createSession, isValidEmail } from './_lib.js';

export default async function handler(req, res) {
  if (handleOptions(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ success: false, message: 'Method not allowed.' });

  const { email, username, password } = req.body || {};
  const cleanEmail = (email || '').trim().toLowerCase();
  const cleanUsername = (username || '').trim();

  if (!isValidEmail(cleanEmail)) return res.status(200).json({ success: false, message: 'Enter a valid email address.' });
  if (!cleanUsername) return res.status(200).json({ success: false, message: 'Username is required.' });
  if (!password || password.length < 8) return res.status(200).json({ success: false, message: 'Password must be at least 8 characters.' });

  try {
    const existing = await fetch(`${SUPABASE_URL}/rest/v1/users?email=eq.${encodeURIComponent(cleanEmail)}&select=id`, { headers: getHdrs() });
    const existingRows = await existing.json();
    if (existingRows?.length) {
      return res.status(200).json({ success: false, message: 'An account with this email already exists. Please log in instead.' });
    }

    const { hash, salt } = hashPassword(password);
    const created = await fetch(`${SUPABASE_URL}/rest/v1/users`, {
      method: 'POST',
      headers: { ...writeHdrs(), Prefer: 'return=representation' },
      body: JSON.stringify({ email: cleanEmail, username: cleanUsername, password_hash: hash, password_salt: salt }),
    });
    const createdRows = await created.json();
    const user = createdRows?.[0];
    if (!user) throw new Error('User creation failed.');

    const token = await createSession(user.id);
    return res.status(200).json({ success: true, token, user: { id: user.id, email: user.email, username: user.username } });
  } catch (err) {
    console.error('auth-register error:', err);
    return res.status(500).json({ success: false, message: 'Service unavailable. Please try again.' });
  }
}
