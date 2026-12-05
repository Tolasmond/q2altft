// Entry point: starts the local server on 127.0.0.1 and opens the browser.

import http from "node:http";
import { spawn } from "node:child_process";
import { createApp } from "./api.ts";
import { loadOptions } from "./config.ts";
import { Q2Device } from "./device.ts";

const opts = loadOptions(process.argv.slice(2));
const device = new Q2Device(() => opts.deviceUrl);
const handle = createApp(device, opts);

const server = http.createServer((req, res) => void handle(req, res));
server.requestTimeout = 0; // uploads of big files can take a long time
server.headersTimeout = 30_000;

function listen(port: number, attemptsLeft: number) {
  server.once("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE" && attemptsLeft > 0 && !opts.dev) {
      listen(port + 1, attemptsLeft - 1);
    } else {
      console.error(`Couldn't start the server on port ${port}: ${err.message}`);
      process.exit(1);
    }
  });
  server.listen(port, "127.0.0.1", () => {
    opts.port = port;
    const url = `http://localhost:${port}`;
    console.log("");
    console.log("  Q2 Transfer is running.");
    console.log(`  Open ${url} in your browser.`);
    console.log(opts.deviceUrl ? `  Player: ${opts.deviceUrl}` : "  Player: not set yet (you'll be asked in the browser)");
    console.log("  Press Ctrl+C to stop.");
    console.log("");
    if (opts.open) openBrowser(url);
  });
}

function openBrowser(url: string) {
  const [cmd, args] =
    process.platform === "win32" ? ["cmd", ["/c", "start", "", url]]
    : process.platform === "darwin" ? ["open", [url]]
    : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true, windowsHide: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    /* the URL is printed above */
  }
}

process.on("SIGINT", () => {
  console.log("\n  Stopped.");
  process.exit(0);
});

listen(opts.port, 10);
