#!/usr/bin/env bash
# Installs a Linux desktop launcher (~/.local/share/applications/koda.desktop)
# so Koda appears in your OS Applications Menu and Dock with the Koda icon.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
DESKTOP_FILE="$APP_DIR/koda.desktop"

mkdir -p "$APP_DIR"
chmod +x "$REPO_ROOT/Koda.sh"

escape_desktop_exec() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//\`/\\\`}"
  s="${s//\$/\\\$}"
  s="${s//%/%%}"
  printf '%s' "$s"
}

EXEC_PATH="$(escape_desktop_exec "$REPO_ROOT/Koda.sh")"

cat > "$DESKTOP_FILE" <<EOF
[Desktop Entry]
Version=1.0
Type=Application
Name=Koda
GenericName=API Workspace
Comment=Local-first API client, automated testing, monitoring, and documentation platform
Exec="$EXEC_PATH"
Icon=$REPO_ROOT/frontend/public/icon-512.png
Terminal=false
Categories=Development;WebDevelopment;
StartupWMClass=Koda
EOF

chmod +x "$DESKTOP_FILE"
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
fi

echo "Installed Koda desktop app entry at: $DESKTOP_FILE"
echo "You can now launch Koda from your Applications menu or pin it to your Dock."
