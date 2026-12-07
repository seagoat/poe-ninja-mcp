import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { computeCohortConsensus, diffCharacterAgainstBenchmark } from '../diff-engine.js';
import { BenchmarkLibrary } from '../library.js';
import { normalizePobbInRawUrl } from '../ninja-client.js';
import { classifyStageTier, decodePobCodeToXml, parsePobXml, stripPobColorCodes } from '../pob-parser.js';

const SAMPLE_PLAYER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding>
  <Build className="Witch" ascendClassName="Necromancer" level="94" mainSocketGroup="1">
    <Spectre id="Metadata/Monsters/LeagueAzmeri/SpecialCorpses/TurtleHigh"/>
  </Build>
  <Tree activeSpec="1">
    <Spec classId="3" ascendClassId="3" nodes="1001,1002,1003" masteryEffects="{1002,5555}">
    </Spec>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1" title="Default">
      <Skill enabled="true" slot="Body Armour">
        <Gem nameSpec="Animate Weapon of Ranged Arms" skillId="AnimateWeaponAltY" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Void Manipulation" skillId="SupportVoidManipulation" level="20" quality="8" enabled="true"/>
        <Gem nameSpec="Minion Damage" skillId="SupportMinionDamage" level="20" quality="0" enabled="true"/>
        <Gem nameSpec="Unleash" skillId="SupportUnleash" level="20" quality="0" enabled="true"/>
      </Skill>
      <Skill enabled="true" slot="Helmet">
        <Gem nameSpec="Despair" skillId="Despair" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: UNIQUE
The Covenant
Spidersilk Robe
Implicits: 0
Socketed Gems are Supported by Level 29 Added Chaos Damage
    </Item>
    <Item id="2">
Rarity: RARE
Starter Wand
Convoking Wand
Implicits: 0
+1 to Level of all Minion Skill Gems
    </Item>
    <ItemSet id="1" title="Default">
      <Slot name="Body Armour" itemId="1"/>
      <Slot name="Weapon 1" itemId="2"/>
    </ItemSet>
  </Items>
</PathOfBuilding>`;

const SAMPLE_BENCH_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding>
  <Build className="Witch" ascendClassName="Necromancer" level="96" mainSocketGroup="1">
    <Spectre id="Metadata/Monsters/LeagueAzmeri/SpecialCorpses/TurtleHigh"/>
    <Spectre id="Metadata/Monsters/LeagueAzmeri/SpecialCorpses/TigerHigh"/>
  </Build>
  <Tree activeSpec="1">
    <Spec title="^1Mid: Ashes + cluster" classId="3" ascendClassId="3" nodes="1001,1002,1004,1005" masteryEffects="{1002,5555},{1005,7777}">
    </Spec>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1" title="^1Mid: Ashes + large cluster {1}">
      <Skill enabled="true" slot="Body Armour">
        <Gem nameSpec="Animate Weapon of Ranged Arms" skillId="AnimateWeaponAltY" level="21" quality="20" enabled="true"/>
        <Gem nameSpec="Awakened Void Manipulation" skillId="SupportAwakenedVoidManipulation" level="5" quality="20" enabled="true"/>
        <Gem nameSpec="Minion Damage" skillId="SupportMinionDamage" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Unleash" skillId="SupportUnleash" level="20" quality="20" enabled="true"/>
      </Skill>
      <Skill enabled="true" slot="Helmet">
        <Gem nameSpec="Despair" skillId="Despair" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Haste" skillId="Haste" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: UNIQUE
The Covenant
Spidersilk Robe
Implicits: 0
Socketed Gems are Supported by Level 29 Added Chaos Damage
    </Item>
    <Item id="2">
Rarity: UNIQUE
Ashes of the Stars
Onyx Amulet
Implicits: 0
+1 to Level of all Skill Gems
+30% to Quality of all Skill Gems
    </Item>
    <Item id="3">
Rarity: UNIQUE
Mageblood
Heavy Belt
Implicits: 0
Magic Utility Flasks cannot be Used
    </Item>
    <ItemSet id="1" title="^1Mid: Ashes + large cluster {1}">
      <Slot name="Body Armour" itemId="1"/>
      <Slot name="Amulet" itemId="2"/>
    </ItemSet>
    <ItemSet id="2" title="^xC8A15AMageblood min-max {1}">
      <Slot name="Body Armour" itemId="1"/>
      <Slot name="Amulet" itemId="2"/>
      <Slot name="Belt" itemId="3"/>
    </ItemSet>
  </Items>
</PathOfBuilding>`;

test('stripPobColorCodes, classifyStageTier, and normalizePobbInRawUrl handle PoB titles and /u/ links cleanly', () => {
  assert.equal(stripPobColorCodes('^1Mid: Ashes + large cluster {9}'), 'Mid: Ashes + large cluster {9}');
  assert.equal(classifyStageTier('^1Mid: Ashes + large cluster {9}'), 'mid');
  assert.equal(classifyStageTier('^xC8A15AMageblood min-max: no budget {13}'), 'endgame');
  assert.equal(classifyStageTier('^x9A8F80Animate Guardian: late gear'), 'ag');
  assert.equal(normalizePobbInRawUrl('https://pobb.in/7qRxhuedkhHw'), 'https://pobb.in/7qRxhuedkhHw/raw');
  assert.equal(
    normalizePobbInRawUrl('https://pobb.in/u/SleepyCat/PRAW330'),
    'https://pobb.in/u/SleepyCat/PRAW330/raw'
  );
});

test('decodePobCodeToXml round-trips Base64+zlib export codes', () => {
  const deflated = zlib.deflateSync(Buffer.from(SAMPLE_PLAYER_XML, 'utf8'));
  const code = deflated.toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
  const decoded = decodePobCodeToXml(code);
  assert.ok(decoded.includes('Animate Weapon of Ranged Arms'));
});

test('library import, 4-dim diff, and Mageblood-excluded cohort consensus work end-to-end', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe-ninja-mcp-test-'));
  try {
    const lib = new BenchmarkLibrary(tmpDir);
    const bench = lib.saveXmlBenchmark({
      game: 'poe1',
      title: 'Sleepycat Test Guide',
      sourceKind: 'xml_file',
      sourceRef: 'test:sleepycat',
      xml: SAMPLE_BENCH_XML
    });

    assert.equal(bench.parsed.itemSets.length, 2);
    assert.equal(bench.parsed.itemSets[0].hasMageblood, false);
    assert.equal(bench.parsed.itemSets[1].hasMageblood, true);

    const playerBuild = parsePobXml(SAMPLE_PLAYER_XML);
    const diff = diffCharacterAgainstBenchmark({
      game: 'poe1',
      playerXmlPath: 'player.xml',
      playerBuild,
      benchmark: bench,
      tier: 'mid',
      excludeMageblood: true
    });

    assert.equal(diff.benchmark.itemSetId, '1');
    assert.equal(diff.benchmark.hasMageblood, false);
    const amulet = diff.gearDiff.find((g) => g.slot === 'Amulet');
    assert.equal(amulet?.status, 'missing_unique');
    assert.equal(amulet?.targetItem?.name, 'Ashes of the Stars');
    assert.ok(diff.skillDiff.missingSupports.includes('Awakened Void Manipulation'));
    assert.ok(diff.skillDiff.missingUtilityGems.includes('Haste'));
    assert.ok(diff.spectreDiff.missingInPlayer.includes('Metadata/Monsters/LeagueAzmeri/SpecialCorpses/TigerHigh'));

    const consensus = computeCohortConsensus({
      game: 'poe1',
      records: lib.listAll('poe1'),
      ascendancy: 'Necromancer',
      excludeUniques: ['Mageblood']
    });
    assert.equal(consensus.cohortSize, 1);
    assert.equal(consensus.gearBySlot['Body Armour']?.[0]?.name, 'The Covenant [Unique]');
    assert.equal(consensus.gearBySlot['Body Armour']?.[0]?.pct, 100);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
