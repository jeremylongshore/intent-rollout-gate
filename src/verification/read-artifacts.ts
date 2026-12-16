import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { VerificationFailure } from "./failure";
import { MAX_ARTIFACT_BYTES } from "./verify-artifacts";

/** Open the evidence file; an absent file is missing evidence, not bad format. */
function openEvidence(path: string): number {
  try {
    // O_NONBLOCK prevents a path raced to a FIFO from blocking before fstat.
    return openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR")
      throw new VerificationFailure(
        "artifact-missing",
        "signed artifact set does not exist",
        null,
        { cause: err },
      );
    throw err;
  }
}

/** Bounded descriptor read; never allocates the untrusted file's reported size. */
export function readSignedArtifacts(path: string): Buffer {
  const fd = openEvidence(path);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile())
      throw new Error("signed artifact input must be a regular file");
    if (stat.size > MAX_ARTIFACT_BYTES)
      throw new Error("signed artifact set exceeds size limit");
    const buffer = Buffer.alloc(MAX_ARTIFACT_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null);
      if (count === 0) break;
      length += count;
    }
    if (length > MAX_ARTIFACT_BYTES)
      throw new Error("signed artifact set exceeds size limit");
    return buffer.subarray(0, length);
  } finally {
    closeSync(fd);
  }
}
