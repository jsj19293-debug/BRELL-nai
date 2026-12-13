// JSX 편집: 왼쪽에 코드, 오른쪽에 바로 그려지는 미리보기 (에덴·우마이 상태창 JSX 확인용).
// React·Babel은 미리보기 안에서 jsdelivr로 불러온다 (인터넷 필요).
import { useEffect, useMemo, useState } from 'react'
import { open as openDialog, save } from '@tauri-apps/plugin-dialog'
import { readTextFile, writeTextFile } from '@tauri-apps/plugin-fs'
import { FolderOpen, Play, Save } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

const FRAMES: Array<{ id: string; label: string; width: string }> = [
    { id: 'full', label: '칸 전체', width: '100%' },
    { id: 'pc', label: 'PC 1024', width: '1024px' },
    { id: 'eden', label: '에덴 720', width: '720px' },
    { id: 'm', label: '휴대폰 390', width: '390px' },
]
const KEY = 'jsxStudio.code'
const SAMPLE = `export default function App() {
  const [n, setN] = React.useState(0)
  return (
    <div style={{ padding: 16, fontFamily: 'system-ui' }}>
      <h3>상태창 미리보기</h3>
      <button onClick={() => setN(n + 1)}>눌러 보기 {n}</button>
    </div>
  )
}`

function previewDoc(code: string, dark: boolean): string {
    const src = JSON.stringify(code)
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{margin:0;font-family:system-ui,'Malgun Gothic',sans-serif;background:${dark ? '#111' : '#fff'};color:${dark ? '#eee' : '#111'}}#err{white-space:pre-wrap;color:#e5484d;font:12px/1.5 monospace;padding:12px}</style>
<script src="https://cdn.jsdelivr.net/npm/react@18.3.1/umd/react.development.js"></script>
<script src="https://cdn.jsdelivr.net/npm/react-dom@18.3.1/umd/react-dom.development.js"></script>
<script src="https://cdn.jsdelivr.net/npm/@babel/standalone@7.26.4/babel.min.js"></script></head>
<body><div id="root"></div><div id="err"></div><script>
try {
  var code = ${src}.replace(/^\\s*import[^;\\n]*;?\\s*$/gm, '');
  code = code.replace(/export\\s+default\\s+function\\s+([A-Za-z0-9_$]*)/, function(_, n){ return 'window.__App = function ' + (n || 'App'); })
             .replace(/export\\s+default\\s+/, 'window.__App = ');
  var out = Babel.transform(code, { presets: [['react', { runtime: 'classic' }]] }).code;
  var useState = React.useState, useEffect = React.useEffect, useMemo = React.useMemo, useRef = React.useRef;
  eval(out);
  if (!window.__App) throw new Error('export default 컴포넌트가 없어요');
  ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(window.__App));
} catch (e) { document.getElementById('err').textContent = String(e && e.stack || e); }
window.onerror = function(m){ document.getElementById('err').textContent = String(m); };
</script></body></html>`
}

export function JsxStudio() {
    const [code, setCode] = useState(() => localStorage.getItem(KEY) || SAMPLE)
    const [shown, setShown] = useState(code)
    const [frame, setFrame] = useState('full')
    const [dark, setDark] = useState(true)
    const [path, setPath] = useState<string | null>(null)

    useEffect(() => { localStorage.setItem(KEY, code) }, [code])
    // 입력을 멈추면 0.6초 뒤 다시 그린다
    useEffect(() => { const t = setTimeout(() => setShown(code), 600); return () => clearTimeout(t) }, [code])
    const doc = useMemo(() => previewDoc(shown, dark), [shown, dark])
    const width = FRAMES.find(f => f.id === frame)?.width || '100%'
    const chip = (on: boolean) => cn('rounded-lg border px-2.5 py-1 text-xs', on ? 'border-primary/60 bg-primary/15 text-foreground' : 'border-border/60 text-muted-foreground hover:bg-muted/50')

    const openFile = async () => {
        const p = await openDialog({ multiple: false, filters: [{ name: 'JSX', extensions: ['jsx', 'tsx', 'js', 'txt'] }] })
        if (typeof p !== 'string') return
        setCode(await readTextFile(p)); setPath(p)
    }
    const saveFile = async () => {
        const p = path || await save({ defaultPath: 'component.jsx', filters: [{ name: 'JSX', extensions: ['jsx'] }] })
        if (!p) return
        await writeTextFile(p, code); setPath(p)
    }

    return (
        <div className="flex min-h-0 flex-1 flex-col gap-2" data-jsx-studio>
            <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => { void openFile() }}><FolderOpen className="mr-1 h-3.5 w-3.5" />열기</Button>
                <Button size="sm" variant="outline" onClick={() => { void saveFile() }}><Save className="mr-1 h-3.5 w-3.5" />저장</Button>
                <Button size="sm" variant="outline" onClick={() => setShown(code + ' ')}><Play className="mr-1 h-3.5 w-3.5" />다시 그리기</Button>
                <span className="truncate text-xs text-muted-foreground">{path || '저장 안 한 코드'}</span>
                <div className="ml-auto flex flex-wrap items-center gap-1">
                    {FRAMES.map(f => <button key={f.id} type="button" className={chip(frame === f.id)} onClick={() => setFrame(f.id)}>{f.label}</button>)}
                    <button type="button" className={chip(dark)} onClick={() => setDark(d => !d)}>{dark ? '어두운 배경' : '밝은 배경'}</button>
                </div>
            </div>
            <div className="grid min-h-0 flex-1 grid-cols-2 gap-2">
                <textarea
                    value={code}
                    onChange={e => setCode(e.target.value)}
                    spellCheck={false}
                    className="min-h-0 resize-none rounded-xl border border-border/60 bg-background/60 p-3 font-mono text-xs leading-relaxed"
                />
                <div className="flex min-h-0 justify-center overflow-auto rounded-xl border border-border/60 bg-muted/30 p-2">
                    <iframe title="JSX 미리보기" srcDoc={doc} sandbox="allow-scripts" className="h-full min-h-[400px] rounded-lg border-0 bg-white" style={{ width }} />
                </div>
            </div>
        </div>
    )
}
