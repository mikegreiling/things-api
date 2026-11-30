import type { PollerDeps } from "../../src/write/verify/poller.ts";

/**
 * A verify poller on a FAKE clock: `sleep` advances the injected clock instead
 * of waiting, so a verify window — the transport-failure recovery re-verify's
 * fixed 2 s above all — elapses without burning real time. Deadline arithmetic
 * is unchanged; only the passage of time is faked. Suitable wherever the fake
 * database is already settled when verify begins (every engine fixture here: a
 * vector's effect lands synchronously inside `execute`).
 */
export function fakeClockPoller(): Required<PollerDeps> {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
    },
  };
}
