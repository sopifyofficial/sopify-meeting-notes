import { handleOptions, getUserFromToken, getOrCreateToolAccess } from './_lib.js';

const TOOL = 'meeting'; // ← only line that changes per tool project
const FREE_USES_MAX = 20;

export default async function handler(req, res) {
  if (handleOptions(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ success: false, message: 'Method not allowed.' });

  const { token } = req.body || {};
  try {
    const user = await getUserFromToken(token);
    if (!user) return res.status(200).json({ success: false, message: 'Session expired. Please log in again.' });

    const access = await getOrCreateToolAccess(user.id, TOOL);

    if (!access.license_key) {
      return res.status(200).json({ success: false, notActivated: true, message: 'Activate your license key to use this tool.' });
    }

    if (access.banned) {
      if (access.banned_until && new Date(access.banned_until) > new Date()) {
        return res.status(200).json({ success: false, message: `Account suspended until ${new Date(access.banned_until).toLocaleDateString()}.` });
      }
      if (!access.banned_until) {
        return res.status(200).json({ success: false, message: 'This account has been suspended. Contact support.' });
      }
    }

    return res.status(200).json({
      success: true,
      credits: access.credits,
      freeUsesLeft: Math.max(0, FREE_USES_MAX - access.free_uses_used),
      totalUsed: access.total_used,
      activated: !!access.license_key,
    });
  } catch (err) {
    console.error('credits-check error:', err);
    return res.status(500).json({ success: false, message: 'Service unavailable.' });
  }
}
