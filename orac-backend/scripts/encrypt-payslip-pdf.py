"""Encrypt an ORAC-generated PDF in memory. Never emit input or secrets."""
import base64
from io import BytesIO
import json
import secrets
import sys

from pypdf import PdfReader, PdfWriter


def encrypt(payload):
    raw = base64.b64decode(payload["pdf"], validate=True)
    password = payload["password"]
    if not isinstance(password, str) or len(password) < 24:
        raise ValueError("Missing document password")

    source = PdfReader(BytesIO(raw), strict=True)
    writer = PdfWriter(clone_from=source)
    writer.pdf_header = "%PDF-1.7"
    writer.encrypt(password, owner_password=secrets.token_urlsafe(32), algorithm="AES-256")
    output = BytesIO()
    writer.write(output)

    protected = output.getvalue()
    check = PdfReader(BytesIO(protected), strict=True)
    if not check.is_encrypted:
        raise ValueError("Unexpected unprotected document")
    handler = check.trailer["/Encrypt"]
    cipher = handler["/CF"]["/StdCF"]["/CFM"]
    if handler["/R"] != 6 or handler["/Length"] != 256 or cipher != "/AESV3" or check.decrypt(""):
        raise ValueError("Unexpected PDF protection")
    if not check.decrypt(password) or len(check.pages) != len(source.pages):
        raise ValueError("Encrypted document verification failed")
    return protected


if __name__ == "__main__":
    try:
        data = sys.stdin.buffer.read(2_000_001)
        if len(data) > 2_000_000:
            raise ValueError("Oversize PDF input")
        sys.stdout.buffer.write(encrypt(json.loads(data)))
    except Exception:
        sys.exit("Protected PDF generation failed")
