import type { DestinationRow, Failure, StatusData } from './queries.js'

const esc = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  )

const num = (n: number) => n.toLocaleString('en-US')

function ago(date: Date | null, now: Date): string {
  if (!date) return 'never'
  const s = Math.max(0, Math.round((now.getTime() - date.getTime()) / 1000))
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86_400)} d ago`
}

function host(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/**
 * One cell per hour. The colour is the worst thing that happened in that hour, so a
 * single dead delivery is never averaged away by a thousand good ones.
 */
function strip(row: DestinationRow): string {
  const w = 9
  const gap = 3
  const cells = row.hours
    .map((h, i) => {
      const total = h.succeeded + h.retrying + h.dead
      const tone = h.dead > 0 ? 'dead' : h.retrying > 0 ? 'retrying' : total > 0 ? 'ok' : 'idle'
      const label = `${h.hour.toISOString().slice(11, 16)} UTC: ${total} deliveries, ${h.dead} gave up, ${h.retrying} retrying`
      return `<rect class="c-${tone}" x="${i * (w + gap)}" y="0" width="${w}" height="24" rx="2"><title>${label}</title></rect>`
    })
    .join('')
  const width = row.hours.length * (w + gap) - gap
  return `<svg class="strip" viewBox="0 0 ${width} 24" width="${width}" height="24" role="img" aria-label="Deliveries per hour, last 24 hours">${cells}</svg>`
}

function rate(row: DestinationRow): string {
  const done = row.succeeded + row.failed
  if (done === 0) return '<span class="muted">no traffic</span>'
  const pct = (row.succeeded / done) * 100
  const text = pct === 100 ? '100%' : `${pct.toFixed(1)}%`
  return `<span class="${pct < 95 ? 'bad' : ''}">${text}</span>`
}

function destinationRow(row: DestinationRow, now: Date): string {
  return `
    <tr class="${row.active ? '' : 'paused'}">
      <th scope="row">
        <span class="name">${esc(row.name)}</span>
        <span class="sub">${esc(row.source)} to ${esc(host(row.url))}${row.active ? '' : ', paused'}</span>
      </th>
      <td class="strip-cell">${strip(row)}</td>
      <td class="num">${rate(row)}</td>
      <td class="when">${ago(row.lastDeliveredAt, now)}</td>
    </tr>`
}

function failureRow(f: Failure, now: Date): string {
  return `
    <li class="failure f-${f.status}">
      <div class="f-head">
        <span class="badge">${f.status === 'dead' ? 'Gave up' : 'Retrying'}</span>
        <span class="name">${esc(f.destination)}</span>
        <span class="muted">${esc(f.eventType)}, ${esc(f.externalId)}</span>
        <span class="when">${ago(f.updatedAt, now)}, attempt ${f.attempts}</span>
      </div>
      ${f.lastError ? `<code>${esc(f.lastError)}</code>` : ''}
    </li>`
}

export function renderStatus(data: StatusData): string {
  const { totals, now } = data
  const healthy = totals.dead === 0 && totals.retrying === 0
  const headline = healthy
    ? 'Everything is being delivered.'
    : totals.dead > 0
      ? `${num(totals.dead)} ${totals.dead === 1 ? 'delivery' : 'deliveries'} gave up in the last 24 hours.`
      : `${num(totals.retrying)} ${totals.retrying === 1 ? 'delivery is' : 'deliveries are'} being retried.`

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="30">
<title>webhook-relay status</title>
<style>
  :root {
    --paper: #f4f6f7; --card: #ffffff; --ink: #16202a; --muted: #5d6b78; --line: #dde3e6;
    --pine: #1e5a47; --amber: #d99a1e; --brick: #b23a26; --idle: #e6ebee;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; background: var(--paper); color: var(--ink);
    font: 15px/1.5 'IBM Plex Sans', system-ui, -apple-system, 'Segoe UI', sans-serif;
    font-variant-numeric: tabular-nums;
  }
  main { max-width: 1040px; margin: 0 auto; padding: 40px 24px 64px; }
  header { display: flex; justify-content: space-between; align-items: baseline; gap: 16px; flex-wrap: wrap; }
  .brand { font-weight: 600; letter-spacing: -0.01em; }
  .stamp { color: var(--muted); font-size: 13px; }
  h1 { font-size: 30px; line-height: 1.2; font-weight: 600; letter-spacing: -0.02em; margin: 28px 0 8px; max-width: 24ch; }
  h1.warn { color: var(--brick); }
  .totals { display: flex; gap: 40px; flex-wrap: wrap; margin: 20px 0 40px; padding: 0; list-style: none; }
  .totals b { display: block; font-size: 22px; font-weight: 600; }
  .totals span { color: var(--muted); font-size: 13px; }
  h2 { font-size: 17px; font-weight: 600; margin: 0 0 12px; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 10px; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 14px 18px; border-top: 1px solid var(--line); vertical-align: middle; }
  tr:first-child th, tr:first-child td { border-top: 0; }
  th { font-weight: 400; }
  .name { font-weight: 600; display: block; }
  .sub, .muted, .when { color: var(--muted); font-size: 13px; }
  .num { text-align: right; font-weight: 600; white-space: nowrap; }
  .when { white-space: nowrap; text-align: right; }
  .bad { color: var(--brick); }
  .paused { opacity: 0.55; }
  .strip-cell { width: 1%; }
  .strip { display: block; }
  .c-ok { fill: var(--pine); } .c-retrying { fill: var(--amber); } .c-dead { fill: var(--brick); } .c-idle { fill: var(--idle); }
  .legend { display: flex; gap: 18px; color: var(--muted); font-size: 13px; margin: 10px 2px 40px; }
  .legend i { display: inline-block; width: 9px; height: 12px; border-radius: 2px; margin-right: 6px; vertical-align: -1px; }
  .failures { list-style: none; margin: 0; padding: 0; }
  .failure { padding: 14px 18px; border-top: 1px solid var(--line); }
  .failure:first-child { border-top: 0; }
  .f-head { display: flex; gap: 12px; align-items: baseline; flex-wrap: wrap; }
  .f-head .name { display: inline; }
  .f-head .when { margin-left: auto; }
  .badge { font-size: 12px; font-weight: 600; padding: 1px 8px; border-radius: 999px; color: #fff; }
  .f-dead .badge { background: var(--brick); }
  .f-retrying .badge { background: var(--amber); color: var(--ink); }
  code { display: block; margin-top: 6px; font: 13px/1.45 'IBM Plex Mono', ui-monospace, monospace; color: var(--muted); overflow-wrap: anywhere; }
  .empty { padding: 18px; color: var(--muted); margin: 0; }
  @media (max-width: 720px) {
    .strip-cell { display: none; }
    h1 { font-size: 24px; }
  }
</style>
</head>
<body>
<main>
  <header>
    <span class="brand">webhook-relay</span>
    <span class="stamp">Updated ${now.toISOString().slice(11, 19)} UTC, refreshes every 30 seconds</span>
  </header>

  <h1 class="${healthy ? '' : 'warn'}">${headline}</h1>

  <ul class="totals" aria-label="Last 24 hours">
    <li><b>${num(totals.received)}</b><span>events received</span></li>
    <li><b>${num(totals.succeeded)}</b><span>delivered</span></li>
    <li><b>${num(totals.retrying)}</b><span>being retried</span></li>
    <li><b>${num(totals.dead)}</b><span>gave up</span></li>
  </ul>

  <h2>Destinations, last 24 hours</h2>
  <div class="card">
    ${
      data.destinations.length
        ? `<table>${data.destinations.map((d) => destinationRow(d, now)).join('')}</table>`
        : '<p class="empty">No destinations yet. Add one with POST /api/destinations.</p>'
    }
  </div>
  <div class="legend" aria-hidden="true">
    <span><i style="background:var(--pine)"></i>Delivered</span>
    <span><i style="background:var(--amber)"></i>Retried</span>
    <span><i style="background:var(--brick)"></i>Gave up</span>
    <span><i style="background:var(--idle)"></i>Quiet</span>
  </div>

  <h2>Needs attention</h2>
  <div class="card">
    ${
      data.failures.length
        ? `<ul class="failures">${data.failures.map((f) => failureRow(f, now)).join('')}</ul>`
        : '<p class="empty">Nothing is failing.</p>'
    }
  </div>
</main>
</body>
</html>`
}
