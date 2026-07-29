import { handleOptions, getUserFromToken, SUPABASE_URL, getHdrs, writeHdrs, getOrCreateToolAccess } from './_lib.js';

const TOOL = 'meeting'; // ← only line that changes per tool project
const TOOL_PRODUCT_ID = 'REPLACE_WITH_MEETING_GUMROAD_PRODUCT_ID'; // TODO: paste the real product ID from your new Gumroad Meeting Notes listing

export default async function handler(req, res) {
  if (handleOptions(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ success: false, message: 'Method not allowed.' });

  const { token, licenseKey } = req.body || {};
  if (!licenseKey?.trim()) return res.status(200).json({ success: false, message: 'License key is required.' });

  try {
    const user = await getUserFromToken(token);
    if (!user) return res.status(200).json({ success: false, message: 'Session expired. Please log in again.' });

    const access = await getOrCreateToolAccess(user.id, TOOL);
    if (access.license_key) {
      return res.status(200).json({ success: false, message: 'This tool is already activated on your account.' });
    }

    const params = new URLSearchParams();
    params.append('product_id', TOOL_PRODUCT_ID);
    params.append('license_key', licenseKey.trim());
    params.append('increment_uses_count', 'true');
    const gr = await fetch('https://api.gumroad.com/v2/licenses/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });
    const gd = await gr.json();
    if (!gd.success) {
      return res.status(200).json({ success: false, message: 'Invalid license key. Please check and try again.' });
    }

    await fetch(`${SUPABASE_URL}/rest/v1/tool_access?id=eq.${access.id}`, {
      method: 'PATCH',
      headers: writeHdrs(),
      body: JSON.stringify({ license_key: licenseKey.trim() }),
    });

    return res.status(200).json({ success: true, message: 'Tool activated!' });
  } catch (err) {
    console.error('tool-activate error:', err);
    return res.status(500).json({ success: false, message: 'Service unavailable. Please try again.' });
  }
}
