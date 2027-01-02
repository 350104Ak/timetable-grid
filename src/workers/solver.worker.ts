import type { Institution, PlacementHint, TimetableSlot } from '../types/timetable';
import { solveTimetable } from './timetableEngine';

type WorkerIncomingMessage =
  | {
      type: 'start';
      institution: Institution;
      lockedSlots?: TimetableSlot[];
      hint?: PlacementHint[];
      strictMode?: boolean;
      flexibleMode?: boolean;
      options?: { seed?: number; maxMs?: number };
    }
  | { type: 'stop' | 'cancel' };

let stopRequested = false;

self.onmessage = async (event: MessageEvent<WorkerIncomingMessage>) => {
  const msg = event.data;
  if (!msg) return;
  if (msg.type === 'cancel') {
    self.close();
    return;
  }
  if (msg.type === 'stop') {
    stopRequested = true;
    return;
  }
  if (msg.type !== 'start') return;

  stopRequested = false;
  try {
    const result = await solveTimetable(
      {
        institution: msg.institution,
        lockedSlots: msg.lockedSlots ?? [],
        hint: msg.hint,
        flexibleMode: !msg.strictMode && Boolean(msg.flexibleMode),
        seed: msg.options?.seed ?? Math.floor(Math.random() * 2 ** 31),
        maxMs: msg.options?.maxMs ?? 20000,
      },
      {
        // Gives the "stop" message a chance to arrive.
        tick: () => new Promise((resolve) => setTimeout(resolve, 0)),
        shouldStop: () => stopRequested,
        onProgress: (placedSessions, totalSessions, phase) =>
          self.postMessage({ type: 'progress', placedSessions, totalSessions, phase, message: phase }),
      },
    );
    self.postMessage({ type: 'done', result });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    self.postMessage({ type: 'error', message, details: [message] });
  }
};
