import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as core from "@actions/core";

const folders: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const folder of folders.splice(0))
    fs.rmSync(folder, { recursive: true, force: true });
});
function outputFile() {
  const folder = fs.mkdtempSync(join(tmpdir(), "actual-actions-output-"));
  folders.push(folder);
  const path = join(folder, "output");
  vi.stubEnv("GITHUB_OUTPUT", path);
  return { folder, path };
}
describe("actual pinned Actions SDK output", () => {
  it("appends to the existing runner file", () => {
    const f = outputFile();
    fs.writeFileSync(f.path, "prior\n");
    core.setOutput("decision", "allow");
    const bytes = fs.readFileSync(f.path, "utf8");
    expect(bytes).toMatch(/^prior\n/);
    expect(bytes).toContain("decision<<ghadelimiter_");
    expect(bytes).toContain("\nallow\n");
  });
  it("refuses a missing runner file without creating it", () => {
    const f = outputFile();
    expect(() => core.setOutput("decision", "allow")).toThrow(/ENOENT/);
    expect(fs.readdirSync(f.folder)).toEqual([]);
  });
  it.skipIf(process.platform === "win32")(
    "refuses a substituted output symlink",
    () => {
      const f = outputFile();
      const canary = join(f.folder, "independent");
      fs.writeFileSync(canary, "retained bytes");
      fs.symlinkSync(canary, f.path);
      expect(() => core.setOutput("decision", "allow")).toThrow(/ELOOP/);
      expect(fs.readFileSync(canary, "utf8")).toBe("retained bytes");
    },
  );
});

it("binds the actual HTTP client's WebSocket handshake to the immutable RFC GUID", () => {
  // A separate process loads the mutated constants before the actual client.
  // A real loopback upgrade checks wire interoperability; no verifier is mocked.
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
const http=createRequire(new URL('../../http-client/lib/index.js',import.meta.resolve('@actions/core')));
const client=createRequire(http.resolve('undici'));
client('./lib/web/websocket/constants').uid='mutable-export-is-not-the-protocol-guid';
const {WebSocket}=http('undici');
const sockets=new Set();
const server=createServer();
server.on('connection',socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));});
server.on('upgrade',(req,socket)=>{
 const accept=createHash('sha1').update(req.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
 socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: '+accept+'\\r\\n\\r\\n');
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
try {
 await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(new Error('handshake timeout')),3000);
  const ws=new WebSocket('ws://127.0.0.1:'+server.address().port);
  ws.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});
  ws.addEventListener('error',()=>{clearTimeout(timer);reject(new Error('RFC handshake rejected'));},{once:true});
 });
} finally {for(const socket of sockets)socket.destroy();await new Promise(resolve=>server.close(resolve));}
`,
    ],
    { cwd: process.cwd(), timeout: 10_000, stdio: "pipe" },
  );
});
