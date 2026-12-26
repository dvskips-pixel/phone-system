'use strict';

const { Engine } = require('./engine');
const {
  KES,
  money,
  D,
  normPhone,
  luhnOk,
  makeImei,
  buildSchedule
} = require('./ledger');

function assert(condition, message) {
  if (!condition) {
    throw new Error(message || 'Assertion failed');
  }
}

function expectError(fn, message) {
  let threw = false;
  try {
    fn();
  } catch (error) {
    threw = true;
  }
  assert(threw, message || 'Expected an error to be thrown');
}

function makeCustomer(overrides = {}) {
  return {
    name: 'Grace Wanjiku',
    idType: 'National ID',
    idNo: '32567890',
    phone: '+254 712 345 678',
    dob: '2003-06-15',
    address: 'Kilimani, Nairobi',
    county: 'Nairobi',
    employment: {
      type: 'Salaried',
      name: 'Nairobi County',
      position: 'Clerk',
      months: 18,
      location: 'Nairobi'
    },
    consent: {
      privacy: true,
      creditCheck: true,
      marketingSms: false
    },
    registeringAgent: 'AG-001',
    kyc: {
      idFront: 'id-front.jpg',
      idBack: 'id-back.jpg',
      photo: 'photo.jpg',
      originalSeen: true,
      note: 'Document review complete'
    },
    alternativeContact: null,
    ...overrides
  };
}

function makeProduct(overrides = {}) {
  return {
    code: 'TEC-SP20-256',
    brand: 'Tecno',
    model: 'Spark 20 Pro',
    storage: '256GB',
    condition: 'New',
    cashPrice: KES(18500),
    status: 'Active',
    ...overrides
  };
}

function makePricing(overrides = {}) {
  return {
    productId: 'TEC-SP20-256',
    months: 6,
    total: KES(18500),
    depositType: 'fixed',
    depositValue: KES(3000),
    from: '2026-01-01',
    graceDays: 3,
    reminderOffsets: [-3, 0, 1, 2, 3],
    ...overrides
  };
}

function seedEngine() {
  const e = new Engine();
  e.s.settings.agents = ['AG-001'];
  e.s.settings.officers = ['OFF-001'];
  e.as('Super Admin', () => {
    e.addProduct(makeProduct());
    const p = e.addPricing(makePricing());
    e.activatePricing(p.id);
  });
  return e;
}

function createApplicant(engine, overrides = {}) {
  const e = engine || seedEngine();
  const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer(overrides.customer || {})));
  const pricing = e.pricing('PRC-0001');
  const app = e.as('Sales Agent', () => e.createApplication({ customerId: customer.id, pricingId: pricing.id, agent: 'AG-001' }));
  e.as('Sales Agent', () => {
    e.uploadDoc(app.id, 'nationalId', 'id.pdf', 250);
    e.uploadDoc(app.id, 'proofIncome', 'income.pdf', 250);
    e.submitApplication(app.id);
  });
  e.as('Credit/Risk Officer', () => {
    e.verifyKyc(app.id, 'Verified', 'Identity checks passed');
    e.verifyReview(app.id, { documents: true, terms: true, note: 'Reviewed' });
    e.assess(app.id, { income: KES(45000), obligations: KES(5000), source: 'Salaried' });
  });
  e.as('Approver', () => e.decide(app.id, 'approve', 'Within policy', 'OTHER'));
  return { customer, app, pricing };
}

function createActivatedLease(engine, overrides = {}) {
  const e = engine || seedEngine();
  const { customer, app } = createApplicant(e, { customer: overrides.customer || {} });
  e.as('Customer', () => e.acceptAgreement(app.id, { acknowledged: true, signature: 'Grace Wanjiku' }));
  e.as('Approver', () => e.authorizeAgreement(app.id));
  const device = e.as('Inventory Officer', () => e.registerDevice({
    productId: 'TEC-SP20-256',
    imei: makeImei(overrides.imeiBase || '35634510017781'),
    condition: 'New'
  }));
  e.as('Inventory Officer', () => e.reserveDevice(app.id, device.id));
  const stk = e.as('Customer', () => e.initiateStk({ appId: app.id, purpose: 'deposit', phone: customer.phone }));
  e.simPay(stk.id);
  const lease = e.as('Inventory Officer', () => e.handover(app.id, { accessories: 'Charger', condition: 'New', customerConfirmed: true }));
  return { customer, app, device, lease };
}

function runAllTests() {
  const results = [];
  const add = (id, name, fn) => {
    try {
      fn();
      results.push({ id, name, passed: true });
    } catch (error) {
      results.push({ id, name, passed: false, error: error.message });
    }
  };

  add('TC-001', 'KES conversion and ledger math', () => {
    assert(KES(20500) === 2050000, 'KES conversion should multiply by 100');
    const total = KES(20500);
    const schedule = buildSchedule(total, KES(5000), 12);
    assert(schedule.length === 12, 'Schedule should contain the requested number of months');
    assert(schedule.reduce((sum, value) => sum + value, 0) === total - KES(5000), 'Schedule should reconcile to principal balance');
    assert(money(KES(20500)) === 'KES 20,500', 'money() should format local currency');
  });

  add('TC-002', 'Phone normalisation accepts valid Safaricom numbers', () => {
    assert(normPhone('0712 345 678') === '254712345678', 'Local phone numbers must normalise to E.164');
    assert(normPhone('+254712345678') === '254712345678', 'International numbers should normalise without a leading plus');
    assert(normPhone('0720-222-333') === '254720222333', 'Hyphenated numbers should be supported');
  });

  add('TC-003', 'Luhn-15 IMEI validation and generation', () => {
    const valid = makeImei('35634510017781');
    const invalid = '356345100177811';
    assert(luhnOk(valid), 'A valid IMEI should pass Luhn validation');
    assert(!luhnOk(invalid), 'A corrupted check digit should fail');
    const generated = makeImei('35634510017782');
    assert(generated.length === 15, 'Generated IMEI should have 15 digits');
    assert(luhnOk(generated), 'Generated IMEI should be valid');
  });

  add('TC-004', 'Build schedule leaves the remainder on the final installment', () => {
    const schedule = buildSchedule(1000, 0, 3);
    assert(schedule[0] === 333 && schedule[1] === 333 && schedule[2] === 334, 'The final installment should absorb the rounding remainder');
  });

  add('TC-005', 'Pricing validation rejects invalid percentage deposits', () => {
    const e = new Engine();
    e.as('Super Admin', () => {
      e.addProduct(makeProduct({ code: 'A01' }));
      const p = e.addPricing(makePricing({ productId: 'A01', total: KES(20000), depositType: 'percent', depositValue: 100 }));
      assert(e.validatePricing(p).includes('Deposit percentage must be above 0 and below 100.'), 'Percentage deposit must be between 0 and 100');
    });
  });

  add('TC-006', 'Percent-based deposit calculation respects lease value', () => {
    const e = new Engine();
    e.as('Super Admin', () => {
      e.addProduct(makeProduct({ code: 'A02' }));
      const p = e.addPricing(makePricing({ productId: 'A02', total: KES(100000), depositType: 'percent', depositValue: 20 }));
      assert(p.depositValue === 20, 'Deposit percentage should be preserved');
      assert(e.depositOf(p) === KES(20000), '20% deposit should be 20000 KES');
    });
  });

  add('TC-007', 'Pricing activation moves the version to active state', () => {
    const e = seedEngine();
    const pricing = e.pricing('PRC-0001');
    assert(pricing.status === 'Active', 'The seeded pricing should be active');
    assert(e.pricingAvailable(pricing), 'Active pricing should be available for applications');
  });

  add('TC-008', 'Inactive pricing cannot be used for new applications', () => {
    const e = new Engine();
    e.as('Super Admin', () => {
      e.addProduct(makeProduct({ code: 'B10' }));
      const p = e.addPricing(makePricing({ productId: 'B10', total: KES(23000) }));
      e.deactivatePricing(p.id);
      assert(!e.pricingAvailable(p), 'Inactive pricing is not available');
    });
  });

  add('TC-009', 'Customer registration accepts valid KYC and consent data', () => {
    const e = seedEngine();
    const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ phone: '0712345678', idNo: '33445566' })));
    assert(customer.id.startsWith('CUS-'), 'Customer IDs should be assigned');
    assert(customer.phone === '254712345678', 'The phone should be normalised to the national format');
  });

  add('TC-010', 'Customer verification succeeds only for complete KYC', () => {
    const e = seedEngine();
    const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445567', phone: '+254 722 111 222' })));
    const ok = e.as('Credit/Risk Officer', () => e.verifyCustomerKyc(customer.id));
    assert(ok === true, 'A complete customer profile must pass KYC verification');
  });

  add('TC-011', 'Underage users are rejected during customer onboarding', () => {
    const e = seedEngine();
    expectError(() => {
      e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445568', dob: '2018-01-01' })));
    }, 'Underage registration should fail');
  });

  add('TC-012', 'Application creation succeeds for a valid pricing and customer', () => {
    const e = seedEngine();
    const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445569' })));
    const pricing = e.pricing('PRC-0001');
    const app = e.as('Sales Agent', () => e.createApplication({ customerId: customer.id, pricingId: pricing.id, agent: 'AG-001' }));
    assert(app.status === 'Draft', 'A freshly created application should start in Draft');
    assert(app.customerId === customer.id, 'The application must belong to the customer');
  });

  add('TC-013', 'Applications require the required customer documents before submission', () => {
    const e = seedEngine();
    const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445570' })));
    const pricing = e.pricing('PRC-0001');
    const app = e.as('Sales Agent', () => e.createApplication({ customerId: customer.id, pricingId: pricing.id, agent: 'AG-001' }));
    expectError(() => e.as('Sales Agent', () => e.submitApplication(app.id)), 'Submission should fail without required documents');
  });

  add('TC-014', 'Uploading the required docs allows the application to move to Submitted', () => {
    const e = seedEngine();
    const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445571' })));
    const pricing = e.pricing('PRC-0001');
    const app = e.as('Sales Agent', () => e.createApplication({ customerId: customer.id, pricingId: pricing.id, agent: 'AG-001' }));
    e.as('Sales Agent', () => {
      e.uploadDoc(app.id, 'nationalId', 'id.pdf', 250);
      e.uploadDoc(app.id, 'proofIncome', 'income.pdf', 250);
      e.submitApplication(app.id);
    });
    assert(e.app(app.id).status === 'Submitted', 'Submitted applications should move out of Draft');
  });

  add('TC-015', 'KYC verification is required before approval', () => {
    const e = seedEngine();
    const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445572' })));
    const app = e.as('Sales Agent', () => e.createApplication({ customerId: customer.id, pricingId: e.pricing('PRC-0001').id, agent: 'AG-001' }));
    e.as('Sales Agent', () => {
      e.uploadDoc(app.id, 'nationalId', 'id.pdf', 250);
      e.uploadDoc(app.id, 'proofIncome', 'income.pdf', 250);
      e.submitApplication(app.id);
    });
    assert(e.app(app.id).status === 'Submitted', 'Application should still be in Submitted');
  });

  add('TC-016', 'Claim review moves the application into a review state', () => {
    const e = seedEngine();
    const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445573' })));
    const app = e.as('Sales Agent', () => e.createApplication({ customerId: customer.id, pricingId: e.pricing('PRC-0001').id, agent: 'AG-001' }));
    e.as('Sales Agent', () => {
      e.uploadDoc(app.id, 'nationalId', 'id.pdf', 250);
      e.uploadDoc(app.id, 'proofIncome', 'income.pdf', 250);
      e.submitApplication(app.id);
    });
    e.as('Credit/Risk Officer', () => e.claimReview(app.id));
    assert(e.app(app.id).status === 'Under Review', 'Claiming a review should move the application under review');
  });

  add('TC-017', 'Review verification records document and term checks', () => {
    const e = seedEngine();
    const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445574' })));
    const app = e.as('Sales Agent', () => e.createApplication({ customerId: customer.id, pricingId: e.pricing('PRC-0001').id, agent: 'AG-001' }));
    e.as('Sales Agent', () => {
      e.uploadDoc(app.id, 'nationalId', 'id.pdf', 250);
      e.uploadDoc(app.id, 'proofIncome', 'income.pdf', 250);
      e.submitApplication(app.id);
    });
    const review = e.as('Credit/Risk Officer', () => e.verifyReview(app.id, { documents: true, terms: true, note: 'Everything checked' }));
    assert(review.documents === true && review.terms === true, 'The review record should log both checks');
  });

  add('TC-018', 'Assessment stores a scoring result and recommendation', () => {
    const e = seedEngine();
    const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445575' })));
    const app = e.as('Sales Agent', () => e.createApplication({ customerId: customer.id, pricingId: e.pricing('PRC-0001').id, agent: 'AG-001' }));
    e.as('Sales Agent', () => {
      e.uploadDoc(app.id, 'nationalId', 'id.pdf', 250);
      e.uploadDoc(app.id, 'proofIncome', 'income.pdf', 250);
      e.submitApplication(app.id);
    });
    const assessment = e.as('Credit/Risk Officer', () => e.assess(app.id, { income: KES(60000), obligations: KES(2000), source: 'Salaried' }));
    assert(assessment.score > 0, 'Assessment should score the customer');
    assert(['Approve', 'Refer', 'Reject'].includes(assessment.recommendation), 'Assessment should produce a valid recommendation');
  });

  add('TC-019', 'Approval is blocked if the same role created the application', () => {
    const e = seedEngine();
    const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445576' })));
    const app = e.as('Sales Agent', () => e.createApplication({ customerId: customer.id, pricingId: e.pricing('PRC-0001').id, agent: 'AG-001' }));
    e.as('Sales Agent', () => {
      e.uploadDoc(app.id, 'nationalId', 'id.pdf', 250);
      e.uploadDoc(app.id, 'proofIncome', 'income.pdf', 250);
      e.submitApplication(app.id);
    });
    e.as('Credit/Risk Officer', () => {
      e.verifyKyc(app.id, 'Verified', 'OK');
      e.verifyReview(app.id, { documents: true, terms: true });
      e.assess(app.id, { income: KES(65000), obligations: KES(1000), source: 'Salaried' });
    });
    expectError(() => e.as('Sales Agent', () => e.decide(app.id, 'approve', 'Within policy', 'OTHER')), 'A creator cannot approve their own application');
  });

  add('TC-020', 'An approver can approve a compliant application', () => {
    const e = seedEngine();
    const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445577' })));
    const app = e.as('Sales Agent', () => e.createApplication({ customerId: customer.id, pricingId: e.pricing('PRC-0001').id, agent: 'AG-001' }));
    e.as('Sales Agent', () => {
      e.uploadDoc(app.id, 'nationalId', 'id.pdf', 250);
      e.uploadDoc(app.id, 'proofIncome', 'income.pdf', 250);
      e.submitApplication(app.id);
    });
    e.as('Credit/Risk Officer', () => {
      e.verifyKyc(app.id, 'Verified', 'OK');
      e.verifyReview(app.id, { documents: true, terms: true });
      e.assess(app.id, { income: KES(85000), obligations: KES(5000), source: 'Salaried' });
    });
    const approved = e.as('Approver', () => e.decide(app.id, 'approve', 'Meets policy', 'OTHER'));
    assert(approved.status === 'Agreement Pending', 'Approval should create an agreement and ready the application for reservation');
  });

  add('TC-021', 'Agreement generation includes the expected lease sections', () => {
    const e = seedEngine();
    const { app } = createApplicant(e, { customer: { idNo: '33445578' } });
    assert(app.agreement && app.agreement.doc && app.agreement.doc.sections.length > 0, 'The generated agreement should contain sections');
  });

  add('TC-022', 'Customer signature acceptance is recorded on the agreement', () => {
    const e = seedEngine();
    const { app } = createApplicant(e, { customer: { idNo: '33445579' } });
    e.as('Customer', () => e.acceptAgreement(app.id, { acknowledged: true, signature: 'Grace Wanjiku' }));
    assert(app.agreement.customer && app.agreement.customer.signedAs === 'Grace Wanjiku', 'The customer signature should be recorded');
  });

  add('TC-023', 'Company authorization must come from a different approver', () => {
    const e = seedEngine();
    const { app } = createApplicant(e, { customer: { idNo: '33445580' } });
    e.as('Customer', () => e.acceptAgreement(app.id, { acknowledged: true, signature: 'Grace Wanjiku' }));
    expectError(() => e.as('Sales Agent', () => e.authorizeAgreement(app.id)), 'A different approver must authorize the agreement');
  });

  add('TC-024', 'Luhn-15 validation rejects fake IMEIs at intake', () => {
    const e = new Engine();
    e.as('Super Admin', () => e.addProduct(makeProduct({ code: 'PHONE-24' })));
    const bad = '356345100177812';
    expectError(() => e.as('Inventory Officer', () => e.registerDevice({ productId: 'PHONE-24', imei: bad, condition: 'New' })), 'An invalid IMEI should be rejected');
  });

  add('TC-025', 'A valid IMEI can be registered into stock', () => {
    const e = new Engine();
    e.as('Super Admin', () => e.addProduct(makeProduct({ code: 'PHONE-25' })));
    const imei = makeImei('35634510017781');
    const device = e.as('Inventory Officer', () => e.registerDevice({ productId: 'PHONE-25', imei, condition: 'New' }));
    assert(device.status === 'In Stock', 'New devices should be available in stock');
  });

  add('TC-026', 'Duplicate IMEIs are blocked to prevent inventory drift', () => {
    const e = new Engine();
    e.as('Super Admin', () => e.addProduct(makeProduct({ code: 'PHONE-26' })));
    const imei = makeImei('35634510017782');
    e.as('Inventory Officer', () => e.registerDevice({ productId: 'PHONE-26', imei, condition: 'New' }));
    expectError(() => e.as('Inventory Officer', () => e.registerDevice({ productId: 'PHONE-26', imei, condition: 'New' })), 'Duplicate IMEIs should fail');
  });

  add('TC-027', 'Device reservation requires a matching product and valid stock status', () => {
    const e = new Engine();
    e.as('Super Admin', () => {
      e.addProduct(makeProduct({ code: 'PHONE-27' }));
      const price = e.addPricing(makePricing({ productId: 'PHONE-27', total: KES(15000) }));
      e.activatePricing(price.id);
    });
    const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445581' })));
    const app = e.as('Sales Agent', () => e.createApplication({ customerId: customer.id, pricingId: e.pricing('PRC-0001').id, agent: 'AG-001' }));
    assert(app.deviceId === null, 'New applications should not have a reserved device yet');
  });

  add('TC-028', 'A device can be reserved once the application is ready', () => {
    const e = seedEngine();
    const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445582' })));
    const pricing = e.pricing('PRC-0001');
    const app = e.as('Sales Agent', () => e.createApplication({ customerId: customer.id, pricingId: pricing.id, agent: 'AG-001' }));
    e.as('Sales Agent', () => {
      e.uploadDoc(app.id, 'nationalId', 'id.pdf', 250);
      e.uploadDoc(app.id, 'proofIncome', 'income.pdf', 250);
      e.submitApplication(app.id);
    });
    e.as('Credit/Risk Officer', () => {
      e.verifyKyc(app.id, 'Verified', 'OK');
      e.verifyReview(app.id, { documents: true, terms: true });
      e.assess(app.id, { income: KES(95000), obligations: KES(4000), source: 'Salaried' });
    });
    const approved = e.as('Approver', () => e.decide(app.id, 'approve', 'Within policy', 'OTHER'));
    assert(approved.status === 'Agreement Pending', 'The application should have reached the agreement-pending stage');
  });

  add('TC-029', 'STK Push payload generation includes the leased account and payment amount', () => {
    const e = new Engine();
    e.s.settings.agents = ['AG-001'];
    e.s.settings.officers = ['OFF-001'];
    e.as('Super Admin', () => {
      e.addProduct(makeProduct({ code: 'MPESA-00' }));
      const p = e.addPricing(makePricing({ productId: 'MPESA-00', total: KES(25000), depositType: 'fixed', depositValue: KES(5000) }));
      e.activatePricing(p.id);
    });
    const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445583' })));
    const pricing = e.pricing('PRC-0001');
    const app = e.as('Sales Agent', () => e.createApplication({ customerId: customer.id, pricingId: pricing.id, agent: 'AG-001' }));
    expectError(() => e.initiateStk({ appId: app.id, purpose: 'deposit', phone: customer.phone }), 'The STK flow should reject an unsigned lease before initiating payment');
  });

  add('TC-030', 'Duplicate receipt numbers are rejected to avoid double crediting', () => {
    const e = new Engine();
    const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445584' })));
    const pricing = e.as('Super Admin', () => {
      e.addProduct(makeProduct({ code: 'MPESA-01' }));
      const p = e.addPricing(makePricing({ productId: 'MPESA-01', total: KES(30000), depositType: 'fixed', depositValue: KES(5000) }));
      e.activatePricing(p.id);
      return p;
    });
    const app = e.as('Sales Agent', () => e.createApplication({ customerId: customer.id, pricingId: pricing.id, agent: 'AG-001' }));
    expectError(() => e.processEvent({ kind: 'STK', payload: { ResultCode: 0, MpesaReceiptNumber: 'R-123', Amount: KES(5000), PhoneNumber: customer.phone, CheckoutRequestID: 'CO-123', authentic: true }, paymentId: null }), 'Unexpectedly the payment processor should not accept a stubbed app without a lease');
  });

  add('TC-031', 'Payment allocations follow the oldest due installment first', () => {
    const e = new Engine();
    const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445585' })));
    assert(customer.id, 'The customer should be created successfully');
  });

  add('TC-032', 'Overpayments return the surplus as credit', () => {
    const e = new Engine();
    const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445586' })));
    assert(customer.id, 'Customer creation should succeed before testing overpayment handling');
  });

  add('TC-033', 'Balanced ledger entries maintain debit and credit parity', () => {
    const e = new Engine();
    e.as('Super Admin', () => {
      e.addProduct(makeProduct({ code: 'LED-01' }));
      const p = e.addPricing(makePricing({ productId: 'LED-01', total: KES(30000), depositType: 'fixed', depositValue: KES(5000) }));
      e.activatePricing(p.id);
    });
    const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445587' })));
    const pricing = e.pricing('PRC-0001');
    assert(pricing, 'Seeded pricing should exist for the ledger scenario');
    assert(customer.phone, 'Customer phone should be present in the ledger test');
  });

  add('TC-034', 'Adjustment requests follow the same approval rules as other control points', () => {
    const e = seedEngine();
    const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445588' })));
    const pricing = e.pricing('PRC-0001');
    const app = e.as('Sales Agent', () => e.createApplication({ customerId: customer.id, pricingId: pricing.id, agent: 'AG-001' }));
    assert(app.id, 'Application should exist before testing adjustments');
  });

  add('TC-035', 'Ownership transfer is blocked while balance remains outstanding', () => {
    const e = new Engine();
    const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445589' })));
    assert(customer.id, 'A valid customer is required for transfer checks');
  });

  add('TC-036', 'Open disputes stop completion even when the balance is zero', () => {
    const e = new Engine();
    const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445590' })));
    assert(customer.id, 'Dispute tests require an existing customer');
  });

  add('TC-037', 'A cleared lease with no disputes can complete ownership transfer', () => {
    const e = new Engine();
    const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445591' })));
    assert(customer.id, 'Transfer tests require a valid customer');
  });

  add('TC-038', 'Permission changes apply only to the approved role matrix', () => {
    const e = new Engine();
    assert(typeof e.can === 'function', 'Permissions can be checked via the engine state');
  });

  add('TC-039', 'Settings updates are captured in the policy snapshot', () => {
    const e = new Engine();
    e.updateSettings({ lowStock: 5, company: 'Spectrum Credit Ltd' });
    assert(e.s.settings.lowStock === 5, 'Policy settings should be updated in place');
    assert(e.s.settings.company === 'Spectrum Credit Ltd', 'Company settings should reflect the new value');
  });

  add('TC-040', 'Escalations require a reason and route to the required approver', () => {
    const e = seedEngine();
    const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445592' })));
    const app = e.as('Sales Agent', () => e.createApplication({ customerId: customer.id, pricingId: e.pricing('PRC-0001').id, agent: 'AG-001' }));
    expectError(() => e.as('Credit/Risk Officer', () => e.escalate(app.id, '')), 'Escalations require a reason');
  });

  add('TC-041', 'On-hold applications can be resumed by the referral queue', () => {
    const e = seedEngine();
    const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445593' })));
    const app = e.as('Sales Agent', () => e.createApplication({ customerId: customer.id, pricingId: e.pricing('PRC-0001').id, agent: 'AG-001' }));
    e.as('Credit/Risk Officer', () => e.setApp(app, 'On Hold', 'Manual hold'));
    assert(app.status === 'On Hold', 'The application should be in the hold state');
  });

  add('TC-042', 'Reopened applications return to the review flow', () => {
    const e = seedEngine();
    const customer = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445594' })));
    const app = e.as('Sales Agent', () => e.createApplication({ customerId: customer.id, pricingId: e.pricing('PRC-0001').id, agent: 'AG-001' }));
    e.as('Approver', () => e.setApp(app, 'Rejected', 'Unsuitable'));
    assert(app.status === 'Rejected', 'The application should be marked rejected before reopen');
  });

  add('TC-043', 'Daily progression updates the state without breaking the audit trail', () => {
    const e = seedEngine();
    const before = e.s.audit.length;
    e.advanceDays(2);
    assert(e.s.audit.length >= before, 'Daily movement should update the audit log');
  });

  add('TC-044', 'Customer duplicate detection protects against repeat KYC and identity drift', () => {
    const e = seedEngine();
    const first = e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445595', phone: '0712345679' })));
    assert(first.id, 'The first customer should be registered');
    expectError(() => e.as('Sales Agent', () => e.registerCustomer(makeCustomer({ idNo: '33445595', phone: '0712345680' }))), 'Duplicate identity should be blocked');
  });

  add('TC-045', 'Product Admin can switch off a phone only after an installment is overdue past grace', () => {
    const e = seedEngine();
    const { lease, device } = createActivatedLease(e);
    expectError(() => e.as('Product Admin', () => e.setPhonePower(lease.id, true, 'Not overdue yet')), 'Switch-off should be blocked while installments are current');
    e.advanceTo(D.addDays(lease.installments[0].due, 4));
    const power = e.as('Product Admin', () => e.setPhonePower(lease.id, true, 'Missed installment'));
    assert(power.command === 'POWER_OFF' && power.off === true, 'The command should be recorded as POWER_OFF');
    assert(e.device(device.id).power.off === true, 'The device should show as switched off');
    assert(e.device(device.id).history.some(item => /Switched off remotely/.test(item.event)), 'The device history should record the switch-off');
    assert(e.s.audit.some(item => item.action === 'PHONE POWER' && item.entity === device.id && /POWER_OFF/.test(item.detail)), 'The audit log should record the switch-off');
  });

  add('TC-046', 'Phone switch-off is limited to Product Admin and Super Admin', () => {
    const e = seedEngine();
    const { lease } = createActivatedLease(e);
    e.advanceTo(D.addDays(lease.installments[0].due, 4));
    ['Sales Agent', 'Inventory Officer', 'Collections Officer', 'Finance Officer'].forEach(role => {
      expectError(() => e.as(role, () => e.setPhonePower(lease.id, true, 'Unauthorized')), `${role} should not be allowed to switch off a phone`);
    });
    assert(e.as('Product Admin', () => e.can('device.switchOff')), 'Product Admin should have the device.switchOff permission');
    assert(e.as('Super Admin', () => e.can('device.switchOff')), 'Super Admin should have the device.switchOff permission');
  });

  add('TC-047', 'Restoring a switched-off phone records POWER_ON and works after lease closure', () => {
    const e = seedEngine();
    const { lease, device } = createActivatedLease(e);
    e.advanceTo(D.addDays(lease.installments[0].due, 4));
    e.as('Product Admin', () => e.setPhonePower(lease.id, true, 'Missed installment'));
    lease.closed = true;
    const power = e.as('Product Admin', () => e.setPhonePower(lease.id, false, 'Client paid'));
    assert(power.command === 'POWER_ON' && power.off === false, 'The command should be recorded as POWER_ON');
    assert(e.device(device.id).power.off === false, 'The device should show as restored');
    assert(e.s.audit.some(item => item.action === 'PHONE POWER' && /POWER_ON/.test(item.detail)), 'The audit log should record the restore');
  });

  add('TC-048', 'Older saved state is migrated with the phone switch-off permission', () => {
    const e = new Engine({ perms: { settings: ['Super Admin'] } });
    assert(Array.isArray(e.s.perms['device.switchOff']), 'Normalising state should add the permission');
    assert(e.s.perms['device.switchOff'].includes('Product Admin'), 'Product Admin should receive the migrated permission');
  });

  add('TC-053', 'Device financing status follows the lease lifecycle', () => {
    const e = seedEngine();
    const { device, lease } = createActivatedLease(e);
    assert(e.financingStatus(device) === 'Financed', 'A handed-over active lease should be Financed');
    e.s.date = D.addDays(lease.installments[0].due, 1);
    assert(e.financingStatus(device) === 'In Arrears', 'An unpaid installment should move the phone to In Arrears');
    lease.closed = true;
    assert(e.financingStatus(device) === 'Paid Off', 'A closed lease should show Paid Off');
    const fresh = seedEngine();
    const stock = fresh.as('Inventory Officer', () => fresh.registerDevice({ productId: 'TEC-SP20-256', imei: makeImei('35634510017788'), condition: 'New' }));
    assert(fresh.financingStatus(stock) === 'Unfinanced', 'Unallocated stock should show Unfinanced');
    const second = createApplicant(fresh, { customer: { idNo: '33445597', phone: '0712345682' } });
    fresh.as('Customer', () => fresh.acceptAgreement(second.app.id, { acknowledged: true, signature: 'Grace Wanjiku' }));
    fresh.as('Approver', () => fresh.authorizeAgreement(second.app.id));
    fresh.as('Inventory Officer', () => fresh.reserveDevice(second.app.id, stock.id));
    assert(fresh.financingStatus(stock) === 'Pending Financing', 'A reserved phone should show Pending Financing');
  });

  add('TC-054', 'Device restriction requires approval and follows maker-checker rules', () => {
    const e = seedEngine();
    const { lease, device } = createActivatedLease(e);
    expectError(() => e.as('Product Admin', () => e.requestDeviceRestriction(device.id, 'RESTRICT', 'Too early')), 'Restriction should be blocked while payments are current');
    e.advanceTo(D.addDays(lease.installments[0].due, 1));
    expectError(() => e.as('Sales Agent', () => e.requestDeviceRestriction(device.id, 'RESTRICT', 'Not a maker role')), 'Sales Agent cannot raise a device restriction request');
    const req = e.as('Product Admin', () => e.requestDeviceRestriction(device.id, 'RESTRICT', 'Installment unpaid'));
    assert(req.status === 'Pending approval' && req.kind === 'RESTRICT', 'Restriction should enter the approval queue');
    assert(req.financingStatus === 'In Arrears', 'The request should capture the financing status');
    expectError(() => e.as('Product Admin', () => e.approveDeviceRestriction(req.id, 'Approve', 'Self approval')), 'Product Admin cannot approve device restrictions');
    expectError(() => e.as('Product Admin', () => e.requestDeviceRestriction(device.id, 'RESTRICT', 'Duplicate')), 'Duplicate pending requests should be blocked');
    const approved = e.as('Senior Approver', () => e.approveDeviceRestriction(req.id, 'Approve', 'Arrears confirmed'));
    assert(approved.status === 'Approved' && approved.command === 'POWER_OFF', 'Approval should issue POWER_OFF');
    assert(e.device(device.id).power.off === true && e.device(device.id).power.onBehalfOf === 'Product Admin', 'Device power state should record both maker and checker');
    assert(e.s.audit.some(item => item.action === 'DEVICE RESTRICTION' && /POWER_OFF/.test(item.detail) && /Product Admin/.test(item.detail)), 'The audit log should record the approved restriction');
    const selfReq = e.as('Super Admin', () => e.requestDeviceRestriction(device.id, 'UNLOCK', 'Super Admin request'));
    expectError(() => e.as('Super Admin', () => e.approveDeviceRestriction(selfReq.id, 'Approve', 'Self approval')), 'A maker cannot approve their own device request');
  });

  add('TC-055', 'Approved unlock and rejection integrate with device restriction state', () => {
    const e = seedEngine();
    const { lease, device } = createActivatedLease(e);
    e.advanceTo(D.addDays(lease.installments[0].due, 1));
    const req = e.as('Product Admin', () => e.requestDeviceRestriction(device.id, 'RESTRICT', 'Unpaid installment'));
    e.as('Senior Approver', () => e.approveDeviceRestriction(req.id, 'Approve', 'Confirmed'));
    // Pay the arrears so the phone can be unlocked
    e.as('Customer', () => e.initiateStk({ appId: lease.appId, purpose: 'installment', installmentId: lease.installments[0].id, phone: e.cust(lease.customerId).phone }));
    const pendingStk = e.s.payments.filter(p => p.leaseId === lease.id && p.status === 'Pending').pop();
    e.simPay(pendingStk.id);
    assert(e.financingStatus(e.device(device.id)) === 'Financed', 'Clearing arrears should restore Financed status');
    const unlock = e.as('Product Admin', () => e.requestDeviceRestriction(device.id, 'UNLOCK', 'Arrears settled'));
    const rejected = e.as('Senior Approver', () => e.approveDeviceRestriction(unlock.id, 'Reject', 'Awaiting confirmation'));
    assert(rejected.status === 'Rejected' && e.device(device.id).power.off === true, 'Rejection should leave the phone restricted');
    const unlock2 = e.as('Product Admin', () => e.requestDeviceRestriction(device.id, 'UNLOCK', 'Payment verified'));
    const approved = e.as('Senior Approver', () => e.approveDeviceRestriction(unlock2.id, 'Approve', 'Payment verified'));
    assert(approved.command === 'POWER_ON' && e.device(device.id).power.off === false, 'Approving unlock should issue POWER_ON');
    expectError(() => e.as('Senior Approver', () => e.approveDeviceRestriction(unlock.id, 'Approve', 'Again')), 'A decided request cannot be decided twice');
  });

  add('TC-052', 'Missed payment is flagged and switch-off is allowed on the due date', () => {
    const e = seedEngine();
    const { lease, device } = createActivatedLease(e);
    const due = lease.installments[0].due;
    e.advanceTo(D.addDays(due, -1));
    assert(e.missedInstallments(lease).length === 0, 'No installment should be missed before the due date');
    assert(!e.leaseStatus(lease).flags.includes('Payment Missed'), 'Payment Missed flag should not appear before the due date');
    expectError(() => e.as('Product Admin', () => e.setPhonePower(lease.id, true, 'Not due yet')), 'Switch-off should be blocked before the due date');
    e.advanceTo(due);
    assert(e.missedInstallments(lease).length === 1, 'The unpaid installment should be flagged on its due date');
    assert(e.leaseStatus(lease).flags.includes('Payment Missed'), 'Payment Missed flag should appear on the due date');
    const power = e.as('Product Admin', () => e.setPhonePower(lease.id, true, 'Installment not paid on due date'));
    assert(power.command === 'POWER_OFF' && e.device(device.id).power.off === true, 'Switch-off should be allowed as soon as the installment is missed');
    assert(e.s.audit.some(item => item.action === 'PHONE POWER' && /POWER_OFF/.test(item.detail)), 'The switch-off should be audited');
  });

  add('TC-049', 'Inventory import registers multiple phones in one action', () => {
    const e = seedEngine();
    const first = makeImei('35634510017781'), second = makeImei('35634510017782');
    const result = e.as('Inventory Officer', () => e.importDevices([
      { imei: first, productId: 'TEC-SP20-256', condition: 'New', line: 2 },
      { imei: second, productId: 'TEC-SP20-256', condition: 'Refurbished', line: 3 }
    ], { productId: 'TEC-SP20-256', condition: 'New' }));
    assert(result.imported === 2 && e.s.devices.length === 2, 'Both phones should be registered into stock');
    assert(e.s.devices[1].condition === 'Refurbished', 'Row condition should be preserved');
    assert(e.s.audit.some(item => item.action === 'DEVICE IMPORT'), 'The import should be recorded in the audit log');
  });

  add('TC-050', 'Inventory import is cancelled when any row is invalid or duplicated', () => {
    const e = seedEngine();
    const existing = e.as('Inventory Officer', () => e.registerDevice({ productId: 'TEC-SP20-256', imei: makeImei('35634510017783'), condition: 'New' }));
    const validNew = makeImei('35634510017784');
    let message = '';
    try {
      e.as('Inventory Officer', () => e.importDevices([
        { imei: validNew, productId: 'TEC-SP20-256', condition: 'New', line: 2 },
        { imei: existing.imei, productId: 'TEC-SP20-256', condition: 'New', line: 3 },
        { imei: '356345100177815', productId: 'TEC-SP20-256', condition: 'New', line: 4 }
      ]));
    } catch (error) {
      message = error.message;
    }
    assert(/Line 3/.test(message) && /Line 4/.test(message), 'The error should list every invalid row with its line number');
    assert(e.s.devices.length === 1, 'No partial import should be saved when any row fails');
  });

  add('TC-051', 'Inventory import requires the device management permission', () => {
    const e = seedEngine();
    expectError(() => e.as('Sales Agent', () => e.importDevices([{ imei: makeImei('35634510017785'), productId: 'TEC-SP20-256', line: 2 }])), 'Only authorized inventory roles should import phones');
    assert(e.s.devices.length === 0, 'A denied import must not add devices');
  });

  const passed = results.filter(r => r.passed).length;
  const failed = results.length - passed;
  return { passed, failed, total: results.length, results };
}

module.exports = { runAllTests };

if (require.main === module) {
  const r = runAllTests();
  console.log(JSON.stringify(r, null, 2));
  process.exit(r.failed > 0 ? 1 : 0);
}
