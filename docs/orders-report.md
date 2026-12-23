# Orders file: what we cleaned and what we could not decide

Written by `npm run orders:report` from the same code that imports the orders. Do not edit it by hand.
Line numbers count the header as line 1. Phone numbers show only their last three digits.

## Totals

| Group | Rows | What it means |
| --- | --- | --- |
| Clean | 20 | Stored as sent |
| Fixed | 136 | Only the format changed, never the meaning |
| Rejected | 1 | Not stored |
| Undecided | 28 | Needs a person. The agent changes nothing on these orders |
| **All** | **185** |  |

## What we fixed

One row can need both fixes. The last column leaves out rows that are rejected or undecided for another reason.

| Fix | All rows | Rows in the Fixed group |
| --- | --- | --- |
| Phone written as +8801XXXXXXXXX | 134 | 111 |
| Date written as YYYY-MM-DD, read day first | 107 | 92 |

## Rejected

| Line | Order | Why |
| --- | --- | --- |
| 182 | Aurora ORD-1010 | Exact copy of line 12, which is kept |

## Undecided

The agent still tells the customer what the file does say. For a change, it opens a task for a person.

| Line | Order | Phone | Why | What the agent will refuse to do |
| --- | --- | --- | --- | --- |
| 7 | Aurora ORD-1005 | +880*******552 | The total is below zero: BDT -13,600. It may be a reversal of Aurora ORD-1044 | Cancel, change the address, open a return or refund: the amount cannot be trusted |
| 12 | Aurora ORD-1010 | +880*******241 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |
| 14 | Aurora ORD-1012 | +880*******221 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |
| 25 | Aurora ORD-1023 | +880*******483 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |
| 34 | Aurora ORD-1032 | +880*******626 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |
| 36 | Aurora ORD-1034 | +880*******700 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |
| 47 | Aurora ORD-1045 | +880*******446 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |
| 48 | Aurora ORD-1046 | +880*******519 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |
| 50 | Aurora ORD-1048 | +880*******482 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |
| 58 | Aurora ORD-1056 | +880*******871 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |
| 72 | ByteKart ORD-1010 | +880*******097 | The date is impossible or unreadable: 31/11/2026 | Cancel, change the address, open a return or refund: it cannot count the days |
| 76 | ByteKart ORD-1014 | +880*******552 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |
| 77 | ByteKart ORD-1015 | +880*******552 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |
| 82 | ByteKart ORD-1020 | +880*******116 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |
| 83 | ByteKart ORD-1021 | +880*******417 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |
| 94 | ByteKart ORD-1032 | +880*******626 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |
| 96 | ByteKart ORD-1034 | +880*******836 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |
| 98 | ByteKart ORD-1036 | +880*******661 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |
| 109 | ByteKart ORD-1047 | +880*******582 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |
| 111 | ByteKart ORD-1049 | +880*******446 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |
| 130 | GreenLeaf ORD-1008 | +880*******661 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |
| 137 | GreenLeaf ORD-1015 | +880*******116 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |
| 138 | GreenLeaf ORD-1016 | +880*******294 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |
| 152 | GreenLeaf ORD-1030 | +880*******310 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |
| 162 | GreenLeaf ORD-1040 | +880*******312 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |
| 164 | GreenLeaf ORD-1042 | +880*******302 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |
| 166 | GreenLeaf ORD-1044 | +880*******302 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |
| 174 | GreenLeaf ORD-1052 | +880*******894 | The status is empty | Cancel, change the address, open a return or refund: every rule depends on the status |

**Aurora ORD-1005 may be a reversal of Aurora ORD-1044.** Same customer, item, quantity and day, with BDT -13,600 against BDT 13,600. It could also be a typing mistake. Please tell us which. Until then the agent changes neither: the money for Aurora ORD-1044 may already have gone back.

## Possible double orders

Same brand, customer, item, quantity, total and day under two order IDs. Both are kept. The agent changes neither until a person has looked.

| Line | Order | Phone | Item | Total | Date | Payment |
| --- | --- | --- | --- | --- | --- | --- |
| 76 | ByteKart ORD-1014 | +880*******552 | 3 x 27-inch monitor | BDT 73,500 | 2026-12-05 | card |
| 77 | ByteKart ORD-1015 | +880*******552 | 3 x 27-inch monitor | BDT 73,500 | 2026-12-05 | card |
| 112 | ByteKart ORD-1050 | +880*******938 | 2 x Wireless earbuds | BDT 4,700 | 2026-12-17 | bKash |
| 118 | ByteKart ORD-1056 | +880*******938 | 2 x Wireless earbuds | BDT 4,700 | 2026-12-17 | COD |

## What the file does not say

- **Delivery date.** Return windows count from delivery. If the order itself is recent enough, the window is certainly open. If not, a person decides.
- **Address.** The agent can save a new one, but cannot show the old one.
- **Sale or full price.** Aurora sale items have a shorter return window.
- **Refund history.** A cancelled prepaid order may already have been refunded, so a person checks first.
