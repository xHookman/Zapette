"""Décode le texte d'un QR code « Journal pour l'aide » de Zapette (ZJ1:…).

Usage : python3 tools/lire_journal.py "ZJ1:…"   (ou le texte sur l'entrée standard)
"""
import base64
import sys
import zlib

text = (sys.argv[1] if len(sys.argv) > 1 else sys.stdin.read()).strip()
if not text.startswith("ZJ1:"):
    sys.exit("Ce texte ne commence pas par ZJ1:")
print(zlib.decompress(base64.b64decode(text[4:])).decode("utf-8").replace("⏎", "\n    "))
