const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
require('dotenv').config();
const express = require('express');
const { pool } = require('./database');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const FRONTEND_DIST = path.resolve(__dirname, '..', '..', 'frontend', 'dist');
const AUTH_SECRET = process.env.AUTH_SECRET || '';
const TOKEN_TTL_SECONDS = Number(process.env.AUTH_TOKEN_TTL_SECONDS || 28800);
const ROLES = ['Super Admin', 'Product Admin', 'Sales Agent', 'Customer', 'Credit/Risk Officer', 'Approver', 'Senior Approver', 'Inventory Officer', 'Finance Officer', 'Finance Approver', 'Collections Officer', 'Auditor', 'Compliance Officer'];

app.disable('x-powered-by');
app.set('trust proxy', process.env.TRUST_PROXY === '1' ? 1 : false);
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()', 'Cache-Control': req.path.startsWith('/api') ? 'no-store' : 'public, max-age=0' });
  if (process.env.NODE_ENV === 'production') res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});
app.use(express.json({ limit: '1mb', strict: true }));
const rateBuckets = new Map();
function rateLimit({ windowMs = 60_000, max = 120 } = {}) {
  return (req, res, next) => {
    const key = `${req.ip}:${req.path}`;
    const now = Date.now();
    let bucket = rateBuckets.get(key);
    if (!bucket || now - bucket.start >= windowMs) bucket = { start: now, count: 0 };
    bucket.count += 1;
    rateBuckets.set(key, bucket);
    if (rateBuckets.size > 10_000) for (const [k, v] of rateBuckets) if (now - v.start >= windowMs) rateBuckets.delete(k);
    if (bucket.count > max) return res.status(429).json({ error: 'Too many requests. Try again shortly.' });
    next();
  };
}
app.use('/api', rateLimit());
app.use((req, res, next) => {
  const origin = req.get('origin');
  const allowed = String(process.env.CORS_ORIGIN || '').split(',').map(value => value.trim()).filter(Boolean);
  if (origin && allowed.includes(origin)) res.set('Access-Control-Allow-Origin', origin);
  else if (origin && process.env.NODE_ENV !== 'production' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) res.set('Access-Control-Allow-Origin', origin);
  else if (origin === 'null' && process.env.NODE_ENV !== 'production' && process.env.ALLOW_FILE_ORIGIN === '1') res.set('Access-Control-Allow-Origin', 'null');
  else if (origin) return res.status(403).json({ error: 'Origin is not allowed.' });
  res.set('Vary', 'Origin');
  res.set('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-Mpesa-Callback-Token,X-Provider-Token,ngrok-skip-browser-warning');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function passwordHash(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash: `scrypt$${salt}$${hash}` };
}

function encryptionKey() {
  const value = process.env.DATA_ENCRYPTION_KEY || '';
  const key = Buffer.from(value, 'base64');
  if (key.length !== 32) throw httpError(503, 'DATA_ENCRYPTION_KEY must be a base64 encoded 32-byte key.');
  return key;
}
function encrypt(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const body = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  return `enc:v1:${Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')}`;
}
function decrypt(value) {
  if (!String(value).startsWith('enc:v1:')) return value;
  const packed = Buffer.from(String(value).slice(7), 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), packed.subarray(0, 12));
  decipher.setAuthTag(packed.subarray(12, 28));
  return Buffer.concat([decipher.update(packed.subarray(28)), decipher.final()]).toString('utf8');
}
function totp(secret, at = Date.now()) {
  const counter = Math.floor(at / 30_000);
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, accumulator = 0;
  const bytes = [];
  for (const char of String(secret).toUpperCase().replace(/=+$/, '')) {
    const value = alphabet.indexOf(char);
    if (value < 0) throw httpError(400, 'MFA secret is invalid.');
    accumulator = (accumulator << 5) | value; bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((accumulator >> bits) & 255); }
  }
  const digest = crypto.createHmac('sha1', Buffer.from(bytes)).update(msg).digest();
  const offset = digest[digest.length - 1] & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
function verifyTotp(secret, code) {
  return [-30_000, 0, 30_000].some(delta => {
    const expected = Buffer.from(totp(secret, Date.now() + delta));
    const supplied = Buffer.from(String(code || ''));
    return expected.length === supplied.length && crypto.timingSafeEqual(expected, supplied);
  });
}

function checkPassword(password, stored) {
  const [scheme, salt, hashHex] = String(stored || '').split('$');
  if (scheme !== 'scrypt' || !salt || !hashHex) return false;
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hashHex, 'hex');
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function signToken(user) {
  if (!AUTH_SECRET) throw httpError(503, 'AUTH_SECRET is not configured. Authentication is unavailable.');
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(JSON.stringify({ sub: String(user.id), role: user.role, customerId: user.customer_id || null, iat: now, exp: now + TOKEN_TTL_SECONDS })).toString('base64url');
  const signature = crypto.createHmac('sha256', AUTH_SECRET).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

function verifyToken(token) {
  if (!AUTH_SECRET || !token) throw httpError(401, 'Sign in is required.');
  const [payload, signature] = String(token).split('.');
  if (!payload || !signature) throw httpError(401, 'Invalid access token.');
  const expected = crypto.createHmac('sha256', AUTH_SECRET).update(payload).digest();
  let actual;
  try { actual = Buffer.from(signature, 'base64url'); } catch (_) { throw httpError(401, 'Invalid access token.'); }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) throw httpError(401, 'Invalid access token.');
  let claims;
  try { claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch (_) { throw httpError(401, 'Invalid access token.'); }
  if (!claims.sub || claims.exp <= Math.floor(Date.now() / 1000)) throw httpError(401, 'Access token expired.');
  return claims;
}

async function authenticate(req, _res, next) {
  try {
    const token = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const claims = verifyToken(token);
    const [rows] = await pool.execute('SELECT id, role, customer_id, active FROM users WHERE id = ? LIMIT 1', [claims.sub]);
    const user = rows[0];
    if (!user || !user.active || !ROLES.includes(user.role)) throw httpError(401, 'User access is disabled.');
    req.auth = { ...claims, role: user.role, customerId: user.customer_id || null };
    next();
  } catch (error) { next(error); }
}

function allow(...roles) {
  return (req, _res, next) => roles.includes(req.auth.role) ? next() : next(httpError(403, 'Your role cannot perform this action.'));
}

function requireProdSecrets() {
  if (process.env.NODE_ENV === 'production' && (!process.env.AUTH_SECRET || process.env.AUTH_SECRET.length < 32 || !process.env.DATA_ENCRYPTION_KEY)) {
    throw new Error('Production requires AUTH_SECRET and DATA_ENCRYPTION_KEY from the hosting secret manager.');
  }
}

function providerToken(req, envName, headerName = 'x-provider-token') {
  const expected = process.env[envName] || '';
  const supplied = req.get(headerName) || '';
  if (!expected) throw httpError(503, `${envName} is not configured.`);
  const a = Buffer.from(supplied), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw httpError(401, 'Provider callback authentication failed.');
}

async function audit(connection, auth, action, entityType, entityRef, details, req) {
  await connection.execute(
    'INSERT INTO audit_records (actor_user_id, actor_role, action, entity_type, entity_ref, details_json, ip_address) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [auth?.sub || null, auth?.role || 'Integration', action, entityType, String(entityRef), details ? JSON.stringify(details) : null, req?.ip || null]
  );
}

async function withTransaction(work) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally { connection.release(); }
}

function cents(value, label = 'Amount') {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) throw httpError(400, `${label} must be a positive integer in KES minor units.`);
  return number;
}

function normalizePhone(value) {
  let phone = String(value || '').replace(/[\s\-()]/g, '');
  if (phone.startsWith('+')) phone = phone.slice(1);
  if (/^0[17]\d{8}$/.test(phone)) phone = `254${phone.slice(1)}`;
  else if (/^[17]\d{8}$/.test(phone)) phone = `254${phone}`;
  return /^254[17]\d{8}$/.test(phone) ? phone : null;
}

async function darajaToken() {
  const key = process.env.MPESA_CONSUMER_KEY;
  const secret = process.env.MPESA_CONSUMER_SECRET;
  if (!key || !secret) throw httpError(503, 'Approved M-PESA credentials are not configured.');
  const host = process.env.MPESA_ENV === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke';
  const response = await fetch(`${host}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString('base64')}` }
  });
  const data = await response.json();
  if (!response.ok || !data.access_token) throw httpError(502, 'Could not authenticate to M-PESA.');
  return { token: data.access_token, host };
}

async function initiateMpesa({ phone, amount, reference, description }) {
  const { token, host } = await darajaToken();
  const shortcode = process.env.MPESA_SHORTCODE;
  const passkey = process.env.MPESA_PASSKEY;
  const callbackUrl = process.env.MPESA_CALLBACK_URL;
  if (!shortcode || !passkey || !callbackUrl) throw httpError(503, 'M-PESA shortcode, passkey and callback URL must be configured.');
  const timestamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  const password = Buffer.from(`${shortcode}${passkey}${timestamp}`).toString('base64');
  const response = await fetch(`${host}/mpesa/stkpush/v1/processrequest`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ BusinessShortCode: shortcode, Password: password, Timestamp: timestamp, TransactionType: process.env.MPESA_TRANSACTION_TYPE || 'CustomerPayBillOnline', Amount: Math.ceil(amount / 100), PartyA: phone, PartyB: shortcode, PhoneNumber: phone, CallBackURL: callbackUrl, AccountReference: reference.slice(0, 12), TransactionDesc: description.slice(0, 13) })
  });
  const data = await response.json();
  if (!response.ok || data.ResponseCode !== '0') throw httpError(502, data.errorMessage || data.ResponseDescription || 'M-PESA did not accept the payment request.');
  return data;
}

async function getAccount(connection, accountId, auth, lock = false) {
  const [rows] = await connection.execute(`SELECT * FROM financing_accounts WHERE id = ?${lock ? ' FOR UPDATE' : ''}`, [accountId]);
  const account = rows[0];
  if (!account) throw httpError(404, 'Financing account not found.');
  if (auth.role === 'Customer' && String(account.customer_id) !== String(auth.customerId)) throw httpError(403, 'This account does not belong to the signed-in customer.');
  return account;
}

function assertAccountHandover(account) {
  if (account.status !== 'Active' || !account.asset_id) throw httpError(409, 'This financing account is not active; complete its verified device handover first.');
}

async function sumAllocated(connection, accountId, target) {
  const [rows] = await connection.execute('SELECT allocation_json FROM ledger_transactions WHERE account_id = ? AND entry_type IN (\'PAYMENT\', \'CREDIT_APPLY\', \'REVERSAL\')', [accountId]);
  return rows.reduce((sum, row) => sum + (Array.isArray(row.allocation_json) ? row.allocation_json : JSON.parse(row.allocation_json || '[]')).filter(item => item.target === target).reduce((part, item) => part + Number(item.amount || 0), 0), 0);
}

async function heldCredit(connection, accountId) {
  const [rows] = await connection.execute('SELECT COALESCE(SUM(credit_amount), 0) AS amount FROM ledger_transactions WHERE account_id = ?', [accountId]);
  return Number(rows[0].amount || 0);
}

async function allocatePayment(connection, payment, providerId, receivedAmount, phone, rawCallback) {
  const [dupes] = await connection.execute('SELECT id FROM payment_transactions WHERE provider_transaction_id = ? AND status IN (\'Success\', \'Reversed\') FOR UPDATE', [providerId]);
  if (dupes.length) return { duplicate: true };
  const [accounts] = await connection.execute('SELECT a.*, c.phone AS customer_phone FROM financing_accounts a JOIN customers c ON c.id = a.customer_id WHERE a.id = ? FOR UPDATE', [payment.account_id]);
  const account = accounts[0];
  if (!account || String(account.customer_id) !== String(payment.customer_id)) throw httpError(409, 'Payment does not map to its recorded customer and financing account.');
  if (account.status !== 'Active' || !account.asset_id) {
    await connection.execute('UPDATE payment_transactions SET status = \'Quarantined\', raw_callback = ? WHERE id = ?', [JSON.stringify(rawCallback), payment.id]);
    return { quarantined: true, reason: 'Financing account has no completed device handover; held for reconciliation.' };
  }
  if (!Number.isSafeInteger(receivedAmount) || receivedAmount <= 0) throw httpError(400, 'Provider amount is invalid.');
  if (payment.channel === 'STK' && Number(payment.amount) !== receivedAmount) {
    await connection.execute('UPDATE payment_transactions SET status = \'Quarantined\', raw_callback = ? WHERE id = ?', [JSON.stringify(rawCallback), payment.id]);
    return { quarantined: true, reason: 'Provider amount differs from the requested amount; held for reconciliation.' };
  }
  const payer = normalizePhone(phone);
  if (payer && normalizePhone(account.customer_phone) !== payer && process.env.MPESA_ALLOW_THIRD_PARTY_PAYER !== '1') {
    await connection.execute('UPDATE payment_transactions SET status = \'Quarantined\', received_phone = ?, raw_callback = ? WHERE id = ?', [payer, JSON.stringify(rawCallback), payment.id]);
    return { quarantined: true, reason: 'Payer phone does not match the customer account; held for reconciliation.' };
  }

  const [scheduleRows] = await connection.execute('SELECT * FROM schedules WHERE account_id = ? ORDER BY due_date, installment_no FOR UPDATE', [account.id]);
  const allocations = [];
  let remaining = receivedAmount;
  if (payment.purpose === 'DEPOSIT') {
    const paidDeposit = await sumAllocated(connection, account.id, 'deposit');
    const outstanding = Math.max(0, Number(account.deposit_amount) - paidDeposit);
    const applied = Math.min(outstanding, remaining);
    if (applied) allocations.push({ target: 'deposit', amount: applied });
    remaining -= applied;
  } else {
    const due = scheduleRows.filter(item => item.due_date <= new Date().toISOString().slice(0, 10) && Number(item.paid_amount) < Number(item.expected_amount));
    const next = scheduleRows.find(item => Number(item.paid_amount) < Number(item.expected_amount) && item.due_date > new Date().toISOString().slice(0, 10));
    let eligible = payment.purpose === 'SETTLEMENT' || account.repayment_policy === 'advance_installments' ? scheduleRows : [...due, ...(next ? [next] : [])];
    eligible = [...new Map(eligible.map(item => [item.id, item])).values()];
    if (payment.schedule_id) {
      const selected = eligible.find(item => String(item.id) === String(payment.schedule_id));
      if (selected) eligible = [selected, ...eligible.filter(item => item.id !== selected.id)];
    }
    for (const installment of eligible) {
      if (remaining <= 0) break;
      const outstanding = Math.max(0, Number(installment.expected_amount) - Number(installment.paid_amount));
      const applied = Math.min(outstanding, remaining);
      if (applied) {
        allocations.push({ target: String(installment.id), amount: applied });
        const paid = Number(installment.paid_amount) + applied;
        await connection.execute('UPDATE schedules SET paid_amount = ?, status = ? WHERE id = ?', [paid, paid >= Number(installment.expected_amount) ? 'Paid' : 'Partial', installment.id]);
        remaining -= applied;
      }
    }
  }

  await connection.execute('UPDATE payment_transactions SET status = \'Success\', provider_transaction_id = ?, received_phone = ?, allocation_json = ?, raw_callback = ?, confirmed_at = UTC_TIMESTAMP() WHERE id = ?', [providerId, payer || phone || null, JSON.stringify({ allocations, credit: remaining }), JSON.stringify(rawCallback), payment.id]);
  await connection.execute('INSERT INTO ledger_transactions (transaction_ref, account_id, payment_id, entry_type, amount, allocation_json, credit_amount) VALUES (?, ?, ?, \'PAYMENT\', ?, ?, ?)', [`LED-${crypto.randomUUID()}`, account.id, payment.id, receivedAmount, JSON.stringify(allocations), remaining]);
  await connection.execute('INSERT INTO statements (account_id, customer_id, payment_id, receipt_ref, amount, allocations_json, credit_amount) VALUES (?, ?, ?, ?, ?, ?, ?)', [account.id, account.customer_id, payment.id, providerId, receivedAmount, JSON.stringify(allocations), remaining]);
  await audit(connection, null, 'PAYMENT_POSTED', 'payment', payment.payment_ref, { providerId, accountRef: account.account_ref, allocations, credit: remaining });
  return { duplicate: false, allocations, credit: remaining, paymentRef: payment.payment_ref };
}

app.get('/api/health', async (_req, res, next) => {
  try { await pool.query('SELECT 1'); res.json({ status: 'ok', service: 'Spectrum Credit Express API', database: 'mysql', timestamp: new Date().toISOString() }); }
  catch (error) { next(error); }
});

app.post('/api/auth/login', rateLimit({ windowMs: 15 * 60_000, max: 8 }), async (req, res, next) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (email.length > 190 || password.length > 1024) throw httpError(400, 'Email or password is invalid.');
    const [rows] = await pool.execute('SELECT id, email, password_hash, name, role, customer_id, active, mfa_enabled, mfa_secret_ciphertext FROM users WHERE email = ? LIMIT 1', [email]);
    const user = rows[0];
    if (!user || !user.active || !checkPassword(password, user.password_hash)) throw httpError(401, 'Email address or password is incorrect.');
    if (['Super Admin', 'Product Admin', 'Approver', 'Senior Approver', 'Finance Approver', 'Compliance Officer'].includes(user.role) && user.mfa_enabled) {
      res.json({ mfaRequired: true, email: user.email });
      return;
    }
    const token = signToken(user);
    await pool.execute('INSERT INTO audit_records (actor_user_id, actor_role, action, entity_type, entity_ref, ip_address) VALUES (?, ?, \'LOGIN\', \'user\', ?, ?)', [user.id, user.role, String(user.id), req.ip]);
    res.json({ token, expiresIn: TOKEN_TTL_SECONDS, user: { id: user.id, email: user.email, name: user.name, role: user.role, customerId: user.customer_id } });
  } catch (error) { next(error); }
});

app.post('/api/auth/login/mfa', rateLimit({ windowMs: 15 * 60_000, max: 8 }), async (req, res, next) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const [rows] = await pool.execute('SELECT id,email,password_hash,name,role,customer_id,active,mfa_enabled,mfa_secret_ciphertext FROM users WHERE email = ? LIMIT 1', [email]);
    const user = rows[0];
    if (!user || !user.active || !user.mfa_enabled || !checkPassword(String(req.body.password || ''), user.password_hash) || !verifyTotp(decrypt(user.mfa_secret_ciphertext), req.body.code)) throw httpError(401, 'Email, password or MFA code is incorrect.');
    const token = signToken(user);
    await pool.execute('INSERT INTO audit_records (actor_user_id, actor_role, action, entity_type, entity_ref, ip_address) VALUES (?, ?, \'LOGIN_MFA\', \'user\', ?, ?)', [user.id, user.role, String(user.id), req.ip]);
    res.json({ token, expiresIn: TOKEN_TTL_SECONDS, user: { id: user.id, email: user.email, name: user.name, role: user.role, customerId: user.customer_id } });
  } catch (error) { next(error); }
});

app.post('/api/auth/mfa/setup', authenticate, allow('Super Admin', 'Product Admin', 'Approver', 'Senior Approver', 'Finance Approver', 'Compliance Officer'), async (req, res, next) => {
  try {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    const bytes = crypto.randomBytes(20);
    let bits = 0, accumulator = 0, secret = '';
    for (const byte of bytes) { accumulator = (accumulator << 8) | byte; bits += 8; while (bits >= 5) { bits -= 5; secret += alphabet[(accumulator >> bits) & 31]; } }
    if (bits) secret += alphabet[(accumulator << (5 - bits)) & 31];
    await pool.execute('UPDATE users SET mfa_secret_ciphertext = ?, mfa_enabled = FALSE WHERE id = ?', [encrypt(secret), req.auth.sub]);
    const [rows] = await pool.execute('SELECT email FROM users WHERE id = ?', [req.auth.sub]);
    res.json({ secret, otpauthUrl: `otpauth://totp/Spectrum%20Credit:${encodeURIComponent(rows[0].email)}?secret=${secret}&issuer=Spectrum%20Credit&algorithm=SHA1&digits=6&period=30` });
  } catch (error) { next(error); }
});

app.post('/api/auth/mfa/enable', authenticate, allow('Super Admin', 'Product Admin', 'Approver', 'Senior Approver', 'Finance Approver', 'Compliance Officer'), async (req, res, next) => {
  try {
    const [rows] = await pool.execute('SELECT mfa_secret_ciphertext FROM users WHERE id = ?', [req.auth.sub]);
    if (!rows[0]?.mfa_secret_ciphertext || !verifyTotp(decrypt(rows[0].mfa_secret_ciphertext), req.body.code)) throw httpError(400, 'Enter a valid current authenticator code to enable MFA.');
    await pool.execute('UPDATE users SET mfa_enabled = TRUE WHERE id = ?', [req.auth.sub]);
    await pool.execute('INSERT INTO audit_records (actor_user_id, actor_role, action, entity_type, entity_ref, ip_address) VALUES (?, ?, \'MFA_ENABLED\', \'user\', ?, ?)', [req.auth.sub, req.auth.role, String(req.auth.sub), req.ip]);
    res.json({ enabled: true });
  } catch (error) { next(error); }
});

app.get('/api/auth/me', authenticate, allow(...ROLES), async (req, res, next) => {
  try {
    const [rows] = await pool.execute('SELECT id, email, name, role, customer_id FROM users WHERE id = ? AND active = TRUE', [req.auth.sub]);
    if (!rows[0]) throw httpError(401, 'User account is disabled.');
    res.json({ user: rows[0] });
  } catch (error) { next(error); }
});

app.post('/api/admin/users', authenticate, allow('Super Admin'), async (req, res, next) => {
  try {
    const { email, password, name, role, customerId = null } = req.body;
    if (!email || !name || !ROLES.includes(role) || String(password || '').length < 12) throw httpError(400, 'Provide email, name, a valid role and a password of at least 12 characters.');
    if (role === 'Customer' && !customerId) throw httpError(400, 'Customer users must be linked to a customer record.');
    if (customerId) {
      const [customers] = await pool.execute('SELECT id FROM customers WHERE id = ?', [customerId]);
      if (!customers[0]) throw httpError(404, 'Customer record not found.');
    }
    const encoded = passwordHash(password).hash;
    const [result] = await pool.execute('INSERT INTO users (email, password_hash, name, role, customer_id) VALUES (?, ?, ?, ?, ?)', [String(email).trim().toLowerCase(), encoded, name, role, customerId]);
    await pool.execute('INSERT INTO audit_records (actor_user_id, actor_role, action, entity_type, entity_ref, ip_address) VALUES (?, ?, \'USER_CREATED\', \'user\', ?, ?)', [req.auth.sub, req.auth.role, String(result.insertId), req.ip]);
    res.status(201).json({ id: result.insertId, email: String(email).trim().toLowerCase(), name, role, customerId });
  } catch (error) { next(error); }
});

// Compatibility state bridge for the current React screens during staged migration.
app.get('/api/state', authenticate, allow(...ROLES), async (req, res, next) => {
  try {
    const [rows] = await pool.execute('SELECT state_json FROM app_state WHERE id = 1');
    if (!rows[0]) return res.status(404).json({ error: 'No application state has been migrated yet.' });
    let state = decrypt(rows[0].state_json);
    if (typeof state === 'string') state = JSON.parse(state);
    if (req.auth.role === 'Customer') {
      const [customers] = await pool.execute('SELECT customer_ref FROM customers WHERE id = ?', [req.auth.customerId]);
      const customerRef = customers[0]?.customer_ref;
      const customer = (state.customers || []).find(item => item.id === customerRef);
      if (!customer) throw httpError(404, 'Customer profile is not linked to this portal login.');
      const appIds = new Set((state.apps || []).filter(item => item.customerId === customerRef).map(item => item.id));
      const leaseIds = new Set((state.leases || []).filter(item => item.customerId === customerRef).map(item => item.id));
      const paymentIds = new Set((state.payments || []).filter(item => item.customerId === customerRef).map(item => item.id));
      const deviceIds = new Set((state.leases || []).filter(item => leaseIds.has(item.id) && item.deviceId).map(item => item.deviceId));
      state = {
        ...state,
        customers: [customer],
        apps: (state.apps || []).filter(item => appIds.has(item.id)),
        leases: (state.leases || []).filter(item => leaseIds.has(item.id)),
        payments: (state.payments || []).filter(item => paymentIds.has(item.id)),
        devices: (state.devices || []).filter(item => deviceIds.has(item.id)),
        ledger: (state.ledger || []).filter(item => leaseIds.has(item.leaseId)),
        statements: (state.statements || []).filter(item => item.customerId === customerRef),
        tasks: (state.tasks || []).filter(item => leaseIds.has(item.leaseId)),
        events: (state.events || []).filter(item => paymentIds.has(item.paymentId)),
        audit: [], staff: [], staffAssignments: [], staffChangeRequests: [],
        staffPositions: [], systemConfigAudit: [], adjustments: [], disputes: []
      };
    }
    res.json(state);
  } catch (error) { next(error); }
});
app.post('/api/state', authenticate, allow(...ROLES), async (req, res, next) => {
  try {
    if (req.auth.role === 'Customer' || req.auth.role === 'Auditor' || req.auth.role === 'Compliance Officer') throw httpError(403, 'This role has read-only access to the compatibility snapshot.');
    const state = req.body?.state || req.body;
    if (!state || state.v !== 3) throw httpError(400, 'Invalid state data.');
    state.updatedAt = new Date().toISOString();
    await pool.execute('INSERT INTO app_state (id, state_json) VALUES (1, ?) ON DUPLICATE KEY UPDATE state_json = VALUES(state_json)', [encrypt(JSON.stringify(state))]);
    res.json({ success: true, updatedAt: state.updatedAt, storage: 'mysql compatibility snapshot' });
  } catch (error) { next(error); }
});

app.get('/api/customers', authenticate, allow('Super Admin', 'Sales Agent', 'Credit/Risk Officer', 'Approver', 'Senior Approver', 'Finance Officer', 'Finance Approver', 'Collections Officer', 'Auditor', 'Compliance Officer', 'Customer'), async (req, res, next) => {
  try {
    const params = [];
    let sql = 'SELECT id, customer_ref, name, national_id, phone, email, dob, profile_json, created_at FROM customers';
    if (req.auth.role === 'Customer') { sql += ' WHERE id = ?'; params.push(req.auth.customerId); }
    const [rows] = await pool.execute(sql, params);
    res.json({ customers: rows });
  } catch (error) { next(error); }
});

app.post('/api/customers', authenticate, allow('Sales Agent', 'Super Admin'), async (req, res, next) => {
  try {
    const { customerRef, name, nationalId, phone, email = null, dob = null, profile = {} } = req.body;
    const normalized = normalizePhone(phone);
    if (!customerRef || !name || !nationalId || !normalized) throw httpError(400, 'Customer reference, name, national ID and valid mobile number are required.');
    const [result] = await pool.execute('INSERT INTO customers (customer_ref, name, national_id, phone, email, dob, profile_json) VALUES (?, ?, ?, ?, ?, ?, ?)', [customerRef, name, nationalId, normalized, email, dob || null, JSON.stringify(profile)]);
    await pool.execute('INSERT INTO audit_records (actor_user_id, actor_role, action, entity_type, entity_ref, details_json, ip_address) VALUES (?, ?, \'CUSTOMER_REGISTERED\', \'customer\', ?, ?, ?)', [req.auth.sub, req.auth.role, customerRef, JSON.stringify({ id: result.insertId }), req.ip]);
    res.status(201).json({ id: result.insertId, customerRef, name, phone: normalized });
  } catch (error) { next(error); }
});

app.get('/api/products', authenticate, allow(...ROLES), async (_req, res, next) => {
  try { const [products] = await pool.execute('SELECT * FROM products ORDER BY brand, model'); res.json({ products }); }
  catch (error) { next(error); }
});

app.post('/api/products', authenticate, allow('Product Admin', 'Super Admin'), async (req, res, next) => {
  try {
    const { productRef, brand, model, details = {} } = req.body;
    if (!productRef || !brand || !model) throw httpError(400, 'Product reference, brand and model are required.');
    const [result] = await pool.execute('INSERT INTO products (product_ref, brand, model, details_json) VALUES (?, ?, ?, ?)', [productRef, brand, model, JSON.stringify(details)]);
    await pool.execute('INSERT INTO audit_records (actor_user_id, actor_role, action, entity_type, entity_ref, details_json, ip_address) VALUES (?, ?, \'PRODUCT_CREATED\', \'product\', ?, ?, ?)', [req.auth.sub, req.auth.role, productRef, JSON.stringify(details), req.ip]);
    res.status(201).json({ id: result.insertId, productRef, brand, model });
  } catch (error) { next(error); }
});

app.get('/api/applications', authenticate, allow('Super Admin', 'Sales Agent', 'Customer', 'Credit/Risk Officer', 'Approver', 'Senior Approver', 'Auditor', 'Compliance Officer'), async (req, res, next) => {
  try {
    let sql = 'SELECT a.*, c.customer_ref, c.name AS customer_name, p.product_ref FROM applications a JOIN customers c ON c.id = a.customer_id JOIN products p ON p.id = a.product_id';
    const args = [];
    if (req.auth.role === 'Customer') { sql += ' WHERE a.customer_id = ?'; args.push(req.auth.customerId); }
    const [applications] = await pool.execute(`${sql} ORDER BY a.created_at DESC`, args);
    res.json({ applications });
  } catch (error) { next(error); }
});

app.post('/api/applications', authenticate, allow('Customer', 'Sales Agent'), async (req, res, next) => {
  try {
    const { applicationRef, customerId, productId, payload = {} } = req.body;
    const actualCustomer = req.auth.role === 'Customer' ? req.auth.customerId : customerId;
    if (!applicationRef || !actualCustomer || !productId) throw httpError(400, 'Application reference, customer and product are required.');
    const termsSnapshot = payload.termsSnapshot || payload;
    const [result] = await pool.execute('INSERT INTO applications (application_ref, customer_id, product_id, created_by, status, payload_json, terms_snapshot_json) VALUES (?, ?, ?, ?, \'Draft\', ?, ?)', [applicationRef, actualCustomer, productId, req.auth.sub, JSON.stringify(payload), JSON.stringify(termsSnapshot)]);
    await pool.execute('INSERT INTO audit_records (actor_user_id, actor_role, action, entity_type, entity_ref, details_json, ip_address) VALUES (?, ?, \'APPLICATION_CREATED\', \'application\', ?, ?, ?)', [req.auth.sub, req.auth.role, applicationRef, JSON.stringify({ customerId: actualCustomer, productId }), req.ip]);
    res.status(201).json({ id: result.insertId, applicationRef, status: 'Draft' });
  } catch (error) { next(error); }
});

app.patch('/api/applications/:id/submit', authenticate, allow('Customer', 'Sales Agent'), async (req, res, next) => {
  try {
    const result = await withTransaction(async connection => {
      const [rows] = await connection.execute('SELECT * FROM applications WHERE id = ? FOR UPDATE', [req.params.id]);
      const application = rows[0];
      if (!application) throw httpError(404, 'Application not found.');
      if (req.auth.role === 'Customer' && String(application.customer_id) !== String(req.auth.customerId)) throw httpError(403, 'This application belongs to another customer.');
      if (application.status !== 'Draft') throw httpError(409, 'Only draft applications can be submitted.');
      await connection.execute('UPDATE applications SET status = \'Submitted\' WHERE id = ?', [application.id]);
      await audit(connection, req.auth, 'APPLICATION_SUBMITTED', 'application', application.application_ref, null, req);
      return { applicationRef: application.application_ref, status: 'Submitted' };
    });
    res.json(result);
  } catch (error) { next(error); }
});

app.patch('/api/applications/:id/decision', authenticate, allow('Approver', 'Senior Approver', 'Super Admin'), async (req, res, next) => {
  try {
    const status = req.body.status;
    if (!['Approved', 'Rejected', 'On Hold'].includes(status)) throw httpError(400, 'Decision status is invalid.');
    const result = await withTransaction(async connection => {
      const [rows] = await connection.execute('SELECT * FROM applications WHERE id = ? FOR UPDATE', [req.params.id]);
      const record = rows[0];
      if (!record) throw httpError(404, 'Application not found.');
      if (String(record.created_by) === String(req.auth.sub)) throw httpError(403, 'The application creator cannot decide their own application.');
      if (record.status !== 'Submitted' && record.status !== 'Under Review') throw httpError(409, 'Application is not waiting for a decision.');
      await connection.execute('UPDATE applications SET status = ?, decision_by = ?, decision_note = ? WHERE id = ?', [status, req.auth.sub, req.body.note || '', record.id]);
      await audit(connection, req.auth, 'APPLICATION_DECIDED', 'application', record.application_ref, { status, note: req.body.note || '' }, req);
      return { id: record.id, status };
    });
    res.json(result);
  } catch (error) { next(error); }
});

app.post('/api/applications/:id/originate', authenticate, allow('Super Admin', 'Finance Approver'), async (req, res, next) => {
  try {
    const { accountRef, assetId, totalAmount, depositAmount = 0, openedAt, repaymentPolicy = 'customer_credit', termsSnapshot, schedule } = req.body;
    const total = Number(totalAmount), deposit = Number(depositAmount);
    if (!accountRef || String(accountRef).length > 50 || !assetId || !Number.isSafeInteger(total) || total <= 0 || !Number.isSafeInteger(deposit) || deposit < 0 || deposit > total) throw httpError(400, 'Account reference, asset, total amount, and deposit in minor units are required.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(openedAt || '')) || !['customer_credit', 'advance_installments'].includes(repaymentPolicy)) throw httpError(400, 'Origination date or repayment policy is invalid.');
    if (!termsSnapshot || typeof termsSnapshot !== 'object' || Array.isArray(termsSnapshot) || !String(termsSnapshot.configurationVersion || '').trim() || !Array.isArray(schedule) || schedule.length < 1 || schedule.length > 60) throw httpError(400, 'Versioned accepted terms snapshot and installment schedule are required.');
    let scheduleSum = 0;
    let previousDate = '';
    for (let index = 0; index < schedule.length; index++) {
      const row = schedule[index];
      if (Number(row.installmentNo) !== index + 1 || !/^\d{4}-\d{2}-\d{2}$/.test(String(row.dueDate || '')) || row.dueDate < previousDate || !Number.isSafeInteger(Number(row.amount)) || Number(row.amount) <= 0) throw httpError(400, 'Schedule entries must have consecutive numbers, ascending dates, and positive minor-unit amounts.');
      previousDate = row.dueDate;
      scheduleSum += Number(row.amount);
      if (!Number.isSafeInteger(scheduleSum)) throw httpError(400, 'Installment schedule total is too large.');
    }
    if (scheduleSum !== total - deposit) throw httpError(400, 'Installment schedule total must exactly equal total amount less deposit.');
    if (Buffer.byteLength(JSON.stringify(termsSnapshot), 'utf8') > 64_000) throw httpError(400, 'Accepted terms snapshot is too large.');
    const result = await withTransaction(async connection => {
      const [rows] = await connection.execute('SELECT * FROM applications WHERE id = ? FOR UPDATE', [req.params.id]);
      const application = rows[0];
      if (!application || application.status !== 'Approved') throw httpError(409, 'Only an approved application can be originated.');
      const [existing] = await connection.execute('SELECT id FROM financing_accounts WHERE application_id = ?', [application.id]);
      if (existing.length) throw httpError(409, 'This application already has a financing account.');
      const [assets] = await connection.execute('SELECT * FROM assets WHERE id = ? FOR UPDATE', [assetId]);
      const asset = assets[0];
      if (!asset || String(asset.product_id) !== String(application.product_id) || asset.status !== 'In Stock') throw httpError(409, 'A matching in-stock device is required for this financing account.');
      const immutableSnapshot = { acceptedAt: new Date().toISOString(), acceptedBy: String(req.auth.sub), configurationVersion: String(termsSnapshot.configurationVersion).trim(), currency: 'KES', totalAmount: total, depositAmount: deposit, repaymentPolicy, terms: termsSnapshot, schedule: schedule.map(row => ({ installmentNo: Number(row.installmentNo), dueDate: row.dueDate, expectedAmount: Number(row.amount) })) };
      const [inserted] = await connection.execute('INSERT INTO financing_accounts (account_ref, application_id, customer_id, product_id, asset_id, currency, total_amount, deposit_amount, repayment_policy, opened_at, status, origination_snapshot_json) VALUES (?, ?, ?, ?, ?, \'KES\', ?, ?, ?, ?, \'Pending Handover\', ?)', [accountRef, application.id, application.customer_id, application.product_id, asset.id, total, deposit, repaymentPolicy, openedAt, JSON.stringify(immutableSnapshot)]);
      await connection.execute('UPDATE assets SET status = \'Reserved\' WHERE id = ?', [asset.id]);
      for (const row of schedule) await connection.execute('INSERT INTO schedules (account_id, installment_no, due_date, expected_amount) VALUES (?, ?, ?, ?)', [inserted.insertId, Number(row.installmentNo), row.dueDate, Number(row.amount)]);
      const snapshotHash = crypto.createHash('sha256').update(JSON.stringify(immutableSnapshot)).digest('hex');
      await audit(connection, req.auth, 'ACCOUNT_ORIGINATED', 'account', accountRef, { applicationRef: application.application_ref, assetRef: asset.asset_ref, configurationVersion: immutableSnapshot.configurationVersion, snapshotSha256: snapshotHash }, req);
      return { id: inserted.insertId, accountRef, assetRef: asset.asset_ref, status: 'Pending Handover', scheduleCount: schedule.length };
    });
    res.status(201).json(result);
  } catch (error) { next(error); }
});

app.post('/api/accounts/:id/handover', authenticate, allow('Super Admin', 'Product Admin', 'Inventory Officer'), async (req, res, next) => {
  try {
    const recipientName = String(req.body.recipientName || '').trim();
    const scannedImei = String(req.body.imei || '').trim();
    const acknowledgement = req.body.acknowledgement;
    if (!recipientName || recipientName.length > 160 || !scannedImei || acknowledgement !== true) throw httpError(400, 'Recipient name, scanned IMEI, and customer handover acknowledgement are required.');
    const result = await withTransaction(async connection => {
      const [rows] = await connection.execute('SELECT a.*, x.imei, x.status AS asset_status FROM financing_accounts a JOIN assets x ON x.id = a.asset_id WHERE a.id = ? FOR UPDATE', [req.params.id]);
      const account = rows[0];
      if (!account) throw httpError(404, 'Financing account or linked device was not found.');
      if (account.status !== 'Pending Handover' || account.asset_status !== 'Reserved') throw httpError(409, 'Only a reserved device on an account awaiting handover can be handed over.');
      if (scannedImei !== account.imei) throw httpError(409, 'Scanned IMEI does not match the reserved device.');
      const [prior] = await connection.execute('SELECT id FROM account_handovers WHERE account_id = ? OR asset_id = ?', [account.id, account.asset_id]);
      if (prior.length) throw httpError(409, 'A handover record already exists for this account or device.');
      await connection.execute('INSERT INTO account_handovers (account_id, asset_id, verified_imei, recipient_name, acknowledgement_json, handed_over_by) VALUES (?, ?, ?, ?, ?, ?)', [account.id, account.asset_id, scannedImei, recipientName, JSON.stringify({ ...((req.body.details && typeof req.body.details === 'object' && !Array.isArray(req.body.details)) ? req.body.details : {}), customerAcknowledged: true }), req.auth.sub]);
      await connection.execute('UPDATE assets SET status = \'Assigned\' WHERE id = ?', [account.asset_id]);
      await connection.execute('UPDATE financing_accounts SET status = \'Active\' WHERE id = ?', [account.id]);
      await audit(connection, req.auth, 'DEVICE_HANDED_OVER', 'account', account.account_ref, { assetId: String(account.asset_id), imei: scannedImei }, req);
      return { accountRef: account.account_ref, status: 'Active', imei: scannedImei };
    });
    res.json(result);
  } catch (error) { next(error); }
});

app.get('/api/accounts', authenticate, allow('Super Admin', 'Customer', 'Credit/Risk Officer', 'Approver', 'Senior Approver', 'Finance Officer', 'Finance Approver', 'Collections Officer', 'Auditor', 'Compliance Officer'), async (req, res, next) => {
  try {
    const params = [];
    let sql = 'SELECT a.*, c.customer_ref, c.name AS customer_name, x.asset_ref, x.imei, h.handed_over_at FROM financing_accounts a JOIN customers c ON c.id = a.customer_id LEFT JOIN assets x ON x.id = a.asset_id LEFT JOIN account_handovers h ON h.account_id = a.id';
    if (req.auth.role === 'Customer') { sql += ' WHERE a.customer_id = ?'; params.push(req.auth.customerId); }
    const [accounts] = await pool.execute(`${sql} ORDER BY a.created_at DESC`, params);
    res.json({ accounts });
  } catch (error) { next(error); }
});

app.get('/api/accounts/:id/handover', authenticate, allow('Super Admin', 'Customer', 'Product Admin', 'Inventory Officer', 'Auditor', 'Compliance Officer'), async (req, res, next) => {
  try {
    const account = await getAccount(pool, req.params.id, req.auth);
    const [rows] = await pool.execute('SELECT h.*, x.asset_ref, x.imei FROM account_handovers h JOIN assets x ON x.id = h.asset_id WHERE h.account_id = ?', [account.id]);
    res.json({ accountRef: account.account_ref, handover: rows[0] || null });
  } catch (error) { next(error); }
});

app.get('/api/accounts/:id/schedule', authenticate, allow('Super Admin', 'Customer', 'Credit/Risk Officer', 'Approver', 'Senior Approver', 'Finance Officer', 'Finance Approver', 'Collections Officer', 'Auditor', 'Compliance Officer'), async (req, res, next) => {
  try {
    const account = await getAccount(pool, req.params.id, req.auth);
    const [schedule] = await pool.execute('SELECT * FROM schedules WHERE account_id = ? ORDER BY installment_no', [account.id]);
    const [credit] = await pool.execute('SELECT COALESCE(SUM(credit_amount), 0) AS credit FROM ledger_transactions WHERE account_id = ?', [account.id]);
    res.json({ accountRef: account.account_ref, schedule, credit: Number(credit[0].credit || 0) });
  } catch (error) { next(error); }
});

app.get('/api/assets', authenticate, allow('Super Admin', 'Product Admin', 'Inventory Officer', 'Auditor', 'Compliance Officer'), async (_req, res, next) => {
  try { const [assets] = await pool.execute('SELECT * FROM assets ORDER BY id DESC'); res.json({ assets }); }
  catch (error) { next(error); }
});

app.get('/api/transactions', authenticate, allow('Super Admin', 'Customer', 'Finance Officer', 'Finance Approver', 'Collections Officer', 'Auditor', 'Compliance Officer'), async (req, res, next) => {
  try {
    const params = [];
    let sql = 'SELECT p.*, a.account_ref, c.customer_ref, c.name AS customer_name FROM payment_transactions p JOIN financing_accounts a ON a.id = p.account_id JOIN customers c ON c.id = p.customer_id';
    if (req.auth.role === 'Customer') { sql += ' WHERE p.customer_id = ?'; params.push(req.auth.customerId); }
    const [transactions] = await pool.execute(`${sql} ORDER BY p.created_at DESC`, params);
    res.json({ transactions });
  } catch (error) { next(error); }
});

app.post('/api/payments/initiate', authenticate, allow('Customer', 'Sales Agent', 'Collections Officer', 'Finance Officer'), async (req, res, next) => {
  try {
    const { accountId, purpose, scheduleId = null } = req.body;
    if (!['DEPOSIT', 'INSTALLMENT', 'SETTLEMENT'].includes(purpose)) throw httpError(400, 'Payment purpose is invalid.');
    const account = await getAccount(pool, accountId, req.auth);
    assertAccountHandover(account);
    const amount = cents(req.body.amount);
    const [customers] = await pool.execute('SELECT phone FROM customers WHERE id = ?', [account.customer_id]);
    const phone = normalizePhone(req.body.phone || customers[0]?.phone);
    if (!phone) throw httpError(400, 'Customer phone number is invalid.');
    const idemKey = String(req.get('idempotency-key') || crypto.randomUUID());
    if (idemKey.length > 150) throw httpError(400, 'Idempotency key is too long.');
    const [existing] = await pool.execute('SELECT payment_ref, status, checkout_request_id FROM payment_transactions WHERE idempotency_key = ? LIMIT 1', [idemKey]);
    if (existing[0]) return res.status(200).json({ paymentRef: existing[0].payment_ref, status: existing[0].status, checkoutRequestId: existing[0].checkout_request_id, idempotentReplay: true });
    const paymentRef = `PAY-${crypto.randomUUID()}`;
    const [inserted] = await pool.execute('INSERT INTO payment_transactions (payment_ref, idempotency_key, account_id, customer_id, schedule_id, channel, purpose, amount, status, received_phone) VALUES (?, ?, ?, ?, ?, \'STK\', ?, ?, \'Pending\', ?)', [paymentRef, idemKey, account.id, account.customer_id, scheduleId, purpose, amount, phone]);
    try {
      const provider = await initiateMpesa({ phone, amount, reference: account.account_ref, description: purpose });
      await pool.execute('UPDATE payment_transactions SET checkout_request_id = ? WHERE id = ?', [provider.CheckoutRequestID, inserted.insertId]);
      res.status(202).json({ paymentRef, status: 'Pending', checkoutRequestId: provider.CheckoutRequestID, message: provider.CustomerMessage || 'Payment prompt sent; awaiting provider confirmation.' });
    } catch (error) {
      await pool.execute('UPDATE payment_transactions SET status = \'Initiation Failed\' WHERE id = ?', [inserted.insertId]);
      throw error;
    }
  } catch (error) { next(error); }
});

app.post('/api/payments/:id/reversal-requests', authenticate, allow('Super Admin', 'Finance Officer'), async (req, res, next) => {
  try {
    const reason = String(req.body.reason || '').trim();
    if (reason.length < 8 || reason.length > 500) throw httpError(400, 'Provide a reversal reason between 8 and 500 characters.');
    const result = await withTransaction(async connection => {
      const [payments] = await connection.execute('SELECT * FROM payment_transactions WHERE id = ? FOR UPDATE', [req.params.id]);
      const payment = payments[0];
      if (!payment || payment.status !== 'Success' || !payment.provider_transaction_id) throw httpError(409, 'Only successfully posted provider payments can be reversed.');
      const [prior] = await connection.execute('SELECT id FROM financial_adjustments WHERE original_payment_id = ? AND adjustment_type = \'REVERSAL\' AND status IN (\'Pending\',\'Posted\')', [payment.id]);
      if (prior.length) throw httpError(409, 'A reversal request already exists for this payment.');
      const adjustmentRef = `ADJ-${crypto.randomUUID()}`;
      const [inserted] = await connection.execute('INSERT INTO financial_adjustments (adjustment_ref, account_id, original_payment_id, adjustment_type, amount, reason, requested_by) VALUES (?, ?, ?, \'REVERSAL\', ?, ?, ?)', [adjustmentRef, payment.account_id, payment.id, payment.amount, reason, req.auth.sub]);
      await audit(connection, req.auth, 'PAYMENT_REVERSAL_REQUESTED', 'payment', payment.payment_ref, { adjustmentRef, reason }, req);
      return { id: inserted.insertId, adjustmentRef, status: 'Pending' };
    });
    res.status(202).json(result);
  } catch (error) { next(error); }
});

app.patch('/api/payment-reversals/:id/decision', authenticate, allow('Super Admin', 'Finance Approver'), async (req, res, next) => {
  try {
    if (!['Approve', 'Reject'].includes(req.body.decision)) throw httpError(400, 'Decision must be Approve or Reject.');
    const result = await withTransaction(async connection => {
      const [rows] = await connection.execute('SELECT * FROM financial_adjustments WHERE id = ? FOR UPDATE', [req.params.id]);
      const adjustment = rows[0];
      if (!adjustment || adjustment.status !== 'Pending') throw httpError(404, 'Pending reversal request not found.');
      if (String(adjustment.requested_by) === String(req.auth.sub)) throw httpError(403, 'The reversal requester cannot approve their own request.');
      if (req.body.decision === 'Reject') {
        await connection.execute('UPDATE financial_adjustments SET status = \'Rejected\', approved_by = ? WHERE id = ?', [req.auth.sub, adjustment.id]);
        await audit(connection, req.auth, 'PAYMENT_REVERSAL_REJECTED', 'adjustment', adjustment.adjustment_ref, null, req);
        return { adjustmentRef: adjustment.adjustment_ref, status: 'Rejected' };
      }
      const [payments] = await connection.execute('SELECT * FROM payment_transactions WHERE id = ? FOR UPDATE', [adjustment.original_payment_id]);
      const payment = payments[0];
      if (!payment || payment.status !== 'Success') throw httpError(409, 'Original payment is no longer eligible for reversal.');
      const recorded = typeof payment.allocation_json === 'string' ? JSON.parse(payment.allocation_json || '{}') : (payment.allocation_json || {});
      for (const item of recorded.allocations || []) {
        if (item.target === 'deposit') continue;
        const [scheduleRows] = await connection.execute('SELECT * FROM schedules WHERE id = ? AND account_id = ? FOR UPDATE', [item.target, payment.account_id]);
        const schedule = scheduleRows[0];
        if (!schedule || Number(schedule.paid_amount) < Number(item.amount)) throw httpError(409, 'Schedule has changed; reversal needs manual reconciliation.');
        const paid = Number(schedule.paid_amount) - Number(item.amount);
        await connection.execute('UPDATE schedules SET paid_amount = ?, status = ? WHERE id = ?', [paid, paid === 0 ? 'Scheduled' : 'Partial', schedule.id]);
      }
      const reverseAllocation = { reversesPaymentId: payment.id, allocations: (recorded.allocations || []).map(item => ({ ...item, amount: -Number(item.amount) })), credit: -Number(recorded.credit || 0) };
      await connection.execute('UPDATE financial_adjustments SET status = \'Posted\', approved_by = ? WHERE id = ?', [req.auth.sub, adjustment.id]);
      await connection.execute('UPDATE payment_transactions SET status = \'Reversed\' WHERE id = ? AND status = \'Success\'', [payment.id]);
      await connection.execute('INSERT INTO ledger_transactions (transaction_ref, account_id, adjustment_id, entry_type, amount, allocation_json, credit_amount) VALUES (?, ?, ?, \'REVERSAL\', ?, ?, ?)', [`LED-${crypto.randomUUID()}`, payment.account_id, adjustment.id, -Number(payment.amount), JSON.stringify(reverseAllocation.allocations), -Number(recorded.credit || 0)]);
      await connection.execute('INSERT INTO statements (account_id, customer_id, adjustment_id, receipt_ref, amount, allocations_json, credit_amount) VALUES (?, ?, ?, ?, ?, ?, ?)', [payment.account_id, payment.customer_id, adjustment.id, `REV-${adjustment.adjustment_ref}`, -Number(payment.amount), JSON.stringify(reverseAllocation), -Number(recorded.credit || 0)]);
      await audit(connection, req.auth, 'PAYMENT_REVERSED', 'payment', payment.payment_ref, { adjustmentRef: adjustment.adjustment_ref, providerTransactionId: payment.provider_transaction_id }, req);
      return { adjustmentRef: adjustment.adjustment_ref, paymentRef: payment.payment_ref, status: 'Posted' };
    });
    res.json(result);
  } catch (error) { next(error); }
});

async function processStkCallback(body, req) {
  const callback = body?.Body?.stkCallback || body;
  const checkoutId = callback.CheckoutRequestID;
  const items = callback.CallbackMetadata?.Item || [];
  const fields = Object.fromEntries(items.filter(item => item && item.Name).map(item => [item.Name, item.Value]));
  return withTransaction(async connection => {
    const key = `STK:${checkoutId}:${callback.ResultCode}:${fields.MpesaReceiptNumber || ''}`;
    await connection.execute('INSERT IGNORE INTO provider_events (provider, event_key, event_type, status, payload_json) VALUES (\'MPESA\', ?, \'STK_CALLBACK\', \'Received\', ?)', [key, JSON.stringify(body)]);
    const [rows] = await connection.execute('SELECT * FROM payment_transactions WHERE checkout_request_id = ? FOR UPDATE', [checkoutId]);
    const payment = rows[0];
    if (!payment) {
      await connection.execute('UPDATE provider_events SET status = \'Unmatched\' WHERE provider = \'MPESA\' AND event_key = ?', [key]);
      return { status: 'Unmatched', paymentRef: null };
    }
    if (Number(callback.ResultCode) !== 0) {
      await connection.execute('UPDATE payment_transactions SET status = \'Failed\', raw_callback = ? WHERE id = ?', [JSON.stringify(body), payment.id]);
      await connection.execute('UPDATE provider_events SET status = \'Failed\' WHERE provider = \'MPESA\' AND event_key = ?', [key]);
      return { status: 'Failed', paymentRef: payment.payment_ref };
    }
    if (!fields.MpesaReceiptNumber || fields.Amount == null) throw httpError(409, 'Provider receipt and amount are required.');
    const result = await allocatePayment(connection, payment, String(fields.MpesaReceiptNumber), Math.round(Number(fields.Amount) * 100), fields.PhoneNumber, body);
    const status = result.quarantined ? 'Quarantined' : result.duplicate ? 'Duplicate' : 'Success';
    await connection.execute('UPDATE provider_events SET status = ? WHERE provider = \'MPESA\' AND event_key = ?', [status, key]);
    return { ...result, status };
  });
}

app.post('/api/mpesa/callback', async (req, res, next) => {
  try {
    providerToken(req, 'MPESA_CALLBACK_TOKEN', 'x-mpesa-callback-token');
    const result = await processStkCallback(req.body, req);
    res.status(result.status === 'Unmatched' || result.quarantined ? 202 : 200).json({ ResultCode: 0, ResultDesc: result.reason || result.status, ...result });
  } catch (error) { next(error); }
});

app.post('/api/mpesa/c2b/validation', async (req, res, next) => {
  try {
    providerToken(req, 'MPESA_CALLBACK_TOKEN', 'x-mpesa-callback-token');
    const ref = String(req.body.BillRefNumber || '').trim();
    const [rows] = await pool.execute('SELECT id FROM financing_accounts WHERE account_ref = ? AND status = \'Active\'', [ref]);
    res.json({ ResultCode: rows.length ? 0 : 1, ResultDesc: rows.length ? 'Accepted' : 'Unknown or inactive financing account' });
  } catch (error) { next(error); }
});

app.post('/api/mpesa/c2b/confirmation', async (req, res, next) => {
  try {
    providerToken(req, 'MPESA_CALLBACK_TOKEN', 'x-mpesa-callback-token');
    const body = req.body;
    const result = await withTransaction(async connection => {
      const providerId = String(body.TransID || '').trim();
      if (!providerId) throw httpError(400, 'M-PESA transaction identifier is required.');
      const eventKey = `C2B:${providerId}`;
      await connection.execute('INSERT IGNORE INTO provider_events (provider, event_key, event_type, status, payload_json) VALUES (\'MPESA\', ?, \'C2B_CONFIRMATION\', \'Received\', ?)', [eventKey, JSON.stringify(body)]);
      const [accounts] = await connection.execute('SELECT * FROM financing_accounts WHERE account_ref = ? FOR UPDATE', [String(body.BillRefNumber || '').trim()]);
      const account = accounts[0];
      if (!account) {
        await connection.execute('UPDATE provider_events SET status = \'Unmatched\' WHERE provider = \'MPESA\' AND event_key = ?', [eventKey]);
        return { status: 'Unmatched' };
      }
      const amount = Math.round(Number(body.TransAmount) * 100);
      if (!Number.isSafeInteger(amount) || amount <= 0) throw httpError(400, 'Payment amount is invalid.');
      const [prior] = await connection.execute('SELECT id FROM payment_transactions WHERE provider_transaction_id = ? FOR UPDATE', [providerId]);
      if (prior.length) {
        await connection.execute('UPDATE provider_events SET status = \'Duplicate\' WHERE provider = \'MPESA\' AND event_key = ?', [eventKey]);
        return { status: 'Duplicate' };
      }
      const depositOutstanding = Math.max(0, Number(account.deposit_amount) - await sumAllocated(connection, account.id, 'deposit'));
      const purpose = depositOutstanding > 0 ? 'DEPOSIT' : 'INSTALLMENT';
      const paymentRef = `PAY-${crypto.randomUUID()}`;
      const idem = `C2B:${providerId}`;
      const [inserted] = await connection.execute('INSERT INTO payment_transactions (payment_ref, provider_transaction_id, idempotency_key, account_id, customer_id, channel, purpose, amount, status, received_phone, raw_callback) VALUES (?, ?, ?, ?, ?, \'Paybill\', ?, ?, \'Pending\', ?, ?)', [paymentRef, providerId, idem, account.id, account.customer_id, purpose, amount, normalizePhone(body.MSISDN) || body.MSISDN || null, JSON.stringify(body)]);
      const [payments] = await connection.execute('SELECT * FROM payment_transactions WHERE id = ?', [inserted.insertId]);
      const [customers] = await connection.execute('SELECT phone FROM customers WHERE id = ?', [account.customer_id]);
      const result = await allocatePayment(connection, payments[0], providerId, amount, body.MSISDN || customers[0]?.phone, body);
      const status = result.quarantined ? 'Quarantined' : result.duplicate ? 'Duplicate' : 'Success';
      await connection.execute('UPDATE provider_events SET status = ? WHERE provider = \'MPESA\' AND event_key = ?', [status, eventKey]);
      return { ...result, status };
    });
    res.status(result.status === 'Unmatched' ? 202 : 200).json({ ResultCode: 0, ResultDesc: result.status, ...result });
  } catch (error) { next(error); }
});

app.get('/api/portal/summary', authenticate, allow('Customer'), async (req, res, next) => {
  try {
    const [accounts] = await pool.execute('SELECT * FROM financing_accounts WHERE customer_id = ? ORDER BY created_at DESC', [req.auth.customerId]);
    const result = [];
    for (const account of accounts) {
      const [schedule] = await pool.execute('SELECT * FROM schedules WHERE account_id = ? ORDER BY installment_no', [account.id]);
      const [payments] = await pool.execute('SELECT payment_ref, amount, status, confirmed_at, provider_transaction_id FROM payment_transactions WHERE account_id = ? ORDER BY created_at DESC LIMIT 30', [account.id]);
      const [credit] = await pool.execute('SELECT COALESCE(SUM(credit_amount), 0) AS amount FROM ledger_transactions WHERE account_id = ?', [account.id]);
      result.push({ account, schedule, payments, credit: Number(credit[0].amount || 0) });
    }
    res.json({ accounts: result });
  } catch (error) { next(error); }
});

app.post('/api/ussd/callback', async (req, res, next) => {
  try {
    providerToken(req, 'USSD_GATEWAY_TOKEN');
    const { sessionId, phoneNumber, text = '' } = req.body;
    const phone = normalizePhone(phoneNumber);
    if (!sessionId || !phone) throw httpError(400, 'USSD session and valid mobile number are required.');
    const [customers] = await pool.execute('SELECT id, name FROM customers WHERE phone = ?', [phone]);
    const customer = customers[0];
    const parts = String(text).split('*').filter(Boolean);
    let response;
    if (!parts.length) response = 'CON Spectrum Credit\n1. My account\n2. Payment status';
    else if (!customer) response = 'END No customer account matches this phone number.';
    else if (parts[0] === '1') {
      const [accounts] = await pool.execute('SELECT account_ref, total_amount, status FROM financing_accounts WHERE customer_id = ? ORDER BY created_at DESC LIMIT 1', [customer.id]);
      if (!accounts[0]) response = 'END No financing account was found.';
      else {
        const [credit] = await pool.execute('SELECT COALESCE(SUM(credit_amount),0) amount FROM ledger_transactions l JOIN financing_accounts a ON a.id=l.account_id WHERE a.customer_id=?', [customer.id]);
        response = `END ${accounts[0].account_ref}\nStatus: ${accounts[0].status}\nCustomer credit: KES ${(Number(credit[0].amount || 0) / 100).toFixed(2)}`;
      }
    } else if (parts[0] === '2') {
      const [payments] = await pool.execute('SELECT payment_ref, status FROM payment_transactions WHERE customer_id = ? ORDER BY created_at DESC LIMIT 1', [customer.id]);
      response = payments[0] ? `END ${payments[0].payment_ref}: ${payments[0].status}` : 'END No payments found.';
    } else response = 'END Invalid option.';
    await pool.execute('INSERT INTO ussd_sessions (session_id, phone, customer_id, menu_state, session_data, expires_at) VALUES (?, ?, ?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 10 MINUTE)) ON DUPLICATE KEY UPDATE phone=VALUES(phone), customer_id=VALUES(customer_id), menu_state=VALUES(menu_state), session_data=VALUES(session_data), expires_at=VALUES(expires_at)', [sessionId, phone, customer?.id || null, parts[0] || 'HOME', JSON.stringify({ text })]);
    res.type('text/plain').send(response);
  } catch (error) { next(error); }
});

app.post('/api/identity/verify', authenticate, allow('Sales Agent', 'Credit/Risk Officer', 'Super Admin'), async (req, res, next) => {
  try {
    const { customerId, nationalId, phone } = req.body;
    const endpoint = process.env.KYC_PROVIDER_URL;
    const token = process.env.KYC_PROVIDER_TOKEN;
    if (!endpoint || !token) throw httpError(503, 'Approved identity provider is not configured. The customer remains pending verification.');
    const [customers] = await pool.execute('SELECT id FROM customers WHERE id = ?', [customerId]);
    if (!customers[0]) throw httpError(404, 'Customer not found.');
    const response = await fetch(endpoint, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ nationalId, phone }) });
    const result = await response.json();
    const status = response.ok && result.verified ? 'Verified' : response.ok ? 'Review' : 'Provider Error';
    await pool.execute('INSERT INTO identity_checks (customer_id, provider_ref, status, result_json) VALUES (?, ?, ?, ?)', [customerId, result.reference || null, status, JSON.stringify(result)]);
    res.status(response.ok ? 200 : 502).json({ status, result });
  } catch (error) { next(error); }
});

app.post('/api/identity/callback', async (req, res, next) => {
  try {
    providerToken(req, 'KYC_PROVIDER_CALLBACK_TOKEN');
    const { reference, status, result = {} } = req.body;
    if (!reference || !['Verified', 'Review', 'Rejected', 'Provider Error'].includes(status)) throw httpError(400, 'Identity callback reference or result status is invalid.');
    const [updated] = await pool.execute('UPDATE identity_checks SET status = ?, result_json = ? WHERE provider_ref = ?', [status, JSON.stringify(result), reference]);
    if (!updated.affectedRows) throw httpError(404, 'Identity check reference was not found.');
    res.json({ accepted: true, status });
  } catch (error) { next(error); }
});

app.post('/api/assets/:id/control-requests', authenticate, allow('Super Admin', 'Product Admin', 'Collections Officer'), async (req, res, next) => {
  try {
    const action = req.body.action;
    if (!['RESTRICT', 'UNLOCK'].includes(action) || !String(req.body.reason || '').trim()) throw httpError(400, 'Action and reason are required.');
    const requestRef = `DCR-${crypto.randomUUID()}`;
    const [result] = await pool.execute('INSERT INTO device_control_requests (request_ref, asset_id, action, reason, requested_by) VALUES (?, ?, ?, ?, ?)', [requestRef, req.params.id, action, req.body.reason.trim(), req.auth.sub]);
    await pool.execute('INSERT INTO audit_records (actor_user_id, actor_role, action, entity_type, entity_ref, details_json, ip_address) VALUES (?, ?, \'DEVICE_CONTROL_REQUESTED\', \'asset\', ?, ?, ?)', [req.auth.sub, req.auth.role, req.params.id, JSON.stringify({ requestRef, action }), req.ip]);
    res.status(202).json({ id: result.insertId, requestRef, status: 'Pending approval', action });
  } catch (error) { next(error); }
});

app.patch('/api/device-control-requests/:id/decision', authenticate, allow('Super Admin', 'Senior Approver'), async (req, res, next) => {
  try {
    const approved = req.body.decision === 'Approve';
    const result = await withTransaction(async connection => {
      const [rows] = await connection.execute('SELECT * FROM device_control_requests WHERE id = ? FOR UPDATE', [req.params.id]);
      const request = rows[0];
      if (!request || request.status !== 'Pending approval') throw httpError(404, 'Pending device request not found.');
      if (String(request.requested_by) === String(req.auth.sub)) throw httpError(403, 'A request maker cannot approve their own device command.');
      let status = approved ? 'Approved' : 'Rejected';
      let providerResponse = null;
      if (approved) {
        const endpoint = process.env.DEVICE_PROVIDER_URL;
        const token = process.env.DEVICE_PROVIDER_TOKEN;
        if (!endpoint || !token) throw httpError(503, 'Approved device management provider is not configured. Request remains pending.');
        const response = await fetch(endpoint, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ requestRef: request.request_ref, assetId: request.asset_id, action: request.action }) });
        providerResponse = await response.json();
        status = response.ok ? 'Sent' : 'Provider Error';
      }
      await connection.execute('UPDATE device_control_requests SET approved_by = ?, status = ?, response_json = ? WHERE id = ?', [req.auth.sub, status, providerResponse ? JSON.stringify(providerResponse) : null, request.id]);
      await audit(connection, req.auth, 'DEVICE_CONTROL_DECIDED', 'device request', request.request_ref, { status, providerResponse }, req);
      return { requestRef: request.request_ref, status, providerResponse };
    });
    res.json(result);
  } catch (error) { next(error); }
});

app.post('/api/device-control/callback', async (req, res, next) => {
  try {
    providerToken(req, 'DEVICE_PROVIDER_CALLBACK_TOKEN');
    const { requestRef, status, providerRef, response = {} } = req.body;
    if (!requestRef || !providerRef || !['Completed', 'Failed', 'Rejected'].includes(status)) throw httpError(400, 'Device provider callback reference or result is invalid.');
    const result = await withTransaction(async connection => {
      const [rows] = await connection.execute('SELECT * FROM device_control_requests WHERE request_ref = ? FOR UPDATE', [requestRef]);
      const control = rows[0];
      if (!control) throw httpError(404, 'Device control request was not found.');
      if (!['Sent', 'Completed', 'Failed', 'Rejected'].includes(control.status)) throw httpError(409, 'Device request has not been sent to the provider.');
      if (['Completed', 'Failed', 'Rejected'].includes(control.status)) {
        if (control.status !== status || control.provider_ref !== providerRef) throw httpError(409, 'Device request already has a different provider result.');
        return { duplicate: true };
      }
      await connection.execute('UPDATE device_control_requests SET status = ?, provider_ref = ?, response_json = ? WHERE id = ?', [status, providerRef || null, JSON.stringify(response), control.id]);
      if (status === 'Completed') await connection.execute('UPDATE assets SET restriction_status = ? WHERE id = ?', [control.action === 'RESTRICT' ? 'Restricted' : 'Unlocked', control.asset_id]);
      await connection.execute('INSERT INTO audit_records (actor_role, action, entity_type, entity_ref, details_json) VALUES (\'Device Provider\', \'DEVICE_CONTROL_RESULT\', \'device request\', ?, ?)', [requestRef, JSON.stringify({ status, providerRef })]);
      return { duplicate: false };
    });
    res.json({ accepted: true, status, idempotentReplay: result.duplicate });
  } catch (error) { next(error); }
});

app.post('/api/notifications', authenticate, allow('Super Admin', 'Sales Agent', 'Finance Officer', 'Collections Officer'), async (req, res, next) => {
  try {
    const channel = req.body.channel;
    const destination = String(req.body.destination || '').trim();
    const template = String(req.body.template || '').trim();
    if (!['SMS', 'EMAIL'].includes(channel) || !destination || !template) throw httpError(400, 'Channel, destination and notification template are required.');
    const [inserted] = await pool.execute('INSERT INTO notification_deliveries (customer_id, channel, destination, template, status) VALUES (?, ?, ?, ?, \'Queued\')', [req.body.customerId || null, channel, destination, template]);
    const endpoint = process.env.MESSAGING_PROVIDER_URL;
    const token = process.env.MESSAGING_PROVIDER_TOKEN;
    if (!endpoint || !token) return res.status(202).json({ id: inserted.insertId, status: 'Queued', message: 'Approved messaging provider is not configured; delivery is queued.' });
    const response = await fetch(endpoint, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ channel, destination, template, variables: req.body.variables || {} }) });
    const result = await response.json();
    await pool.execute('UPDATE notification_deliveries SET status = ?, provider_ref = ?, response_json = ?, sent_at = IF(?, UTC_TIMESTAMP(), NULL) WHERE id = ?', [response.ok ? 'Sent' : 'Failed', result.id || null, JSON.stringify(result), response.ok, inserted.insertId]);
    res.status(response.ok ? 200 : 502).json({ id: inserted.insertId, status: response.ok ? 'Sent' : 'Failed', result });
  } catch (error) { next(error); }
});

app.post('/api/notifications/callback', async (req, res, next) => {
  try {
    providerToken(req, 'MESSAGING_CALLBACK_TOKEN');
    const { providerRef, status, response = {} } = req.body;
    if (!providerRef || !['Delivered', 'Failed', 'Sent'].includes(status)) throw httpError(400, 'Messaging delivery result is invalid.');
    const [updated] = await pool.execute('UPDATE notification_deliveries SET status = ?, response_json = ?, sent_at = IF(? = \'Delivered\', COALESCE(sent_at, UTC_TIMESTAMP()), sent_at) WHERE provider_ref = ?', [status, JSON.stringify(response), status, providerRef]);
    if (!updated.affectedRows) throw httpError(404, 'Notification provider reference was not found.');
    res.json({ accepted: true, status });
  } catch (error) { next(error); }
});

app.get('/api/audit', authenticate, allow('Super Admin', 'Auditor', 'Compliance Officer'), async (_req, res, next) => {
  try { const [records] = await pool.execute('SELECT * FROM audit_records ORDER BY created_at DESC LIMIT 500'); res.json({ records }); }
  catch (error) { next(error); }
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'API endpoint not found.' }));
app.use(express.static(FRONTEND_DIST, { index: 'index.html', fallthrough: true }));
app.get('*', (req, res) => {
  const entry = path.join(FRONTEND_DIST, 'index.html');
  if (fs.existsSync(entry)) return res.sendFile(entry);
  res.status(404).send('Build the React frontend before starting the application.');
});
app.use((error, _req, res, _next) => {
  const status = Number(error.status || 500);
  if (status >= 500) console.error(error);
  res.status(status).json({ error: status >= 500 && process.env.NODE_ENV === 'production' ? 'Internal server error.' : error.message });
});

async function bootstrapAdmin() {
  const email = process.env.BOOTSTRAP_ADMIN_EMAIL;
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
  if (!email || !password) return;
  const [countRows] = await pool.query('SELECT COUNT(*) AS count FROM users');
  if (Number(countRows[0].count) > 0) return;
  if (password.length < 16) throw new Error('BOOTSTRAP_ADMIN_PASSWORD must have at least 16 characters.');
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  await pool.execute('INSERT INTO users (email, password_hash, name, role) VALUES (?, ?, ?, \'Super Admin\')', [email.toLowerCase(), `scrypt$${salt}$${hash}`, 'System Administrator']);
  console.log(`Bootstrapped initial administrator ${email}. Remove BOOTSTRAP_ADMIN_PASSWORD after the first startup.`);
}

async function start() {
  if (!AUTH_SECRET || AUTH_SECRET.length < 32) throw new Error('Set AUTH_SECRET to a random secret of at least 32 characters.');
  if (process.env.NODE_ENV === 'production') {
    const key = Buffer.from(process.env.DATA_ENCRYPTION_KEY || '', 'base64');
    if (key.length !== 32) throw new Error('Set DATA_ENCRYPTION_KEY to a base64 encoded 32-byte key.');
    if (!String(process.env.CORS_ORIGIN || '').trim()) throw new Error('Set CORS_ORIGIN to the approved frontend origin(s).');
  }
  await pool.query('SELECT 1');
  await bootstrapAdmin();
  app.listen(PORT, process.env.HOST || '0.0.0.0', () => console.log(`Spectrum Credit Express API listening on ${PORT} (MySQL)`));
}

if (require.main === module) start().catch(error => { console.error('API startup failed:', error.message); process.exit(1); });

module.exports = { app, start };
