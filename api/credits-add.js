import { handleOptions, getUserFromToken, getOrCreateToolAccess, SUPABASE_URL, getHdrs, writeHdrs } from './_lib.js';

const TOOL = 'meeting'; // ← only line that changes per tool project

const PACKS = [
  { id: 'H3DbE1ShPlqiI48b5rf5Ow==', credits: 100, name: 'Starter Pack' },
  { id: 'h1V6qz0Uk4cB7CpUfuIY8w==', credits: 400, name: 'Pro Pack' },
  { id: '17m8xeqnbOUNJD4JyQqDzw==', credits: 1500, name: 'Agency Pack' },
  { id: 'dTPv9eAG2ta2MDinK0hv-A==', credits: 500, name: 'Monthly Refill' },
];

export default async function handler(req, res) {
  if (handleOptions(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ success: false, message: 'Method not allowed.' });

  const { token, packKey, promoCode } = req.body || {};
  try {
    const user = await getUserFromToken(token);
    if (!user) return res.status(200).json({ success: false, message: 'Session expired. Please log in again.' });

    const access = await getOrCreateToolAccess(user.id, TOOL);
    let creditsToAdd = 0;
    let packName = '';

    // ── Promo code path — one redemption per (user, tool, code) ──
    if (promoCode) {
      const code = promoCode.trim().toUpperCase();
      const pr = await fetch(`${SUPABASE_URL}/rest/v1/promo_codes?code=eq.${encodeURIComponent(code)}&select=*`, { headers: getHdrs() });
      const promos = await pr.json();
      if (!promos?.length || !promos[0].active) {
        return res.status(200).json({ success: false, message: 'Invalid or expired promo code.' });
      }
      const promo = promos[0];
      if (promo.uses >= promo.max_uses) {
        return res.status(200).json({ success: false, message: 'This promo code has reached its usage limit.' });
      }
      const usedCheck = await fetch(
        `${SUPABASE_URL}/rest/v1/promo_uses?user_id=eq.${encodeURIComponent(user.id)}&tool=eq.${TOOL}&promo_code=eq.${encodeURIComponent(code)}&select=id`,
        { headers: getHdrs() }
      );
      const usedRows = await usedCheck.json();
      if (usedRows?.length > 0) {
        return res.status(200).json({ success: false, message: 'You have already used this promo code on this tool.' });
      }
      creditsToAdd = promo.credits;
      packName = `Promo: ${code}`;
      await fetch(`${SUPABASE_URL}/rest/v1/promo_codes?id=eq.${promo.id}`, {
        method: 'PATCH', headers: writeHdrs(), body: JSON.stringify({ uses: promo.uses + 1 }),
      });
      await fetch(`${SUPABASE_URL}/rest/v1/promo_uses`, {
        method: 'POST', headers: { ...writeHdrs(), Prefer: 'return=minimal' },
        body: JSON.stringify({ user_id: user.id, tool: TOOL, promo_code: code }),
      });
    }

    // ── Pack key path — burned GLOBALLY the moment it's redeemed, on ANY tool ──
    else if (packKey) {
      const pk = packKey.trim();

      const MONTHLY_COOLDOWN_DAYS = 27;

      const already = await fetch(
        `${SUPABASE_URL}/rest/v1/redeemed_packs?pack_key=eq.${encodeURIComponent(pk)}&select=tool,pack_name,redeemed_at&order=redeemed_at.desc&limit=1`,
        { headers: getHdrs() }
      );
      const alreadyRows = await already.json();
      const lastRedemption = alreadyRows?.[0];

      if (lastRedemption && lastRedemption.pack_name !== 'Monthly Refill') {
        return res.status(200).json({
          success: false,
          message: `This pack key has already been used (on ${lastRedemption.tool === TOOL ? 'this tool' : 'another SOPify tool'}). Each pack can only be redeemed once.`,
        });
      }

      if (lastRedemption && lastRedemption.pack_name === 'Monthly Refill') {
        if (lastRedemption.tool !== TOOL) {
          return res.status(200).json({
            success: false,
            message: 'This subscription is already tied to another SOPify tool. Cancel and resubscribe to switch tools.',
          });
        }
        const daysSince = (Date.now() - new Date(lastRedemption.redeemed_at).getTime()) / 86400000;
        if (daysSince < MONTHLY_COOLDOWN_DAYS) {
          const nextDate = new Date(new Date(lastRedemption.redeemed_at).getTime() + MONTHLY_COOLDOWN_DAYS * 86400000);
          return res.status(200).json({
            success: false,
            message: `This month's refill has already been redeemed. Next refill available ${nextDate.toLocaleDateString()}.`,
          });
        }
      }

      let matched = false;
      for (const pack of PACKS) {
        const params = new URLSearchParams();
        params.append('product_id', pack.id);
        params.append('license_key', pk);
        params.append('increment_uses_count', 'true');
        const gr = await fetch('https://api.gumroad.com/v2/licenses/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: params.toString(),
        });
        const gd = await gr.json();
        if (gd.success) {
          if (pack.name === 'Monthly Refill') {
            const p = gd.purchase || {};
            if (p.subscription_cancelled_at || p.subscription_failed_at) {
              return res.status(200).json({ success: false, message: 'Your monthly refill subscription has ended.' });
            }
          }
          creditsToAdd = pack.credits;
          packName = pack.name;
          matched = true;
          break;
        }
      }
      if (!matched) return res.status(200).json({ success: false, message: 'Invalid pack key. Please check and try again.' });

      // Record this redemption. One-time packs: this row burns the key forever (checked above).
      // Monthly Refill: this row starts the next cooldown window (checked above).
      // The unique index on (pack_key) for non-Monthly packs is what actually closes the race —
      // but only if we check whether this insert won the race before crediting anything.
      const redeemRes = await fetch(`${SUPABASE_URL}/rest/v1/redeemed_packs`, {
        method: 'POST', headers: { ...writeHdrs(), Prefer: 'return=minimal' },
        body: JSON.stringify({ pack_key: pk, user_id: user.id, tool: TOOL, credits: creditsToAdd, pack_name: packName }),
      });
      if (!redeemRes.ok) {
        // Someone else redeemed this exact key in the milliseconds between our check and this insert.
        return res.status(200).json({ success: false, message: 'This pack key has already been used.' });
      }
    } else {
      return res.status(400).json({ success: false, message: 'Provide either a pack key or promo code.' });
    }

    await fetch(`${SUPABASE_URL}/rest/v1/tool_access?id=eq.${access.id}`, {
      method: 'PATCH', headers: writeHdrs(),
      body: JSON.stringify({ credits: access.credits + creditsToAdd, total_purchased: access.total_purchased + creditsToAdd }),
    });

    return res.status(200).json({ success: true, creditsAdded: creditsToAdd, packName, creditsNow: access.credits + creditsToAdd });
  } catch (err) {
    console.error('credits-add error:', err);
    return res.status(500).json({ success: false, message: 'Service unavailable. Please try again.' });
  }
}
