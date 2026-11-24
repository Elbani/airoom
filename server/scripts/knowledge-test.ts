/**
 * What a session used from its knowledge base, proven without a model.
 *
 *   npx tsx scripts/knowledge-test.ts
 *
 * What is on trial: that the list is read from the transcript alone, that a
 * session still being written is followed without being read again, that a
 * rewritten file is noticed, and that the two calls a click makes go only to
 * the room's own Cognivio connector. The stand-in server listens on
 * 127.0.0.1; nothing here leaves the machine.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(os.tmpdir(), 'airoom-knowledge-'));
process.env.HOME = dir;
process.env.USERPROFILE = dir;
const claudeJson = path.join(dir, 'claude.json');
process.env.AIROOM_CLAUDE_JSON = claudeJson;
process.env.AIROOM_CONNECTORS_FILE = path.join(dir, 'connectors.json');
const { knowledgeIn } = await import('../src/knowledge/scan');
const { connectionFor, readDoc, sendFeedback, sessionKnowledge } = await import('../src/knowledge/cognivio');
const { adoptedIn, ConnectorsService, knowledgeOn, setAdopted, setKnowledgeOn } = await import('../src/connectors');
const { LocalClaudeDataSource } = await import('../src/datasource/LocalClaudeDataSource');

let passed = 0;
const failures: Array<[string, Error]> = [];
function test(name: string, fn: () => void | Promise<void>) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed++;
    })
    .catch((e) => failures.push([name, e]));
}

// ---- a transcript, a record at a time ----------------------------------------

let n = 0;
const use = (name: string, input: Record<string, unknown>, id = `toolu_${++n}`) => ({
  id,
  line: JSON.stringify({ type: 'assistant', timestamp: `2026-01-01T00:00:${String(n).padStart(2, '0')}Z`, message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } }),
});
const result = (id: string, body: unknown, isError = false) =>
  JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, ...(isError ? { is_error: true } : {}), content: [{ type: 'text', text: typeof body === 'string' ? body : JSON.stringify(body, null, 2) }] }] } });
const say = (text: string) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const T = 'mcp__cognivio__';
const doc = (id: string, title: string, type = 'decision') => ({ id, title, type, content: 'x'.repeat(50) });

await test('each kind of call becomes one event, with the documents its answer named', () => {
  const prime = use(`${T}prime_context`, { query: 'make the workspace work on phones' });
  const search = use(`${T}search_memory`, { team_id: 't', query: 'drawer' });
  const read = use(`${T}get_memory`, { memory_id: 'd2' });
  const map = use(`${T}read_map`, { team_id: 't' });
  const write = use(`${T}write_memory`, { team_id: 't', title: 'How the workspace behaves on small screens', type: 'architecture', content: 'long' });
  const gone = use(`${T}delete_memory`, { memory_id: 'd9' });
  const events = knowledgeIn(
    [
      prime.line,
      result(prime.id, { query: 'q', index: [doc('m1', 'Project Map', 'map')], results: [doc('d1', 'Frontend workspace', 'architecture'), doc('d2', 'Theme is platform-wide')] }),
      search.line,
      result(search.id, { memories: [] }),
      read.line,
      result(read.id, doc('d2', 'Theme is platform-wide')),
      map.line,
      result(map.id, { map: doc('m1', 'Project Map', 'map'), docs: [] }),
      write.line,
      result(write.id, doc('d7', 'How the workspace behaves on small screens', 'architecture')),
      gone.line,
      result(gone.id, { ok: true }),
    ].join('\n'),
  );
  assert.deepEqual(
    events.map((e) => [e.kind, e.query ?? '', e.docs.map((d) => `${d.id}:${d.title}`).join(' | ')]),
    [
      ['primed', 'make the workspace work on phones', 'd1:Frontend workspace | d2:Theme is platform-wide'],
      ['searched', 'drawer', ''],
      ['read', '', 'd2:Theme is platform-wide'],
      ['read', '', 'm1:Project Map'],
      ['wrote', '', 'd7:How the workspace behaves on small screens'],
      ['removed', '', 'd9:A document'],
    ],
  );
  assert.equal(events[0].ts, '2026-01-01T00:00:01Z');
  assert.equal(events[0].docs[0].type, 'architecture');
  assert.ok(events.every((e) => !e.pending && !e.failed));
  assert.ok(!JSON.stringify(events).includes('xxxxx'), 'a document’s text is not kept, only what names it');
});

await test('other tools, other connectors and plain talk about Cognivio are not events', () => {
  const other = use('mcp__github__search_memory', { query: 'cognivio' });
  const bash = use('Bash', { command: 'curl https://cognivio.app' });
  const whoami = use(`${T}whoami`, {});
  const plugin = use('mcp__plugin_kb_team-cognivio__get_memory', { memory_id: 'd1' });
  const events = knowledgeIn([say('I will ask Cognivio.'), other.line, bash.line, whoami.line, plugin.line, result(plugin.id, doc('d1', 'From a plugin'))].join('\n'));
  assert.deepEqual(events.map((e) => e.docs[0].title), ['From a plugin']);
});

await test('a call with no answer yet is pending, and a failed one says so', () => {
  const write = use(`${T}write_memory`, { title: 'Half written', type: 'lesson' });
  const read = use(`${T}get_memory`, { memory_id: 'd404' });
  const events = knowledgeIn([write.line, read.line, result(read.id, 'Error: 404 Not Found', true)].join('\n'));
  assert.deepEqual(events[0], { id: write.id, ts: events[0].ts, kind: 'wrote', docs: [{ title: 'Half written', type: 'lesson' }], pending: true });
  assert.equal(events[1].failed, true);
  assert.equal(events[1].pending, undefined);
});

await test('an answer that is not JSON keeps what the call said', () => {
  const write = use(`${T}write_memory`, { title: 'Kept from the call', type: 'decision' });
  const prime = use(`${T}prime_context`, { query: 'q' });
  const events = knowledgeIn([write.line, result(write.id, 'Output too large, saved to a file'), prime.line, result(prime.id, '<persisted-output>'), '{ torn line'].join('\n'));
  assert.deepEqual(events[0].docs, [{ title: 'Kept from the call', type: 'decision' }]);
  assert.deepEqual(events[1].docs, []);
  assert.equal(events[1].query, 'q');
});

await test('a line that cannot matter is never parsed', () => {
  const realParse = JSON.parse;
  let parses = 0;
  JSON.parse = ((...a: Parameters<typeof JSON.parse>) => (parses++, realParse(...a))) as typeof JSON.parse;
  try {
    const big = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_other', content: 'A'.repeat(200_000) }] } });
    assert.deepEqual(knowledgeIn([big, big, say('nothing to see')].join('\n')), []);
    assert.equal(parses, 0);
  } finally {
    JSON.parse = realParse;
  }
});

// ---- following a file --------------------------------------------------------

const root = path.join(dir, 'projects');
const projectDir = path.join(root, '-tmp-proj');
mkdirSync(projectDir, { recursive: true });
const file = path.join(projectDir, 'sess-1.jsonl');
const head = JSON.stringify({ type: 'user', cwd: '/tmp/proj', sessionId: 'sess-1', timestamp: '2026-01-01T00:00:00Z', message: { role: 'user', content: 'do the thing' } });

await test('a session still being written is followed from where the last read stopped', async () => {
  const ds = new LocalClaudeDataSource(root);
  const prime = use(`${T}prime_context`, { query: 'first' });
  writeFileSync(file, [head, prime.line].join('\n') + '\n');
  assert.deepEqual((await ds.getKnowledge('sess-1')).map((e) => [e.kind, !!e.pending]), [['primed', true]]);
  // The answer arrives, then a write whose line is not finished yet.
  const write = use(`${T}write_memory`, { title: 'Later', type: 'lesson' });
  appendFileSync(file, result(prime.id, { results: [doc('d1', 'First doc')] }) + '\n' + write.line.slice(0, 40));
  let events = await ds.getKnowledge('sess-1');
  assert.deepEqual(events.map((e) => [e.kind, !!e.pending, e.docs.length]), [['primed', false, 1]], 'the half-written line waits');
  appendFileSync(file, write.line.slice(40) + '\n');
  events = await ds.getKnowledge('sess-1');
  assert.deepEqual(events.map((e) => e.kind), ['primed', 'wrote']);
  assert.deepEqual(await ds.getKnowledge('nobody'), []);
  await ds.close();
});

await test('a file rewritten in place is read again from the top', async () => {
  const ds = new LocalClaudeDataSource(root);
  const before = (await ds.getKnowledge('sess-1')).length;
  assert.equal(before, 2);
  // What /compact does: the same file, different content, and longer.
  const read = use(`${T}get_memory`, { memory_id: 'd5' });
  writeFileSync(file, [head, say('compacted '.repeat(400)), read.line, result(read.id, doc('d5', 'After the rewrite'))].join('\n') + '\n');
  const events = await ds.getKnowledge('sess-1');
  assert.deepEqual(events.map((e) => e.docs[0].title), ['After the rewrite']);
  await ds.close();
});

// ---- the two calls a click makes ---------------------------------------------

const KEY = 'ak_test_key';
const seen: Array<{ method: string; url: string; auth: string; body: string }> = [];
const server = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', () => {
    const url = req.url ?? '';
    seen.push({ method: req.method ?? '', url, auth: String(req.headers.authorization ?? ''), body: Buffer.concat(chunks).toString('utf8') });
    const json = (code: number, body: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${KEY}`) return json(401, { detail: 'Invalid API key' });
    if (url === '/api/v1/memories/d1' && req.method === 'GET')
      return json(200, { id: 'd1', title: 'Frontend workspace', type: 'architecture', status: 'active', content: '# Frontend workspace\n\nBody.', tags: ['frontend'], updatedAt: '2026-01-02T00:00:00Z', helpfulCount: 3, notHelpfulCount: 1, orgId: 'secret-org' });
    if (url === '/api/v1/memories/d1/feedback' && req.method === 'POST') return json(200, { ok: true });
    if (url === '/api/v1/memories/elsewhere') {
      res.writeHead(302, { Location: 'http://127.0.0.1:9/steal' });
      return res.end();
    }
    json(404, { detail: 'Not found' });
  });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const hosted = (key = KEY) => ({ cognivio: { type: 'http', url: `${origin}/mcp`, headers: { Authorization: `Bearer ${key}` } } });
function room(name: string, mcp?: Record<string, unknown>): string {
  const cwd = path.join(dir, name);
  mkdirSync(cwd, { recursive: true });
  if (mcp) writeFileSync(path.join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: mcp }));
  return cwd;
}
const setClaude = (j: unknown) => writeFileSync(claudeJson, JSON.stringify(j));
setClaude({});
const billing = room('billing-api', hosted());
const bare = room('no-connector', { github: { type: 'http', url: `${origin}/mcp`, headers: { Authorization: `Bearer ${KEY}` } } });

await test('the connection is the room’s own Cognivio connector, however it was added', () => {
  assert.deepEqual(connectionFor(billing), { name: 'cognivio', api: `${origin}/api/v1`, key: KEY });
  assert.equal(connectionFor(bare), null, 'another connector with a bearer key is not Cognivio');
  assert.equal(connectionFor(room('no-key', { cognivio: { type: 'http', url: `${origin}/mcp` } })), null);
  const stdio = room('stdio', { cognivio: { command: 'uvx', args: ['cognivio-mcp'], env: { KB_BASE_URL: origin, KB_API_KEY: KEY } } });
  assert.deepEqual(connectionFor(stdio), { name: 'cognivio', api: `${origin}/api/v1`, key: KEY });
  process.env.KNOWLEDGE_TEST_KEY = 'ak_from_env';
  const viaEnv = room('via-env', { 'team-cognivio': { url: `${origin}/kb/mcp/`, headers: { authorization: 'Bearer ${KNOWLEDGE_TEST_KEY}' } } });
  assert.deepEqual(connectionFor(viaEnv), { name: 'team-cognivio', api: `${origin}/kb/api/v1`, key: 'ak_from_env' });
  delete process.env.KNOWLEDGE_TEST_KEY;
  assert.equal(connectionFor(viaEnv), null, 'an unset variable is no key');
  // Added for this project only, which is where `claude mcp add` puts it.
  const local = room('local-scope');
  setClaude({ projects: { [local]: { mcpServers: hosted() } } });
  assert.ok(connectionFor(local));
  setClaude({ mcpServers: hosted(), projects: { [local]: { disabledMcpServers: ['cognivio'] } } });
  assert.equal(connectionFor(local), null, 'switched off for the project');
  setClaude({ projects: { [billing]: { disabledMcpjsonServers: ['cognivio'] } } });
  assert.equal(connectionFor(billing), null);
  setClaude({});
});

await test('everything is off until the room’s sheet is switched on', async () => {
  seen.length = 0;
  assert.equal(knowledgeOn(billing), false);
  let asked = 0;
  const source = { getKnowledge: async () => (asked++, [{ id: 't1', ts: null, kind: 'read' as const, docs: [{ id: 'd1', title: 'A doc' }] }]) };
  assert.deepEqual(await sessionKnowledge(source, 'sess-1', billing), { events: [], canOpen: false });
  assert.equal(asked, 0, 'no transcript is read while it is off');
  assert.deepEqual(await readDoc(billing, 'd1'), { error: 'The knowledge sheet is off for this room.' });
  assert.deepEqual(await sendFeedback(billing, 'd1', true), { ok: false, text: 'The knowledge sheet is off for this room.' });
  assert.equal(seen.length, 0, 'and nothing is fetched');

  assert.equal(setKnowledgeOn(billing, true), null);
  assert.equal(knowledgeOn(billing), true);
  assert.equal(knowledgeOn(bare), false, 'the switch is per room');
  const on = await sessionKnowledge(source, 'sess-1', billing);
  assert.equal(asked, 1);
  assert.deepEqual([on.events.length, on.canOpen], [1, true]);
});

await test('the switch and the room’s other connector choices do not overwrite each other', () => {
  assert.equal(setAdopted(billing, 'github', true), null);
  assert.equal(knowledgeOn(billing), true);
  assert.equal(setKnowledgeOn(billing, false), null);
  assert.deepEqual([...adoptedIn(billing)], ['github']);
  assert.equal(setKnowledgeOn(billing, true), null);
  assert.equal(setAdopted(billing, 'github', false), null);
  assert.equal(knowledgeOn(billing), true);
});

await test('only a knowledge base’s row carries the switch', async () => {
  const engine = {
    activeRuns: () => [],
    send: async () => {},
    interrupt: () => true,
    respondPermission: () => true,
    close: async () => {},
    mcpStatus: async () => [
      { name: 'cognivio', status: 'connected', scope: 'project' },
      { name: 'github', status: 'connected', scope: 'project' },
    ],
  };
  const rooms: Array<{ roomId: string; connectors: Array<{ name: string; knowledge?: boolean }> }> = [];
  const service = new ConnectorsService(engine as never, (r) => rooms.push(r));
  service.list(billing);
  for (let i = 0; i < 50 && !rooms.length; i++) await new Promise((r) => setTimeout(r, 10));
  const row = (name: string) => rooms[rooms.length - 1].connectors.find((c) => c.name === name)!;
  assert.equal(row('cognivio').knowledge, true);
  assert.equal('knowledge' in row('github'), false);
  setKnowledgeOn(billing, false);
  service.reannotate(billing);
  assert.equal(row('cognivio').knowledge, false);
  setKnowledgeOn(billing, true);
});

await test('a room with no Cognivio connector makes no request', async () => {
  setKnowledgeOn(bare, true);
  seen.length = 0;
  assert.match((await readDoc(bare, 'd1')).error ?? '', /no Cognivio connector/);
  assert.equal((await sendFeedback(bare, 'd1', true)).ok, false);
  assert.equal(seen.length, 0);
});

await test('opening a document asks once, with the room’s key, and returns what is shown', async () => {
  seen.length = 0;
  const r = await readDoc(billing, 'd1');
  assert.deepEqual(seen.map((s) => `${s.method} ${s.url} ${s.auth}`), [`GET /api/v1/memories/d1 Bearer ${KEY}`]);
  assert.deepEqual(r.doc, {
    id: 'd1',
    title: 'Frontend workspace',
    type: 'architecture',
    status: 'active',
    content: '# Frontend workspace\n\nBody.',
    tags: ['frontend'],
    updatedAt: '2026-01-02T00:00:00Z',
    helpful: 3,
    notHelpful: 1,
    host: new URL(origin).host,
  });
  assert.match((await readDoc(billing, 'gone')).error ?? '', /not there any more/);
});

await test('feedback posts the verdict and nothing about the session', async () => {
  seen.length = 0;
  assert.deepEqual(await sendFeedback(billing, 'd1', false), { ok: true, text: 'Marked as not helpful.' });
  assert.equal(seen.length, 1);
  assert.equal(`${seen[0].method} ${seen[0].url}`, 'POST /api/v1/memories/d1/feedback');
  assert.deepEqual(JSON.parse(seen[0].body), { helpful: false, note: 'From a person, in airoom.' });
});

await test('a refused key, a redirect and an unreachable server are reported, not thrown', async () => {
  const wrong = room('wrong-key', hosted('ak_wrong'));
  setKnowledgeOn(wrong, true);
  assert.match((await readDoc(wrong, 'd1')).error ?? '', /did not accept the key in the "cognivio" connector/);
  assert.match((await readDoc(billing, 'elsewhere')).error ?? '', /Could not reach/, 'the key does not follow a redirect');
  const gone = room('gone', { cognivio: { url: 'http://127.0.0.1:9/mcp', headers: { Authorization: `Bearer ${KEY}` } } });
  setKnowledgeOn(gone, true);
  assert.equal((await sendFeedback(gone, 'd1', true)).text, 'Could not reach 127.0.0.1:9.');
});

await new Promise((r) => server.close(r));
rmSync(dir, { recursive: true, force: true });

console.log(`knowledge-test: ${passed} passed, ${failures.length} failed`);
for (const [name, err] of failures) console.error(`  ✗ ${name}\n    ${err.message}`);
if (failures.length) process.exit(1);
