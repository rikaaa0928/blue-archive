import { assetDataDirectory, scenarioSchemaPath } from "./local-paths.mjs";
import { syncPlayerExcelTablesFromUnpacked } from "./ba-character-catalog.mjs";
import { buildOrLoadGlobalStorySummary } from "./ba-l10n-translations.mjs";
import { spawnSync } from "child_process";
import { resolveContainerRuntime, containerRunArgs, containerProxyUrl } from "./container-runtime.mjs";
import fs from "fs";
import path from "path";
import url from "url";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, "..", "..");
const repoRoot = path.resolve(appRoot, "..", "..");

loadEnvFile(path.join(appRoot, ".env"));
loadEnvFile(path.join(repoRoot, ".env"));

const defaultSchemaPath =
  scenarioSchemaPath();
const defaultDataDir = assetDataDirectory();
const defaultImage =
  process.env.BA_ASSET_DOWNLOADER_IMAGE ||
  "ba-asset-downloader:v3.0.0";
const defaultRegion =
  process.env.BA_REGION ||
  "all";
const requiredTableFiles = [
  "ScenarioScriptDBSchema.json",
  "ScenarioModeDBSchema.json",
  "EventContentScenarioDBSchema.json",
  "EventContentSeasonDBSchema.json",
  "LocalizeDBSchema.json",
  "LocalizeEtcDBSchema.json",
  "ScenarioCharacterNameDBSchema.json",
  "ScenarioBGNameDBSchema.json",
  "BGMDBSchema.json",
  "ScenarioTransitionDBSchema.json",
  "ScenarioBGEffectDBSchema.json",
  "ScenarioCharacterEmotionDBSchema.json",
];

function loadEnvFile(envPath) {
  if (!fs.existsSync(envPath)) {
    return;
  }

  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/u.exec(trimmed);
    if (!match) {
      continue;
    }
    let value = match[2].trim();
    if (
      (value.startsWith("\"") && value.endsWith("\"")) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(match[1] in process.env)) {
      process.env[match[1]] = value;
    }
  }
}

function printUsage() {
  console.log(`Usage:
  pnpm sync-ba-story-data [options]

Options:
  --data-dir <dir>     host data root, default: BA_ASSET_DATA_DIR or ${defaultDataDir}
  --image <name>       downloader image, default: ${defaultImage}
  --region <all|jp|gl> server region(s), default: ${defaultRegion}
  --threads <n>        download worker count, default: 4
  --proxy <url>        HTTP proxy passed to the downloader
  --table <name>       extra or override table name to export (repeatable)
  --skip-download      reuse an existing raw/Table/ExcelDB.db
  --help, -h           show this help

The command downloads only ExcelDB.db and exports only the twelve JSON tables
required by story import, event lookup and character resolution for JP and Global (GL).
It never downloads the full Table catalog payload.
`);
}

function readOptionValue(argv, index, optionName) {
  const value = argv[index];
  if (!value || value.startsWith("-")) {
    throw new Error(`${optionName} requires a value`);
  }
  return value;
}

function parseArgs(argv) {
  const args = {
    dataDir: defaultDataDir,
    image: defaultImage,
    region: defaultRegion,
    threads: 4,
    proxy: "",
    tables: [],
    skipDownload: false,
    help: false,
  };

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    switch (arg) {
      case "--data-dir":
        args.dataDir = readOptionValue(argv, ++index, arg);
        break;
      case "--image":
        args.image = readOptionValue(argv, ++index, arg);
        break;
      case "--region":
        args.region = readOptionValue(argv, ++index, arg);
        break;
      case "--threads":
        args.threads = Number(readOptionValue(argv, ++index, arg));
        break;
      case "--proxy":
        args.proxy = readOptionValue(argv, ++index, arg);
        break;
      case "--table":
        args.tables.push(readOptionValue(argv, ++index, arg));
        break;
      case "--skip-download":
        args.skipDownload = true;
        break;
      case "--help":
      case "-h":
        args.help = true;
        break;
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (args.region === "both") {
    args.region = "all";
  }
  if (!["all", "gl", "jp"].includes(args.region)) {
    throw new Error("--region must be all, gl, or jp");
  }
  if (!Number.isInteger(args.threads) || args.threads < 1) {
    throw new Error("--threads must be a positive integer");
  }
  args.dataDir = path.resolve(args.dataDir);
  return args;
}

function run(command, args) {
  const printableArgs = args.map((arg, index) =>
    args[index - 1] === "--proxy" ? "<redacted>" : arg,
  );
  console.log(`\n$ ${[command, ...printableArgs].join(" ")}`);
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    const reason = result.signal
      ? `signal ${result.signal}`
      : `exit code ${result.status}`;
    throw new Error(`${command} failed with ${reason}`);
  }
}

function syncSingleRegion(runtime, args, region) {
  const isGl = region === "gl";
  const containerRawDir = isGl ? "/data/gl/android/raw" : "/data/raw";
  const containerExtractDir = isGl ? "/data/gl/android/extracted" : "/data/extracted";
  const containerTempDir = isGl ? "/data/gl/android/temp" : "/data/temp";
  const hostTableDir = isGl
    ? path.join(args.dataDir, "gl", "android", "extracted", "Table", "ExcelDB")
    : path.join(args.dataDir, "extracted", "Table", "ExcelDB");

  console.log(`\n=== Syncing ${region.toUpperCase()} story & config tables ===`);
  const extractArgs = [
    ...containerRunArgs(runtime, args.dataDir),
    "--entrypoint",
    "uv",
    args.image,
    "run",
    "--no-sync",
    "python",
    "/opt/ba-story-tools/extract-story-tables.py",
    "--region",
    region,
    "--threads",
    String(args.threads),
    "--workspace",
    "/data",
    "--raw-dir",
    containerRawDir,
    "--extract-dir",
    containerExtractDir,
    "--temp-dir",
    containerTempDir,
  ];
  if (args.skipDownload) {
    extractArgs.push("--skip-download");
  }
  if (args.proxy) {
    extractArgs.push("--proxy", containerProxyUrl(args.proxy));
  }
  for (const table of args.tables) {
    extractArgs.push("--table", table);
  }
  run(runtime, extractArgs);

  const expectedFiles = args.tables.length > 0
    ? args.tables.map(name => name.endsWith(".json") ? name : `${name}.json`)
    : requiredTableFiles;
  const missingFiles = expectedFiles.filter(
    fileName => !fs.existsSync(path.join(hostTableDir, fileName)),
  );
  if (missingFiles.length > 0) {
    throw new Error(
      `Focused ${region.toUpperCase()} extraction did not create: ` +
      missingFiles.map(fileName => path.join(hostTableDir, fileName)).join(", "),
    );
  }

  const schemaPath = path.join(hostTableDir, "ScenarioScriptDBSchema.json");
  console.log(`${region.toUpperCase()} story data ready: ${schemaPath}`);

  if (isGl && fs.existsSync(schemaPath)) {
    const glSummary = buildOrLoadGlobalStorySummary(hostTableDir);
    if (glSummary) {
      const groupEntries = Object.values(glSummary.groups || {});
      const twGroups = groupEntries.filter(g => (g.twRows || 0) > 0).length;
      console.log(
        `Global story summary ready: ${glSummary.eventIds?.length || 0} events, ` +
        `${groupEntries.length} story groups (${twGroups} with TextTw).`,
      );
    }
  }
  return hostTableDir;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printUsage();
    return;
  }

  fs.mkdirSync(args.dataDir, { recursive: true });
  const runtime = resolveContainerRuntime();
  const regions = args.region === "all" ? ["jp", "gl"] : [args.region];
  for (const region of regions) {
    syncSingleRegion(runtime, args, region);
  }

  const syncedPlayerTables = syncPlayerExcelTablesFromUnpacked();
  console.log(`\nSynced ${syncedPlayerTables.length} player Excel tables (merged JP + GL).`);
}

try {
  main();
} catch (error) {
  console.error(error.stack || error.message);
  process.exitCode = 1;
}
