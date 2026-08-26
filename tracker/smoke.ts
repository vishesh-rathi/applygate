/**
 * Smoke test: starts the tracker MCP server over HTTP and exercises the full
 * application lifecycle through a real MCP client, asserting that the
 * duplicate rule, state machine, and read-back verification are enforced.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startTrackerServer } from './server.js';

const DB_PATH = './data/smoke.db';

interface CallResult {
  isError: boolean;
  text: string;
  data: unknown;
}

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<CallResult> {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as Array<{ type: string; text?: string }>;
  const text = content?.[0]?.text ?? '';
  let data: unknown = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { isError: Boolean(result.isError), text, data };
}

async function main(): Promise<void> {
  for (const suffix of ['', '-wal', '-shm']) {
    fs.rmSync(DB_PATH + suffix, { force: true });
  }

  const server = await startTrackerServer({ dbPath: DB_PATH, port: 8950 });
  const transport = new StreamableHTTPClientTransport(new URL(server.url));
  const client = new Client({ name: 'applygate-tracker-smoke', version: '0.1.0' });
  await client.connect(transport);
  console.log('connected to', server.url);

  const tools = await client.listTools();
  const toolNames = tools.tools.map((t) => t.name).sort();
  console.log('tools:', toolNames.join(', '));
  assert.equal(tools.tools.length, 8);

  const hash = 'smoke-' + Date.now().toString(16);
  const evaluation = {
    jd_hash: hash,
    job_url: 'https://www.jobs.ac.uk/job/DSQ449/conference-and-events-manager',
    title: 'Conference and Events Manager',
    employer: 'St Edmund Hall, University of Oxford',
    real_apply_email: 'recruitment@seh.ox.ac.uk',
    fit: 'bad' as const,
    justification: 'Strong events coordination evidence, but missing budget ownership.',
    skills_matched: ['event coordination', 'stakeholder communication'],
    skills_missing: ['budget management', 'catering procurement'],
  };

  // 1. fresh hash is not a duplicate
  let r = await call(client, 'tracker_check_duplicate', { jd_hash: hash });
  assert.equal(r.isError, false);
  assert.deepEqual(r.data, { duplicate: false });
  console.log('✔ fresh jd_hash reports no duplicate');

  // 2. record evaluation
  r = await call(client, 'tracker_record_evaluation', evaluation);
  assert.equal(r.isError, false);
  assert.equal((r.data as { state: string }).state, 'evaluated');
  console.log('✔ evaluation recorded (state: evaluated)');

  // 3. duplicate is refused
  r = await call(client, 'tracker_record_evaluation', evaluation);
  assert.equal(r.isError, true);
  assert.match(r.text, /DUPLICATE/);
  console.log('✔ duplicate jd_hash refused:', r.text.slice(0, 60) + '…');

  // 4. out-of-order transition is refused (sent before approval)
  r = await call(client, 'tracker_record_sent', { jd_hash: hash, gmail_message_id: 'msg-123' });
  assert.equal(r.isError, true);
  assert.match(r.text, /Illegal state transition/);
  console.log('✔ out-of-order transition refused');

  // 5. packet → approval → sent
  r = await call(client, 'tracker_record_packet', { jd_hash: hash, packet_summary: 'packet.pdf: cover letter + CV' });
  assert.equal((r.data as { state: string }).state, 'packet_built');
  r = await call(client, 'tracker_record_send_approval', { jd_hash: hash, demo_recipient: 'demo.applygate@gmail.com' });
  assert.equal((r.data as { state: string }).state, 'send_approved');
  r = await call(client, 'tracker_record_sent', { jd_hash: hash, gmail_message_id: 'msg-123' });
  assert.equal((r.data as { state: string }).state, 'sent');
  console.log('✔ packet_built → send_approved → sent');

  // 6. applied refused with wrong verified id
  r = await call(client, 'tracker_mark_applied', { jd_hash: hash, verified_gmail_message_id: 'msg-999' });
  assert.equal(r.isError, true);
  assert.match(r.text, /verification failed/i);
  console.log('✔ applied refused when read-back id mismatches');

  // 7. applied succeeds with matching verified id
  r = await call(client, 'tracker_mark_applied', { jd_hash: hash, verified_gmail_message_id: 'msg-123' });
  assert.equal(r.isError, false);
  assert.equal((r.data as { state: string }).state, 'applied');
  console.log('✔ marked applied after verified read-back');

  // 8. get + list
  r = await call(client, 'tracker_get_application', { jd_hash: hash });
  const app = r.data as { state: string; history: unknown[]; real_apply_email: string };
  assert.equal(app.state, 'applied');
  assert.equal(app.history.length, 5);
  assert.equal(app.real_apply_email, 'recruitment@seh.ox.ac.uk');
  r = await call(client, 'tracker_list_applications', {});
  assert.equal((r.data as unknown[]).length, 1);
  console.log('✔ get + list consistent, history has 5 steps');

  await client.close();
  await server.close();
  for (const suffix of ['', '-wal', '-shm']) {
    fs.rmSync(DB_PATH + suffix, { force: true });
  }
  console.log('\nAll tracker smoke tests passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
