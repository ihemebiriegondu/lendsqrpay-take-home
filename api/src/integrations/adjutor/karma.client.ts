import axios, { isAxiosError } from 'axios';
import { config } from '../../config';
import { logger } from '../../lib/logger';
import { clock } from '../../lib/clock';

export interface KarmaResult {
  identity: string;
  blacklisted: boolean;
  reason: string | null;
  checkedAt: string;
}

interface KarmaResponse {
  status: string;
  message: string;
  data: { karma_identity: string; reason: string | null } | null;
}

const LOOKUP_TIMEOUT_MS = 4_000;
const RESULT_MAX_AGE_MS = 60 * 60 * 1000;

const http = axios.create({
  baseURL: config.adjutor.baseUrl,
  headers: { Authorization: `Bearer ${config.adjutor.apiKey}`, Accept: 'application/json' },
  timeout: LOOKUP_TIMEOUT_MS,
});

const lookups = new Map<string, KarmaResult>();

function isCurrent(result: KarmaResult): boolean {
  return clock.now().getTime() - Date.parse(result.checkedAt) <= RESULT_MAX_AGE_MS;
}

export async function checkKarma(identity: string): Promise<KarmaResult> {
  const cached = lookups.get(identity);
  if (cached && isCurrent(cached)) {
    return cached;
  }

  let result: KarmaResult;
  try {
    const { data } = await http.get<KarmaResponse>(`/verification/karma/${encodeURIComponent(identity)}`);
    result = {
      identity,
      blacklisted: Boolean(data.data),
      reason: data.data?.reason ?? null,
      checkedAt: clock.now().toISOString(),
    };
  } catch (error) {
    if (isAxiosError(error) && error.response?.status === 404) {
      result = { identity, blacklisted: false, reason: null, checkedAt: clock.now().toISOString() };
    } else {
      logger.error({ err: error, identity }, 'karma lookup failed');
      throw error;
    }
  }

  lookups.set(identity, result);
  return result;
}
