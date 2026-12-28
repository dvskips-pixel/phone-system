import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import brandLogo from '../assets/images/spectrum-credit-logo.png';
import '../app.css';

const markupRoots = new Map();

function renderMarkup(id, markup) {
  const target = document.getElementById(id);
  if (!target) return;

  let root = markupRoots.get(id);
  if (!root) {
    root = createRoot(target);
    markupRoots.set(id, root);
  }

  flushSync(() => root.render(
    <div style={{ display: 'contents' }} dangerouslySetInnerHTML={{ __html: markup }} />
  ));
}

function renderComponent(id, Component, props) {
  const target = document.getElementById(id);
  if (!target) return;
  let root = markupRoots.get(id);
  if (!root) {
    root = createRoot(target);
    markupRoots.set(id, root);
  }
  flushSync(() => root.render(<Component {...props} />));
}

function Icon({ path }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true" dangerouslySetInnerHTML={{ __html: path }} />;
}

function Brand() {
  return <button className="brand" data-act="nav" data-id="overview" aria-label="Spectrum Credit overview">
    <img className="brand-logo sidebar-logo" src={brandLogo} alt="" />
  </button>;
}

function SearchBox() {
  return <div className="search-box" role="search">
    <Icon path={'<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.5-4.5"/>'} />
    <input id="q" type="search" placeholder="Search applications, leases, customers, IMEI" autoComplete="off" aria-label="Search" />
    <div id="sres" className="sres" />
  </div>;
}

function Topbar({ currentPage, role, theme, initials, displayName }) {
  return <>
    <div className="breadcrumb"><span>{currentPage || 'Workspace'}</span><span className="breadcrumb-divider">·</span><span>Spectrum Credit Limited</span></div>
    <div className="top-actions">
      <div className="theme-switch" role="group" aria-label="Color theme">
        <button type="button" className={theme === 'light' ? 'active' : ''} data-act="theme" data-theme="light" aria-label="Use light theme" title="Light theme"><Icon path={'<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/>'} /></button>
        <button type="button" className={theme === 'dark' ? 'active' : ''} data-act="theme" data-theme="dark" aria-label="Use dark theme" title="Dark theme"><Icon path={'<path d="M20.9 13A9 9 0 0 1 11 3.1 9 9 0 1 0 20.9 13Z"/>'} /></button>
      </div>
      <div className="clock-chip" aria-label="Current time in Nairobi"><span>Now</span><b id="currentTime" /></div>
      <div className="role-chip">
        <span className="user-icon"><Icon path={'<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>'} /></span>
        <b>{role}</b>
      </div>
      <div className="header-profile"><span className="header-avatar" aria-hidden="true">{initials}</span><span className="header-profile-copy"><b>{displayName}</b><small>{role}</small></span></div>
      <button type="button" className="sign-out-button" data-act="signOut">Sign out</button>
    </div>
  </>;
}

function Navigation({ items, role }) {
  return <>
    {items.map(item => <button key={item.key} className={`nav-item ${item.selected ? 'selected' : ''}`} data-act="nav" data-id={item.key} aria-current={item.selected ? 'page' : undefined}>
      <span className="nav-icon"><Icon path={item.icon} /></span><span>{item.label}</span>
      {item.count ? <span className={`count ${item.count.color}`} aria-label={`${item.count.value} ${item.label.toLowerCase()}`}>{item.count.value}</span> : null}
    </button>)}
    {role === 'Sales Agent' ? <button className="nav-item new-application" data-act="newApp"><span className="plus">+</span><span>New application</span></button> : null}
  </>;
}

function SidebarUser({ initials, displayName, role }) {
  return <><span className="sidebar-user-avatar" aria-hidden="true">{initials}</span><span className="sidebar-user-copy"><b>{displayName}</b><small>{role}</small></span></>;
}

function Login({ authView, loginMethod, resetEmail, resetNotice, loginPhone, loginEmail }) {
  const brandPanel = <section className="login-brand-panel" aria-label="Spectrum Credit">
    <div className="login-brand-copy">
      <div className="login-brand-logo" aria-label="Spectrum Credit Limited"><img className="brand-logo" src={brandLogo} alt="" /></div>
      <h1>Your lease operations, in one place.</h1>
      <p>Manage phone-finance applications, active leases, repayments and collections.</p>
    </div>
  </section>;

  if (authView === 'forgot') {
    return <section className="forgot-screen">
      {brandPanel}
      <section className="forgot-panel"><form className="forgot-form" id="forgotForm">
        <h1>Reset Password</h1>
        <p className="forgot-subtitle">Enter your email address to receive a reset link.</p>
        <label className="forgot-field"><span>Email Address <b aria-hidden="true">*</b></span><input id="resetEmail" type="email" placeholder="you@example.com" autoComplete="email" defaultValue={resetEmail} required /></label>
        {resetNotice ? <p className="forgot-notice" role="status">{resetNotice}</p> : null}
        <button className="forgot-submit" type="submit">Send Reset Link</button>
        <button className="forgot-back" type="button" data-login-act="backToSignIn">Back to Sign In</button>
      </form></section>
    </section>;
  }

  const mobile = loginMethod === 'mobile';
  const emailOtp = loginMethod === 'email';
  const magic = loginMethod === 'magic';
  const note = mobile ? 'Enter the mobile number linked to your account.'
    : emailOtp || magic ? 'Enter the email address linked to your account.'
      : loginMethod === 'password' ? '' : 'This sign-in method is not connected yet. Choose Password to sign in.';
  return <>
    {brandPanel}
    <section className="login-form-panel">
      <form className="login-form" id="loginForm">
        <div className="login-mini-logo" aria-label="Spectrum Credit Limited"><img className="brand-logo" src={brandLogo} alt="" /></div>
        <h2>Welcome Back</h2>
        <p className="login-subtitle">Please sign in to your account</p>
        <div className="login-methods" role="group" aria-label="Choose a sign-in method">
          <button type="button" className={`login-method ${loginMethod === 'password' ? 'active' : ''}`} data-login-method="password" aria-pressed={loginMethod === 'password'}><Icon path={'<circle cx="18" cy="6" r="3"/><path d="m16 8-9 9v3H4v-3l9-9m-5 5 2 2"/>'} /><span>Password</span></button>
          <button type="button" className={`login-method ${mobile ? 'active' : ''}`} data-login-method="mobile" aria-pressed={mobile}><Icon path={'<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>'} /><span>Mobile OTP</span></button>
          <button type="button" className={`login-method ${emailOtp ? 'active' : ''}`} data-login-method="email" aria-pressed={emailOtp}><Icon path={'<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>'} /><span>Email OTP</span></button>
          <button type="button" className={`login-method ${magic ? 'active' : ''}`} data-login-method="magic" aria-pressed={magic}><Icon path={'<path d="M10 13a5 5 0 0 0 7.1 0l3-3A5 5 0 0 0 13 2.9l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.1 0l-3 3A5 5 0 0 0 11 21.1l1.7-1.7"/>'} /><span>Magic Link</span></button>
        </div>
        <p className="login-method-note" id="loginMethodNote" aria-live="polite">{note}</p>
        {mobile ? <label className="login-field"><span>Mobile Number <b aria-hidden="true">*</b></span><input id="loginPhone" type="tel" inputMode="tel" autoComplete="tel" placeholder="+254 700 000 000" defaultValue={loginPhone} required /><small className="login-field-hint">We'll send a 6-digit verification code via SMS.</small></label>
          : emailOtp || magic ? <label className="login-field"><span>Email Address <b aria-hidden="true">*</b></span><input id="loginEmail" type="email" placeholder="you@example.com" autoComplete="email" defaultValue={loginEmail} required /><small className="login-field-hint">{magic ? "We'll email you a secure, one-click sign-in link — no password needed." : 'A one-time code will be emailed to this address.'}</small></label>
            : <>
              <label className="login-field"><span>Email Address <b aria-hidden="true">*</b></span><input id="loginEmail" type="email" placeholder="you@example.com" autoComplete="username" required /></label>
              <label className="login-field"><span className="login-password-label"><span>Password <b aria-hidden="true">*</b></span><button type="button" className="login-inline-link" data-login-act="forgot">Forgot password?</button></span><span className="login-password-wrap"><input id="loginPassword" type="password" placeholder="Enter your password" autoComplete="current-password" required /><button className="login-password-toggle" type="button" data-login-act="togglePassword" aria-label="Show password"><Icon path={'<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="3"/>'} /></button></span></label>
            </>}
        <p className="login-error" id="loginError" role="alert" />
        <button className="login-submit" type="submit">{magic ? 'Send magic link' : emailOtp ? 'Send email OTP' : mobile ? 'Send OTP' : 'Sign In'}</button>
        <p className="login-help">Need help? Contact your system administrator or IT support desk.</p>
      </form>
    </section>
  </>;
}

function RawMarkup({ value }) {
  return <span style={{ display: 'contents' }} dangerouslySetInnerHTML={{ __html: value || '' }} />;
}

function DashboardCard({ card }) {
  let content;
  if (card.html) {
    content = <RawMarkup value={card.html} />;
  } else if (card.rows?.length) {
    content = card.rows.map((row, index) => <div className="work" key={`${row.id || row.t || 'row'}-${index}`}>
      <span><button className="link" data-act={row.act} data-id={row.id}>{row.t}</button><span className="sub">{row.sub || ''}</span></span>
      <span className="row"><RawMarkup value={row.extra} />{row.chip ? <RawMarkup value={window.SpectrumChip?.(row.chip) || ''} /> : null}</span>
    </div>);
  } else if (card.emptyText) {
    content = <div className="audit-empty">{card.emptyText}</div>;
  } else {
    content = <div className="empty-state"><div className="check-circle"><Icon path={'<path d="M5 12l5 5L20 7"/>'} /></div><p><strong>All clear.</strong> {card.empty || 'Nothing is waiting.'}</p></div>;
  }
  return <div className="content-card"><div className="card-heading"><h2>{card.title}</h2><span className="role-label">{card.label || ''}</span></div>{content}</div>;
}

function OverviewDashboard({ data }) {
  return <>
    <div className="overview-heading"><div>
      <p className="eyebrow">{data.eyebrow}</p><h1>{data.title}</h1>
      <p className="intro"><RawMarkup value={data.intro} /></p>
    </div>{data.side ? <div className="updated"><RawMarkup value={data.side} /></div> : null}</div>
    <div className="metrics">
      {data.metrics.map((metric, index) => <div className="metric-card" key={`${metric.h}-${index}`}>
        <h2>{metric.h}</h2><p className={`metric-value ${metric.bad ? 'danger' : ''}`}>{metric.v}</p>
        <p className={`metric-note ${metric.good ? 'positive' : ''}`}>{metric.note || ''}</p>
      </div>)}
    </div>
    {data.rows.map((row, index) => <div className="lower-grid" key={`group-${index}`}>
      {row.map((card, cardIndex) => <DashboardCard key={`${card.title}-${cardIndex}`} card={card} />)}
    </div>)}
  </>;
}

window.SpectrumReact = { renderMarkup, renderComponent };
window.SpectrumComponents = { Brand, SearchBox, Topbar, Navigation, SidebarUser, Login, OverviewDashboard };

function AppShell() {
  return (
    <>
      <main id="loginScreen" className="login-screen" hidden />
      <div id="appShell" hidden>
        <header className="topbar" id="topbar" />
        <div className="app-layout">
          <aside className="sidebar">
            <div className="sidebar-brand" id="sidebarBrand" />
            <div className="sidebar-search" id="sidebarSearch" />
            <nav id="nav" aria-label="Main" />
            <div className="sidebar-user" id="sidebarUser" />
          </aside>
          <main className="main-content">
            <section className="dashboard-panel" id="view" />
          </main>
        </div>
        <div id="toast" aria-live="polite" />
        <dialog id="dlg" />
      </div>
      <div id="bootPanel" className="boot-overlay" role="status" aria-live="polite">
        <div className="boot-inner">
          <span className="boot-spinner" aria-hidden="true" />
          <h1 className="boot-title">Spectrum Credit</h1>
          <p className="boot-text" id="bootText">Loading the phone lease desk…</p>
        </div>
      </div>
    </>
  );
}

const root = createRoot(document.getElementById('root'));
flushSync(() => root.render(<AppShell />));

async function startDesk() {
  try {
    await import('../js/data.js');
    await import('../js/ledger.js');
    await import('../js/engine.js');
    await import('../js/app.js');
    document.getElementById('bootPanel')?.setAttribute('hidden', '');
  } catch (error) {
    console.error('Could not start Spectrum Credit.', error);
    const message = document.getElementById('bootText');
    const panel = document.getElementById('bootPanel');
    if (message) message.textContent = 'The lease desk could not load. Refresh the page or contact support.';
    panel?.classList.add('failed');
  }
}

startDesk();
