import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { decodePobCodeToXml, parsePobXml } from './pob-parser.js';
import type { BenchmarkRecord, BenchmarkSummary, GameId } from './types.js';

function makeId(seed: string): string {
  const clean = seed
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const hash = crypto.createHash('sha1').update(seed).digest('hex').slice(0, 8);
  return `${clean || 'bench'}-${hash}`;
}

export class BenchmarkLibrary {
  private readonly dir: string;
  private readonly xmlDir: string;

  constructor(baseDir: string) {
    this.dir = path.join(baseDir, 'records');
    this.xmlDir = path.join(baseDir, 'xml');
    fs.mkdirSync(this.dir, { recursive: true });
    fs.mkdirSync(this.xmlDir, { recursive: true });
  }

  listAll(game?: GameId): BenchmarkRecord[] {
    if (!fs.existsSync(this.dir)) return [];
    const files = fs.readdirSync(this.dir).filter((f) => f.endsWith('.json'));
    const out: BenchmarkRecord[] = [];
    for (const f of files) {
      try {
        const rec = JSON.parse(fs.readFileSync(path.join(this.dir, f), 'utf8')) as BenchmarkRecord;
        if (!game || rec.game === game) out.push(rec);
      } catch {
        // skip corrupted file
      }
    }
    out.sort((a, b) => b.importedAt.localeCompare(a.importedAt));
    return out;
  }

  listSummaries(game?: GameId): BenchmarkSummary[] {
    return this.listAll(game).map((r) => this.toSummary(r));
  }

  get(id: string): BenchmarkRecord | null {
    const exact = path.join(this.dir, `${id}.json`);
    if (fs.existsSync(exact)) {
      return JSON.parse(fs.readFileSync(exact, 'utf8')) as BenchmarkRecord;
    }
    return this.listAll().find((r) => r.id === id || r.title.toLowerCase() === id.toLowerCase()) ?? null;
  }

  saveXmlBenchmark(opts: {
    game: GameId;
    title: string;
    sourceKind: BenchmarkRecord['sourceKind'];
    sourceRef: string;
    xml: string;
    originalXmlPath?: string | null;
    tags?: string[];
    notes?: string | null;
  }): BenchmarkRecord {
    const parsed = parsePobXml(opts.xml);
    const id = makeId(`${opts.game}:${opts.sourceKind}:${opts.sourceRef}`);
    const contentHash = crypto.createHash('sha1').update(opts.xml).digest('hex').slice(0, 16);
    const now = new Date().toISOString();
    let savedXmlPath = opts.originalXmlPath ?? null;
    if (!savedXmlPath) {
      savedXmlPath = path.join(this.xmlDir, `${id}.xml`);
      fs.writeFileSync(savedXmlPath, opts.xml, 'utf8');
    }

    const record: BenchmarkRecord = {
      id,
      game: opts.game,
      title: opts.title.trim() || `${parsed.ascendancyName} ${parsed.mainSkillName ?? ''}`.trim(),
      sourceKind: opts.sourceKind,
      sourceRef: opts.sourceRef,
      tags: Array.from(new Set(opts.tags ?? [])),
      notes: opts.notes ?? null,
      importedAt: now,
      lastCheckedAt: now,
      contentHash,
      parsed,
      xmlPath: savedXmlPath
    };

    const dest = path.join(this.dir, `${id}.json`);
    const tmp = `${dest}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2), 'utf8');
    fs.renameSync(tmp, dest);
    return record;
  }

  importFromXmlFile(opts: {
    game: GameId;
    xmlPath: string;
    title?: string;
    tags?: string[];
    notes?: string;
  }): BenchmarkRecord {
    if (!fs.existsSync(opts.xmlPath)) {
      throw new Error(`XML file not found: ${opts.xmlPath}`);
    }
    const xml = fs.readFileSync(opts.xmlPath, 'utf8');
    const title = opts.title?.trim() || path.basename(opts.xmlPath, path.extname(opts.xmlPath));
    return this.saveXmlBenchmark({
      game: opts.game,
      title,
      sourceKind: 'xml_file',
      sourceRef: path.resolve(opts.xmlPath),
      xml,
      originalXmlPath: path.resolve(opts.xmlPath),
      tags: opts.tags,
      notes: opts.notes
    });
  }

  importFromPobCode(opts: {
    game: GameId;
    pobCode: string;
    title: string;
    sourceKind?: 'pobb_in' | 'pob_code' | 'browser_import';
    sourceRef?: string;
    tags?: string[];
    notes?: string;
  }): BenchmarkRecord {
    const xml = decodePobCodeToXml(opts.pobCode);
    return this.saveXmlBenchmark({
      game: opts.game,
      title: opts.title,
      sourceKind: opts.sourceKind ?? 'pob_code',
      sourceRef: opts.sourceRef ?? `pob_code:${opts.title}`,
      xml,
      tags: opts.tags,
      notes: opts.notes
    });
  }

  toSummary(r: BenchmarkRecord): BenchmarkSummary {
    return {
      id: r.id,
      game: r.game,
      title: r.title,
      sourceKind: r.sourceKind,
      sourceRef: r.sourceRef,
      className: r.parsed.className,
      ascendancyName: r.parsed.ascendancyName,
      mainSkillName: r.parsed.mainSkillName,
      level: r.parsed.level,
      tags: r.tags,
      importedAt: r.importedAt,
      lastCheckedAt: r.lastCheckedAt,
      contentHash: r.contentHash,
      spectreCount: r.parsed.spectres.length,
      stages: r.parsed.itemSets.map((s) => ({
        itemSetId: s.id,
        title: s.title,
        tier: s.tier,
        hasMageblood: s.hasMageblood,
        hasHeadhunter: s.hasHeadhunter
      })),
      skillSetsCount: r.parsed.skillSets.length,
      treeSpecsCount: r.parsed.treeSpecs.length
    };
  }
}
