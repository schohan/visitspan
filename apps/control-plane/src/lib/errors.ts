export class HttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, message: string, code: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
  }
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export function jsonError(status: number, error: string, code: string): Response {
  return json({ error, code }, status);
}

export function rethrowDuplicate(error: unknown, message: string, code: string): never {
  if (typeof error === "object" && error !== null && "code" in error && (error as { code?: number }).code === 11000) {
    throw new HttpError(409, message, code);
  }
  throw error;
}

export function safeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "unexpected";
  if (message.includes("mongodb://") || message.includes("mongodb+srv://")) return "database_error";
  return message;
}
