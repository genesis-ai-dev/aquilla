/**
 * ChatMarkdown.tsx — chat UX improvements
 *
 * Markdown renderer for assistant chat messages. react-markdown + remark-gfm
 * render to React elements (no dangerouslySetInnerHTML). Deliberately scoped
 * to chat — other surfaces (e.g. TranslationNotesSidebar) stay markdown-free.
 */

import { useRef, useState, type ReactNode, type ComponentProps } from "react"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import { Copy, Check } from "lucide-react"
import { AppTooltip } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import { useT } from "@/lib/i18n/I18nProvider"

function CodeBlock({ children }: { children?: ReactNode }) {
  const t = useT()
  const preRef = useRef<HTMLPreElement>(null)
  const [copied, setCopied] = useState(false)

  async function handleCopy() {
    const text = preRef.current?.textContent ?? ""
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard unavailable — nothing to surface here.
    }
  }

  return (
    <div className="group/code relative">
      <pre
        ref={preRef}
        dir="auto"
        className="overflow-x-auto rounded-md border bg-background/70 p-2 font-mono text-[0.9em] leading-relaxed"
      >
        {children}
      </pre>
      <AppTooltip content={t("workspace.chatMarkdown.copyCode")}>
        <button
          type="button"
          onClick={() => void handleCopy()}
          aria-label={t("workspace.chatMarkdown.copyCode")}
          className={cn(
            "absolute right-1 top-1 rounded border bg-background p-1 text-muted-foreground",
            "opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover/code:opacity-100",
          )}
        >
          {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
        </button>
      </AppTooltip>
    </div>
  )
}

function ImagePlaceholder({ alt }: { alt?: string }) {
  const t = useT()
  return (
    <span className="text-muted-foreground">
      {alt ? t("workspace.chatMarkdown.imageAlt", { alt }) : t("workspace.chatMarkdown.image")}
    </span>
  )
}

const components: ComponentProps<typeof ReactMarkdown>["components"] = {
  p: ({ children, dir }) => <p dir={dir} className="my-1.5 first:mt-0 last:mb-0">{children}</p>,
  ul: ({ children, dir }) => <ul dir={dir} className="my-1.5 list-disc space-y-0.5 ps-5">{children}</ul>,
  ol: ({ children, dir }) => <ol dir={dir} className="my-1.5 list-decimal space-y-0.5 ps-5">{children}</ol>,
  li: ({ children }) => <li>{children}</li>,
  h1: ({ children, dir }) => <h1 dir={dir} className="mb-1 mt-2 text-[1.1em] font-semibold first:mt-0">{children}</h1>,
  h2: ({ children, dir }) => <h2 dir={dir} className="mb-1 mt-2 text-[1.05em] font-semibold first:mt-0">{children}</h2>,
  h3: ({ children, dir }) => <h3 dir={dir} className="mb-1 mt-2 font-semibold first:mt-0">{children}</h3>,
  h4: ({ children, dir }) => <h4 dir={dir} className="mb-1 mt-2 font-semibold first:mt-0">{children}</h4>,
  // Never auto-load remote images: a prompt-injected model could encode data
  // read from the project into an attacker-controlled image URL (zero-click
  // exfiltration). Render the alt text instead.
  img: ({ alt }) => <ImagePlaceholder alt={alt} />,
  a: ({ href, children }) => (
    <a
      href={href && /^(https?:|mailto:)/i.test(href) ? href : undefined}
      target="_blank"
      rel="noopener noreferrer"
      className="underline underline-offset-2 hover:opacity-80"
    >
      {children}
    </a>
  ),
  code: ({ children, className }) => (
    <code className={cn("rounded bg-background/70 px-1 py-0.5 font-mono text-[0.9em]", className)}>
      {children}
    </code>
  ),
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  blockquote: ({ children, dir }) => (
    <blockquote dir={dir} className="my-1.5 border-s-2 border-border ps-2 text-muted-foreground">
      {children}
    </blockquote>
  ),
  table: ({ children, dir }) => (
    <div className="my-1.5 overflow-x-auto">
      <table dir={dir} className="w-full border-collapse text-[0.95em]">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border border-border bg-muted/60 px-2 py-1 text-start font-semibold [overflow-wrap:anywhere]">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border border-border px-2 py-1 align-top [overflow-wrap:anywhere]">{children}</td>
  ),
  hr: () => <hr className="my-2 border-border" />,
}

/**
 * Each top-level block takes the direction of its own words: a reply can quote
 * English source and Arabic target under either interface. Only the outermost
 * block, because "auto" skips text inside a nested element that has a `dir`,
 * which would leave a list of paragraphs left to right whatever it says.
 */
function blockDirections() {
  return (tree: { children: { type: string; tagName?: string; properties?: Record<string, unknown> }[] }) => {
    for (const node of tree.children) {
      if (node.type === "element" && node.tagName !== "pre") node.properties = { ...node.properties, dir: "auto" }
    }
  }
}

export function ChatMarkdown({ content }: { content: string }) {
  return (
    <div className="min-w-0 break-words leading-relaxed">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[blockDirections]} components={components}>
        {content}
      </ReactMarkdown>
    </div>
  )
}
