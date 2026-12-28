require('dotenv').config();
const mysql = require('mysql2/promise');
const fs = require('fs');

const sslCa = process.env.MYSQL_SSL_CA;
const production = process.env.NODE_ENV === 'production';
if (production && !sslCa) throw new Error('MYSQL_SSL_CA must point to the trusted database TLS CA in production.');

const pool = mysql.createPool({
  host: process.env.MYSQL_HOST || '127.0.0.1',
  port: Number(process.env.MYSQL_PORT || 3306),
  user: process.env.MYSQL_USER || 'spectrum_app',
  password: process.env.MYSQL_PASSWORD || '',
  database: process.env.MYSQL_DATABASE || 'spectrum_credit',
  waitForConnections: true,
  connectionLimit: Number(process.env.MYSQL_POOL_SIZE || 10),
  queueLimit: 0,
  supportBigNumbers: true,
  bigNumberStrings: false,
  dateStrings: true,
  timezone: 'Z'
  ,ssl: sslCa ? { ca: fs.readFileSync(sslCa, 'utf8'), rejectUnauthorized: true } : undefined
});

module.exports = { pool };
