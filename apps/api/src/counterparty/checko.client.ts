import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export type CheckoAnswer = {
  ok: boolean;
  data?: unknown;
  message?: string;
  // Checko could not find the company or entrepreneur.
  notFound?: boolean;
  // Requests Checko may bill for this call: answers with HTTP 200.
  requests: number;
};

const BASE_URL = 'https://api.checko.ru/v2/';
const TIMEOUT_MS = 20_000;

/**
 * Thin client for the Checko API (https://checko.ru/integration/api).
 *
 * The key lives only in the environment (CHECKO_API_KEY): it is never returned,
 * logged or stored, and it is cut out of any error text.
 */
@Injectable()
export class CheckoClient {
  // What Checko reported as the key's successful requests today, from the last answer.
  lastTodayRequestCount?: number;
  lastBalance?: number;

  constructor(private readonly configService: ConfigService) {}

  private get key() {
    return (this.configService.get<string>('CHECKO_API_KEY') ?? '').trim();
  }

  isConfigured() {
    return this.key.length > 0;
  }

  async get(method: string, params: Record<string, string>): Promise<CheckoAnswer> {
    const key = this.key;
    const url = new URL(method, BASE_URL);
    url.searchParams.set('key', key);

    for (const [name, value] of Object.entries(params)) {
      url.searchParams.set(name, value);
    }

    const hide = (text: string) => (key ? text.split(key).join('***') : text);

    try {
      const response = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'crm-counterparty-check/1.0' },
        signal: AbortSignal.timeout(TIMEOUT_MS)
      });
      const requests = response.status === 200 ? 1 : 0;
      const body = (await response.json().catch(() => undefined)) as
        | { data?: unknown; meta?: { status?: string; message?: string; today_request_count?: number; balance?: number } }
        | undefined;
      const meta = body?.meta;

      if (typeof meta?.today_request_count === 'number') {
        this.lastTodayRequestCount = meta.today_request_count;
      }

      if (typeof meta?.balance === 'number') {
        this.lastBalance = meta.balance;
      }

      if (response.status === 200 && meta?.status === 'ok') {
        return { ok: true, data: body?.data, requests };
      }

      const message = hide(
        [response.status === 200 ? undefined : `HTTP ${response.status}`, meta?.message].filter(Boolean).join(': ') ||
          'Checko не вернул данных'
      ).slice(0, 500);

      return { ok: false, message, notFound: /не найден|not found/i.test(message), requests };
    } catch (error) {
      return { ok: false, message: hide(`Checko недоступен: ${(error as Error).message}`).slice(0, 500), requests: 0 };
    }
  }
}
