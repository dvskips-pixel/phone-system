#!/usr/bin/env python3
"""Spectrum Credit API and static file server (Python standard library only)."""

from __future__ import annotations

import gzip
import json
import mimetypes
import os
import secrets
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

from github_publish import GitHubPublisher
from payment_allocation import process_c2b_confirmation, process_stk_callback

ROOT = Path(__file__).resolve().parent
FRONTEND_DIST = ROOT.parent / "frontend" / "dist"
STATE_FILE = ROOT / "data" / "seed-state.json"
PORT = int(os.environ.get("PORT", "3000"))
HOST = os.environ.get("HOST", "0.0.0.0")
STARTED = time.monotonic()
AUDIT_LOGS: list[dict] = []
AUDIT_LOCK = threading.Lock()
STATE_LOCK = threading.RLock()
MPESA_CALLBACK_TOKEN = os.environ.get("MPESA_CALLBACK_TOKEN", "")
PUBLISHER = None if os.environ.get("DISABLE_GITHUB_PUBLISH") == "1" else GitHubPublisher(
    STATE_FILE, ROOT / "data" / "gh-pages-publish"
)

ROLES = [
    "Super Admin", "Product Admin", "Sales Agent", "Customer",
    "Credit/Risk Officer", "Approver", "Senior Approver", "Inventory Officer",
    "Finance Officer", "Finance Approver", "Collections Officer", "Auditor",
    "Compliance Officer",
]
DEFAULT_PERMS = {
    "customer.register": ["Sales Agent"], "app.create": ["Sales Agent", "Customer"],
    "app.submit": ["Sales Agent", "Customer"], "kyc.verify": ["Credit/Risk Officer", "KYC Service"],
    "app.refer": ["Credit/Risk Officer", "Approver", "Senior Approver", "Super Admin"],
    "app.decide": ["Approver", "Senior Approver", "Super Admin"],
    "app.cancel": ["Sales Agent", "Customer", "Approver", "Senior Approver"],
    "risk.view": ["Credit/Risk Officer", "Approver", "Senior Approver", "Auditor", "Compliance Officer", "Super Admin"],
    "pricing.manage": ["Super Admin", "Product Admin"], "pricing.activate": ["Super Admin", "Product Admin"],
    "settings": ["Super Admin"], "perms.manage": ["Super Admin"],
    "device.manage": ["Super Admin", "Product Admin", "Inventory Officer"],
    "device.switchOff": ["Super Admin", "Product Admin"],
    "device.restrict.request": ["Super Admin", "Product Admin", "Collections Officer"],
    "device.restrict.approve": ["Super Admin", "Senior Approver"], "handover": ["Inventory Officer"],
    "agreement.generate": ["Sales Agent", "Approver", "Senior Approver", "Super Admin"],
    "agreement.accept": ["Customer", "Sales Agent"],
    "agreement.authorize": ["Approver", "Senior Approver", "Super Admin"],
    "payment.initiate": ["Customer", "Sales Agent", "Collections Officer", "Finance Officer"],
    "payment.deduction.manage": ["Super Admin", "Finance Officer"],
    "payment.post": ["Payment Integration"],
    "payment.reconcile": ["Finance Officer"], "adjust.request": ["Finance Officer"],
    "adjust.approve": ["Finance Approver", "Super Admin"], "staff.changes.approve": ["Senior Approver"],
    "collections.record": ["Collections Officer"], "dispute.manage": ["Finance Officer", "Collections Officer"],
    "ownership.transfer": ["Finance Officer", "Super Admin"], "audit.view": ["Super Admin"],
}

def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")

def entity_tag(stat: os.stat_result) -> str:
    return f'W/"{stat.st_size:x}-{int(stat.st_mtime * 1000):x}"'

def normalize_phone(value: object) -> str | None:
    number = "".join(ch for ch in str(value or "") if ch not in " -()")
    if number.startswith("+"):
        number = number[1:]
    if len(number) == 10 and number[:2] in ("07", "01"):
        number = "254" + number[1:]
    elif len(number) == 9 and number[0] in ("7", "1"):
        number = "254" + number
    return number if len(number) == 12 and number.startswith(("2547", "2541")) and number.isdigit() else None

class ApiHandler(BaseHTTPRequestHandler):
    server_version = "SpectrumCreditPython/1.0"

    def log_message(self, fmt: str, *args) -> None:
        print(f"[{self.log_date_time_string()}] {fmt % args}")

    def cors_headers(self) -> dict[str, str]:
        return {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Requested-With, X-Mpesa-Callback-Token, ngrok-skip-browser-warning",
            "Access-Control-Allow-Private-Network": "true",
        }

    def send_bytes(self, status: int, body: bytes = b"", headers: dict[str, str] | None = None, compress: bool = False) -> None:
        out = dict(headers or {})
        if compress:
            out["Vary"] = "Accept-Encoding"
            if len(body) > 1024 and "gzip" in self.headers.get("Accept-Encoding", "").lower():
                body = gzip.compress(body, compresslevel=6)
                out["Content-Encoding"] = "gzip"
        out["Content-Length"] = str(len(body))
        self.send_response(status)
        for key, value in out.items():
            self.send_header(key, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def json(self, status: int, data: object, extra_headers: dict[str, str] | None = None) -> None:
        headers = {**self.cors_headers(), "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store"}
        if extra_headers:
            headers.update(extra_headers)
        self.send_bytes(status, json.dumps(data, indent=2, ensure_ascii=False).encode(), headers, compress=True)

    def read_body(self) -> dict:
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length > 30_000_000:
            raise ValueError("Payload too large")
        raw = self.rfile.read(length) if length else b"{}"
        try:
            value = json.loads(raw)
            return value if isinstance(value, dict) else {"raw": value}
        except (json.JSONDecodeError, UnicodeDecodeError):
            return {"raw": raw.decode("utf-8", errors="replace")}

    def do_OPTIONS(self) -> None:
        self.send_bytes(204, headers={**self.cors_headers(), "Cache-Control": "no-store"})

    def do_GET(self) -> None:
        path = urlsplit(self.path).path
        if path.startswith("/api/"):
            self.api_get(path)
        else:
            self.static_file(path)

    def do_HEAD(self) -> None:
        path = urlsplit(self.path).path
        if path.startswith("/api/"):
            self.api_get(path)
        else:
            self.static_file(path)

    def do_POST(self) -> None:
        path = urlsplit(self.path).path
        try:
            body = self.read_body()
            self.api_post(path, body)
        except ValueError as error:
            self.json(413 if str(error) == "Payload too large" else 400, {"error": str(error)})
        except Exception as error:
            print(f"API Error: {error}")
            self.json(500, {"error": str(error) or "Internal Server Error"})

    def api_get(self, path: str) -> None:
        if path == "/api/health":
            self.json(200, {"status": "ok", "service": "Spectrum Credit Phone Lease Desk API", "version": "1.0.0", "uptime": time.monotonic() - STARTED, "timestamp": now_iso()})
        elif path == "/api/roles":
            self.json(200, {"roles": ROLES, "permissions": DEFAULT_PERMS})
        elif path == "/api/catalogue":
            self.json(200, {"catalogue": []})
        elif path == "/api/state":
            try:
                with STATE_LOCK:
                    stat = STATE_FILE.stat()
                    tag = entity_tag(stat)
                    content = STATE_FILE.read_bytes()
                headers = {**self.cors_headers(), "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-cache", "ETag": tag}
                if tag in [item.strip() for item in self.headers.get("If-None-Match", "").split(",")]:
                    self.send_bytes(304, headers=headers)
                    return
                self.send_bytes(200, content, headers, compress=True)
            except FileNotFoundError:
                self.json(404, {"error": "No shared state has been saved yet"})
        elif path == "/api/audit":
            with AUDIT_LOCK:
                logs = list(AUDIT_LOGS)
            self.json(200, {"count": len(logs), "logs": logs})
        elif path == "/api/github/status":
            self.json(200, PUBLISHER.get_status() if PUBLISHER else {"state": "disabled", "message": "Auto-publish is disabled"})
        else:
            self.json(404, {"error": f"Endpoint {self.command} {path} not found"})

    def api_post(self, path: str, body: dict) -> None:
        if path in ("/api/state", "/api/sync/localstorage"):
            state = body.get("state", body)
            if not isinstance(state, dict) or state.get("v") != 3:
                self.json(400, {"error": "Invalid state data"})
                return
            state["updatedAt"] = now_iso()
            with STATE_LOCK:
                STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
                temp_file = STATE_FILE.with_name(f"{STATE_FILE.name}.{os.getpid()}.{threading.get_ident()}.tmp")
                temp_file.write_text(json.dumps(state, indent=2, ensure_ascii=False), encoding="utf-8")
                os.replace(temp_file, STATE_FILE)
            if PUBLISHER:
                PUBLISHER.schedule()
            stat = STATE_FILE.stat()
            self.json(200, {"success": True, "updatedAt": state["updatedAt"], "githubPublish": "queued" if PUBLISHER else "disabled", **{key: len(state.get(key, [])) if isinstance(state.get(key), list) else 0 for key in ("customers", "apps", "leases", "payments")}}, {"ETag": entity_tag(stat)})
        elif path == "/api/mpesa/stkpush":
            phone = normalize_phone(body.get("phone"))
            try:
                amount = float(body.get("amount") or 0)
            except (TypeError, ValueError):
                amount = 0
            if not phone:
                self.json(400, {"ResponseCode": "1", "ResponseDescription": "Invalid Safaricom phone number format"})
                return
            if amount <= 0:
                self.json(400, {"ResponseCode": "1", "ResponseDescription": "Amount must be greater than zero"})
                return
            request_id = "ws_CO_" + str(int(time.time() * 1000)) + "_" + secrets.token_hex(4)
            with AUDIT_LOCK:
                AUDIT_LOGS.append({"time": now_iso(), "type": "STK_PUSH_INITIATED", "phone": phone, "amount": amount, "ref": body.get("accountReference") or "SPECTRUM-REF", "checkoutRequestId": request_id})
            self.json(200, {"MerchantRequestID": "MR-" + secrets.token_hex(4).upper(), "CheckoutRequestID": request_id, "ResponseCode": "0", "ResponseDescription": "Success. Request accepted for processing", "CustomerMessage": "Success. Request accepted for processing"})
        elif path == "/api/mpesa/callback":
            callback = body.get("Body", {}).get("stkCallback", body) if isinstance(body.get("Body"), dict) else body
            self.handle_provider_callback("STK_PUSH_CALLBACK", callback, process_stk_callback)
        elif path == "/api/mpesa/c2b/validation":
            self.json(200, {"ResultCode": 0, "ResultDesc": "Accepted"})
        elif path == "/api/mpesa/c2b/confirmation":
            self.handle_provider_callback("C2B_CONFIRMATION", body, process_c2b_confirmation)
        elif path == "/api/engine/evaluate":
            self.json(501, {"error": "Credit evaluation requires an active product and pricing configuration; this API route is not available in the Python server yet."})
        elif path == "/api/test/run":
            self.json(501, {"error": "The JavaScript UAT suite has not been ported to Python."})
        else:
            self.json(404, {"error": f"Endpoint {self.command} {path} not found"})

    def handle_provider_callback(self, event_type: str, payload: dict, processor) -> None:
        """Only a secret-authenticated provider callback can mutate payment state."""
        supplied = self.headers.get("X-Mpesa-Callback-Token", "")
        if not MPESA_CALLBACK_TOKEN:
            self.json(503, {"ResultCode": 1, "ResultDesc": "Provider callback authentication is not configured"})
            return
        if not secrets.compare_digest(supplied.encode("utf-8"), MPESA_CALLBACK_TOKEN.encode("utf-8")):
            self.json(401, {"ResultCode": 1, "ResultDesc": "Unauthenticated payment callback rejected"})
            return
        if not isinstance(payload, dict):
            self.json(400, {"ResultCode": 1, "ResultDesc": "Invalid provider callback payload"})
            return
        try:
            with STATE_LOCK:
                state = json.loads(STATE_FILE.read_text(encoding="utf-8"))
                status, result = processor(state, payload)
                state["updatedAt"] = now_iso()
                temp_file = STATE_FILE.with_name(f"{STATE_FILE.name}.{os.getpid()}.{threading.get_ident()}.tmp")
                temp_file.write_text(json.dumps(state, indent=2, ensure_ascii=False), encoding="utf-8")
                os.replace(temp_file, STATE_FILE)
            with AUDIT_LOCK:
                AUDIT_LOGS.append({"time": now_iso(), "type": event_type, "status": status, "eventId": result.get("eventId"), "result": result})
            if PUBLISHER:
                PUBLISHER.schedule()
            self.json(status, result)
        except FileNotFoundError:
            self.json(503, {"ResultCode": 1, "ResultDesc": "Shared payment state is not available"})

    def static_file(self, request_path: str) -> None:
        decoded = unquote(request_path)
        relative = decoded.lstrip("/") or "index.html"
        # Serve the React production build at the root when it is available;
        # retain the backend's other static files for compatibility.
        frontend_path = decoded in ("/", "/index.html") or decoded.startswith("/assets/")
        static_root = FRONTEND_DIST if frontend_path and FRONTEND_DIST.is_dir() else ROOT
        target = (static_root / relative).resolve()
        if not target.is_relative_to(static_root):
            self.send_bytes(403, b"Access Denied", {"Content-Type": "text/plain"})
            return
        if not target.is_file():
            self.send_bytes(404, f"<h1>404 Not Found</h1><p>The file <code>{decoded}</code> was not found on this server.</p>".encode(), {"Content-Type": "text/html; charset=utf-8"})
            return
        stat = target.stat()
        tag = entity_tag(stat)
        mime = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        if mime in ("text/html", "text/css", "text/javascript", "application/javascript", "application/json"):
            mime += "; charset=utf-8"
        cache = "public, max-age=86400" if target.suffix.lower() in (".png", ".jpg", ".jpeg", ".gif", ".ico", ".svg", ".pdf", ".woff", ".woff2", ".ttf") else "no-cache"
        headers = {"Content-Type": mime, "X-Content-Type-Options": "nosniff", "Cache-Control": cache, "ETag": tag}
        if tag in [item.strip() for item in self.headers.get("If-None-Match", "").split(",")]:
            self.send_bytes(304, headers=headers)
            return
        compress = target.suffix.lower() in (".html", ".css", ".js", ".json", ".svg", ".txt", ".xml")
        self.send_bytes(200, target.read_bytes(), headers, compress=compress)

if __name__ == "__main__":
    httpd = ThreadingHTTPServer((HOST, PORT), ApiHandler)
    print("====================================================")
    print("  Spectrum Credit Phone Lease Desk Python Server")
    print(f"  Running at: http://{HOST}:{PORT}")
    print(f"  Health API: http://{HOST}:{PORT}/api/health")
    print("====================================================")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
