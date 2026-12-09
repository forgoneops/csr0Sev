#!/usr/bin/env bun
import { chmodSync, copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const RELEASE_DIR = join(ROOT, "native/src-tauri/target/release");
const BACKUPS_ROOT = join(ROOT, "native/.backups");

const BINARY_NAMES = ["caesar-native", "caesar-shell-server"] as const;

interface PipelineStep {
  id: string;
  stage: 2 | 3 | 4;
  name: string;
  argv: string[];
  skipped?: boolean;
}

interface StepReport {
  id: string;
  stage: number;
  name: string;
  command: string;
  status: "passed" | "failed" | "skipped" | "planned";
  exitCode: number | null;
  durationMs: number;
}

interface SnapshotRecord {
  name: string;
  sourcePath: string;
  backupPath: string;
  mode: number;
}

interface RebuildReport {
  ok: boolean;
  dryRun: boolean;
  skipTests: boolean;
  timestamp: string;
  backupDir: string;
  snapshotted: string[];
  restored: string[];
  failedStep: string | null;
  steps: StepReport[];
}

function formatTimestamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, "-");
}

function parseArgs(argv: string[]): { dryRun: boolean; skipTests: boolean; help: boolean } {
  let dryRun = false;
  let skipTests = false;
  let help = false;

  for (const arg of argv) {
    if (arg === "--dry-run") dryRun = true;
    else if (arg === "--skip-tests") skipTests = true;
    else if (arg === "--help" || arg === "-h") help = true;
    else {
      console.error(`Unknown argument: ${arg}`);
      console.error("Usage: bun tools/self-rebuild.ts [--dry-run] [--skip-tests]");
      process.exit(2);
    }
  }

  return { dryRun, skipTests, help };
}

function buildSteps(skipTests: boolean): PipelineStep[] {
  return [
    {
      id: "step-2a-typecheck",
      stage: 2,
      name: "Typecheck",
      argv: ["bun", "run", "typecheck"],
    },
    {
      id: "step-2b-tests",
      stage: 2,
      name: "Test suite",
      argv: ["bun", "run", "test:all"],
      skipped: skipTests,
    },
    {
      id: "step-2c-gates-no-binary",
      stage: 2,
      name: "Release gates (pre-build, no binary)",
      argv: ["bun", "run", "gates", "--no-binary"],
    },
    {
      id: "step-3-build",
      stage: 3,
      name: "Native build",
      argv: ["bash", "native/build.sh"],
    },
    {
      id: "step-4-gates-full",
      stage: 4,
      name: "Full release gates (including Gate D binary smoke & Gate E brand purity)",
      argv: ["bun", "run", "gates"],
    },
  ];
}

function snapshotBinaries(backupDir: string): SnapshotRecord[] {
  const records: SnapshotRecord[] = [];
  const present = BINARY_NAMES.map((name) => ({
    name,
    sourcePath: join(RELEASE_DIR, name),
  })).filter((item) => existsSync(item.sourcePath));

  if (present.length === 0) {
    return records;
  }

  mkdirSync(backupDir, { recursive: true });
  for (const item of present) {
    const st = statSync(item.sourcePath);
    const backupPath = join(backupDir, item.name);
    copyFileSync(item.sourcePath, backupPath);
    chmodSync(backupPath, st.mode);
    records.push({
      name: item.name,
      sourcePath: item.sourcePath,
      backupPath,
      mode: st.mode,
    });
  }

  return records;
}

function restoreBinaries(records: SnapshotRecord[]): string[] {
  const restored: string[] = [];
  for (const rec of records) {
    if (!existsSync(rec.backupPath)) continue;
    mkdirSync(dirname(rec.sourcePath), { recursive: true });
    copyFileSync(rec.backupPath, rec.sourcePath);
    chmodSync(rec.sourcePath, rec.mode);
    restored.push(rec.name);
  }
  return restored;
}

async function runCommandStep(step: PipelineStep): Promise<StepReport> {
  const command = step.argv.join(" ");
  if (step.skipped) {
    console.log(`[SKIP] ${step.name} (${command})`);
    return {
      id: step.id,
      stage: step.stage,
      name: step.name,
      command,
      status: "skipped",
      exitCode: null,
      durationMs: 0,
    };
  }

  console.log(`\n==> [Stage ${step.stage}] ${step.name}: ${command}`);
  const started = performance.now();
  const proc = Bun.spawn(step.argv, {
    cwd: ROOT,
    stdout: "inherit",
    stderr: "inherit",
  });
  const exitCode = await proc.exited;
  const durationMs = Math.round(performance.now() - started);

  return {
    id: step.id,
    stage: step.stage,
    name: step.name,
    command,
    status: exitCode === 0 ? "passed" : "failed",
    exitCode,
    durationMs,
  };
}

function printReport(report: RebuildReport): void {
  console.log("\nCAESAR Self-Rebuild Report");
  console.log("--------------------------");
  console.log(`Status:     ${report.ok ? (report.dryRun ? "DRY-RUN" : "PASS") : "FAIL (ROLLED BACK)"}`);
  console.log(`Backup dir: ${relative(ROOT, report.backupDir)}`);
  console.log(`Snapshot:   ${report.snapshotted.length > 0 ? report.snapshotted.join(", ") : "none present"}`);
  if (!report.ok) {
    console.log(`Failed at:  ${report.failedStep ?? "unknown"}`);
    console.log(`Restored:   ${report.restored.length > 0 ? report.restored.join(", ") : "none to restore"}`);
  }
  console.log("\nJSON Summary:");
  console.log(JSON.stringify(report, null, 2));
}

async function main(): Promise<void> {
  const { dryRun, skipTests, help } = parseArgs(process.argv.slice(2));
  if (help) {
    console.log("CAESAR Safe Self-Rebuild Pipeline");
    console.log("Usage: bun tools/self-rebuild.ts [--dry-run] [--skip-tests]");
    process.exit(0);
  }

  const timestamp = formatTimestamp(new Date());
  const backupDir = join(BACKUPS_ROOT, timestamp);
  const steps = buildSteps(skipTests);

  if (dryRun) {
    const presentBinaries = BINARY_NAMES.filter((name) => existsSync(join(RELEASE_DIR, name)));
    console.log("CAESAR Safe Self-Rebuild Plan (--dry-run)");
    console.log("=========================================");
    console.log(`Step 1: Snapshot existing binaries into ${relative(ROOT, backupDir)}/`);
    for (const name of BINARY_NAMES) {
      const fullPath = join(RELEASE_DIR, name);
      const present = existsSync(fullPath);
      console.log(`  - ${relative(ROOT, fullPath)} (${present ? "present -> would snapshot" : "absent -> skip"})`);
    }
    for (const step of steps) {
      const label = step.skipped ? "SKIP (--skip-tests)" : "RUN";
      console.log(`Step ${step.stage}: [${label}] ${step.name} -> ${step.argv.join(" ")}`);
    }
    console.log("Rollback policy: On any failure in steps 2-4, restore snapshotted binaries and exit non-zero.");

    const report: RebuildReport = {
      ok: true,
      dryRun: true,
      skipTests,
      timestamp,
      backupDir,
      snapshotted: presentBinaries,
      restored: [],
      failedStep: null,
      steps: steps.map((step) => ({
        id: step.id,
        stage: step.stage,
        name: step.name,
        command: step.argv.join(" "),
        status: step.skipped ? "skipped" : "planned",
        exitCode: null,
        durationMs: 0,
      })),
    };
    printReport(report);
    process.exit(0);
  }

  // Step 1: Snapshot existing release binaries before touching anything.
  console.log(`==> [Stage 1] Snapshotting existing binaries into ${relative(ROOT, backupDir)}/`);
  const snapshots = snapshotBinaries(backupDir);
  if (snapshots.length > 0) {
    console.log(`Backed up: ${snapshots.map((s) => s.name).join(", ")}`);
  } else {
    console.log("No existing release binaries found to snapshot.");
  }

  const stepReports: StepReport[] = [];
  let failedStep: string | null = null;

  for (const step of steps) {
    const result = await runCommandStep(step);
    stepReports.push(result);
    if (result.status === "failed") {
      failedStep = step.id;
      break;
    }
  }

  if (failedStep) {
    console.error(`\n[ROLLBACK] Failure detected at ${failedStep}. Restoring backed-up binaries...`);
    const restored = restoreBinaries(snapshots);
    const report: RebuildReport = {
      ok: false,
      dryRun: false,
      skipTests,
      timestamp,
      backupDir,
      snapshotted: snapshots.map((s) => s.name),
      restored,
      failedStep,
      steps: stepReports,
    };
    printReport(report);
    process.exit(1);
  }

  const report: RebuildReport = {
    ok: true,
    dryRun: false,
    skipTests,
    timestamp,
    backupDir,
    snapshotted: snapshots.map((s) => s.name),
    restored: [],
    failedStep: null,
    steps: stepReports,
  };
  printReport(report);
}

await main();
