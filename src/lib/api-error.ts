/** The server's own message for a failed request, or `fallback` when it sent none. */
export async function apiError(res: Response, fallback: string): Promise<string> {
  try {
    const { error } = (await res.json()) as { error?: unknown };
    if (typeof error === 'string' && error) return error;
  } catch { /* no JSON body */ }
  return `${fallback} ${res.status}`;
}
