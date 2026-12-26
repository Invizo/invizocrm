/** Errors that people may read. Anything else becomes a general message, and its details stay in the server log. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** The same answer for a record that does not exist and one the person may not see. */
export const notFound = (what = "This record") => new ApiError(404, "not_found", `${what} was not found.`);
export const forbidden = (message = "You do not have permission to do this.") => new ApiError(403, "forbidden", message);
export const invalid = (message: string, fields?: Record<string, string>) =>
  new ApiError(422, "invalid", message, fields && { fields });
export const conflict = (code: string, message: string, details?: Record<string, unknown>) =>
  new ApiError(409, code, message, details);
