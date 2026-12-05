export {};

const readApi = process.env.READ_URL ?? 'http://localhost:4005';
const headers = { 'x-admin-token': process.env.ADMIN_TOKEN ?? 'demo-admin' };

async function sample(): Promise<string | null> {
  const response = await fetch(`${readApi}/admin/sample`, { headers });
  if (!response.ok) return null;
  const body = await response.json() as { applicationId: string | null };
  return body.applicationId;
}

async function hammer(url: string, concurrency: number, durationMs: number): Promise<{ requests: number; errors: number; p95: number }> {
  const latencies: number[] = [];
  let errors = 0;
  const started = Date.now();
  async function worker(): Promise<void> {
    while (Date.now() - started < durationMs) {
      const t0 = Date.now();
      try {
        const response = await fetch(url, { headers });
        if (!response.ok) errors += 1;
      } catch {
        errors += 1;
      }
      latencies.push(Date.now() - t0);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  latencies.sort((a, b) => a - b);
  const p95 = latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))] ?? 0;
  return { requests: latencies.length, errors, p95 };
}

async function main(): Promise<void> {
  const applicationId = process.env.APPLICATION_ID ?? await sample();
  if (!applicationId) {
    console.log('No published result is in the read model yet. Run the seed or scenario 10, then rerun the load test.');
    return;
  }
  const url = `${readApi}/results/${applicationId}`;
  console.log(`result lookup ${url}`);
  const levels = [5, 20, 50, 100];
  let struggledAt: number | null = null;
  for (const concurrency of levels) {
    const result = await hammer(url, concurrency, 3000);
    const rps = Math.round(result.requests / 3);
    console.log(`concurrency ${concurrency}: ${rps} rps, p95 ${result.p95}ms, errors ${result.errors}/${result.requests}`);
    if (struggledAt == null && (result.errors / Math.max(1, result.requests) > 0.01 || result.p95 > 500)) {
      struggledAt = concurrency;
    }
  }
  console.log(struggledAt == null
    ? 'The read model did not cross the 1% error or 500ms p95 line at these levels.'
    : `The lookup started to struggle at concurrency ${struggledAt}.`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
