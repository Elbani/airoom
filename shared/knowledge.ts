import type { KnowledgeDoc, KnowledgeEvent } from './types';

/**
 * The chip's numbers: distinct documents the session was given, and distinct
 * documents it wrote. Only calls that were answered count. A write still
 * waiting has written nothing yet, and one that failed or was cut short
 * never did. `unlisted` counts answers the transcript does not hold, so
 * `given` is then a floor.
 */
export function knowledgeTotals(events: KnowledgeEvent[]): { given: number; wrote: number; unlisted: number } {
  const key = (d: KnowledgeDoc) => d.id ?? `t:${d.title}`;
  const given = new Set<string>();
  const wrote = new Set<string>();
  let unlisted = 0;
  for (const e of events) {
    if (e.pending || e.unanswered || e.failed || e.kind === 'removed') continue;
    if (e.unlisted) unlisted++;
    for (const d of e.docs) (e.kind === 'wrote' ? wrote : given).add(key(d));
  }
  return { given: given.size, wrote: wrote.size, unlisted };
}
