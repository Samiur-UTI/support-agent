"""Counts the double refunds in the incident log. Every number in docs/postmortem.md comes from here.
Usage: python count_double_refunds.py <data pack>/incident/worker.log"""
import collections, datetime, sys

lines = []
for line in open(sys.argv[1], encoding="utf-8"):
    at, worker, event, *rest = line.split()
    lines.append((datetime.datetime.fromisoformat(at), worker, event, dict(x.split("=", 1) for x in rest)))

pays = collections.defaultdict(list)
receives = collections.defaultdict(list)
acks = collections.Counter()
acked_by = {}
for at, worker, event, f in lines:
    if event.startswith("payment."):
        pays[f["order"]].append((at, worker, event, f))
    if event == "queue.receive":
        receives[f["msg"]].append((at, worker, f["order"]))
    if event == "queue.ack":
        acks[f["msg"]] += 1
        acked_by[f["msg"]] = worker

print(f"{len(lines)} lines, {lines[0][0]:%H:%M:%S} to {lines[-1][0]:%H:%M:%S}, {len(pays)} orders, {len(receives)} messages")
groups = {"timeout, then retry": [], "two workers": []}
for order, events in sorted(pays.items()):
    requests = [e for e in events if e[2] == "payment.request"]
    errors = [e for e in events if e[2] == "payment.error"]
    answers = [e for e in events if e[2] == "payment.response"]
    if len(requests) < 2:
        continue
    amounts = {int(r[3]["amount"]) for r in requests}
    workers = {r[1] for r in requests}
    assert len(requests) == 2 and len(amounts) == 1 and all(a[3]["status"] == "200" for a in answers), order
    if errors:  # one worker, one lost answer, one answer
        assert len(errors) == 1 and len(answers) == 1 and len(workers) == 1, order
        kind, seen = "timeout, then retry", f"no answer after {errors[0][3]['after']}, asked again {(requests[1][0] - errors[0][0]).seconds} s later"
    else:  # two workers, two answers
        assert len(answers) == 2 and len(workers) == 2, order
        kind, seen = "two workers", "paid by " + " and ".join(f"{r[1]} at {r[0]:%H:%M:%S}" for r in requests)
    groups[kind].append((order, amounts.pop(), seen))

for kind, found in groups.items():
    print(f"\n{kind}: {len(found)} orders, BDT {sum(f[1] for f in found):,}")
    for order, amount, seen in found:
        print(f"  {order}  {amount:>5,}  {seen}")
print(f"\ntotal: {sum(len(g) for g in groups.values())} orders, BDT {sum(f[1] for g in groups.values() for f in g):,}")

slow = [(f["msg"], int(f["latency_ms"])) for _, _, event, f in lines if event == "llm.done"]
print(f"\nmodel: slowest normal answer {max(ms for _, ms in slow if ms < 30_000):,} ms; over 30 s: {[s for s in slow if s[1] >= 30_000]}")
again = {m: r for m, r in receives.items() if len(r) > 1}
print(f"given out twice by the queue: {', '.join(f'{r[0][2]} after {(r[1][0] - r[0][0]).seconds} s' for r in again.values())}")
first_marked = sum(pays[r[0][2]][0][1] == acked_by.get(m) for m, r in again.items())
print(f"of those {len(again)}, the worker that paid first marked the message as done: {first_marked}")
several = [o for o, n in collections.Counter(r[0][2] for r in receives.values()).items() if n > 1]
print(f"orders with more than one message: {several or 'none'}; messages never finished: {[m for m in receives if not acks[m]] or 'none'}")
errors = collections.Counter(e[3]["error"] for p in pays.values() for e in p if e[2] == "payment.error")
print(f"payment errors: {dict(errors)}; log lines that look like an alert: {sum(e in ('alert', 'warning') for _, _, e, _ in lines)}")
print(f"every order paid once would be BDT {sum(int(p[0][3]['amount']) for p in pays.values()):,}")
