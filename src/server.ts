import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { DiskTtlCache, PoliteHttpClient } from './cache.js';
import { computeCohortConsensus, diffCharacterAgainstBenchmark } from './diff-engine.js';
import { BenchmarkLibrary } from './library.js';
import { NinjaPublicClient } from './ninja-client.js';
import { parsePobXml } from './pob-parser.js';
import type { BenchmarkTier, GameId } from './types.js';

export interface NinjaServerRuntime {
  cacheDir: string;
  cache: DiskTtlCache;
  ninja: NinjaPublicClient;
  library: BenchmarkLibrary;
}

export function createRuntime(cacheRoot?: string): NinjaServerRuntime {
  const baseDir =
    cacheRoot ??
    process.env.POE_NINJA_CACHE_DIR ??
    path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'cache');
  const httpCacheDir = path.join(baseDir, 'http');
  const libraryDir = path.join(baseDir, 'library');

  const cache = new DiskTtlCache(httpCacheDir);
  const http = new PoliteHttpClient({ minIntervalMs: 800 });
  const ninja = new NinjaPublicClient(cache, http);
  const library = new BenchmarkLibrary(libraryDir);
  return { cacheDir: baseDir, cache, ninja, library };
}

function okResult(text: string, structured: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text }],
    structuredContent: structured
  };
}

function errResult(error: unknown) {
  const msg = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [{ type: 'text' as const, text: msg }],
    structuredContent: { ok: false, error: msg }
  };
}

const gameEnum = z.enum(['poe1', 'poe2']).default('poe1');
const tierEnum = z.enum(['leveling', 'early', 'mid', 'late', 'endgame', 'ag', 'other']);

export function createNinjaMcpServer(runtime: NinjaServerRuntime): McpServer {
  const server = new McpServer({
    name: 'poe-ninja-mcp',
    version: '0.1.0'
  });

  server.registerTool(
    'ninja_status',
    {
      title: 'PoE Ninja & Benchmark MCP status',
      description:
        'Check poe.ninja public league index availability (PoE1 & PoE2), local disk TTL cache stats, and imported reference benchmark library count.',
      inputSchema: {
        forceRefresh: z.boolean().optional()
      }
    },
    async (args) => {
      try {
        const [poe1, poe2] = await Promise.allSettled([
          runtime.ninja.getIndexState('poe1', Boolean(args.forceRefresh)),
          runtime.ninja.getIndexState('poe2', Boolean(args.forceRefresh))
        ]);
        const benchmarks = runtime.library.listSummaries();
        const cacheStats = runtime.cache.stats();

        const poe1Info =
          poe1.status === 'fulfilled'
            ? {
                ok: true,
                fromCache: poe1.value.fromCache,
                fetchedAt: poe1.value.fetchedAt,
                primaryLeague: poe1.value.buildLeagues[0]?.name ?? null,
                leagues: poe1.value.buildLeagues.slice(0, 6)
              }
            : { ok: false, error: poe1.reason instanceof Error ? poe1.reason.message : String(poe1.reason) };

        const poe2Info =
          poe2.status === 'fulfilled'
            ? {
                ok: true,
                fromCache: poe2.value.fromCache,
                fetchedAt: poe2.value.fetchedAt,
                primaryLeague: poe2.value.buildLeagues[0]?.name ?? null,
                leagues: poe2.value.buildLeagues.slice(0, 6)
              }
            : { ok: false, error: poe2.reason instanceof Error ? poe2.reason.message : String(poe2.reason) };

        const payload = {
          ok: true,
          poe1: poe1Info,
          poe2: poe2Info,
          cache: cacheStats,
          benchmarkCount: benchmarks.length,
          benchmarks: benchmarks.slice(0, 10)
        };
        const text = `poe-ninja-mcp ready | PoE1=${poe1Info.ok ? poe1Info.primaryLeague : 'err'} | PoE2=${poe2Info.ok ? poe2Info.primaryLeague : 'err'} | benchmarks=${benchmarks.length} | cacheFiles=${cacheStats.fileCount}`;
        return okResult(text, payload);
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'ninja_meta_overview',
    {
      title: 'Fetch poe.ninja public meta overview',
      description:
        'Fetch live poe.ninja public build-index-state meta breakdown (SC / HC / SSF ascendancy & main-skill shares and trends) for PoE1 or PoE2. Strictly uses official public JSON endpoints with 6h disk caching.',
      inputSchema: {
        game: gameEnum,
        league: z.string().optional().describe('Optional league slug/name (default: current primary challenge league)'),
        ascendancy: z.string().optional().describe('Optional ascendancy filter, e.g. Necromancer'),
        includeHardcoreAndSsf: z.boolean().optional().describe('Include HC/SSF variants alongside SC (default: true)'),
        forceRefresh: z.boolean().optional()
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const overviews = await runtime.ninja.getMetaOverviews({
          game,
          league: args.league,
          ascendancy: args.ascendancy,
          includeHardcoreAndSsf: args.includeHardcoreAndSsf ?? true,
          forceRefresh: Boolean(args.forceRefresh)
        });
        const lines = overviews.map((o) => {
          const top = o.statistics
            .slice(0, 5)
            .map((s) => `${s.ascendancy}${s.skill ? `/${s.skill}` : ''} ${s.percentage}%`)
            .join(' | ');
          return `[${o.leagueName} · ${o.totalBuilds} builds] ${top || '(无匹配升华进入前10大盘)'}`;
        });
        return okResult(lines.join('\n') || '未找到对应赛季大盘数据', {
          ok: true,
          game,
          overviews
        });
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'benchmark_import',
    {
      title: 'Import reference PoB benchmark build(s)',
      description:
        'Import authoritative reference builds into the persistent benchmark library from local multi-stage PoB XML (e.g. sleepycat.xml), a pobb.in URL/ID, a raw PoB Base64+zlib export code, or a browser-exported JSON batch.',
      inputSchema: {
        game: gameEnum,
        xmlPath: z.string().optional().describe('Local path to a PoB XML file'),
        pobbInUrl: z.string().optional().describe('pobb.in link or ID (fetches /raw and decodes)'),
        pobCode: z.string().optional().describe('Raw PoB export code (Base64+zlib)'),
        browserBundleJson: z
          .string()
          .optional()
          .describe('JSON array of { title, pobCode, tags?, notes? } exported from a user browser session'),
        title: z.string().optional(),
        tags: z.array(z.string()).optional(),
        notes: z.string().optional()
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const imported = [];

        if (args.xmlPath) {
          const rec = runtime.library.importFromXmlFile({
            game,
            xmlPath: args.xmlPath,
            title: args.title,
            tags: args.tags,
            notes: args.notes
          });
          imported.push(runtime.library.toSummary(rec));
        } else if (args.pobbInUrl) {
          const fetched = await runtime.ninja.fetchPobbInRaw(args.pobbInUrl);
          const rec = runtime.library.importFromPobCode({
            game,
            pobCode: fetched.code,
            title: args.title || `pobb.in ${args.pobbInUrl.split('/').pop() || 'build'}`,
            sourceKind: 'pobb_in',
            sourceRef: fetched.url,
            tags: args.tags,
            notes: args.notes
          });
          imported.push(runtime.library.toSummary(rec));
        } else if (args.pobCode) {
          const rec = runtime.library.importFromPobCode({
            game,
            pobCode: args.pobCode,
            title: args.title || 'Imported PoB Code',
            sourceKind: 'pob_code',
            sourceRef: args.title ? `pob_code:${args.title}` : `pob_code:${Date.now()}`,
            tags: args.tags,
            notes: args.notes
          });
          imported.push(runtime.library.toSummary(rec));
        } else if (args.browserBundleJson) {
          const batch = JSON.parse(args.browserBundleJson) as Array<{
            title?: string;
            pobCode?: string;
            tags?: string[];
            notes?: string;
          }>;
          if (!Array.isArray(batch) || batch.length === 0) {
            throw new Error('browserBundleJson must be a non-empty JSON array');
          }
          for (const item of batch) {
            if (!item.pobCode) continue;
            const rec = runtime.library.importFromPobCode({
              game,
              pobCode: item.pobCode,
              title: item.title || 'Browser Imported Build',
              sourceKind: 'browser_import',
              sourceRef: `browser:${item.title || Date.now()}`,
              tags: [...(args.tags ?? []), ...(item.tags ?? [])],
              notes: item.notes ?? args.notes
            });
            imported.push(runtime.library.toSummary(rec));
          }
        } else {
          throw new Error('Provide one of xmlPath, pobbInUrl, pobCode, or browserBundleJson');
        }

        const first = imported[0];
        const summaryText = first
          ? `已导入 ${imported.length} 份参考标杆：${first.title}（${first.ascendancyName} · ${first.mainSkillName ?? '未知主技能'}，${first.stages.length} 套装备阶段 / ${first.skillSetsCount} 套技能 / ${first.treeSpecsCount} 套天赋）`
          : '未导入任何有效标杆';
        return okResult(summaryText, { ok: true, count: imported.length, imported });
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'benchmark_list',
    {
      title: 'List imported reference benchmarks',
      description: 'List all saved reference benchmark builds and their multi-stage ItemSets/tiers.',
      inputSchema: {
        game: z.enum(['poe1', 'poe2']).optional()
      }
    },
    async (args) => {
      try {
        const benchmarks = runtime.library.listSummaries(args.game);
        const text =
          benchmarks.length > 0
            ? benchmarks
                .map(
                  (b) =>
                    `[${b.id}] ${b.title} (${b.ascendancyName} / ${b.mainSkillName ?? '?'}) — ${b.stages.length} 阶段`
                )
                .join('\n')
            : '标杆库为空，可调用 benchmark_import 导入本地 XML、pobb.in 链接或 PoB 码。';
        return okResult(text, { ok: true, count: benchmarks.length, benchmarks });
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'benchmark_consensus',
    {
      title: 'Compute cohort consensus heatmap across benchmarks',
      description:
        'Aggregate gear unique/base usage, 6L support gems, utility auras/curses, spectres, and passive keystones/notables across saved benchmark stages, with optional budget filtering (e.g. exclude Mageblood).',
      inputSchema: {
        game: gameEnum,
        ascendancy: z.string().optional(),
        mainSkill: z.string().optional(),
        tiers: z.array(tierEnum).optional(),
        excludeUniques: z.array(z.string()).optional().describe('Uniques to exclude, e.g. ["Mageblood","Headhunter"]')
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const records = runtime.library.listAll(game);
        const report = computeCohortConsensus({
          game,
          records,
          ascendancy: args.ascendancy,
          mainSkill: args.mainSkill,
          tiers: args.tiers as BenchmarkTier[] | undefined,
          excludeUniques: args.excludeUniques
        });
        const text = `群体共识样本数=${report.cohortSize}（${report.filterSummary}）；核心辅石 Top3: ${report.mainSupports
          .slice(0, 3)
          .map((s) => `${s.name}(${s.pct}%)`)
          .join('、')}`;
        return okResult(text, { ok: true, consensus: report });
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'benchmark_diff',
    {
      title: '4-dimension structured diff between character XML and benchmark',
      description:
        'Compare a player PoB XML against a saved reference benchmark (and specific stage/tier, optionally excluding Mageblood) across 4 dimensions: Gear slots, 6L Skills & Auras, Passive Tree & Masteries (official CN names), and Spectres.',
      inputSchema: {
        game: gameEnum,
        playerXmlPath: z.string().min(1).describe('Path to the player exported PoB XML'),
        benchmarkId: z.string().min(1).describe('Benchmark record ID or title from benchmark_list'),
        itemSetId: z.string().optional(),
        skillSetId: z.string().optional(),
        treeSpecIndex: z.number().int().min(1).optional(),
        tier: tierEnum.optional().describe('Auto-select stage matching tier, e.g. mid / late / endgame'),
        excludeMageblood: z.boolean().optional().describe('Prefer non-Mageblood stage when auto-selecting')
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        if (!fs.existsSync(args.playerXmlPath)) {
          throw new Error(`Player PoB XML not found: ${args.playerXmlPath}`);
        }
        const benchmark = runtime.library.get(args.benchmarkId);
        if (!benchmark) {
          throw new Error(`Benchmark not found: ${args.benchmarkId}`);
        }
        const playerXml = fs.readFileSync(args.playerXmlPath, 'utf8');
        const playerBuild = parsePobXml(playerXml);
        const diff = diffCharacterAgainstBenchmark({
          game,
          playerXmlPath: path.resolve(args.playerXmlPath),
          playerBuild,
          benchmark,
          itemSetId: args.itemSetId,
          skillSetId: args.skillSetId,
          treeSpecIndex: args.treeSpecIndex,
          tier: args.tier as BenchmarkTier | undefined,
          excludeMageblood: args.excludeMageblood
        });
        const text = [
          `[四维对标] ${diff.player.ascendancyName} Lv${diff.player.level} vs ${diff.benchmark.title} · ${diff.benchmark.itemSetTitle}`,
          ...diff.highlights.map((h) => `• ${h}`)
        ].join('\n');
        return okResult(text, { ok: true, diff });
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'benchmark_discover',
    {
      title: 'Discover live top-creator builds & pobb.in links online',
      description:
        'Automatically discover current-league community builds (with live pobb.in links, author, patch version, popularity) from poebuilds.cc by ascendancy & skill query, and optionally auto-fetch & import the top N pobb.in builds directly into the benchmark library.',
      inputSchema: {
        game: gameEnum,
        ascendancy: z.string().optional().describe('Ascendancy name, e.g. Necromancer'),
        skillQuery: z
          .string()
          .optional()
          .describe('Skill or archetype keyword, supports inline !negation e.g. "Animate Weapon !Mageblood"'),
        exclude: z
          .array(z.string())
          .optional()
          .describe('Terms/uniques/skills to exclude (case-insensitive), e.g. ["Mageblood","Headhunter"]'),
        preset: z
          .enum(['sleeper', 'league_start', 'boss_killer', 'hc_tank'])
          .optional()
          .describe('Optional scenario preset: sleeper (off-meta budget) | league_start | boss_killer | hc_tank'),
        onlyWithPobbIn: z.boolean().optional().describe('Only return entries with direct pobb.in links (default: true)'),
        limit: z.number().int().min(1).max(30).optional(),
        autoImportTop: z
          .number()
          .int()
          .min(0)
          .max(5)
          .optional()
          .describe('If > 0, automatically fetch pobb.in /raw and import the top N matched guides'),
        forceRefresh: z.boolean().optional()
      }
    },
    async (args) => {
      try {
        const game: GameId = args.game ?? 'poe1';
        const discovered = await runtime.ninja.discoverCommunityBuilds({
          game,
          ascendancy: args.ascendancy,
          skillQuery: args.skillQuery,
          exclude: args.exclude,
          preset: args.preset,
          onlyWithPobbIn: args.onlyWithPobbIn ?? true,
          limit: args.limit ?? 12,
          forceRefresh: Boolean(args.forceRefresh)
        });

        const imported = [];
        const importErrors: Array<{ url: string; error: string }> = [];
        const autoN = args.autoImportTop ?? 0;
        if (autoN > 0) {
          const candidates = discovered.guides.filter((g) => Boolean(g.pobbInUrl)).slice(0, autoN);
          for (const g of candidates) {
            try {
              const fetched = await runtime.ninja.fetchPobbInRaw(g.pobbInUrl!, Boolean(args.forceRefresh));
              const title = [g.author, g.version, g.title.slice(0, 50)].filter(Boolean).join(' · ');
              const rec = runtime.library.importFromPobCode({
                game,
                pobCode: fetched.code,
                title,
                sourceKind: 'pobb_in',
                sourceRef: fetched.url,
                tags: [
                  ...(g.version ? [g.version] : []),
                  ...(g.author ? [g.author] : []),
                  ...g.tags
                ],
                notes: g.guideUrl ? `Source guide: ${g.guideUrl}` : undefined
              });
              imported.push(runtime.library.toSummary(rec));
            } catch (e) {
              importErrors.push({
                url: g.pobbInUrl!,
                error: e instanceof Error ? e.message : String(e)
              });
            }
          }
        }

        const lines = discovered.guides
          .slice(0, 8)
          .map(
            (g, i) =>
              `${i + 1}. [${g.version ?? '?'}] ${g.author ?? '未知作者'} (${g.popularity ?? '?'}) — ${g.title} ${g.pobbInUrl ? `| ${g.pobbInUrl}` : ''}`
          );
        const header = `发现 ${discovered.guides.length} 条在线大佬 BD（${discovered.url}${discovered.fromCache ? ' · 缓存' : ' · 实时'}）${imported.length > 0 ? `，已自动拉取入库 ${imported.length} 份 pobb.in` : ''}`;
        return okResult([header, ...lines].join('\n'), {
          ok: true,
          url: discovered.url,
          fromCache: discovered.fromCache,
          fetchedAt: discovered.fetchedAt,
          guides: discovered.guides,
          imported,
          importErrors
        });
      } catch (err) {
        return errResult(err);
      }
    }
  );

  server.registerTool(
    'benchmark_refresh',
    {
      title: 'Check and refresh online pobb.in benchmarks for author updates',
      description:
        'Re-fetch live /raw payloads for saved pobb.in benchmarks (or a specific benchmarkId), compare SHA-1 contentHash, and automatically update local cached XML/stages whenever the author published a newer revision.',
      inputSchema: {
        game: z.enum(['poe1', 'poe2']).optional(),
        benchmarkId: z.string().optional().describe('Optional single benchmark ID; omit to refresh all online pobb_in benchmarks')
      }
    },
    async (args) => {
      try {
        const targets = args.benchmarkId
          ? [runtime.library.get(args.benchmarkId)].filter((x): x is NonNullable<typeof x> => Boolean(x))
          : runtime.library.listAll(args.game).filter((r) => r.sourceKind === 'pobb_in');

        if (targets.length === 0) {
          return okResult('当前没有可在线刷新的 pobb.in 标杆（本地 XML 标杆不走远端刷新）。', {
            ok: true,
            checked: 0,
            updated: [],
            unchanged: [],
            failed: []
          });
        }

        const updated: Array<{ id: string; title: string; oldHash: string | null; newHash: string | null }> = [];
        const unchanged: Array<{ id: string; title: string }> = [];
        const failed: Array<{ id: string; title: string; error: string }> = [];

        for (const rec of targets) {
          if (rec.sourceKind !== 'pobb_in') {
            unchanged.push({ id: rec.id, title: rec.title });
            continue;
          }
          try {
            const fetched = await runtime.ninja.fetchPobbInRaw(rec.sourceRef, true);
            const refreshed = runtime.library.importFromPobCode({
              game: rec.game,
              pobCode: fetched.code,
              title: rec.title,
              sourceKind: 'pobb_in',
              sourceRef: rec.sourceRef,
              tags: rec.tags,
              notes: rec.notes ?? undefined
            });
            if (rec.contentHash && refreshed.contentHash && rec.contentHash !== refreshed.contentHash) {
              updated.push({
                id: refreshed.id,
                title: refreshed.title,
                oldHash: rec.contentHash,
                newHash: refreshed.contentHash
              });
            } else {
              unchanged.push({ id: refreshed.id, title: refreshed.title });
            }
          } catch (e) {
            failed.push({
              id: rec.id,
              title: rec.title,
              error: e instanceof Error ? e.message : String(e)
            });
          }
        }

        const text = `在线检查完成（共 ${targets.length} 份 pobb.in 标杆）：有更新 ${updated.length} 份 / 已是最新 ${unchanged.length} 份 / 失败 ${failed.length} 份`;
        return okResult(text, { ok: true, checked: targets.length, updated, unchanged, failed });
      } catch (err) {
        return errResult(err);
      }
    }
  );

  return server;
}
