import { Link } from "react-router-dom"
import { Laptop } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useT } from "@/lib/i18n/I18nProvider"
import { isTauriRuntime } from "@/lib/offline/is-tauri"
import { THIS_COMPUTER_PATH } from "./routes"

/**
 * Desktop only: a way into "This computer" from a full-screen org loader.
 *
 * The app starts on an org route, which shows nothing but a loader until the
 * organization list arrives from the network. "This computer" reads local
 * files and needs none of that, so a slow or absent connection must not hold
 * it back. Render this beside the loader, never inside it: the loader's
 * template is inert.
 */
export function ThisComputerShortcut() {
  const t = useT()
  if (!isTauriRuntime()) return null
  return (
    <Button
      variant="outline"
      size="sm"
      nativeButton={false}
      render={<Link to={THIS_COMPUTER_PATH} />}
      className="fixed right-4 top-3 z-10"
      data-testid="loading-this-computer-link"
    >
      <Laptop />
      {t("paratextBridge.thisComputer.title")}
    </Button>
  )
}
