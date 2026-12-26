// 이미지에서 복원: 실제 이미지에서 본 형식으로 씬 프롬프트 · 캐릭터 · 캐릭터씬이 되살아나는지 확인한다.
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const dir = mkdtempSync(join(tmpdir(), 'image-restore-'))
const out = join(dir, 'image-restore.mjs')
buildSync({ entryPoints: ['src/lib/image-restore.ts'], bundle: true, format: 'esm', outfile: out, logLevel: 'silent' })
const { buildRestoreBackup, remainderAfter, stripQuality } = await import(pathToFileURL(out).href)

const base = '0.5::artist:a::, \n0.45::artist:b ::,\n1.5::semi-lineless:: , 0.7::glossy skin::, '
const negative = 'nsfw, lowres, \nartist:bkub'
const quality = ', very aesthetic, masterpiece, no text'
const caption = (scene) => `0.5::artist:a::, \n0.45::artist:b ::, \n1.5::semi-lineless::, 0.7::glossy skin::, , ${scene}${quality}`
const b64 = (value) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64')
const character = (id, name) => ({ id, name, prompt: `1girl, ${name}\n#의상프롬\ndress`, negative: '', promptEnabled: true, negativeEnabled: true, costumeEnabled: true, position: { x: 0.5, y: 0.5 } })
const meta = (fileName, scene, characters, references = []) => ({
    fileName,
    modifiedMs: 1,
    params: b64({ version: 1, qualityToggle: true, ucPreset: 0, promptParts: { base, additional: '', detail: '', negative }, generationSources: { characterPrompts: characters, characterReferences: references, vibeReferences: [], characterPositionEnabled: false } }),
    comment: JSON.stringify({ width: 1024, height: 1024, steps: 16, scale: 5.3, cfg_rescale: 0.16, sampler: 'k_euler', v4_prompt: { caption: { base_caption: caption(scene), char_captions: [] } }, v4_negative_prompt: { caption: { base_caption: 'nsfw, lowres, artist:bkub', char_captions: [] } } }),
})
const sceneOf = (root, name, time, prompt, characters, references) => ({
    name,
    path: `${root}\\${name}`,
    files: [{ path: `${root}\\${name}\\Nightmare_SCENE_${time}.png`, name: `Nightmare_SCENE_${time}.png`, modifiedMs: 1 }],
    meta: meta(`Nightmare_SCENE_${time}.png`, prompt, characters, references),
})

assert.equal(stripQuality(remainderAfter(caption('solo, 3::portrait::, \nexpressionless'), base).rest), 'solo, 3::portrait::, \nexpressionless')

const queen = character('c-queen', '하트여왕')
const anchor = character('c-anchor', '백도현')
const scan = {
    root: 'C:\\save',
    sceneRoot: 'C:\\save\\Nightmare_Scene',
    skipped: ['빈폴더'],
    mainCount: 2,
    main: [
        { ...meta('Nightmare_1798256322017.png', '', [queen, character('c-mage', '알라딘마법사')]) },
        { ...meta('Nightmare_1798256000000.png', '', [{ ...queen, prompt: 'old prompt' }]), comment: null },
    ],
    presets: [
        { folder: '작품', group: null, scenes: [
            sceneOf('C:\\save\\Nightmare_Scene\\작품', '10 애원', 1798253593032, 'begging', [queen]),
            sceneOf('C:\\save\\Nightmare_Scene\\작품', '2 웃음', 1798253555429, 'smile', [anchor]),
            { name: '3 빈', path: 'x', files: [{ path: 'x\\a.webp', name: 'a.webp', modifiedMs: 5 }], meta: null },
        ] },
        { folder: '작품 (복사본 2)', group: null, scenes: [sceneOf('C:\\save\\Nightmare_Scene\\작품 (복사본 2)', '2 웃음', 1798253555999, 'smile', [queen])] },
        { folder: '예약대형', group: '백도현 뉴스앵커', scenes: [
            sceneOf('C:\\save\\Nightmare_Scene\\예약대형\\백도현 뉴스앵커', '2 웃음', 1796815816998, 'smile', [anchor], [{ id: 'ref-1', name: 'r' }]),
            sceneOf('C:\\save\\Nightmare_Scene\\예약대형\\백도현 뉴스앵커', '10 애원', 1796815908057, 'begging', [anchor]),
        ] },
    ],
}

const { backup, summary } = buildRestoreBackup(scan, 1798260000000)
const presets = backup['nais2-forge-scenes'].state.presets
assert.equal(summary.presets, 3)
assert.equal(summary.scenes, 6)
assert.equal(summary.characters, 3)
assert.equal(summary.characterScenes, 1)
assert.deepEqual(summary.skipped, ['빈폴더'])
assert.deepEqual(summary.unreadable, ['작품 / 3 빈'])

const original = presets.find(preset => preset.name === '작품')
assert.deepEqual(original.scenes.map(scene => scene.name), ['2 웃음', '3 빈', '10 애원'])
assert.equal(original.scenes[0].scenePrompt, 'smile')
assert.equal(original.scenes[0].sceneNegativePrompt, '')
assert.equal(original.scenes[0].width, 1024)
assert.equal(original.scenes[0].images[0].url, 'C:\\save\\Nightmare_Scene\\작품\\2 웃음\\Nightmare_SCENE_1798253555429.png')
assert.equal(original.scenes[0].images[0].timestamp, 1798253555429)
assert.equal(original.scenes[0].folderPath, 'C:\\save\\Nightmare_Scene\\작품\\2 웃음')
assert.equal(original.characterAsset, undefined)

// 직접 복사한 작품은 그대로 둔다
const copy = presets.find(preset => preset.name === '작품 (복사본 2)')
assert.equal(copy.characterAsset, undefined)

// 예약대형/<캐릭터>는 그 캐릭터의 예약 캐릭터씬으로 원본 작품에 잇는다
const reserved = presets.find(preset => preset.name === '[예약] 백도현 - 작품')
assert.ok(reserved)
assert.deepEqual(reserved.characterAsset, { parentPresetId: original.id, characterPromptId: 'c-anchor', characterName: '백도현', referenceIds: ['ref-1'], reservation: true })
assert.equal(reserved.scenes.find(scene => scene.name === '2 웃음').sourceSceneId, original.scenes[0].id)

// 캐릭터: 같은 id는 가장 최근 내용, 전부 꺼진 상태
const characters = backup['nais2-forge-character-prompts'].state.characters
assert.equal(characters.find(item => item.id === 'c-queen').prompt, queen.prompt)
assert.ok(characters.every(item => item.enabled === false))

const generation = backup['nais2-forge-generation'].state
assert.equal(generation.basePrompt, base)
assert.equal(generation.negativePrompt, negative)
assert.equal(generation.steps, 16)
assert.equal(generation.sampler, 'k_euler')
assert.equal(backup['nais2-forge-scenes'].state.activePresetId, original.id)
assert.equal(backup['nais2-forge-settings'], undefined)

rmSync(dir, { recursive: true, force: true })
console.log('Image restore checks passed.')
