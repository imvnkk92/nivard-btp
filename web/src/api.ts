export class ApiError extends Error {
  constructor(public status: number, message: string, public fields: { field: string; message: string }[] = [], public code?: string) { super(message); }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const isForm = body instanceof FormData;
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers: { 'x-nivard-csrf': '1', ...(body !== undefined && !isForm ? { 'content-type': 'application/json' } : {}) },
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
  });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) {
    if (data?.code === 'MUST_CHANGE_PASSWORD') window.dispatchEvent(new Event('nivard:must-change'));
    if (res.status === 401 && !url.endsWith('/login')) window.dispatchEvent(new Event('nivard:unauthorized'));
    throw new ApiError(res.status, data?.error ?? `Erreur ${res.status}`, data?.fields ?? [], data?.code);
  }
  return data as T;
}

export const api = {
  get: <T,>(u: string) => request<T>('GET', u),
  post: <T,>(u: string, b?: unknown) => request<T>('POST', u, b ?? {}),
  put: <T,>(u: string, b: unknown) => request<T>('PUT', u, b),
  patch: <T,>(u: string, b: unknown) => request<T>('PATCH', u, b),
  del: <T,>(u: string) => request<T>('DELETE', u),
};

export const fmtDateTime = (s: string | null) => (s ? new Date(s).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '—');

const eur = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' });
export const fmtEur = (v: string | number | null | undefined) => (v === null || v === undefined || v === '' ? '—' : eur.format(Number(v)));
export const fmtNum = (v: string | number | null | undefined, max = 4) => (v === null || v === undefined || v === '' ? '' : Number(v).toLocaleString('fr-FR', { maximumFractionDigits: max }));
export const fmtPct = (v: string | number | null | undefined) => (v === null || v === undefined || v === '' ? '—' : `${Number(v).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} %`);
export const fmtDate = (s: string | null | undefined) => (s ? new Date(s.length === 10 ? s + 'T12:00:00' : s).toLocaleDateString('fr-FR') : '—');
export const qs = (o: Record<string, string | number | undefined | null>) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])).toString();
