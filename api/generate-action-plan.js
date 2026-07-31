import { SUPABASE_URL, writeHdrs, getUserFromToken, getOrCreateToolAccess } from './_lib.js';

const TOOL = 'meeting';
const FREE_USES_MAX = 20;

// Fire-and-forget — never let a lead-capture hiccup block or fail the actual generation.
function captureLead(email, tool) {
  fetch(`${SUPABASE_URL}/rest/v1/leads`, {
    method: 'POST',
    headers: { ...writeHdrs(), Prefer: 'return=minimal' },
    body: JSON.stringify({ email: email.trim().toLowerCase(), tool }),
  }).catch(err => console.error('captureLead error:', err));
}

async function deductCredit(access) {
  const usingCredit = access.credits > 0;
  const update = usingCredit
    ? { credits: access.credits - 1, total_used: (access.total_used || 0) + 1 }
    : { free_uses_used: access.free_uses_used + 1, total_used: (access.total_used || 0) + 1 };

  await fetch(`${SUPABASE_URL}/rest/v1/tool_access?id=eq.${access.id}`, {
    method: 'PATCH', headers: writeHdrs(), body: JSON.stringify(update),
  });

  return {
    creditsRemaining: usingCredit ? access.credits - 1 : access.credits,
    freeUsesLeft: usingCredit ? Math.max(0, FREE_USES_MAX - access.free_uses_used) : Math.max(0, FREE_USES_MAX - (access.free_uses_used + 1)),
    refund: async () => {
      const revert = usingCredit
        ? { credits: access.credits }
        : { free_uses_used: access.free_uses_used };
      await fetch(`${SUPABASE_URL}/rest/v1/tool_access?id=eq.${access.id}`, {
        method: 'PATCH', headers: writeHdrs(), body: JSON.stringify(revert),
      }).catch(err => console.error('refund error:', err));
    },
  };
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });

  const { token, notes, context, email } = req.body || {};
  if (!notes || !email) {
    return res.status(400).json({ error: 'Missing required fields.' });
  }
  if (notes.length > 20000 || (context && context.length > 5000)) {
    return res.status(400).json({ error: 'Input is too long. Please shorten your notes.' });
  }

  // ── Auth + credit gate. This is the actual paywall — everything else is UI convenience. ──
  const user = await getUserFromToken(token);
  if (!user) return res.status(401).json({ error: 'Session expired. Please log in again.' });

  const access = await getOrCreateToolAccess(user.id, TOOL);
  if (!access.license_key) {
    return res.status(403).json({ error: 'Activate your license key to use this tool.', notActivated: true });
  }
  if (access.banned) {
    const msg = access.banned_until
      ? `Account suspended until ${new Date(access.banned_until).toLocaleDateString()}.`
      : 'This account has been suspended.';
    return res.status(403).json({ error: msg });
  }
  if (access.credits <= 0 && access.free_uses_used >= FREE_USES_MAX) {
    return res.status(402).json({ error: 'No credits or free uses remaining. Please top up.', outOfCredits: true });
  }

  captureLead(email, 'meeting');

  const deduction = await deductCredit(access);

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) { await deduction.refund(); return res.status(500).json({ error: 'Server configuration error.' }); }

  const systemPrompt = `You are an expert at turning raw, messy meeting notes or transcripts into a clear action plan for small business teams. Given meeting notes, respond using EXACTLY these section delimiters:

===SUMMARY===
3-4 sentences summarizing what was discussed and the overall outcome of the meeting.

===DECISIONS===
Bullet list (one per line, starting with "- ") of the key decisions that were made during this meeting. If none were made, say so.

===ACTION_ITEMS===
Numbered list (1. 2. 3. ...). Each item formatted as: "Owner — Task (Due: date if mentioned, otherwise 'not specified')". Infer the owner from context where possible; if truly unclear, write "Unassigned".

===OPEN_QUESTIONS===
Bullet list (one per line, starting with "- ") of unresolved questions, blockers, or things that need follow-up before the next meeting. If none, say "No open questions."`;

  const userMessage = `Meeting notes / transcript:
${notes}

${context ? `Additional context (meeting type, attendees, project name, etc.):\n${context}\n\n` : ''}Turn this into a clear summary and action plan the team can act on immediately.`;

  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 4096,
        system: systemPrompt,
        messages: [{ role: 'user', content: userMessage }],
      }),
    });

    if (!response.ok) {
      const errBody = await response.text();
      console.error('Anthropic API error:', response.status, errBody);
      await deduction.refund();
      return res.status(502).json({ error: 'AI service error. Your credit was not charged — please try again.' });
    }

    const data = await response.json();
    const resultText = data.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
    return res.status(200).json({ result: resultText, creditsRemaining: deduction.creditsRemaining, freeUsesLeft: deduction.freeUsesLeft });

  } catch (err) {
    console.error('generate-action-plan error:', err);
    await deduction.refund();
    return res.status(500).json({ error: 'Internal server error. Your credit was not charged — please try again.' });
  }
}
