// EL-SDK: Claude Agent SDK and `codex app-server` (ADES.md 3.18).
import type { Adapter, AdapterContext } from "../core/contracts.ts";
import { bootout, isRealRun, mainPid, pidsFor, runTool, setenv, waitGone } from "./macos.ts";
import { loadProfile, profileAdapter } from "./profile.ts";

const APP = { bundlePaths: ["/Applications/Threadlines.app"] };
// Squirrel submits this updater job on macOS when an update is staged; booting it out keeps the pinned build.
const SHIPIT = "dev.threadlines.app.ShipIt";
const TERM_TIMEOUT_MS = 30_000;
const TELEMETRY_ENV = "THREADLINES_TELEMETRY_ENABLED";
const AUTO_UPDATE_ENV = "THREADLINES_DISABLE_AUTO_UPDATE";

// When local agent sessions are active (A9 with-sessions or a reset after an interrupted run), before-quit opens a
// "Quit Threadlines?" confirmation dialog (`DesktopLifecycle.ts`, confirmQuitWithRunningAgentSessions). SIGTERM runs
// `quitFromSignal`, which marks quit allowed and runs the same graceful shutdown and app.quit() without prompting.
export async function terminateMain(ctx: AdapterContext): Promise<void> {
  const pid = await mainPid(ctx, APP);
  if (pid === null) return;
  const pids = await pidsFor(ctx, APP);
  try {
    runTool(ctx, ["kill", "-TERM", String(pid)]);
  } catch (error) {
    if (!/no such process/i.test(error instanceof Error ? error.message : String(error))) throw error;
    return;
  }
  const alive = await waitGone(ctx, pids.length > 0 ? pids : [pid], TERM_TIMEOUT_MS);
  if (!ctx.dryRun) {
    const list = alive.length === 0 ? "none" : alive.join(",");
    ctx.log(`quit: Threadlines after TERM to ${pid}, still alive after ${TERM_TIMEOUT_MS / 1000} s: ${list}`);
  }
}

export function createThreadlinesAdapter(): Adapter {
  const adapter = profileAdapter({
    id: "threadlines",
    name: "Threadlines",
    family: "EL-SDK",
    agents: ["claude", "codex"],
    appName: "Threadlines",
    bundleId: "dev.threadlines.app",
    drive: "cli",
    dataDirs: ["~/.threadlines", "~/Library/Application Support/threadlines"],
    launchAgents: [SHIPIT],
    vendorDirs: ["~/.threadlines"],
    teamId: "675AB6T484",
  });

  const { reset: resetProfile, launch: launchProfile, quit: quitProfile } = adapter;

  adapter.reset = async (ctx) => {
    isRealRun(ctx);
    if (loadProfile("threadlines") !== null) {
      bootout(ctx, SHIPIT);
      await terminateMain(ctx);
    }
    await resetProfile(ctx);
  };

  adapter.launch = async (ctx) => {
    isRealRun(ctx);
    if (loadProfile("threadlines") !== null) {
      setenv(ctx, TELEMETRY_ENV, "false");
      setenv(ctx, AUTO_UPDATE_ENV, "1");
    }
    return launchProfile(ctx);
  };

  adapter.quit = async (ctx) => {
    isRealRun(ctx);
    if (loadProfile("threadlines") !== null) {
      bootout(ctx, SHIPIT);
      await terminateMain(ctx);
    }
    await quitProfile(ctx);
  };

  return adapter;
}

export const threadlines = createThreadlinesAdapter();
