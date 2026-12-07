import zlib from 'node:zlib';
import type {
  BenchmarkTier,
  ParsedGem,
  ParsedItemSet,
  ParsedPobBuild,
  ParsedPobItem,
  ParsedSkillGroup,
  ParsedSkillSet,
  ParsedTreeSpec
} from './types.js';

export function stripPobColorCodes(text: string): string {
  return text
    .replace(/\^x[0-9A-Fa-f]{6}/g, '')
    .replace(/\^[0-9]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function classifyStageTier(rawTitle: string): BenchmarkTier {
  const t = stripPobColorCodes(rawTitle).toLowerCase();
  if (/animate guardian|\bag\b|守卫/.test(t)) return 'ag';
  if (/act\s*\d|leveling|lvl\s*[1-7]\d|开荒|剧情/.test(t)) return 'leveling';
  if (/entering\s*maps|starter|early|league\s*start|transition|covenant\s*swap|起步|过渡|前期/.test(t)) return 'early';
  if (/mageblood|min-?max|no\s*budget|mirror|uber|毕业|顶配|镜像|魔血/.test(t)) return 'endgame';
  if (/late|high\s*budget|suppression|后期|高配/.test(t)) return 'late';
  if (/mid|cluster|ashes|中配|中期/.test(t)) return 'mid';
  return 'other';
}

export function decodePobCodeToXml(pobCode: string): string {
  const clean = pobCode.trim().replace(/\s+/g, '');
  if (clean.startsWith('<?xml') || clean.startsWith('<PathOfBuilding')) {
    return clean;
  }
  const b64 = clean.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const compressed = Buffer.from(padded, 'base64');
  const inflated = zlib.inflateSync(compressed);
  return inflated.toString('utf8');
}

function parseAttrs(attrText: string): Record<string, string> {
  const out: Record<string, string> = {};
  const rx = /([A-Za-z0-9_:-]+)="([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(attrText)) !== null) {
    out[m[1]] = decodeXmlEntities(m[2]);
  }
  return out;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parsePobItemBlock(id: number, rawBody: string): ParsedPobItem {
  const rawText = decodeXmlEntities(rawBody)
    .replace(/\r\n?/g, '\n')
    .trim();
  const lines = rawText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  let rarity = 'NORMAL';
  let name = '';
  let baseType = '';
  const mods: string[] = [];

  let idx = 0;
  if (lines[idx]?.startsWith('Rarity:')) {
    rarity = lines[idx].slice('Rarity:'.length).trim().toUpperCase();
    idx++;
  }
  if (rarity === 'UNIQUE' || rarity === 'RARE' || rarity === 'RELIC') {
    name = lines[idx] ?? '';
    baseType = lines[idx + 1] ?? name;
    idx += 2;
  } else {
    name = lines[idx] ?? '';
    baseType = name;
    idx += 1;
  }

  let sawImplicits = false;
  let implicitsRemaining = 0;
  for (; idx < lines.length; idx++) {
    const line = lines[idx];
    if (
      /^(Unique ID|Item Level|Quality|Sockets|LevelReq|Armour|Evasion|Energy Shield|Ward|Block|Physical Damage|Elemental Damage|Critical Strike Chance|Attacks per Second|Weapon Range|Radius|Limited to|Variant|Selected Variant|Has Alt Variant|League|Crafted|Prefix|Suffix|Corrupted|Mirrored|Split|Synthesised|Fractured Item|Shaper Item|Elder Item|Crusader Item|Redeemer Item|Hunter Item|Warlord Item|Searing Exarch Item|Eater of Worlds Item|Talisman Tier|Catalyst|Cluster Jewel)/i.test(
        line
      )
    ) {
      continue;
    }
    const impMatch = line.match(/^Implicits:\s*(\d+)/i);
    if (impMatch) {
      sawImplicits = true;
      implicitsRemaining = Number(impMatch[1]);
      continue;
    }
    if (sawImplicits) {
      const cleaned = line.replace(/^\{[^}]*\}/g, '').trim();
      if (cleaned) mods.push(cleaned);
      if (implicitsRemaining > 0) implicitsRemaining--;
    }
  }

  const isUnique = rarity === 'UNIQUE' || rarity === 'RELIC';
  const isClusterJewel = /Cluster Jewel/i.test(baseType) || /Cluster Jewel/i.test(name);

  return {
    id,
    rarity,
    name: name || baseType || `Item #${id}`,
    baseType: baseType || name || `Item #${id}`,
    rawText,
    mods,
    isUnique,
    isClusterJewel
  };
}

function parseSkillGroupsInBlock(block: string): ParsedSkillGroup[] {
  const groups: ParsedSkillGroup[] = [];
  const skillRx = /<Skill\b([^>]*)>([\s\S]*?)<\/Skill>/g;
  let m: RegExpExecArray | null;
  while ((m = skillRx.exec(block)) !== null) {
    const attrs = parseAttrs(m[1]);
    const inner = m[2];
    const gems: ParsedGem[] = [];
    const gemRx = /<Gem\b([^>]*)\/>/g;
    let gm: RegExpExecArray | null;
    while ((gm = gemRx.exec(inner)) !== null) {
      const ga = parseAttrs(gm[1]);
      const nameSpec = ga.nameSpec || ga.skillId || 'Unknown Gem';
      const skillId = ga.skillId || null;
      const isSupport =
        /Support/i.test(skillId ?? '') ||
        /Support$/i.test(nameSpec) ||
        /^Awakened\s+/i.test(nameSpec) ||
        /^(Unleash|Void Manipulation|Vile Toxins|Minion Damage|Withering Touch|Greater Multiple Projectiles|Unbound Ailments|Added Chaos Damage|Multistrike|Melee Splash|Predator|Feeding Frenzy|Meat Shield|Elemental Army|Minion Life|Empower|Enlighten|Enhance|Generosity|Lifetap|Inspiration|Increased Duration|More Duration|Arcanist Brand|Cast when Damage Taken|Hextouch|Blasphemy|Bonechill|Combustion|Returning Projectiles|Pierce|Fork|Chain|Awakened )/i.test(
          nameSpec
        );
      gems.push({
        nameSpec,
        skillId,
        level: Number(ga.level ?? 20),
        quality: Number(ga.quality ?? 0),
        enabled: ga.enabled !== 'false',
        isSupport,
        isAwakened: /^Awakened\s+/i.test(nameSpec)
      });
    }
    groups.push({
      slot: attrs.slot || null,
      label: attrs.label ? stripPobColorCodes(attrs.label) : null,
      enabled: attrs.enabled !== 'false',
      mainActiveSkill: Number(attrs.mainActiveSkill ?? 1),
      gems
    });
  }
  return groups;
}

export function parsePobXml(xml: string): ParsedPobBuild {
  const buildTag = xml.match(/<Build\b([^>]*)>/)?.[1] ?? '';
  const buildAttrs = parseAttrs(buildTag);

  const spectres = [...xml.matchAll(/<Spectre\b[^>]*id="([^"]+)"/g)].map((m) => decodeXmlEntities(m[1]));

  // Parse <Items> block
  const itemsBlock = xml.match(/<Items\b([^>]*)>([\s\S]*?)<\/Items>/);
  const itemsAttrs = parseAttrs(itemsBlock?.[1] ?? '');
  const itemsInner = itemsBlock?.[2] ?? '';

  const items: Record<number, ParsedPobItem> = {};
  const itemRx = /<Item\b([^>]*)>([\s\S]*?)<\/Item>/g;
  let im: RegExpExecArray | null;
  while ((im = itemRx.exec(itemsInner)) !== null) {
    const attrs = parseAttrs(im[1]);
    const id = Number(attrs.id);
    if (!Number.isFinite(id)) continue;
    items[id] = parsePobItemBlock(id, im[2]);
  }

  const itemSets: ParsedItemSet[] = [];
  const itemSetRx = /<ItemSet\b([^>]*)>([\s\S]*?)<\/ItemSet>/g;
  let ism: RegExpExecArray | null;
  while ((ism = itemSetRx.exec(itemsInner)) !== null) {
    const attrs = parseAttrs(ism[1]);
    const title = stripPobColorCodes(attrs.title || `ItemSet ${attrs.id || itemSets.length + 1}`);
    const slots: Record<string, number> = {};
    const slotRx = /<Slot\b([^>]*)\/>/g;
    let sm: RegExpExecArray | null;
    while ((sm = slotRx.exec(ism[2])) !== null) {
      const sa = parseAttrs(sm[1]);
      const itemId = Number(sa.itemId ?? 0);
      if (sa.name && itemId > 0 && items[itemId]) {
        slots[sa.name] = itemId;
      }
    }
    const beltItem = slots['Belt'] ? items[slots['Belt']] : null;
    const hasMageblood = Boolean(beltItem && /Mageblood/i.test(beltItem.name));
    const hasHeadhunter = Boolean(beltItem && /Headhunter/i.test(beltItem.name));
    itemSets.push({
      id: attrs.id || String(itemSets.length + 1),
      title,
      tier: classifyStageTier(title),
      hasMageblood,
      hasHeadhunter,
      slots
    });
  }

  // Fallback if XML has direct <Slot> without <ItemSet>
  if (itemSets.length === 0) {
    const slots: Record<string, number> = {};
    const slotRx = /<Slot\b([^>]*)\/>/g;
    let sm: RegExpExecArray | null;
    while ((sm = slotRx.exec(itemsInner)) !== null) {
      const sa = parseAttrs(sm[1]);
      const itemId = Number(sa.itemId ?? 0);
      if (sa.name && itemId > 0 && items[itemId]) {
        slots[sa.name] = itemId;
      }
    }
    const beltItem = slots['Belt'] ? items[slots['Belt']] : null;
    itemSets.push({
      id: '1',
      title: 'Default',
      tier: 'other',
      hasMageblood: Boolean(beltItem && /Mageblood/i.test(beltItem.name)),
      hasHeadhunter: Boolean(beltItem && /Headhunter/i.test(beltItem.name)),
      slots
    });
  }

  // Parse <Skills>
  const skillsBlock = xml.match(/<Skills\b([^>]*)>([\s\S]*?)<\/Skills>/);
  const skillsAttrs = parseAttrs(skillsBlock?.[1] ?? '');
  const skillsInner = skillsBlock?.[2] ?? '';

  const skillSets: ParsedSkillSet[] = [];
  const skillSetRx = /<SkillSet\b([^>]*)>([\s\S]*?)<\/SkillSet>/g;
  let ssm: RegExpExecArray | null;
  while ((ssm = skillSetRx.exec(skillsInner)) !== null) {
    const attrs = parseAttrs(ssm[1]);
    const title = stripPobColorCodes(attrs.title || `SkillSet ${attrs.id || skillSets.length + 1}`);
    skillSets.push({
      id: attrs.id || String(skillSets.length + 1),
      title,
      tier: classifyStageTier(title),
      groups: parseSkillGroupsInBlock(ssm[2])
    });
  }
  if (skillSets.length === 0) {
    skillSets.push({
      id: '1',
      title: 'Default',
      tier: 'other',
      groups: parseSkillGroupsInBlock(skillsInner)
    });
  }

  // Parse <Tree>
  const treeBlock = xml.match(/<Tree\b([^>]*)>([\s\S]*?)<\/Tree>/);
  const treeAttrs = parseAttrs(treeBlock?.[1] ?? '');
  const treeInner = treeBlock?.[2] ?? '';

  const treeSpecs: ParsedTreeSpec[] = [];
  const specRx = /<Spec\b([^>]*)>([\s\S]*?)<\/Spec>/g;
  let spm: RegExpExecArray | null;
  while ((spm = specRx.exec(treeInner)) !== null) {
    const attrs = parseAttrs(spm[1]);
    const title = stripPobColorCodes(attrs.title || `Tree ${treeSpecs.length + 1}`);
    const nodes = (attrs.nodes ?? '')
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);
    const masteryEffects: Array<{ nodeId: number; effectId: number }> = [];
    for (const mm of (attrs.masteryEffects ?? '').matchAll(/\{(\d+),(\d+)\}/g)) {
      masteryEffects.push({ nodeId: Number(mm[1]), effectId: Number(mm[2]) });
    }
    const socketJewels: Record<number, number> = {};
    for (const jm of spm[2].matchAll(/<Socket\b([^>]*)\/>/g)) {
      const ja = parseAttrs(jm[1]);
      const nodeId = Number(ja.nodeId ?? 0);
      const itemId = Number(ja.itemId ?? 0);
      if (nodeId > 0 && itemId > 0) {
        socketJewels[nodeId] = itemId;
      }
    }
    treeSpecs.push({
      index: treeSpecs.length + 1,
      title,
      tier: classifyStageTier(title),
      classId: Number(attrs.classId ?? 0),
      ascendClassId: Number(attrs.ascendClassId ?? 0),
      nodes,
      masteryEffects,
      socketJewels
    });
  }

  const activeItemSetId = itemsAttrs.activeItemSet || itemSets[0]?.id || '1';
  const activeSkillSetId = skillsAttrs.activeSkillSet || skillSets[0]?.id || '1';
  const activeSpecIndex = Number(treeAttrs.activeSpec ?? 1);
  const mainSocketGroup = Number(buildAttrs.mainSocketGroup ?? 1);

  const activeSkillSet =
    skillSets.find((s) => s.id === activeSkillSetId) ?? skillSets[0];
  const mainGroup = activeSkillSet?.groups[mainSocketGroup - 1] ?? activeSkillSet?.groups[0];
  const mainActiveGem =
    mainGroup?.gems.find((g) => g.enabled && !g.isSupport) ?? mainGroup?.gems[0];

  return {
    className: buildAttrs.className || 'Unknown',
    ascendancyName: buildAttrs.ascendClassName || buildAttrs.className || 'Unknown',
    level: Number(buildAttrs.level ?? 1),
    mainSocketGroup,
    mainSkillName: mainActiveGem?.nameSpec ?? null,
    pantheonMajor: buildAttrs.pantheonMajorGod || null,
    pantheonMinor: buildAttrs.pantheonMinorGod || null,
    bandit: buildAttrs.bandit || null,
    spectres,
    items,
    itemSets,
    skillSets,
    treeSpecs,
    activeItemSetId,
    activeSkillSetId,
    activeSpecIndex
  };
}
