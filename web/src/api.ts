export class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  return send<T>(path, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? null : JSON.stringify(body),
  });
}

/** A request whose body is not JSON, such as a part of a video. */
export async function send<T>(path: string, init: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { credentials: 'same-origin', ...init });
  } catch {
    if (init.signal?.aborted) throw new RequestError(0, 'stopped', 'Stopped.');
    throw new RequestError(0, 'network', 'No connection. Check your network and try again.');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) {
    throw new RequestError(
      response.status,
      data?.error?.code ?? 'unknown',
      data?.error?.message ?? 'The server did not answer correctly. Try again.',
    );
  }
  return data as T;
}

export const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : 'Something went wrong. Try again.';
