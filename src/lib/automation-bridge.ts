// 부서장(디버깅 포트)이 화면 상태와 상관없이 나이트메어를 다룰 수 있게 스토어를 창에 내놓는다.
// 프롬프트 칸이 접혀 있거나 캐릭터 패널이 닫혀 있어도, 여기로 값을 넣고 생성할 수 있다.
//   __nm.gen.getState()   : basePrompt · additionalPrompt · detailPrompt · negativePrompt, setBasePrompt(…) …, generate()
//   __nm.chars.getState() : characters, addCharacter({name,prompt,negative,enabled}), updateCharacter(id,{…}), removeCharacter(id)
//   __nm.refs.getState()  : characterImages (이미지 참조), updateCharacterImage(id,{enabled})
//   __nm.cady.getState()  : entries (캐디북), applyCharacter(id), applyOutfit(id)
import { useGenerationStore } from '@/stores/generation-store'
import { useCharacterPromptStore } from '@/stores/character-prompt-store'
import { useCharacterStore } from '@/stores/character-store'
import { useCadybookStore } from '@/stores/cadybook-store'

export function installAutomationBridge(): void {
    ;(window as unknown as Record<string, unknown>).__nm = {
        gen: useGenerationStore,
        chars: useCharacterPromptStore,
        refs: useCharacterStore,
        cady: useCadybookStore,
    }
}
