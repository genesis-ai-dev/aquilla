// AddKnowledgeDocument (AQU-2968): put an uploaded file in the knowledge base.
//
// The command's shape and floor only. auth-worker's approval gate imports this
// through commands.ts, so it must not pull in storage or routes; staging and
// committing live in knowledge-doc-engine.ts.

import { isKnowledgeDocType, KB_DOC_TYPES, type KnowledgeDocType } from '../../../db/shared/knowledge'
import { ROLE } from '../events/role-policy'

export interface AddKnowledgeDocumentCommand {
  kind: 'AddKnowledgeDocument'
  projectId: string
  artifactId: string
  title: string
  documentType: KnowledgeDocType
}

export const KNOWLEDGE_DOC_REQUIRED_ROLE = ROLE.MAINTAINER
export const KNOWLEDGE_DOC_TITLE_MAX_CHARS = 200

export function isKnowledgeDocCommand(c: { kind: string }): c is AddKnowledgeDocumentCommand {
  return c.kind === 'AddKnowledgeDocument'
}

export function validateKnowledgeDocCommand(
  c: Record<string, unknown>,
  index: number,
  issues: { index: number; message: string }[],
): AddKnowledgeDocumentCommand | null {
  const before = issues.length
  const bad = (message: string) => issues.push({ index, message: `AddKnowledgeDocument.${message}` })
  for (const key of ['projectId', 'artifactId', 'title'] as const) {
    if (typeof c[key] !== 'string' || c[key].trim() === '') bad(`${key} must be a non-empty string`)
  }
  const title = typeof c.title === 'string' ? c.title.trim() : ''
  if (title.length > KNOWLEDGE_DOC_TITLE_MAX_CHARS) bad(`title must be at most ${KNOWLEDGE_DOC_TITLE_MAX_CHARS} characters`)
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(title)) bad('title must be one line')
  if (!isKnowledgeDocType(c.documentType)) bad(`documentType must be one of ${KB_DOC_TYPES.join(', ')}`)
  if (issues.length > before) return null
  return {
    kind: 'AddKnowledgeDocument',
    projectId: c.projectId as string,
    artifactId: c.artifactId as string,
    title,
    documentType: c.documentType as KnowledgeDocType,
  }
}
