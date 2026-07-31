import { handleOptions, getUserFromToken, SUPABASE_URL, writeHdrs } from './_lib.js';

const TOOL = 'meeting'; // ← only line that changes per tool project

export default async function handler(req, res) {
  if (handleOptions(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ success: false });

  const { token, rating, comment } = req.body || {};
  if (!['up', 'down'].includes(rating)) {
    return res.status(400).json({ success: false, message: 'Invalid rating.' });
  }

  try {
    const user = await getUserFromToken(token);
    if (!user) return res.status(401).json({ success: false, message: 'Session expired.' });

    await fetch(`${SUPABASE_URL}/rest/v1/feedback`, {
      method: 'POST',
      headers: { ...writeHdrs(), Prefer: 'return=minimal' },
      body: JSON.stringify({
        user_id: user.id,
        tool: TOOL,
        rating,
        comment: comment ? String(comment).slice(0, 1000) : null,
      }),
    });
    return res.status(200).json({ success: true });
  } catch (err) {
    console.error('feedback error:', err);
    return res.status(500).json({ success: false });
  }
}
