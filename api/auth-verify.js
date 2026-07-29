import { handleOptions, getUserFromToken, getOrCreateToolAccess } from './_lib.js';

const TOOL = 'meeting'; // ← only line that changes per tool project

export default async function handler(req, res) {
  if (handleOptions(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ success: false, message: 'Method not allowed.' });

  const { token } = req.body || {};
  try {
    const user = await getUserFromToken(token);
    if (!user) return res.status(200).json({ success: false, message: 'Session expired. Please log in again.' });

    const access = await getOrCreateToolAccess(user.id, TOOL);
    return res.status(200).json({
      success: true,
      user,
      access: {
        activated: !!access.license_key,
        credits: access.credits,
        freeUsesUsed: access.free_uses_used,
        banned: access.banned,
        bannedUntil: access.banned_until,
      },
    });
  } catch (err) {
    console.error('auth-verify error:', err);
    return res.status(500).json({ success: false, message: 'Service unavailable.' });
  }
}
