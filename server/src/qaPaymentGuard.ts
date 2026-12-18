/** Protect an isolated QA server from live billing changes. */
export function shouldBlockQaBillingRequest(qaMode: boolean, path: string, method: string): boolean {
  if (!qaMode) return false;
  const route = path.replace(/\/+$/, '') || '/';
  if (route === '/api/stripe/webhook') return true;
  const area = route === '/api/billing' || route.startsWith('/api/billing/') ||
    route === '/api/bank-transfer-applications' || route.startsWith('/api/bank-transfer-applications/');
  return area && !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase());
}
