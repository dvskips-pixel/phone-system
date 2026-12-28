CREATE TABLE IF NOT EXISTS users (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(190) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  name VARCHAR(160) NOT NULL,
  role VARCHAR(60) NOT NULL,
  customer_id BIGINT UNSIGNED NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  mfa_secret_ciphertext TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS app_state (
  id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
  state_json LONGTEXT NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS customers (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  customer_ref VARCHAR(40) NOT NULL UNIQUE,
  name VARCHAR(160) NOT NULL,
  national_id VARCHAR(40) NOT NULL UNIQUE,
  phone VARCHAR(24) NOT NULL,
  email VARCHAR(190) NULL,
  dob DATE NULL,
  profile_json JSON NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS products (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  product_ref VARCHAR(50) NOT NULL UNIQUE,
  brand VARCHAR(100) NOT NULL,
  model VARCHAR(120) NOT NULL,
  details_json JSON NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'Active',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS applications (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  application_ref VARCHAR(50) NOT NULL UNIQUE,
  customer_id BIGINT UNSIGNED NOT NULL,
  product_id BIGINT UNSIGNED NOT NULL,
  created_by BIGINT UNSIGNED NOT NULL,
  status VARCHAR(40) NOT NULL DEFAULT 'Draft',
  decision_by BIGINT UNSIGNED NULL,
  decision_note TEXT NULL,
  payload_json JSON NOT NULL,
  terms_snapshot_json JSON NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_app_customer FOREIGN KEY (customer_id) REFERENCES customers(id),
  CONSTRAINT fk_app_product FOREIGN KEY (product_id) REFERENCES products(id),
  CONSTRAINT fk_app_creator FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT fk_app_decider FOREIGN KEY (decision_by) REFERENCES users(id),
  INDEX idx_app_status_created (status, created_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS financing_accounts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  account_ref VARCHAR(50) NOT NULL UNIQUE,
  application_id BIGINT UNSIGNED NOT NULL UNIQUE,
  customer_id BIGINT UNSIGNED NOT NULL,
  product_id BIGINT UNSIGNED NOT NULL,
  asset_id BIGINT UNSIGNED NULL,
  currency CHAR(3) NOT NULL DEFAULT 'KES',
  total_amount BIGINT NOT NULL,
  deposit_amount BIGINT NOT NULL DEFAULT 0,
  origination_snapshot_json JSON NOT NULL,
  status VARCHAR(40) NOT NULL DEFAULT 'Pending Handover',
  repayment_policy VARCHAR(32) NOT NULL DEFAULT 'customer_credit',
  opened_at DATE NOT NULL,
  closed_at DATE NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_account_app FOREIGN KEY (application_id) REFERENCES applications(id),
  CONSTRAINT fk_account_customer FOREIGN KEY (customer_id) REFERENCES customers(id),
  CONSTRAINT fk_account_product FOREIGN KEY (product_id) REFERENCES products(id),
  UNIQUE KEY uq_financing_asset (asset_id),
  INDEX idx_account_customer_status (customer_id, status)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS schedules (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  account_id BIGINT UNSIGNED NOT NULL,
  installment_no INT NOT NULL,
  due_date DATE NOT NULL,
  expected_amount BIGINT NOT NULL,
  paid_amount BIGINT NOT NULL DEFAULT 0,
  status VARCHAR(24) NOT NULL DEFAULT 'Scheduled',
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_schedule_account FOREIGN KEY (account_id) REFERENCES financing_accounts(id),
  UNIQUE KEY uq_account_installment (account_id, installment_no),
  INDEX idx_schedule_due_status (due_date, status)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS assets (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  asset_ref VARCHAR(60) NOT NULL UNIQUE,
  product_id BIGINT UNSIGNED NOT NULL,
  imei VARCHAR(20) NOT NULL UNIQUE,
  serial_no VARCHAR(100) NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'In Stock',
  restriction_status VARCHAR(32) NOT NULL DEFAULT 'Unlocked',
  details_json JSON NOT NULL,
  CONSTRAINT fk_asset_product FOREIGN KEY (product_id) REFERENCES products(id),
  INDEX idx_asset_status (status)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS account_handovers (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  account_id BIGINT UNSIGNED NOT NULL UNIQUE,
  asset_id BIGINT UNSIGNED NOT NULL UNIQUE,
  verified_imei VARCHAR(20) NOT NULL,
  recipient_name VARCHAR(160) NOT NULL,
  acknowledgement_json JSON NOT NULL,
  handed_over_by BIGINT UNSIGNED NOT NULL,
  handed_over_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_handover_account FOREIGN KEY (account_id) REFERENCES financing_accounts(id),
  CONSTRAINT fk_handover_asset FOREIGN KEY (asset_id) REFERENCES assets(id),
  CONSTRAINT fk_handover_user FOREIGN KEY (handed_over_by) REFERENCES users(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS payment_transactions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  payment_ref VARCHAR(64) NOT NULL UNIQUE,
  provider_transaction_id VARCHAR(100) NULL UNIQUE,
  idempotency_key VARCHAR(150) NOT NULL UNIQUE,
  checkout_request_id VARCHAR(120) NULL UNIQUE,
  account_id BIGINT UNSIGNED NOT NULL,
  customer_id BIGINT UNSIGNED NOT NULL,
  schedule_id BIGINT UNSIGNED NULL,
  provider VARCHAR(30) NOT NULL DEFAULT 'MPESA',
  channel VARCHAR(30) NOT NULL,
  purpose VARCHAR(24) NOT NULL,
  amount BIGINT NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'KES',
  status VARCHAR(24) NOT NULL,
  received_phone VARCHAR(24) NULL,
  allocation_json JSON NULL,
  raw_callback JSON NULL,
  confirmed_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_payment_account FOREIGN KEY (account_id) REFERENCES financing_accounts(id),
  CONSTRAINT fk_payment_customer FOREIGN KEY (customer_id) REFERENCES customers(id),
  CONSTRAINT fk_payment_schedule FOREIGN KEY (schedule_id) REFERENCES schedules(id),
  INDEX idx_payment_account_date (account_id, created_at),
  INDEX idx_payment_customer_date (customer_id, created_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS ledger_transactions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  transaction_ref VARCHAR(64) NOT NULL UNIQUE,
  account_id BIGINT UNSIGNED NOT NULL,
  payment_id BIGINT UNSIGNED NULL,
  adjustment_id BIGINT UNSIGNED NULL UNIQUE,
  entry_type VARCHAR(32) NOT NULL,
  amount BIGINT NOT NULL,
  allocation_json JSON NOT NULL,
  credit_amount BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_ledger_account FOREIGN KEY (account_id) REFERENCES financing_accounts(id),
  CONSTRAINT fk_ledger_payment FOREIGN KEY (payment_id) REFERENCES payment_transactions(id),
  UNIQUE KEY uq_ledger_payment_type (payment_id, entry_type)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS statements (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  account_id BIGINT UNSIGNED NOT NULL,
  customer_id BIGINT UNSIGNED NOT NULL,
  payment_id BIGINT UNSIGNED NULL UNIQUE,
  adjustment_id BIGINT UNSIGNED NULL UNIQUE,
  receipt_ref VARCHAR(100) NOT NULL,
  amount BIGINT NOT NULL,
  allocations_json JSON NOT NULL,
  credit_amount BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_statement_account FOREIGN KEY (account_id) REFERENCES financing_accounts(id),
  CONSTRAINT fk_statement_customer FOREIGN KEY (customer_id) REFERENCES customers(id),
  CONSTRAINT fk_statement_payment FOREIGN KEY (payment_id) REFERENCES payment_transactions(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS audit_records (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  actor_user_id BIGINT UNSIGNED NULL,
  actor_role VARCHAR(60) NOT NULL,
  action VARCHAR(100) NOT NULL,
  entity_type VARCHAR(60) NOT NULL,
  entity_ref VARCHAR(80) NOT NULL,
  details_json JSON NULL,
  ip_address VARCHAR(48) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_audit_user FOREIGN KEY (actor_user_id) REFERENCES users(id),
  INDEX idx_audit_entity (entity_type, entity_ref, created_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS provider_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  provider VARCHAR(40) NOT NULL,
  event_key VARCHAR(150) NOT NULL,
  event_type VARCHAR(80) NOT NULL,
  status VARCHAR(32) NOT NULL,
  payload_json JSON NOT NULL,
  received_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_provider_event (provider, event_key)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS ussd_sessions (
  session_id VARCHAR(120) NOT NULL PRIMARY KEY,
  phone VARCHAR(24) NOT NULL,
  customer_id BIGINT UNSIGNED NULL,
  menu_state VARCHAR(40) NOT NULL,
  session_data JSON NOT NULL,
  expires_at DATETIME NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_ussd_customer FOREIGN KEY (customer_id) REFERENCES customers(id),
  INDEX idx_ussd_expiry (expires_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS identity_checks (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  customer_id BIGINT UNSIGNED NOT NULL,
  provider_ref VARCHAR(120) NULL,
  status VARCHAR(32) NOT NULL,
  result_json JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_identity_customer FOREIGN KEY (customer_id) REFERENCES customers(id),
  UNIQUE KEY uq_identity_provider_ref (provider_ref),
  INDEX idx_identity_customer_date (customer_id, created_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS device_control_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_ref VARCHAR(64) NOT NULL UNIQUE,
  asset_id BIGINT UNSIGNED NOT NULL,
  action VARCHAR(16) NOT NULL,
  reason TEXT NOT NULL,
  requested_by BIGINT UNSIGNED NOT NULL,
  approved_by BIGINT UNSIGNED NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'Pending approval',
  provider_ref VARCHAR(120) NULL,
  response_json JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_device_req_asset FOREIGN KEY (asset_id) REFERENCES assets(id),
  CONSTRAINT fk_device_req_maker FOREIGN KEY (requested_by) REFERENCES users(id),
  CONSTRAINT fk_device_req_checker FOREIGN KEY (approved_by) REFERENCES users(id),
  UNIQUE KEY uq_device_provider_ref (provider_ref)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS notification_deliveries (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  customer_id BIGINT UNSIGNED NULL,
  channel VARCHAR(16) NOT NULL,
  destination VARCHAR(190) NOT NULL,
  template VARCHAR(80) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'Queued',
  provider_ref VARCHAR(120) NULL,
  response_json JSON NULL,
  sent_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_notification_customer FOREIGN KEY (customer_id) REFERENCES customers(id),
  UNIQUE KEY uq_notification_provider_ref (provider_ref),
  INDEX idx_notification_status (status, created_at)
) ENGINE=InnoDB;

-- Posted financial records are immutable. Correct them by inserting linked reversal/adjustment rows.
CREATE TABLE IF NOT EXISTS financial_adjustments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  adjustment_ref VARCHAR(64) NOT NULL UNIQUE,
  account_id BIGINT UNSIGNED NOT NULL,
  original_payment_id BIGINT UNSIGNED NOT NULL,
  adjustment_type ENUM('REVERSAL','ADJUSTMENT') NOT NULL,
  amount BIGINT NOT NULL,
  reason VARCHAR(500) NOT NULL,
  requested_by BIGINT UNSIGNED NOT NULL,
  approved_by BIGINT UNSIGNED NULL,
  status ENUM('Pending','Posted','Rejected') NOT NULL DEFAULT 'Pending',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_adjustment_account FOREIGN KEY (account_id) REFERENCES financing_accounts(id),
  CONSTRAINT fk_adjustment_payment FOREIGN KEY (original_payment_id) REFERENCES payment_transactions(id),
  CONSTRAINT fk_adjustment_requester FOREIGN KEY (requested_by) REFERENCES users(id),
  CONSTRAINT fk_adjustment_approver FOREIGN KEY (approved_by) REFERENCES users(id)
) ENGINE=InnoDB;

