import { lazy, Suspense, useEffect } from 'react'
import { BrowserRouter, Routes, Route } from 'react-router-dom'
import { ThreeColumnLayout } from '@/components/layout/ThreeColumnLayout'
import { Toaster } from '@/components/ui/toaster'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useSceneGeneration } from '@/hooks/useSceneGeneration'
import { useUpdateChecker } from '@/hooks/useUpdateChecker'
import { useShortcuts } from '@/hooks/useShortcuts'
import MainMode from '@/pages/MainMode'
import { DrawOverHost } from '@/components/tools/DrawOverHost'
import { PostprocessPopupHost } from '@/components/postprocess/PostprocessPopup'
import { preloadEngine } from '@/services/postprocess-engine'
import { PrivacyLock } from '@/components/privacy/PrivacyLock'
import { AnnouncementDialog } from '@/components/AnnouncementDialog'
import { startInboxInBackground } from '@/inbox'
import { installBlurMode } from '@/lib/blur-mode'
import { installWorkLog } from '@/services/work-log-service'

const SceneMode = lazy(() => import('@/pages/SceneMode'))
const SceneDetail = lazy(() => import('@/pages/SceneDetail'))
const Library = lazy(() => import('@/pages/Library'))
const CloudR2 = lazy(() => import('@/pages/CloudR2'))
const Settings = lazy(() => import('@/pages/Settings'))
const ToolsMode = lazy(() => import('@/pages/ToolsMode'))
const ExifManager = lazy(() => import('@/pages/ExifManager'))
const FolderManager = lazy(() => import('@/pages/FolderManager'))
const PromptNotes = lazy(() => import('@/pages/PromptNotes'))
const CensorReview = lazy(() => import('@/pages/CensorReview'))
const FileTools = lazy(() => import('@/pages/FileTools'))
const CoverStudio = lazy(() => import('@/pages/CoverStudio'))
const GrandScene = lazy(() => import('@/pages/GrandScene'))
const GptImage = lazy(() => import('@/pages/GptImage'))
const Inbox = lazy(() => import('@/pages/Inbox'))
const CadyBook = lazy(() => import('@/pages/CadyBook'))

function AppContent() {
    // Scene generation hook at App level - persists across page navigation
    useSceneGeneration()
    useUpdateChecker()
    useShortcuts()


    // 알림 모아보기: 화면을 열지 않아도 연결된 플랫폼의 댓글을 주기적으로 모은다.
    useEffect(() => {
        startInboxInBackground()
        installBlurMode()
        installWorkLog()
        // 후처리 그림판을 미리 띄워 두면 이미지 오른쪽 클릭 → 후처리가 바로 열린다.
        preloadEngine()
    }, [])

    // Disable right-click globally except for allowed elements
    useEffect(() => {
        const handleContextMenu = (e: MouseEvent) => {
            // Check if the target or any parent has data-allow-context-menu attribute
            let element = e.target as HTMLElement | null
            while (element) {
                if (element.hasAttribute('data-allow-context-menu')) {
                    return // Allow context menu
                }
                element = element.parentElement
            }
            e.preventDefault() // Block context menu
        }

        document.addEventListener('contextmenu', handleContextMenu)
        return () => document.removeEventListener('contextmenu', handleContextMenu)
    }, [])

    return (
        <>
            <ThreeColumnLayout>
                <Suspense fallback={<div className="flex h-full items-center justify-center text-sm text-muted-foreground">Loading...</div>}>
                    <Routes>
                        <Route path="/" element={<MainMode />} />
                        <Route path="/scenes" element={<SceneMode />} />
                        <Route path="/scenes/:id" element={<SceneDetail />} />
                        <Route path="/tools" element={<ToolsMode />} />
                        <Route path="/exif" element={<ExifManager />} />
                        <Route path="/folders" element={<FolderManager />} />
                        <Route path="/prompts" element={<PromptNotes />} />
                        <Route path="/censor" element={<CensorReview />} />
                        <Route path="/filetools" element={<FileTools />} />
                        <Route path="/cover" element={<CoverStudio />} />
                        <Route path="/gpt" element={<GptImage />} />
                        <Route path="/grand" element={<GrandScene />} />
                        <Route path="/cadybook" element={<CadyBook />} />
                        <Route path="/library" element={<Library />} />
                        <Route path="/inbox" element={<Inbox />} />
                        <Route path="/cloud-r2" element={<CloudR2 />} />
                        <Route path="/settings" element={<Settings />} />
                    </Routes>
                </Suspense>
            </ThreeColumnLayout>
            <DrawOverHost />
            <PostprocessPopupHost />
            <AnnouncementDialog />
            <PrivacyLock />
        </>
    )
}

function App() {
    return (
        <TooltipProvider delayDuration={300}>
            <BrowserRouter>
                <AppContent />
                <Toaster />
            </BrowserRouter>
        </TooltipProvider>
    )
}

export default App
