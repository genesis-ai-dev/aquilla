import type {
  DeploymentEnvironment,
  DeploymentExpectation,
  WorkerSurface,
} from "./cloudflare-deployment-manifest.mjs"

// Re-exported at runtime by verify-worker-deployment.mjs; declared here so TS importers see it too.
export { DEPLOYMENT_MANIFEST } from "./cloudflare-deployment-manifest.mjs"

export interface WorkerDeployment {
  versions?: Array<{
    version_id?: string
    percentage?: number
  }>
}

export interface WorkerVersion {
  id?: string
  resources?: {
    bindings?: Array<Record<string, unknown>>
  }
}

export function validateWorkerVersion(
  version: WorkerVersion,
  expectation: DeploymentExpectation,
  expectedVersionId?: string,
): string

export function validateActiveDeployment(
  deployment: WorkerDeployment,
  expectedVersionId: string,
  expectation: DeploymentExpectation,
): string

export function validateProductionDeployment(
  deployment: WorkerDeployment,
  version: WorkerVersion,
  expectation: DeploymentExpectation,
): string

export function isVersionNotFound(error: unknown): boolean

export function retryWhileVersionNotFound<T>(
  action: () => Promise<T>,
  options?: {
    versionId?: string
    attempts?: number
    delayMs?: number
    poll?: (delay: number) => Promise<unknown>
    log?: (line: string) => void
  },
): Promise<T>

export function verifyWorkerVersion(
  surface: WorkerSurface,
  environment: DeploymentEnvironment,
  versionId: string,
  options?: Record<string, unknown>,
): Promise<string>

export function verifyActiveDeployment(
  surface: WorkerSurface,
  environment: DeploymentEnvironment,
  versionId: string,
  options?: Record<string, unknown>,
): Promise<string>

export function verifyProductionDeployment(
  surface: WorkerSurface,
  options?: Record<string, unknown>,
): Promise<string>
