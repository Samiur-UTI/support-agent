import type { Language } from '../refunds/refund.texts.js';
import { html, type SafeHtml } from './html.js';
import type { Staff } from './login.js';
import { MAX_TEXT, type Notice, type RefundAction, STATE_WORDS, when } from './notices.js';
import { SETTING_NAMES } from '../policy/settings.js';
import { MAX_CHANGES, type PolicyRow } from './policy-admin.js';
import type { AuditPage, AuditRow } from './audit.data.js';
import type { Problem, ProblemKind } from '../refunds/daily.report.js';
import type { OrderFacts, OutboxRow, RefundRow, ReportRow, TaskRow } from './staff.data.js';
import type { TestCustomer } from './test-customers.js';

const PROBLEM_WORDS: Record<string, string> = {
  blank_status: 'the status is empty',
  bad_date: 'the date is impossible',
  negative_total: 'the total is below zero',
  changed_duplicate: 'the same order ID came twice with different content',
  possible_double: 'the customer may have ordered this twice by mistake',
  possible_reversal: 'another order with the same amount below zero may mean this money already went back',
};

const BRAND_NAMES: Record<string, string> = { aurora: 'Aurora', bytekart: 'ByteKart', greenleaf: 'GreenLeaf' };
const money = (bdt: number) => `BDT ${bdt.toLocaleString('en-US')}`;

function page(title: string, body: SafeHtml, staff?: Staff): SafeHtml {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<link rel="stylesheet" href="/staff/style.css">
</head>
<body>
${staff && html`<header>
<strong>${BRAND_NAMES[staff.brand] ?? staff.brand}</strong>
<nav><a href="/staff">To do</a> <a href="/staff/outbox">Messages sent</a> <a href="/staff/audit">History</a> <a href="/staff/reports">Daily report</a> <a href="/staff/policies">Policies</a> <a href="/staff/test-customers">Test customers</a></nav>
<form method="post" action="/staff/logout">${csrf(staff)}<span>${staff.username}</span> <button>Log out</button></form>
</header>`}
<main>
<h1>${title}</h1>
${body}
</main>
</body>
</html>`;
}

const csrf = (staff: Staff) => html`<input type="hidden" name="csrf" value="${staff.csrfToken}">`;
const notice = (n: Notice | null) => n && html`<p class="${n.good ? 'good' : 'bad'}" role="status">${n.text}</p>`;
const fact = (name: string, value: string | null | undefined) => value && html`<div><dt>${name}</dt><dd>${value}</dd></div>`;

export function loginPage(wrong?: string): SafeHtml {
  return page('Staff login', html`
${wrong && notice({ good: false, text: wrong })}
<form method="post" action="/staff/login" class="card">
<label for="username">Username</label>
<input id="username" name="username" autocomplete="username" autocapitalize="none" required>
<label for="password">Password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required>
<button class="main">Log in</button>
</form>`);
}

export function errorPage(text: string): SafeHtml {
  return page('That did not work', html`<p class="bad">${text}</p><p><a href="/staff">Open the list</a></p>`);
}

export function listPage(staff: Staff, refunds: RefundRow[], tasks: TaskRow[], news: Notice | null, report?: ReportRow): SafeHtml {
  return page('To do', html`
${notice(news)}
${report && reportWarning(report)}
<h2>Refunds (${refunds[0]?.waiting ?? 0})</h2>
${oldestOnly(refunds)}
${refunds.length ? refunds.map((r) => refundCard(staff, r)) : html`<p>No refund needs you.</p>`}
<h2>Tasks (${tasks[0]?.waiting ?? 0})</h2>
${oldestOnly(tasks)}
${tasks.length ? tasks.map((t) => taskCard(staff, t)) : html`<p>No open task.</p>`}`, staff);
}

const oldestOnly = (cards: { waiting: number }[]) =>
  cards[0] && cards[0].waiting > cards.length && html`<p>These are the oldest ${cards.length}. The next ones appear when these are done.</p>`;

function orderFacts(o: OrderFacts): SafeHtml {
  return html`
${fact('Item', o.item)}
${fact('Payment', o.payment === 'COD' ? 'Cash on delivery' : o.payment)}
${fact('Order status', o.item && (o.order_status ?? 'unknown'))}
${fact('Order date', o.item && (o.order_date ?? 'unknown'))}
${fact('New address', o.address)}`;
}

function warnings(o: OrderFacts): SafeHtml {
  return html`
${o.problems?.length ? html`<p class="warn">Problem in the order data: ${o.problems.map((p) => PROBLEM_WORDS[p] ?? p).join(', ')}</p>` : null}
${o.message && html`<p>The customer wrote:</p><blockquote>${o.message}</blockquote>`}`;
}

function refundCard(staff: Staff, r: RefundRow): SafeHtml {
  return html`<article class="card">
<h3>${r.order_id}: ${money(r.amount_bdt)}</h3>
<p class="state">${STATE_WORDS[r.state]}</p>
${r.may_already_be_paid && html`<p class="warn">The money may already be with the customer. Check with the payment provider before you decide.</p>`}
<dl>
${fact('Why', r.reason)}
${fact('Note', r.note)}
${fact('Customer', r.phone)}
${orderFacts(r)}
${fact('Asked on', when(r.created_at))}
${fact('Approved by', r.approved_by)}
</dl>
${warnings(r)}
${laterMessages(r)}
${historyLink(r.order_id)}
${refundForms(staff, r)}
</article>`;
}

/** The customer may have changed their mind since. Whoever decides about money has to see that. */
function laterMessages(r: RefundRow): SafeHtml | null {
  if (!r.later.length) return null;
  return html`<p class="warn">The customer wrote again after this${r.later_count > r.later.length && html`. Here are the last ${r.later.length} of ${r.later_count} messages`}:</p>
${r.later.map((m) => html`<blockquote>${m.text}<br><small>${when(new Date(m.at))}</small></blockquote>`)}`;
}

const historyLink = (id: string | null) => id && html`<p><a href="/staff/audit?q=${encodeURIComponent(id)}">Who decided what: history of ${id}</a></p>`;

const LANGUAGE_WORDS = { bangla: 'Bangla', banglish: 'Banglish', english: 'English' };

const reasonLabel = (language: Language) => `Reason (the customer reads this, so write it kindly, in ${LANGUAGE_WORDS[language]})`;

function refundForms(staff: Staff, r: RefundRow): SafeHtml {
  switch (r.state) {
    case 'awaiting_approval': return html`<div class="actions">
${refundForm(staff, r, 'approve', 'Approve')}
${refundForm(staff, r, 'reject', 'Reject', reasonLabel(r.language))}
</div>`;
    case 'needs_review': return html`<div class="actions">
${refundForm(staff, r, 'try-again', 'Try again')}
${refundForm(staff, r, 'reject', 'Reject', reasonLabel(r.language))}
${refundForm(staff, r, 'settle', 'Settle by hand', 'How was the money paid?')}
</div>`;
    // The worker still owns this refund, so a click here could only do harm.
    default: return html`<p class="warn">This is taking longer than 10 minutes. The system keeps trying, so there is nothing to click.</p>`;
  }
}

function refundForm(staff: Staff, r: RefundRow, action: RefundAction, button: string, textLabel?: string): SafeHtml {
  const id = `${action}-${r.order_id}`; // a label needs an ID that is there only once
  return html`<form method="post" action="/staff/refunds/${encodeURIComponent(r.order_id)}/${action}">
${csrf(staff)}
${textLabel && html`<label for="${id}">${textLabel}</label><input id="${id}" name="text" maxlength="${MAX_TEXT}" required>`}
${r.photo_to_check && (action === 'approve' || action === 'try-again') && html`<label><input type="checkbox" name="photo_checked" value="yes" required> I checked the customer’s photo</label>`}
<button class="${action === 'approve' ? 'main' : ''}">${button}</button>
</form>`;
}

function taskCard(staff: Staff, t: TaskRow): SafeHtml {
  return html`<article class="card">
<h3>${t.kind.replaceAll('_', ' ')}${t.order_id && `: ${t.order_id}`}</h3>
<dl>
${fact('Note', t.note)}
${fact('Customer', t.phone)}
${orderFacts(t)}
${fact('Total', t.total_bdt === null ? null : money(t.total_bdt))}
${fact('Opened on', when(t.created_at))}
</dl>
${warnings(t)}
${historyLink(t.order_id ?? t.event_id)}
${t.is_open_return ? returnForms(staff, t)
    : html`<div class="actions"><form method="post" action="/staff/tasks/${t.id}/done">${csrf(staff)}<button class="main">Done</button></form></div>`}
</article>`;
}

/** No "Done" here: the customer waits for money or for a reason. */
function returnForms(staff: Staff, t: TaskRow): SafeHtml {
  return html`<div class="actions">
<form method="post" action="/staff/tasks/${t.id}/received">${csrf(staff)}<button class="main">Received: item is here and in order</button></form>
<form method="post" action="/staff/tasks/${t.id}/refuse">
${csrf(staff)}
<label for="refuse-${t.id}">${reasonLabel(t.language ?? 'english')}</label><input id="refuse-${t.id}" name="text" maxlength="${MAX_TEXT}" required>
<button>Don’t accept</button>
</form>
</div>`;
}

function reportWarning(r: ReportRow): SafeHtml | null {
  const text = r.problems.length ? `${r.problems.length} refund${r.problems.length === 1 ? '' : 's'} in the daily report of ${r.day} need${r.problems.length === 1 ? 's' : ''} a check.`
    : r.late ? `There is no daily refund report since ${r.day}.` : null;
  return text ? html`<p class="bad">${text} <a href="/staff/reports">Open the daily report</a></p>` : null;
}

const PROBLEM_KINDS: Record<ProblemKind, string> = {
  paid_twice: 'The provider paid more than once',
  paid_not_confirmed: 'The provider paid, but this refund is not confirmed here',
  not_at_provider: 'Confirmed here, but the provider shows no payment',
  other_payment: 'The provider shows another amount or another payment number',
  not_finished: 'Still not finished after more than an hour',
};

export function reportsPage(staff: Staff, reports: ReportRow[]): SafeHtml {
  return page('Daily refund report', html`
<p>Every morning from 06:00 the system asks the payment provider what it paid for each refund of the last 7 days and each unfinished one. It changes nothing: you decide what to do. It cannot see payments for orders that have no refund here.</p>
${reports.length ? reports.map(reportCard) : html`<p>No report yet.</p>`}`, staff);
}

function reportCard(r: ReportRow): SafeHtml {
  return html`<article class="card">
<h3>${r.day}</h3>
<p class="${r.problems.length ? 'bad' : 'good'}">${r.problems.length ? `To check: ${r.problems.length}` : 'Everything matches'}</p>
<dl class="wide">
${fact('Refunds checked', String(r.checked))}
${fact('Confirmed by us', money(r.confirmed_bdt))}
${fact('Paid by the provider', money(r.provider_bdt))}
</dl>
${r.problems.map((p: Problem) => html`<p class="warn"><strong>${p.order_id}</strong>: ${PROBLEM_KINDS[p.kind] ?? p.kind}. Ours ${money(p.ours_bdt)}, provider ${money(p.provider_bdt)}.</p>${historyLink(p.order_id)}`)}
</article>`;
}

export function outboxPage(staff: Staff, rows: OutboxRow[]): SafeHtml {
  return page('Messages sent', html`
<p>The last 100 messages that the system sent to customers later, such as “your refund is confirmed”.</p>
${rows.length ? rows.map((m) => html`<article class="card">
<h3>${m.phone}</h3>
<blockquote>${m.body}</blockquote>
<dl>${fact('Order', m.order_id)}${fact('Kind', m.kind.replaceAll('_', ' '))}${fact('Sent on', when(m.created_at))}</dl>
</article>`) : html`<p>No message yet.</p>`}`, staff);
}

/** Actions as they are saved in the audit. An unknown one is shown as it is. */
const ACTION_WORDS: Record<string, string> = {
  answer: 'Answered', to_person: 'Gave it to a person', cancel: 'Cancelled the order', address_change: 'Changed the address',
  refund_request: 'Opened a refund request', refund_pause: 'Stopped the refund: the customer changed their mind', gave_up: 'Could not answer, so a person got it',
  refund_approved: 'Approved the refund', refund_rejected: 'Rejected the refund', refund_retried: 'Sent the refund again', refund_settled_by_hand: 'Settled the refund by hand',
  refund_paused: 'Paused the refund', refund_confirmed: 'The refund is confirmed', refund_needs_review: 'The refund needs a person',
  task_done: 'Closed a task', policy_added: 'Added a policy version', test_customer_created: 'Made a test customer',
};

function whoDid({ actor_type: type, actor }: AuditRow): string {
  if (type === 'staff') return `${actor} (staff)`;
  if (type === 'worker') return 'the system (refund worker)';
  return actor === 'rules mode' ? 'the system (word rules, no AI model)' : `the system (${actor})`;
}

/** `found` is empty when the search was something we don't look up, such as a phone number. */
export function auditPage(staff: Staff, search: string, found: AuditPage | null): SafeHtml {
  return page('History', html`
<p>Who or what decided, when, and with which facts. Newest first. Neither staff nor the app can change or delete these entries.</p>
<form method="get" action="/staff/audit" class="card">
<label for="q">Order ID or event ID</label>
<input id="q" name="q" value="${search}" maxlength="100" autocapitalize="none" spellcheck="false">
<button class="main">Search</button>
</form>
${!found ? notice({ good: false, text: 'Search for an order ID or an event ID. Phone numbers are not allowed here, because the search is part of the web address.' })
    : found.rows.length ? found.rows.map(auditCard) : html`<p>Nothing found.</p>`}
${found?.older && html`<p><a href="/staff/audit?q=${encodeURIComponent(search)}&amp;before=${found.older}">Older entries</a></p>`}`, staff);
}

function auditCard(a: AuditRow): SafeHtml {
  const policy = a.policy_version && `version ${a.policy_version}${a.policy_starts_at ? `, from ${when(a.policy_starts_at)}` : ''}`;
  return html`<article class="card">
<h3>${ACTION_WORDS[a.action] ?? a.action.replaceAll('_', ' ')}${a.order_id && `: ${a.order_id}`}</h3>
<p class="state">${when(a.at)}, by ${whoDid(a)}</p>
<dl>
${fact('Customer', a.phone)}
${fact('Event', a.event_id)}
${fact('Policy', policy || null)}
${fact('Read by', a.model === 'rules' ? null : a.model && `${a.model}${a.prompt_version ? `, prompt ${a.prompt_version}` : ''}`)}
</dl>
${a.text && html`<p>The customer wrote:</p><blockquote>${a.text}</blockquote>`}
${a.reply && html`<p>We answered:</p><blockquote>${a.reply}</blockquote>`}
<details><summary>All facts it was based on</summary><pre>${JSON.stringify(a.inputs, null, 2)}</pre></details>
</article>`;
}

export function testCustomersPage(staff: Staff, customers: TestCustomer[]): SafeHtml {
  return page('Test customers', html`
<p>Makes a new phone number with four orders of today. One is delivered, so you can try a return. Use the number as “from” in a webhook message.</p>
<form method="post" action="/staff/test-customers">${csrf(staff)}<button class="main">New test customer</button></form>
${customers.map((c) => html`<article class="card">
<h3>${c.phone}</h3>
<ul>${c.orders.map((o) => html`<li>${o.order_id}: ${o.item}, ${money(o.total_bdt)}, ${o.payment === 'COD' ? 'cash on delivery' : `paid by ${o.payment}`}${o.status === 'delivered' && ', delivered'}</li>`)}</ul>
<p>Made by ${c.actor} on ${when(c.at)}</p>
</article>`)}`, staff);
}

export function policiesPage(staff: Staff, versions: PolicyRow[], news: Notice | null): SafeHtml {
  return page('Policies', html`
${notice(news)}
<form method="post" action="/staff/policies" class="card">
${csrf(staff)}
<h2>Add a version</h2>
<label for="starts_on">First day (from 00:00, Bangladesh time)</label>
<input id="starts_on" name="starts_on" type="date" required>
<label for="changes">Only the settings that change, as JSON</label>
<textarea id="changes" name="changes" maxlength="${MAX_CHANGES}" placeholder="${EXAMPLE}" spellcheck="false" aria-describedby="changes-help" required></textarea>
<p id="changes-help">Example: <code>${EXAMPLE}</code>. All other settings stay as they are on that day. Write null to remove a rule: then a person decides.</p>
<button class="main">Add version</button>
</form>
${versions.length ? versions.map(policyCard) : html`<p>No version yet, so a person decides everything.</p>`}`, staff);
}

const EXAMPLE = '{"return_days": 14, "return_days_sale": null}';

function policyCard(p: PolicyRow): SafeHtml {
  // Values are shown as JSON, so they can be copied into the form.
  return html`<article class="card">
<h3>Version ${p.version}, from ${when(p.starts_at)}</h3>
${p.in_force && html`<p class="good">In force now</p>`}
<p class="state">Added by ${p.created_by} on ${when(p.created_at)}</p>
<dl class="wide">${SETTING_NAMES.map((name) => html`
<div><dt>${name}</dt><dd>${p.settings[name] === null ? 'silent: a person decides' : JSON.stringify(p.settings[name])}</dd></div>`)}
</dl>
</article>`;
}
