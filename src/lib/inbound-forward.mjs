const SOURCE = 'paul@craftedwalls.com';
const DESTINATION = 'leads@bearpixelmedia.com';
const MAX_EVENT_BYTES = 64 * 1024;
const MAX_EVENT_AGE_MS = 20 * 60 * 60 * 1000;
const MAX_FUTURE_MS = 5 * 60 * 1000;
const EMAIL_ID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const fixedSender = /^[a-z\d.!#$%&'*+/=?^_`{|}~-]+@(?:[a-z\d-]+\.)*craftedwalls\.com$/i;
const json = (status, code) => Response.json({ status: code }, { status });

export async function handleInbound(request, { env, makeClient, now = Date.now }) {
  const key = env.CW_INBOUND_RESEND_API_KEY?.trim();
  const secret = env.CW_INBOUND_WEBHOOK_SECRET?.trim();
  const cutoff = env.CW_INBOUND_START_AT?.trim() || '';
  const startAt = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(cutoff) ? Date.parse(cutoff) : NaN;
  const from = env.LEAD_FROM_EMAIL?.trim();
  const mailbox = from?.match(/^[^<>\r\n]+ <([^<>]+)>$/)?.[1] || from;
  if (!key || !secret || !Number.isFinite(startAt) || !from || !mailbox || !fixedSender.test(mailbox)) return json(503, 'disabled');
  const id = request.headers.get('svix-id');
  const timestamp = request.headers.get('svix-timestamp');
  const signature = request.headers.get('svix-signature');
  if (!id || !timestamp || !signature) return json(401, 'invalid_signature');
  if (Number(request.headers.get('content-length')) > MAX_EVENT_BYTES) return json(413, 'payload_too_large');

  let payload = '';
  try {
    const reader = request.body?.getReader();
    if (!reader) return json(400, 'invalid_payload');
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_EVENT_BYTES) {
        await reader.cancel();
        return json(413, 'payload_too_large');
      }
      payload += decoder.decode(value, { stream: true });
    }
    payload += decoder.decode();
  } catch { return json(400, 'invalid_payload'); }

  const resend = makeClient(key);
  let event;
  try {
    event = resend.webhooks.verify({ payload, headers: { id, timestamp, signature }, webhookSecret: secret });
  } catch { return json(401, 'invalid_signature'); }
  if (event.type !== 'email.received') return json(200, 'ignored');
  const incoming = event.data;
  const recipients = incoming?.to;
  // A relay header is not an authoritative recipient. Do not fetch bodies for
  // mixed, ambiguous, or off-target recipient lists.
  if (!Array.isArray(recipients) || recipients.length !== 1 || typeof recipients[0] !== 'string' ||
      recipients[0].trim().toLowerCase() !== SOURCE ||
      [incoming.cc, incoming.bcc, incoming.received_for].some((list) =>
        list != null && (!Array.isArray(list) || list.some((address) =>
          typeof address !== 'string' || address.trim().toLowerCase() !== SOURCE)))) return json(200, 'ignored');
  const receivedAt = Date.parse(incoming.created_at);
  const current = now();
  if (!Number.isFinite(receivedAt) || receivedAt > current + MAX_FUTURE_MS ||
      typeof incoming.email_id !== 'string' || !EMAIL_ID.test(incoming.email_id)) return json(400, 'invalid_event');
  if (receivedAt < startAt || current - receivedAt >= MAX_EVENT_AGE_MS) return json(200, 'ignored');
  // Expire the original signed event before provider send idempotency can lapse.
  try {
    const forwarded = await resend.emails.receiving.forward({
      emailId: incoming.email_id,
      from,
      to: DESTINATION,
      passthrough: false,
      text: 'Forwarded from paul@craftedwalls.com. The original message and attachments are inside the attached email.',
    }, {
      idempotencyKey: 'crafted-walls-inbound/' + incoming.email_id.toLowerCase(),
      signal: AbortSignal.timeout(20000),
    });
    return forwarded.error || !forwarded.data?.id ? json(502, 'forward_failed') : json(200, 'forwarded');
  } catch { return json(502, 'forward_failed'); }
}
