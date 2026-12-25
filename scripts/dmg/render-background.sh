#!/bin/bash
# Рисует фон окна установщика (build/darwin/dmg-background.svg) с номером версии сборки
# и складывает рядом файл с этим номером: сборщик образа сверяет его с версией приложения,
# so a background drawn for another build is refused rather than shipped.
#
# Зачем отдельно: на Intel-раннере macOS Homebrew пересобирает librsvg из исходников
# вместе с openssl, cmake и rust — дольше любого лимита шага (v1.33.0, 25.12.2026).
# Здесь rsvg-convert приходит бинарником (apt install librsvg2-bin), за секунды.
#
# Usage: scripts/dmg/render-background.sh <out-dir> <version>
# Needs: rsvg-convert

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SVG="$ROOT/build/darwin/dmg-background.svg"

OUT="${1:-}"
VERSION="${2:-}"
[[ -n "$OUT" && -n "$VERSION" ]] || { echo "render-background: usage: render-background.sh <out-dir> <version>" >&2; exit 2; }
[[ "$VERSION" =~ ^[0-9]+(\.[0-9]+)*$ ]] || { echo "render-background: version must be dotted digits, got '$VERSION'" >&2; exit 2; }
[[ -f "$SVG" ]] || { echo "render-background: background not found: $SVG" >&2; exit 1; }
command -v rsvg-convert > /dev/null 2>&1 || { echo "render-background: rsvg-convert not found (apt install librsvg2-bin)" >&2; exit 1; }
[[ "$(grep -c '__VERSION__' "$SVG")" == '1' ]] || { echo "render-background: $SVG must carry the __VERSION__ placeholder exactly once" >&2; exit 1; }

# The canvas is the SVG's own size — the same numbers the installer window is given
# (WINDOW_WIDTH/WINDOW_HEIGHT in build-dmg-macos.sh keep to it).
WIDTH="$(sed -nE 's/.*<svg[^>]*[[:space:]]width="([0-9]+)".*/\1/p' "$SVG" | head -n 1)"
HEIGHT="$(sed -nE 's/.*<svg[^>]*[[:space:]]height="([0-9]+)".*/\1/p' "$SVG" | head -n 1)"
[[ "$WIDTH" =~ ^[0-9]+$ && "$HEIGHT" =~ ^[0-9]+$ ]] || { echo "render-background: cannot read width/height from $SVG" >&2; exit 1; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$OUT"
sed "s/__VERSION__/$VERSION/" "$SVG" > "$WORK/background.svg"
rsvg-convert -w "$WIDTH" -h "$HEIGHT" -o "$OUT/background-1x.png" "$WORK/background.svg"
rsvg-convert -w $((WIDTH * 2)) -h $((HEIGHT * 2)) -o "$OUT/background-2x.png" "$WORK/background.svg"
printf '%s\n' "$VERSION" > "$OUT/background.version"
echo "render-background: $OUT drawn for $VERSION (${WIDTH}x${HEIGHT}, 1x and 2x)"
