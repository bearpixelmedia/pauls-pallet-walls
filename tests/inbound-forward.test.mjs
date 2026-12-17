import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { Resend } from 'resend';
import { handleInbound } from '../src/lib/inbound-forward.mjs';

const env = {
  CW_INBOUND_RESEND_API_KEY: 're_offline_test',
  CW_INBOUND_WEBHOOK_SECRET: 'whsec_' + Buffer.alloc(32, 29).toString('base64'),
  CW_INBOUND_START_AT: '2025-01-01T00:00:00Z',
  LEAD_FROM_EMAIL: 'Crafted Walls <quotes@craftedwalls.com>',
};
const id = '56761188-7520-42d8-8898-ff6fc54ce618';
const actual = new Resend('re_offline_test');
const now = Date.now();
const email = (overrides = {}) => ({
  type: 'email.received', data: { email_id: id, created_at: new Date(now - 5000).toISOString(),
    to: ['paul@craftedwalls.com'], cc: [], bcc: [], received_for: [], ...overrides },
});
function request(event, valid = true, eventID = 'msg_test') {
  const payload = JSON.stringify(event);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', Buffer.from(env.CW_INBOUND_WEBHOOK_SECRET.slice(6), 'base64'))
    .update(eventID + '.' + timestamp + '.' + payload).digest('base64');
  return new Request('http://localhost/api/resend/inbound', {method:'POST', body:payload,
    headers:{ 'svix-id':eventID, 'svix-timestamp':timestamp, 'svix-signature':'v1,'+(valid ? signature : 'wrong') }});
}
const result = (req, sends, config = env) => handleInbound(req, {env:config, now:() => now, makeClient:() => ({
  webhooks:actual.webhooks, emails:{receiving:{forward:async (mail, opts) => {
    sends.push({mail,opts}); return {data:{id:'fake-outbound'},error:null};
  }}},
})});
test('missing config disables, bad signature rejects', async () => {
  const sends=[];
  assert.equal((await result(request(email()),sends,{})).status,503);
  assert.equal((await result(request(email(),false),sends)).status,401);
  assert.deepEqual(sends,[]);
});
test('off-target, multi-recipient, CC-only, BCC-only and relay mismatch do not fetch mail', async () => {
  const sends=[];
  for (const overrides of [
    {to:['hello@craftedwalls.com']}, {to:['paul@craftedwalls.com','hello@craftedwalls.com']},
    {to:['hello@craftedwalls.com'],cc:['paul@craftedwalls.com']},
    {to:['hello@craftedwalls.com'],bcc:['paul@craftedwalls.com']},
    {received_for:['hello@craftedwalls.com']},{cc:['hello@craftedwalls.com']},
  ]) assert.equal((await (await result(request(email(overrides)),sends)).json()).status,'ignored');
  assert.deepEqual(sends,[]);
});
test('valid mail uses exact endpoint and stable idempotency key even for a new delivery ID', async () => {
  const sends=[]; const event=email();
  for (const evtId of ['msg_first','msg_retry']) assert.equal((await (await result(request(event,true,evtId),sends)).json()).status,'forwarded');
  assert.equal(sends[0].opts.idempotencyKey,sends[1].opts.idempotencyKey);
  assert.equal(sends[0].mail.to,'leads@bearpixelmedia.com');
  assert.equal(sends[0].mail.from,env.LEAD_FROM_EMAIL);
  assert.equal(sends[0].mail.emailId,id);
  assert.equal(sends[0].mail.passthrough,false);
});
test('valid freshly signed late replay cannot get through after idempotency TTL', async () => {
  const sends=[];
  for (const hours of [20,25,70]) {
    const event=email({created_at:new Date(now - hours * 3600000).toISOString()});
    assert.equal((await (await result(request(event),sends)).json()).status,'ignored');
  }
  assert.deepEqual(sends,[]);
});
test('events before activation remain disabled', async () => {
  const sends=[];
  assert.equal((await (await result(request(email()),sends,{...env,CW_INBOUND_START_AT:new Date(now).toISOString()})).json()).status,'ignored');
  assert.deepEqual(sends,[]);
});

test('real SDK wraps original MIME bytes with attachments and limits outbound to Leads', async (t) => {
  const raw = 'From: qa@example.test\r\nTo: paul@craftedwalls.com\r\nContent-Type: multipart/mixed; boundary=z\r\n\r\n--z\r\nContent-Type: text/plain\r\n\r\nStudio test\r\n--z\r\nContent-Type: text/plain\r\nContent-Disposition: attachment; filename="check.txt"\r\n\r\ncheck\r\n--z--\r\n';
  let outbound;
  t.mock.method(globalThis, 'fetch', async (u, opts = {}) => {
    const url = new URL(String(u));
    if (url.hostname === 'api.resend.com' && url.pathname === '/emails/receiving/' + id) return Response.json({ subject:'Studio test',raw:{download_url:'https://download.example.test/msg.eml'} });
    if (url.href === 'https://download.example.test/msg.eml') return new Response(raw);
    if (url.hostname === 'api.resend.com' && url.pathname === '/emails' && opts.method === 'POST') {
      outbound = { body:JSON.parse(opts.body), key:new Headers(opts.headers).get('Idempotency-Key') };
      return Response.json({id:'offline-only'});
    }
    throw Error('Unrecognized test fetch');
  });
  assert.equal((await (await handleInbound(request(email()),{env,makeClient:(key)=>new Resend(key),now:()=>now})).json()).status,'forwarded');
  assert.equal(outbound.body.to,'leads@bearpixelmedia.com');
  assert.equal(outbound.body.attachments[0].filename,'forwarded_message.eml');
  assert.equal(Buffer.from(outbound.body.attachments[0].content,'base64').toString(),raw);
  assert.equal(outbound.key,'crafted-walls-inbound/'+id);
});
