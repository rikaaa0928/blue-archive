#!/bin/bash
set -e

# Make sure we are in the apps/blue-archive-story-viewer directory
cd "$(dirname "$0")"
PROJECT_DIR=$(pwd)
ROOT_DIR=$(dirname "$(dirname "$PROJECT_DIR")")

STORY_PATH="groupStory/1101"
STORY_PATH_SET="false"
HEADLESS="true"
SUBTITLE_LANGUAGE="cn"
STORY_FILE=""
CUSTOM_ASSETS_DIR=""
ADAPTIVE_FRAMES="true"
ENCODER_BACKEND="webcodecs"
ENCODER_QUEUE="12"

usage() {
  echo "Usage: ./run-record.sh [story-path] [--story-file=/path/to/story.json] [--custom-assets-dir=/path/to/assets] [--adaptive-frames=true|false] [--encoder-backend=webcodecs|svt-av1] [--encoder-queue=4..32] [--headless|--no-headless] [--subtitle=all|cn|en]"
  echo "Example: ./run-record.sh groupStory/1102 --no-headless"
  echo "Example: ./run-record.sh eventStory/10014005"
  echo "Example: ./run-record.sh eventStory/10014005 --subtitle=en"
  echo "Default subtitles: Chinese only (--subtitle=cn)"
  echo "Default recording: offline 4K, Chrome AV1, adaptive frames up to 60fps"
}

for arg in "$@"; do
  case "$arg" in
    --headless|--headless=true)
      HEADLESS="true"
      ;;
    --no-headless|--headed|--headless=false)
      HEADLESS="false"
      ;;
    --adaptive-frames=true|--adaptive-frames=false)
      ADAPTIVE_FRAMES="${arg#*=}"
      ;;
    --encoder-backend=webcodecs|--encoder-backend=svt-av1)
      ENCODER_BACKEND="${arg#*=}"
      ;;
    --encoder-backend=*)
      echo "Unsupported encoder backend: ${arg#*=}" >&2
      exit 1
      ;;
    --encoder-queue=*)
      ENCODER_QUEUE="${arg#*=}"
      if ! [[ "$ENCODER_QUEUE" =~ ^[0-9]+$ ]] || [ "$ENCODER_QUEUE" -lt 4 ] || [ "$ENCODER_QUEUE" -gt 32 ]; then
        echo "Encoder queue must be an integer from 4 to 32" >&2
        exit 1
      fi
      ;;
    --recording-mode=canvas)
      # Accept the existing offline-only CLI argument.
      ;;
    --recording-mode=*)
      echo "Unsupported recording mode: ${arg#*=}" >&2
      exit 1
      ;;
    --story-file=*)
      STORY_FILE="${arg#*=}"
      if [ -z "$STORY_FILE" ]; then
        echo "--story-file requires a JSON path" >&2
        exit 1
      fi
      ;;
    --custom-assets-dir=*)
      CUSTOM_ASSETS_DIR="${arg#*=}"
      ;;
    --subtitle=all|--subtitle=cn|--subtitle=en)
      SUBTITLE_LANGUAGE="${arg#*=}"
      ;;
    --subtitle=*)
      echo "Unsupported subtitle language: ${arg#*=} (expected all, cn, or en)" >&2
      usage >&2
      exit 1
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      echo "Unknown option: $arg" >&2
      usage >&2
      exit 1
      ;;
    *)
      if [ "$STORY_PATH_SET" = "true" ]; then
        echo "Only one story path can be specified." >&2
        usage >&2
        exit 1
      fi
      STORY_PATH="$arg"
      STORY_PATH_SET="true"
      ;;
  esac
done

if [ "$STORY_PATH_SET" = "false" ] && [ -n "$STORY_FILE" ]; then
  STORY_PATH="otherStory/$(basename "$STORY_FILE" .json)"
fi

# Fail before builds, browser startup, or output cleanup. Recording is read-only
# with respect to route selection; configure defaults in a separate step.
echo "Validating recording defaults for $STORY_PATH..."
VALIDATE_ARGS=("$STORY_PATH")
if [ -n "$STORY_FILE" ]; then
  VALIDATE_ARGS+=("--story-file=$STORY_FILE")
fi
node "$PROJECT_DIR/tools/create-story/validate-recording-selections.mjs" "${VALIDATE_ARGS[@]}"

# 编译 ba-story-player 确保底层文件的修改生效
if [ "${BA_SKIP_PLAYER_BUILD:-0}" != "1" ]; then
  echo "Rebuilding ba-story-player..."
  cd "$ROOT_DIR/lib/ba-story-player"
  pnpm build
fi

echo "Setting up standalone recording project..."
cd "$PROJECT_DIR"
mkdir -p "$PROJECT_DIR/scripts/record-story"
cd "$PROJECT_DIR/scripts/record-story"
if [ ! -f "package.json" ]; then
  pnpm init
fi
# playwright version can be adjusted
if ! grep -q "playwright" package.json; then
  pnpm install playwright
fi

cd "$PROJECT_DIR"
export REAL_ESRGAN_BIN="${REAL_ESRGAN_BIN:-$PROJECT_DIR/.local-files/offline-render/tools/realesrgan-ncnn-vulkan}"
if [ "$SUBTITLE_LANGUAGE" = "all" ]; then
  CANVAS_LANGUAGES=("cn" "en")
else
  CANVAS_LANGUAGES=("$SUBTITLE_LANGUAGE")
fi
for language in "${CANVAS_LANGUAGES[@]}"; do
  CANVAS_PATHS=$(node --input-type=module - "$STORY_PATH" "$language" "$STORY_FILE" <<'JS'
import { resolveRecordOutputPath } from './scripts/record-story/record-output-path.mjs';
const resolved=resolveRecordOutputPath(process.argv[2],{subtitleLanguage:process.argv[3],storyFile:process.argv[4]});
console.log(resolved.storyFile);console.log(resolved.relativeBasePath);
JS
)
  CANVAS_SOURCE=$(echo "$CANVAS_PATHS" | head -n 1)
  CANVAS_BASE=$(echo "$CANVAS_PATHS" | tail -n 1)
  CANVAS_ARGS=("--super-resolution" "--story-path=$STORY_PATH" "--story-file=$CANVAS_SOURCE" "--subtitle=$language" "--output=$PROJECT_DIR/scripts/record-story/videos/$CANVAS_BASE.mp4" "--label=workbench-${STORY_PATH//\//-}-$language-$(date +%s)-$$")
  if [ -n "$CUSTOM_ASSETS_DIR" ]; then CANVAS_ARGS+=("--custom-assets-dir=$CUSTOM_ASSETS_DIR"); fi
  CANVAS_ARGS+=("--encoder-backend=$ENCODER_BACKEND" "--encoder-queue=$ENCODER_QUEUE")
  if [ "$ADAPTIVE_FRAMES" = "true" ]; then CANVAS_ARGS+=("--adaptive-frames"); fi
  if [ "$HEADLESS" = "false" ]; then CANVAS_ARGS+=("--no-headless"); fi
  node "$PROJECT_DIR/tools/offline-render/render-story.mjs" "${CANVAS_ARGS[@]}"
done
echo "Canvas recording done!"
