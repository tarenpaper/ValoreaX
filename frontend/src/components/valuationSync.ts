import { api, ApiError } from "../api/client";

/**
 * Sync a company's drug models from its latest 10-K without letting a failure hide the
 * valuation. A sync can fail or time out (it may call Gemini over the whole filing); the
 * models stored by the last successful sync can still be valued, so the problem is
 * returned for display instead of thrown.
 */
export async function syncForValuation(ticker: string): Promise<{ warnings: string[]; problem: string | null }> {
  try {
    const sync = await api.syncDrugs(ticker);
    return { warnings: sync.warnings, problem: null };
  } catch (e) {
    return { warnings: [], problem: e instanceof ApiError ? e.message : String(e) };
  }
}
