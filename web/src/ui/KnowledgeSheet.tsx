import { useEffect, useState } from 'react';
import type { KnowledgeDoc, KnowledgeDocBody, KnowledgeEvent } from '@shared/types';
import { Markdown } from './Markdown';
import { ago } from './Queue';
import { useFocusTrap } from './useFocusTrap';

/**
 * What one agent was told, and what it wrote down.
 *
 * An agent with a Cognivio connector asks its team's knowledge base for
 * context before it works and writes back what it learned. In the chat those
 * calls are single lines among hundreds. This sheet is the same calls on
 * their own, oldest first, so when an agent does something unexpected the
 * first question ("what was it told?") has an answer where you are already
 * looking.
 *
 * The list is read from the transcript on this machine. A document's text is
 * fetched only when it is opened, and a verdict is sent only when a button is
 * pressed, both through the room's own connector.
 */

interface Props {
  agentName: string;
  events: KnowledgeEvent[];
  /** The room has a connector to open a document through. */
  canOpen: boolean;
  /** The document being read, while it loads and once it has. */
  doc: { docId: string; loading: boolean; doc?: KnowledgeDocBody; error?: string } | null;
  onOpenDoc: (docId: string) => void;
  onCloseDoc: () => void;
  onFeedback: (docId: string, helpful: boolean) => void;
  onClose: () => void;
}

const VERB: Record<KnowledgeEvent['kind'], string> = {
  primed: 'Asked for context',
  searched: 'Searched',
  read: 'Read',
  wrote: 'Wrote',
  removed: 'Removed',
};

/** The counts in the header: distinct documents, not calls. */
export function knowledgeTotals(events: KnowledgeEvent[]): { given: number; wrote: number } {
  const key = (d: KnowledgeDoc) => d.id ?? `t:${d.title}`;
  const given = new Set<string>();
  const wrote = new Set<string>();
  for (const e of events) {
    if (e.failed) continue;
    if (e.kind === 'removed') continue;
    for (const d of e.docs) (e.kind === 'wrote' ? wrote : given).add(key(d));
  }
  return { given: given.size, wrote: wrote.size };
}

const when = (iso: string | null) => (iso ? (ago(iso) === 'just now' ? 'just now' : `${ago(iso)} ago`) : '');
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function KnowledgeSheet({ agentName, events, canOpen, doc, onOpenDoc, onCloseDoc, onFeedback, onClose }: Props) {
  const trapRef = useFocusTrap<HTMLElement>();
  // One verdict per document per visit: the knowledge base counts each press.
  const [judged, setJudged] = useState<Record<string, boolean>>({});
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (doc) onCloseDoc();
      else onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [doc, onCloseDoc, onClose]);

  const totals = knowledgeTotals(events);

  if (doc) {
    const d = doc.doc;
    return (
      <section className="kn" ref={trapRef} role="dialog" aria-modal="true" aria-labelledby="kn-title" tabIndex={-1}>
        <header className="kn__head">
          <button className="kn__back" onClick={onCloseDoc} title="Back to the list" aria-label="Back to the list">
            ‹
          </button>
          <div className="kn__headText">
            <h2 className="kn__title kn__title--doc" id="kn-title">
              {d?.title ?? (doc.loading ? 'Opening…' : 'Could not open that document')}
            </h2>
            {d && (
              <p className="kn__sub">
                {[d.type, d.status !== 'active' ? d.status : '', d.updatedAt ? `updated ${when(d.updatedAt)}` : '', `from ${d.host}`].filter(Boolean).join(' · ')}
              </p>
            )}
          </div>
          <button className="panel__close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </header>
        <div className="kn__scroll">
          {doc.loading && <p className="kn__note">Reading it from the knowledge base…</p>}
          {doc.error && <p className="kn__note kn__note--err">{doc.error}</p>}
          {d && (
            <>
              <p className="kn__note">This is the document as it is now. It may have changed since the agent read it.</p>
              <div className="kn__doc">
                <Markdown text={d.content} />
              </div>
              {d.truncated && <p className="kn__note">The rest of this document is too long to show here.</p>}
            </>
          )}
        </div>
        {d && (
          <footer className="kn__foot">
            <span className="kn__ask">Did this help the agent?</span>
            <span className="kn__counts" title="How agents and people have judged this document so far">
              {/* The count was read before the press, so the press is added here. */}
              {d.helpful + (judged[d.id] === true ? 1 : 0)} helpful · {d.notHelpful + (judged[d.id] === false ? 1 : 0)} not
            </span>
            <span className="kn__gap" />
            {d.id in judged ? (
              <span className="kn__thanks">{judged[d.id] ? 'Marked as helpful' : 'Marked as not helpful'}</span>
            ) : (
              <>
                <button
                  className="kn__btn"
                  onClick={() => {
                    setJudged((j) => ({ ...j, [d.id]: false }));
                    onFeedback(d.id, false);
                  }}
                  title="Tell the knowledge base this was noise. It will be handed to agents less often."
                >
                  Not helpful
                </button>
                <button
                  className="kn__btn kn__btn--go"
                  onClick={() => {
                    setJudged((j) => ({ ...j, [d.id]: true }));
                    onFeedback(d.id, true);
                  }}
                  title="Tell the knowledge base this was worth reading. It will be handed to agents more often."
                >
                  Helpful
                </button>
              </>
            )}
          </footer>
        )}
      </section>
    );
  }

  return (
    <section className="kn" ref={trapRef} role="dialog" aria-modal="true" aria-labelledby="kn-title" tabIndex={-1}>
      <header className="kn__head">
        <div className="kn__headText">
          <h2 className="kn__title" id="kn-title">
            Knowledge
          </h2>
          <p className="kn__sub">
            What {agentName} took from the team’s knowledge base in this session, and what it wrote back. Read from the transcript on this machine.
          </p>
        </div>
        <button className="panel__close" onClick={onClose} aria-label="Close">
          ×
        </button>
      </header>
      <div className="kn__scroll">
        <p className="kn__totals">
          Given {plural(totals.given, 'document')} · wrote {totals.wrote} · {plural(events.length, 'call')}
        </p>
        <ol className="kn__list">
          {events.map((e) => (
            <li key={e.id} className={`kn__event kn__event--${e.kind}`}>
              <div className="kn__eventHead">
                <span className={`kn__verb kn__verb--${e.kind}`}>{VERB[e.kind]}</span>
                {e.query && <span className="kn__query">“{e.query}”</span>}
                <span className="kn__gap" />
                {e.pending && <span className="kn__state">waiting for the answer</span>}
                {e.failed && <span className="kn__state kn__state--err">the knowledge base refused</span>}
                <span className="kn__when">{when(e.ts)}</span>
              </div>
              {e.docs.length === 0 && !e.pending && !e.failed && <p className="kn__none">{e.kind === 'searched' ? 'Found nothing.' : 'No documents came back.'}</p>}
              {e.docs.length > 0 && (
                <ul className="kn__docs">
                  {e.docs.map((d, i) => {
                    const openable = canOpen && !!d.id && e.kind !== 'removed' && !e.failed;
                    const body = (
                      <>
                        {d.type && <span className="kn__type">{d.type}</span>}
                        <span className="kn__docTitle">{d.title}</span>
                      </>
                    );
                    return (
                      <li key={d.id ?? `${d.title}-${i}`}>
                        {openable ? (
                          <button className="kn__docRow kn__docRow--open" onClick={() => onOpenDoc(d.id!)} title="Open this document">
                            {body}
                            <span className="kn__go">▸</span>
                          </button>
                        ) : (
                          <div className="kn__docRow">{body}</div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          ))}
        </ol>
        {!canOpen && <p className="kn__note">This room has no Cognivio connector switched on, so the documents cannot be opened from here.</p>}
      </div>
    </section>
  );
}
