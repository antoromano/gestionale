#!/usr/bin/env bash
# scripts/ios-prepare-certs.sh
# Genera certificato CSR e .p12 + stringhe base64 per GitHub Secrets SENZA installare Xcode.
# Salva tutto fuori dal repository (in ~/Desktop/ios-certs) per sicurezza.

set -euo pipefail

CERT_DIR="$HOME/Desktop/ios-certs"
mkdir -p "$CERT_DIR"

MODE="${1:-}"

if [ "$MODE" = "step1" ]; then
  echo "=== STEP 1: Generazione chiave privata e richiesta certificato (CSR) ==="
  read -r -p "Inserisci la tua email Apple Developer: " APPLE_EMAIL
  read -r -p "Inserisci il tuo Nome e Cognome (es. Antonio Romano): " FULL_NAME

  openssl genrsa -out "$CERT_DIR/ios-distribution.key" 2048
  openssl req -new -key "$CERT_DIR/ios-distribution.key" \
    -out "$CERT_DIR/ios-distribution.csr" \
    -subj "/emailAddress=${APPLE_EMAIL}/CN=${FULL_NAME}/C=IT"

  echo ""
  echo "✅ Creati in $CERT_DIR:"
  echo "   - ios-distribution.key (NON condividere mai questo file)"
  echo "   - ios-distribution.csr (carica QUESTO file su developer.apple.com -> Certificates -> + -> Apple Distribution)"
  echo ""
  echo "Dopo aver scaricato da Apple:"
  echo "  1) distribution.cer"
  echo "  2) il file .mobileprovision"
  echo "  3) il file AuthKey_XXXXXX.p8 (da App Store Connect)"
  echo "mettili tutti in $CERT_DIR e lancia:"
  echo "  bash scripts/ios-prepare-certs.sh step2"
  exit 0
fi

if [ "$MODE" = "step2" ]; then
  echo "=== STEP 2: Conversione .cer -> .p12 e generazione GitHub Secrets ==="
  CER_FILE=$(find "$CERT_DIR" -maxdepth 1 -name "*.cer" | head -n 1)
  PP_FILE=$(find "$CERT_DIR" -maxdepth 1 -name "*.mobileprovision" | head -n 1)
  P8_FILE=$(find "$CERT_DIR" -maxdepth 1 -name "*.p8" | head -n 1)

  if [ -z "$CER_FILE" ] || [ ! -f "$CERT_DIR/ios-distribution.key" ]; then
    echo "❌ Manca distribution.cer o ios-distribution.key in $CERT_DIR"
    exit 1
  fi

  read -r -s -p "Scegli una password per il file .p12 (la userai anche in IOS_P12_PASSWORD): " P12_PASS
  echo ""

  openssl x509 -inform der -in "$CER_FILE" -out "$CERT_DIR/ios-distribution.pem"
  openssl pkcs12 -export -legacy \
    -inkey "$CERT_DIR/ios-distribution.key" \
    -in "$CERT_DIR/ios-distribution.pem" \
    -out "$CERT_DIR/distribution.p12" \
    -passout "pass:${P12_PASS}"

  base64 -i "$CERT_DIR/distribution.p12" | tr -d '\n' > "$CERT_DIR/SECRET_IOS_BUILD_CERTIFICATE_BASE64.txt"
  echo "✅ Creato $CERT_DIR/SECRET_IOS_BUILD_CERTIFICATE_BASE64.txt"

  if [ -n "$PP_FILE" ]; then
    base64 -i "$PP_FILE" | tr -d '\n' > "$CERT_DIR/SECRET_IOS_PROVISION_PROFILE_BASE64.txt"
    echo "✅ Creato $CERT_DIR/SECRET_IOS_PROVISION_PROFILE_BASE64.txt"
  else
    echo "⚠️  Nessun .mobileprovision trovato in $CERT_DIR (mettilo lì e rilancia step2)."
  fi

  if [ -n "$P8_FILE" ]; then
    base64 -i "$P8_FILE" | tr -d '\n' > "$CERT_DIR/SECRET_APP_STORE_CONNECT_API_KEY_BASE64.txt"
    echo "✅ Creato $CERT_DIR/SECRET_APP_STORE_CONNECT_API_KEY_BASE64.txt"
  else
    echo "⚠️  Nessun file .p8 trovato in $CERT_DIR (mettilo lì e rilancia step2)."
  fi

  echo ""
  echo "🎉 Tutto pronto! Trovi i file SECRET_*.txt pronti da copiare in:"
  echo "   GitHub -> Settings -> Secrets and variables -> Actions"
  echo "   (Ricorda di aggiungere anche IOS_P12_PASSWORD, APP_STORE_CONNECT_KEY_ID e APP_STORE_CONNECT_ISSUER_ID)."
  exit 0
fi

echo "Uso:"
echo "  bash scripts/ios-prepare-certs.sh step1   # Genera la richiesta CSR per Apple Developer"
echo "  bash scripts/ios-prepare-certs.sh step2   # Genera .p12 e i file base64 per GitHub Secrets"
