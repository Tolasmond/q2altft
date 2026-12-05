// Settings live in config.json next to package.json (ignored by git), and can be
// overridden on the command line: --device <url> --port <n> --no-open --dev

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG_FILE = path.join(APP_DIR, "config.json");

function readVersion(): string {
  try {
    return JSON.parse(fs.readFileSync(path.join(APP_DIR, "package.json"), "utf8")).version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export const APP_VERSION = readVersion();

/** MusicBrainz asks every app to name itself and give a way to reach its maintainers. */
export const USER_AGENT = `Q2Transfer/${APP_VERSION} ( https://github.com/Tolasmond/q2altft )`;

export interface Config {
  deviceUrl: string; // "" means not set: the browser asks for one
  port: number;
  /** Look up missing album covers online (MusicBrainz, iTunes). Defaults to on. */
  onlineArtwork?: boolean;
}

export interface Options extends Config {
  open: boolean;
  dev: boolean;
}

/** The address the Q2 uses for Wi-Fi transfer. Change it in Settings if yours differs. */
export const DEFAULT_DEVICE_URL = "http://192.168.4.37:8888";

const DEFAULTS: Config = { deviceUrl: DEFAULT_DEVICE_URL, port: 8890 };

/**
 * Accepts "192.168.1.5", "192.168.1.5:8888" or "http://192.168.1.5:8888/" and
 * returns "http://192.168.1.5:8888". Throws on anything else.
 */
export function normalizeDeviceUrl(input: string): string {
  let s = input.trim();
  if (!s) return "";
  if (!/^[a-z]+:\/\//i.test(s)) s = "http://" + s;
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    throw new Error("That doesn't look like an address. Try something like 192.168.1.20:8888");
  }
  if (url.protocol !== "http:") throw new Error("The player only speaks plain http://");
  if (!url.port) url.port = "8888";
  return `http://${url.hostname}:${url.port}`;
}

function readFile(): Partial<Config> {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
  } catch {
    return {};
  }
}

export function loadOptions(argv: string[]): Options {
  const file = readFile();
  const opts: Options = {
    deviceUrl: typeof file.deviceUrl === "string" ? file.deviceUrl : DEFAULTS.deviceUrl,
    port: Number.isInteger(file.port) ? (file.port as number) : DEFAULTS.port,
    onlineArtwork: file.onlineArtwork !== false,
    open: true,
    dev: false,
  };
  if (process.env.Q2_DEVICE) opts.deviceUrl = process.env.Q2_DEVICE;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--device") opts.deviceUrl = argv[++i] ?? "";
    else if (a === "--port") opts.port = Number(argv[++i]);
    else if (a === "--no-open") opts.open = false;
    else if (a === "--dev") opts.dev = true;
    else if (a === "--help" || a === "-h") {
      console.log("Usage: npm start -- [--device <address>] [--port <n>] [--no-open]");
      process.exit(0);
    }
  }
  try {
    opts.deviceUrl = normalizeDeviceUrl(opts.deviceUrl);
  } catch {
    console.warn(`Ignoring invalid device address "${opts.deviceUrl}", using ${DEFAULT_DEVICE_URL}.`);
    opts.deviceUrl = DEFAULT_DEVICE_URL;
  }
  if (!Number.isInteger(opts.port) || opts.port < 1 || opts.port > 65535) opts.port = DEFAULTS.port;
  return opts;
}

export function saveConfig(patch: Partial<Config>): void {
  const next = { ...readFile(), ...patch };
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2) + "\n");
}
