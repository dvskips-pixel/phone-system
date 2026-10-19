'use strict';

(function () {
  const {
    ROLES, DEFAULT_PERMS, DOC_KINDS, REASON_CODES,
    CLAUSE_KEYS, CLAUSE_TITLES, DEFAULT_CLAUSES, PEOPLE, CATALOGUE
  } = window.SpectrumData || window.AwamuData;

  const {
    KES, money, D, normPhone, luhnOk, makeImei, buildSchedule
  } = window.SpectrumLedger || window.AwamuLedger;

  const {
    Engine, setupCatalogue, runFlow, payInst, seedDemo
  } = window.SpectrumEngine || window.AwamuEngine;

  const {
    TESTS, runTest, runAllTests
  } = window.SpectrumUat || window.AwamuUat;

  const KEY = 'spectrum-credit-state-v3';
  let E;
  const ui = {
    view: 'overview',
    appId: null,
    leaseId: null,
    tests: {},
    appFilter: 'All',
    secOnly: false,
    agent: 'All agents',
    cust: null,
    devId: null
  };

  function loadEngine() {
    try {
      let raw = localStorage.getItem(KEY);
      if (!raw) {
        raw = localStorage.getItem('awamu-state-v3');
      }
      if (raw) {
        const s = JSON.parse(raw);
        if (s && s.v === 3) {
          if (s.settings && s.settings.company && s.settings.company.includes('Awamu')) {
            s.settings.company = 'Spectrum Credit Limited';
          }
          return new Engine(s);
        }
      }
    } catch (e) {
      console.warn('Failed to load state from localStorage:', e);
    }
    return new Engine(seedDemo());
  }


  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(E.s));
    } catch (e) {
      console.warn('Failed to save state to localStorage:', e);
    }
  }

  const $ = s => document.querySelector(s);
  const esc = s =>
    String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const fd = iso => {
    if (!iso) return 'n/a';
    const [y, m, d] = iso.split('-');
    return `${+d} ${MON[m - 1]} ${y}`;
  };
  const fdl = iso => {
    if (!iso) return 'n/a';
    const [y, m, d] = iso.split('-');
    return `${new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' })} ${+d} ${MON[m - 1]} ${y}`;
  };

  const TONE = {
    ok: ['Paid', 'Active', 'Approved', 'Activated', 'Success', 'Verified', 'Customer-Owned', 'Closed', 'Processed', 'Sent', 'Matched', 'Pass', 'Resolved', 'Issued', 'Fully Paid', 'Signed'],
    warn: ['Due', 'Grace Period', 'Pending', 'Partially Paid', 'Under Review', 'Submitted', 'Deposit Pending', 'Agreement Pending', 'Reserved', 'Ready for Handover', 'Promised', 'Open', 'Retry queued', 'Pending approval', 'Refer', 'Quarantined', 'More Information Required', 'Settlement Pending', 'Ownership Transfer Pending', 'Pending Activation', 'Received', 'Escalated', 'On Hold', 'Awaiting', 'Awaiting signatures'],
    bad: ['Overdue', 'Rejected', 'Failed', 'Collections', 'Disputed', 'Terminated', 'Cancelled', 'Expired', 'Unmatched', 'Declined', 'Reversed', 'Initiation Failed', 'Needs review'],
    info: ['Draft', 'Duplicate', 'Suppressed', 'Inactive', 'Superseded', 'Locked']
  };

  const chip = s => {
    const t = Object.keys(TONE).find(k => TONE[k].includes(s)) || '';
    return `<span class="chip ${t}">${esc(s)}</span>`;
  };
  const $m = c => money(c);
  const custName = id => {
    try {
      return E.cust(id).name;
    } catch (e) {
      return id;
    }
  };
  const prodName = id => {
    try {
      const p = E.product(id);
      return `${p.brand} ${p.model} ${p.storage}`;
    } catch (e) {
      return id;
    }
  };
  const appPhone = a => prodName(a.offer ? a.offer.productId : E.pricing(a.pricingId).productId);

  const btn = (act, label, o = {}) =>
    `<button class="btn ${o.cls || ''} ${o.sm ? 'sm' : ''}" data-act="${act}" ${Object.entries(o.d || {})
      .map(([k, v]) => `data-${k}="${esc(v)}"`)
      .join(' ')} ${o.off ? 'disabled' : ''}>${label}</button>`;

  function toast(m, kind = '') {
    const t = document.createElement('div');
    t.className = 'toast ' + kind;
    t.textContent = m;
    $('#toast').appendChild(t);
    setTimeout(() => t.remove(), kind === 'bad' ? 6500 : 3200);
  }

  function run(fn, okMsg) {
    try {
      const r = fn();
      save();
      render();
      if (typeof okMsg === 'function') okMsg = okMsg();
      if (okMsg) toast(okMsg);
      return r;
    } catch (e) {
      save();
      render();
      toast(e.message, 'bad');
    }
  }

  /* ---------- dialog forms ---------- */
  function openForm({ title, intro, fields, submit = 'Save', onSubmit }) {
    const d = $('#dlg');
    const f = fields.map(x => {
      const id = 'f_' + x.n;
      if (x.t === 'checkbox') {
        return `<div class="fld cb"><label><input type="checkbox" id="${id}" ${x.v ? 'checked' : ''}> <span>${x.l}</span></label></div>`;
      }
      let inp;
      if (x.t === 'select') {
        inp = `<select id="${id}">${x.o.map(([v, l]) => `<option value="${esc(v)}" ${v === x.v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
      } else if (x.t === 'textarea') {
        inp = `<textarea id="${id}" placeholder="${esc(x.p || '')}">${esc(x.v || '')}</textarea>`;
      } else {
        inp = `<input id="${id}" type="${x.t || 'text'}" value="${esc(x.v ?? '')}" placeholder="${esc(x.p || '')}" ${x.step ? `step="${x.step}"` : ''}>`;
      }
      return `<div class="fld"><label for="${id}">${x.l}</label>${inp}${x.h ? `<div class="h">${x.h}</div>` : ''}</div>`;
    }).join('');

    d.innerHTML = `<form method="dialog"><h2>${title}</h2>${intro ? `<p class="muted small">${intro}</p>` : ''}<div id="ferr"></div>${f}<div class="row" style="justify-content:flex-end;margin-top:6px"><button type="button" class="btn" id="fcancel">Cancel</button><button type="submit" class="btn primary">${submit}</button></div></form>`;
    d.querySelector('#fcancel').onclick = () => d.close();
    d.querySelector('form').onsubmit = ev => {
      ev.preventDefault();
      const v = {};
      fields.forEach(x => {
        const el = d.querySelector('#f_' + x.n);
        v[x.n] = x.t === 'checkbox' ? el.checked : el.value;
      });
      try {
        const msg = onSubmit(v);
        d.close();
        save();
        render();
        if (msg) toast(msg);
      } catch (e) {
        d.querySelector('#ferr').innerHTML = `<div class="err">${esc(e.message)}</div>`;
        save();
      }
    };
    d.showModal();
  }

  const reasonForm = (title, label, submit, fn, intro) =>
    openForm({ title, intro, submit, fields: [{ n: 'r', l: label, t: 'textarea' }], onSubmit: v => fn(v.r.trim()) });

  /* ---------- navigation shell ---------- */
  const NAV = [
    ['overview', 'Overview'],
    ['applications', 'Applications'],
    ['leases', 'Leases'],
    ['payments', 'Payments'],
    ['collections', 'Collections'],
    ['catalogue', 'Catalogue'],
    ['inventory', 'Inventory'],
    ['roles', 'Roles and access'],
    ['audit', 'Audit log'],
    ['uat', 'UAT tests']
  ];

  function counts() {
    const s = E.stats();
    return {
      applications: E.s.apps.filter(a => ['Submitted', 'Under Review', 'Agreement Pending', 'Ready for Handover'].includes(a.status)).length,
      payments: s.exceptions,
      collections: s.openTasks
    };
  }

  const IC = {
    overview: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    applications: '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
    leases: '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>',
    payments: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/>',
    collections: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0"/>',
    catalogue: '<path d="M20 12l-8 8-9-9V3h8z"/><circle cx="7.5" cy="7.5" r="1"/>',
    inventory: '<path d="M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8"/>',
    roles: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
    audit: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4h6v3H9zM9 12h6M9 16h6"/>',
    uat: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M8 12l3 3 5-6"/>'
  };

  const svg = p => `<svg viewBox="0 0 24 24" aria-hidden="true">${p}</svg>`;

  function renderShell() {
    const c = counts(), st = E.stats();
    $('#topbar').innerHTML = `<button class="brand" data-act="nav" data-id="overview" aria-label="Spectrum Credit overview">
      <div class="brand-mark">${svg('<rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M10 18h4"/>')}</div>
      <div class="brand-copy">
        <div class="brand-name"><span>Spectrum</span><b>CREDIT</b></div>
        <div class="brand-subtitle">Phone leasing and installments, Kenya</div>
      </div>
    </button>

    <div class="search-box" role="search">
      ${svg('<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.5-4.5"/>')}
      <input id="q" type="search" placeholder="Search applications, leases, customers, IMEI" autocomplete="off" aria-label="Search">
      <div id="sres" class="sres"></div>
    </div>
    <div class="top-actions">
      <div class="clock-chip" title="Current time on this device">
        <span>Now</span><b id="currentTime"></b>
      </div>
      <button class="date-chip" data-act="dateMenu" title="Move the business date">
        ${svg('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>')}${fd(E.s.date)}
      </button>
      <label class="role-chip">
        <span class="user-icon">${svg('<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>')}</span>
        <span>Acting as</span>
        <select data-act="role" aria-label="Acting as">
          ${ROLES.map(r => `<option ${r === E.role ? 'selected' : ''}>${r}</option>`).join('')}
        </select>
      </label>
      <button class="icon-button" data-act="reset" title="Reset demo data" aria-label="Reset demo data">
        ${svg('<path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5"/>')}
      </button>
    </div>`;

    const cnt = {
      applications: [c.applications, 'blue'],
      leases: [st.activeLeases, 'green'],
      payments: [c.payments, 'blue'],
      collections: [c.collections, 'blue']
    };

    $('#nav').innerHTML =
      NAV.filter(([k]) => E.role !== 'Customer' || CUSTOMER_VIEWS.includes(k))
        .map(([k, l]) => {
          const on = ui.view === k || (k === 'leases' && ui.view === 'lease') || (k === 'applications' && ui.view === 'app');
          const n = cnt[k];
          return `<button class="nav-item ${on ? 'selected' : ''}" data-act="nav" data-id="${k}" ${on ? 'aria-current="page"' : ''}>
            <span class="nav-icon">${svg(IC[k])}</span>
            <span>${l}</span>
            ${n && n[0] ? `<span class="count ${n[1]}">${n[0]}</span>` : ''}
          </button>`;
        })
        .join('') +
      (E.role === 'Sales Agent' ? `<button class="nav-item new-application" data-act="newApp"><span class="plus">+</span><span>New application</span></button>` : '');
  }

  function searchAll(q) {
    q = q.trim().toLowerCase();
    if (q.length < 2) return [];
    const out = [], has = (...x) => x.some(v => String(v || '').toLowerCase().includes(q));
    const mc = myCust();
    for (const a of E.s.apps) {
      if (mc && a.customerId !== mc) continue;
      const c = E.cust(a.customerId);
      if (has(a.ref, c.name, c.phone)) {
        out.push({ t: `${a.ref}, ${c.name}`, s: `Application, ${a.status}`, act: 'openApp', id: a.id });
      }
    }
    for (const L of E.s.leases) {
      if (mc && L.customerId !== mc) continue;
      const c = E.cust(L.customerId);
      if (has(L.id, c.name, L.handover && L.handover.imei)) {
        out.push({ t: `${L.id}, ${c.name}`, s: `Lease, ${E.leaseStatus(L).status}`, act: 'openLease', id: L.id });
      }
    }
    for (const d of mc ? [] : E.s.devices) {
      if (has(d.imei)) {
        const L = E.s.leases.find(l => l.deviceId === d.id);
        out.push(
          L
            ? { t: `IMEI ${d.imei}`, s: `${d.status}, lease ${L.id}`, act: 'openLease', id: L.id }
            : { t: `IMEI ${d.imei}`, s: `${d.status}, in inventory`, act: 'nav', id: 'inventory' }
        );
      }
    }
    for (const p of E.s.payments) {
      if ((!mc || p.customerId === mc) && has(p.id, p.providerTxId)) {
        out.push({ t: `${p.id}${p.providerTxId ? ', ' + p.providerTxId : ''}`, s: `Payment, ${p.status}`, act: 'nav', id: 'payments' });
      }
    }
    return out.slice(0, 7);
  }

  function render() {
    renderShell();
    showTime();
    const v = ui.view;
    const views = {
      overview: vOverview,
      applications: vApps,
      app: vApp,
      leases: vLeases,
      lease: vLease,
      payments: vPayments,
      collections: vCollections,
      catalogue: vCatalogue,
      inventory: vInventory,
      roles: vRoles,
      audit: vAudit,
      uat: vUat
    };
    $('#view').innerHTML = (views[v] || views.overview)();
  }

  /* ---------- role views & overview ---------- */
  const CUSTOMER_VIEWS = ['overview', 'applications', 'app', 'leases', 'lease', 'payments'];

  function myCust() {
    if (E.role !== 'Customer') return null;
    if (!ui.cust || !E.s.customers.some(c => c.id === ui.cust)) {
      ui.cust = E.s.customers[0] && E.s.customers[0].id;
    }
    return ui.cust;
  }

  const RANK = { 'Approver': 1, 'Senior Approver': 2, 'Super Admin': 3 };
  const allDecisions = () =>
    E.s.apps
      .flatMap(a => (a.decisions || []).map(d => ({ ...d, app: a })))
      .sort((x, y) => (y.ts < x.ts ? -1 : 1));

  const appRow = (a, sub, o = {}) => ({
    t: `${a.ref}, ${custName(a.customerId)}`,
    sub,
    chip: a.status,
    act: 'openApp',
    id: a.id,
    ...o
  });

  const workRow = w =>
    `<div class="work"><span><button class="link" data-act="${w.act}" data-id="${w.id}">${esc(w.t)}</button><span class="sub">${esc(w.sub || '')}</span></span><span class="row">${w.extra || ''}${w.chip ? chip(w.chip) : ''}</span></div>`;

  function cardHtml(c) {
    let body;
    if (c.html) body = c.html;
    else if (c.rows && c.rows.length) body = c.rows.map(workRow).join('');
    else if (c.emptyText) body = `<div class="audit-empty">${esc(c.emptyText)}</div>`;
    else body = `<div class="empty-state"><div class="check-circle">${svg('<path d="M5 12l5 5L20 7"/>')}</div><p><strong>All clear.</strong> ${esc(c.empty || 'Nothing is waiting.')}</p></div>`;
    return `<div class="content-card"><div class="card-heading"><h2>${c.title}</h2><span class="role-label">${esc(c.label || '')}</span></div>${body}</div>`;
  }

  function dashHtml(d) {
    return `<div class="overview-heading">
      <div>
        <p class="eyebrow">${esc(d.eyebrow)}</p>
        <h1>${esc(d.title)}</h1>
        <p class="intro">${d.intro}</p>
      </div>
      <div class="updated">${d.side || `Business date<br><b>${fd(E.s.date)}</b>`}</div>
    </div>
    <div class="metrics">${d.metrics.map(m => `<div class="metric-card"><h2>${m.h}</h2><p class="metric-value ${m.bad ? 'danger' : ''}">${m.v}</p><p class="metric-note ${m.good ? 'positive' : ''}">${m.note || ''}</p></div>`).join('')}</div>
    ${d.rows.map(r => `<div class="lower-grid">${r.map(cardHtml).join('')}</div>`).join('')}`;
  }

  const tbl = rows => `<table class="t"><tbody>${rows.map(r => `<tr>${r.map((x, i) => `<td class="${i ? 'r' : ''}">${x}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  const plural = (n, a, b) => `${n} ${n === 1 ? a : b}`;

  function vAdminOverview() {
    const s = E.stats(), mx = Math.max(1, ...s.monthly.map(m => Math.max(m.expected, m.collectedInst))), A = st => E.s.apps.filter(a => st.includes(a.status));
    const quar = E.s.payments.filter(p => p.status === 'Quarantined'), evs = E.s.events.filter(e => ['Unmatched', 'Retry queued'].includes(e.status));
    const attn = A(['Submitted', 'Under Review', 'On Hold', 'Ready for Handover']).length + quar.length + evs.length;
    const work = [
      ...A(['Submitted', 'Under Review', 'On Hold']).map(a => ({ t: `${a.ref}, ${custName(a.customerId)}`, sub: 'Waiting for review or a decision', chip: a.status, act: 'openApp', id: a.id })),
      ...A(['Ready for Handover']).map(a => ({ t: `${a.ref}, ${custName(a.customerId)}`, sub: 'Paid and reserved. Waiting for handover', chip: a.status, act: 'openApp', id: a.id })),
      ...A(['Agreement Pending', 'Deposit Pending']).map(a => ({ t: `${a.ref}, ${custName(a.customerId)}`, sub: waiting(a), chip: a.status, act: 'openApp', id: a.id })),
      ...quar.map(p => ({ t: `${p.id}: received ${$m(p.receivedAmount)}`, sub: `Expected ${$m(p.amount)}. Held for reconciliation`, chip: 'Quarantined', act: 'nav', id: 'payments' })),
      ...evs.map(e => ({ t: `${e.id}: ${e.kind === 'C2B' ? 'paybill notice' : 'callback'}`, sub: e.note, chip: e.status, act: 'nav', id: 'payments' })),
      ...(s.openTasks ? [{ t: `${s.openTasks} collections follow-up task${s.openTasks > 1 ? 's' : ''}`, sub: 'Overdue installments needing contact', chip: 'Open', act: 'nav', id: 'collections' }] : [])
    ];
    const sentence = s.overdueN
      ? `${s.overdueN} installment${s.overdueN > 1 ? 's are' : ' is'} overdue, worth ${$m(s.overdueAmt)}. ${s.graceN ? `${s.graceN} more ${s.graceN > 1 ? 'are' : 'is'} inside the grace period.` : ''}`
      : 'Nothing is overdue.';
    const audit = E.can('audit.view') ? E.s.audit.slice(-6).reverse() : null;

    return `<div class="overview-heading">
      <div>
        <p class="eyebrow">Overview</p>
        <h1>Lease operations</h1>
        <p class="intro">${sentence} ${s.activeLeases} active leases carry ${$m(s.outstanding)} still to collect.</p>
      </div>
      <div class="updated">Business date<br><b>${fd(E.s.date)}</b></div>
    </div>
    <div class="metrics">
      <div class="metric-card"><h2>Outstanding receivables</h2><p class="metric-value">${$m(s.outstanding)}</p><p class="metric-note">${s.activeLeases} active leases</p></div>
      <div class="metric-card"><h2>Collected this month</h2><p class="metric-value">${$m(s.collectedMonth)}</p><p class="metric-note positive">Net of reversals</p></div>
      <div class="metric-card"><h2>Overdue</h2><p class="metric-value ${s.overdueAmt ? 'danger' : ''}">${$m(s.overdueAmt)}</p><p class="metric-note ${s.overdueAmt ? '' : 'positive'}">${s.overdueN ? `${s.overdueN} installment${s.overdueN > 1 ? 's' : ''} past grace` : 'Nothing past grace'}</p></div>
      <div class="metric-card"><h2>Needs attention</h2><p class="metric-value">${attn}</p><p class="metric-note">Decisions, handovers and reconciliation</p></div>
    </div>
    <div class="lower-grid">
      <div class="content-card"><div class="card-heading"><h2>Work waiting</h2><span class="role-label">Acting as ${esc(E.role)}</span></div>${work.length ? work.map(w => `<div class="work"><span><button class="link" data-act="${w.act}" data-id="${w.id}">${esc(w.t)}</button><span class="sub">${esc(w.sub)}</span></span>${chip(w.chip)}</div>`).join('') : `<div class="empty-state"><div class="check-circle">${svg('<path d="M5 12l5 5L20 7"/>')}</div><p><strong>All clear.</strong> Nothing is waiting.</p></div>`}</div>
      <div class="content-card"><div class="card-heading"><h2>Audit activity</h2><span class="role-label">Audit</span></div>${audit ? audit.map(a => `<div class="work"><span><b>${esc(a.action)}</b> <span class="muted">${esc(a.entity)}</span><span class="sub">${esc(a.detail).slice(0, 110)}</span></span><span class="muted small nowrap">${fd(a.date)}</span></div>`).join('') : '<div class="audit-empty">Audit records are visible to Auditors, Compliance and Super Admins.</div>'}</div>
    </div>
    <div class="lower-grid">
      <div class="content-card"><div class="card-heading"><h2>Expected against collected</h2></div><div class="card-body"><div class="bars">${s.monthly.slice(-6).map(m => `<div><div class="pair"><i class="exp" title="Expected ${$m(m.expected)}" style="height:${(m.expected / mx) * 100}%"></i><i class="col" title="Collected ${$m(m.collectedInst)}" style="height:${(m.collectedInst / mx) * 100}%"></i></div><span>${MON[+m.month.slice(5) - 1]}</span></div>`).join('')}</div><div class="legend"><span><i style="background:var(--line)"></i>Installments falling due</span><span><i style="background:var(--brand)"></i>Cash collected against installments</span></div></div></div>
      <div class="content-card"><div class="card-heading"><h2>Arrears by age</h2></div><table class="t"><tbody>${Object.entries(s.aging).map(([k, v]) => `<tr><td>${k}</td><td class="r">${$m(v)}</td></tr>`).join('')}<tr><td><b>Total overdue</b></td><td class="r"><b>${$m(s.overdueAmt)}</b></td></tr></tbody></table></div>
    </div>`;
  }

  function vOverview() {
    const role = E.role;
    const fn = {
      'Super Admin': vAdminOverview,
      'Product Admin': dProduct,
      'Sales Agent': dSales,
      'Customer': dCustomer,
      'Credit/Risk Officer': dRisk,
      'Approver': dApprover,
      'Senior Approver': dApprover,
      'Inventory Officer': dInventory,
      'Finance Officer': dFinance,
      'Finance Approver': dFinApprover,
      'Collections Officer': dCollect,
      'Auditor': dAudit,
      'Compliance Officer': dAudit
    }[role];
    const r = fn();
    return typeof r === 'string' ? r : dashHtml(r);
  }

  const A_ = st => E.s.apps.filter(a => st.includes(a.status));

  function dProduct() {
    const pr = E.s.pricings,
      act = pr.filter(p => p.status === 'Active'),
      dr = pr.filter(p => p.status === 'Draft'),
      old = E.s.leases.filter(L => E.pricing(L.terms.pricingId).status !== 'Active');
    const noPrice = E.s.products.filter(p => !act.some(x => x.productId === p.id));
    return {
      eyebrow: 'Product admin',
      title: 'Catalogue and pricing',
      intro: `${plural(act.length, 'price is', 'prices are')} on sale across ${plural(E.s.products.length, 'phone', 'phones')}. Editing a price creates a new version, so signed agreements never change.`,
      metrics: [
        { h: 'Prices on sale', v: act.length, note: 'Active and effective', good: 1 },
        { h: 'Drafts to activate', v: dr.length, note: 'Need an approver' },
        { h: 'Leases on older prices', v: old.length, note: 'Unchanged by new versions' },
        { h: 'Phones without a price', v: noPrice.length, note: 'Not available to customers', bad: noPrice.length }
      ],
      rows: [
        [
          {
            title: 'Drafts waiting',
            label: 'Pricing',
            rows: dr.map(p => {
              const e = E.validatePricing(p);
              return {
                t: `${prodName(p.productId)}, ${p.months} months, v${p.version}`,
                sub: e.length ? e[0] : `${$m(p.total)}. ${p.createdBy === E.role ? 'Another approver must activate your draft.' : 'Ready to activate.'}`,
                chip: 'Draft',
                act: 'nav',
                id: 'catalogue'
              };
            }),
            empty: 'No drafts to activate.'
          },
          {
            title: 'Prices on sale',
            label: 'Catalogue',
            html: tbl(
              E.s.products.map(p => [
                esc(prodName(p.id)),
                act
                  .filter(x => x.productId === p.id)
                  .sort((a, b) => a.months - b.months)
                  .map(x => `${x.months}m ${$m(x.total)}`)
                  .join(', ') || '<span class="muted">None</span>'
              ])
            )
          }
        ]
      ]
    };
  }

  function dSales() {
    const T = E.s.date,
      m = T.slice(0, 7),
      all = E.salesByAgent(),
      names = ['All agents', ...E.s.settings.agents, 'Customer self-service'],
      who = names.includes(ui.agent) ? ui.agent : 'All agents';
    const R = who === 'All agents' ? all : all.filter(r => r.agent === who),
      mine = a => who === 'All agents' || a.agent === who,
      sum = k => R.reduce((s, r) => s + r[k], 0);
    const conv = sum('submitted') ? Math.round((sum('activated') / sum('submitted')) * 100) : 0,
      subM = E.s.apps.filter(a => a.submittedAt && a.submittedAt.startsWith(m) && mine(a)).length,
      pend = E.pendingDocs().filter(x => mine(x.app));
    const dr = A_(['Draft', 'More Information Required']).filter(mine),
      sign = A_(['Agreement Pending']).filter(a => mine(a) && a.agreement && !a.agreement.customer),
      dep = A_(['Deposit Pending']).filter(mine);
    const last = a => {
      const d = (a.decisions || []).slice(-1)[0];
      return d ? d.reason : '';
    };
    const out = allDecisions().filter(d => mine(d.app) && ['Approved', 'Rejected', 'More Information Required', 'On Hold'].includes(d.outcome)).slice(0, 6);
    const pick = `<label class="muted small">Viewing<br><select data-act="pickAgent" style="width:auto;margin-top:4px">${names.map(n => `<option ${n === who ? 'selected' : ''}>${n}</option>`).join('')}</select></label>`;
    const pc = r => (r.conversion == null ? '<span class="muted">n/a</span>' : r.conversion + '%');
    return {
      eyebrow: 'Sales',
      title: who === 'All agents' ? 'Sales performance' : who,
      side: pick,
      intro: `${plural(sum('submitted'), 'application has', 'applications have')} been submitted, ${plural(pend.length, 'is', 'are')} held up by missing documents. Conversion is the share of submitted applications that reached handover.`,
      metrics: [
        { h: 'Applications started', v: sum('started'), note: who === 'All agents' ? `By ${E.s.settings.agents.length} agents and self-service` : 'By this agent' },
        { h: 'Submitted', v: sum('submitted'), note: `${subM} this month` },
        { h: 'Conversion rate', v: conv + '%', note: `${sum('activated')} activated of ${sum('submitted')} submitted`, good: conv >= 50 },
        { h: 'Pending documentation', v: pend.length, note: 'Cannot be submitted yet', bad: pend.length }
      ],
      rows: [
        [
          {
            title: 'Applications by agent',
            label: 'Sales',
            html: `<table class="t"><thead><tr><th>Agent</th><th class="r">Started</th><th class="r">Submitted</th><th class="r">Approved</th><th class="r">Activated</th><th class="r">Conversion</th></tr></thead><tbody>${all.map(r => `<tr ${r.agent === who ? 'style="background:var(--sel-bg)"' : ''}><td>${esc(r.agent)}</td><td class="r">${r.started}</td><td class="r">${r.submitted}</td><td class="r">${r.approved}</td><td class="r">${r.activated}</td><td class="r">${pc(r)}</td></tr>`).join('')}</tbody></table>`
          },
          {
            title: 'Pending documentation',
            label: 'Sales',
            rows: pend.map(x => appRow(x.app, `${x.app.agent}. ${x.missing.length ? 'Missing: ' + x.missing.join(', ') : 'Asked: ' + last(x.app)}`)),
            empty: 'No application is waiting on documents.'
          }
        ],
        [
          {
            title: 'Needs you',
            label: 'Sales',
            rows: [
              ...dr.map(a => appRow(a, a.status === 'More Information Required' ? 'Asked: ' + last(a) : `${a.agent}. Upload documents and submit`)),
              ...sign.map(a => appRow(a, `${a.agent}. Customer to review and sign`)),
              ...dep.map(a => appRow(a, `${a.agent}. Deposit ${$m(E.depositOutstanding(E.leaseOfApp(a)))} to collect`))
            ],
            empty: 'No customers are waiting on you.'
          },
          {
            title: 'Recent outcomes',
            label: 'Decisions',
            rows: out.map(d => appRow(d.app, `${d.label ? d.label + '. ' : ''}${d.reason}`, { chip: d.outcome })),
            emptyText: 'No decisions yet.'
          }
        ]
      ]
    };
  }

  function dCustomer() {
    const cid = myCust(),
      c = cid && E.cust(cid);
    if (!c) {
      return { eyebrow: 'Customer', title: 'Your account', intro: 'No customers are registered yet.', metrics: [], rows: [] };
    }
    const apps = E.s.apps.filter(a => a.customerId === cid),
      ls = E.s.leases.filter(L => L.customerId === cid),
      live = ls.filter(L => L.activationDate && !L.closed);
    const owed = live.reduce((s, L) => s + E.outstanding(L), 0),
      paid = ls.reduce((s, L) => s + E.totalPaid(L), 0);
    const nexts = live
        .map(L => ({ L, i: E.nextInstallment(L) }))
        .filter(x => x.i)
        .sort((a, b) => (a.i.due < b.i.due ? -1 : 1)),
      nx = nexts[0];
    const pays = E.s.payments.filter(p => p.customerId === cid).slice().reverse(),
      okp = pays.filter(p => p.status === 'Success');
    const rows = [];
    for (const a of apps) {
      if (a.status === 'Agreement Pending' && a.agreement && !a.agreement.customer) {
        rows.push(appRow(a, 'Review and sign your agreement', { chip: 'Awaiting' }));
      } else if (a.status === 'Deposit Pending') {
        const L = E.leaseOfApp(a), o = E.depositOutstanding(L);
        if (o > 0) rows.push(appRow(a, `Deposit of ${$m(o)} before you collect your phone`, { extra: btn('stk', 'Pay deposit', { sm: 1, cls: 'primary', d: { app: a.id, purpose: 'deposit' } }) }));
      } else if (['Submitted', 'Under Review', 'On Hold', 'Approved'].includes(a.status)) {
        rows.push(appRow(a, 'We are reviewing your application'));
      } else if (a.status === 'More Information Required') {
        rows.push(appRow(a, 'We need more information from you'));
      } else if (a.status === 'Ready for Handover') {
        rows.push(appRow(a, 'Deposit confirmed. Collect your phone from the shop'));
      }
    }
    for (const { L, i } of nexts) {
      const st = E.instState(L, i);
      rows.push({
        t: `Installment ${i.no} for ${prodName(L.terms.productId)}`,
        sub: `${$m(E.instOutstanding(L, i))} due ${fd(i.due)}${st.status === 'Overdue' ? `, ${st.daysPast} days late` : ''}`,
        chip: st.status,
        act: 'openLease',
        id: L.id,
        extra: btn('stk', 'Pay now', { sm: 1, cls: 'primary', d: { app: L.appId, purpose: 'installment', inst: i.id } })
      });
    }
    const pick = `<label class="muted small">Viewing as<br><select data-act="pickCust" style="width:auto;margin-top:4px">${E.s.customers.map(x => `<option value="${x.id}" ${x.id === cid ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>`;
    const dd = nx ? D.diff(nx.i.due, E.s.date) : 0,
      dueTxt = nx
        ? `${$m(E.instOutstanding(nx.L, nx.i))}, ${dd < 0 ? -dd + ' days late' : dd === 0 ? 'due today' : 'in ' + dd + ' days'}`
        : 'Nothing due';
    const L0 = live[0] || ls[0];
    const leaseCard = L0
      ? {
          title: 'Active lease',
          label: L0.id,
          html: `<div class="card-body"><div class="row"><b>${esc(prodName(L0.terms.productId))}</b>${leaseChips(L0)}</div><p class="muted small" style="margin:4px 0 12px">Signed ${fd(L0.signedOn)}${L0.activationDate ? ', handed over ' + fd(L0.activationDate) : ''}${L0.handover ? ', IMEI ' + L0.handover.imei : ''}</p>${stripHtml(L0)}<dl class="kv" style="margin-top:12px"><dt>Outstanding</dt><dd>${$m(E.outstanding(L0))} of ${$m(L0.terms.total)}</dd><dt>Next due</dt><dd>${E.nextInstallment(L0) ? fd(E.nextInstallment(L0).due) : 'Nothing due'}</dd><dt>Credit held</dt><dd>${$m(E.creditBalance(L0))}</dd></dl><div style="margin-top:12px">${btn('openLease', 'Open lease', { sm: 1, d: { id: L0.id } })}</div></div>`
        }
      : { title: 'Active lease', label: 'Lease', emptyText: 'You have no lease yet.' };
    const hist = pays.length
      ? `<div class="scroll"><table class="t"><thead><tr><th>Date</th><th>What</th><th class="r">Amount</th><th>Status</th><th></th></tr></thead><tbody>${pays.slice(0, 8).map(p => `<tr><td class="nowrap">${fd(p.confirmedAt || p.requestedAt)}</td><td>${p.purpose}<br><span class="muted small">${p.channel}</span></td><td class="r">${$m(p.amount)}</td><td>${chip(p.status)}</td><td>${p.status === 'Success' ? btn('receipt', 'Receipt', { sm: 1, d: { id: p.id } }) : ''}</td></tr>`).join('')}</tbody></table></div>`
      : '';
    return {
      eyebrow: 'My account',
      title: `Hello, ${c.name.split(' ')[0]}`,
      side: pick,
      intro: live.length
        ? `You owe ${$m(owed)} across ${plural(live.length, 'phone', 'phones')}. You only see your own applications, leases and payments here.`
        : 'You only see your own applications, leases and payments here.',
      metrics: [
        { h: 'Outstanding balance', v: $m(owed), note: plural(live.length, 'active lease', 'active leases') },
        { h: 'Next due date', v: nx ? fd(nx.i.due) : 'None', note: dueTxt, bad: nx && dd < 0 },
        { h: 'Paid so far', v: $m(paid), note: 'Confirmed by M-PESA', good: 1 },
        { h: 'Receipts', v: okp.length, note: 'One for each confirmed payment' }
      ],
      rows: [
        [{ title: 'To do', label: 'You', rows, empty: 'Nothing to pay or sign right now.' }, leaseCard],
        [
          { title: 'Payment history and receipts', label: 'Payments', html: hist, emptyText: 'No payments yet.' },
          {
            title: 'My phones',
            label: 'Leases',
            rows: ls.map(L => ({
              t: prodName(L.terms.productId),
              sub: L.activationDate ? `${$m(E.outstanding(L))} left of ${$m(L.terms.total)}` : 'Not yet handed over',
              chip: E.leaseStatus(L).status,
              act: 'openLease',
              id: L.id
            })),
            emptyText: 'You have no leases yet.'
          }
        ]
      ]
    };
  }

  function dRisk() {
    const sub = A_(['Submitted']),
      rev = A_(['Under Review']),
      hold = A_(['On Hold']),
      T = E.s.date,
      late = [...sub, ...rev].filter(a => a.queue && T > a.queue.due),
      rs = E.reviewStats();
    const tick = (a, c) =>
      `KYC ${c.kyc.status.toLowerCase()}, assessment ${a.assessment ? 'recorded' : 'missing'}, documents ${a.review && a.review.documents ? 'checked' : 'unchecked'}, terms ${a.review && a.review.terms ? 'checked' : 'unchecked'}`;
    const watch = [];
    for (const c of E.s.customers) {
      const h = E.paymentHistory(c.id);
      if (h.currentOverdue) {
        watch.push({
          t: c.name,
          sub: `${plural(h.currentOverdue, 'installment', 'installments')} overdue beyond grace, exposure ${$m(h.exposure)}`,
          chip: 'Overdue',
          act: 'nav',
          id: 'collections'
        });
      }
    }
    for (const a of [...sub, ...rev, ...hold]) {
      for (const f of E.fraudFlags(a, a.assessment && a.assessment.inputs)) {
        watch.push(appRow(a, f.text, { chip: f.sev === 'high' ? 'Failed' : 'Refer' }));
      }
    }
    const tot = rs.rejections || 1;
    return {
      eyebrow: 'Credit and risk',
      title: 'Review desk',
      intro: `${plural(sub.length + rev.length, 'application is', 'applications are')} with credit. Scores advise, you decide under company policy.`,
      metrics: [
        { h: 'Review queue', v: sub.length + rev.length + hold.length, note: `${sub.length} to pick up, ${late.length} past deadline`, bad: late.length },
        { h: 'Turnaround', v: rs.avgTurnaround == null ? 'n/a' : rs.avgTurnaround.toFixed(1) + ' days', note: `Submission to first decision, ${rs.measured} decided` },
        { h: 'Approvals', v: rs.approvals, note: `${rs.approvalRate == null ? 0 : rs.approvalRate}% approval rate, ${rs.rejections} rejected`, good: 1 },
        { h: 'Exception cases', v: rs.exceptions.length, note: 'Against advice, hard stops, holds', bad: rs.exceptions.length }
      ],
      rows: [
        [
          { title: 'Review queue', label: 'Credit', rows: [...sub, ...rev, ...hold].map(a => appRow(a, tick(a, E.cust(a.customerId)))), empty: 'No reviews waiting.' },
          {
            title: 'Rejection reasons',
            label: 'Restricted',
            html: rs.reasons.length
              ? `<table class="t"><thead><tr><th>Reason</th><th class="r">Rejections</th><th class="r">Share</th></tr></thead><tbody>${rs.reasons.map(([k, n]) => `<tr><td>${esc(k)}</td><td class="r">${n}</td><td class="r">${Math.round((n / tot) * 100)}%</td></tr>`).join('')}</tbody></table>`
              : '',
            emptyText: 'No rejections yet.'
          }
        ],
        [
          { title: 'Exception cases', label: 'Restricted', rows: rs.exceptions.slice(0, 8).map(x => appRow(x.app, x.why, { chip: x.kind })), empty: 'No exception cases.' },
          { title: 'Risk watch', label: 'Restricted', rows: watch, empty: 'No arrears or fraud indicators.' }
        ]
      ]
    };
  }

  function dApprover() {
    const role = E.role,
      r = RANK[role],
      S = E.s.settings,
      limit = role === 'Approver' ? S.approverLimit : S.seniorLimit;
    const ready = A_(['Under Review']).filter(
        a => a.assessment && a.review && a.review.documents && a.review.terms && RANK[E.requiredApprover(a)] <= r
      ),
      above = A_(['Submitted', 'Under Review']).filter(a => RANK[E.requiredApprover(a)] > r);
    const esc_ = A_(['Submitted', 'Under Review']).filter(a => a.escalation && a.escalation.to === role),
      auth = A_(['Agreement Pending']).filter(a => a.agreement && !a.agreement.company);
    const mine = allDecisions().filter(d => d.by === role && ['Approved', 'Rejected'].includes(d.outcome));
    const sc = a => `Score ${a.assessment.score}, advised ${a.assessment.recommendation}${a.assessment.hardStops.length ? '. Policy hard stop' : ''}`;
    return {
      eyebrow: role === 'Approver' ? 'Approver' : 'Senior approver',
      title: 'Decision desk',
      intro: `You decide leases up to ${$m(limit)}. Approval makes an agreement and lets a phone be reserved. It never triggers handover.`,
      metrics: [
        { h: 'Ready for my decision', v: ready.length, note: 'Checks complete' },
        { h: 'Escalated to me', v: esc_.length, note: 'By reviewers or approvers' },
        { h: 'Above my limit', v: above.length, note: 'Escalate upward', bad: above.length },
        { h: 'My limit', v: $m(limit), note: 'Total lease price' }
      ],
      rows: [
        [
          {
            title: 'To decide',
            label: role,
            rows: [
              ...ready.map(a => appRow(a, sc(a), { chip: a.escalation ? 'Escalated' : a.status })),
              ...auth.map(a => appRow(a, 'Company authorization needed on the agreement', { chip: 'Awaiting' })),
              ...above.map(a => appRow(a, `Total is above your limit. Needs a ${E.requiredApprover(a)}`, { chip: 'Refer' }))
            ],
            empty: 'No decisions waiting.'
          },
          {
            title: 'Your recent decisions',
            label: 'Record',
            rows: mine.slice(0, 6).map(d => appRow(d.app, `${fd(d.date)}, score ${d.score ?? 'n/a'}${d.deviated ? ', against advice' : ''}`, { chip: d.outcome })),
            emptyText: 'You have not decided anything yet.'
          }
        ]
      ]
    };
  }

  function dInventory() {
    const sb = E.stockByModel(),
      low = sb.filter(x => x.low),
      n = s => E.s.devices.filter(d => d.status === s).length,
      ready = A_(['Ready for Handover']),
      need = A_(['Agreement Pending', 'Deposit Pending']).filter(a => !a.deviceId);
    const dev = E.s.devices.find(d => d.id === ui.devId) || E.s.devices[0];
    const alloc = E.s.devices.filter(d => ['Reserved', 'Issued'].includes(d.status));
    const holder = d => {
      const L = E.s.leases.find(l => l.deviceId === d.id),
        a = d.applicationId && E.app(d.applicationId);
      return L
        ? { t: `IMEI ${d.imei}`, sub: `${prodName(d.productId)}, ${custName(L.customerId)}, lease ${L.id}`, act: 'openLease', id: L.id }
        : { t: `IMEI ${d.imei}`, sub: `${prodName(d.productId)}, held for ${a ? a.ref + ' ' + custName(a.customerId) : 'an application'}`, act: a ? 'openApp' : 'nav', id: a ? a.id : 'inventory' };
    };
    return {
      eyebrow: 'Inventory',
      title: 'Stock and handover',
      intro: `${plural(low.length, 'model is', 'models are')} low on stock. ${plural(ready.length, 'phone is', 'phones are')} paid for and waiting at handover, and ${plural(need.length, 'approved application has', 'approved applications have')} no phone reserved.`,
      metrics: [
        { h: 'Available devices', v: n('In Stock'), note: 'In stock, ready to reserve', good: 1 },
        { h: 'Reservations', v: n('Reserved'), note: 'Held for an application' },
        { h: 'Allocated', v: n('Issued'), note: 'Issued to customers' },
        { h: 'Low stock models', v: low.length, note: `At or below ${E.s.settings.lowStock} in stock`, bad: low.length }
      ],
      rows: [
        [
          {
            title: 'Handover and reservations',
            label: 'Inventory',
            rows: [
              ...ready.map(a => appRow(a, 'Deposit confirmed. Record the handover')),
              ...need.map(a => appRow(a, `Reserve a phone${a.expiresAt ? ', reservation ends ' + fd(a.expiresAt) : ''}`, { chip: a.status }))
            ],
            empty: 'Nothing to hand over or reserve.'
          },
          {
            title: 'Stock by model',
            label: 'Inventory',
            html: `<table class="t"><thead><tr><th>Model</th><th class="r">In stock</th><th class="r">Reserved</th><th class="r">Issued</th><th class="r">Owned</th></tr></thead><tbody>${sb.map(x => `<tr><td>${esc(prodName(x.product.id))}${x.low ? ' ' + chip('Low stock').replace('chip', 'chip bad') : ''}</td><td class="r">${x.inStock}</td><td class="r">${x.reserved}</td><td class="r">${x.issued}</td><td class="r">${x.owned}</td></tr>`).join('')}</tbody></table>`
          }
        ],
        [
          {
            title: 'Serial and IMEI history',
            label: 'Trace',
            html: dev
              ? `<div class="card-body"><label class="muted small">Phone<br><select data-act="pickDev" style="margin:4px 0 12px">${E.s.devices.map(d => `<option value="${d.id}" ${d.id === dev.id ? 'selected' : ''}>${d.imei}, ${esc(prodName(d.productId))}</option>`).join('')}</select></label><div class="row" style="margin-bottom:8px">${chip(dev.status)}<span class="muted small">${esc(dev.condition)}</span></div><ul class="tl">${(dev.history || []).slice().reverse().map(h => `<li><b>${esc(h.event)}</b> <span class="muted small">${fd(h.date)}, ${esc(h.by)}</span></li>`).join('') || '<li class="muted">No history recorded.</li>'}</ul></div>`
              : '',
            emptyText: 'No phones registered.'
          },
          {
            title: 'Allocation',
            label: 'Inventory',
            rows: alloc.map(d => ({ ...holder(d), chip: d.status })),
            emptyText: 'No phones are reserved or issued.'
          }
        ]
      ]
    };
  }

  function chartCard() {
    const s = E.stats(),
      mx = Math.max(1, ...s.monthly.map(m => Math.max(m.expected, m.collectedInst)));
    return {
      title: 'Expected against collected',
      label: 'Finance',
      html: `<div class="card-body"><div class="bars">${s.monthly.slice(-6).map(m => `<div><div class="pair"><i class="exp" title="Expected ${$m(m.expected)}" style="height:${(m.expected / mx) * 100}%"></i><i class="col" title="Collected ${$m(m.collectedInst)}" style="height:${(m.collectedInst / mx) * 100}%"></i></div><span>${MON[+m.month.slice(5) - 1]}</span></div>`).join('')}</div><div class="legend"><span><i style="background:var(--line)"></i>Installments falling due</span><span><i style="background:var(--brand)"></i>Cash collected against installments</span></div></div>`
    };
  }

  function dFinance() {
    const T = E.s.date,
      mo = T.slice(0, 7),
      day = E.dailyCollections(7),
      td = day[0],
      rq = E.requestsVsReceived(T),
      rm = E.requestsVsReceived(mo),
      rev = E.reversals(),
      revM = rev.filter(e => e.date.startsWith(mo));
    const quar = E.s.payments.filter(p => p.status === 'Quarantined'),
      ev = E.s.events.filter(e => ['Unmatched', 'Retry queued'].includes(e.status)),
      dis = E.s.disputes.filter(d => d.status === 'Open'),
      mxd = Math.max(1, ...day.map(d => d.cash));
    const pair = (n, a) => `${n} (${$m(a)})`;
    return {
      eyebrow: 'Finance',
      title: 'Reconciliation desk',
      intro: `${plural(quar.length + ev.length, 'exception needs', 'exceptions need')} review. A payment counts only after M-PESA confirms it, and no one can mark one paid by hand.`,
      metrics: [
        { h: 'Collected today', v: $m(td.net), note: `${plural(td.count, 'payment', 'payments')}, ${$m(td.reversed)} reversed`, good: td.net > 0 },
        { h: 'Confirmed of requested', v: `${rq.confirmed} of ${rq.requested}`, note: `${$m(rq.confirmedAmt)} of ${$m(rq.requestedAmt)} requested today` },
        { h: 'Unmatched and held', v: quar.length + ev.length, note: 'Quarantined, unmatched, retry', bad: quar.length + ev.length },
        { h: 'Reversals this month', v: $m(revM.reduce((s, e) => s - e.cash, 0)), note: plural(revM.length, 'reversal', 'reversals'), bad: revM.length }
      ],
      rows: [
        [
          {
            title: 'Reconciliation queue',
            label: 'Finance',
            rows: [
              ...quar.map(p => ({ t: `${p.id}: received ${$m(p.receivedAmount)}`, sub: `Expected ${$m(p.amount)} on ${p.leaseId}. Not applied`, chip: 'Quarantined', act: 'nav', id: 'payments' })),
              ...ev.map(e => ({ t: `${e.id}: ${e.kind === 'C2B' ? 'paybill notice' : 'callback'}${e.kind === 'C2B' ? ', ' + $m(e.payload.Amount) : ''}`, sub: e.note, chip: e.status, act: 'nav', id: 'payments' }))
            ],
            empty: 'Ledger and M-PESA agree.'
          },
          {
            title: 'Daily collections',
            label: 'Last 7 days',
            html: `<table class="t"><thead><tr><th>Date</th><th class="r">Payments</th><th class="r">Cash in</th><th class="r">Reversed</th><th class="r">Net</th></tr></thead><tbody>${day.map(d => `<tr><td class="nowrap">${fd(d.date)}</td><td class="r">${d.count}</td><td class="r">${$m(d.cash)}<div style="height:4px;margin-top:4px;border-radius:3px;background:var(--brand);width:${(d.cash / mxd) * 100}%;margin-left:auto"></div></td><td class="r">${d.reversed ? $m(d.reversed) : ''}</td><td class="r"><b>${$m(d.net)}</b></td></tr>`).join('')}</tbody></table>`
          }
        ],
        [
          {
            title: 'Expected against received',
            label: 'Finance',
            html: `<table class="t"><thead><tr><th></th><th class="r">Today</th><th class="r">This month</th></tr></thead><tbody><tr><td>Installments fallen due</td><td class="r">${$m(rq.due)}</td><td class="r">${$m(rm.due)}</td></tr><tr><td>Prompts requested</td><td class="r">${pair(rq.requested, rq.requestedAmt)}</td><td class="r">${pair(rm.requested, rm.requestedAmt)}</td></tr><tr><td>Confirmed by M-PESA</td><td class="r">${pair(rq.confirmed, rq.confirmedAmt)}</td><td class="r">${pair(rm.confirmed, rm.confirmedAmt)}</td></tr><tr><td>Still pending</td><td class="r">${rq.pending}</td><td class="r">${rm.pending}</td></tr><tr><td>Failed, cancelled or expired</td><td class="r">${rq.failed}</td><td class="r">${rm.failed}</td></tr><tr><td>Held for review</td><td class="r">${rq.quarantined}</td><td class="r">${rm.quarantined}</td></tr><tr><td>Reversed</td><td class="r">${rq.reversed}</td><td class="r">${rm.reversed}</td></tr></tbody></table>`
          },
          {
            title: 'Reversals',
            label: 'Ledger',
            rows: rev.slice(0, 6).map(e => ({ t: `${$m(-e.cash)} on ${e.leaseId}`, sub: `${fd(e.date)}. ${e.reason}`, chip: 'Reversed', act: 'openLease', id: e.leaseId })),
            emptyText: 'No reversals.'
          }
        ],
        [chartCard(), { title: 'Open disputes', label: 'Finance', rows: dis.map(d => ({ t: `${d.id} on ${d.leaseId}`, sub: d.reason, chip: 'Disputed', act: 'openLease', id: d.leaseId })), empty: 'No open disputes.' }]
      ]
    };
  }

  function dFinApprover() {
    const adj = E.s.adjustments,
      pend = adj.filter(x => x.status === 'Pending approval'),
      done = adj.filter(x => x.status !== 'Pending approval').slice().reverse(),
      m = E.s.date.slice(0, 7);
    const credit = E.s.leases.reduce((s, L) => s + E.creditBalance(L), 0);
    return {
      eyebrow: 'Finance approval',
      title: 'Adjustment approvals',
      intro: 'Waivers and refunds need a reason and your approval. You cannot approve one you requested, and balances are never edited by hand.',
      metrics: [
        { h: 'Waiting for approval', v: pend.length, note: 'Requested by Finance' },
        { h: 'Value waiting', v: $m(pend.reduce((s, x) => s + x.amount, 0)), note: 'Waivers and refunds' },
        { h: 'Approved this month', v: adj.filter(x => x.status === 'Approved' && (x.decidedAt || '').startsWith(m)).length, note: 'Posted to the ledger', good: 1 },
        { h: 'Customer credit held', v: $m(credit), note: 'Overpayments not yet applied' }
      ],
      rows: [
        [
          {
            title: 'To approve',
            label: 'Finance approver',
            rows: pend.map(x => ({
              t: `${x.type} of ${$m(x.amount)} on ${x.leaseId}`,
              sub: `${x.reason} (requested by ${x.requestedBy}). Balance ${$m(x.before)} to ${$m(x.after)}`,
              act: 'openLease',
              id: x.leaseId,
              extra: btn('adjDecide', 'Approve', { sm: 1, cls: 'primary', d: { id: x.id, ok: 1 } }) + btn('adjDecide', 'Decline', { sm: 1, d: { id: x.id, ok: 0 } })
            })),
            empty: 'No adjustments waiting.'
          },
          {
            title: 'Recently decided',
            label: 'Record',
            rows: done.slice(0, 6).map(x => ({
              t: `${x.type} of ${$m(x.amount)} on ${x.leaseId}`,
              sub: `${x.status} by ${x.decidedBy || 'n/a'}, ${fd(x.decidedAt)}`,
              chip: x.status,
              act: 'openLease',
              id: x.leaseId
            })),
            emptyText: 'Nothing decided yet.'
          }
        ]
      ]
    };
  }

  function dCollect() {
    const st = E.stats(),
      T = E.s.date,
      tasks = E.s.tasks
        .filter(t => t.status !== 'Resolved')
        .map(t => {
          const L = E.lease(t.leaseId),
            i = L.installments.find(x => x.id === t.instId);
          return { t, L, i, days: E.instState(L, i).daysPast, owed: E.instOutstanding(L, i) };
        })
        .sort((a, b) => b.days - a.days);
    const od = [];
    for (const L of E.s.leases) {
      if (L.activationDate && !L.closed) {
        for (const i of L.installments) {
          const x = E.instState(L, i);
          if (x.status === 'Overdue') {
            od.push({ L, i, x, task: E.s.tasks.find(t => t.instId === i.id && t.status !== 'Resolved') });
          }
        }
      }
    }
    od.sort((a, b) => b.x.daysPast - a.x.daysPast);
    const pr = E.promises(),
      open = pr.filter(p => p.state === 'Upcoming').length,
      broken = pr.filter(p => p.state === 'Broken').length,
      kept = pr.filter(p => p.state === 'Kept').length,
      wl = E.workload(),
      unc = tasks.filter(x => !x.t.contacts.length).length;
    const dis = E.s.disputes.filter(d => d.status === 'Open'),
      avg = od.length ? Math.round(od.reduce((s, o) => s + o.x.daysPast, 0) / od.length) : 0;
    return {
      eyebrow: 'Collections',
      title: 'Follow-up desk',
      intro: `${plural(od.length, 'installment is', 'installments are')} overdue. Log every contact. You cannot add penalties or change terms, and disputed amounts pause here.`,
      metrics: [
        { h: 'Overdue installments', v: od.length, note: `${$m(st.overdueAmt)} owed`, bad: od.length },
        { h: 'Average days past due', v: avg, note: 'Across overdue installments' },
        { h: 'Promises to pay', v: open, note: `${broken} broken, ${kept} kept`, good: !broken },
        { h: 'Follow-up workload', v: tasks.length, note: `${unc} not contacted yet`, bad: unc }
      ],
      rows: [
        [
          {
            title: 'Call list, oldest first',
            label: 'Collections',
            rows: tasks.map(x => {
              const lc = x.t.contacts.slice(-1)[0];
              return {
                t: `${custName(x.L.customerId)}, installment ${x.i.no}`,
                sub: `${$m(x.owed)} owed, ${x.days} days past due. ${lc ? 'Last contact ' + fd(lc.date) + ': ' + lc.outcome : 'Not contacted yet'}${x.t.promiseDate ? '. Promised ' + fd(x.t.promiseDate) : ''}`,
                chip: x.t.status,
                act: 'openLease',
                id: x.L.id,
                extra: btn('contact', 'Log contact', { sm: 1, d: { id: x.t.id } })
              };
            }),
            empty: 'No overdue accounts to chase.'
          },
          {
            title: 'Workload by officer',
            label: 'Team',
            html: `<table class="t"><thead><tr><th>Officer</th><th class="r">Open</th><th class="r">Promised</th><th class="r">Not contacted</th><th class="r">Contacts, 7 days</th></tr></thead><tbody>${wl.map(w => `<tr><td>${esc(w.officer)}</td><td class="r">${w.open}</td><td class="r">${w.promised}</td><td class="r">${w.uncontacted}</td><td class="r">${w.contactsWeek}</td></tr>`).join('')}</tbody></table>`
          }
        ],
        [
          {
            title: 'Overdue installments',
            label: 'Days past due',
            html: od.length
              ? `<div class="scroll"><table class="t"><thead><tr><th>Customer</th><th>Due</th><th class="r">Owed</th><th class="r">Days late</th><th>Status</th></tr></thead><tbody>${od.map(o => `<tr><td><button class="link" data-act="openLease" data-id="${o.L.id}">${esc(custName(o.L.customerId))}</button><br><span class="muted small">${o.L.id}, installment ${o.i.no}</span></td><td class="nowrap">${fd(o.i.due)}</td><td class="r">${$m(o.x.outstanding)}${o.x.partial ? '<br><span class="muted small">part paid</span>' : ''}</td><td class="r"><b>${o.x.daysPast}</b></td><td>${o.task ? chip(o.task.status) : chip('Overdue')}${o.x.disputed ? ' ' + chip('Disputed') : ''}</td></tr>`).join('')}</tbody></table></div>`
              : '',
            emptyText: 'Nothing is overdue.'
          },
          {
            title: 'Promises to pay',
            label: 'Follow-up',
            html: pr.length
              ? `<table class="t"><thead><tr><th>Customer</th><th>Promised</th><th>Outcome</th></tr></thead><tbody>${pr.map(p => `<tr><td>${esc(custName(p.L.customerId))}<br><span class="muted small">Installment ${p.i.no}, ${$m(p.i.amount)}</span></td><td class="nowrap">${fd(p.task.promiseDate)}</td><td>${chip(p.state === 'Kept' ? 'Paid' : p.state === 'Broken' ? 'Failed' : 'Pending').replace('>' + (p.state === 'Kept' ? 'Paid' : p.state === 'Broken' ? 'Failed' : 'Pending') + '<', '>' + p.state + '<')}</td></tr>`).join('')}</tbody></table>`
              : '',
            emptyText: 'No promises recorded.'
          }
        ],
        [
          { title: 'Arrears by age', label: 'Collections', html: tbl([...Object.entries(st.aging).map(([k, v]) => [k, $m(v)]), ['<b>Total overdue</b>', `<b>${$m(st.overdueAmt)}</b>`]]) },
          { title: 'Disputes (collections paused)', label: 'Finance', rows: dis.map(d => ({ t: `${d.id} on ${d.leaseId}`, sub: d.reason, chip: 'Disputed', act: 'openLease', id: d.leaseId })), empty: 'No disputes pausing collections.' }
        ]
      ]
    };
  }

  function dAudit() {
    const T = E.s.date,
      au = E.s.audit,
      access = au.filter(a => a.kind === 'SECURITY' || a.action === 'PERMISSIONS'),
      cons = E.s.customers.filter(c => c.consent && c.consent.given),
      dec = allDecisions(),
      rs = E.reviewStats();
    const quar = E.s.payments.filter(p => p.status === 'Quarantined'),
      adj = E.s.adjustments;
    const exc = [
      ...rs.exceptions.map(x => appRow(x.app, x.why, { chip: x.kind })),
      ...quar.map(p => ({ t: `${p.id} held for review`, sub: `Received ${$m(p.receivedAmount)}, expected ${$m(p.amount)}`, chip: 'Quarantined', act: 'nav', id: 'payments' })),
      ...E.reversals().map(e => ({ t: `Reversal on ${e.leaseId}`, sub: `${fd(e.date)}. ${e.reason}`, chip: 'Reversed', act: 'openLease', id: e.leaseId })),
      ...adj.map(x => ({ t: `${x.type} of ${$m(x.amount)} on ${x.leaseId}`, sub: `${x.reason}. Requested by ${x.requestedBy}${x.decidedBy ? ', decided by ' + x.decidedBy : ''}`, chip: x.status, act: 'openLease', id: x.leaseId }))
    ];
    const row = a => ({
      t: `${a.action}: ${a.entity}`,
      sub: `${a.actor}, ${fd(a.date)}. ${a.detail}`.slice(0, 160),
      chip: a.kind === 'SECURITY' ? 'Rejected' : a.kind === 'WARN' ? 'Pending' : '',
      act: 'nav',
      id: 'audit'
    });
    return {
      eyebrow: E.role === 'Auditor' ? 'Audit' : 'Compliance',
      title: 'Assurance desk',
      intro: 'Read-only view of what happened, who did it and when. Audit records are append-only and nobody can edit them.',
      metrics: [
        { h: 'Audit trail', v: au.length, note: `${au.filter(a => a.date === T).length} entries today` },
        { h: 'Access events', v: access.length, note: `${access.filter(a => a.kind === 'SECURITY').length} refused, ${access.filter(a => a.action === 'PERMISSIONS').length} permission changes`, bad: access.filter(a => a.kind === 'SECURITY').length },
        { h: 'Consent records', v: `${cons.length} of ${E.s.customers.length}`, note: 'Customers with recorded consent', good: cons.length === E.s.customers.length },
        { h: 'Exceptions', v: exc.length, note: 'Overrides, holds, reversals, adjustments', bad: exc.length }
      ],
      rows: [
        [
          { title: 'Audit trail', label: 'Latest', rows: au.slice(-8).reverse().map(row), emptyText: 'Nothing recorded yet.' },
          { title: 'Access events', label: 'Security', rows: access.slice(-8).reverse().map(row), empty: 'No refused actions or permission changes.' }
        ],
        [
          {
            title: 'Consent records',
            label: 'Customers',
            html: `<div class="scroll"><table class="t"><thead><tr><th>Customer</th><th>Consent given</th><th>Identity</th></tr></thead><tbody>${E.s.customers.map(c => `<tr><td>${esc(c.name)}<br><span class="muted small">${c.id}</span></td><td class="nowrap">${c.consent && c.consent.given ? fd(c.consent.at) : chip('Failed').replace('>Failed<', '>Missing<')}</td><td>${chip(c.kyc.status === 'Pending' ? 'Pending' : c.kyc.status)}${c.kyc.by ? `<br><span class="muted small">${esc(c.kyc.by)}, ${fd(c.kyc.at)}</span>` : ''}</td></tr>`).join('')}</tbody></table></div>`
          },
          {
            title: 'Approval history',
            label: 'Decisions',
            rows: dec.slice(0, 8).map(d => appRow(d.app, `${d.by}, ${fd(d.date)} ${hhmm(d.ts)}${d.score != null ? `. Score ${d.score}, advised ${d.recommendation}` : ''}${d.deviated ? '. Against advice' : ''}. ${d.reason}`, { chip: d.outcome })),
            emptyText: 'No decisions yet.'
          }
        ],
        [{ title: 'Exceptions', label: 'Review', rows: exc.slice(0, 10), empty: 'No exceptions.' }]
      ]
    };
  }

  /* ---------- application view ---------- */
  const FLOW = ['Draft', 'Submitted', 'Under Review', 'Approved', 'Agreement Pending', 'Deposit Pending', 'Ready for Handover', 'Activated'];

  function queueHtml() {
    if (myCust()) return '';
    const st = ['Submitted', 'Under Review', 'On Hold', 'More Information Required'];
    const q = E.s.apps.filter(a => st.includes(a.status));
    if (!q.length) return '';
    return `<div class="panel flat scroll"><div class="ph"><h2>Approval queue</h2><span class="muted small">Submitted applications wait here for a Credit/Risk Officer, then an approver with enough authority. Reviews are due ${E.s.settings.reviewSlaDays} days after submission.</span></div><table class="t" style="margin-top:6px"><thead><tr><th>Reference</th><th>Customer</th><th class="r">Lease total</th><th>Decision level</th><th>Assigned to</th><th>Waiting</th><th>Status</th></tr></thead><tbody>${q.map(a => {
      const o = a.offer || E.buildOffer(E.pricing(a.pricingId)),
        late = a.queue && ['Submitted', 'Under Review'].includes(a.status) && E.s.date > a.queue.due;
      return `<tr class="click" data-act="openApp" data-id="${a.id}"><td><b>${a.ref}</b></td><td>${esc(custName(a.customerId))}</td><td class="r">${$m(o.total)}</td><td>${E.requiredApprover(a)}${a.escalation ? `<br><span class="muted small">Escalated to ${a.escalation.to}</span>` : ''}</td><td>${esc((a.queue && a.queue.assignedTo) || 'Unassigned')}</td><td>${D.diff(E.s.date, a.submittedAt || a.createdAt)} days${late ? ' ' + chip('Overdue') : ''}</td><td>${chip(a.status)}</td></tr>`;
    }).join('')}</tbody></table></div>`;
  }

  function vApps() {
    const list = E.s.apps.filter(a => (ui.appFilter === 'All' || a.status === ui.appFilter) && (!myCust() || a.customerId === myCust())).slice().reverse();
    const statuses = ['All', ...new Set(E.s.apps.map(a => a.status))];
    return `<div class="ph"><div><h1>Applications</h1><p class="lede" style="margin:0">Each one moves through review, approval, agreement, deposit and handover. Switch roles at the top to do each step.</p></div><div class="row">${btn('newCust', 'Register customer', { off: !E.can('customer.register') })}${btn('newApp', 'New application', { cls: 'primary', off: !E.can('app.create') })}</div></div>
    <div style="margin-top:14px">${queueHtml()}</div>
    <div class="ph" style="margin-top:6px"><h2>All applications</h2><label class="muted small">Show <select data-act="appFilter" style="width:auto">${statuses.map(s => `<option ${s === ui.appFilter ? 'selected' : ''}>${s}</option>`).join('')}</select></label></div>
    <div class="panel flat scroll"><table class="t"><thead><tr><th>Reference</th><th>Customer</th><th>Phone and term</th><th>Status</th><th>Started</th></tr></thead><tbody>${list.map(a => {
      const p = E.pricing(a.pricingId);
      return `<tr class="click" data-act="openApp" data-id="${a.id}"><td><b>${a.ref}</b></td><td>${esc(custName(a.customerId))}</td><td>${esc(prodName(p.productId))}, ${p.months} months</td><td>${chip(a.status)}</td><td>${fd(a.createdAt)}</td></tr>`;
    }).join('') || `<tr><td colspan="5" class="empty">No applications yet.</td></tr>`}</tbody></table></div>`;
  }

  function waiting(a) {
    const g = a.agreement;
    return ({
      Draft: 'Sales Agent or Customer: upload documents and submit',
      'More Information Required': 'Sales Agent or Customer: supply what was asked for and resubmit',
      Submitted: 'Credit/Risk Officer: pick up the review',
      'Under Review': `Credit/Risk Officer: KYC, assessment, documents and terms. Then a ${E.requiredApprover(a)} or higher decides`,
      'On Hold': 'Credit/Risk Officer or Approver: resume the review once the hold reason is cleared',
      'Agreement Pending': g ? `${g.customer ? '' : 'The customer must sign. '}${g.company ? '' : 'A company representative must authorize. '}A phone can be reserved now` : '',
      'Deposit Pending': 'Inventory Officer: reserve a phone if none yet. Customer: pay the deposit',
      'Ready for Handover': 'Inventory Officer: hand the phone over. This is a separate, deliberate step'
    })[a.status] || '';
  }

  function termsBlock(o, activation) {
    const due = i => (activation ? fd(D.addMonths(activation, i + 1)) : `${i + 1} month${i ? 's' : ''} after handover`);
    return `<div class="facts"><div><span>Deposit, paid before handover</span><b>${$m(o.deposit)}</b></div><div><span>Remaining balance</span><b>${$m(o.balance)}</b></div><div><span>${o.count} monthly installments</span><b>${$m(o.installments[0])}${o.installments[o.count - 1] !== o.installments[0] ? ` (last ${$m(o.installments[o.count - 1])})` : ''}</b></div><div><span>Total payable, no other charges</span><b>${$m(o.total)}</b></div></div>
    <div class="scroll"><table class="t"><thead><tr><th>Payment</th><th>When</th><th class="r">Amount</th></tr></thead><tbody><tr><td>Deposit</td><td>Before handover</td><td class="r">${$m(o.deposit)}</td></tr>${o.installments.map((x, i) => `<tr><td>Installment ${i + 1}</td><td>${due(i)}</td><td class="r">${$m(x)}</td></tr>`).join('')}<tr><td><b>Total</b></td><td></td><td class="r"><b>${$m(o.total)}</b></td></tr></tbody></table></div>
    <p class="muted small" style="margin-bottom:0">Grace period of ${o.graceDays} calendar days after each due date. Price version ${o.pricingVersion}.</p>`;
  }

  const hhmm = ts => new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

  function assessmentPanel(a) {
    if (!a.assessment) return '';
    if (!E.can('risk.view')) {
      return `<div class="panel"><h2>Credit assessment</h2><div class="note warn">Risk and credit data is restricted to Credit/Risk Officers, Approvers, Auditors and Compliance. You are acting as ${esc(E.role)}.</div></div>`;
    }
    const m = E.getAssessment(a.id),
      I = m.inputs,
      rc = m.recommendation === 'Approve' ? 'ok' : m.recommendation === 'Refer' ? 'warn' : 'bad',
      h = m.hist;
    return `<div class="panel"><div class="ph"><h2>Credit assessment</h2><span class="muted small">Recorded by ${esc(m.by)}, ${fd(m.at)}. The score is advisory; the reviewer decides under company policy.</span></div>
    <div class="row" style="margin-bottom:6px"><b style="font-size:28px;letter-spacing:-.02em">${m.score}</b><span class="muted">of 100, ${m.band}</span><span class="chip ${rc}">Advisory: ${m.recommendation}</span></div><div class="meter"><i style="width:${m.score}%"></i></div>
    ${m.hardStops.length ? `<div class="note bad" style="margin-top:14px"><b>Policy hard stop.</b> Approval is blocked: ${esc(m.hardStops.join('; '))}.</div>` : ''}
    <div class="scroll" style="margin-top:12px"><table class="t"><thead><tr><th>Factor</th><th class="r">Points</th><th>Basis</th></tr></thead><tbody>${m.comps.map(c => `<tr><td>${c.name}</td><td class="r">${c.pts} of ${c.max}</td><td class="muted">${esc(c.basis)}</td></tr>`).join('')}</tbody></table></div>
    <div class="two" style="margin-top:14px"><div><h3>Product eligibility</h3><ul class="plain">${m.elig.map(x => `<li><span>${esc(x.rule)}</span>${chip(x.ok ? 'Pass' : 'Failed')}</li>`).join('')}</ul></div>
    <div><h3>Fraud and duplicate checks</h3><ul class="plain">${m.flags.map(f => `<li><span>${esc(f.text)}</span><span class="chip ${f.sev === 'high' ? 'bad' : 'warn'}">${f.sev}</span></li>`).join('') || '<li><span class="muted">No indicators found.</span></li>'}</ul></div></div>
    <div class="two" style="margin-top:14px"><div><h3>History with us</h3><dl class="kv"><dt>Leases</dt><dd>${h.leases} (${h.closed} completed)</dd><dt>Installments on time</dt><dd>${h.installments ? `${h.onTime} of ${h.installments}` : 'No history'}</dd><dt>Longest delay</dt><dd>${h.maxDaysLate} days</dd><dt>Overdue now</dt><dd>${h.currentOverdue}</dd><dt>Disputes</dt><dd>${h.disputes}</dd><dt>Current exposure</dt><dd>${$m(h.exposure)}</dd></dl></div>
    <div><h3>Income and capacity</h3><dl class="kv"><dt>Source</dt><dd>${{ Salaried: 'Salaried', Business: 'Business cash flow', Casual: 'Casual or mobile money' }[I.source]}</dd><dt>Income used</dt><dd>${$m(m.basis)}</dd><dt>Obligations</dt><dd>${$m(I.obligations)}</dd><dt>Installment share</dt><dd>${m.ratio}%</dd><dt>With obligations</dt><dd>${m.dsr}%</dd><dt>Left after obligations</dt><dd>${$m(m.disposable)}</dd>${I.notes ? `<dt>Notes</dt><dd>${esc(I.notes)}</dd>` : ''}</dl></div></div></div>`;
  }

  function decisionsPanel(a) {
    const d = (a.decisions || []).slice().reverse();
    if (!d.length) return '';
    const risk = E.can('risk.view');
    return `<div class="panel flat scroll"><h2>Decision record</h2><table class="t" style="margin-top:8px"><thead><tr><th>Date and time</th><th>By</th><th>Outcome</th><th>Reason</th></tr></thead><tbody>${d.map(x => `<tr><td class="nowrap">${fd(x.date)}<br><span class="muted small">${hhmm(x.ts)}</span></td><td>${esc(x.by)}</td><td>${chip(x.outcome)}${x.deviated ? '<br><span class="chip warn" style="margin-top:4px">Against advice</span>' : ''}${risk && x.score != null ? `<br><span class="muted small">Score ${x.score}, advised ${x.recommendation}</span>` : ''}</td><td>${x.label ? `<b>${esc(x.label)}</b><br>` : ''}${esc(x.reason)}</td></tr>`).join('')}</tbody></table></div>`;
  }

  function agreementDocHtml(doc, g) {
    const sig = `<h3>Acceptance and authorization</h3><dl class="kv"><dt>Customer</dt><dd>${g.customer ? `${esc(g.customer.signedAs)}, signed ${fd(g.customer.at)}` : '<span class="muted">Not yet signed</span>'}</dd><dt>For ${esc(doc.company)}</dt><dd>${g.company ? `${esc(g.company.by)}, authorized ${fd(g.company.at)}` : '<span class="muted">Not yet authorized</span>'}</dd></dl>`;
    const ho = g.handoverRecord
      ? `<h3>Handover record</h3><dl class="kv"><dt>IMEI</dt><dd>${g.handoverRecord.imei}</dd><dt>Handed over</dt><dd>${fd(g.handoverRecord.date)}</dd><dt>Accessories</dt><dd>${esc(g.handoverRecord.accessories)}</dd><dt>Condition</dt><dd>${esc(g.handoverRecord.condition)}</dd></dl>`
      : '';
    return `<div class="doc"><h2>Phone lease agreement</h2>${doc.sections.map(s => `<h3>${esc(s.title)}</h3>` + (s.rows ? `<dl class="kv">${s.rows.map(r => `<dt>${esc(r[0])}</dt><dd>${esc(r[1])}</dd>`).join('')}</dl>` : '') + (s.table ? `<table class="t"><tbody>${s.table.map((r, i) => `<tr><td>${i === s.table.length - 1 && s.id === 'charges' ? '<b>' + esc(r[0]) + '</b>' : esc(r[0])}</td><td class="muted">${esc(r[1])}</td><td class="r">${$m(r[2])}</td></tr>`).join('')}</tbody></table>` : '') + (s.text ? `<p>${esc(s.text)}</p>` : '')).join('')}${sig}${ho}<p class="muted small">Template wording. Have the company's legal adviser approve it before real use.</p></div>`;
  }

  function agreementPanel(a) {
    const g = a.agreement,
      prev = a.agreements || [];
    if (!g && !prev.length) return '';
    let h = `<div class="panel"><div class="ph"><h2>Lease agreement</h2>${g ? chip(g.accepted ? 'Signed' : 'Awaiting signatures') : ''}</div>`;
    if (g) {
      h += `<dl class="kv"><dt>Version</dt><dd>${g.id}, version ${g.version}, from price version ${g.offerVersion}, generated ${fd(g.generatedAt)}</dd><dt>Customer signature</dt><dd>${g.customer ? `${chip('Signed')} ${esc(g.customer.signedAs)}, ${fd(g.customer.at)}` : chip('Awaiting')}</dd><dt>Company authorization</dt><dd>${g.company ? `${chip('Signed')} ${esc(g.company.by)}, ${fd(g.company.at)}` : chip('Awaiting')}</dd></dl><details style="margin-top:12px"><summary class="link">Read the full agreement</summary><div style="margin-top:10px">${agreementDocHtml(g.doc, g)}</div></details>`;
    } else {
      h += '<p class="muted" style="margin:0">The agreement was withdrawn. A new version is issued when the application is approved again.</p>';
    }
    if (prev.length) {
      h += `<h3 style="margin-top:14px">Earlier versions</h3><ul class="plain">${prev.map(v => `<li><span>Version ${v.version} (${v.id}), from price version ${v.offerVersion}<br><span class="muted small">${esc(v.reason)}, ${fd(v.supersededAt)}</span></span>${chip('Superseded')}</li>`).join('')}</ul>`;
    }
    return h + '</div>';
  }

  function vApp() {
    const a = E.app(ui.appId),
      c = E.cust(a.customerId),
      p = E.pricing(a.pricingId),
      L = E.leaseOfApp(a);
    const offer = a.offer || E.buildOffer(p),
      risk = E.can('risk.view'),
      g = a.agreement;
    const R = (x, y) => (E.can(x) ? y : '');
    const idx = FLOW.indexOf(a.status),
      alt = idx < 0;
    const steps = `<div class="steps">${FLOW.map((s, i) => `<span class="step ${i === idx ? 'now' : !alt && i < idx ? 'done' : ''}">${s}</span>`).join('')}</div>${alt ? `<div class="row small" style="margin-top:6px"><span class="muted">Outcome:</span>${chip(a.status)}</div>` : ''}`;
    const docs = Object.entries(DOC_KINDS)
      .map(
        ([k, l]) =>
          `<li><span>${l}${a.docs[k] ? `<br><span class="muted small">${esc(a.docs[k].name)}, ${a.docs[k].sizeKB} KB</span>` : ''}</span>${a.docs[k] ? chip('Received') : ['Draft', 'More Information Required'].includes(a.status) && E.can('app.create') ? `<input type="file" data-doc="${k}" accept=".pdf,.jpg,.jpeg,.png" style="width:auto;max-width:210px;border:0;padding:0">` : '<span class="muted small">Missing</span>'}</li>`
      )
      .join('');
    let act = '';
    const rev = ['Submitted', 'Under Review'].includes(a.status);
    if (['Draft', 'More Information Required'].includes(a.status)) {
      act = R('app.submit', btn('submitApp', 'Submit application', { cls: 'primary' }));
    }
    if (a.status === 'Submitted') {
      act += R('kyc.verify', btn('claim', 'Pick up review', { cls: 'primary' }));
    }
    if (rev) {
      act +=
        R('kyc.verify', btn('kyc', 'Verify KYC') + btn('kycService', 'Run verification service') + btn('assess', a.assessment ? 'Update assessment' : 'Record assessment') + btn('review', 'Confirm documents and terms')) +
        R('app.decide', btn('decide', 'Approve', { cls: 'primary', d: { k: 'approve' } }) + btn('decide', 'Reject', { cls: 'danger', d: { k: 'reject' } })) +
        R('app.refer', btn('decide', 'Ask for information', { d: { k: 'info' } }) + btn('decide', 'Put on hold', { d: { k: 'hold' } }) + btn('escalate', 'Escalate'));
    }
    if (a.status === 'On Hold') {
      act = R('app.refer', btn('resume', 'Resume review', { cls: 'primary' }));
    }
    if (a.status === 'Rejected') {
      act = R('app.decide', btn('reopen', 'Reopen for review'));
    }
    if (a.status === 'Agreement Pending') {
      act =
        R('agreement.accept', g && !g.customer ? btn('accept', 'Customer: review and sign', { cls: 'primary' }) : '') +
        R('agreement.authorize', g && !g.company ? btn('authorize', 'Company: authorize agreement', { cls: 'primary' }) : '') +
        R('device.manage', btn('reserve', a.deviceId ? 'Phone reserved' : 'Reserve a phone', { off: !!a.deviceId })) +
        R('agreement.generate', g && !g.customer && !g.company ? btn('regen', 'Regenerate agreement') : '') +
        R('app.decide', btn('changeTerms', 'Change terms'));
    }
    if (a.status === 'Deposit Pending') {
      act =
        R('device.manage', btn('reserve', a.deviceId ? 'Phone reserved' : 'Reserve a phone', { off: !!a.deviceId })) +
        R('payment.initiate', btn('stk', `Request deposit ${$m(E.depositOutstanding(L))} via M-PESA`, { cls: 'primary', d: { purpose: 'deposit' }, off: E.depositOutstanding(L) <= 0 }));
    }
    if (a.status === 'Ready for Handover') {
      act = R('handover', btn('handover', 'Record handover', { cls: 'primary' }) + btn('cancelHandover', 'Cancel handover'));
    }
    if (E.isOpenApp(a)) {
      act += R('app.cancel', btn('cancelApp', 'Cancel application', { cls: 'danger' }));
    }
    if (a.status === 'Activated') {
      act = btn('openLease', 'Open lease ' + L.id, { cls: 'primary', d: { id: L.id } });
    }
    const dev = a.deviceId ? E.device(a.deviceId) : null,
      pays = L ? E.s.payments.filter(x => x.leaseId === L.id && x.purpose === 'deposit') : [];
    const rv = a.review;
    return `<button class="link small" data-act="nav" data-id="applications">Back to applications</button>
    <div class="ph" style="margin-top:8px">
      <div>
        <h1>${a.ref}: ${esc(c.name)}</h1>
        <div class="row">${chip(a.status)}<span class="muted">${esc(prodName(p.productId))}, ${p.months} months</span></div>
      </div>
    </div>${steps}
    <div class="note" style="margin:14px 0 18px"><b>Next:</b> ${esc(waiting(a) || (a.status === 'Activated' ? 'The phone is issued and the lease is being serviced.' : 'This application is closed.'))}${act ? '' : `<br><span class="muted">You are acting as ${esc(E.role)}, which has no action here. Switch role at the top.</span>`}</div>
    ${act ? `<div class="row" style="margin-bottom:18px">${act}</div>` : ''}
    <div class="two"><div>
      <div class="panel"><div class="ph"><h2>${g && g.accepted ? 'Signed terms' : 'Offer disclosed to the customer'}</h2><span class="muted small">Fixed total, no other charges</span></div>${termsBlock(offer, L && L.activationDate)}</div>
      ${agreementPanel(a)}${assessmentPanel(a)}
      ${pays.length ? `<div class="panel flat scroll"><h2>Deposit payments</h2><table class="t" style="margin-top:8px"><thead><tr><th>Payment</th><th class="r">Amount</th><th>Status</th><th>Receipt</th></tr></thead><tbody>${pays.map(x => `<tr><td>${x.id} ${x.channel}</td><td class="r">${$m(x.amount)}</td><td>${chip(x.status)}</td><td>${esc(x.providerTxId || 'None yet')}</td></tr>`).join('')}</tbody></table></div>` : ''}
    </div><div>
      <div class="panel"><h2>Review checks</h2><dl class="kv"><dt>Identity (KYC)</dt><dd>${chip(c.kyc.status)}${c.kyc.note ? `<br><span class="muted small">${esc(c.kyc.by)}: ${esc(c.kyc.note)}</span>` : ''}</dd><dt>Documents verified</dt><dd>${rv ? chip(rv.documents ? 'Pass' : 'Failed') : '<span class="muted">Not yet</span>'}</dd><dt>Lease terms verified</dt><dd>${rv ? chip(rv.terms ? 'Pass' : 'Failed') : '<span class="muted">Not yet</span>'}</dd><dt>Credit assessment</dt><dd>${a.assessment ? (risk ? `${chip(a.assessment.recommendation === 'Approve' ? 'Pass' : a.assessment.recommendation === 'Refer' ? 'Refer' : 'Failed')} score ${a.assessment.score}` : 'Recorded. Details are restricted') : '<span class="muted">Not recorded</span>'}</dd><dt>Decision level</dt><dd>${E.requiredApprover(a)}${a.escalation ? `<br><span class="muted small">Escalated to ${a.escalation.to}: ${esc(a.escalation.reason)}</span>` : ''}</dd>${a.queue && rev ? `<dt>Review due</dt><dd>${fd(a.queue.due)}</dd>` : ''}<dt>Customer</dt><dd>${c.id}, ${esc(c.phone)}</dd><dt>Phone reserved</dt><dd>${dev ? `IMEI ${dev.imei}` : '<span class="muted">None yet</span>'}</dd>${a.expiresAt && ['Agreement Pending', 'Deposit Pending'].includes(a.status) ? `<dt>Reservation ends</dt><dd>${fd(a.expiresAt)}</dd>` : ''}</dl></div>
      ${decisionsPanel(a)}
      <div class="panel"><h2>Documents</h2><ul class="plain">${docs}</ul></div>
      <div class="panel"><h2>History</h2><ul class="tl">${a.history.slice().reverse().map(h => `<li><b>${h.to}</b> <span class="muted small">${fd(h.date)}, ${esc(h.by)}</span>${h.note ? `<br><span class="small">${esc(h.note)}</span>` : ''}</li>`).join('')}</ul></div>
    </div></div>`;
  }

  function vRoles() {
    const can = E.can('perms.manage'),
      S = E.s.settings;
    return `<div class="ph"><div><h1>Roles and access</h1><p class="lede" style="margin:0">The approved minimum access is the starting point. A Super Admin can grant or remove access, and every change goes to the audit log. The safeguards below cannot be switched off.</p></div>${btn('permReset', 'Reset to approved defaults', { off: !can })}</div>
    ${can ? '' : `<div class="note warn" style="margin:14px 0">You are acting as ${esc(E.role)}. Only a Super Admin can change access. Switch role at the top to edit.</div>`}
    <div class="panel flat scroll" style="margin-top:14px"><table class="t matrix"><thead><tr><th>Action</th>${ROLES.map(r => `<th class="c">${r}</th>`).join('')}</tr></thead><tbody>${PERM_ROWS.map(([act, label, note]) => `<tr><td>${label}${note ? `<br><span class="muted small">${note}</span>` : ''}</td>${ROLES.map(r => `<td class="c"><input type="checkbox" data-act="perm" data-a="${act}" data-r="${r}" ${E.s.perms[act].includes(r) ? 'checked' : ''} ${can ? '' : 'disabled'} aria-label="${r}: ${label}"></td>`).join('')}</tr>`).join('')}</tbody></table></div>
    <div class="three"><div class="panel"><h2>Approval limits</h2><dl class="kv"><dt>Approver</dt><dd>Up to ${$m(S.approverLimit)}</dd><dt>Senior Approver</dt><dd>Up to ${$m(S.seniorLimit)}</dd><dt>Above that</dt><dd>Super Admin</dd></dl><p class="muted small">Measured on the total lease price. Larger applications are escalated.</p>${btn('settings', 'Edit limits', { sm: 1, off: !E.can('settings') })}</div>
    <div class="panel"><h2>Verification service</h2><label class="row"><input type="checkbox" data-act="perm" data-a="kyc.verify" data-r="KYC Service" ${E.s.perms['kyc.verify'].includes('KYC Service') ? 'checked' : ''} ${can ? '' : 'disabled'}> The automated verification service may record KYC results</label></div>
    <div class="panel"><h2>System only</h2><ul class="plain">${SYSTEM_ONLY.map(([t, d]) => `<li><span><b>${t}</b><br><span class="muted small">${d}</span></span>${chip('Locked')}</li>`).join('')}</ul></div></div>
    <div class="panel"><h2>Safeguards that always apply</h2><ul class="plain"><li>Nobody can approve a decision, or authorize an agreement, on an application they created.</li><li>Pricing created by a Product Admin must be activated by someone else, or by a Super Admin.</li><li>An adjustment needs a reason, and a Finance Approver other than the requester must approve it.</li><li>Successful payments cannot be deleted. Mistakes are reversed with a linked entry.</li><li>No one can edit a balance or mark a lease paid by hand.</li><li>Every permission change is audited, and Super Admin always keeps the right to change access.</li></ul></div>`;
  }

  function leaseChips(L) {
    const s = E.leaseStatus(L);
    return chip(s.status) + s.flags.map(f => ' ' + chip(f)).join('');
  }

  function vLeases() {
    const rows = E.s.leases.filter(L => !myCust() || L.customerId === myCust()).slice().reverse();
    return `<h1>Leases</h1><p class="lede">One row per signed agreement. Open a lease for its schedule, ledger and payments.</p><div class="panel flat scroll"><table class="t"><thead><tr><th>Lease</th><th>Customer</th><th>Phone</th><th>Status</th><th class="r">Outstanding</th><th>Next due</th></tr></thead><tbody>${rows.map(L => {
      const n = E.nextInstallment(L);
      const a = E.app(L.appId);
      return `<tr class="click" data-act="openLease" data-id="${L.id}"><td><b>${L.id}</b></td><td>${esc(custName(L.customerId))}</td><td>${esc(prodName(L.terms.productId))}</td><td>${leaseChips(L)}</td><td class="r">${$m(E.outstanding(L))}</td><td>${L.activationDate ? (n ? `${fd(n.due)}, ${$m(E.instOutstanding(L, n))}` : 'Nothing due') : '<span class="muted">' + esc(a.status) + '</span>'}</td></tr>`;
    }).join('') || '<tr><td colspan="6" class="empty">No signed agreements yet.</td></tr>'}</tbody></table></div>`;
  }

  function stripHtml(L) {
    const segs = [];
    const dp = E.paidOn(L, 'deposit');
    segs.push(`<div class="seg ${dp >= L.terms.deposit ? 'paid' : 'warn'}" style="--c:${dp >= L.terms.deposit ? 'var(--good)' : '#C58A12'}"><b>Deposit</b><small>${fd(L.signedOn)}</small><em>${$m(L.terms.deposit)}</em><i style="width:${Math.min(100, (dp / L.terms.deposit) * 100)}%"></i></div>`);
    const src = L.installments.length ? L.installments : L.terms.installments.map((a, i) => ({ id: null, no: i + 1, due: null, amount: a }));
    src.forEach(i => {
      let cls = '', pct = 0, lab = 'Scheduled';
      if (i.id) {
        const st = E.instState(L, i);
        pct = (st.paid / i.amount) * 100;
        lab = st.status;
        cls = st.status === 'Paid' ? 'paid' : st.status === 'Overdue' ? 'bad' : ['Grace Period', 'Due', 'Partially Paid'].includes(st.status) ? 'warn' : '';
      }
      segs.push(`<div class="seg ${cls}" title="${lab}"><b>Installment ${i.no}</b><small>${i.due ? fd(i.due) : 'After handover'}</small><em>${$m(i.amount)}</em><i style="width:${pct}%"></i></div>`);
    });
    return `<div class="strip" role="img" aria-label="Repayment progress">${segs.join('')}</div>`;
  }

  function vLease() {
    const L = E.lease(ui.leaseId),
      c = E.cust(L.customerId),
      a = E.app(L.appId),
      st = E.leaseStatus(L);
    const paid = E.totalPaid(L),
      out = E.outstanding(L),
      cr = E.creditBalance(L),
      nxt = E.nextInstallment(L);
    const act = [];
    if (L.activationDate && !L.closed) {
      if (E.can('payment.initiate') && nxt) act.push(btn('stk', `Collect installment ${nxt.no} (${$m(E.instOutstanding(L, nxt))})`, { cls: 'primary', d: { purpose: 'installment', inst: nxt.id } }));
      if (E.can('payment.initiate') && out > 0) act.push(btn('quote', 'Settlement quote'));
      if (E.can('dispute.manage')) act.push(btn('dispute', 'Open dispute'));
      if (E.can('adjust.request')) act.push(btn('adjust', 'Request adjustment'));
      if (E.can('ownership.transfer')) act.push(btn('checks', 'Run completion checks') + btn('transfer', 'Complete ownership transfer', { cls: out <= 0 ? 'primary' : '' }));
    }
    const pays = E.s.payments.filter(p => p.leaseId === L.id).slice().reverse(),
      led = E.entries(L).slice().reverse();
    const tasks = E.s.tasks.filter(t => t.leaseId === L.id),
      dis = E.s.disputes.filter(d => d.leaseId === L.id),
      adj = E.s.adjustments.filter(x => x.leaseId === L.id);
    const notes = E.s.notifs.filter(n => n.leaseId === L.id).slice(-8).reverse();
    return `<button class="link small" data-act="nav" data-id="leases">Back to leases</button>
    <div class="ph" style="margin-top:8px">
      <div>
        <h1>${L.id}: ${esc(c.name)}</h1>
        <div class="row">${leaseChips(L)}<span class="muted">${esc(prodName(L.terms.productId))}${L.handover ? ', IMEI ' + L.handover.imei : ''}</span></div>
      </div>
      <button class="link" data-act="openApp" data-id="${a.id}">View application ${a.ref}</button>
    </div>
    <div class="facts">
      <div><span>Total payable</span><b>${$m(L.terms.total)}</b></div>
      <div><span>Paid so far</span><b>${$m(paid)}</b></div>
      <div><span>Outstanding</span><b>${$m(out)}</b></div>
      <div><span>Credit held</span><b>${$m(cr)}</b></div>
      <div><span>Next due</span><b>${nxt ? fd(nxt.due) : 'None'}</b></div>
    </div>
    <div class="panel">
      <div class="ph"><h2>Repayment</h2><span class="muted small">Signed ${fd(L.signedOn)}${L.activationDate ? ', handed over ' + fd(L.activationDate) : ''}. Terms are fixed at price version ${L.terms.pricingVersion}.</span></div>
      ${stripHtml(L)}
      ${act.length ? `<div class="row" style="margin-top:12px">${act.join('')}</div>` : ''}
      ${L.ownership ? `<div class="note" style="margin-top:12px"><b>Ownership transferred</b> on ${fd(L.ownership.date)}. Certificate ${L.ownership.certificate}, IMEI ${L.ownership.imei}.</div>` : ''}
      ${L.ownershipPending ? '<div class="note" style="margin-top:12px">All completion checks pass. The transfer can now be recorded.</div>' : ''}
    </div>
    ${L.installments.length ? `<div class="panel flat scroll"><h2>Schedule</h2><table class="t" style="margin-top:8px"><thead><tr><th>No.</th><th>Due</th><th class="r">Amount</th><th class="r">Paid</th><th class="r">Outstanding</th><th>Status</th></tr></thead><tbody>${L.installments.map(i => { const s = E.instState(L, i); return `<tr><td>${i.no}</td><td>${fd(i.due)}</td><td class="r">${$m(i.amount)}</td><td class="r">${$m(s.paid)}</td><td class="r">${$m(s.outstanding)}</td><td>${chip(s.status)}${s.partial && s.status !== 'Partially Paid' ? ' ' + chip('Partially Paid') : ''}${s.disputed && s.outstanding ? ' ' + chip('Disputed') : ''}</td></tr>`; }).join('')}</tbody></table></div>` : ''}
    <div class="two">
      <div class="panel flat scroll"><h2>Ledger</h2><table class="t" style="margin-top:8px"><thead><tr><th>Date</th><th>Entry</th><th class="r">Cash in</th><th>Applied to</th></tr></thead><tbody>${led.map(e => `<tr><td>${fd(e.date)}</td><td>${e.type.replace('_', ' ').toLowerCase()}${e.receipt ? `<br><span class="muted small">${e.receipt}</span>` : ''}${e.reason ? `<br><span class="muted small">${esc(e.reason)}</span>` : ''}</td><td class="r">${e.cash ? $m(e.cash) : ''}</td><td>${e.allocations.map(x => `${x.target === 'deposit' ? 'Deposit' : 'Inst. ' + x.target.split('-I')[1]} ${$m(x.amount)}`).join(', ')}${e.credit ? `<br><span class="muted small">Credit ${$m(e.credit)}</span>` : ''}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">Nothing posted yet.</td></tr>'}</tbody></table></div>
      <div class="stack">
        <div class="panel flat scroll"><h2>Payments</h2><table class="t" style="margin-top:8px"><tbody>${pays.map(p => `<tr><td>${p.id}<br><span class="muted small">${p.channel}, ${p.purpose}</span></td><td class="r">${$m(p.amount)}</td><td>${chip(p.status)}</td></tr>`).join('') || '<tr><td class="empty">No payments yet.</td></tr>'}</tbody></table></div>
        ${dis.length || tasks.length || adj.length ? `<div class="panel"><h2>Follow-up</h2><ul class="plain">${dis.map(d => `<li><span>${chip(d.status === 'Open' ? 'Disputed' : 'Resolved')} ${esc(d.reason)}${d.outcome ? `<br><span class="muted small">Outcome: ${esc(d.outcome)}</span>` : ''}</span>${d.status === 'Open' && E.can('dispute.manage') ? btn('resolveDispute', 'Resolve', { sm: 1, d: { id: d.id } }) : ''}</li>`).join('')}${tasks.map(t => `<li><span>${esc(t.stage)}, installment ${t.instId.split('-I')[1]}</span>${chip(t.status)}</li>`).join('')}${adj.map(x => `<li><span>${x.type} of ${$m(x.amount)}<br><span class="muted small">${esc(x.reason)}</span></span><span>${chip(x.status)}${x.status === 'Pending approval' && E.can('adjust.approve') ? btn('adjDecide', 'Approve', { sm: 1, cls: 'primary', d: { id: x.id, ok: 1 } }) + btn('adjDecide', 'Decline', { sm: 1, d: { id: x.id, ok: 0 } }) : ''}</span></li>`).join('')}</ul></div>` : ''}
        ${notes.length ? `<div class="panel"><h2>Recent messages</h2><ul class="plain">${notes.map(n => `<li><span>${fd(n.date)}: ${n.template}</span>${chip(n.status)}</li>`).join('')}</ul></div>` : ''}
      </div>
    </div>`;
  }

  function vPayments() {
    const mc = myCust(),
      PS = E.s.payments.filter(p => !mc || p.customerId === mc);
    const pend = PS.filter(p => p.status === 'Pending' && p.channel === 'STK Push'),
      quar = PS.filter(p => p.status === 'Quarantined');
    const unm = E.s.events.filter(e => e.status === 'Unmatched' && e.kind === 'C2B'),
      retry = E.s.events.filter(e => e.status === 'Retry queued');
    const sim = E.s.sim;
    const phones = pend
      .map(
        p =>
          `<div class="phone"><p><b>M-PESA prompt on ${esc(p.phone)}</b><br>Pay ${$m(p.amount)} to Spectrum Credit Limited for ${p.purpose} ${esc(p.leaseId)}? Enter your PIN.</p><div class="row">${btn('simPay', 'Enter PIN and pay', { cls: 'primary', sm: 1, d: { id: p.id } })}${btn('simCode', 'Cancel', { sm: 1, d: { id: p.id, code: 1032 } })}${btn('simCode', 'No response', { sm: 1, d: { id: p.id, code: 1037 } })}${btn('simCode', 'Insufficient funds', { sm: 1, d: { id: p.id, code: 1 } })}${btn('simWrong', 'Pay a different amount', { sm: 1, d: { id: p.id } })}${btn('simSpoof', 'Send a forged callback', { sm: 1, d: { id: p.id } })}</div></div>`

      )
      .join('');
    const all = PS.slice().reverse().slice(0, 40),
      evs = E.s.events.slice().reverse().slice(0, 14);
    return `<h1>Payments</h1><p class="lede">An STK Push request only asks the customer to pay. Money is recorded when a verified callback arrives. The panel on the left plays the customer and Safaricom so you can try every outcome.</p>
    <div class="two"><div class="panel"><div class="ph"><h2>Customer's phone</h2></div>${phones || '<div class="empty" style="padding:6px 0">No prompts waiting. Request a deposit or installment from an application or lease.</div>'}</div>
    <div class="panel" ${mc ? 'hidden' : ''}><h2>Simulator switches</h2><div class="stack"><label class="row"><input type="checkbox" data-act="toggle" data-k="providerDown" ${sim.providerDown ? 'checked' : ''}> Safaricom is unreachable for new requests</label><label class="row"><input type="checkbox" data-act="toggle" data-k="failNextPost" ${sim.failNextPost ? 'checked' : ''}> Database fails on the next ledger posting</label><div>${btn('c2b', 'Send a paybill payment')}</div></div></div></div>
    <div class="panel" ${mc ? 'hidden' : ''}><div class="ph"><h2>Reconciliation queue</h2></div>${quar.length || unm.length || retry.length ? `<ul class="plain">${quar.map(p => `<li><span><b>${p.id}</b> ${chip('Quarantined')} received ${$m(p.receivedAmount)}, expected ${$m(p.amount)}<br><span class="muted small">${esc(p.leaseId)}, receipt ${esc(p.providerTxId)}. Not applied to the account.</span></span>${E.can('payment.reconcile') ? `<span class="row">${btn('resolveQ', 'Apply as received', { sm: 1, d: { id: p.id, k: 'apply' } })}${btn('resolveQ', 'Do not apply', { sm: 1, d: { id: p.id, k: 'reject' } })}</span>` : ''}</li>`).join('')}${unm.map(e => `<li><span><b>${e.id}</b> ${chip('Unmatched')} ${$m(e.payload.Amount)} with reference "${esc(e.payload.BillRefNumber)}"<br><span class="muted small">${esc(e.note)}</span></span>${E.can('payment.reconcile') ? btn('assign', 'Assign to a lease', { sm: 1, d: { id: e.id } }) : ''}</li>`).join('')}${retry.map(e => `<li><span><b>${e.id}</b> ${chip('Retry queued')}<br><span class="muted small">${esc(e.note)}</span></span>${E.can('payment.reconcile') ? btn('retry', 'Retry posting', { sm: 1, cls: 'primary', d: { id: e.id } }) : ''}</li>`).join('')}</ul>` : '<div class="empty" style="padding:6px 0">Nothing to reconcile.</div>'}</div>
    <div class="panel flat scroll"><h2>All payments</h2><table class="t" style="margin-top:8px"><thead><tr><th>Payment</th><th>Lease</th><th>Purpose</th><th class="r">Amount</th><th>Status</th><th>Receipt</th><th></th></tr></thead><tbody>${all.map(p => `<tr><td>${p.id}<br><span class="muted small">${p.channel}, ${fd(p.requestedAt)}</span></td><td>${p.leaseId}</td><td>${p.purpose}</td><td class="r">${$m(p.amount)}</td><td>${chip(p.status)}${p.resultDesc && p.status !== 'Success' ? `<br><span class="muted small">${esc(p.resultDesc)}</span>` : ''}</td><td>${esc(p.providerTxId || '')}</td><td>${p.status === 'Success' ? (p.channel === 'STK Push' ? btn('replay', 'Replay callback', { sm: 1, d: { id: p.id } }) : '') + (E.can('payment.reconcile') ? btn('reverse', 'Reverse', { sm: 1, d: { id: p.id } }) : '') : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">No payments yet.</td></tr>'}</tbody></table></div>
    <div class="panel flat scroll" ${mc ? 'hidden' : ''}><h2>Provider events</h2><table class="t" style="margin-top:8px"><thead><tr><th>Event</th><th>Type</th><th>Outcome</th><th>What happened</th></tr></thead><tbody>${evs.map(e => `<tr><td>${e.id}<br><span class="muted small">${fd(e.date)}</span></td><td>${e.kind === 'STK' ? 'STK callback' : 'Paybill notice'}</td><td>${chip(e.status)}</td><td>${esc(e.note)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">No events yet.</td></tr>'}</tbody></table></div>`;
  }

  function vCollections() {
    const tasks = E.s.tasks.slice().reverse(),
      dis = E.s.disputes.slice().reverse(),
      nt = E.s.notifs.slice().reverse().slice(0, 25);
    return `<h1>Collections</h1><p class="lede">Reminders go out before and after each due date. An installment turns overdue only after its grace period, and then one follow-up task is created. Officers record contact; they cannot add penalties or change terms.</p>
    <div class="panel flat scroll"><h2>Follow-up tasks</h2><table class="t" style="margin-top:8px"><thead><tr><th>Task</th><th>Customer</th><th class="r">Owed on installment</th><th>Status</th><th>Last contact</th><th></th></tr></thead><tbody>${tasks.map(t => { const L = E.lease(t.leaseId), i = L.installments.find(x => x.id === t.instId), lc = t.contacts[t.contacts.length - 1]; return `<tr><td><b>${esc(t.stage)}</b><br><span class="muted small">${t.id}, opened ${fd(t.createdAt)}</span></td><td><button class="link" data-act="openLease" data-id="${L.id}">${esc(custName(L.customerId))}</button><br><span class="muted small">${L.id}, installment ${i.no}</span></td><td class="r">${$m(E.instOutstanding(L, i))}</td><td>${chip(t.status)}${t.promiseDate ? `<br><span class="muted small">Promised ${fd(t.promiseDate)}</span>` : ''}${t.resolvedNote ? `<br><span class="muted small">${esc(t.resolvedNote)}</span>` : ''}</td><td>${lc ? `${fd(lc.date)}, ${esc(lc.outcome)}` : '<span class="muted">None yet</span>'}</td><td>${t.status !== 'Resolved' && E.can('collections.record') ? btn('contact', 'Log contact', { sm: 1, d: { id: t.id } }) : ''}</td></tr>`; }).join('') || '<tr><td colspan="6" class="empty">No follow-up tasks. Advance the date to see reminders and overdue tasks appear.</td></tr>'}</tbody></table></div>
    <div class="two"><div class="panel flat scroll"><h2>Disputes</h2><table class="t" style="margin-top:8px"><tbody>${dis.map(d => `<tr><td>${chip(d.status === 'Open' ? 'Disputed' : 'Resolved')}</td><td>${esc(d.reason)}<br><span class="muted small">${d.leaseId}, opened ${fd(d.openedAt)}${d.outcome ? ', outcome: ' + esc(d.outcome) : ''}</span></td><td>${d.status === 'Open' && E.can('dispute.manage') ? btn('resolveDispute', 'Resolve', { sm: 1, d: { id: d.id } }) : ''}</td></tr>`).join('') || '<tr><td class="empty">No disputes.</td></tr>'}</tbody></table></div>
    <div class="panel flat scroll"><h2>Message log</h2><table class="t" style="margin-top:8px"><tbody>${nt.map(n => `<tr><td>${fd(n.date)}<br><span class="muted small">${n.leaseId}</span></td><td>${n.template}${n.reason ? `<br><span class="muted small">${esc(n.reason)}</span>` : ''}</td><td>${chip(n.status)}</td></tr>`).join('') || '<tr><td class="empty">No messages yet.</td></tr>'}</tbody></table></div></div>`;
  }

  function vCatalogue() {
    const S = E.s.settings;
    return `<div class="ph"><div><h1>Catalogue</h1><p class="lede" style="margin:0">Fixed lease prices per phone and duration. Editing a price creates a new version; agreements already signed keep the version they accepted.</p></div><div class="row">${btn('newProduct', 'Add phone', { off: !E.can('pricing.manage') })}${btn('newPricing', 'Add price', { cls: 'primary', off: !E.can('pricing.manage') })}</div></div>
    ${E.s.products.map(p => {
      const pr = E.s.pricings.filter(x => x.productId === p.id).sort((a, b) => a.months - b.months || b.version - a.version);
      return `<div class="panel flat scroll"><div class="ph"><h2>${esc(p.brand)} ${esc(p.model)} ${esc(p.storage)}</h2><span class="muted small">${p.code}, cash price ${$m(p.cashPrice)}, ${p.condition}</span></div><table class="t" style="margin-top:8px"><thead><tr><th>Term</th><th>Version</th><th class="r">Total</th><th class="r">Deposit</th><th class="r">Installment</th><th>Grace</th><th>Status</th><th></th></tr></thead><tbody>${pr.map(x => {
        const dep = E.depositOf(x), sc = buildSchedule(x.total, dep, x.months), bad = E.validatePricing(x);
        return `<tr><td>${x.months} months</td><td>v${x.version}</td><td class="r">${$m(x.total)}</td><td class="r">${$m(dep)}${x.depositType === 'percent' ? `<br><span class="muted small">${x.depositValue}%</span>` : ''}</td><td class="r">${sc.length ? $m(sc[0]) + (sc[sc.length - 1] !== sc[0] ? `<br><span class="muted small">last ${$m(sc[sc.length - 1])}</span>` : '') : '<span class="muted">Invalid</span>'}</td><td>${x.graceDays} days</td><td>${chip(x.status)}${x.status === 'Active' && !E.pricingAvailable(x) ? '<br><span class="muted small">Not yet effective</span>' : ''}${bad.length && x.status === 'Draft' ? `<br><span class="small" style="color:var(--bad)">${esc(bad[0])}</span>` : ''}</td><td class="nowrap">${x.status !== 'Active' && E.can('pricing.activate') ? btn('activatePrice', 'Activate', { sm: 1, cls: 'primary', d: { id: x.id } }) : ''}${E.can('pricing.manage') ? btn('revisePrice', 'New version', { sm: 1, d: { id: x.id } }) : ''}${x.status === 'Active' && E.can('pricing.activate') ? btn('deactivatePrice', 'Deactivate', { sm: 1, d: { id: x.id } }) : ''}</td></tr>`;
      }).join('') || '<tr><td colspan="8" class="empty">No prices yet.</td></tr>'}</tbody></table></div>`;
    }).join('')}
    <div class="panel"><div class="ph"><h2>Policy</h2>${btn('settings', 'Edit policy', { sm: 1, off: !E.can('settings') })}</div><dl class="kv"><dt>Permitted durations</dt><dd>${S.durations.join(', ')} months</dd><dt>Default grace period</dt><dd>${S.graceDays} calendar days after the due date</dd><dt>Reminder days</dt><dd>${S.reminderOffsets.map(x => x < 0 ? `${-x} before` : x === 0 ? 'on the day' : `${x} after`).join(', ')}</dd><dt>Reservation holds for</dt><dd>${S.reservationDays} days after approval</dd><dt>Approval limits</dt><dd>Approver up to ${$m(S.approverLimit)}, Senior Approver up to ${$m(S.seniorLimit)}, above that Super Admin</dd><dt>Credit rules</dt><dd>Installment up to ${S.affordability}% of income, debt service up to ${S.maxDsr}%, minimum income ${$m(S.minIncome)}, exposure up to ${$m(S.exposureLimit)} per customer</dd><dt>Ownership transfer</dt><dd>${S.autoOwnership ? 'The system transfers it once every check passes' : 'Finance completes it by hand'}</dd><dt>Agreement wording</dt><dd>${esc(S.company)}, Paybill ${esc(S.paybill)} ${btn('clauses', 'Edit wording', { sm: 1, off: !E.can('settings') })}</dd><dt>Overpayments</dt><dd>Held as customer credit, applied when the next installment falls due, or refunded with approval</dd></dl></div>`;
  }

  function vInventory() {
    const dv = E.s.devices;
    return `<div class="ph"><div><h1>Inventory</h1><p class="lede" style="margin:0">Every handset is tracked by IMEI. A phone is Customer-Owned only after the lease completes.</p></div>${btn('newDevice', 'Register phone', { cls: 'primary', off: !E.can('device.manage') })}</div>
    <div class="panel flat scroll"><table class="t"><thead><tr><th>IMEI</th><th>Model</th><th>Condition</th><th>Status</th><th>Held by</th><th></th></tr></thead><tbody>${dv.map(d => {
      const a = d.applicationId && E.app(d.applicationId);
      const L = E.s.leases.find(l => l.deviceId === d.id);
      return `<tr><td><b>${d.imei}</b></td><td>${esc(prodName(d.productId))}</td><td>${d.condition}</td><td>${chip(d.status)}</td><td>${L ? `<button class="link" data-act="openLease" data-id="${L.id}">${esc(custName(L.customerId))}</button>` : a ? `<button class="link" data-act="openApp" data-id="${a.id}">${a.ref}</button>` : ''}</td><td>${E.can('device.manage') && d.status === 'In Stock' ? btn('quarantine', 'Quarantine', { sm: 1, d: { id: d.id, on: 1 } }) : ''}${E.can('device.manage') && d.status === 'Quarantined' ? btn('quarantine', 'Release', { sm: 1, d: { id: d.id, on: 0 } }) : ''}</td></tr>`;
    }).join('')}</tbody></table></div>`;
  }

  function vAudit() {
    if (!E.can('audit.view')) {
      return `<h1>Audit log</h1><div class="note warn">Only Auditors and Super Admins can read the audit log. You are acting as ${esc(E.role)}. Switch role at the top.</div>`;
    }
    const rows = E.s.audit.slice().reverse().filter(a => !ui.secOnly || ['SECURITY', 'WARN'].includes(a.kind)).slice(0, 150);
    return `<div class="ph"><div><h1>Audit log</h1><p class="lede" style="margin:0">Append-only record of who did what and when. Showing the latest ${rows.length}.</p></div><label class="row"><input type="checkbox" data-act="secOnly" ${ui.secOnly ? 'checked' : ''}> Security and warnings only</label></div>
    <div class="panel flat scroll"><table class="t"><thead><tr><th>Business date</th><th>Actor</th><th>Action</th><th>Record</th><th>Detail</th></tr></thead><tbody>${rows.map(a => `<tr><td class="nowrap">${fd(a.date)}</td><td>${esc(a.actor)}</td><td>${a.kind === 'SECURITY' ? chip('Rejected') : a.kind === 'WARN' ? chip('Pending') : ''} ${esc(a.action)}</td><td>${esc(a.entity)}</td><td>${esc(a.detail)}</td></tr>`).join('')}</tbody></table></div>`;
  }

  function vUat() {
    const res = ui.tests,
      n = Object.keys(res).length,
      passed = Object.values(res).filter(r => r.pass).length;
    return `<div class="ph"><div><h1>UAT test register</h1><p class="lede" style="margin:0">All ${TESTS.length} cases run against a fresh, isolated copy of the engine, so they never touch the demo data you are looking at.</p></div><div class="row"><b>${passed} passed of ${TESTS.length}</b>${n && passed < n ? `<span class="chip bad">${n - passed} failed</span>` : ''}${btn('runAll', 'Run all tests', { cls: 'primary' })}</div></div>
    <div class="panel flat scroll"><table class="t"><thead><tr><th>Case</th><th>Input</th><th>Expected</th><th>Result</th><th></th></tr></thead><tbody>${TESTS.map(t => {
      const r = res[t.id];
      return `<tr><td><b>${t.id}</b><br>${t.title}</td><td>${t.input}</td><td>${t.expected}</td><td>${r ? (r.pass ? chip('Pass') : chip('Failed') + `<br><span class="small">${esc(r.msg)}</span>`) : '<span class="muted">Not run</span>'}</td><td>${btn('runOne', 'Run', { sm: 1, d: { id: t.id } })}</td></tr>`;
    }).join('')}</tbody></table></div>
    <div class="panel"><h2>Before production</h2><ul class="plain"><li>All critical payment, duplicate-callback, pricing, deposit and ownership tests pass</li><li>M-PESA reconciliation verified end to end against Safaricom's sandbox (this prototype simulates the provider)</li><li>Business owner signs off the repayment calculations and the late-payment policy</li><li>Backup, recovery, monitoring and support procedures are written and tested</li></ul></div>`;
  }

  /* ---------- Action Handlers ---------- */
  const H = {
    nav(el) {
      ui.view = el.dataset.id;
      ui.appId = ui.leaseId = null;
      render();
      window.scrollTo(0, 0);
    },
    role(el) {
      E.role = el.value;
      if (E.role === 'Customer') {
        myCust();
        if (!CUSTOMER_VIEWS.includes(ui.view)) ui.view = 'overview';
      }
      ui.appId = ui.leaseId = null;
      if (['app', 'lease'].includes(ui.view)) ui.view = 'overview';
      render();
    },
    pickAgent(el) {
      ui.agent = el.value;
      render();
    },
    pickDev(el) {
      ui.devId = el.value;
      render();
    },
    receipt(el) {
      const p = E.pay(el.dataset.id),
        L = E.lease(p.leaseId),
        c = E.cust(p.customerId),
        ents = E.entries(L),
        k = ents.findIndex(x => x.id === p.ledgerId),
        en = ents[k];
      const after = L.terms.total - ents.slice(0, k + 1).reduce((s, e) => s + e.allocations.reduce((a, x) => a + x.amount, 0), 0);
      const d = $('#dlg');
      d.innerHTML = `<form method="dialog"><h2>Payment receipt</h2><p class="muted small">${esc(E.s.settings.company)}</p><dl class="kv"><dt>Receipt number</dt><dd><b>${esc(p.providerTxId)}</b></dd><dt>Date</dt><dd>${fd(p.confirmedAt)}</dd><dt>Received from</dt><dd>${esc(c.name)}, ${esc(p.phone)}</dd><dt>Lease</dt><dd>${L.id}, ${esc(prodName(L.terms.productId))}</dd><dt>Amount</dt><dd><b>${$m(p.amount)}</b> by ${p.channel}</dd><dt>Applied to</dt><dd>${en ? en.allocations.map(x => (x.target === 'deposit' ? 'Deposit' : 'Installment ' + x.target.split('-I')[1]) + ' ' + $m(x.amount)).join(', ') + (en.credit ? `, credit ${$m(en.credit)}` : '') : 'n/a'}</dd><dt>Balance after</dt><dd>${$m(after)}</dd></dl><div class="row" style="justify-content:flex-end;margin-top:18px"><button type="button" class="btn" id="fclose">Close</button></div></form>`;
      d.querySelector('#fclose').onclick = () => d.close();
      d.showModal();
    },
    pickCust(el) {
      ui.cust = el.value;
      render();
    },
    adv(el) {
      if ($('#dlg').open) $('#dlg').close();
      run(() => E.advanceDays(+el.dataset.n), `Moved on ${el.dataset.n} day${el.dataset.n > 1 ? 's' : ''}. Reminders and overdue checks ran for each day.`);
    },
    reset() {
      if ($('#dlg').open) $('#dlg').close();
      if (!confirm('Reset to the demo data? Your changes will be lost.')) return;
      try {
        localStorage.removeItem(KEY);
      } catch (e) {}
      const r = E.role;
      E = new Engine(seedDemo());
      E.role = r;
      save();
      ui.view = 'overview';
      render();
      toast('Demo data restored.');
    },
    dateMenu() {
      const d = $('#dlg');
      d.innerHTML = `<form method="dialog"><h2>Business date</h2><p class="muted small">This demo runs on a simulated calendar. Moving it forward runs daily jobs for every day passed: reminders, grace periods, overdue flags, collections tasks and reservation expiry.</p><p style="font-size:18px;margin:14px 0"><b>${fdl(E.s.date)}</b></p><div class="row">${btn('adv', '+1 day', { d: { n: 1 } })}${btn('adv', '+7 days', { d: { n: 7 } })}${btn('adv', '+30 days', { cls: 'primary', d: { n: 30 } })}</div><div class="row" style="justify-content:flex-end;margin-top:18px"><button type="button" class="btn" id="fclose">Close</button></div></form>`;
      d.querySelector('#fclose').onclick = () => d.close();
      d.showModal();
    },
    appFilter(el) {
      ui.appFilter = el.value;
      render();
    },
    secOnly(el) {
      ui.secOnly = el.checked;
      render();
    },
    openApp(el) {
      ui.view = 'app';
      ui.appId = el.dataset.id;
      render();
      window.scrollTo(0, 0);
    },
    openLease(el) {
      ui.view = 'lease';
      ui.leaseId = el.dataset.id;
      render();
      window.scrollTo(0, 0);
    },
    newCust() {
      openForm({
        title: 'Register customer',
        submit: 'Register',
        fields: [
          { n: 'name', l: 'Full name' },
          { n: 'idNo', l: 'National ID number', p: '8 digits' },
          { n: 'phone', l: 'M-PESA phone number', p: '0712 345 678' },
          { n: 'dob', l: 'Date of birth', t: 'date' },
          { n: 'consent', l: 'Customer has consented to their data being processed for this lease', t: 'checkbox' }
        ],
        onSubmit: v => {
          E.registerCustomer(v);
          return 'Customer registered.';
        }
      });
    },
    newApp() {
      if (!E.can('app.create')) return toast('Switch to Sales Agent or Customer to start an application.', 'bad');
      const cu = E.s.customers.filter(c => !myCust() || c.id === myCust());
      const pr = E.s.pricings.filter(p => E.pricingAvailable(p));
      openForm({
        title: 'New application',
        submit: 'Start application',
        fields: [
          { n: 'c', l: 'Customer', t: 'select', o: cu.map(c => [c.id, `${c.name} (${c.phone})`]) },
          ...(E.role === 'Sales Agent' ? [{ n: 'ag', l: 'Agent', t: 'select', o: E.s.settings.agents.map(x => [x, x]), v: E.s.settings.agents.includes(ui.agent) ? ui.agent : E.s.settings.agents[0] }] : []),
          { n: 'p', l: 'Phone and term', t: 'select', o: pr.map(p => [p.id, `${prodName(p.productId)}, ${p.months} months, ${$m(p.total)} total`]) }
        ],
        onSubmit: v => {
          const a = E.createApplication({ customerId: v.c, pricingId: v.p, agent: v.ag });
          ui.view = 'app';
          ui.appId = a.id;
          return 'Application started.';
        }
      });
    },
    submitApp() {
      run(() => E.submitApplication(ui.appId), 'Submitted.');
    },
    kyc() {
      openForm({
        title: 'Verify identity',
        fields: [
          { n: 'r', l: 'Result', t: 'select', o: [['Verified', 'Identity verified'], ['Failed', 'Identity check failed']] },
          { n: 'n', l: 'Note', t: 'textarea' }
        ],
        onSubmit: v => {
          E.verifyKyc(ui.appId, v.r, v.n);
          return 'KYC recorded.';
        }
      });
    },
    kycService() {
      run(() => E.runKycService(ui.appId), 'Verification service result recorded.');
    },
    claim() {
      run(() => E.claimReview(ui.appId), 'You picked up this review.');
    },
    review() {
      const r = E.app(ui.appId).review || {};
      openForm({
        title: 'Confirm documents and lease terms',
        intro: 'Approval stays blocked until both are confirmed.',
        fields: [
          { n: 'd', l: 'I checked the documents. They are legible, look genuine and match the application.', t: 'checkbox', v: r.documents },
          { n: 't', l: 'I checked the lease terms. Price, deposit, schedule and duration match the approved catalogue.', t: 'checkbox', v: r.terms },
          { n: 'n', l: 'Note', t: 'textarea', v: r.note || '' }
        ],
        onSubmit: v => {
          E.verifyReview(ui.appId, { documents: v.d, terms: v.t, note: v.n });
          return 'Review recorded.';
        }
      });
    },
    assess() {
      const a = E.app(ui.appId), I = (a.assessment && a.assessment.inputs) || {};
      const k = x => (x ? x / 100 : '');
      openForm({
        title: 'Credit assessment',
        intro: `Identity, affordability, repayment capacity, history with us, fraud indicators and risk limits are checked together. Policy limit for the installment is ${E.s.settings.affordability}% of income.`,
        fields: [
          { n: 's', l: 'Income source', t: 'select', o: [['Salaried', 'Salaried'], ['Business', 'Self-employed or business (uses cash flow)'], ['Casual', 'Casual or mobile-money income (counted at 80%)']], v: I.source || 'Salaried' },
          { n: 'i', l: 'Declared monthly income (KES)', t: 'number', v: k(I.income) },
          { n: 'f', l: 'Average monthly net cash flow (KES)', t: 'number', v: k(I.cashflow), h: 'Required for business income. Take it from statements.' },
          { n: 'o', l: 'Existing monthly obligations (KES)', t: 'number', v: k(I.obligations) || 0, h: 'Loans, other leases and regular commitments.' },
          { n: 'x', l: 'I suspect fraud on this application', t: 'checkbox', v: I.fraudSuspected },
          { n: 'n', l: 'Reviewer notes', t: 'textarea', v: I.notes || '' }
        ],
        onSubmit: v => {
          const r = E.assess(ui.appId, { income: KES(+v.i || 0), source: v.s, cashflow: KES(+v.f || 0), obligations: KES(+v.o || 0), fraudSuspected: v.x, notes: v.n });
          return `Score ${r.score}, ${r.band}. Advisory: ${r.recommendation}.`;
        }
      });
    },
    decide(el) {
      const k = el.dataset.k, a = E.app(ui.appId);
      const T = {
        approve: ['Approve application', 'Approval note', 'Approve'],
        reject: ['Reject application', 'Explain the rejection in a sentence', 'Reject'],
        info: ['Ask for more information', 'What is needed?', 'Send request'],
        hold: ['Put application on hold', 'Why is it on hold?', 'Put on hold']
      }[k];
      let intro = '';
      if (E.can('risk.view') && a.assessment) {
        intro = `Advisory score ${a.assessment.score} (${a.assessment.band}): ${a.assessment.recommendation}. The decision is yours and follows company policy.`;
        if (k === 'approve' && a.assessment.recommendation !== 'Approve') {
          intro += ' A written reason is required to approve against the advice.';
        }
      }
      openForm({
        title: T[0],
        intro,
        submit: T[2],
        fields: [...(k === 'approve' ? [] : [{ n: 'c', l: 'Reason code', t: 'select', o: REASON_CODES[k] }]), { n: 'r', l: T[1], t: 'textarea' }],
        onSubmit: v => {
          E.decide(ui.appId, k, v.r, v.c);
          return k === 'approve'
            ? 'Approved. The agreement is generated and a phone can be reserved. Handover still needs signatures and the deposit.'
            : 'Decision recorded.';
        }
      });
    },
    escalate() {
      const a = E.app(ui.appId);
      reasonForm('Escalate to a senior approver', 'Why is it being escalated?', 'Escalate', r => {
        E.escalate(ui.appId, r);
        return 'Escalated.';
      }, `Decision level needed by lease total: ${E.requiredApprover(a)}.`);
    },
    resume() {
      reasonForm('Resume review', 'Why is the hold lifted?', 'Resume', r => {
        E.resumeHold(ui.appId, r);
        return 'Review resumed.';
      });
    },
    reopen() {
      reasonForm('Reopen application', 'Why is it being reopened?', 'Reopen', r => {
        E.reopen(ui.appId, r);
        return 'Reopened for review. History is kept.';
      }, 'A reopened application returns to review. It cannot jump straight to an agreement.');
    },
    changeTerms() {
      const a = E.app(ui.appId);
      openForm({
        title: 'Change terms',
        intro: 'Changing a material term voids the agreement and sends the application back for approval.',
        fields: [
          {
            n: 'p',
            l: 'New phone and term',
            t: 'select',
            o: E.s.pricings.filter(p => E.pricingAvailable(p)).map(p => [p.id, `${prodName(p.productId)}, ${p.months} months, ${$m(p.total)}`]),
            v: a.pricingId
          }
        ],
        onSubmit: v => {
          E.changeTerms(ui.appId, v.p);
          return 'Terms changed. Reapproval required.';
        }
      });
    },
    accept() {
      const a = E.app(ui.appId), c = E.cust(a.customerId);
      openForm({
        title: 'Customer: sign the agreement',
        intro: termsSummary(a.offer),
        submit: 'Sign agreement',
        fields: [
          { n: 'ok', l: `I have read the agreement, including the deposit, every installment, the due dates and the total payable of ${$m(a.offer.total)}. No other charges apply.`, t: 'checkbox' },
          { n: 'sig', l: 'Type your full name to sign', h: `As registered: ${esc(c.name)}` }
        ],
        onSubmit: v => {
          E.acceptAgreement(ui.appId, { acknowledged: v.ok, signature: v.sig });
          return E.app(ui.appId).status === 'Deposit Pending'
            ? 'Both parties have signed. The deposit is now due.'
            : 'Customer signature recorded. Waiting for company authorization.';
        }
      });
    },
    authorize() {
      run(
        () => E.authorizeAgreement(ui.appId),
        () => (E.app(ui.appId).status === 'Deposit Pending' ? 'Both parties have signed. The deposit is now due.' : 'Company authorization recorded. Waiting for the customer to sign.')
      );
    },
    regen() {
      run(() => E.regenerateAgreement(ui.appId), 'A new agreement version was generated.');
    },
    reserve() {
      const a = E.app(ui.appId);
      const free = E.s.devices.filter(d => d.productId === a.offer.productId && d.status === 'In Stock');
      if (!free.length) return toast('No phones of this model are in stock.', 'bad');
      openForm({
        title: 'Reserve a phone',
        fields: [{ n: 'd', l: 'IMEI', t: 'select', o: free.map(d => [d.id, d.imei]) }],
        onSubmit: v => {
          E.reserveDevice(ui.appId, v.d);
          return 'Phone reserved.';
        }
      });
    },
    stk(el) {
      const d = el.dataset;
      let aid = d.app || ui.appId;
      if (!d.app && ui.view === 'lease') aid = E.lease(ui.leaseId).appId;
      const L = E.leaseOfApp(E.app(aid));
      const amt = d.purpose === 'deposit' ? E.depositOutstanding(L) : d.inst ? E.instOutstanding(L, L.installments.find(i => i.id === d.inst)) : 0;
      openForm({
        title: 'Request M-PESA payment',
        intro: `The amount is taken from the contract, not typed in: ${$m(amt)}.`,
        submit: 'Send STK Push',
        fields: [{ n: 'ph', l: 'Phone to prompt', t: 'tel', v: E.cust(L.customerId).phone, h: 'Defaults to the customer\'s registered number.' }],
        onSubmit: v => {
          const p = E.initiateStk({ appId: aid, purpose: d.purpose, installmentId: d.inst, phone: v.ph });
          return p.status === 'Pending'
            ? 'Prompt sent. Nothing is recorded until M-PESA confirms. Open Payments to play the customer.'
            : 'M-PESA was unreachable. Nothing was charged; try again.';
        }
      });
    },
    handover() {
      openForm({
        title: 'Record handover',
        submit: 'Hand over phone',
        fields: [
          { n: 'a', l: 'Accessories handed over', v: 'Charger, USB cable' },
          { n: 'c', l: 'Condition', v: 'New, sealed box' },
          { n: 'ok', l: 'The customer has confirmed receipt of the phone', t: 'checkbox' }
        ],
        onSubmit: v => {
          const L = E.handover(ui.appId, { accessories: v.a, condition: v.c, customerConfirmed: v.ok });
          ui.view = 'lease';
          ui.leaseId = L.id;
          return `Lease active. First installment due ${fd(L.installments[0].due)}.`;
        }
      });
    },
    cancelHandover() {
      reasonForm('Cancel handover', 'Reason', 'Cancel handover', r => {
        E.cancelHandover(ui.appId, r);
        return 'Handover cancelled. Phone released.';
      });
    },
    cancelApp() {
      reasonForm('Cancel application', 'Reason', 'Cancel application', r => {
        E.cancelApplication(ui.appId, r);
        return 'Application cancelled.';
      });
    },
    quote() {
      const L = E.lease(ui.leaseId);
      const q = E.settlementQuote(L);
      openForm({
        title: 'Settlement quote',
        intro: `${q.note}`,
        submit: 'Collect settlement',
        fields: [],
        onSubmit: () => {
          const p = E.initiateStk({ appId: L.appId, purpose: 'settlement' });
          return 'Settlement prompt sent for ' + $m(p.amount) + '.';
        }
      });
      $('#dlg h2').insertAdjacentHTML(
        'afterend',
        `<div class="facts"><div><span>Outstanding installments</span><b>${$m(q.gross)}</b></div><div><span>Less credit held</span><b>${$m(q.credit)}</b></div><div><span>Settle today</span><b>${$m(q.amount)}</b></div></div>`
      );
    },
    dispute() {
      const L = E.lease(ui.leaseId);
      openForm({
        title: 'Open dispute',
        intro: 'Underlying payment history is kept. Reminders and new collections tasks pause for the disputed installment.',
        fields: [
          { n: 'i', l: 'Installment', t: 'select', o: [['', 'Whole account'], ...L.installments.map(i => [i.id, `Installment ${i.no}, ${fd(i.due)}`])] },
          { n: 'r', l: 'What is being disputed?', t: 'textarea' }
        ],
        onSubmit: v => {
          E.openDispute(L.id, v.r, v.i);
          return 'Dispute opened.';
        }
      });
    },
    resolveDispute(el) {
      reasonForm('Resolve dispute', 'Outcome', 'Resolve', r => {
        E.resolveDispute(el.dataset.id, r);
        return 'Dispute resolved.';
      });
    },
    adjust() {
      const L = E.lease(ui.leaseId);
      openForm({
        title: 'Request adjustment',
        intro: 'A Finance Approver must approve before anything changes. The balance is never edited directly.',
        fields: [
          { n: 't', l: 'Type', t: 'select', o: [['waiver', 'Waive part of an installment'], ['refund', 'Refund customer credit']] },
          { n: 'i', l: 'Installment (for a waiver)', t: 'select', o: L.installments.map(i => [i.id, `Installment ${i.no}, ${$m(E.instOutstanding(L, i))} outstanding`]) },
          { n: 'a', l: 'Amount (KES)', t: 'number' },
          { n: 'r', l: 'Reason', t: 'textarea' }
        ],
        onSubmit: v => {
          E.requestAdjustment({ leaseId: L.id, type: v.t, target: v.t === 'waiver' ? v.i : null, amount: KES(+v.a), reason: v.r.trim() });
          return 'Adjustment sent for approval.';
        }
      });
    },
    adjDecide(el) {
      run(() => E.decideAdjustment(el.dataset.id, el.dataset.ok === '1'), el.dataset.ok === '1' ? 'Adjustment approved and posted.' : 'Adjustment declined.');
    },
    checks() {
      const c = E.runCompletionChecks(ui.leaseId);
      save();
      render();
      toast(
        c.every(x => x.ok) ? 'All completion checks pass.' : 'Not ready: ' + c.filter(x => !x.ok).map(x => x.label).join('; ') + '.',
        c.every(x => x.ok) ? '' : 'bad'
      );
    },
    transfer() {
      run(() => E.completeOwnership(ui.leaseId), 'Ownership transferred and the lease is closed.');
    },
    simPay(el) {
      run(() => E.simPay(el.dataset.id), 'M-PESA confirmed. Callback processed.');
    },
    simCode(el) {
      run(() => E.simResult(el.dataset.id, +el.dataset.code), 'Provider result received. Nothing was posted.');
    },
    simWrong(el) {
      const p = E.pay(el.dataset.id);
      openForm({
        title: 'Pay a different amount',
        intro: `Requested ${$m(p.amount)}. A mismatch is held for review and is not applied.`,
        fields: [{ n: 'a', l: 'Amount paid (KES)', t: 'number', v: p.amount / 100 - 500 }],
        onSubmit: v => {
          E.simPay(p.id, { amount: KES(+v.a) });
          return 'Callback received with a different amount.';
        }
      });
    },
    simSpoof(el) {
      run(() => E.simPay(el.dataset.id, { authentic: false }), 'A forged callback was rejected and logged.');
    },
    replay(el) {
      run(() => {
        const ev = E.s.events.slice().reverse().find(e => e.paymentId === el.dataset.id && e.payload.ResultCode === 0);
        E.as('M-PESA (simulated)', () => E.receiveCallback(ev.payload));
      }, 'Same callback delivered again. No second posting.');
    },
    toggle(el) {
      E.s.sim[el.dataset.k] = el.checked;
      save();
    },
    c2b() {
      openForm({
        title: 'Send a paybill payment',
        intro: 'The customer pays to the business paybill with the lease number as account reference. Try a wrong reference, or an amount above what is due.',
        submit: 'Send payment',
        fields: [
          { n: 'r', l: 'Account reference', t: 'select', o: [...E.s.leases.map(l => [l.id, `${l.id}, ${custName(l.customerId)}`]), ['LSE-9999', 'LSE-9999 (unknown reference)']] },
          { n: 'a', l: 'Amount (KES)', t: 'number', v: 2000 }
        ],
        onSubmit: v => {
          E.simC2B({ ref: v.r, amount: KES(+v.a) });
          return 'Paybill notice received.';
        }
      });
    },
    resolveQ(el) {
      reasonForm(el.dataset.k === 'apply' ? 'Apply as received' : 'Do not apply', 'Reason for this decision', 'Confirm', r => {
        E.resolveQuarantine(el.dataset.id, el.dataset.k, r);
        return 'Exception resolved.';
      });
    },
    assign(el) {
      openForm({
        title: 'Assign to a lease',
        fields: [
          { n: 'l', l: 'Lease', t: 'select', o: E.s.leases.map(l => [l.id, `${l.id}, ${custName(l.customerId)}`]) },
          { n: 'r', l: 'Reason', t: 'textarea' }
        ],
        onSubmit: v => {
          E.assignUnmatched(el.dataset.id, v.l, v.r.trim());
          return 'Assigned and posted once.';
        }
      });
    },
    retry(el) {
      run(() => E.retryEvent(el.dataset.id), 'Posting retried safely.');
    },
    reverse(el) {
      reasonForm(
        'Reverse payment',
        'Reason (for example, the Safaricom reversal reference)',
        'Reverse',
        r => {
          E.reversePayment(el.dataset.id, r);
          return 'Reversal recorded and balance recalculated.';
        },
        'This writes a linked reversal entry. The original payment stays in the ledger.'
      );
    },
    contact(el) {
      openForm({
        title: 'Log contact',
        fields: [
          { n: 'c', l: 'Channel', t: 'select', o: ['Phone call', 'SMS', 'WhatsApp', 'Visit'].map(x => [x, x]) },
          { n: 'o', l: 'Outcome', t: 'select', o: ['Promised to pay', 'No answer', 'Refused to pay', 'Disputes the amount', 'Wrong number'].map(x => [x, x]) },
          { n: 'd', l: 'Promised payment date', t: 'date', h: 'Only for "Promised to pay".' },
          { n: 'n', l: 'Note', t: 'textarea' }
        ],
        onSubmit: v => {
          E.recordContact(el.dataset.id, { channel: v.c, outcome: v.o, promiseDate: v.d, note: v.n });
          return 'Contact logged.';
        }
      });
    },
    newProduct() {
      openForm({
        title: 'Add phone',
        fields: [
          { n: 'code', l: 'Product code', p: 'GAL-A15-128' },
          { n: 'brand', l: 'Brand' },
          { n: 'model', l: 'Model' },
          { n: 'storage', l: 'Storage', p: '128GB' },
          { n: 'cond', l: 'Condition', t: 'select', o: [['New', 'New'], ['Refurbished', 'Refurbished']] },
          { n: 'cash', l: 'Cash reference price (KES)', t: 'number' }
        ],
        onSubmit: v => {
          E.addProduct({ code: v.code.trim(), brand: v.brand.trim(), model: v.model.trim(), storage: v.storage, condition: v.cond, cashPrice: KES(+v.cash) });
          return 'Phone added. Add a price to make it available.';
        }
      });
    },
    newPricing() {
      priceForm(null);
    },
    revisePrice(el) {
      priceForm(E.pricing(el.dataset.id));
    },
    activatePrice(el) {
      run(() => E.activatePricing(el.dataset.id), 'Price activated. Earlier versions stay with signed agreements.');
    },
    deactivatePrice(el) {
      run(() => E.deactivatePricing(el.dataset.id), 'Price deactivated for new applications.');
    },
    settings() {
      const S = E.s.settings, k = x => x / 100;
      openForm({
        title: 'Edit policy',
        intro: 'Existing signed agreements keep their own terms.',
        fields: [
          { n: 'du', l: 'Permitted durations (months, comma separated)', v: S.durations.join(', ') },
          { n: 'gr', l: 'Default grace period (days)', t: 'number', v: S.graceDays },
          { n: 'rs', l: 'Reservation hold (days from approval)', t: 'number', v: S.reservationDays },
          { n: 'al', l: 'Approver limit (KES, total lease price)', t: 'number', v: k(S.approverLimit) },
          { n: 'sl', l: 'Senior Approver limit (KES)', t: 'number', v: k(S.seniorLimit) },
          { n: 'el', l: 'Exposure limit per customer (KES)', t: 'number', v: k(S.exposureLimit) },
          { n: 'af', l: 'Affordability limit (% of income)', t: 'number', v: S.affordability },
          { n: 'ds', l: 'Maximum debt service ratio (%)', t: 'number', v: S.maxDsr },
          { n: 'mi', l: 'Minimum monthly income (KES)', t: 'number', v: k(S.minIncome) },
          { n: 'co', l: 'Company name on agreements', v: S.company },
          { n: 'pb', l: 'Paybill number on agreements', v: S.paybill },
          { n: 'ao', l: 'System transfers ownership automatically when every completion check passes', t: 'checkbox', v: S.autoOwnership }
        ],
        onSubmit: v => {
          const du = v.du.split(',').map(x => +x.trim()).filter(x => Number.isInteger(x) && x > 0);
          if (!du.length) throw new Error('Enter at least one duration.');
          E.updateSettings({
            durations: du,
            graceDays: +v.gr,
            reservationDays: +v.rs,
            approverLimit: KES(+v.al),
            seniorLimit: KES(+v.sl),
            exposureLimit: KES(+v.el),
            affordability: +v.af,
            maxDsr: +v.ds,
            minIncome: KES(+v.mi),
            company: v.co.trim(),
            paybill: v.pb.trim(),
            autoOwnership: v.ao
          });
          return 'Policy saved.';
        }
      });
    },
    clauses() {
      const S = E.s.settings;
      openForm({
        title: 'Agreement wording',
        intro: 'New agreement versions use this wording. Signed agreements keep the text they were signed with. You can use {phone}, {paybill}, {grace} and {company}.',
        fields: CLAUSE_KEYS.map(k => ({ n: k, l: CLAUSE_TITLES[k], t: 'textarea', v: S.clauses[k] })),
        onSubmit: v => {
          E.updateSettings({ clauses: Object.fromEntries(CLAUSE_KEYS.map(k => [k, v[k].trim()])) });
          return 'Wording saved for new agreements.';
        }
      });
    },
    perm(el) {
      run(() => E.setPermission(el.dataset.a, el.dataset.r, el.checked), 'Access updated and logged.');
    },
    permReset() {
      if (!confirm('Reset every permission to the approved defaults?')) return;
      run(() => E.resetPermissions(), 'Permissions reset to the approved defaults.');
    },
    newDevice() {
      const sug = makeImei('35' + String(Math.floor(Math.random() * 1e12)).padStart(12, '0'));
      openForm({
        title: 'Register phone',
        fields: [
          { n: 'p', l: 'Model', t: 'select', o: E.s.products.map(p => [p.id, prodName(p.id)]) },
          { n: 'i', l: 'IMEI', v: sug, h: '15 digits with a valid check digit. A valid sample is filled in.' },
          { n: 'c', l: 'Condition', v: 'New' }
        ],
        onSubmit: v => {
          E.registerDevice({ imei: v.i.trim(), productId: v.p, condition: v.c });
          return 'Phone registered.';
        }
      });
    },
    quarantine(el) {
      const on = el.dataset.on === '1';
      reasonForm(on ? 'Quarantine phone' : 'Release phone', 'Reason', on ? 'Quarantine' : 'Release', r => {
        E.setQuarantine(el.dataset.id, on, r);
        return on ? 'Phone quarantined.' : 'Phone released to stock.';
      });
    },
    runAll() {
      ui.tests = {};
      TESTS.forEach(t => (ui.tests[t.id] = runTest(t)));
      render();
      const f = Object.values(ui.tests).filter(r => !r.pass).length;
      toast(f ? `${f} test(s) failed.` : `All ${TESTS.length} tests passed.`, f ? 'bad' : '');
    },
    runOne(el) {
      const t = TESTS.find(x => x.id === el.dataset.id);
      ui.tests[t.id] = runTest(t);
      render();
    }
  };

  function termsSummary(o) {
    return `Deposit ${$m(o.deposit)}, then ${o.count} monthly installments of ${$m(o.installments[0])}${o.installments[o.count - 1] !== o.installments[0] ? ` (the last is ${$m(o.installments[o.count - 1])})` : ''}. Total payable ${$m(o.total)}.`;
  }

  function priceForm(base) {
    openForm({
      title: base ? `New version of ${prodName(base.productId)}, ${base.months} months` : 'Add price',
      intro: base ? 'Creates a draft. The current version keeps serving signed agreements.' : 'New prices start as drafts and need activation.',
      fields: [
        ...(base ? [] : [{ n: 'p', l: 'Phone', t: 'select', o: E.s.products.map(p => [p.id, prodName(p.id)]) }, { n: 'm', l: 'Duration', t: 'select', o: E.s.settings.durations.map(m => [m, m + ' months']) }]),
        { n: 't', l: 'Total lease price (KES)', t: 'number', v: base ? base.total / 100 : '' },
        { n: 'dt', l: 'Deposit rule', t: 'select', o: [['fixed', 'Fixed amount (KES)'], ['percent', 'Percentage of total']], v: base ? base.depositType : 'fixed' },
        { n: 'dv', l: 'Deposit value', t: 'number', v: base ? (base.depositType === 'percent' ? base.depositValue : base.depositValue / 100) : '', h: 'KES for a fixed amount, or a percentage.' },
        { n: 'g', l: 'Grace period (days)', t: 'number', v: base ? base.graceDays : E.s.settings.graceDays },
        { n: 'f', l: 'Effective from', t: 'date', v: base ? E.s.date : E.s.date }
      ],
      onSubmit: v => {
        const d = { total: KES(+v.t), depositType: v.dt, depositValue: v.dt === 'fixed' ? KES(+v.dv) : +v.dv, graceDays: +v.g, from: v.f };
        const p = base ? E.revisePricing(base.id, d) : E.addPricing({ productId: v.p, months: +v.m, ...d });
        const e = E.validatePricing(p);
        return e.length ? 'Saved as a draft, but it cannot be activated yet: ' + e[0] : 'Draft saved. Activate it to offer it to customers.';
      }
    });
  }

  document.addEventListener('input', ev => {
    if (ev.target.id !== 'q') return;
    const r = searchAll(ev.target.value),
      box = $('#sres');
    box.innerHTML = ev.target.value.trim().length < 2 ? '' : r.length ? r.map(x => `<button data-act="${x.act}" data-id="${x.id}">${esc(x.t)}<span>${esc(x.s)}</span></button>`).join('') : '<p>No match.</p>';
  });

  document.addEventListener('click', ev => {
    if (!ev.target.closest('.search-box')) {
      const b = $('#sres');
      if (b) b.innerHTML = '';
    }
    const el = ev.target.closest('[data-act]');
    if (!el || el.tagName === 'SELECT' || el.tagName === 'INPUT') return;
    if (el.disabled) return;
    const f = H[el.dataset.act];
    if (f) f(el);
  });

  document.addEventListener('change', ev => {
    const el = ev.target;
    if (el.matches('select[data-act],input[data-act]')) {
      const f = H[el.dataset.act];
      if (f) f(el);
      return;
    }
    if (el.matches('input[data-doc]')) {
      const f = el.files[0];
      if (f) run(() => E.uploadDoc(ui.appId, el.dataset.doc, f.name, Math.round(f.size / 1024)), 'Document received.');
    }
  });

  function showTime() {
    const el = document.getElementById('currentTime');
    if (!el) return;
    const now = new Date();
    const date = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(now);
    const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(now);
    el.textContent = `${date} · ${time}`;
  }

  // Initialize
  E = loadEngine();
  E.role = 'Super Admin';
  save();
  render();
  showTime();
  setInterval(showTime, 1000);
})();
