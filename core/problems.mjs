// Collect what goes wrong while a page runs: script errors, console errors, failed requests.

/**
 * Start watching a session.
 * @returns {Promise<{ clear: () => void, read: () => Problems, stop: () => void }>}
 *
 * @typedef {object} Problems
 * @property {string[]} errors   Uncaught exceptions and console errors, first line of each.
 * @property {string[]} failed   Requests answered 400+ or that never completed, as "404 /path".
 * @property {number}   requests Distinct URLs requested.
 */
export async function watchProblems(session) {
  await session.send('Network.enable');
  await session.send('Log.enable');

  let errors, failed, urls, documentRequests;
  const clear = () => {
    errors = new Set();
    failed = new Set();
    urls = new Map();            // request id -> URL
    documentRequests = new Set(); // ids of page navigations
  };
  clear();

  const firstLine = text => String(text).split(/\r?\n/)[0];
  const shortUrl = url => {
    try {
      const parsed = new URL(url);
      return parsed.pathname + parsed.search;
    } catch {
      return url;
    }
  };

  const stop = session.on(({ method, params }) => {
    if (method === 'Network.requestWillBeSent') {
      urls.set(params.requestId, params.request.url);
      if (params.type === 'Document') documentRequests.add(params.requestId);
    } else if (method === 'Runtime.exceptionThrown') {
      const detail = params.exceptionDetails;
      errors.add(firstLine(detail.exception?.description || detail.text));
    } else if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
      errors.add(firstLine(params.args.map(arg => arg.value ?? arg.description).join(' ')));
    } else if (method === 'Log.entryAdded' && params.entry.level === 'error' && params.entry.source !== 'network') {
      // Network errors arrive here too; they are reported once, as failed requests.
      errors.add(firstLine(params.entry.text));
    } else if (method === 'Network.responseReceived') {
      const { status, url } = params.response;
      // The page itself returning 404 is the caller's to judge (it has the status).
      // Browsers ask for /favicon.ico on their own; a miss there is not the page's fault.
      const ignorable = documentRequests.has(params.requestId) || /\/favicon\.ico$/.test(url);
      if (status >= 400 && !ignorable) failed.add(`${status} ${shortUrl(url)}`);
    } else if (method === 'Network.loadingFailed' && !params.canceled) {
      failed.add(`${params.errorText} ${shortUrl(urls.get(params.requestId) || '')}`.trim());
    }
  });

  const read = () => ({
    errors: [...errors],
    failed: [...failed],
    requests: new Set(urls.values()).size,
  });

  return { clear, read, stop };
}
