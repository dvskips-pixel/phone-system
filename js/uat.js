(function () {
'use strict';

let _DATA, _LEDGER, _ENGINE;
if (typeof module !== 'undefined' && module.exports) {
  _DATA = require('./data');
  _LEDGER = require('./ledger');
  _ENGINE = require('./engine');
} else {
  _DATA = window.SpectrumData || window.AwamuData;
  _LEDGER = window.SpectrumLedger || window.AwamuLedger;
  _ENGINE = window.SpectrumEngine || window.AwamuEngine;
}


const { KES, money, D, buildSchedule, normPhone, makeImei, luhnOk } = _LEDGER;
const { Engine, setupCatalogue, runFlow, payInst } = _ENGINE;

function world(date = '2026-10-14') {
  const e = new Engine(Engine.blank(date));
  const w = setupCatalogue(e, { devicesPer: 4 });
  return { e, ...w, P: (c, m) => w.prices[`${c}:${m}`] };
}

const A15 = 'GAL-A15-128';
const ok = (c, m) => { if (!c) throw new Error(m || 'Assertion failed'); };
const eq = (a, b, m) => { if (a !== b) throw new Error(`${m || 'Mismatch'}: expected ${b}, got ${a}`); };
const throws = (fn, re, m) => {
  try {
    fn();
  } catch (x) {
    if (re && !re.test(x.message)) throw new Error(`${m || 'Wrong error'}: "${x.message}"`);
    return x;
  }
  throw new Error(m || 'Expected an error but none was raised');
};
const lease = (e, a) => e.leaseOfApp(e.app(a.id));
const stkDeposit = w => { const a = runFlow(w.e, { customerId: w.cust[0].id, pricingId: w.P(A15, 6), stop: 'stk' }); return a; };
const active = (w, i = 0) => { const a = runFlow(w.e, { customerId: w.cust[i].id, pricingId: w.P(A15, 6) }); return lease(w.e, a); };
const cashSum = (e, L) => e.entries(L).reduce((s, x) => s + x.cash, 0);

const TESTS = [
  { id: 'TC-001', title: 'Calculate a six-month lease', input: 'Total KES 36,000; deposit KES 6,000; 6 installments', expected: 'Balance KES 30,000; each installment KES 5,000; total reconciles to KES 36,000.', run() {
    const w = world(); const o = w.e.buildOffer(w.e.pricing(w.P(A15, 6)));
    eq(o.balance, KES(30000), 'balance'); eq(o.installments.length, 6, 'count'); ok(o.installments.every(x => x === KES(5000)), 'each installment is 5,000');
    eq(o.deposit + o.installments.reduce((a, b) => a + b, 0), KES(36000), 'reconciliation'); } },
  { id: 'TC-002', title: 'Reject an invalid deposit', input: 'Deposit is negative or equal to/exceeds total price', expected: 'Validation blocks activation of the product or submission of the invalid lease terms.', run() {
    const w = world(); w.e.role = 'Product Admin';
    for (const dep of [KES(-500), KES(36000), KES(40000)]) {
      const p = w.e.addPricing({ productId: A15, months: 9, total: KES(36000), depositType: 'fixed', depositValue: dep, from: '2026-01-01' });
      ok(w.e.validatePricing(p).length > 0, 'validation should flag deposit ' + dep);
      w.e.role = 'Super Admin'; throws(() => w.e.activatePricing(p.id), /Cannot activate/); w.e.role = 'Product Admin'; ok(p.status === 'Draft', 'stays draft');
    } } },
  { id: 'TC-003', title: 'Handle rounding differences', input: 'Balance KES 10,000 over 3 installments', expected: 'Schedule totals exactly KES 10,000; rounding difference lands on the final installment.', run() {
    const s = buildSchedule(KES(14000), KES(4000), 3); eq(s.reduce((a, b) => a + b, 0), KES(10000), 'sum');
    eq(s[0], 333333, 'first'); eq(s[1], 333333, 'second'); eq(s[2], 333334, 'final installment carries the extra cent'); } },
  { id: 'TC-004', title: 'Submit complete application', input: 'All required fields and documents are present', expected: 'Unique application reference is created and status becomes Submitted.', run() {
    const w = world(); const a = runFlow(w.e, { customerId: w.cust[0].id, pricingId: w.P(A15, 6), stop: 'submitted' });
    eq(a.status, 'Submitted'); ok(/^APP-\d{4}$/.test(a.ref), 'reference format');
    const b = runFlow(w.e, { customerId: w.cust[1].id, pricingId: w.P(A15, 6), stop: 'submitted' }); ok(a.ref !== b.ref, 'references are unique'); } },
  { id: 'TC-005', title: 'Block approval when KYC is incomplete', input: 'Required identity verification is pending', expected: 'Approval is blocked with a clear validation message.', run() {
    const w = world(); const a = runFlow(w.e, { customerId: w.cust[0].id, pricingId: w.P(A15, 6), stop: 'submitted' });
    w.e.role = 'Approver'; throws(() => w.e.decide(a.id, 'approve'), /checks are incomplete/);
    w.e.role = 'Credit/Risk Officer'; w.e.assess(a.id, KES(40000)); w.e.role = 'Approver';
    throws(() => w.e.decide(a.id, 'approve'), /KYC is pending/); eq(w.e.app(a.id).status, 'Under Review'); } },
  { id: 'TC-006', title: 'Attempt unauthorized approval', input: 'Sales Agent calls approval API', expected: 'Request is denied server-side and a security event is logged.', run() {
    const w = world(); const a = runFlow(w.e, { customerId: w.cust[0].id, pricingId: w.P(A15, 6), stop: 'review' });
    w.e.role = 'Sales Agent'; throws(() => w.e.decide(a.id, 'approve'), /Permission denied/);
    eq(w.e.app(a.id).status, 'Under Review', 'status unchanged'); ok(w.e.s.audit.some(x => x.kind === 'SECURITY' && x.action === 'DENIED'), 'security event logged'); } },
  { id: 'TC-007', title: 'Change catalogue price after signing', input: 'Admin updates product price after customer accepts agreement', expected: 'Existing signed agreement and payment schedule remain unchanged.', run() {
    const w = world(); const L = active(w); const before = JSON.stringify(L.terms), sched = JSON.stringify(L.installments);
    w.e.role = 'Product Admin'; const v2 = w.e.revisePricing(w.P(A15, 6), { total: KES(42000) }); w.e.role = 'Super Admin'; w.e.activatePricing(v2.id);
    eq(w.e.pricing(w.P(A15, 6)).status, 'Inactive', 'old version retired for new applications');
    eq(JSON.stringify(L.terms), before, 'terms'); eq(JSON.stringify(L.installments), sched, 'schedule'); eq(L.terms.total, KES(36000), 'signed total'); } },
  { id: 'TC-008', title: 'Allocate the same IMEI twice', input: 'Two applications attempt to reserve the same device', expected: 'Only one allocation succeeds; the other receives an availability error.', run() {
    const w = world(); const a = runFlow(w.e, { customerId: w.cust[0].id, pricingId: w.P(A15, 6), stop: 'accepted' }), b = runFlow(w.e, { customerId: w.cust[1].id, pricingId: w.P(A15, 6), stop: 'accepted' });
    const dev = w.e.freeDevice(A15); w.e.role = 'Inventory Officer'; w.e.reserveDevice(a.id, dev.id);
    throws(() => w.e.reserveDevice(b.id, dev.id), /not available/); eq(w.e.device(dev.id).applicationId, a.id, 'device stays with first application');
    throws(() => w.e.registerDevice({ imei: dev.imei, productId: A15 }), /already registered/, 'IMEI uniqueness'); } },
  { id: 'TC-009', title: 'Attempt handover before deposit', input: 'Deposit is Pending or Failed', expected: 'Handover is blocked and the device is not marked Issued.', run() {
    const w = world(); const { a, pay } = stkDeposit(w); w.e.role = 'Inventory Officer';
    throws(() => w.e.handover(a.id, { customerConfirmed: true }), /Handover blocked/); w.e.simResult(pay.id, 1032);
    throws(() => w.e.handover(a.id, { customerConfirmed: true }), /Handover blocked/);
    ok(w.e.device(w.e.app(a.id).deviceId).status === 'Reserved', 'device not issued'); ok(!w.e.leaseOfApp(w.e.app(a.id)).activationDate, 'lease not activated'); } },
  { id: 'TC-010', title: 'Successful deposit callback', input: 'Valid provider confirmation for the agreed amount', expected: 'One payment is posted; deposit is satisfied and handover eligibility updates.', run() {
    const w = world(); const { a, pay } = stkDeposit(w); w.e.simPay(pay.id); const L = lease(w.e, a);
    eq(w.e.entries(L).filter(x => x.type === 'PAYMENT').length, 1, 'one posting'); eq(w.e.depositOutstanding(L), 0, 'deposit satisfied'); eq(w.e.app(a.id).status, 'Ready for Handover'); } },
  { id: 'TC-011', title: 'Duplicate callback', input: 'Same successful callback delivered twice', expected: 'Only one ledger posting and one balance reduction occur.', run() {
    const w = world(); const { a, pay } = stkDeposit(w); const cb = w.e.simPay(pay.id); const L = lease(w.e, a);
    const ev = w.e.as('M-PESA (simulated)', () => w.e.receiveCallback(cb)); eq(ev.status, 'Duplicate');
    eq(w.e.entries(L).length, 1, 'ledger entries'); eq(w.e.outstanding(L), KES(30000), 'balance reduced once'); } },
  { id: 'TC-012', title: 'Failed STK Push', input: 'Provider returns a failed or cancelled outcome', expected: 'Payment is not posted and the required amount remains outstanding.', run() {
    const w = world(); const { a, pay } = stkDeposit(w); const L = lease(w.e, a);
    w.e.simResult(pay.id, 1032); eq(w.e.pay(pay.id).status, 'Cancelled'); eq(w.e.entries(L).length, 0, 'nothing posted'); eq(w.e.depositOutstanding(L), KES(6000));
    w.e.role = 'Customer'; const p2 = w.e.initiateStk({ appId: a.id, purpose: 'deposit' }); w.e.simResult(p2.id, 1); eq(w.e.pay(p2.id).status, 'Failed'); eq(w.e.depositOutstanding(L), KES(6000)); } },
  { id: 'TC-013', title: 'Amount mismatch', input: 'Callback amount differs from requested amount', expected: 'Transaction enters reconciliation review and is not automatically credited.', run() {
    const w = world(); const { a, pay } = stkDeposit(w); w.e.simPay(pay.id, { amount: KES(5000) }); const L = lease(w.e, a);
    eq(w.e.pay(pay.id).status, 'Quarantined'); eq(w.e.entries(L).length, 0, 'not credited'); ok(w.e.app(a.id).status !== 'Ready for Handover', 'not ready');
    w.e.role = 'Finance Officer'; throws(() => w.e.resolveQuarantine(pay.id, 'apply', ''), /reason/); } },
  { id: 'TC-014', title: 'Delayed callback', input: 'Request accepted but confirmation arrives later', expected: 'Payment remains unconfirmed until verification; later success is processed once.', run() {
    const w = world(); const { a, pay } = stkDeposit(w); const L = lease(w.e, a); w.e.advanceDays(1);
    eq(w.e.pay(pay.id).status, 'Pending'); eq(w.e.depositOutstanding(L), KES(6000), 'still unconfirmed');
    const cb = w.e.simPay(pay.id); eq(w.e.depositOutstanding(L), 0); w.e.as('M-PESA (simulated)', () => w.e.receiveCallback(cb)); eq(w.e.entries(L).length, 1, 'processed once'); } },
  { id: 'TC-015', title: 'Partial installment payment', input: 'KES 2,000 received against KES 5,000 due', expected: 'KES 2,000 is recorded; KES 3,000 remains outstanding.', run() {
    const w = world(); const L = active(w); w.e.simC2B({ ref: L.id, amount: KES(2000) });
    const i = L.installments[0]; eq(w.e.instOutstanding(L, i), KES(3000)); eq(w.e.instState(L, i).status, 'Partially Paid'); } },
  { id: 'TC-016', title: 'Overpayment', input: 'KES 6,000 received against KES 5,000 due', expected: 'The extra KES 1,000 is held as credit under policy and reconciled.', run() {
    const w = world(); const L = active(w); w.e.simC2B({ ref: L.id, amount: KES(6000) });
    eq(w.e.instOutstanding(L, L.installments[0]), 0); eq(w.e.creditBalance(L), KES(1000), 'credit held, not discarded');
    eq(cashSum(w.e, L), KES(12000), 'cash in = deposit + 6,000'); eq(w.e.totalPaid(L) + w.e.creditBalance(L), cashSum(w.e, L), 'allocations + credit = cash');
    w.e.advanceTo(L.installments[1].due); eq(w.e.creditBalance(L), 0, 'credit applied when next installment fell due'); eq(w.e.instOutstanding(L, L.installments[1]), KES(4000)); } },
  { id: 'TC-017', title: 'Apply grace-period rules', input: 'Installment remains unpaid through the configured grace period', expected: 'Overdue status and a single collections task appear at the defined cutoff.', run() {
    const w = world(); const L = active(w), i = L.installments[0]; const g = L.terms.graceDays;
    w.e.advanceTo(D.addDays(i.due, g)); eq(w.e.instState(L, i).status, 'Grace Period'); eq(w.e.s.tasks.length, 0, 'no task during grace');
    w.e.advanceDays(1); eq(w.e.instState(L, i).status, 'Overdue'); eq(w.e.s.tasks.filter(t => t.stage === 'Overdue follow-up').length, 1);
    w.e.advanceDays(3); eq(w.e.s.tasks.filter(t => t.stage === 'Overdue follow-up').length, 1, 'no duplicate task'); } },
  { id: 'TC-018', title: 'Stop reminders after payment', input: 'Full installment payment confirmed', expected: 'No further reminders are sent for that settled installment.', run() {
    const w = world(); const L = active(w), i = L.installments[0]; w.e.advanceDays(2); payInst(w.e, L, 1);
    w.e.advanceTo(D.addDays(i.due, 4)); const n = w.e.s.notifs.filter(x => x.instId === i.id);
    ok(n.length > 0, 'reminders were scheduled'); ok(n.every(x => x.status === 'Suppressed'), 'every reminder suppressed'); } },
  { id: 'TC-019', title: 'Reverse a successful payment', input: 'Provider reversal is confirmed', expected: 'A linked reversal entry is recorded and the balance is recalculated.', run() {
    const w = world(); const L = active(w); const p = payInst(w.e, L, 1); eq(w.e.outstanding(L), KES(25000));
    w.e.role = 'Finance Officer'; w.e.reversePayment(p.id, 'Safaricom confirmed reversal'); const rv = w.e.entries(L).find(x => x.type === 'REVERSAL');
    ok(rv && rv.reversalOf === w.e.pay(p.id).ledgerId, 'linked reversal'); eq(w.e.outstanding(L), KES(30000)); eq(w.e.pay(p.id).status, 'Reversed'); } },
  { id: 'TC-020', title: 'Attempt transfer with outstanding balance', input: 'Final installment or another contractual amount remains unpaid', expected: 'Ownership transfer is blocked.', run() {
    const w = world(); const L = active(w); for (let n = 1; n <= 5; n++) payInst(w.e, L, n);
    w.e.role = 'Finance Officer'; throws(() => w.e.completeOwnership(L.id), /blocked/); ok(w.e.device(L.deviceId).status === 'Issued', 'device still issued'); ok(!L.ownership, 'no ownership record'); } },
  { id: 'TC-021', title: 'Complete lease', input: 'All obligations settled and final checks pass', expected: 'The system issues the certificate, records the transfer once and closes the lease. With automatic transfer off, Finance completes it.', run() {
    const w = world(); const L = active(w); for (let n = 1; n <= 6; n++) payInst(w.e, L, n);
    eq(w.e.leaseStatus(L).status, 'Closed', 'system closes the lease after checks'); ok(/^CERT-/.test(L.ownership.certificate), 'certificate'); eq(L.ownership.by, 'System'); eq(w.e.device(L.deviceId).status, 'Customer-Owned');
    w.e.role = 'Finance Officer'; throws(() => w.e.completeOwnership(L.id), /already/, 'never transferred twice');
    const v = world(); v.e.role = 'Super Admin'; v.e.updateSettings({ autoOwnership: false }); const M = active(v); for (let n = 1; n <= 6; n++) payInst(v.e, M, n);
    eq(v.e.leaseStatus(M).status, 'Fully Paid'); v.e.role = 'Finance Officer'; v.e.completeOwnership(M.id); eq(v.e.leaseStatus(M).status, 'Closed'); eq(M.ownership.by, 'Finance Officer'); } },
  { id: 'TC-022', title: 'Change financial record', input: 'Authorized adjustment is submitted', expected: 'User, timestamp, reason, old/new values and required approval are retained.', run() {
    const w = world(); const L = active(w); w.e.role = 'Finance Officer';
    throws(() => w.e.requestAdjustment({ leaseId: L.id, type: 'waiver', target: L.installments[0].id, amount: KES(500), reason: '' }), /reason/);
    const a = w.e.requestAdjustment({ leaseId: L.id, type: 'waiver', target: L.installments[0].id, amount: KES(500), reason: 'Goodwill after network outage' });
    throws(() => w.e.decideAdjustment(a.id, true), /Permission denied/, 'requester cannot approve'); eq(w.e.instOutstanding(L, L.installments[0]), KES(5000), 'unchanged until approved');
    w.e.role = 'Finance Approver'; w.e.decideAdjustment(a.id, true); eq(w.e.instOutstanding(L, L.installments[0]), KES(4500));
    ok(a.before === KES(5000) && a.after === KES(4500) && a.requestedBy === 'Finance Officer' && a.decidedBy === 'Finance Approver' && a.reason, 'old/new, users, reason retained');
    ok(w.e.s.audit.some(x => x.action === 'ADJUST' && /Approved/.test(x.detail)), 'audit entry'); } },
  { id: 'TC-023', title: 'Reconcile dashboard totals', input: 'Compare dashboard collections against verified ledger entries', expected: 'Totals match under the documented accounting and date-filter rules.', run() {
    const w = world(); const L = active(w); payInst(w.e, L, 1); const p2 = payInst(w.e, L, 2); w.e.advanceDays(1); payInst(w.e, L, 3);
    w.e.role = 'Finance Officer'; w.e.reversePayment(p2.id, 'Reversal confirmed');
    const net = w.e.s.payments.filter(p => p.status === 'Success').reduce((s, p) => s + p.amount, 0); const m = w.e.s.date.slice(0, 7);
    eq(w.e.collectionsTotal(m + '-01', m + '-31'), net, 'ledger total equals verified successful payments'); eq(w.e.stats().collectedMonth, net, 'dashboard matches'); } },
  { id: 'TC-024', title: 'Database error after callback', input: 'Callback received but posting transaction initially fails', expected: 'Safe retry completes processing without losing or duplicating the payment.', run() {
    const w = world(); const { a, pay } = stkDeposit(w); const L = lease(w.e, a); w.e.s.sim.failNextPost = true; const cb = w.e.simPay(pay.id);
    const ev = w.e.s.events.find(x => x.payload === cb || x.payload.MpesaReceiptNumber === cb.MpesaReceiptNumber); eq(ev.status, 'Retry queued'); eq(w.e.entries(L).length, 0, 'nothing half-posted'); eq(w.e.pay(pay.id).status, 'Pending');
    w.e.role = 'Finance Officer'; w.e.retryEvent(ev.id); eq(ev.status, 'Processed'); eq(w.e.entries(L).length, 1, 'posted once'); throws(() => w.e.retryEvent(ev.id), /Only events/);
    w.e.as('M-PESA (simulated)', () => w.e.receiveCallback(cb)); eq(w.e.entries(L).length, 1, 'late duplicate does not double-post'); eq(w.e.depositOutstanding(L), 0); } },
  { id: 'TC-025', title: 'Automated score assists; the reviewer decides', input: 'Income is low enough that the score recommends Refer', expected: 'Approval needs a written reason; the decision record keeps user, date, time and the deviation.', run() {
    const w = world(); const a = runFlow(w.e, { customerId: w.cust[0].id, pricingId: w.P(A15, 6), income: KES(11000), stop: 'review' });
    const asm = w.e.app(a.id).assessment; eq(asm.recommendation, 'Refer'); ok(asm.score >= 55 && asm.score < 75, 'score in the referral band');
    w.e.role = 'Approver'; throws(() => w.e.decide(a.id, 'approve'), /advisory score/); w.e.decide(a.id, 'approve', 'Salary slip checked by phone with the employer.');
    const d = w.e.app(a.id).decisions.at(-1); ok(d.deviated && d.by === 'Approver' && d.reason && d.date && /^\d{4}-\d{2}-\d{2}T\d{2}:/.test(d.ts), 'record complete'); eq(w.e.app(a.id).status, 'Agreement Pending'); } },
  { id: 'TC-026', title: 'Policy hard stop cannot be approved over', input: 'Exposure after approval is above the risk limit', expected: 'Recommendation is Reject and approval is blocked for every role.', run() {
    const w = world(); w.e.role = 'Super Admin'; w.e.updateSettings({ exposureLimit: KES(30000) });
    const a = runFlow(w.e, { customerId: w.cust[0].id, pricingId: w.P(A15, 6), income: KES(40000), stop: 'review' }); const asm = w.e.app(a.id).assessment;
    eq(asm.recommendation, 'Reject'); ok(asm.hardStops.some(x => /exposure/.test(x)), 'exposure named');
    for (const r of ['Approver', 'Super Admin']) { w.e.role = r; throws(() => w.e.decide(a.id, 'approve', 'Override please'), /Policy blocks approval/); } } },
  { id: 'TC-027', title: 'All four decision outcomes with reasons', input: 'Hold, resume, request information, reject', expected: 'Each outcome needs a reason code and text, and is recorded with user and date.', run() {
    const w = world(); const a = runFlow(w.e, { customerId: w.cust[0].id, pricingId: w.P(A15, 6), stop: 'review' });
    w.e.role = 'Credit/Risk Officer'; throws(() => w.e.decide(a.id, 'hold', '', 'STOCK'), /explanation/); throws(() => w.e.decide(a.id, 'hold', 'Waiting', 'BAD'), /reason code/);
    w.e.decide(a.id, 'hold', 'Waiting for verification call', 'CALLBACK'); eq(w.e.app(a.id).status, 'On Hold');
    w.e.role = 'Approver'; throws(() => w.e.decide(a.id, 'approve', 'x'), /On Hold/);
    w.e.role = 'Credit/Risk Officer'; w.e.resumeHold(a.id, 'Call completed'); eq(w.e.app(a.id).status, 'Under Review');
    w.e.decide(a.id, 'info', 'Need a clearer M-PESA statement', 'DOCS_MISSING'); eq(w.e.app(a.id).status, 'More Information Required');
    w.e.role = 'Sales Agent'; w.e.uploadDoc(a.id, 'proofIncome', 'clear-statement.pdf', 700); w.e.submitApplication(a.id); eq(w.e.app(a.id).status, 'Submitted'); ok(w.e.app(a.id).review === null, 'documents must be verified again');
    w.e.role = 'Approver'; throws(() => w.e.decide(a.id, 'reject', '', 'FRAUD'), /explanation/); w.e.decide(a.id, 'reject', 'Statement does not match the ID holder', 'DOCS'); eq(w.e.app(a.id).status, 'Rejected');
    const out = w.e.app(a.id).decisions.map(d => d.outcome); ['On Hold', 'Hold lifted', 'More Information Required', 'Rejected'].forEach(o => ok(out.includes(o), o + ' recorded'));
    ok(w.e.app(a.id).decisions.every(d => d.by && d.date && d.ts), 'user, date and time on every record'); throws(() => w.e.registerCustomer({}), /./); } },
  { id: 'TC-028', title: 'Escalate beyond delegated limit', input: 'Lease total is above the Approver limit', expected: 'Approver is blocked and escalates; a Senior Approver can decide.', run() {
    const w = world(); w.e.role = 'Super Admin'; w.e.updateSettings({ approverLimit: KES(30000) });
    const a = runFlow(w.e, { customerId: w.cust[0].id, pricingId: w.P(A15, 6), stop: 'review' }); eq(w.e.requiredApprover(w.e.app(a.id)), 'Senior Approver');
    w.e.role = 'Approver'; throws(() => w.e.decide(a.id, 'approve', 'ok'), /Escalate it to a Senior Approver/); w.e.escalate(a.id, 'Total is above my delegated limit');
    eq(w.e.app(a.id).escalation.to, 'Senior Approver'); ok(w.e.app(a.id).decisions.at(-1).outcome === 'Escalated to Senior Approver', 'logged');
    w.e.role = 'Senior Approver'; w.e.decide(a.id, 'approve', 'Within senior limit'); eq(w.e.app(a.id).status, 'Agreement Pending'); } },
  { id: 'TC-029', title: 'Risk data is restricted', input: 'Sales Agent and Customer ask for the credit assessment', expected: 'Access is denied and logged; authorized roles can read it.', run() {
    const w = world(); const a = runFlow(w.e, { customerId: w.cust[0].id, pricingId: w.P(A15, 6), stop: 'review' });
    for (const r of ['Sales Agent', 'Customer', 'Inventory Officer']) { w.e.role = r; throws(() => w.e.getAssessment(a.id), /Permission denied/); }
    ok(w.e.s.audit.filter(x => x.kind === 'SECURITY').length >= 3, 'denials logged');
    for (const r of ['Credit/Risk Officer', 'Approver', 'Auditor', 'Compliance Officer']) { w.e.role = r; ok(w.e.getAssessment(a.id).score > 0, r); } } },
  { id: 'TC-030', title: 'Approval never triggers handover', input: 'Approved application with a reserved phone', expected: 'Handover stays blocked until both signatures and the deposit are confirmed, and is then a separate step.', run() {
    const w = world(); const a = runFlow(w.e, { customerId: w.cust[0].id, pricingId: w.P(A15, 6), stop: 'approved' }); eq(w.e.app(a.id).status, 'Agreement Pending');
    w.e.role = 'Inventory Officer'; const dev = w.e.freeDevice(A15); w.e.reserveDevice(a.id, dev.id); eq(w.e.device(dev.id).status, 'Reserved', 'reservation allowed after approval');
    throws(() => w.e.handover(a.id, { customerConfirmed: true }), /Handover blocked/);
    w.e.role = 'Customer'; w.e.acceptAgreement(a.id, { acknowledged: true, signature: w.cust[0].name }); w.e.role = 'Approver'; w.e.authorizeAgreement(a.id);
    w.e.role = 'Inventory Officer'; throws(() => w.e.handover(a.id, { customerConfirmed: true }), /Handover blocked/);
    w.e.role = 'Customer'; const p = w.e.initiateStk({ appId: a.id, purpose: 'deposit' }); w.e.simPay(p.id); eq(w.e.app(a.id).status, 'Ready for Handover');
    ok(w.e.device(dev.id).status === 'Reserved' && !lease(w.e, a).activationDate, 'still not handed over automatically');
    w.e.role = 'Inventory Officer'; w.e.handover(a.id, { customerConfirmed: true }); eq(w.e.app(a.id).status, 'Activated'); } },
  { id: 'TC-031', title: 'Reviewer must verify documents and terms', input: 'Approval attempted before documents and lease terms are confirmed', expected: 'Approval is blocked until both are confirmed.', run() {
    const w = world(); const a = runFlow(w.e, { customerId: w.cust[0].id, pricingId: w.P(A15, 6), stop: 'submitted' });
    w.e.role = 'Credit/Risk Officer'; w.e.verifyKyc(a.id, 'Verified', 'ok'); w.e.assess(a.id, KES(40000));
    w.e.role = 'Approver'; throws(() => w.e.decide(a.id, 'approve'), /documents and lease terms/);
    w.e.role = 'Credit/Risk Officer'; w.e.verifyReview(a.id, { documents: true, terms: false }); w.e.role = 'Approver'; throws(() => w.e.decide(a.id, 'approve'), /documents and lease terms/);
    w.e.role = 'Credit/Risk Officer'; w.e.verifyReview(a.id, { documents: true, terms: true }); w.e.role = 'Approver'; w.e.decide(a.id, 'approve'); eq(w.e.app(a.id).status, 'Agreement Pending'); } },
  { id: 'TC-032', title: 'Agreement contains every required section', input: 'Approved application with a reserved phone, then signed', expected: 'Parties, device with IMEI, duration, schedule, itemised total, payment, late, warranty, disputes, completion, cancellation, early settlement, termination and both signatures.', run() {
    const w = world(); const a = runFlow(w.e, { customerId: w.cust[0].id, pricingId: w.P(A15, 6), stop: 'approved' });
    w.e.role = 'Inventory Officer'; const dev = w.e.freeDevice(A15); w.e.reserveDevice(a.id, dev.id);
    w.e.role = 'Customer'; w.e.acceptAgreement(a.id, { acknowledged: true, signature: w.cust[0].name }); w.e.role = 'Approver'; w.e.authorizeAgreement(a.id);
    const g = w.e.app(a.id).agreement, ids = g.doc.sections.map(x => x.id);
    ['parties', 'device', 'term', 'schedule', 'charges', 'payment', 'late', 'warranty', 'dispute', 'completion', 'cancellation', 'early', 'termination'].forEach(k => ok(ids.includes(k), 'missing ' + k));
    const sec = id => g.doc.sections.find(x => x.id === id); ok(sec('device').rows.some(r => r[1] === dev.imei), 'IMEI shown once assigned'); ok(sec('parties').rows.some(r => r[1] === w.cust[0].name), 'customer identity');
    const ch = sec('charges').table; eq(ch.at(-1)[2], KES(36000), 'total payable'); ok(ch.some(r => r[1] === 'None' && r[2] === 0), 'no other charges itemised'); eq(sec('schedule').table.length, 7, 'deposit plus six installments');
    ok(/400200/.test(sec('payment').text) && /3 calendar days/.test(sec('late').text), 'clauses filled'); ok(g.customer && g.company && g.accepted, 'both signatures'); } },
  { id: 'TC-033', title: 'Agreement is versioned; changed terms need reapproval', input: 'Terms change after approval, before signing', expected: 'Old version is superseded, application returns to review, a new version is issued and must be accepted again.', run() {
    const w = world(); const a = runFlow(w.e, { customerId: w.cust[0].id, pricingId: w.P(A15, 6), income: KES(50000), stop: 'approved' }); eq(w.e.app(a.id).agreement.version, 1);
    w.e.role = 'Approver'; w.e.changeTerms(a.id, w.P(A15, 12)); let p = w.e.app(a.id); eq(p.status, 'Under Review'); ok(p.agreement === null, 'old agreement withdrawn'); eq(p.agreements[0].status, 'Superseded');
    w.e.role = 'Customer'; throws(() => w.e.acceptAgreement(a.id, { acknowledged: true, signature: w.cust[0].name }), /cannot be accepted/);
    w.e.role = 'Credit/Risk Officer'; w.e.verifyReview(a.id, { documents: true, terms: true }); w.e.role = 'Approver'; w.e.decide(a.id, 'approve', 'Reapproved on the new terms');
    p = w.e.app(a.id); eq(p.agreement.version, 2); eq(p.agreement.offerVersion, w.e.pricing(w.P(A15, 12)).version);
    w.e.role = 'Customer'; w.e.acceptAgreement(a.id, { acknowledged: true, signature: w.cust[0].name }); w.e.role = 'Approver'; w.e.authorizeAgreement(a.id);
    eq(lease(w.e, a).terms.total, KES(46800), 'lease uses the new signed terms'); eq(p.agreements.length, 1);
    w.e.role = 'Approver'; throws(() => w.e.changeTerms(a.id, w.P(A15, 6)), /signed/); } },
  { id: 'TC-034', title: 'Both parties must sign', input: 'Customer signs with a wrong name; company authorizes in either order', expected: 'Lease is created only after the customer\'s typed signature and a company authorization.', run() {
    const w = world(); const a = runFlow(w.e, { customerId: w.cust[0].id, pricingId: w.P(A15, 6), stop: 'approved' });
    w.e.role = 'Customer'; throws(() => w.e.acceptAgreement(a.id, { acknowledged: true, signature: 'Someone Else' }), /full name/); throws(() => w.e.acceptAgreement(a.id, { acknowledged: false, signature: w.cust[0].name }), /reviewed/);
    w.e.acceptAgreement(a.id, { acknowledged: true, signature: '  ' + w.cust[0].name.toUpperCase() + ' ' }); eq(w.e.app(a.id).status, 'Agreement Pending'); ok(!w.e.app(a.id).leaseId, 'no lease yet');
    throws(() => w.e.authorizeAgreement(a.id), /Permission denied/); w.e.role = 'Sales Agent'; throws(() => w.e.authorizeAgreement(a.id), /Permission denied/);
    w.e.role = 'Approver'; w.e.authorizeAgreement(a.id); eq(w.e.app(a.id).status, 'Deposit Pending'); ok(w.e.app(a.id).leaseId, 'lease created');
    const b = runFlow(w.e, { customerId: w.cust[1].id, pricingId: w.P(A15, 6), stop: 'approved' }); w.e.role = 'Approver'; w.e.authorizeAgreement(b.id); eq(w.e.app(b.id).status, 'Agreement Pending', 'company alone is not enough');
    w.e.role = 'Customer'; w.e.acceptAgreement(b.id, { acknowledged: true, signature: w.cust[1].name }); eq(w.e.app(b.id).status, 'Deposit Pending'); } },
  { id: 'TC-035', title: 'Payment history and fraud indicators', input: 'Existing customer in arrears re-applies; two customers upload the same file', expected: 'History shows the arrears and blocks eligibility; the identical file is flagged as a high-severity indicator.', run() {
    const w = world(); active(w, 0); w.e.advanceDays(40);
    const b = runFlow(w.e, { customerId: w.cust[0].id, pricingId: w.P('INF-H40I-128', 3), income: KES(30000), stop: 'review' }); const asm = w.e.app(b.id).assessment;
    ok(asm.hist.currentOverdue >= 1 && asm.hist.late >= 1, 'arrears visible in history'); ok(asm.hardStops.some(x => /eligibility/.test(x)), 'ineligible'); eq(asm.recommendation, 'Reject');
    w.e.role = 'Approver'; throws(() => w.e.decide(b.id, 'approve', 'please'), /Policy blocks approval/);
    w.e.role = 'Sales Agent'; const x = w.e.createApplication({ customerId: w.cust[1].id, pricingId: w.P(A15, 6) }), y = w.e.createApplication({ customerId: w.cust[2].id, pricingId: w.P(A15, 6) });
    w.e.uploadDoc(x.id, 'nationalId', 'scan.pdf', 400); w.e.uploadDoc(y.id, 'nationalId', 'scan.pdf', 400);
    ok(w.e.fraudFlags(w.e.app(y.id)).some(f => f.sev === 'high' && /identical/.test(f.text)), 'identical file flagged'); } },
  { id: 'TC-036', title: 'Permission matrix is configurable and protected', input: 'Super Admin grants and removes a permission; others try', expected: 'Only Super Admin can change it, changes are audited, and the admin cannot lock themselves out.', run() {
    const w = world(); const a = runFlow(w.e, { customerId: w.cust[0].id, pricingId: w.P(A15, 6), stop: 'review' });
    w.e.role = 'Sales Agent'; throws(() => w.e.setPermission('risk.view', 'Sales Agent', true), /Permission denied/); throws(() => w.e.getAssessment(a.id), /Permission denied/);
    w.e.role = 'Super Admin'; w.e.setPermission('risk.view', 'Sales Agent', true); w.e.role = 'Sales Agent'; ok(w.e.getAssessment(a.id), 'granted permission takes effect');
    w.e.role = 'Super Admin'; throws(() => w.e.setPermission('perms.manage', 'Super Admin', false), /must keep/); ok(w.e.s.audit.some(x => x.action === 'PERMISSIONS' && /Granted/.test(x.detail)), 'change audited');
    w.e.resetPermissions(); w.e.role = 'Sales Agent'; throws(() => w.e.getAssessment(a.id), /Permission denied/, 'reset restores the approved defaults'); } },
  { id: 'TC-037', title: 'Default matrix matches the business rules', input: 'Inspect the default permissions', expected: 'Reconciliation is Finance only, adjustments need a separate Finance Approver, and no person can confirm a payment.', run() {
    const p = world().e.s.perms; eq(p['payment.reconcile'].join(), 'Finance Officer'); eq(p['adjust.approve'].join(), 'Finance Approver'); eq(p['collections.record'].join(), 'Collections Officer'); eq(p['device.manage'].join(), 'Inventory Officer');
    ok(!p['customer.register'].includes('Super Admin') && !p['payment.initiate'].includes('Auditor'), 'no stray access'); ok(!('payment.confirm' in p), 'there is no manual payment confirmation permission');
    ok(p['audit.view'].includes('Compliance Officer') && p['audit.view'].includes('Auditor'), 'audit readers'); } },
  { id: 'TC-038', title: 'Verification service can record KYC', input: 'Credit officer runs the automated check', expected: 'KYC is recorded as done by the verification service; roles without the permission are refused.', run() {
    const w = world(); const a = runFlow(w.e, { customerId: w.cust[0].id, pricingId: w.P(A15, 6), stop: 'submitted' });
    w.e.role = 'Sales Agent'; throws(() => w.e.runKycService(a.id), /Permission denied/); w.e.role = 'Credit/Risk Officer'; w.e.runKycService(a.id);
    eq(w.e.cust(w.cust[0].id).kyc.by, 'KYC Service'); eq(w.e.cust(w.cust[0].id).kyc.status, 'Verified'); eq(w.e.app(a.id).status, 'Under Review'); } },
  { id: 'TC-039', title: 'Serial and IMEI history', input: 'A phone is registered, reserved, released, reserved again, issued and finally owned', expected: 'Every step sits on the IMEI history with date, user and event, in order.', run() {
    const w = world(); const a1 = runFlow(w.e, { customerId: w.cust[0].id, pricingId: w.P(A15, 6), stop: 'accepted' }); const dev = w.e.freeDevice(A15);
    w.e.role = 'Inventory Officer'; w.e.reserveDevice(a1.id, dev.id); w.e.role = 'Sales Agent'; w.e.cancelApplication(a1.id, 'Customer changed their mind');
    const L = lease(w.e, runFlow(w.e, { customerId: w.cust[1].id, pricingId: w.P(A15, 6), deviceId: dev.id })); for (let n = 1; n <= 6; n++) payInst(w.e, L, n);
    const h = w.e.device(dev.id).history, ev = h.map(x => x.event), at = k => ev.findIndex(x => x.startsWith(k));
    ['Registered into stock', 'Reserved for', 'Reservation released', 'Issued to', 'Ownership transferred'].forEach(k => ok(at(k) >= 0, 'missing: ' + k));
    ok(at('Registered') < at('Reserved for') && at('Reserved for') < at('Reservation released') && at('Reservation released') < at('Issued') && at('Issued') < at('Ownership'), 'in order'); ok(h.every(x => x.date && x.by && x.ts), 'date and user on every step'); } },
  { id: 'TC-040', title: 'Sales by agent, conversion and pending documents', input: 'Three agents and a self-service customer each start applications', expected: 'Counts, conversion rate and missing documents are attributed to the right agent.', run() {
    const w = world(); runFlow(w.e, { customerId: w.cust[0].id, pricingId: w.P(A15, 6), agent: 'Amina Wanjiku' });
    runFlow(w.e, { customerId: w.cust[1].id, pricingId: w.P(A15, 6), agent: 'Brian Otieno', stop: 'submitted' }); runFlow(w.e, { customerId: w.cust[2].id, pricingId: w.P(A15, 6), agent: 'Brian Otieno', stop: 'draft' });
    w.e.role = 'Customer'; const s = w.e.createApplication({ customerId: w.cust[3].id, pricingId: w.P(A15, 6) }); eq(s.agent, 'Customer self-service');
    const r = Object.fromEntries(w.e.salesByAgent().map(x => [x.agent, x])); eq(r['Amina Wanjiku'].activated, 1); eq(r['Amina Wanjiku'].conversion, 100); eq(r['Brian Otieno'].started, 2); eq(r['Brian Otieno'].submitted, 1); eq(r['Brian Otieno'].conversion, 0); eq(r['Brian Otieno'].pendingDocs, 1); eq(r['Customer self-service'].started, 1);
    const p = w.e.pendingDocs().find(x => x.app.customerId === w.cust[2].id); eq(p.missing.length, 2, 'both documents missing'); } },
  { id: 'TC-041', title: 'Review turnaround, rejection reasons and exceptions', input: 'One application rejected after two days, one approved the same day, one approved against advice', expected: 'Average turnaround, approval rate, reason counts and the exception case are reported.', run() {
    const w = world(); const a = runFlow(w.e, { customerId: w.cust[0].id, pricingId: w.P(A15, 6), stop: 'review' }); w.e.advanceDays(2);
    w.e.role = 'Approver'; w.e.decide(a.id, 'reject', 'Income does not cover the installment', 'AFFORDABILITY');
    const b = runFlow(w.e, { customerId: w.cust[1].id, pricingId: w.P(A15, 6), stop: 'review' }); w.e.role = 'Approver'; w.e.decide(b.id, 'approve', 'Within policy');
    const r = w.e.reviewStats(); eq(r.measured, 2); eq(r.avgTurnaround, 1, 'average of 0 and 2 days'); eq(r.approvalRate, 50); eq(r.reasons[0][0], 'Repayment capacity is not sufficient'); eq(r.reasons[0][1], 1);
    const c = runFlow(w.e, { customerId: w.cust[2].id, pricingId: w.P(A15, 6), income: KES(11000), stop: 'review' }); w.e.role = 'Approver'; w.e.decide(c.id, 'approve', 'Employer confirmed salary by phone');
    ok(w.e.reviewStats().exceptions.some(x => x.app.id === c.id && x.kind === 'Approved'), 'approval against advice is an exception case'); } },
  { id: 'TC-042', title: 'Finance: daily collections, requests against receipts, unmatched and reversals', input: 'Deposit and installment paid, installment reversed, paybill sent to an unknown reference', expected: 'Daily totals show cash and reversals; requests match confirmations; unmatched and reversed items are listed.', run() {
    const w = world(); const L = active(w); const p = payInst(w.e, L, 1); w.e.role = 'Finance Officer'; w.e.reversePayment(p.id, 'Safaricom confirmed reversal'); w.e.simC2B({ ref: 'LSE-9999', amount: KES(1500) });
    const d = w.e.dailyCollections(1)[0]; eq(d.cash, KES(11000)); eq(d.reversed, KES(5000)); eq(d.net, KES(6000)); eq(d.count, 2);
    const q = w.e.requestsVsReceived(w.e.s.date.slice(0, 7)); eq(q.requested, 2); eq(q.confirmed, 1); eq(q.reversed, 1); eq(q.requestedAmt, KES(11000)); eq(q.confirmedAmt, KES(6000), 'reversed payment is not counted as received');
    eq(w.e.reversals().length, 1); ok(w.e.s.events.some(e => e.status === 'Unmatched'), 'unmatched notice recorded'); ok(w.e.stats().exceptions >= 1, 'counted as an exception'); } },
  { id: 'TC-043', title: 'Collections workload and promises to pay', input: 'Two leases go overdue; one customer promises to pay, breaks it, then pays', expected: 'Tasks are shared between named officers; the promise moves Upcoming, Broken, Kept.', run() {
    const w = world(); const L1 = active(w, 0), L2 = active(w, 1); w.e.advanceTo(D.addDays(L1.installments[0].due, 5));
    const ts = w.e.s.tasks.filter(t => t.stage === 'Overdue follow-up'); eq(ts.length, 2); ok(ts[0].assignedTo !== ts[1].assignedTo, 'work is shared'); ok(w.e.s.settings.officers.includes(ts[0].assignedTo), 'named officer');
    w.e.role = 'Collections Officer'; w.e.recordContact(ts[0].id, { channel: 'Phone call', outcome: 'Promised to pay', promiseDate: D.addDays(w.e.s.date, 3) });
    eq(w.e.promises()[0].state, 'Upcoming'); w.e.advanceDays(5); eq(w.e.promises()[0].state, 'Broken');
    const who = w.e.workload().find(x => x.officer === ts[0].assignedTo); eq(who.contactsWeek, 1); eq(who.promised, 1);
    payInst(w.e, L1.id === ts[0].leaseId ? L1 : L2, 1); eq(w.e.promises()[0].state, 'Kept'); } },
  { id: 'TC-044', title: 'Low-stock warning', input: 'Three of four phones of one model are issued', expected: 'That model is flagged as low stock; other models are not.', run() {
    const w = world(); for (let i = 0; i < 3; i++) runFlow(w.e, { customerId: w.cust[i].id, pricingId: w.P(A15, 6) });
    const m = Object.fromEntries(w.e.stockByModel().map(x => [x.product.id, x])); eq(m[A15].inStock, 1); eq(m[A15].issued, 3); ok(m[A15].low, 'A15 is low'); ok(!m['TEC-SP20-256'].low, 'others are fine'); } },
];

function runTest(t) {
  const t0 = Date.now();
  try {
    t.run();
    return { id: t.id, pass: true, ms: Date.now() - t0 };
  } catch (e) {
    return { id: t.id, pass: false, msg: e.message, ms: Date.now() - t0 };
  }
}

function runAllTests() {
  const results = {};
  let passed = 0;
  for (const t of TESTS) {
    const r = runTest(t);
    results[t.id] = r;
    if (r.pass) passed++;
  }
  return { total: TESTS.length, passed, failed: TESTS.length - passed, results };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { TESTS, runTest, runAllTests };
}
if (typeof window !== 'undefined') {
  window.SpectrumUat = { TESTS, runTest, runAllTests };
  window.AwamuUat = window.SpectrumUat;
}
})();

