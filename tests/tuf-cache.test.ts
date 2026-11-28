import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MIRROR_URL } from "@sigstore/tuf";
import { TUFClient } from "@sigstore/tuf/dist/client";

const roots: string[] = [];
function fixture() {
  const cachePath = fs.mkdtempSync(join(tmpdir(), "tuf-seed-atomic-"));
  roots.push(cachePath);
  const folder = join(cachePath, new URL(DEFAULT_MIRROR_URL).host);
  return { cachePath, folder, root: join(folder, "root.json") };
}
function initialize(cachePath: string, forceInit = false) {
  // Construction seeds and parses real embedded TUF metadata, without refresh
  // or target retrieval. No endpoint, verifier or trust-root substitution.
  return new TUFClient({
    cachePath,
    mirrorURL: DEFAULT_MIRROR_URL,
    retry: 0,
    timeout: 1,
    forceCache: false,
    forceInit,
  });
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

describe("actual pinned TUF seed publication", () => {
  it("does not truncate an aliased file substituted after the existence check", () => {
    const f = fixture();
    const canary = join(f.cachePath, "outside-metadata");
    fs.writeFileSync(canary, "retained independent bytes");
    const exists = fs.existsSync;
    let injected = false;
    vi.spyOn(fs, "existsSync").mockImplementation((path) => {
      if (String(path) === f.root && !injected) {
        injected = true;
        // A hard link reproduces the alias-write race without requiring
        // privileged symlink creation on Windows.
        fs.linkSync(canary, f.root);
        return false;
      }
      return exists(path);
    });
    initialize(f.cachePath);
    expect(injected).toBe(true);
    expect(fs.readFileSync(canary, "utf8")).toBe("retained independent bytes");
    const fd = fs.openSync(
      f.root,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0),
    );
    try {
      expect(fs.fstatSync(fd).isFile()).toBe(true);
      const metadata = JSON.parse(fs.readFileSync(fd, "utf8")) as {
        signed: { _type: string };
      };
      expect(metadata.signed._type).toBe("root");
    } finally {
      fs.closeSync(fd);
    }
  });

  it("preserves prior metadata and cleans private staging when replacement fails", () => {
    const f = fixture();
    fs.mkdirSync(f.folder, { recursive: true });
    fs.writeFileSync(f.root, "retained prior metadata");
    vi.spyOn(fs, "renameSync").mockImplementation(() => {
      throw new Error("synthetic replacement failure");
    });
    expect(() => initialize(f.cachePath, true)).toThrow(
      "synthetic replacement failure",
    );
    expect(fs.readFileSync(f.root, "utf8")).toBe("retained prior metadata");
    expect(
      fs
        .readdirSync(f.folder)
        .some((name) => name.startsWith(".sigstore-seed-")),
    ).toBe(false);
  });
});
