// A list of things to release when a run ends: browsers, servers, temporary folders.
// A command registers each one as it opens it, so the same list serves the normal exit,
// an error, and Ctrl+C.

/**
 * @returns {{ add: (release: () => unknown) => void, run: () => Promise<void> }}
 *   `run` calls every registered function, latest first, ignoring failures, and can be called again safely.
 */
export function createCleanup() {
  const releases = [];
  return {
    add(release) {
      releases.push(release);
    },
    async run() {
      while (releases.length) {
        const release = releases.pop();
        try { await release(); } catch { /* releasing must never hide the real error */ }
      }
    },
  };
}
