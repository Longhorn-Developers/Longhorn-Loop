#!/usr/bin/env bash
# Generate the SAML service-provider key pair for UT Austin sign-in.
#
#   bash server/scripts/gen-saml-sp-cert.sh
#
# Writes server/.saml-keys/sp-key.pem (PRIVATE) and sp-cert.pem (public).
# Both paths are gitignored (*.pem, and .saml-keys/ itself). Then:
#
#   cd server
#   npx wrangler secret put SAML_SP_CERT -c wrangler.auth.toml < .saml-keys/sp-cert.pem
#   npx wrangler secret put SAML_SP_KEY  -c wrangler.auth.toml < .saml-keys/sp-key.pem
#
# and keep sp-key.pem in the team password manager, then delete it locally.
#
# Self-signed is normal for SAML: UT pins this exact certificate from our
# metadata, so no CA is involved. 10 years because a rotation means UT
# re-reading our metadata, which is a ticket on their side, not ours alone.
# RSA 3072 + SHA-256: what Shibboleth IdPs accept without extra config.
#
# Refuses to overwrite an existing key — rotating it is a coordinated change
# with UT (publish the new cert alongside the old one first), never an
# accident of re-running a script.
set -euo pipefail

DIR="$(cd "$(dirname "$0")/.." && pwd)/.saml-keys"
KEY="$DIR/sp-key.pem"
CERT="$DIR/sp-cert.pem"

if [ -e "$KEY" ] || [ -e "$CERT" ]; then
  echo "Refusing to overwrite $DIR — a key pair already exists there." >&2
  exit 1
fi

mkdir -p "$DIR"
# Git Bash on Windows: MSYS_NO_PATHCONV stops it rewriting "/CN=..." into a
# file path, but that also stops it converting OUR paths, and the Windows
# openssl build can't open "/c/..." or "/tmp/...". So hand openssl native
# paths ourselves. cygpath only exists there; elsewhere the paths pass as-is.
OUT_KEY="$KEY" OUT_CERT="$CERT"
if command -v cygpath >/dev/null 2>&1; then
  OUT_KEY="$(cygpath -m "$KEY")" OUT_CERT="$(cygpath -m "$CERT")"
fi
MSYS_NO_PATHCONV=1 openssl req -x509 -newkey rsa:3072 -sha256 -nodes \
  -days 3650 \
  -subj "/CN=auth.longhorndevelopers.org/O=Longhorn Developers" \
  -keyout "$OUT_KEY" -out "$OUT_CERT"
chmod 600 "$KEY"

echo
echo "Wrote $CERT (public) and $KEY (PRIVATE)."
openssl x509 -in "$CERT" -noout -subject -enddate -fingerprint -sha256
