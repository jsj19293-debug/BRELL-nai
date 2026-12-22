import { stripImageMetadata } from '@/lib/exif-stripper'
import { useSettingsStore } from '@/stores/settings-store'
import { toast } from '@/components/ui/use-toast'
import i18n from '@/i18n'

const decodeBase64 = (base64: string) => {
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
    return bytes
}

/**
 * 생성한 이미지를 파일로 쓰기 직전의 바이트.
 * "EXIF 제거"가 켜져 있으면 EXIF와 프롬프트 메타데이터(알파 채널에 숨은 정보 포함)를 지운다.
 * 지우지 못하면 이미지를 잃지 않게 원본 그대로 돌려주고 알린다.
 */
export async function imageBytesForSave(imageBase64: string, format: 'png' | 'webp'): Promise<Uint8Array> {
    const raw = imageBase64.replace(/^data:image\/[a-z]+;base64,/i, '')
    if (!useSettingsStore.getState().stripExifOnSave) return decodeBase64(raw)
    try {
        const stripped = await stripImageMetadata(`data:image/${format};base64,${raw}`, format)
        return new Uint8Array(await stripped.blob.arrayBuffer())
    } catch (error) {
        console.warn('[Save] EXIF strip failed, saving the original bytes:', error)
        toast({
            title: i18n.t('exifStrip.failedTitle', 'EXIF를 지우지 못했습니다'),
            description: i18n.t('exifStrip.failedDesc', '이 이미지는 메타데이터가 남은 원본 그대로 저장했습니다.'),
            variant: 'destructive',
        })
        return decodeBase64(raw)
    }
}
