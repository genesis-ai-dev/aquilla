import { useEffect, useMemo, useRef, useState } from "react"
import { Link, useNavigate, useSearchParams } from "react-router-dom"
import { ArrowLeft, ExternalLink } from "lucide-react"
import { AppShell } from "@/components/AppShell"
import { ThisComputerSidebar } from "@/components/this-computer/ThisComputerSidebar"
import { ThisComputerBreadcrumb } from "@/components/this-computer/ThisComputerBreadcrumb"
import { PARATEXT_PATH } from "@/components/this-computer/routes"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Spinner } from "@/components/ui/spinner"
import { useT } from "@/lib/i18n/I18nProvider"
import { useParatextDiscovery } from "@/lib/paratext-bridge/use-paratext-discovery"
import { useParatextBook } from "@/lib/paratext-bridge/use-paratext-book"
import { openTarget, useMirrorLink } from "@/lib/paratext-bridge/use-mirror-link"
import { getBookName } from "@/lib/file-labeling/bible-book-names"

/** Read one Paratext book as it is on disk. There is no editing here on
 *  purpose: "Open project" leads to the full editor, which writes back to
 *  Paratext. */
export function ParatextBookPage() {
  const t = useT()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const projectPath = params.get("project")
  const fileName = params.get("file")
  const d = useParatextDiscovery()
  const project = useMemo(() => d.projects.find((p) => p.path === projectPath) ?? null, [d.projects, projectPath])
  const { page, error } = useParatextBook(project, fileName)
  const { liveLink } = useMirrorLink(project, d.projects)

  const code = project?.books.find((b) => b.fileName === fileName)?.code
  const title = code ? (getBookName(code) ?? code) : fileName ?? ""
  const projectPage = projectPath ? `/paratext/project?${new URLSearchParams({ project: projectPath }).toString()}` : PARATEXT_PATH

  let body: React.ReactNode
  if (!d.supported) {
    body = <p className="p-6 text-sm text-muted-foreground">{t("paratextBridge.notDesktop")}</p>
  } else if (error) {
    body = <p className="p-6 text-sm text-destructive">{error}</p>
  } else if (!project && !d.loading) {
    body = <p className="p-6 text-sm text-muted-foreground">{d.error ?? t("paratextBridge.project.notFound")}</p>
  } else if (!page) {
    body = <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground"><Spinner />{t("paratextBridge.book.loading", { file: fileName ?? "" })}</div>
  } else if (!page.hasText) {
    body = <p className="p-6 text-sm text-muted-foreground" data-testid="paratext-book-empty">{t("paratextBridge.book.empty")}</p>
  } else {
    body = <BookFrame key={`${projectPath}:${fileName}`} html={page.html} title={title} />
  }

  return (
    <AppShell
      sidebar={<ThisComputerSidebar />}
      header={
        <ThisComputerBreadcrumb
          trail={[
            { label: t("paratextBridge.title"), to: PARATEXT_PATH },
            ...(project ? [{ label: project.settings.fullName || project.settings.name, to: projectPage }] : []),
            { label: title },
          ]}
        />
      }
      statusBar={null}
      main={
        <div className="flex h-full min-h-0 flex-col">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b px-6 py-3">
            <div className="flex min-w-0 items-center gap-2">
              <Button variant="ghost" size="icon-sm" nativeButton={false} aria-label={t("paratextBridge.book.back")} render={<Link to={projectPage} />}><ArrowLeft className="rtl:-scale-x-100" /></Button>
              <h1 className="truncate text-base font-semibold">{title}</h1>
              {project ? <Badge variant="outline">{project.settings.name}</Badge> : null}
              <Badge variant="secondary">{t("paratextBridge.book.readOnly")}</Badge>
            </div>
            {project?.utf8 ? (
              <Button size="sm" data-testid="paratext-open-in-aquilla" onClick={() => navigate(openTarget(project, liveLink, code))}>
                <ExternalLink />{t("paratextBridge.project.open")}
              </Button>
            ) : null}
          </div>
          <div className="min-h-0 flex-1">{body}</div>
        </div>
      }
    />
  )
}

/** The typeset page in a script-less sandbox, as in the Bible reading preview.
 *  A later version of the file swaps only the body, so Paratext saving the
 *  book does not throw the reader back to the top. */
function BookFrame({ html, title }: { html: string; title: string }) {
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const [initial] = useState(html)
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    const doc = frameRef.current?.contentDocument
    if (!loaded || !doc) return
    doc.body.innerHTML = new DOMParser().parseFromString(html, "text/html").body.innerHTML
  }, [html, loaded])

  return (
    <iframe
      ref={frameRef}
      title={title}
      data-testid="paratext-book-reader"
      sandbox="allow-same-origin"
      srcDoc={initial}
      className="h-full w-full border-0 bg-background"
      onLoad={() => setLoaded(true)}
    />
  )
}
