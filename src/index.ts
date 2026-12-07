#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createNinjaMcpServer, createRuntime } from './server.js';

async function runSelftest() {
  const runtime = createRuntime();
  console.log('[selftest] Cache dir:', runtime.cacheDir);

  const poe1 = await runtime.ninja.getMetaOverviews({ game: 'poe1', includeHardcoreAndSsf: true });
  console.log(
    '[selftest] PoE1 meta:',
    poe1.map((o) => `${o.leagueName}(${o.totalBuilds})`).join(', ')
  );
  const poe2 = await runtime.ninja.getMetaOverviews({ game: 'poe2', includeHardcoreAndSsf: false });
  console.log(
    '[selftest] PoE2 meta:',
    poe2.map((o) => `${o.leagueName}(${o.totalBuilds})`).join(', ')
  );
  const benches = runtime.library.listSummaries();
  console.log('[selftest] Saved benchmarks:', benches.length);
  console.log('[selftest] PASS');
}

async function main() {
  if (process.argv.includes('--selftest')) {
    await runSelftest();
    return;
  }

  const runtime = createRuntime();
  const server = createNinjaMcpServer(runtime);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('[poe-ninja-mcp] fatal:', err);
  process.exit(1);
});
