'use strict';
// A stand-in for the built-in fetch (feature 004 tests; constitution I: tests never open a socket to an upstream). It
// records every request so a test can assert exactly what would have reached an upstream, and answers from a table.
//
//   const f = createFakeFetch();
//   f.on('/api/olt/huawei/list', { json: ['OLT-KL-01'] });      // newest rule wins; a string or a RegExp matches the URL
//   f.on(/version$/, { status: 500, json: { detail: 'boom' } });
//   f.on('slow', { hang: true });                               // never answers until the request is aborted
//   const g = gate(); f.on('held', { gate: g.promise, json: {} }); ... g.open();
//   f.on('big', { oversize: 2_000_000 });  f.on('moved', { redirect: true });  f.on('down', { fail: true });
//   f.calls → [{ url, method, headers, redirect, body }]
//
// Anything unmatched answers 404.

const abortError = () => Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });

function whenAborted(signal) {
  return new Promise((_, reject) => {
    if (!signal) return;
    if (signal.aborted) { reject(abortError()); return; }
    signal.addEventListener('abort', () => reject(abortError()), { once: true });
  });
}

function gate() {
  let open;
  const promise = new Promise(resolve => { open = resolve; });
  return { promise, open };
}

// A body of `bytes` bytes in 64 KiB chunks, so a reader that stops early never builds it all.
function bigBody(bytes) {
  let left = bytes;
  return new ReadableStream({
    pull(controller) {
      if (left <= 0) { controller.close(); return; }
      const n = Math.min(left, 65_536);
      left -= n;
      controller.enqueue(new Uint8Array(n).fill(0x78));
    },
  });
}

function createFakeFetch() {
  const rules = [];
  const calls = [];

  async function fakeFetch(url, init = {}) {
    const target = String(url);
    calls.push({ url: target, method: init.method || 'GET', headers: { ...(init.headers || {}) }, redirect: init.redirect, body: init.body });
    const rule = rules.find(r => (r.match instanceof RegExp ? r.match.test(target) : target.includes(r.match)));
    let answer = rule ? rule.answer : { status: 404, json: { detail: 'Not Found' } };
    if (typeof answer === 'function') answer = await answer(target, init);
    if (init.signal && init.signal.aborted) throw abortError();
    if (answer.hang) await whenAborted(init.signal);
    if (answer.gate) await Promise.race([answer.gate, whenAborted(init.signal)]);
    if (answer.fail) throw new TypeError('fetch failed');
    if (answer.redirect) {
      if (init.redirect === 'error') throw new TypeError('unexpected redirect');
      return new Response('', { status: 302, headers: { location: 'http://10.0.0.99:1/x' } });
    }
    const contentType = answer.contentType || (answer.text !== undefined ? 'text/plain' : 'application/json');
    let body = answer.text !== undefined ? answer.text : JSON.stringify(answer.json === undefined ? {} : answer.json);
    if (answer.oversize) body = bigBody(answer.oversize);
    return new Response(body, { status: answer.status || 200, headers: { 'content-type': contentType } });
  }

  fakeFetch.calls = calls;
  fakeFetch.on = (match, answer) => { rules.unshift({ match, answer }); return fakeFetch; };
  fakeFetch.reset = () => { calls.length = 0; };
  fakeFetch.urls = () => calls.map(c => c.url);
  return fakeFetch;
}

module.exports = { createFakeFetch, gate };
