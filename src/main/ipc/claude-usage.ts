import { ipcMain } from 'electron';
import fs from 'fs';
import path from 'path';
import https from 'https';
import type { ClaudeUsageData } from '@shared/types';

let cachedData: ClaudeUsageData | null = null;
const CACHE_TTL = 30_000;

function findOAuthToken(): string | null {
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN) return process.env.CLAUDE_CODE_OAUTH_TOKEN;

  const paths: string[] = [];
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) paths.push(path.join(localAppData, 'Claude Code', 'credentials.json'));

  const home = process.env.USERPROFILE || process.env.HOME || '';
  if (home) paths.push(path.join(home, '.claude', '.credentials.json'));

  for (const credPath of paths) {
    try {
      const raw = fs.readFileSync(credPath, 'utf-8');
      const creds = JSON.parse(raw);
      const token = creds?.claudeAiOauth?.accessToken;
      if (token) return token;
    } catch {
      // continue
    }
  }
  return null;
}

function fetchUsageApi(token: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: 'api.anthropic.com',
        path: '/api/oauth/usage',
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'anthropic-beta': 'oauth-2025-04-20',
          'User-Agent': 'mekan-terminal/1.0',
        },
        timeout: 5000,
      },
      (res) => {
        let body = '';
        res.on('data', (chunk: Buffer) => (body += chunk.toString()));
        res.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch {
            reject(new Error('Invalid JSON'));
          }
        });
      },
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Timeout'));
    });
    req.end();
  });
}

function readModel(): string | null {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const settingsPath = path.join(home, '.claude', 'settings.json');
  try {
    const raw = fs.readFileSync(settingsPath, 'utf-8');
    const settings = JSON.parse(raw);
    return settings?.model ?? null;
  } catch {
    return null;
  }
}

export function register() {
  ipcMain.handle('claude-usage:fetch', async (): Promise<ClaudeUsageData | null> => {
    if (cachedData && Date.now() - cachedData.fetchedAt < CACHE_TTL) {
      return cachedData;
    }

    const token = findOAuthToken();
    if (!token) return null;

    try {
      const data = (await fetchUsageApi(token)) as Record<string, Record<string, unknown>>;
      console.log('[claude-usage-api]', JSON.stringify(data).slice(0, 1000));
      if (!data?.five_hour) return cachedData;

      const model = readModel();

      cachedData = {
        fiveHour: {
          utilization: Math.floor(Number(data.five_hour?.utilization ?? 0)),
          resetsAt: (data.five_hour?.resets_at as string) ?? null,
        },
        sevenDay: {
          utilization: Math.floor(Number(data.seven_day?.utilization ?? 0)),
          resetsAt: (data.seven_day?.resets_at as string) ?? null,
        },
        extraUsage: {
          enabled: Boolean(data.extra_usage?.is_enabled),
          usedCredits: data.extra_usage?.used_credits != null ? Number(data.extra_usage.used_credits) : null,
          monthlyLimit: data.extra_usage?.monthly_limit != null ? Number(data.extra_usage.monthly_limit) : null,
          utilization: Math.floor(Number(data.extra_usage?.utilization ?? 0)),
        },
        model,
        fetchedAt: Date.now(),
      };

      return cachedData;
    } catch {
      return cachedData;
    }
  });
}
