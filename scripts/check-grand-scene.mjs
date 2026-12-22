import assert from 'node:assert/strict'
import { planGrandScenes, findGrandPreset, clampGrandCount } from '../src/lib/grand-scene.ts'
import { planReservation, reservationSeed } from '../src/lib/scene-reservation.ts'
import { assetBehaviourEnabled, characterAssetProgress } from '../src/lib/character-asset-presets.ts'

// 대형 씬모드: 고른 씬을 캐릭터 순서대로 한 명씩 예약한다.
const scene = (id, name) => ({ id, name, scenePrompt: `${name} prompt`, queueCount: 0, images: [], createdAt: 1 })
const presets = [{ id: 'work', name: '작품', createdAt: 1, scenes: [scene('s1', '동창회'), scene('s2', '바다'), scene('s3', '교실')] }]
const base = 'C:\\Pictures\\Nightmare_Scene'
const request = {
    presetId: 'work',
    sceneIds: ['s1'],
    characters: [{ id: 'a', name: 'A캐릭', referenceIds: [] }, { id: 'b', name: 'B캐릭', referenceIds: ['r1', 'r1'] }, { id: 'c', name: '', referenceIds: [] }],
    count: 2,
    sceneBasePath: base,
}
const first = planGrandScenes(presets, request, index => `grand-${index}`, 100)
assert.deepEqual(first.presetIds, ['grand-0', 'grand-1', 'grand-2'])
assert.equal(first.images, 6)
const a = findGrandPreset(first.presets, 'a', 'work')
assert.equal(a.name, '[대형] A캐릭 - 작품')
assert.equal(a.scenes.length, 1)
assert.equal(a.scenes[0].sourceSceneId, 's1')
assert.equal(a.scenes[0].queueCount, 2)
assert.equal(a.scenes[0].scenePrompt, '동창회 prompt')
assert.equal(a.scenes[0].folderPath, `${base}\\대형씬\\A캐릭\\동창회`)
assert.equal(a.characterAsset.grand, true)
assert.equal(a.characterAsset.reservation, true)
assert.equal(a.characterAsset.i2iCycle, undefined)
assert.deepEqual(findGrandPreset(first.presets, 'b', 'work').characterAsset.referenceIds, ['r1'])
assert.equal(findGrandPreset(first.presets, 'c', 'work').characterAsset.characterName, '캐릭터 3')
// 원본 작품은 그대로
assert.equal(first.presets[0].scenes[0].queueCount, 0)

// 다시 예약: 같은 프리셋을 쓰고, 뽑은 그림은 두고, 새로 고른 씬은 덧붙이고, 안 고른 씬 예약은 0, 레퍼런스 선택은 새 값으로.
const drawn = first.presets.map(preset => preset.id === 'grand-0'
    ? { ...preset, scenes: preset.scenes.map(item => ({ ...item, queueCount: 0, images: [{ id: 'i1' }] })) }
    : preset)
drawn[0] = { ...drawn[0], scenes: drawn[0].scenes.map(item => item.id === 's1' ? { ...item, scenePrompt: '고친 prompt' } : item) }
const second = planGrandScenes(drawn, { ...request, sceneIds: ['s2', 's1'], characters: [{ id: 'a', name: 'A캐릭', referenceIds: ['r9'] }], count: 1 }, index => `again-${index}`, 200)
assert.deepEqual(second.presetIds, ['grand-0'])
assert.equal(second.presets.length, drawn.length)
const a2 = findGrandPreset(second.presets, 'a', 'work')
assert.equal(a2.scenes.length, 2)
assert.equal(a2.scenes[0].images.length, 1)
assert.equal(a2.scenes[0].queueCount, 1)
assert.equal(a2.scenes[0].scenePrompt, '고친 prompt')
assert.equal(a2.scenes[0].folderPath, `${base}\\대형씬\\A캐릭\\동창회`)
assert.equal(a2.scenes[1].sourceSceneId, 's2')
assert.deepEqual(a2.characterAsset.referenceIds, ['r9'])
const third = planGrandScenes(second.presets, { ...request, sceneIds: ['s2'], characters: [{ id: 'a', name: 'A캐릭', referenceIds: [] }] }, index => `x-${index}`, 300)
const a3 = findGrandPreset(third.presets, 'a', 'work')
assert.equal(a3.scenes.find(item => item.sourceSceneId === 's1').queueCount, 0)
assert.equal(a3.scenes.find(item => item.sourceSceneId === 's2').queueCount, 2)

// 고른 것이 없으면 아무것도 만들지 않는다.
assert.deepEqual(planGrandScenes(presets, { ...request, sceneIds: [] }, index => `n-${index}`, 1).presetIds, [])
assert.deepEqual(planGrandScenes(presets, { ...request, presetId: 'none' }, index => `n-${index}`, 1).presetIds, [])
assert.equal(clampGrandCount(0), 1)
assert.equal(clampGrandCount(99), 20)

// 스위치와 상관없이 그 캐릭터만 쓰고, 시드는 평소 설정을 따르고, 예약대형과 섞이지 않는다.
assert.equal(assetBehaviourEnabled(a, { characterAssetScenesEnabled: false, sceneReservationEnabled: false }), true)
assert.equal(reservationSeed(a.characterAsset), null)
assert.equal(characterAssetProgress(first.presets, 'reservation').length, 0)
const reserved = planReservation(first.presets, {
    characters: [{ id: 'a', name: 'A캐릭', referenceIds: [] }], presetIds: ['work'], sceneLimit: null,
    seedMode: 'random', i2iSeedMode: 'random', fixedSeed: 0, sceneBasePath: base,
}, index => `reserve-${index}`, 400)
assert.equal(reserved.jobs[0].resumed, false)
assert.equal(reserved.jobs[0].presetId, 'reserve-0')

console.log('Grand scene checks passed: order, per-character presets, re-run, references, separation from reservation.')
