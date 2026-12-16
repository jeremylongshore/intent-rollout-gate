/**
 * Coarse, non-sensitive classes for authentication-stage failures
 * (intent-rollout-gate#127). The decision is unchanged — every class blocks —
 * but operators and auditors can see which check refused the evidence.
 *
 * A class and a row index reveal nothing the public verification procedure
 * does not already describe: no paths, key material, certificate contents or
 * OIDC subjects. The underlying error message stays internal.
 *
 * `artifact-missing` means the evidence file is absent; `artifact-format`
 * means a file is present but is not a readable signed artifact set.
 *
 * With a keyed signer, a payload edited after signing and a signature made by
 * a different key that reuses the trusted key hint both surface as
 * `signature-invalid`: the verifier only knows the signature does not verify
 * under the trusted key.
 */
export type VerificationFailureClass =
  | "trust-configuration"
  | "artifact-missing"
  | "artifact-format"
  | "signature-missing"
  | "untrusted-signer"
  | "signature-invalid"
  | "statement-unsupported"
  | "predicate-invalid"
  | "subject-binding"
  | "transparency";

export class VerificationFailure extends Error {
  /**
   * `message` keeps the internal detail for tests and debugging; it is never
   * surfaced in Action reasons. Use {@link VerificationFailure.summary}.
   */
  constructor(
    readonly failureClass: VerificationFailureClass,
    detail: string = failureClass,
    readonly rowIndex: number | null = null,
    options?: { cause?: unknown },
  ) {
    super(detail, options);
    this.name = "VerificationFailure";
  }

  /** Non-sensitive public form: the class and, when known, the row index. */
  summary(): string {
    return this.rowIndex === null
      ? this.failureClass
      : `${this.failureClass} at row ${this.rowIndex}`;
  }

  withRow(rowIndex: number): VerificationFailure {
    return new VerificationFailure(this.failureClass, this.message, rowIndex, {
      cause: this.cause,
    });
  }
}

function detailOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Run one verification phase; tag any untagged failure with its class. */
export function phase<T>(
  failureClass: VerificationFailureClass,
  fn: () => T,
): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof VerificationFailure) throw err;
    throw new VerificationFailure(failureClass, detailOf(err), null, {
      cause: err,
    });
  }
}

/** Async variant for trust preparation. */
export async function phaseAsync<T>(
  failureClass: VerificationFailureClass,
  fn: () => Promise<T>,
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof VerificationFailure) throw err;
    throw new VerificationFailure(failureClass, detailOf(err), null, {
      cause: err,
    });
  }
}
