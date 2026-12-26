#!/bin/sh
# Run from the repository root. Exports an allowlisted source tree without Git history.
set -eu
target=${1:?provide a new output directory}
mkdir -- "$target"
cp -R .env.example .gitignore README.md DEPLOYMENT.md FFMPEG-EVALUATION.md RESOLVER-RESEARCH.md \
  .github docs index.html package.json package-lock.json playwright.config.js vite.config.js wrangler.toml \
  test-*.mjs src stats source-offer "$target/"
mkdir "$target/public" "$target/legal" "$target/scripts" "$target/tests" "$target/shortcut"
cp -R public/_headers public/*.png public/favicon.svg public/theme.js public/fonts public/licenses public/source "$target/public/"
for file in legal/*.md; do
  case "$file" in */REVIEW-NOTES.md) continue ;; esac
  cp "$file" "$target/legal/"
done
cp scripts/*.mjs scripts/prepare-release.sh "$target/scripts/"
cp tests/*.spec.js "$target/tests/"
cp shortcut/*.py shortcut/README.md "$target/shortcut/"
