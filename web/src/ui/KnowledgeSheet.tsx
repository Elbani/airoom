import { useEffect } from 'react';
import { knowledgeTotals } from '@shared/knowledge';
import type { KnowledgeEvent } from '@shared/types';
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
 * All of it is read from the transcript on this machine. The sheet fetches
 * nothing and sends nothing.
 */

interface Props {
  agentName: string;
  roomShort: string;
  events: KnowledgeEvent[];
  /** Switch the sheet off for the room. It is also on the connector's row,
   *  but that row goes when the connector does, and off must stay reachable. */
  onTurnOff: () => void;
  onClose: () => void;
}

const VERB: Record<KnowledgeEvent['kind'], string> = {
  primed: 'Asked for context',
  searched: 'Searched',
  read: 'Read',
  wrote: 'Wrote',
  removed: 'Removed',
};

const when = (iso: string | null) => (iso ? (ago(iso) === 'just now' ? 'just now' : `${ago(iso)} ago`) : '');
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function KnowledgeSheet({ agentName, roomShort, events, onTurnOff, onClose }: Props) {
  const trapRef = useFocusTrap<HTMLElement>();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const totals = knowledgeTotals(events);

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
          Given {totals.unlisted ? 'at least ' : ''}
          {plural(totals.given, 'document')} · wrote {totals.wrote} · {plural(events.length, 'call')}
        </p>
        <ol className="kn__list">
          {events.map((e) => (
            <li key={e.id} className={`kn__event kn__event--${e.kind}`}>
              <div className="kn__eventHead">
                <span className={`kn__verb kn__verb--${e.kind}`}>{VERB[e.kind]}</span>
                {e.query && <span className="kn__query">“{e.query}”</span>}
                <span className="kn__gap" />
                {e.pending && <span className="kn__state">waiting for the answer</span>}
                {e.unanswered && (
                  <span className="kn__state" title="The turn was stopped, or the app quit, before an answer came. Nothing from this call is counted.">
                    never answered
                  </span>
                )}
                {e.failed && (
                  <span
                    className="kn__state kn__state--err"
                    title="The call ended in an error. It may have been denied or interrupted here, or refused by the knowledge base. The chat has the reason."
                  >
                    did not go through
                  </span>
                )}
                <span className="kn__when">{when(e.ts)}</span>
              </div>
              {e.unlisted && <p className="kn__none">The answer was too long for the transcript to keep, so what came back is not listed here.</p>}
              {e.docs.length === 0 && !e.pending && !e.unanswered && !e.failed && !e.unlisted && (
                <p className="kn__none">{e.kind === 'searched' ? 'Found nothing.' : e.kind === 'primed' ? 'No document matched the task.' : 'No documents came back.'}</p>
              )}
              {e.docs.length > 0 && (
                <ul className="kn__docs">
                  {e.docs.map((d, i) => (
                    <li key={d.id ?? `${d.title}-${i}`} className="kn__docRow">
                      {d.type && <span className="kn__type">{d.type}</span>}
                      <span className="kn__docTitle">{d.title}</span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ol>
      </div>
      <footer className="kn__foot">
        <span className="kn__ask">The knowledge sheet is on for {roomShort}.</span>
        <span className="kn__gap" />
        <button className="kn__btn" onClick={onTurnOff} title={`Stop reading transcripts for this in ${roomShort}. The chip goes from its desks.`}>
          Turn it off
        </button>
      </footer>
    </section>
  );
}
