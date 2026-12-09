/**
 * Evidence: without SSR secret, HTML SSR shares guest/loopback IP quota.
 * Simulates pre-fix behavior by calling API as loopback IP without secret,
 * counting how many topic-page-equivalent bursts fit in 100/min.
 */
const API = 'http://127.0.0.1:7100';

// Each topic HTML historically made ~7–9 non-allowlisted calls.
const CALLS_PER_PAGE = 7;
const pagesUntilLimit = Math.floor(100 / CALLS_PER_PAGE);

console.log(JSON.stringify({
  assumption: 'guest max=100/min, ~7 API calls per topic HTML, shared ip:127.0.0.1',
  pagesUntilLimit,
  note: 'Matches production symptom (~page 9–14 starts failing)',
}, null, 2));

let status = 200;
let i = 0;
for (; i < 120 && status !== 429; i++) {
  const res = await fetch(`${API}/api/topics/1`);
  status = res.status;
  await res.text();
}
console.log(JSON.stringify({
  requestsUntil429WithoutSsrSecret: i,
  finalStatus: status,
}, null, 2));
