import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resetMacosRunner, setMacosRunner } from "../adapters/macos.ts";
import { createThreadlinesAdapter, terminateMain, threadlines } from "../adapters/threadlines.ts";
import type { NativeProc } from "../core/contracts.ts";
import { captureContext, fakeRunner } from "./adapters-fake.ts";
import { validProfile } from "./adapters-profile-fixture.ts";

let tempProfilesDir: string | null = null;
const savedProfilesEnv = process.env.ADEMARK_PROFILES;

afterEach(() => {
  resetMacosRunner();
  if (savedProfilesEnv === undefined) delete process.env.ADEMARK_PROFILES;
  else process.env.ADEMARK_PROFILES = savedProfilesEnv;
  if (tempProfilesDir !== null) {
    rmSync(tempProfilesDir, { recursive: true, force: true });
    tempProfilesDir = null;
  }
});

function proc(pid: number, ppid: number, path: string): NativeProc {
  return { pid, ppid, path, name: path.split("/").pop()!, responsible_pid: null };
}

function writeFixtureProfile(): void {
  tempProfilesDir = mkdtempSync(join(tmpdir(), "ademark-threadlines-profile-"));
  const profile = validProfile();
  profile.ade = "threadlines";
  profile.app = {
    path: "/Applications/Threadlines.app",
    version: "0.13.2",
    bundleSha256: null,
    processNames: ["Threadlines", "Threadlines Helper"],
  };
  profile.calibration.appName = "Threadlines";
  profile.calibration.bundleId = "dev.threadlines.app";
  profile.calibration.dataDirs = ["~/.threadlines", "~/Library/Application Support/threadlines"];
  profile.calibration.launchAgents = ["dev.threadlines.app.ShipIt"];
  profile.login = { kind: "agent-cli", files: [], signIn: null };
  profile.reset = { seeds: [".threadlines/userdata/settings.json"], jsonKeys: [] };
  profile.steps.afterLaunch = [];
  profile.steps.openProject = [];
  profile.steps.configure = { claude: [], codex: [] };
  profile.timed.launch = [{ kind: "open", bundleId: "dev.threadlines.app" }];
  profile.processes = {
    vendorDirs: ["~/.threadlines"],
    launchAgentLabels: ["dev.threadlines.app.ShipIt"],
    teamId: "675AB6T484",
    agentExecutables: ["claude", "codex"],
  };
  profile.orchestrationTrigger = { notCalibrated: "find C1 trigger in pilot" };
  writeFileSync(join(tempProfilesDir, "threadlines.json"), JSON.stringify(profile, null, 2));
  process.env.ADEMARK_PROFILES = tempProfilesDir;
}

describe("Threadlines adapter", () => {
  test("uncalibrated methods throw before running any side effects", async () => {
    const runner = fakeRunner("ademark");
    setMacosRunner(runner);
    const { ctx, lines } = captureContext({ dryRun: true });
    await expect(threadlines.reset(ctx)).rejects.toThrow("not calibrated: reset");
    await expect(threadlines.launch(ctx)).rejects.toThrow("not calibrated: launch");
    await expect(threadlines.quit(ctx)).rejects.toThrow("not calibrated: quit");
    expect(lines).toEqual([]);
    expect(runner.commands).toEqual([]);
  });

  test("terminateMain sends SIGTERM to the main Threadlines process and skips SIGKILL", async () => {
    const main = proc(700, 1, "/Applications/Threadlines.app/Contents/MacOS/Threadlines");
    const helper = proc(701, 700, "/Applications/Threadlines.app/Contents/Frameworks/Threadlines Helper.app/Contents/MacOS/Threadlines Helper");
    let alive = [main, helper];
    const runner = fakeRunner("ademark", {
      procs: async () => alive,
      run: (argv) => {
        runner.commands.push(argv);
        if (argv[0] === "kill") alive = [];
        return { code: 0, stdout: "", stderr: "" };
      },
    });
    setMacosRunner(runner);
    const { ctx } = captureContext({ dryRun: false });
    await terminateMain(ctx);
    expect(runner.commands).toContainEqual(["kill", "-TERM", "700"]);
    expect(runner.commands.some((argv) => argv.includes("-9"))).toBe(false);
  });

  test("terminateMain ignores a process that exits before kill runs", async () => {
    let calls = 0;
    const runner = fakeRunner("ademark", {
      procs: async () => (calls++ === 0 ? [proc(700, 1, "/Applications/Threadlines.app/Contents/MacOS/Threadlines")] : []),
      run: (argv) =>
        argv[0] === "kill"
          ? { code: 1, stdout: "", stderr: "kill: 700: No such process" }
          : { code: 0, stdout: "", stderr: "" },
    });
    setMacosRunner(runner);
    const { ctx } = captureContext({ dryRun: false });
    await expect(terminateMain(ctx)).resolves.toBeUndefined();
  });

  test("calibrated launch sets telemetry and auto-update env flags and quit boots out ShipIt before TERM", async () => {
    writeFixtureProfile();
    const adapter = createThreadlinesAdapter();
    const runner = fakeRunner("ademark");
    setMacosRunner(runner);

    const launchCapture = captureContext({ dryRun: true, env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:8787" } });
    await adapter.launch(launchCapture.ctx);
    expect(launchCapture.lines).toContain("plan: setenv THREADLINES_TELEMETRY_ENABLED=false");
    expect(launchCapture.lines).toContain("plan: setenv THREADLINES_DISABLE_AUTO_UPDATE=1");

    const quitCapture = captureContext({ dryRun: true });
    await adapter.quit(quitCapture.ctx);
    expect(quitCapture.lines[0]).toMatch(/^plan: bootout gui\/\d+\/dev\.threadlines\.app\.ShipIt$/);
    expect(quitCapture.lines[1]).toContain("plan: mainPid");
    expect(runner.commands).toEqual([]);
  });
});
