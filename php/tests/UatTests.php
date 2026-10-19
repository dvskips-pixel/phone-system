<?php
/**
 * Spectrum Credit Limited - PHP Backend UAT Test Runner
 * Execute via: php php/tests/UatTests.php
 */

require_once __DIR__ . '/../autoload.php';
require_once __DIR__ . '/../database/Database.php';
require_once __DIR__ . '/../database/Seed.php';
require_once __DIR__ . '/../services/LeaseEngine.php';
require_once __DIR__ . '/../services/AssessmentService.php';
require_once __DIR__ . '/../services/MpesaService.php';
require_once __DIR__ . '/../models/Application.php';
require_once __DIR__ . '/../models/Customer.php';
require_once __DIR__ . '/../models/Pricing.php';
require_once __DIR__ . '/../models/Device.php';
require_once __DIR__ . '/../models/Lease.php';
require_once __DIR__ . '/../models/Agreement.php';
require_once __DIR__ . '/../models/Installment.php';
require_once __DIR__ . '/../models/LedgerEntry.php';

use SpectrumCredit\Database\Database;
use SpectrumCredit\Database\Seed;
use SpectrumCredit\Services\LeaseEngine;
use SpectrumCredit\Services\AssessmentService;
use SpectrumCredit\Services\MpesaService;
use SpectrumCredit\Models\Application;
use SpectrumCredit\Models\Customer;
use SpectrumCredit\Models\Pricing;
use SpectrumCredit\Models\Device;
use SpectrumCredit\Models\Lease;
use SpectrumCredit\Models\Agreement;
use SpectrumCredit\Models\Installment;
use SpectrumCredit\Models\LedgerEntry;

class UatTests {
    private int $passed = 0;
    private int $failed = 0;

    private function assert(string $title, bool $condition, ?string $detail = null): void {
        if ($condition) {
            $this->passed++;
            echo "  [PASS] {$title}\n";
        } else {
            $this->failed++;
            echo "  [FAIL] {$title}" . ($detail ? ": {$detail}" : "") . "\n";
        }
    }

    public function run(): void {
        echo "========================================================\n";
        echo "  Running Spectrum Credit Limited PHP UAT Test Suite\n";
        echo "========================================================\n\n";


        // Reset database and seed for clean test run
        Database::reset();
        Seed::run();

        $this->testLuhnVerification();
        $this->testScheduleCalculation();
        $this->testCreditAssessmentRules();
        $this->testApplicationCreationAndSegregationOfDuties();
        $this->testDigitalAgreementLifecycle();
        $this->testLeaseActivationAndLedgerPostings();
        $this->testMpesaPaymentAndIdempotency();
        $this->testOwnershipTransferFiveGates();

        echo "\n========================================================\n";
        echo "  Results: {$this->passed} Passed, {$this->failed} Failed\n";
        echo "========================================================\n";

        if ($this->failed > 0) exit(1);
    }

    private function testLuhnVerification(): void {
        echo "--- 1. Luhn-15 IMEI Verification ---\n";
        // Valid Luhn-15 IMEI
        $validImei = '358901234567890';
        // Compute correct check digit for prefix 35890123456789
        $sum = 0;
        for ($i = 0; $i < 14; $i++) {
            $d = (int)$validImei[$i];
            if ($i % 2 === 0) { $d *= 2; if ($d > 9) $d -= 9; }
            $sum += $d;
        }
        $correctCheck = (10 - ($sum % 10)) % 10;
        $realValidImei = substr($validImei, 0, 14) . $correctCheck;
        $invalidImei = substr($validImei, 0, 14) . (($correctCheck + 1) % 10);

        $this->assert("Accepts mathematically valid Luhn-15 IMEI", LeaseEngine::luhnVerify($realValidImei));
        $this->assert("Rejects corrupted check digit Luhn-15 IMEI", !LeaseEngine::luhnVerify($invalidImei));
        $this->assert("Rejects non-15 digit string", !LeaseEngine::luhnVerify('12345'));
    }

    private function testScheduleCalculation(): void {
        echo "--- 2. Schedule & Financial Math in Integer Cents ---\n";
        // KES 36,000 total (3,600,000 cents), KES 6,000 deposit (600,000 cents), 6 months
        $schedule = LeaseEngine::buildSchedule(3600000, 600000, 6);
        $this->assert("Generates exact number of terms", count($schedule) === 6);
        $this->assert("Calculates equal installment amounts", $schedule[0] === 500000);
        $this->assert("Sum of schedule matches principal balance exactly", array_sum($schedule) === 3000000);

        // Test with odd remainder: KES 10,000 total (1,000,000 cents), KES 1,000 deposit (100,000 cents), 3 months
        // Balance 900,000 / 3 = 300,000
        $oddSchedule = LeaseEngine::buildSchedule(1000001, 100000, 3);
        $this->assert("Rounding residual cent lands on final installment", $oddSchedule[2] === 300001 && $oddSchedule[0] === 300000);
        $this->assert("Total installments equals exact principal", array_sum($oddSchedule) === 900001);
    }

    private function testCreditAssessmentRules(): void {
        echo "--- 3. Credit Assessment & Policy Hard Stops ---\n";
        $underageCustomer = [
            'dob' => date('Y-m-d', strtotime('-16 years')),
            'crb_status' => 'Clean',
            'monthly_income' => 5000000,
            'active_leases_count' => 0
        ];
        $resUnderage = AssessmentService::evaluate($underageCustomer, 6, 500000);
        $this->assert("Triggers hard stop for applicant under 18", !empty($resUnderage['hardStops']));

        $defaultCustomer = [
            'dob' => '1990-01-01',
            'crb_status' => 'Default',
            'monthly_income' => 5000000,
            'active_leases_count' => 0
        ];
        $resDefault = AssessmentService::evaluate($defaultCustomer, 6, 500000);
        $this->assert("Triggers hard stop for active CRB default", !empty($resDefault['hardStops']));

        $eligibleCustomer = [
            'dob' => '1992-05-14',
            'crb_status' => 'Clean',
            'monthly_income' => 4500000,
            'active_leases_count' => 0
        ];
        $resEligible = AssessmentService::evaluate($eligibleCustomer, 6, 500000);
        $this->assert("Passes eligible customer with clean record and sufficient income", $resEligible['passed'] && empty($resEligible['hardStops']));
    }

    private function testApplicationCreationAndSegregationOfDuties(): void {
        echo "--- 4. Application Creation & Segregation of Duties ---\n";
        $cust = Customer::findByNationalId('30123456');
        $pricing = Pricing::all()[0];

        $appData = LeaseEngine::createApplication($cust['id'], $pricing['id'], 'Agent', 'Agent Kibet');
        $this->assert("Application successfully submitted", $appData['status'] === 'Submitted');

        // Test segregation of duties: Agent Kibet cannot approve their own application
        $segregationBlocked = false;
        try {
            LeaseEngine::reviewApplication($appData['app_id'], 'Approved', 'Agent', 'Agent Kibet');
        } catch (\LogicException $e) {
            $segregationBlocked = true;
        }
        $this->assert("Blocks creator from approving their own application (Segregation of Duties)", $segregationBlocked);

        // Independent reviewer approves
        $review = LeaseEngine::reviewApplication($appData['app_id'], 'Approved', 'Credit Analyst', 'Analyst John');
        $this->assert("Independent officer can approve application", $review['status'] === 'Approved');
    }

    private function testDigitalAgreementLifecycle(): void {
        echo "--- 5. Digital Agreement Generation & Authorization ---\n";
        $apps = Application::where('status', 'Approved');
        $app = $apps[0];

        $agreement = LeaseEngine::generateAgreement($app['id']);
        $this->assert("Generates draft digital agreement with mandatory clauses", $agreement['status'] === 'Draft');

        // Customer signs
        $sign = LeaseEngine::signAgreement($agreement['id'], 'SIG_WANJIKU_KAMAU_HASH');
        $this->assert("Customer can sign agreement", $sign['status'] === 'Customer Signed');

        // Officer authorizes
        $auth = LeaseEngine::authorizeAgreement($agreement['id'], 'Credit Manager', 'Manager Jane');
        $this->assert("Authorized officer can execute agreement", $auth['status'] === 'Authorized');
    }

    private function testLeaseActivationAndLedgerPostings(): void {
        echo "--- 6. Lease Activation & Double-Entry Ledger ---\n";
        $apps = Application::where('status', 'Approved');
        $app = $apps[0];
        $pricing = Pricing::find($app['pricing_id']);
        $device = Device::findAvailable($pricing['product_id']);

        $leaseRes = LeaseEngine::activateLease($app['id'], $device['id'], 'Technician Peter');
        $this->assert("Lease successfully activated", $leaseRes['status'] === 'Active');

        // Check device status is now 'In Lease'
        $updatedDev = Device::find($device['id']);
        $this->assert("Device status updated to 'In Lease'", $updatedDev['status'] === 'In Lease');

        // Check installments generated
        $installments = Installment::forLease($leaseRes['lease_id']);
        $this->assert("Installment schedule generated for lease", count($installments) === $pricing['term_months']);

        // Check double entry ledger
        $entries = LedgerEntry::forReference('LEASE_ACTIVATION', $leaseRes['lease_no']);
        $this->assert("Double-entry ledger records created on activation", count($entries) >= 1);
    }

    private function testMpesaPaymentAndIdempotency(): void {
        echo "--- 7. M-PESA Processing & Idempotency ---\n";
        $leases = Lease::where('status', 'Active');
        $lease = $leases[0];
        $receipt = 'QHX' . rand(100000, 999999);

        // Process payment
        $res = MpesaService::processPayment($receipt, '0712345678', 500000, $lease['lease_no'], 'INSTALLMENT');
        $this->assert("Payment successfully processed and credited", $res['success']);

        // Check duplicate receipt protection (Idempotency)
        $dup = MpesaService::processPayment($receipt, '0712345678', 500000, $lease['lease_no'], 'INSTALLMENT');
        $this->assert("Rejects duplicate payment with same M-PESA receipt", !$dup['success']);

        // Verify installment marked as paid
        $installments = Installment::forLease($lease['id']);
        $this->assert("First installment marked as Paid", $installments[0]['status'] === 'Paid');
    }

    private function testOwnershipTransferFiveGates(): void {
        echo "--- 8. 5-Gate Ownership Transfer Check ---\n";
        $leases = Lease::where('status', 'Active');
        $lease = $leases[0];
        $device = Device::find($lease['device_id']);

        // Gate 1 Fail: Outstanding balance exists
        $gate1Blocked = false;
        try {
            LeaseEngine::transferOwnership($lease['id'], $device['imei'], 'Ops Lead', 'Lead Mercy');
        } catch (\LogicException $e) {
            $gate1Blocked = str_contains($e->getMessage(), 'Gate 1 Failed');
        }
        $this->assert("Blocks transfer when outstanding balance > 0 (Gate 1)", $gate1Blocked);

        // Settle all remaining installments
        $installments = Installment::forLease($lease['id']);
        foreach ($installments as $inst) {
            if ($inst['status'] !== 'Paid') {
                Installment::update($inst['id'], [
                    'paid_amount' => $inst['expected_amount'],
                    'status' => 'Paid'
                ]);
            }
        }
        Lease::update($lease['id'], ['principal_balance' => 0]);

        // Gate 3 Fail: Mismatched IMEI
        $gate3Blocked = false;
        try {
            LeaseEngine::transferOwnership($lease['id'], '358999999999999', 'Ops Lead', 'Lead Mercy');
        } catch (\LogicException $e) {
            $gate3Blocked = str_contains($e->getMessage(), 'Gate 3 Failed');
        }
        $this->assert("Blocks transfer when physically confirmed IMEI does not match (Gate 3)", $gate3Blocked);

        // With correct IMEI and all gates satisfied
        $success = LeaseEngine::transferOwnership($lease['id'], $device['imei'], 'Ops Lead', 'Lead Mercy');
        $this->assert("Completes ownership transfer when all 5 gates pass", $success['success']);

        $updatedLease = Lease::find($lease['id']);
        $this->assert("Lease status marked as Settled with ownership transferred", $updatedLease['ownership_transferred'] === 1 && $updatedLease['status'] === 'Settled');
    }
}

$tests = new UatTests();
$tests->run();
