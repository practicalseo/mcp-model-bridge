// A scripted setup must not stall when its input is a pipe. A command started by runLive
// used to inherit that pipe; when the pipe stayed open (as it does while a driver waits to
// answer later questions), the command waited on it. On Windows this stalled the
// `wrangler deploy` inside `npm run setup` until the parent process was killed.
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { liveInput } from "../scripts/lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

describe("runLive input", () => {
  it("shares the terminal when there is one, and gives no input otherwise", () => {
    expect(liveInput({ isTTY: true })).toBe("inherit");
    expect(liveInput({ isTTY: false })).toBe("ignore");
    expect(liveInput({})).toBe("ignore");
  });

  it("does not stall after a question was answered through a pipe that stays open", async () => {
    const child = spawn(process.execPath, [path.join(here, "fixtures", "prompt-then-run-live.mjs")], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    child.stdin.write("y\n"); // answer the question, but keep the pipe open, as a test driver does
    const code = await new Promise((resolve) => {
      const timer = setTimeout(() => { child.kill(); resolve("timed out"); }, 8000);
      child.on("close", (c) => { clearTimeout(timer); resolve(c); });
    });
    child.stdin.destroy();
    expect(code).toBe(0);
    expect(out).toContain("child-input-ended");
    expect(out).toContain("answer=y status=0");
  }, 15000);
});
