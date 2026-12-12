import { useEffect } from "react"
import { Navigate } from "react-router-dom"
import { Spinner } from "@/components/ui/spinner"
import { isExternalWorkerPath, safeLoginNext } from "@/lib/navigation/login-path"

interface AuthRedirectProps {
  to: string
}

/**
 * Redirects an already-authenticated visitor to `to`. Uses React Router for
 * SPA destinations and a hard browser navigation for sibling Workers mounted
 * on the same origin (such as `/courses/*`).
 */
export function AuthRedirect({ to }: AuthRedirectProps) {
  const safe = safeLoginNext(to)
  const external = isExternalWorkerPath(safe)

  useEffect(() => {
    if (external) {
      window.location.replace(safe)
    }
  }, [external, safe])

  if (external) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spinner />
      </div>
    )
  }

  return <Navigate to={safe} replace />
}
