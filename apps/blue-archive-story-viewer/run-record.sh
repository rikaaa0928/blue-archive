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
CLEAR_BROWSER_CACHE="false"
STORY_FILE=""
RECORDING_MODE="canvas"
ADAPTIVE_FRAMES="true"
ENCODER_BACKEND="webcodecs"
ENCODER_QUEUE="12"

usage() {
  echo "Usage: ./run-record.sh [story-path] [--story-file=/path/to/story.json] [--recording-mode=realtime|canvas] [--adaptive-frames=true|false] [--encoder-backend=webcodecs|svt-av1] [--encoder-queue=4..32] [--headless|--no-headless] [--clear-browser-cache] [--subtitle=all|cn|en]"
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
    --clear-browser-cache)
      CLEAR_BROWSER_CACHE="true"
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
    --recording-mode=realtime|--recording-mode=canvas)
      RECORDING_MODE="${arg#*=}"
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
VITE_PID=""

cleanup() {
  if [ -n "$VITE_PID" ] && kill -0 "$VITE_PID" 2>/dev/null; then
    echo "Stopping Vite dev server..."
    kill "$VITE_PID" 2>/dev/null || true

    # Give Vite a moment to shut down cleanly before using SIGKILL as a fallback.
    for _ in {1..20}; do
      if ! kill -0 "$VITE_PID" 2>/dev/null; then
        break
      fi
      sleep 0.1
    done

    if kill -0 "$VITE_PID" 2>/dev/null; then
      echo "Vite did not stop after SIGTERM; forcing it to exit..."
      kill -9 "$VITE_PID" 2>/dev/null || true
    fi

    wait "$VITE_PID" 2>/dev/null || true
  fi
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Canvas export owns its own server and publishes the same final MP4 path only
# after validation. It does not need the real-time capture/trim pipeline below.
if [ "$RECORDING_MODE" = "canvas" ]; then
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
    CANVAS_ARGS+=("--encoder-backend=$ENCODER_BACKEND" "--encoder-queue=$ENCODER_QUEUE")
    if [ "$ADAPTIVE_FRAMES" = "true" ]; then CANVAS_ARGS+=("--adaptive-frames"); fi
    if [ "$HEADLESS" = "false" ]; then CANVAS_ARGS+=("--no-headless"); fi
    node "$PROJECT_DIR/tools/offline-render/render-story.mjs" "${CANVAS_ARGS[@]}"
  done
  echo "Canvas recording done!"
  exit 0
fi

# Check if port 5173 is accessible at 127.0.0.1
if curl -s http://127.0.0.1:5173 > /dev/null; then
  echo "Vite is already running on 127.0.0.1:5173. Note: If you made changes to the library, you might need to restart Vite manually!"
else
  echo "Starting Vite dev server in the background..."
  # Start Vite directly so $! is the actual Vite process rather than pnpm.
  ./node_modules/.bin/vite --host 127.0.0.1 --port 5173 --strictPort &
  VITE_PID=$!
  echo "Waiting for the dev server to be ready..."
  for _ in {1..60}; do
    if curl -s http://127.0.0.1:5173 > /dev/null; then
      break
    fi
    if ! kill -0 "$VITE_PID" 2>/dev/null; then
      echo "Vite exited before the dev server became ready." >&2
      exit 1
    fi
    sleep 0.25
  done

  if ! curl -s http://127.0.0.1:5173 > /dev/null; then
    echo "Timed out waiting for Vite to become ready." >&2
    exit 1
  fi
fi

cd "$PROJECT_DIR/scripts/record-story"
record_variant() {
  local language="$1"
  local output_base
  local final_video
  local trimmed_video
  local sync_metadata
  local trim_seconds
  local browser_cache_args=()

  if [ "$CLEAR_BROWSER_CACHE" = "true" ]; then
    browser_cache_args+=("--clear-browser-cache")
    # With --subtitle=all, clear once before CN and then let EN reuse CN's cache.
    CLEAR_BROWSER_CACHE="false"
  fi

  echo "Running the recording script for $STORY_PATH (headless: $HEADLESS, subtitles: $language)..."
  local story_file_args=()
  if [ -n "$STORY_FILE" ]; then
    story_file_args+=("--story-file=$STORY_FILE")
  fi
  node record-story.mjs "$STORY_PATH" "--headless=$HEADLESS" "--subtitle=$language" "${story_file_args[@]}" "${browser_cache_args[@]}"

  # Use recording metadata to cut to a stable pre-playback preroll.
  output_base=$(node record-output-path.mjs "$STORY_PATH" "--subtitle=$language" "${story_file_args[@]}")
  final_video="videos/${output_base}.webm"
  trimmed_video="videos/${output_base}.mp4"
  sync_metadata="videos/${output_base}.sync.json"
  mkdir -p "$(dirname "$trimmed_video")"

  if [ -f "$final_video" ]; then
    if [ ! -s "$sync_metadata" ]; then
      echo "Missing recording sync metadata: $sync_metadata" >&2
      return 1
    fi
    trim_seconds=$(node -e '
      const fs = require("fs");
      const metadata = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const trim = Number(metadata.recommendedFinalTrimSeconds);
      if (!Number.isFinite(trim) || trim < 0) process.exit(1);
      process.stdout.write(String(trim));
    ' "$sync_metadata")
    echo "Generating final video (accurate trim: ${trim_seconds}s)..."
    # Accurate cuts between VP8 keyframes require video re-encoding. Encode directly
    # to broadly compatible H.264/AAC MP4 without an intermediate trimmed WebM.
    ffmpeg -y \
      -hide_banner \
      -loglevel warning \
      -stats \
      -ss "$trim_seconds" \
      -i "$final_video" \
      -map 0:v:0 \
      -map 0:a? \
      -vf "setpts=PTS-STARTPTS" \
      -c:v libx264 \
      -preset veryfast \
      -crf 18 \
      -pix_fmt yuv420p \
      -c:a aac \
      -b:a 192k \
      -movflags +faststart \
      "$trimmed_video"
    echo "✅ Final video successfully saved to: $PROJECT_DIR/scripts/record-story/$trimmed_video"
    rm -f "$sync_metadata"
    echo "Deleted consumed recording sync metadata: $sync_metadata"
  fi
}

if [ "$SUBTITLE_LANGUAGE" = "all" ]; then
  SUBTITLE_LANGUAGES=("cn" "en")
else
  SUBTITLE_LANGUAGES=("$SUBTITLE_LANGUAGE")
fi

# Record sequentially to avoid CPU/GPU contention and dropped frames.
for language in "${SUBTITLE_LANGUAGES[@]}"; do
  record_variant "$language"
done

echo "Done!"
