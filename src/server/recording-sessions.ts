/**
 * In-memory store for cloud-recorder rrweb event buffers.
 *
 * Each cloud-recording session gets a sessionId. The recorder's WebSocket
 * handler accumulates rrweb events + step checkpoints under that id. When
 * the user saves the recorded flow, the create-flow handler looks up the
 * session by id and migrates the buffer to a FlowSnapshot row.
 *
 * Sessions auto-expire after a TTL so abandoned recordings don't leak —
 * users who record without saving cost us memory only briefly.
 *
 * Single-process scope. If we ever go multi-host we'll want Redis or a
 * blob-stash on disk; for now in-memory is the right default.
 */

import { truncateEventStream } from "./rrweb";

export type StepCheckpoint = {
  stepId: string;
  stepIndex: number;
  eventOffset: number;
};

type RecordingSession = {
  id: string;
  workspaceId: string;
  events: unknown[];
  checkpoints: StepCheckpoint[];
  viewport: { width: number; height: number };
  startedAt: number;
  truncated: boolean;
};

const SESSION_TTL_MS = 30 * 60 * 1000; // 30 min
const MAX_EVENTS_PER_SESSION = 50_000; // ~tens of MB compressed; safety net

const sessions = new Map<string, RecordingSession>();

export function createRecordingSession(
  workspaceId: string,
  viewport: { width: number; height: number },
): RecordingSession {
  const id = `rec_${Math.random().toString(36).slice(2, 14)}${Date.now().toString(36)}`;
  const session: RecordingSession = {
    id,
    workspaceId,
    events: [],
    checkpoints: [],
    viewport,
    startedAt: Date.now(),
    truncated: false,
  };
  sessions.set(id, session);
  return session;
}

export function getRecordingSession(id: string): RecordingSession | null {
  return sessions.get(id) ?? null;
}

export function pushEvent(sessionId: string, event: unknown): void {
  const session = sessions.get(sessionId);
  if (!session) return;
  session.events.push(event);
  // Truncate-with-warning: when a recording exceeds the cap, drop the
  // middle of the stream rather than refusing to save. The first event
  // (full DOM snapshot) is always preserved so replay still renders.
  if (session.events.length > MAX_EVENTS_PER_SESSION) {
    session.events = truncateEventStream(session.events, MAX_EVENTS_PER_SESSION);
    session.truncated = true;
  }
}

export function pushCheckpoint(sessionId: string, checkpoint: StepCheckpoint): void {
  const session = sessions.get(sessionId);
  if (!session) return;
  session.checkpoints.push(checkpoint);
}

/**
 * Take ownership of a session's buffer for migration to a FlowSnapshot.
 * Removes the entry from the map so a single buffer can't be claimed twice.
 */
export function consumeRecordingSession(
  id: string,
  workspaceId: string,
): RecordingSession | null {
  const session = sessions.get(id);
  if (!session) return null;
  // Cross-workspace guard: an API key from workspace A must not be able to
  // attach a buffer recorded under workspace B.
  if (session.workspaceId !== workspaceId) return null;
  sessions.delete(id);
  return session;
}

export function deleteRecordingSession(id: string): void {
  sessions.delete(id);
}

// Periodic GC for orphaned sessions (user closed tab without saving).
setInterval(() => {
  const cutoff = Date.now() - SESSION_TTL_MS;
  for (const [id, session] of sessions) {
    if (session.startedAt < cutoff) sessions.delete(id);
  }
}, 5 * 60 * 1000).unref();
