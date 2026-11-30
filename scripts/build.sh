#!/usr/bin/env bash
# Builds the extension into dist/extension (load this folder as unpacked in
# chrome://extensions) and zips it as dist/tabby-<version>.zip for the Chrome
# Web Store.
#
# The repo root cannot be loaded directly: Chrome refuses any file or folder
# whose name starts with "_" (_bmad, _bmad-output), and tests/ or package.json
# have no business in the store package. Files are copied from an explicit
# list, so anything new has to be added here on purpose.
set -euo pipefail

cd "$(dirname "$0")/.."

FILES=(manifest.json background.js popup.html popup.js)
DIRS=(lib icons)

version=$(node -p 'JSON.parse(require("fs").readFileSync("manifest.json", "utf8")).version')
out=dist/extension
zip_path="dist/tabby-${version}.zip"

rm -rf dist
mkdir -p "$out"
cp "${FILES[@]}" "$out/"
cp -R "${DIRS[@]}" "$out/"

# icon.svg is the source artwork; the manifest only uses the PNGs.
rm -f "$out/icons/icon.svg"

(cd "$out" && zip -qr -X "../$(basename "$zip_path")" . -x ".DS_Store" "*/.DS_Store")

echo "Built $out and $zip_path"
