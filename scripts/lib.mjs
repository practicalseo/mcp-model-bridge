// Shared helpers for the scripts. Nothing here prints a credential.
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEV_VARS = path.join(ROOT, ".dev.vars");
/** Local, git-ignored state for your deployment: bridge credentials and the Worker's address. */
export const STATE_DIR = path.join(ROOT, ".bridge");
export const CREDENTIALS_FILE = path.join(STATE_DIR, "credentials.json");
export const URL_FILE = path.join(STATE_DIR, "url");
/** Which Cloudflare account and Worker this folder last deployed to (no account ID is stored). */
export const RECORD_FILE = path.join(STATE_DIR, "deployment.json");
export const LOCAL_BASE = `http://127.0.0.1:${Number(process.env.BRIDGE_PORT || 8790)}`;
export const IS_WINDOWS = process.platform === "win32";

/** Every bridge credential, by the name of the Worker secret that holds it. */
export const CREDENTIAL_NAMES = [
  "CLAUDE_PATH_SECRET",
  "CLAUDE_BEARER_TOKEN",
  "CHATGPT_PATH_SECRET",
];

export const PROVIDERS = {
  openai: { secret: "OPENAI_API_KEY", prefix: "sk-", label: "OpenAI", keysUrl: "https://platform.openai.com/api-keys", tool: "ask_chatgpt" },
  anthropic: { secret: "ANTHROPIC_API_KEY", prefix: "sk-ant-", label: "Anthropic", keysUrl: "https://console.anthropic.com/settings/keys", tool: "ask_claude" },
};

/** A fresh random credential: 64 hex characters. */
export const newCredential = () => crypto.randomBytes(32).toString("hex");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function parseEnvFile(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const eq = line.indexOf("=");
    if (eq < 1 || line.trim().startsWith("#")) continue;
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
  }
  return out;
}

export function fail(message) {
  console.error(message);
  process.exit(1);
}

/** Reads the saved bridge credentials, or an empty object. */
export function readCredentials() {
  return fs.existsSync(CREDENTIALS_FILE) ? JSON.parse(fs.readFileSync(CREDENTIALS_FILE, "utf8")) : {};
}

export function writeCredentials(creds) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(CREDENTIALS_FILE, JSON.stringify(creds, null, 2), { mode: 0o600 });
}

/** Target = where a script points: the local dev server or your deployed Worker. */
export function loadTarget(deployed) {
  let label, base, creds, hasModelKeys = false;
  if (deployed) {
    if (!fs.existsSync(CREDENTIALS_FILE) || !fs.existsSync(URL_FILE)) fail("No deployment found. Run `npm run setup` first.");
    creds = readCredentials();
    base = fs.readFileSync(URL_FILE, "utf8").trim();
    label = "deployed Worker";
  } else {
    creds = parseEnvFile(DEV_VARS);
    hasModelKeys = Boolean(creds.OPENAI_API_KEY || creds.ANTHROPIC_API_KEY);
    base = LOCAL_BASE;
    label = "local dev server";
  }
  const missing = CREDENTIAL_NAMES.filter((n) => !creds[n]);
  if (missing.length) {
    fail(`Credentials are missing (${missing.join(", ")}). Run ${deployed ? "`npm run setup`" : "`npm run dev:secret`"} first.`);
  }
  const all = CREDENTIAL_NAMES.map((n) => creds[n]);
  return { label, base, creds, all, hasModelKeys };
}

/** Replaces every occurrence of the given credentials in text before it is printed. */
export function redact(text, ...credentials) {
  let out = String(text);
  for (const c of credentials) if (c) out = out.split(c).join("<redacted>");
  return out;
}

/** Runs a shell command and returns { status, output }. Output is captured, not shown. */
export function run(command, input) {
  const result = spawnSync(command, { shell: true, encoding: "utf8", cwd: ROOT, input });
  return { status: result.status ?? 1, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

/**
 * What a command run by runLive reads as its input. In a terminal it shares the keyboard,
 * so a tool such as Wrangler can still ask a question. When this script's input is not a
 * terminal (a pipe, a file or an automated run), the command gets no input at all: on
 * Windows, a command that inherits a pipe this script has already read from can wait
 * until that pipe closes, so a scripted `setup` could stall before deploying.
 */
export const liveInput = (stdin = process.stdin) => (stdin.isTTY ? "inherit" : "ignore");

/** Runs a shell command, showing its output live while also capturing it. */
export function runLive(command) {
  return new Promise((resolve) => {
    const child = spawn(command, { shell: true, cwd: ROOT, stdio: [liveInput(), "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (d) => { output += d; process.stdout.write(d); });
    child.stderr.on("data", (d) => { output += d; process.stderr.write(d); });
    child.on("close", (status) => resolve({ status: status ?? 1, output }));
  });
}

/** Stops a child process and everything it started. */
export function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (IS_WINDOWS) spawnSync(`taskkill /pid ${child.pid} /T /F`, { shell: true });
  else child.kill("SIGTERM");
}

/** Reads one line from the keyboard. With hidden=true, nothing typed or pasted is shown. */
export function prompt(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    process.stdout.write(question);
    const stdin = process.stdin;
    const raw = hidden && stdin.isTTY;
    if (raw) stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          if (raw) stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          if (raw) process.stdout.write("\n");
          return resolve(value.trim());
        }
        if (ch === "\u0003") { process.stdout.write("\nCancelled.\n"); process.exit(1); } // Ctrl+C
        if (ch === "\u0008" || ch === "\u007f") value = value.slice(0, -1);
        // Other control characters are never part of an answer. Some Windows consoles
        // send one for Ctrl+V instead of pasting, which would silently corrupt a key.
        else if (ch >= " ") value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

export async function confirm(question) {
  const answer = (await prompt(`${question} (y/N): `)).toLowerCase();
  return answer === "y" || answer === "yes";
}

/** Puts text on the clipboard without printing it. Returns true on success. */
export function copyToClipboard(text) {
  const tool = IS_WINDOWS ? "clip" : process.platform === "darwin" ? "pbcopy" : "xclip -selection clipboard";
  return spawnSync(tool, { shell: true, input: text }).status === 0;
}
