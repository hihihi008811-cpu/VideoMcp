export class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? null : JSON.stringify(body),
    });
  } catch {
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
