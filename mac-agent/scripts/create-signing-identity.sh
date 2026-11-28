#!/bin/sh
# Create the self-signed "BooperNet Local" code-signing identity in the login
# keychain. Run once per Mac. macOS ties privacy permissions (Accessibility) to
# the app's designated requirement; signing every build with the same
# certificate keeps that requirement stable, so the permission survives rebuilds.
#
# macOS will ask for your login password once, to trust the cert for code signing.
set -eu
NAME="BooperNet Local"
KEYCHAIN="$HOME/Library/Keychains/login.keychain-db"

if security find-certificate -c "$NAME" "$KEYCHAIN" >/dev/null 2>&1; then
  echo "'$NAME' certificate already exists:"
  security find-identity -p codesigning | grep "$NAME" || true
  exit 0
fi

dir=$(mktemp -d -t booper-cert)
trap 'rm -rf "$dir"' EXIT
umask 077
cat >"$dir/cert.conf" <<CONF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $NAME
O = BooperNet
[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
CONF

# /usr/bin/openssl is LibreSSL; its PKCS#12 output is readable by `security import`.
/usr/bin/openssl req -x509 -newkey rsa:3072 -nodes -days 3650 \
  -config "$dir/cert.conf" -keyout "$dir/key.pem" -out "$dir/cert.pem" 2>/dev/null
pw=$(/usr/bin/openssl rand -hex 16)
/usr/bin/openssl pkcs12 -export -inkey "$dir/key.pem" -in "$dir/cert.pem" \
  -name "$NAME" -passout "pass:$pw" -out "$dir/id.p12"

# -T: let codesign use the key without a prompt on every build.
security import "$dir/id.p12" -k "$KEYCHAIN" -P "$pw" -T /usr/bin/codesign >/dev/null
# Trust for code signing only (user trust domain; prompts for your password).
security add-trusted-cert -r trustRoot -p codeSign -k "$KEYCHAIN" "$dir/cert.pem"

echo "Created:"
security find-identity -p codesigning | grep "$NAME"
