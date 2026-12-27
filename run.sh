#!/usr/bin/env bash
# Starts slicyRS for everyone on your network (http://<this machine's IP>:8000), the Linux/macOS twin of run.ps1.
# Usage: ./run.sh [--mock] [--port N] [--local] [--dev-auth]
#   --mock      perimeter-only mock slicer, even if a real engine is configured
#   --port N    port to serve on (default 8000)
#   --local     serve only this machine (127.0.0.1) instead of the whole network
#   --dev-auth  password-less sign-in as ADMIN_EMAILS. Anyone who can reach the port becomes an admin:
#               only use it with --local or on a network where you trust everyone.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$root"

mock=0; port=8000; host=0.0.0.0; dev_auth=0
while [ $# -gt 0 ]; do
  case "$1" in
    --mock) mock=1 ;;
    --port) port="$2"; shift ;;
    --local) host=127.0.0.1 ;;
    --dev-auth) dev_auth=1 ;;
    -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1 (see --help)" >&2; exit 1 ;;
  esac
  shift
done

# 0. settings from .env in the project folder (anything already set in the environment wins)
if [ -f "$root/.env" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    [[ "$line" =~ ^[[:space:]]*# ]] && continue
    [[ "$line" =~ ^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)[[:space:]]*=(.*)$ ]] || continue
    key="${BASH_REMATCH[1]}"; val="${BASH_REMATCH[2]}"
    val="${val#"${val%%[![:space:]]*}"}"; val="${val%"${val##*[![:space:]]}"}"; val="${val%\"}"; val="${val#\"}"
    if [ -n "$val" ] && [ -z "${!key:-}" ]; then export "$key=$val"; fi
  done < "$root/.env"
  echo "Loaded settings from .env"
fi

# 1. backend venv
if [ ! -x "$root/backend/.venv/bin/python" ]; then
  python3 -m venv "$root/backend/.venv"
  "$root/backend/.venv/bin/python" -m pip install -r "$root/backend/requirements.txt"
fi
# 2. web app
if [ ! -f "$root/frontend/dist/index.html" ]; then
  (cd "$root/frontend" && npm install && npm run build)
fi
# 3. slicing engine: ORCA_BIN + ORCA_PROFILES_DIR if both are set; else a Bambu Studio AppImage (BAMBU_APPIMAGE, default
#    ~/.local/bin/bambu-studio.AppImage), unpacked once and run headless like in the Docker image; else the mock.
#    Not read from .env on purpose: Docker reads .env too, and a local path there would break the container's engine.
appimage="${BAMBU_APPIMAGE:-$HOME/.local/bin/bambu-studio.AppImage}"
if [ "$mock" = 0 ] && { [ -z "${ORCA_BIN:-}" ] || [ -z "${ORCA_PROFILES_DIR:-}" ]; } && [ -x "$appimage" ]; then
  engine="${XDG_DATA_HOME:-$HOME/.local/share}/slicyrs-engine/$(basename "$appimage" .AppImage)-$(stat -c %s-%Y "$appimage")"
  if [ ! -x "$engine/slicer" ]; then
    command -v xvfb-run >/dev/null || { echo "xvfb-run is needed to run Bambu Studio headless: sudo apt install xvfb" >&2; exit 1; }
    echo "Unpacking $appimage (first run only)..."
    rm -rf "$engine.tmp" && mkdir -p "$engine.tmp"
    (cd "$engine.tmp" && "$appimage" --appimage-extract >/dev/null)
    profiles="$(find "$engine.tmp/squashfs-root" -type d -path '*profiles/BBL' | head -1)"
    [ -n "$profiles" ] || { echo "No profiles/BBL folder in $appimage" >&2; exit 1; }
    profiles="$(dirname "$profiles")"
    ln -s "squashfs-root/${profiles#"$engine.tmp/squashfs-root/"}" "$engine.tmp/profiles"
    printf '#!/bin/sh\nexport XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/tmp/runtime-slicer-$(id -u)}"; mkdir -p "$XDG_RUNTIME_DIR"; chmod 700 "$XDG_RUNTIME_DIR"\nexport GDK_BACKEND=x11; unset WAYLAND_DISPLAY DISPLAY\nexec xvfb-run -a "%s/squashfs-root/AppRun" "$@"\n' "$engine" > "$engine.tmp/slicer"
    chmod +x "$engine.tmp/slicer"
    rm -rf "$engine" && mv "$engine.tmp" "$engine"
  fi
  export ORCA_BIN="$engine/slicer" ORCA_PROFILES_DIR="$engine/profiles" SLICER_NAME="${SLICER_NAME:-Bambu Studio}"
fi
if [ "$mock" = 0 ] && [ -n "${ORCA_BIN:-}" ] && [ -n "${ORCA_PROFILES_DIR:-}" ]; then
  export SLICER_MODE=orca; echo "Engine: $ORCA_BIN"
else
  export SLICER_MODE=mock
  [ "$mock" = 1 ] && echo "Engine: mock (perimeters only)" \
    || echo "WARNING: ORCA_BIN / ORCA_PROFILES_DIR not set: using the mock slicer (perimeters only)." >&2
fi

# 4. address people will use. Plain http, so https-only settings from .env are replaced.
if [ "$host" = 0.0.0.0 ]; then
  ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
  [ -n "$ip" ] || ip="$(ip -4 -o route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src") print $(i+1)}')"
  ip="${ip:-localhost}"
else
  ip=localhost
fi
export PUBLIC_URL="http://$ip:$port"

# 5. sign-in. Email codes go out through SMTP_HOST if set, otherwise they are printed here.
if [ "$dev_auth" = 1 ]; then
  export DEV_AUTH=1; export ADMIN_EMAILS="${ADMIN_EMAILS:-admin@imperial.ac.uk}"
  echo "WARNING: DEV_AUTH=1: anyone who can reach $PUBLIC_URL can sign in as '$ADMIN_EMAILS' with no password." >&2
else
  export DEV_AUTH=0
fi
if [ -z "${SMTP_HOST:-}" ] && [ -z "${EMAIL_CONSOLE:-}" ]; then
  export EMAIL_CONSOLE=1; echo "Email sign-in codes will be printed in this window (no SMTP_HOST set)."
fi
if [ -z "${ADMIN_EMAILS:-}" ]; then
  echo "WARNING: ADMIN_EMAILS is not set, so nobody can sign in. Set it in .env or the environment." >&2
fi

echo "Open $PUBLIC_URL"
exec "$root/backend/.venv/bin/python" -m uvicorn app.main:app --app-dir "$root/backend" --host "$host" --port "$port"
