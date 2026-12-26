import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const BOOTSTRAPPED_ADMIN_EMAIL = 'mdsalikanwar2001@gmail.com';
export const BOOTSTRAPPED_ADMIN_EMAILS = [
  'mdsalikanwar2001@gmail.com',
  'aakif70700@gmail.com',
];

let clientInstance: SupabaseClient | null = null;
let initPromise: Promise<SupabaseClient> | null = null;
let configError: string | null = null;

function cleanEnvValue(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let v = raw.trim();
  if (
    (v.startsWith('"') && v.endsWith('"')) ||
    (v.startsWith("'") && v.endsWith("'"))
  ) {
    v = v.slice(1, -1).trim();
  }
  return v;
}

function normalizeSupabaseUrl(raw: unknown): string {
  return cleanEnvValue(raw).replace(/\/+$/, '');
}

function isSecretKey(key: string): boolean {
  if (!key) return false;
  if (key.startsWith('sb_secret_')) return true;
  const parts = key.split('.');
  if (parts.length === 3) {
    try {
      const normalized = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const payload = JSON.parse(atob(normalized)) as { role?: string };
      if (payload.role === 'service_role') return true;
    } catch {
      // Ignore malformed JWT payloads
    }
  }
  return false;
}

function isValidSupabaseUrl(url: string): boolean {
  if (!url) return false;
  if (/PASTE-KARO-YAHA|your-project|example\.supabase\.co/i.test(url)) return false;
  return /^https:\/\/[a-z0-9-]{20,}\.supabase\.co$/i.test(url);
}

function validateConfig(
  rawUrl: unknown,
  rawKey: unknown,
  sourceLabel: string,
): { url: string; anonKey: string; error: string | null } {
  const url = normalizeSupabaseUrl(rawUrl);
  const anonKey = cleanEnvValue(rawKey);

  if (!url && !anonKey) {
    return {
      url: '',
      anonKey: '',
      error: `Missing VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (${sourceLabel}).`,
    };
  }
  if (!url) {
    return {
      url: '',
      anonKey: '',
      error: `Missing VITE_SUPABASE_URL (${sourceLabel}). Set your https://<20-char-project-id>.supabase.co URL.`,
    };
  }
  if (!isValidSupabaseUrl(url)) {
    return {
      url: '',
      anonKey: '',
      error: `Invalid VITE_SUPABASE_URL "${url}" (${sourceLabel}). Supabase project URL must be https://<20-char-project-id>.supabase.co (check for typos in project ID).`,
    };
  }
  if (!anonKey) {
    return {
      url: '',
      anonKey: '',
      error: `Missing VITE_SUPABASE_ANON_KEY (${sourceLabel}). Add your Supabase Publishable / Anon Key.`,
    };
  }
  if (isSecretKey(anonKey)) {
    return {
      url: '',
      anonKey: '',
      error: `VITE_SUPABASE_ANON_KEY contains a Secret / service_role key (${sourceLabel}). Use your public Publishable / Anon Key instead.`,
    };
  }
  return { url, anonKey, error: null };
}

function readBuildTimeConfig(): { url: string; anonKey: string; error: string | null; present: boolean } {
  const rawUrl = import.meta.env?.VITE_SUPABASE_URL as string | undefined;
  const rawKey = import.meta.env?.VITE_SUPABASE_ANON_KEY as string | undefined;
  const present = Boolean(cleanEnvValue(rawUrl) || cleanEnvValue(rawKey));
  const validated = validateConfig(rawUrl, rawKey, 'Vite build env');
  return { ...validated, present };
}

function buildSupabaseClient(url: string, anonKey: string): SupabaseClient {
  return createClient(url, anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      flowType: 'pkce',
      storage: typeof window !== 'undefined' ? window.localStorage : undefined,
      storageKey: 'starkar-supabase-auth',
    },
    realtime: {
      params: { eventsPerSecond: 10 },
    },
  });
}

// Initialize synchronously immediately when valid VITE_* env vars are bundled at build time
const initialCfg = readBuildTimeConfig();
if (initialCfg.url && initialCfg.anonKey) {
  clientInstance = buildSupabaseClient(initialCfg.url, initialCfg.anonKey);
} else if (initialCfg.present && initialCfg.error) {
  configError = initialCfg.error;
  console.error('[STARKAR Supabase]', initialCfg.error);
}

export function getSupabaseConfigError(): string | null {
  return configError;
}

export function getSupabaseSync(): SupabaseClient | null {
  return clientInstance;
}

/**
 * Ensures the Supabase client is initialized from import.meta.env.VITE_SUPABASE_URL and
 * import.meta.env.VITE_SUPABASE_ANON_KEY (with server /api/supabase/config fallback in Express preview).
 */
export async function ensureSupabase(): Promise<SupabaseClient> {
  if (clientInstance) return clientInstance;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const buildCfg = readBuildTimeConfig();
    if (buildCfg.url && buildCfg.anonKey) {
      clientInstance = buildSupabaseClient(buildCfg.url, buildCfg.anonKey);
      configError = null;
      return clientInstance;
    }

    if (buildCfg.present && buildCfg.error) {
      configError = buildCfg.error;
      console.error('[STARKAR Supabase]', buildCfg.error);
      throw new Error(buildCfg.error);
    }

    // Fallback to server-injected Secrets only when served by Express backend
    try {
      const res = await fetch('/api/supabase/config', { cache: 'no-store' });
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('application/json')) {
        const data = (await res.json().catch(() => ({}))) as {
          configured?: boolean;
          url?: string;
          anonKey?: string;
          error?: string;
        };
        const apiCfg = validateConfig(data.url, data.anonKey, 'Server Secrets');
        if (res.ok && data.configured && apiCfg.url && apiCfg.anonKey) {
          clientInstance = buildSupabaseClient(apiCfg.url, apiCfg.anonKey);
          configError = null;
          return clientInstance;
        }
        const serverErr = data.error || apiCfg.error || 'Missing Supabase configuration in Secrets.';
        configError = serverErr;
        console.error('[STARKAR Supabase]', serverErr);
        throw new Error(serverErr);
      }
    } catch (err) {
      if (err instanceof Error && err.message && configError === err.message) {
        throw err;
      }
    }

    const missingMsg =
      'Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY. Set both in GitHub Repository Secrets (for GitHub Pages) or AI Studio Settings > Secrets.';
    configError = missingMsg;
    console.error('[STARKAR Supabase]', missingMsg);
    throw new Error(missingMsg);
  })().catch((err) => {
    initPromise = null;
    throw err;
  });

  return initPromise;
}

/**
 * Sends an authenticated request to STARKAR's Express API using the user's Supabase JWT.
 */
export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const supabase = await ensureSupabase();
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) {
    throw new Error('User must be signed in.');
  }
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(input, { ...init, headers });
}
