// GPT 이미지: 요청 본문 만들기와 오류 문구 (Atelier 0.3.0, GPL-3.0에서 옮김).
// 전송은 src-tauri/src/gpt_image.rs가 이 PC의 Codex 로그인으로 한다.

export const GPT_MODELS = [
    'gpt-6-astra',
    'gpt-5.6-luna',
    'gpt-5.6-terra',
    'gpt-5.6-sol',
    'gpt-5.5',
    'gpt-5.4',
    'gpt-5.4-mini',
] as const

export const GPT_SIZES = [
    { value: 'auto', label: '자동' },
    { value: '1024x1024', label: '정사각' },
    { value: '1024x1536', label: '세로 2:3' },
    { value: '1536x1024', label: '가로 3:2' },
] as const

export const GPT_QUALITIES = [
    { value: 'auto', label: '자동' },
    { value: 'low', label: '낮음' },
    { value: 'medium', label: '보통' },
    { value: 'high', label: '높음' },
] as const

export const GPT_MODES = [
    { value: 'direct', label: '그대로' },
    { value: 'auto', label: '다듬어서' },
] as const

export const GPT_MAX_REFS = 16
export const GPT_MAX_ATTEMPTS = 6

export interface GptImageRef {
    b64: string
    mime: string
    name: string
}

export interface GptImageRequest {
    prompt: string
    size: string
    quality: string
    model: string
    mode: 'direct' | 'auto'
    refs: GptImageRef[]
    /** 고칠 그림. 있으면 첫 그림으로 보내고 "이 그림을 고쳐 달라"고 요청한다. */
    edit?: GptImageRef
}

/** src-tauri/src/gpt_image.rs의 GptImageError */
export interface GptImageError {
    kind: 'auth' | 'http' | 'noImage' | 'network' | 'cancelled'
    message: string
    status: number | null
    retryAfterMs: number
}

const BASE_RULES = 'Your only job is to call the image_generation tool once. Never reply with text only. Any visible text in the image (including Korean) must be spelled exactly as written in the prompt.'
const DIRECT_RULES = 'Pass the user prompt to the image_generation tool unchanged. Do not add, remove or reinterpret anything.'
const AUTO_RULES = "Turn the user prompt into a clear, detailed visual prompt that keeps the user's intent, subjects, style and any quoted text exactly. Keep the user's requested style; do not default to photorealism."
const EDIT_WHOLE = 'Edit the first image as the user asks. Keep everything the request does not mention identical: composition, characters, faces, outfits, art style and colors.'
const OTHER_REFS = 'Any other images are references only.'

const sizeLine = (size: string) => {
    const m = /^(\d+)x(\d+)$/.exec(size)
    if (!m) return ''
    const w = Number(m[1])
    const h = Number(m[2])
    const shape = w > h ? 'a wide landscape canvas' : w < h ? 'a tall portrait canvas' : 'a square canvas'
    return `Generate it at ${size} as ${shape}.\n\n`
}

export const buildGptImageBody = (req: GptImageRequest) => {
    const edit = req.edit
    const text = sizeLine(req.size) + (edit
        ? `${EDIT_WHOLE}${req.refs.length ? ` ${OTHER_REFS}` : ''}\n\nRequest: `
        : req.mode === 'direct'
            ? 'Generate an image with this exact prompt: '
            : 'Generate an image: ') + req.prompt
    const images = edit ? [edit, ...req.refs] : req.refs
    const content = images.length
        ? [
            ...images.map(image => ({ type: 'input_image', image_url: `data:${image.mime};base64,${image.b64}` })),
            { type: 'input_text', text },
        ]
        : text
    return {
        model: req.model,
        instructions: '',
        input: [
            { role: 'developer', content: `${BASE_RULES} ${req.mode === 'direct' ? DIRECT_RULES : AUTO_RULES}` },
            { role: 'user', content },
        ],
        tools: [{ type: 'image_generation', quality: req.quality, size: req.size, moderation: 'low' }],
        tool_choice: 'required',
        // reasoning은 보내지 않는다 (Atelier 기록: 2026-11-05부터 서버가 어떤 단계든 거절한다).
        store: false,
        stream: true,
    }
}

export const isGptImageError = (error: unknown): error is GptImageError =>
    !!error && typeof error === 'object' && typeof (error as GptImageError).kind === 'string'

export const friendlyGptError = (error: unknown) => {
    if (!isGptImageError(error)) return error instanceof Error ? error.message : String(error)
    if (error.kind === 'auth' || error.kind === 'network' || error.kind === 'cancelled') return error.message
    if (error.kind === 'noImage') return `그림 대신 글로 답했어요: ${error.message.slice(0, 160)}`
    if (error.status === 429) return 'ChatGPT 사용 한도에 걸렸어요. 잠시 뒤 다시 해 주세요.'
    if (error.status === 401) return 'ChatGPT 로그인이 거절됐어요. 명령 창에서 codex login을 다시 해 주세요.'
    if (error.status === 403) return 'ChatGPT가 요청을 막았어요 (403). 쓰는 요금제가 이미지 생성을 지원하지 않거나, VPN·지역 제한일 수 있어요.'
    return `ChatGPT 오류 (${error.status}): ${error.message.slice(0, 160)}`
}

/** 다시 시도해 볼 만한 오류인가: 한도(429) · 서버 오류(5xx) · 연결 끊김. */
export const isRetryableGptError = (error: unknown) => {
    if (!isGptImageError(error)) return true
    if (error.kind === 'http') return error.status === 429 || (error.status ?? 0) >= 500
    return error.kind === 'network'
}

/** n번째 시도가 실패한 뒤 기다릴 시간(ms): 5초부터 두 배씩, 최대 60초. 서버가 알려 준 시간이 더 길면 그만큼. */
export const gptRetryDelay = (attempt: number, retryAfterMs = 0) =>
    Math.max(retryAfterMs, Math.min(60_000, 5000 * 2 ** (attempt - 1)))
