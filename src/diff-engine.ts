import fs from 'node:fs';
import path from 'node:path';
import type {
  BenchmarkDiffReport,
  BenchmarkRecord,
  BenchmarkTier,
  CohortConsensusReport,
  ConsensusEntry,
  GameId,
  GearSlotDiff,
  ParsedItemSet,
  ParsedPobBuild,
  ParsedSkillGroup,
  ParsedSkillSet,
  ParsedTreeSpec
} from './types.js';

const CORE_SLOTS: Array<{ slot: string; cn: string }> = [
  { slot: 'Weapon 1', cn: '主手武器' },
  { slot: 'Weapon 2', cn: '副手 / 盾牌' },
  { slot: 'Helmet', cn: '头盔' },
  { slot: 'Body Armour', cn: '胸甲' },
  { slot: 'Gloves', cn: '手套' },
  { slot: 'Boots', cn: '鞋子' },
  { slot: 'Amulet', cn: '项链' },
  { slot: 'Belt', cn: '腰带' },
  { slot: 'Ring 1', cn: '左戒' },
  { slot: 'Ring 2', cn: '右戒' },
  { slot: 'Flask 1', cn: '药剂 1' },
  { slot: 'Flask 2', cn: '药剂 2' },
  { slot: 'Flask 3', cn: '药剂 3' },
  { slot: 'Flask 4', cn: '药剂 4' },
  { slot: 'Flask 5', cn: '药剂 5' }
];

interface PassiveNodeMeta {
  id: number;
  nameEn: string;
  nameCn: string | null;
  isKeystone: boolean;
  isNotable: boolean;
  isMastery: boolean;
}

let cachedPassiveMeta: Map<number, PassiveNodeMeta> | null = null;

function loadTreeCnCsv(): Map<string, string> {
  const map = new Map<string, string>();
  const candidates = [
    process.env.POECHARM_TREE_DN_CSV ?? null,
    'D:/PoeCharm/Data/Translate/zh-rCN/tree_dn.csv'
  ];
  const file = candidates.find((c) => c && fs.existsSync(c));
  if (!file) return map;
  try {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      const m = line.match(/^(?:"([^"]+)"|([^,]+)),(?:"([^"]+)"|(.+))$/);
      if (!m) continue;
      const en = (m[1] ?? m[2] ?? '').trim();
      const cn = (m[3] ?? m[4] ?? '').trim();
      if (en && cn) map.set(en.toLowerCase(), cn);
    }
  } catch {
    // non-fatal
  }
  return map;
}

function resolveNewestTreeLua(): string | null {
  const base = process.env.POB1_ROOT
    ? path.join(process.env.POB1_ROOT, 'src', 'TreeData')
    : 'E:/worksrc/PathOfBuildingCommunity/PathOfBuilding/src/TreeData';
  if (!fs.existsSync(base)) return null;
  const dirs = fs
    .readdirSync(base, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^3_\d+$/.test(d.name))
    .sort((a, b) => Number(a.name.split('_')[1]) - Number(b.name.split('_')[1]));
  const newest = dirs[dirs.length - 1];
  if (!newest) return null;
  const lua = path.join(base, newest.name, 'tree.lua');
  return fs.existsSync(lua) ? lua : null;
}

export function loadPassiveNodeMeta(): Map<number, PassiveNodeMeta> {
  if (cachedPassiveMeta) return cachedPassiveMeta;
  const out = new Map<number, PassiveNodeMeta>();
  const luaPath = resolveNewestTreeLua();
  if (!luaPath) {
    cachedPassiveMeta = out;
    return out;
  }
  const cnMap = loadTreeCnCsv();
  try {
    const txt = fs.readFileSync(luaPath, 'utf8');
    // Match node definitions inside tree.lua: [12345] = { ... ["name"] = "...", ... }
    const nodeBlockRx = /\t\t\[(\d+)\] = \{([\s\S]*?)\n\t\t\},/g;
    let m: RegExpExecArray | null;
    while ((m = nodeBlockRx.exec(txt)) !== null) {
      const id = Number(m[1]);
      const body = m[2];
      const nameMatch = body.match(/\["name"\] = "([^"]+)"/);
      if (!nameMatch) continue;
      const nameEn = nameMatch[1];
      out.set(id, {
        id,
        nameEn,
        nameCn: cnMap.get(nameEn.toLowerCase()) ?? null,
        isKeystone: body.includes('["isKeystone"] = true'),
        isNotable: body.includes('["isNotable"] = true'),
        isMastery: body.includes('["isMastery"] = true')
      });
    }
  } catch {
    // non-fatal
  }
  cachedPassiveMeta = out;
  return out;
}

export function pickStageForBenchmark(
  parsed: ParsedPobBuild,
  opts?: {
    itemSetId?: string;
    skillSetId?: string;
    treeSpecIndex?: number;
    tier?: BenchmarkTier;
    excludeMageblood?: boolean;
  }
): { itemSet: ParsedItemSet; skillSet: ParsedSkillSet; treeSpec: ParsedTreeSpec | null } {
  let itemSet: ParsedItemSet | undefined;
  if (opts?.itemSetId) {
    itemSet = parsed.itemSets.find((s) => s.id === opts.itemSetId);
  }
  if (!itemSet && opts?.tier) {
    itemSet = parsed.itemSets.find(
      (s) => s.tier === opts.tier && (!opts.excludeMageblood || !s.hasMageblood)
    );
  }
  if (!itemSet) {
    const active = parsed.itemSets.find((s) => s.id === parsed.activeItemSetId);
    if (active && active.tier !== 'ag' && (!opts?.excludeMageblood || !active.hasMageblood)) {
      itemSet = active;
    } else {
      itemSet =
        parsed.itemSets.find((s) => s.tier === 'mid' && !s.hasMageblood) ??
        parsed.itemSets.find((s) => s.tier === 'late' && !s.hasMageblood) ??
        parsed.itemSets.find((s) => s.tier !== 'ag' && s.tier !== 'leveling') ??
        parsed.itemSets[0];
    }
  }

  // Try matching skillSet by curly-brace stage tag `{9}` or tier/title overlap
  let skillSet: ParsedSkillSet | undefined;
  if (opts?.skillSetId) {
    skillSet = parsed.skillSets.find((s) => s.id === opts.skillSetId);
  }
  if (!skillSet && itemSet) {
    const tagMatch = itemSet.title.match(/\{(\d+)\}/);
    if (tagMatch) {
      skillSet = parsed.skillSets.find(
        (s) => !/COMPARE:/i.test(s.title) && s.title.includes(`{${tagMatch[1]}}`)
      );
    }
    if (!skillSet) {
      skillSet = parsed.skillSets.find(
        (s) => !/COMPARE:/i.test(s.title) && s.tier === itemSet!.tier
      );
    }
  }
  if (!skillSet) {
    skillSet = parsed.skillSets.find((s) => s.id === parsed.activeSkillSetId) ?? parsed.skillSets[0];
  }

  let treeSpec: ParsedTreeSpec | null = null;
  if (opts?.treeSpecIndex) {
    treeSpec = parsed.treeSpecs.find((s) => s.index === opts.treeSpecIndex) ?? null;
  }
  if (!treeSpec && itemSet) {
    const tagMatch = itemSet.title.match(/\{(\d+)\}/);
    if (tagMatch) {
      const idx = Number(tagMatch[1]);
      treeSpec = parsed.treeSpecs[idx - 1] ?? null;
    }
  }
  if (!treeSpec) {
    treeSpec =
      parsed.treeSpecs[parsed.activeSpecIndex - 1] ??
      parsed.treeSpecs[parsed.treeSpecs.length - 1] ??
      null;
  }

  return { itemSet, skillSet, treeSpec };
}

function findMainSkillGroup(skillSet: ParsedSkillSet, preferredIndex: number): ParsedSkillGroup | null {
  const enabled = skillSet.groups.filter((g) => g.enabled && g.gems.length > 0);
  if (enabled.length === 0) return null;
  // Prefer group with largest number of linked gems (>=4), falling back to preferredIndex
  const preferred = skillSet.groups[preferredIndex - 1];
  if (preferred && preferred.enabled && preferred.gems.filter((g) => g.enabled).length >= 4) {
    return preferred;
  }
  return [...enabled].sort(
    (a, b) => b.gems.filter((g) => g.enabled).length - a.gems.filter((g) => g.enabled).length
  )[0];
}

function normalizeGemName(name: string): string {
  return name.replace(/\s+Support$/i, '').trim();
}

export function diffCharacterAgainstBenchmark(opts: {
  game: GameId;
  playerXmlPath: string;
  playerBuild: ParsedPobBuild;
  benchmark: BenchmarkRecord;
  itemSetId?: string;
  skillSetId?: string;
  treeSpecIndex?: number;
  tier?: BenchmarkTier;
  excludeMageblood?: boolean;
}): BenchmarkDiffReport {
  const { playerBuild, benchmark } = opts;
  const playerItemSet =
    playerBuild.itemSets.find((s) => s.id === playerBuild.activeItemSetId) ?? playerBuild.itemSets[0];
  const playerSkillSet =
    playerBuild.skillSets.find((s) => s.id === playerBuild.activeSkillSetId) ?? playerBuild.skillSets[0];
  const playerTreeSpec =
    playerBuild.treeSpecs[playerBuild.activeSpecIndex - 1] ?? playerBuild.treeSpecs[0] ?? null;

  const targetStage = pickStageForBenchmark(benchmark.parsed, {
    itemSetId: opts.itemSetId,
    skillSetId: opts.skillSetId,
    treeSpecIndex: opts.treeSpecIndex,
    tier: opts.tier,
    excludeMageblood: opts.excludeMageblood
  });

  // 1. Gear Diff
  const gearDiff: GearSlotDiff[] = [];
  for (const { slot, cn } of CORE_SLOTS) {
    const pId = playerItemSet?.slots[slot];
    const tId = targetStage.itemSet?.slots[slot];
    const pItem = pId ? playerBuild.items[pId] : null;
    const tItem = tId ? benchmark.parsed.items[tId] : null;

    let status: GearSlotDiff['status'] = 'both_empty';
    let note = '';

    if (!pItem && !tItem) {
      status = 'both_empty';
      note = '双方均空槽';
    } else if (!pItem && tItem) {
      status = tItem.isUnique ? 'missing_unique' : 'upgrade_rare';
      note = `当前缺装，标杆使用 ${tItem.name} (${tItem.baseType})`;
    } else if (pItem && !tItem) {
      status = 'player_extra';
      note = `标杆未配此槽，你穿戴 ${pItem.name}`;
    } else if (pItem && tItem) {
      if (tItem.isUnique && pItem.isUnique) {
        if (pItem.name.toLowerCase() === tItem.name.toLowerCase()) {
          status = 'match';
          note = `同款传奇 ${tItem.name}`;
        } else {
          status = 'different_unique';
          note = `你穿 ${pItem.name}，标杆用 ${tItem.name}`;
        }
      } else if (tItem.isUnique && !pItem.isUnique) {
        status = 'missing_unique';
        note = `标杆核心传奇 ${tItem.name} (${tItem.baseType})，当前为黄装 ${pItem.baseType}`;
      } else if (!tItem.isUnique && pItem.isUnique) {
        status = 'upgrade_rare';
        note = `标杆换成了高阶黄装底材 ${tItem.baseType}，当前为传奇 ${pItem.name}`;
      } else {
        const sameBase = pItem.baseType.toLowerCase() === tItem.baseType.toLowerCase();
        status = sameBase ? 'match' : 'upgrade_rare';
        note = sameBase
          ? `同底材黄装 (${tItem.baseType})，重点核对词缀档位`
          : `黄装底材差异：你用 ${pItem.baseType} → 标杆用 ${tItem.baseType}`;
      }
    }

    gearDiff.push({
      slot,
      slotCn: cn,
      status,
      playerItem: pItem
        ? { name: pItem.name, baseType: pItem.baseType, rarity: pItem.rarity, isUnique: pItem.isUnique }
        : null,
      targetItem: tItem
        ? {
            name: tItem.name,
            baseType: tItem.baseType,
            rarity: tItem.rarity,
            isUnique: tItem.isUnique,
            keyMods: tItem.mods.slice(0, 6)
          }
        : null,
      note
    });
  }

  // 2. Skill & 6L Diff
  const pMain = findMainSkillGroup(playerSkillSet, playerBuild.mainSocketGroup);
  const tMain = findMainSkillGroup(targetStage.skillSet, benchmark.parsed.mainSocketGroup);

  const pActiveGem = pMain?.gems.find((g) => g.enabled && !g.isSupport);
  const tActiveGem = tMain?.gems.find((g) => g.enabled && !g.isSupport);

  const pMainSupports = (pMain?.gems ?? [])
    .filter((g) => g.enabled && g.isSupport)
    .map((g) => normalizeGemName(g.nameSpec));
  const tMainSupports = (tMain?.gems ?? [])
    .filter((g) => g.enabled && g.isSupport)
    .map((g) => normalizeGemName(g.nameSpec));

  const pSupSet = new Set(pMainSupports.map((s) => s.toLowerCase()));
  const tSupSet = new Set(tMainSupports.map((s) => s.toLowerCase()));

  const missingSupports = tMainSupports.filter((s) => !pSupSet.has(s.toLowerCase()));
  const extraPlayerSupports = pMainSupports.filter((s) => !tSupSet.has(s.toLowerCase()));

  const levelOrQualityGaps: Array<{ gem: string; player: string; target: string }> = [];
  for (const tg of (tMain?.gems ?? []).filter((g) => g.enabled)) {
    const normT = normalizeGemName(tg.nameSpec).toLowerCase();
    const pg = (pMain?.gems ?? []).find(
      (g) => g.enabled && normalizeGemName(g.nameSpec).toLowerCase() === normT
    );
    if (pg && (pg.level < tg.level || pg.quality < tg.quality)) {
      levelOrQualityGaps.push({
        gem: normalizeGemName(tg.nameSpec),
        player: `${pg.level}/${pg.quality}`,
        target: `${tg.level}/${tg.quality}`
      });
    }
  }

  const collectUtilityActives = (ss: ParsedSkillSet, excludeGroup: ParsedSkillGroup | null): string[] => {
    const out = new Set<string>();
    for (const g of ss.groups) {
      if (!g.enabled || g === excludeGroup) continue;
      for (const gem of g.gems) {
        if (gem.enabled && !gem.isSupport) {
          out.add(normalizeGemName(gem.nameSpec));
        }
      }
    }
    return Array.from(out);
  };

  const pUtil = collectUtilityActives(playerSkillSet, pMain);
  const tUtil = collectUtilityActives(targetStage.skillSet, tMain);
  const pUtilLower = new Set(pUtil.map((s) => s.toLowerCase()));
  const tUtilLower = new Set(tUtil.map((s) => s.toLowerCase()));

  // 3. Passive Tree Diff (with official CN names)
  const passiveMeta = loadPassiveNodeMeta();
  const pNodes = new Set(playerTreeSpec?.nodes ?? []);
  const tNodes = new Set(targetStage.treeSpec?.nodes ?? []);

  let sharedNodeCount = 0;
  for (const id of pNodes) {
    if (tNodes.has(id)) sharedNodeCount++;
  }
  const overlapPct =
    tNodes.size > 0 ? Math.round((sharedNodeCount / tNodes.size) * 1000) / 10 : 0;

  const isImportantNode = (id: number) => {
    const meta = passiveMeta.get(id);
    if (!meta) return false;
    return meta.isKeystone || meta.isNotable || meta.isMastery;
  };

  const sortByImportance = (ids: number[]) =>
    ids.sort((a, b) => {
      const ma = passiveMeta.get(a);
      const mb = passiveMeta.get(b);
      const wa = ma?.isKeystone ? 3 : ma?.isNotable ? 2 : ma?.isMastery ? 1 : 0;
      const wb = mb?.isKeystone ? 3 : mb?.isNotable ? 2 : mb?.isMastery ? 1 : 0;
      return wb - wa;
    });

  const missingIds = sortByImportance([...tNodes].filter((id) => !pNodes.has(id)));
  const extraIds = sortByImportance([...pNodes].filter((id) => !tNodes.has(id)));

  // Prefer Keystones/Notables/Masteries first so diff stays high-signal
  const missingImportant = missingIds.filter(isImportantNode);
  const extraImportant = extraIds.filter(isImportantNode);

  const mapNode = (id: number) => {
    const meta = passiveMeta.get(id);
    return {
      id,
      nameCn: meta?.nameCn ?? null,
      nameEn: meta?.nameEn ?? null
    };
  };

  const pMasterySet = new Set(
    (playerTreeSpec?.masteryEffects ?? []).map((m) => `${m.nodeId}:${m.effectId}`)
  );
  const missingMasteries = (targetStage.treeSpec?.masteryEffects ?? [])
    .filter((m) => !pMasterySet.has(`${m.nodeId}:${m.effectId}`))
    .map((m) => ({
      nodeId: m.nodeId,
      effectId: m.effectId,
      nodeNameCn: passiveMeta.get(m.nodeId)?.nameCn ?? passiveMeta.get(m.nodeId)?.nameEn ?? null
    }));

  // 4. Spectre Diff
  const pSpecSet = new Set(playerBuild.spectres);
  const tSpecSet = new Set(benchmark.parsed.spectres);
  const missingSpectres = benchmark.parsed.spectres.filter((s) => !pSpecSet.has(s));
  const extraSpectres = playerBuild.spectres.filter((s) => !tSpecSet.has(s));

  // Build crisp highlights
  const highlights: string[] = [];
  const missingUniques = gearDiff.filter((g) => g.status === 'missing_unique' || g.status === 'different_unique');
  if (missingUniques.length > 0) {
    highlights.push(
      `核心暗金差异（${missingUniques.length} 槽）：${missingUniques
        .slice(0, 4)
        .map((g) => `${g.slotCn}→${g.targetItem?.name}`)
        .join('、')}`
    );
  }
  if (missingSupports.length > 0) {
    highlights.push(`主技能缺少辅助石：${missingSupports.join('、')}`);
  }
  if (levelOrQualityGaps.length > 0) {
    highlights.push(
      `主技能等级/品质落后：${levelOrQualityGaps.map((x) => `${x.gem} (${x.player}→${x.target})`).join('、')}`
    );
  }
  highlights.push(
    `天赋树重合度 ${overlapPct}%（你 ${pNodes.size} 点 vs 标杆 ${tNodes.size} 点，缺失关键大点/专精 ${missingImportant.length} 个）`
  );
  if (missingSpectres.length > 0) {
    highlights.push(`灵体差异：标杆多带 ${missingSpectres.length} 种，你多带 ${extraSpectres.length} 种`);
  }

  return {
    game: opts.game,
    player: {
      xmlPath: opts.playerXmlPath,
      className: playerBuild.className,
      ascendancyName: playerBuild.ascendancyName,
      level: playerBuild.level,
      mainSkillName: pActiveGem?.nameSpec ?? playerBuild.mainSkillName
    },
    benchmark: {
      id: benchmark.id,
      title: benchmark.title,
      itemSetId: targetStage.itemSet.id,
      itemSetTitle: targetStage.itemSet.title,
      skillSetId: targetStage.skillSet.id,
      skillSetTitle: targetStage.skillSet.title,
      treeSpecIndex: targetStage.treeSpec?.index ?? 0,
      treeSpecTitle: targetStage.treeSpec?.title ?? 'Default',
      tier: targetStage.itemSet.tier,
      hasMageblood: targetStage.itemSet.hasMageblood
    },
    gearDiff,
    skillDiff: {
      mainSkillPlayer: pActiveGem?.nameSpec ?? playerBuild.mainSkillName,
      mainSkillTarget: tActiveGem?.nameSpec ?? benchmark.parsed.mainSkillName,
      playerMainSupports: pMainSupports,
      targetMainSupports: tMainSupports,
      missingSupports,
      extraPlayerSupports,
      levelOrQualityGaps,
      missingUtilityGems: tUtil.filter((u) => !pUtilLower.has(u.toLowerCase())),
      extraPlayerUtilityGems: pUtil.filter((u) => !tUtilLower.has(u.toLowerCase()))
    },
    treeDiff: {
      playerNodeCount: pNodes.size,
      targetNodeCount: tNodes.size,
      sharedNodeCount,
      overlapPct,
      missingInPlayer: (missingImportant.length > 0 ? missingImportant : missingIds).slice(0, 25).map(mapNode),
      extraInPlayer: (extraImportant.length > 0 ? extraImportant : extraIds).slice(0, 25).map(mapNode),
      playerMasteryCount: playerTreeSpec?.masteryEffects.length ?? 0,
      targetMasteryCount: targetStage.treeSpec?.masteryEffects.length ?? 0,
      missingMasteries
    },
    spectreDiff: {
      playerSpectres: playerBuild.spectres,
      targetSpectres: benchmark.parsed.spectres,
      missingInPlayer: missingSpectres,
      extraInPlayer: extraSpectres
    },
    highlights
  };
}

export function computeCohortConsensus(opts: {
  game: GameId;
  records: BenchmarkRecord[];
  ascendancy?: string;
  mainSkill?: string;
  tiers?: BenchmarkTier[];
  excludeUniques?: string[];
}): CohortConsensusReport {
  const excludeLower = (opts.excludeUniques ?? []).map((s) => s.toLowerCase());
  const ascFilter = opts.ascendancy?.trim().toLowerCase();
  const skillFilter = opts.mainSkill?.trim().toLowerCase();
  const tierSet = opts.tiers && opts.tiers.length > 0 ? new Set(opts.tiers) : null;

  const samples: Array<{
    record: BenchmarkRecord;
    itemSet: ParsedItemSet;
    skillSet: ParsedSkillSet;
    treeSpec: ParsedTreeSpec | null;
  }> = [];

  for (const rec of opts.records) {
    if (rec.game !== opts.game) continue;
    if (ascFilter && !rec.parsed.ascendancyName.toLowerCase().includes(ascFilter)) continue;
    if (skillFilter && !(rec.parsed.mainSkillName ?? '').toLowerCase().includes(skillFilter)) continue;

    for (const iset of rec.parsed.itemSets) {
      if (iset.tier === 'ag' || iset.tier === 'leveling') continue;
      if (tierSet && !tierSet.has(iset.tier)) continue;
      // Exclude unwanted uniques (e.g. Mageblood / Headhunter)
      const equippedNames = Object.values(iset.slots)
        .map((id) => rec.parsed.items[id]?.name?.toLowerCase() ?? '')
        .filter(Boolean);
      if (excludeLower.some((ex) => equippedNames.some((n) => n.includes(ex)))) continue;

      const stage = pickStageForBenchmark(rec.parsed, { itemSetId: iset.id });
      samples.push({ record: rec, ...stage });
    }
  }

  const total = samples.length;
  const gearCounts: Record<string, Map<string, number>> = {};
  const supportCounts = new Map<string, number>();
  const utilCounts = new Map<string, number>();
  const spectreCounts = new Map<string, number>();
  const nodeCounts = new Map<number, number>();

  for (const s of samples) {
    for (const { slot } of CORE_SLOTS.slice(0, 10)) {
      const id = s.itemSet.slots[slot];
      const item = id ? s.record.parsed.items[id] : null;
      if (!item) continue;
      const label = item.isUnique ? `${item.name} [Unique]` : `${item.baseType} [Rare]`;
      gearCounts[slot] = gearCounts[slot] ?? new Map();
      gearCounts[slot].set(label, (gearCounts[slot].get(label) ?? 0) + 1);
    }

    const mainG = findMainSkillGroup(s.skillSet, s.record.parsed.mainSocketGroup);
    for (const gem of (mainG?.gems ?? []).filter((g) => g.enabled && g.isSupport)) {
      const name = normalizeGemName(gem.nameSpec);
      supportCounts.set(name, (supportCounts.get(name) ?? 0) + 1);
    }
    const seenUtil = new Set<string>();
    for (const g of s.skillSet.groups) {
      if (!g.enabled || g === mainG) continue;
      for (const gem of g.gems) {
        if (gem.enabled && !gem.isSupport) {
          seenUtil.add(normalizeGemName(gem.nameSpec));
        }
      }
    }
    for (const u of seenUtil) {
      utilCounts.set(u, (utilCounts.get(u) ?? 0) + 1);
    }
    for (const sp of new Set(s.record.parsed.spectres)) {
      spectreCounts.set(sp, (spectreCounts.get(sp) ?? 0) + 1);
    }
    for (const nid of new Set(s.treeSpec?.nodes ?? [])) {
      nodeCounts.set(nid, (nodeCounts.get(nid) ?? 0) + 1);
    }
  }

  const toTopList = (m: Map<string, number>, topN = 10): ConsensusEntry[] =>
    [...m.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, topN)
      .map(([name, count]) => ({
        name,
        count,
        total,
        pct: total > 0 ? Math.round((count / total) * 1000) / 10 : 0
      }));

  const gearBySlot: Record<string, ConsensusEntry[]> = {};
  for (const [slot, m] of Object.entries(gearCounts)) {
    gearBySlot[slot] = toTopList(m, 5);
  }

  const passiveMeta = loadPassiveNodeMeta();
  const topPassiveNodes = [...nodeCounts.entries()]
    .filter(([nid]) => {
      const meta = passiveMeta.get(nid);
      return Boolean(meta && (meta.isKeystone || meta.isNotable));
    })
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20)
    .map(([nodeId, count]) => {
      const meta = passiveMeta.get(nodeId);
      return {
        nodeId,
        name: meta?.nameEn ?? `#${nodeId}`,
        nameCn: meta?.nameCn ?? null,
        count,
        total,
        pct: total > 0 ? Math.round((count / total) * 1000) / 10 : 0
      };
    });

  return {
    game: opts.game,
    cohortSize: total,
    filterSummary: [
      opts.ascendancy ? `ascendancy=${opts.ascendancy}` : 'all ascendancies',
      opts.mainSkill ? `skill=${opts.mainSkill}` : 'all skills',
      opts.tiers?.length ? `tiers=${opts.tiers.join(',')}` : 'tiers=early/mid/late/endgame',
      excludeLower.length ? `exclude=${opts.excludeUniques!.join(',')}` : 'no exclusions'
    ].join(' | '),
    includedBenchmarks: samples.map((s) => ({
      id: s.record.id,
      title: s.record.title,
      stageTitle: s.itemSet.title,
      tier: s.itemSet.tier
    })),
    gearBySlot,
    mainSupports: toTopList(supportCounts, 12),
    utilityGems: toTopList(utilCounts, 16),
    spectres: toTopList(spectreCounts, 10),
    topPassiveNodes
  };
}
