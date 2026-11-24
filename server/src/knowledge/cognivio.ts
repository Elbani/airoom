import { knowledgeOn, localServers, projectChoice, projectServers, sharedLoaded, userServers } from '../connectors';
import type { DataSource } from '../datasource/DataSource';
import type { KnowledgeDocBody, KnowledgeEvent } from '../../../shared/types';
import { isKnowledgeBase } from './scan';

/**
 * The two things the knowledge sheet does that the transcript cannot: show a
 * document's text, and tell the knowledge base whether it helped.
 *
 * THE NETWORK CALLS, and why they are acceptable in an app that makes none:
 *  - Nothing is configured here. The address and the key are the ones the
 *    room's own Cognivio connector already has, so airoom talks only to a
 *    server the person's agents in that room already talk to.
 *  - Both happen on a click: opening a document, or pressing a feedback
 *    button. The list of what a session used is read from disk and needs
 *    neither.
 *  - A room with no Cognivio connector makes no call at all.
 *
 * ALL OF IT IS OFF until the person switches the sheet on for a room, on the
 * connector's own row in that room's connections. Off means off: no
 * transcript is read for this, nothing is shown, and neither call is made
 * even if a client asks.
 */

// ---- the room's connection ---------------------------------------------------

export interface Connection {
  /** The connector's name in Claude Code, for messages. */
  name: string;
  /** REST root, e.g. https://cognivio.app/api/v1 */
  api: string;
  key: string;
}

/** `${VAR}` and `${VAR:-fallback}`, as Claude Code expands them in .mcp.json. */
function expand(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_m, name: string, fallback?: string) => process.env[name] ?? fallback ?? '');
}

function apiRoot(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const base = u.pathname.replace(/\/+$/, '').replace(/\/mcp$/, '');
    return `${u.origin}${base}/api/v1`;
  } catch {
    return null;
  }
}

/** A connector entry as a Cognivio connection, or null if it is not one. */
function fromEntry(name: string, entry: Record<string, unknown>): Connection | null {
  if (!isKnowledgeBase(name)) return null;
  // The hosted endpoint: a url and an Authorization header.
  if (typeof entry.url === 'string') {
    const headers = (entry.headers ?? {}) as Record<string, unknown>;
    const auth = Object.entries(headers).find(([k]) => k.toLowerCase() === 'authorization')?.[1];
    const key = expand(auth).replace(/^Bearer\s+/i, '').trim();
    const api = apiRoot(expand(entry.url));
    return key && api ? { name, api, key } : null;
  }
  // The local connector: the same two facts, as environment variables.
  const env = (entry.env ?? {}) as Record<string, unknown>;
  const key = expand(env.KB_API_KEY).trim();
  const base = expand(env.KB_BASE_URL).trim();
  const api = base ? apiRoot(base) : null;
  return key && api ? { name, api, key } : null;
}

/**
 * The Cognivio connector this room's agents use, if there is one and it is
 * switched on for the project. Project first, then the person's own for this
 * project, then user-wide: the order Claude Code resolves a name in.
 */
export function connectionFor(cwd: string): Connection | null {
  for (const [name, entry] of Object.entries(projectServers(cwd))) {
    const c = fromEntry(name, entry);
    if (c && projectChoice(cwd, name) !== 'disabled') return c;
  }
  for (const servers of [localServers(cwd), userServers()]) {
    for (const [name, entry] of Object.entries(servers)) {
      const c = fromEntry(name, entry);
      if (c && sharedLoaded(cwd, name)) return c;
    }
  }
  return null;
}

// ---- the list ------------------------------------------------------------------

/**
 * What a session used, for a room whose sheet is on. With the sheet off the
 * source is not asked, so no transcript is read on this feature's account.
 */
export async function sessionKnowledge(source: Pick<DataSource, 'getKnowledge'>, sessionId: string, roomId: string): Promise<{ events: KnowledgeEvent[]; canOpen: boolean }> {
  if (!knowledgeOn(roomId)) return { events: [], canOpen: false };
  const events = (await source.getKnowledge?.(sessionId)) ?? [];
  return { events, canOpen: events.length > 0 && !!connectionFor(roomId) };
}

// ---- the calls ---------------------------------------------------------------

const TIMEOUT_MS = 10_000;
/** A document is shown, not stored: past this it is cut, and says so. */
const BODY_CAP = 200_000;

type Reply<T> = { ok: true; data: T } | { ok: false; error: string };

async function call<T>(conn: Connection, method: 'GET' | 'POST', route: string, body?: unknown): Promise<Reply<T>> {
  const host = new URL(conn.api).host;
  try {
    const res = await fetch(`${conn.api}${route}`, {
      method,
      headers: { Authorization: `Bearer ${conn.key}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: 'error', // a redirect would carry the key to another address
    });
    if (res.status === 401) return { ok: false, error: `${host} did not accept the key in the "${conn.name}" connector.` };
    if (res.status === 403) return { ok: false, error: `The key in the "${conn.name}" connector is not allowed to do that.` };
    if (res.status === 404) return { ok: false, error: 'That document is not there any more. It may have been deleted, or be waiting for review.' };
    if (!res.ok) return { ok: false, error: `${host} answered ${res.status}.` };
    return { ok: true, data: (await res.json()) as T };
  } catch {
    return { ok: false, error: `Could not reach ${host}.` };
  }
}

const OFF = 'The knowledge sheet is off for this room.';
const NO_CONNECTOR = 'This room has no Cognivio connector, so the document cannot be opened from here.';
const text = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : '');

/** One document, as the knowledge base has it now (which may be newer than
 *  what the agent read). */
export async function readDoc(roomId: string, docId: string): Promise<{ doc?: KnowledgeDocBody; error?: string }> {
  if (!knowledgeOn(roomId)) return { error: OFF };
  const conn = connectionFor(roomId);
  if (!conn) return { error: NO_CONNECTOR };
  const r = await call<Record<string, unknown>>(conn, 'GET', `/memories/${encodeURIComponent(docId)}`);
  if (!r.ok) return { error: r.error };
  const d = r.data ?? {};
  const content = typeof d.content === 'string' ? d.content : '';
  const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
  return {
    doc: {
      id: docId,
      title: text(d.title, 200) || 'Untitled',
      type: text(d.type, 40),
      status: text(d.status, 40),
      content: content.slice(0, BODY_CAP),
      ...(content.length > BODY_CAP ? { truncated: true } : {}),
      tags: (Array.isArray(d.tags) ? d.tags : []).slice(0, 30).map((t) => text(t, 60)).filter(Boolean),
      ...(text(d.updatedAt, 40) ? { updatedAt: text(d.updatedAt, 40) } : {}),
      helpful: count(d.helpfulCount),
      notHelpful: count(d.notHelpfulCount),
      host: new URL(conn.api).host,
    },
  };
}

/** The person's verdict on a document an agent used. The knowledge base
 *  ranks what it hands to the next agent by these. */
export async function sendFeedback(roomId: string, docId: string, helpful: boolean): Promise<{ ok: boolean; text: string }> {
  if (!knowledgeOn(roomId)) return { ok: false, text: OFF };
  const conn = connectionFor(roomId);
  if (!conn) return { ok: false, text: NO_CONNECTOR };
  const r = await call<unknown>(conn, 'POST', `/memories/${encodeURIComponent(docId)}/feedback`, { helpful, note: 'From a person, in airoom.' });
  return r.ok ? { ok: true, text: helpful ? 'Marked as helpful.' : 'Marked as not helpful.' } : { ok: false, text: r.error };
}
