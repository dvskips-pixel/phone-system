#!/usr/bin/env node
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const templatePath = path.join(root, '.env.local.example');
const targetPath = path.join(root, '.env');

if (fs.existsSync(targetPath)) {
  console.error('backend/.env already exists; refusing to overwrite local configuration.');
  process.exit(1);
}

const values = {
  AUTH_SECRET: crypto.randomBytes(32).toString('base64'),
  DATA_ENCRYPTION_KEY: crypto.randomBytes(32).toString('base64'),
  MYSQL_PASSWORD: crypto.randomBytes(24).toString('base64url'),
  MYSQL_ROOT_PASSWORD: crypto.randomBytes(24).toString('base64url'),
  BOOTSTRAP_ADMIN_PASSWORD: crypto.randomBytes(32).toString('base64url')
};
const body = fs.readFileSync(templatePath, 'utf8').replace(/^([A-Z0-9_]+)=.*$/gm, (line, key) => (
  Object.prototype.hasOwnProperty.call(values, key) ? `${key}=${values[key]}` : line
));
fs.writeFileSync(targetPath, body, { mode: 0o600, flag: 'wx' });
fs.chmodSync(targetPath, 0o600);
console.log('Created private backend/.env with random local secrets.');
console.log('After MySQL starts, read BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD from backend/.env.');
