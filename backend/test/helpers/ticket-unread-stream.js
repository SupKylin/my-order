import assert from 'node:assert/strict';

export async function withUnreadStream(base, headers, run) {
  const stop = new AbortController();
  try {
    const res = await fetch(base + '/ticket-unread-events', {
      headers,
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]),
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = '';
    async function nextKind() {
      for (;;) {
        const boundary = pending.indexOf('\n\n');
        if (boundary !== -1) {
          const frame = pending.slice(0, boundary);
          pending = pending.slice(boundary + 2);
          if (frame.startsWith('data: ')) return frame.slice(6);
        } else {
          const { done, value } = await reader.read();
          assert.equal(done, false);
          pending += value;
        }
      }
    }
    await run(nextKind);
  } finally {
    stop.abort();
  }
}
