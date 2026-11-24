import { knowledgeHome, knowledgeOn } from '../connectors';
import type { DataSource } from '../datasource/DataSource';
import type { KnowledgeEvent } from '../../../shared/types';

/**
 * What a session used, for a project whose knowledge sheet is on. With the
 * sheet off the source is not asked, so no transcript is read on this
 * feature's account. Nothing here reaches the network: the list is the
 * transcript's.
 *
 * The client names a room, and the switch is per project, so the session has
 * to be in that project: otherwise naming a room that is on would read the
 * list of a session in one that is off. `liveHome` is the project a live
 * team's lane was cut from.
 */
export async function sessionKnowledge(
  source: Pick<DataSource, 'getKnowledge' | 'getSnapshot'>,
  sessionId: string,
  roomId: string,
  liveHome: (roomId: string) => string | undefined = () => undefined,
): Promise<{ events: KnowledgeEvent[]; on: boolean }> {
  const off = { events: [], on: false };
  const home = knowledgeHome(roomId, liveHome(roomId));
  if (!knowledgeOn(home)) return off;
  const robot = (await source.getSnapshot()).robots.find((r) => r.sessionId === sessionId);
  if (!robot || knowledgeHome(robot.roomId, liveHome(robot.roomId)) !== home) return off;
  return { events: (await source.getKnowledge?.(sessionId)) ?? [], on: true };
}
