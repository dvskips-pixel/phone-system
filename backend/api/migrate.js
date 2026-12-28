require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const crypto = require('crypto');

function encrypt(value) {
  const key = Buffer.from(process.env.DATA_ENCRYPTION_KEY || '', 'base64');
  if (key.length !== 32) throw new Error('DATA_ENCRYPTION_KEY must be a base64 encoded 32-byte key before migrating application data.');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const content = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return `enc:v1:${Buffer.concat([iv, cipher.getAuthTag(), content]).toString('base64')}`;
}

async function migrate() {
  const connection = await mysql.createConnection({
    host: process.env.MYSQL_HOST || '127.0.0.1',
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER || 'spectrum_app',
    password: process.env.MYSQL_PASSWORD || '',
    database: process.env.MYSQL_DATABASE || 'spectrum_credit',
    multipleStatements: true
  });
  try {
    const schema = fs.readFileSync(path.join(__dirname, '..', 'mysql', 'schema.sql'), 'utf8');
    await connection.query(schema);
    await connection.query('ALTER TABLE app_state MODIFY state_json LONGTEXT NOT NULL');
    const ensureColumn = async (table, column, definition) => {
      const [rows] = await connection.execute('SELECT COUNT(*) AS found FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?', [table, column]);
      if (!Number(rows[0].found)) await connection.query(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    };
    await ensureColumn('users', 'mfa_enabled', 'BOOLEAN NOT NULL DEFAULT FALSE');
    await ensureColumn('users', 'mfa_secret_ciphertext', 'TEXT NULL');
    await ensureColumn('applications', 'terms_snapshot_json', 'JSON NULL');
    await connection.query('UPDATE applications SET terms_snapshot_json = payload_json WHERE terms_snapshot_json IS NULL');
    await connection.query('ALTER TABLE applications MODIFY terms_snapshot_json JSON NOT NULL');
    await ensureColumn('financing_accounts', 'origination_snapshot_json', 'JSON NULL');
    await connection.query('UPDATE financing_accounts SET origination_snapshot_json = JSON_OBJECT(\'source\', \'legacy account\') WHERE origination_snapshot_json IS NULL');
    await connection.query('ALTER TABLE financing_accounts MODIFY origination_snapshot_json JSON NOT NULL');
    await connection.query("ALTER TABLE financing_accounts MODIFY status VARCHAR(40) NOT NULL DEFAULT 'Pending Handover'");
    const [assetIndex] = await connection.execute('SELECT COUNT(*) AS found FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = \'financing_accounts\' AND index_name = \'uq_financing_asset\'');
    if (!Number(assetIndex[0].found)) await connection.query('ALTER TABLE financing_accounts ADD UNIQUE KEY uq_financing_asset (asset_id)');
    await ensureColumn('statements', 'adjustment_id', 'BIGINT UNSIGNED NULL UNIQUE');
    await ensureColumn('ledger_transactions', 'adjustment_id', 'BIGINT UNSIGNED NULL UNIQUE');
    await connection.query('ALTER TABLE statements MODIFY payment_id BIGINT UNSIGNED NULL');
    const ensureForeignKey = async (table, constraint, column, parentTable) => {
      const [rows] = await connection.execute('SELECT COUNT(*) AS found FROM information_schema.table_constraints WHERE constraint_schema = DATABASE() AND table_name = ? AND constraint_name = ? AND constraint_type = \'FOREIGN KEY\'', [table, constraint]);
      if (!Number(rows[0].found)) await connection.query(`ALTER TABLE ${table} ADD CONSTRAINT ${constraint} FOREIGN KEY (${column}) REFERENCES ${parentTable}(id)`);
    };
    await ensureForeignKey('statements', 'fk_statement_adjustment', 'adjustment_id', 'financial_adjustments');
    await ensureForeignKey('ledger_transactions', 'fk_ledger_adjustment', 'adjustment_id', 'financial_adjustments');
    await ensureForeignKey('financing_accounts', 'fk_account_asset', 'asset_id', 'assets');
    const ensureUniqueIndex = async (table, indexName, column) => {
      const [rows] = await connection.execute('SELECT COUNT(*) AS found FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?', [table, indexName]);
      if (!Number(rows[0].found)) await connection.query(`ALTER TABLE ${table} ADD UNIQUE KEY ${indexName} (${column})`);
    };
    await ensureUniqueIndex('identity_checks', 'uq_identity_provider_ref', 'provider_ref');
    await ensureUniqueIndex('device_control_requests', 'uq_device_provider_ref', 'provider_ref');
    await ensureUniqueIndex('notification_deliveries', 'uq_notification_provider_ref', 'provider_ref');
    const [savedState] = await connection.execute('SELECT state_json FROM app_state WHERE id = 1');
    if (savedState[0] && !String(savedState[0].state_json).startsWith('enc:v1:')) {
      const raw = typeof savedState[0].state_json === 'string' ? savedState[0].state_json : JSON.stringify(savedState[0].state_json);
      await connection.execute('UPDATE app_state SET state_json = ? WHERE id = 1', [encrypt(raw)]);
    }
    const [triggers] = await connection.execute('SELECT trigger_name FROM information_schema.triggers WHERE trigger_schema = DATABASE()');
    const triggerNames = new Set(triggers.map(row => row.trigger_name));
    if (!triggerNames.has('prevent_payment_delete')) await connection.query("CREATE TRIGGER prevent_payment_delete BEFORE DELETE ON payment_transactions FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Payment records are append-only; use a reversal or adjustment.'");
    if (!triggerNames.has('prevent_ledger_delete')) await connection.query("CREATE TRIGGER prevent_ledger_delete BEFORE DELETE ON ledger_transactions FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Ledger records are append-only; use a reversal or adjustment.'");
    const seedPath = path.join(__dirname, '..', 'data', 'seed-state.json');
    if (fs.existsSync(seedPath)) {
      const seed = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
      await connection.execute('INSERT IGNORE INTO app_state (id, state_json) VALUES (1, ?)', [encrypt(JSON.stringify(seed))]);
    }
    console.log('MySQL schema is ready.');
  } finally {
    await connection.end();
  }
}

migrate().catch(error => {
  console.error('MySQL migration failed:', error.message);
  process.exitCode = 1;
});
