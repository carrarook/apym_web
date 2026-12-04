export class ApymFeePolicyForwardError extends Error {
  constructor(readonly status: number, readonly code: string, readonly responsePayload?: unknown) {
    super(code);
    this.name = "ApymFeePolicyForwardError";
  }
}
