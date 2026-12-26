"""Runs pr/refund.py against the client's payment mock. Every "I ran it" in docs/code-review.md comes from here.
Usage: pip install requests, then: python run_refund_pr.py <data pack>
Nothing in the data pack is changed. The database is a temporary copy."""
import contextlib, csv, io, os, pathlib, sqlite3, subprocess, sys, tempfile, threading, time
import requests

PACK = pathlib.Path(sys.argv[1]).resolve()
PORT = "9777"
PROVIDER = f"http://127.0.0.1:{PORT}"
ORIGINAL = (PACK / "pr" / "refund.py").read_text(encoding="utf-8").replace("https://payments.example.com", PROVIDER)
# The same code with only the field names corrected (comment 2), to see what the next problem would be.
FIXED = ORIGINAL.replace('json={"order": order_id, "amount": amount}', 'json={"tenant": tenant, "order_id": order_id, "amount_bdt": amount}')
assert FIXED != ORIGINAL
ROWS = list(csv.DictReader(open(PACK / "orders.csv", encoding="utf-8")))
codes, real_post = [], requests.post
lose_answers = 0  # how many answers get lost after the provider has paid


def post(*args, **kwargs):
    global lose_answers
    while True:  # the mock refuses 25% at random and stalls on others; only a real answer counts here
        answer = real_post(*args, **kwargs)
        if answer.status_code not in (429, 500):
            break
    if answer.status_code == 200 and lose_answers:
        lose_answers -= 1
        codes.append("paid, answer lost")
        raise requests.ConnectionError("lost")
    codes.append(answer.status_code)
    return answer


requests.post = post


def paid(order):
    return len(requests.get(f"{PROVIDER}/refunds", params={"order_id": order}).json()["refunds"])


def run(label, calls, source=ORIGINAL, at_once=False):
    """Each case has a fresh database. `calls` are the arguments of refund(), one after another or at once."""
    os.chdir(tempfile.mkdtemp())
    db = sqlite3.connect("shop.db")
    db.execute("create table orders (order_id, tenant, total_bdt, status)")
    db.executemany("insert into orders values (?, ?, ?, ?)", [(r["order_id"], r["tenant"], r["total_bdt"], r["status"]) for r in ROWS])
    db.commit()
    codes.clear()
    module, results, printed = {}, [], io.StringIO()
    exec(compile(source, "refund.py", "exec"), module)
    before = paid(calls[0][1])

    def one(args):
        try:
            results.append(module["refund"](*args[:3], **(args[3] if len(args) > 3 else {}))["status"])
        except Exception as e:
            results.append(type(e).__name__)

    with contextlib.redirect_stdout(printed):
        threads = [threading.Thread(target=one, args=(c,)) for c in calls]
        for t in threads:
            t.start()
            if not at_once:
                t.join()
        for t in threads:
            t.join()
    marked = db.execute("select count(*) from orders where status = 'refunded'").fetchone()[0]
    print(f"{label}\n    returned {results}; provider answered {codes}; paid {paid(calls[0][1]) - before} times; "
          f"{marked} of {len(ROWS)} orders marked refunded; key printed: {'sk_live' in printed.getvalue()}")


mock = subprocess.Popen([sys.executable, str(PACK / "mock_payments.py")], env={**os.environ, "PORT": PORT}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    for _ in range(100):
        with contextlib.suppress(requests.ConnectionError):
            requests.get(f"{PROVIDER}/refunds")
            break
        time.sleep(0.1)
    print("--- as sent for review")
    run("a normal order", [("aurora", "ORD-1001", 500)])
    run("an order that does not exist", [("aurora", "ORD-9999", 500)])
    run("SQL in the order ID", [("aurora", "x' OR '1'='1", 500)])
    run("50,000 without approval", [("aurora", "ORD-1001", 50000)])
    run("50,000 with approved='no'", [("aurora", "ORD-1001", 50000, {"approved": "no"})])
    run("50,000 with approved=None", [("aurora", "ORD-1001", 50000, {"approved": None})])
    run("amount 'nan'", [("aurora", "ORD-1001", "nan")])
    run("amount -500", [("aurora", "ORD-1001", -500)])
    print("\n--- with the field names corrected")
    lose_answers = 2
    run("two answers get lost", [("bytekart", "ORD-1001", 500)], FIXED)
    run("the same refund twice, one after the other", [("bytekart", "ORD-1002", 500)] * 2, FIXED)
    run("the same refund twice, at once", [("bytekart", "ORD-1003", 500)] * 2, FIXED, at_once=True)
    run("6,000 split into three", [("bytekart", "ORD-1004", 2000)] * 3, FIXED)
    run("an order that does not exist", [("bytekart", "ORD-9999", 500)], FIXED)
    run("amount -500", [("bytekart", "ORD-1005", -500)], FIXED)
finally:
    mock.terminate()

print("\n--- one connection shared by two threads (comment 10)")
os.chdir(tempfile.mkdtemp())
shared = sqlite3.connect("shop.db", check_same_thread=False)
shared.execute("create table orders (order_id, status)")
shared.execute("insert into orders values ('A', 'placed')")
shared.commit()
shared.execute("update orders set status = 'half finished' where order_id = 'A'")
other = threading.Thread(target=shared.commit)  # another call finishes at this moment
other.start()
other.join()
shared.rollback()  # the first call fails and wants to undo its change
print(f"    after the rollback the status is: {shared.execute('select status from orders').fetchone()[0]!r}")
shared.close()
