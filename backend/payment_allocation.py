"""Verified M-PESA callback validation and repayment allocation."""

from __future__ import annotations

from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from typing import Any


def _rows(state: dict, name: str) -> list[dict]:
    value = state.get(name)
    if not isinstance(value, list):
        value = []
        state[name] = value
    return value


def _next_id(state: dict, prefix: str) -> str:
    seq = state.setdefault("seq", {})
    seq[prefix] = int(seq.get(prefix, 0)) + 1
    return f"{prefix}-{seq[prefix]:04d}"


def _date(state: dict) -> str:
    return str(state.get("date") or datetime.now(timezone.utc).date().isoformat())


def _amount(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    try:
        amount = float(value)
    except (TypeError, ValueError):
        return None
    if amount <= 0 or not amount.is_integer():
        return None
    return int(amount)


def _provider_amount(value: Any) -> int | None:
    """Convert the provider's KES amount to the ledger's integer minor units."""
    try:
        amount = Decimal(str(value))
        minor = amount * 100
    except (InvalidOperation, ValueError, TypeError):
        return None
    if not amount.is_finite() or amount <= 0 or minor != minor.to_integral_value():
        return None
    return int(minor)


def _resolve_account(state: dict, reference: Any) -> tuple[dict | None, dict | None, str | None, str]:
    key = str(reference or "").strip().upper()
    if not key:
        return None, None, None, "Payment reference is missing."
    leases = _rows(state, "leases")
    apps = _rows(state, "apps")
    customers = _rows(state, "customers")
    by_lease = next((item for item in leases if str(item.get("id", "")).upper() == key), None)
    by_app = next((item for item in apps if str(item.get("ref", "")).upper() == key), None)
    by_customer = next((item for item in customers if str(item.get("id", "")).upper() == key), None)
    candidate_ids = []
    if by_lease:
        candidate_ids.append(by_lease.get("id"))
    if by_app:
        candidate_ids.append(by_app.get("leaseId"))
    if by_customer:
        candidate_ids.extend(item.get("id") for item in leases if item.get("customerId") == by_customer.get("id"))
    unique_ids = list(dict.fromkeys(item for item in candidate_ids if item))
    if len(unique_ids) != 1:
        return None, None, None, f'Reference "{key}" does not uniquely map to a financing account.'
    lease = next((item for item in leases if item.get("id") == unique_ids[0]), None)
    customer = next((item for item in customers if item.get("id") == (lease or {}).get("customerId")), None)
    if not lease or not customer:
        return None, None, None, f"Account {unique_ids[0]} has no identifiable customer."
    if lease.get("closed") or lease.get("terminated"):
        return None, None, None, f"Financing account {lease['id']} is closed or terminated."
    mapped_by = "lease" if by_lease else "application" if by_app else "customer"
    return lease, customer, mapped_by, ""


def _paid(state: dict, lease_id: str, target: str) -> int:
    total = 0
    for entry in _rows(state, "ledger"):
        if entry.get("leaseId") != lease_id:
            continue
        sign = -1 if entry.get("type") == "REVERSAL" else 1
        for allocation in entry.get("allocations", []):
            if allocation.get("target") == target:
                total += sign * int(allocation.get("amount") or 0)
    return total


def _credit_balance(state: dict, lease_id: str) -> int:
    return sum(int(entry.get("credit") or 0) for entry in _rows(state, "ledger") if entry.get("leaseId") == lease_id)


def _deposit_outstanding(state: dict, lease: dict) -> int:
    return int((lease.get("terms") or {}).get("deposit") or 0) - _paid(state, lease["id"], "deposit")


def _installment_outstanding(state: dict, lease: dict, installment: dict) -> int:
    return int(installment.get("amount") or 0) - _paid(state, lease["id"], str(installment.get("id")))


def _allocate(state: dict, lease: dict, purpose: str, amount: int, target: str | None) -> tuple[list[dict], int]:
    allocations: list[dict] = []
    remaining = amount
    if purpose == "deposit":
        applied = min(max(0, _deposit_outstanding(state, lease)), remaining)
        if applied:
            allocations.append({"target": "deposit", "amount": applied})
            remaining -= applied
        return allocations, remaining

    today = _date(state)
    order = sorted(lease.get("installments", []), key=lambda item: (item.get("due", ""), item.get("no", 0)))
    due = [item for item in order if item.get("due", "") <= today and _installment_outstanding(state, lease, item) > 0]
    next_up = next((item for item in order if item.get("due", "") > today and _installment_outstanding(state, lease, item) > 0), None)
    excess_policy = (state.get("settings") or {}).get("excessPolicy")
    eligible = order if purpose == "settlement" or excess_policy == "advance_installments" else due + ([next_up] if next_up else [])
    # Preserve schedule order and de-duplicate the next installment.
    eligible_ids = {item.get("id") for item in eligible}
    eligible = [item for item in order if item.get("id") in eligible_ids]
    if target:
        chosen = next((item for item in eligible if item.get("id") == target), None)
        if chosen:
            eligible.remove(chosen)
            eligible.insert(0, chosen)
    for installment in eligible:
        if remaining <= 0:
            break
        outstanding = max(0, _installment_outstanding(state, lease, installment))
        applied = min(outstanding, remaining)
        if applied:
            allocations.append({"target": installment["id"], "amount": applied})
            remaining -= applied
    return allocations, remaining


def _event(state: dict, kind: str, payload: dict) -> dict:
    event = {"id": _next_id(state, "EVT"), "date": _date(state), "ts": int(datetime.now(timezone.utc).timestamp() * 1000), "kind": kind, "payload": payload, "status": "Received", "note": "", "paymentId": None}
    _rows(state, "events").append(event)
    return event


def _duplicate(state: dict, provider_id: str) -> dict | None:
    payment_id = (state.get("receipts") or {}).get(provider_id)
    if payment_id:
        return next((item for item in _rows(state, "payments") if item.get("id") == payment_id), {"id": payment_id})
    return next((item for item in _rows(state, "payments") if item.get("providerTxId") == provider_id and item.get("status") in ("Success", "Reversed")), None)


def _post(state: dict, payment: dict, lease: dict, customer: dict, amount: int, provider_id: str, mapped_by: str, reference: str) -> dict:
    allocations, credit = _allocate(state, lease, str(payment.get("purpose") or "installment"), amount, payment.get("installmentId"))
    ledger_entry = {
        "id": _next_id(state, "LED"), "date": _date(state), "ts": int(datetime.now(timezone.utc).timestamp() * 1000),
        "leaseId": lease["id"], "by": "Payment Integration", "cash": amount, "credit": credit,
        "allocations": allocations, "type": "PAYMENT", "paymentId": payment["id"], "receipt": provider_id,
    }
    _rows(state, "ledger").append(ledger_entry)
    payment.update({"status": "Success", "providerTxId": provider_id, "recon": "Matched", "confirmedAt": _date(state), "ledgerId": ledger_entry["id"],
                    "accountMapping": {"reference": lease["id"], "customerId": customer["id"], "leaseId": lease["id"], "mappedBy": mapped_by}})
    state.setdefault("receipts", {})[provider_id] = payment["id"]
    statement = {"id": _next_id(state, "STM"), "date": _date(state), "customerId": customer["id"], "leaseId": lease["id"], "paymentId": payment["id"],
                 "receipt": provider_id, "channel": payment.get("channel", "M-PESA"), "purpose": payment.get("purpose"), "amount": amount, "allocations": allocations, "credit": credit}
    _rows(state, "statements").append(statement)
    # Resolve a collections task only when its linked installment is fully paid.
    for task in _rows(state, "tasks"):
        if task.get("leaseId") == lease["id"] and task.get("status") != "Resolved":
            installment = next((item for item in lease.get("installments", []) if item.get("id") == task.get("instId")), None)
            if installment and _installment_outstanding(state, lease, installment) <= 0:
                task["status"] = "Resolved"
                task["resolvedNote"] = "Installment paid"
    return statement


def _validate_callback_payment(state: dict, lease: dict, customer: dict, amount: Any, provider_id: Any, phone: Any, expected: int | None = None) -> str:
    parsed = _provider_amount(amount)
    if parsed is None:
        return "Payment amount must be a positive whole number of KES."
    if not str(provider_id or "").strip():
        return "A provider transaction identifier is required."
    if expected is not None and parsed != expected:
        return f"Received {parsed} but {expected} was requested."
    payer = normalize_phone(phone)
    expected_phone = normalize_phone(customer.get("phone"))
    if payer and expected_phone and payer != expected_phone and (state.get("settings") or {}).get("payerMatchPolicy") != "allow":
        return "Payer number does not match the customer on the financing account."
    return ""


def process_stk_callback(state: dict, callback: dict) -> tuple[int, dict]:
    event = _event(state, "STK", callback)
    checkout_id = str(callback.get("CheckoutRequestID") or "")
    payment = next((item for item in _rows(state, "payments") if item.get("checkoutRequestId") == checkout_id), None)
    if not payment:
        event.update({"status": "Unmatched", "note": "No payment request matches this provider checkout. Nothing was posted."})
        return 202, {"ResultCode": 0, "ResultDesc": "Callback recorded for reconciliation", "eventId": event["id"]}
    event["paymentId"] = payment.get("id")
    if payment.get("status") in ("Success", "Reversed"):
        event.update({"status": "Duplicate", "note": "This provider checkout already has a posted payment. No second posting was made."})
        return 200, {"ResultCode": 0, "ResultDesc": "Duplicate checkout acknowledged", "eventId": event["id"]}
    result_code = callback.get("ResultCode")
    if str(result_code) != "0":
        payment.update({"status": "Cancelled" if str(result_code) == "1032" else "Expired" if str(result_code) == "1037" else "Failed", "resultCode": result_code,
                        "resultDesc": callback.get("ResultDesc", "Provider reported payment was not completed"), "recon": "Not collected"})
        event.update({"status": "Processed", "note": f"Provider result {result_code}; nothing posted."})
        return 200, {"ResultCode": 0, "ResultDesc": "Non-success callback recorded", "eventId": event["id"]}
    metadata = callback.get("CallbackMetadata") or {}
    items = metadata.get("Item", []) if isinstance(metadata, dict) else []
    values = {item.get("Name"): item.get("Value") for item in items if isinstance(item, dict)}
    provider_id = str(values.get("MpesaReceiptNumber") or "").strip()
    duplicate = _duplicate(state, provider_id) if provider_id else None
    if duplicate:
        event.update({"status": "Duplicate", "note": "Duplicate provider transaction identifier acknowledged without a second posting."})
        return 200, {"ResultCode": 0, "ResultDesc": "Duplicate callback acknowledged", "eventId": event["id"]}
    lease = next((item for item in _rows(state, "leases") if item.get("id") == payment.get("leaseId")), None)
    customer = next((item for item in _rows(state, "customers") if item.get("id") == payment.get("customerId")), None)
    mapped = next((item for item in _rows(state, "leases") if item.get("id") == payment.get("leaseId") and item.get("customerId") == payment.get("customerId")), None)
    if not lease or not customer or not mapped:
        error = "Payment request does not map to its recorded customer and financing account."
    else:
        expected_amount = _amount(payment.get("amount"))
        if expected_amount is None:
            error = "The recorded payment request has an invalid amount."
        else:
            error = _validate_callback_payment(state, lease, customer, values.get("Amount"), provider_id, values.get("PhoneNumber"), expected_amount)
    if error:
        payment.update({"status": "Quarantined", "recon": "Needs review", "receivedAmount": _provider_amount(values.get("Amount")), "providerTxId": provider_id or None, "resultCode": 0, "resultDesc": error})
        event.update({"status": "Quarantined", "note": error + " Held for Finance review; not applied."})
        return 202, {"ResultCode": 0, "ResultDesc": "Payment held for reconciliation", "eventId": event["id"]}
    _post(state, payment, lease, customer, _provider_amount(values["Amount"]), provider_id, "lease", lease["id"])
    event.update({"status": "Processed", "note": "Verified provider payment posted once to the financing account."})
    return 200, {"ResultCode": 0, "ResultDesc": "Payment posted", "eventId": event["id"], "paymentId": payment["id"]}


def process_c2b_confirmation(state: dict, callback: dict) -> tuple[int, dict]:
    event = _event(state, "C2B", callback)
    provider_id = str(callback.get("TransID") or "").strip()
    if provider_id and _duplicate(state, provider_id):
        event.update({"status": "Duplicate", "note": "Duplicate provider transaction identifier acknowledged without a second posting."})
        return 200, {"ResultCode": 0, "ResultDesc": "Duplicate payment acknowledged", "eventId": event["id"]}
    lease, customer, mapped_by, error = _resolve_account(state, callback.get("BillRefNumber"))
    amount = _provider_amount(callback.get("TransAmount"))
    if not error:
        error = _validate_callback_payment(state, lease, customer, callback.get("TransAmount"), provider_id, callback.get("MSISDN"))
    if error:
        event.update({"status": "Unmatched" if "reference" in error or "identifiable customer" in error else "Quarantined", "note": error + " Nothing was applied."})
        return 202, {"ResultCode": 0, "ResultDesc": "Payment held for reconciliation", "eventId": event["id"]}

    purpose = "deposit" if not lease.get("activationDate") else "installment"
    if lease.get("activationDate"):
        installments = lease.get("installments", [])
        due = [item for item in installments if item.get("due", "") <= _date(state) and _installment_outstanding(state, lease, item) > 0]
        outstanding = sum(_installment_outstanding(state, lease, item) for item in installments)
        purpose = "settlement" if outstanding and amount >= outstanding - _credit_balance(state, lease["id"]) else "installment"
        selected = due or [item for item in installments if _installment_outstanding(state, lease, item) > 0][:1]
        target = selected[0].get("id") if selected and purpose == "installment" else None
    else:
        target = None
    payment = {"id": _next_id(state, "PAY"), "leaseId": lease["id"], "customerId": customer["id"], "channel": "Paybill", "purpose": purpose,
               "installmentId": target, "amount": amount, "currency": "KES", "phone": normalize_phone(callback.get("MSISDN")) or normalize_phone(customer.get("phone")),
               "status": "Pending", "requestedAt": _date(state), "recon": "", "providerTxId": provider_id, "idemKey": "C2B:" + provider_id,
               "accountMapping": {"reference": str(callback.get("BillRefNumber")).strip().upper(), "customerId": customer["id"], "leaseId": lease["id"], "mappedBy": mapped_by}}
    _rows(state, "payments").append(payment)
    event["paymentId"] = payment["id"]
    _post(state, payment, lease, customer, amount, provider_id, mapped_by, str(callback.get("BillRefNumber")).strip().upper())
    event.update({"status": "Processed", "note": f"Customer {customer.get('name')} and account {lease['id']} identified; verified payment posted once."})
    return 200, {"ResultCode": 0, "ResultDesc": "Payment posted", "eventId": event["id"], "paymentId": payment["id"]}


def normalize_phone(value: Any) -> str | None:
    number = "".join(ch for ch in str(value or "") if ch not in " -()")
    if number.startswith("+"):
        number = number[1:]
    if len(number) == 10 and number[:2] in ("07", "01"):
        number = "254" + number[1:]
    elif len(number) == 9 and number[0] in ("7", "1"):
        number = "254" + number
    return number if len(number) == 12 and number.startswith(("2547", "2541")) and number.isdigit() else None
