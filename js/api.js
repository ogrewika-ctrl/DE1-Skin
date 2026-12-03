// Thin client for the Decaid REST and WebSocket API (port 8080 on the device running Decaid).

export function createApi({
  host = globalThis.location?.hostname || 'localhost',
  port = 8080,
  fetch = globalThis.fetch.bind(globalThis),
  WebSocket = globalThis.WebSocket,
} = {}) {
  const base = `http://${host}:${port}/api/v1`;
  const wsBase = `ws://${host}:${port}/ws/v1`;

  async function request(method, path, body) {
    const res = await fetch(base + path, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      const err = new Error(`${method} ${path} → ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  // Keeps one socket open, reconnecting with backoff until close() is called.
  function stream(path, onMessage, onStatus = () => {}, { retryMs = 1000, maxRetryMs = 10000 } = {}) {
    let ws = null;
    let closed = false;
    let delay = retryMs;
    let timer = null;
    const open = () => {
      ws = new WebSocket(wsBase + path);
      ws.onopen = () => { delay = retryMs; onStatus('open'); };
      ws.onmessage = (e) => {
        let msg;
        try { msg = JSON.parse(e.data); } catch { return; }
        onMessage(msg);
      };
      ws.onerror = () => {};
      ws.onclose = () => {
        if (closed) return;
        onStatus('closed');
        timer = setTimeout(open, delay);
        delay = Math.min(delay * 2, maxRetryMs);
      };
    };
    open();
    return () => {
      closed = true;
      clearTimeout(timer);
      try { ws?.close(); } catch { /* already closed */ }
    };
  }

  return {
    host, port,
    get: (path) => request('GET', path),
    put: (path, body) => request('PUT', path, body),
    post: (path, body) => request('POST', path, body),
    del: (path) => request('DELETE', path),
    stream,
  };
}
