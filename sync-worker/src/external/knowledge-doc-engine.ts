// AddKnowledgeDocument: prepare and commit (AQU-2968).
//
// Receipt-only and the sole command in its changeset. The file is already an
// artifact; commit hands its bytes to auth-worker's one knowledge uploader
// (knowledge-bridge.ts), which extracts the text and starts indexing.
//
// The document's id is fixed at prepare. A commit that stopped after the upload
// but before the receipt is therefore safe to retry: auth-worker finds the
// document it already stored and returns it.

import { errorResponse, toErrorResponse } from './errors'
import { receiptOnlyGates, writeCommittedReceipt } from './commit-gates'
import { stageAndRespond } from './stage'
import { assertCredentialScope } from './token-bridge'
import { loadArtifact } from './artifacts-route'
import { uploadKnowledgeDoc } from './knowledge-bridge'
import { KNOWLEDGE_DOC_REQUIRED_ROLE, type AddKnowledgeDocumentCommand } from './commands-knowledge-doc'
import { uuidv7 } from './uuid'
import type { ExternalEnv, KnowledgeDocReceipt, ProvenanceChannel, StoredChangeset } from './types'
import type { ApiCredentialContext } from '../../../db/shared/api-credentials'
import { resolveProjectRoleShared } from '../../../db/shared/project-roles'
import { kbExtension, MAX_KB_ORIGINAL_BYTES } from '../../../db/shared/knowledge'
import { MAX_DOCX_BYTES } from '../../../shared/docx-limit'

async function roleDenied(db: AquillaDb, cred: ApiCredentialContext, projectId: string): Promise<Response | null> {
  const role = await resolveProjectRoleShared(db, { id: cred.userId }, projectId)
  if (role && role.level >= KNOWLEDGE_DOC_REQUIRED_ROLE) return null
  return errorResponse('permission_denied', 'adding a knowledge-base document needs the Maintainer role or higher', {
    requiredRole: KNOWLEDGE_DOC_REQUIRED_ROLE,
  })
}

/** The knowledge base names documents by file name, so the title keeps the
 *  file's extension: it is how the far side knows what it is reading. */
function documentName(title: string, extension: string): string {
  return title.toLowerCase().endsWith(extension) ? title : `${title}${extension}`
}

export async function prepareKnowledgeDocCommand(
  db: AquillaDb,
  cred: ApiCredentialContext,
  projectId: string,
  id: string,
  autonomyMode: 'ask' | 'act',
  cmd: AddKnowledgeDocumentCommand,
  env: ExternalEnv,
): Promise<Response> {
  if (cmd.projectId !== projectId) {
    return errorResponse('validation_failed', 'AddKnowledgeDocument.projectId must match the changeset project')
  }
  const denied = await roleDenied(db, cred, projectId)
  if (denied) return denied

  const artifact = await loadArtifact(db, projectId, cmd.artifactId)
  if (!artifact) return errorResponse('not_found', `artifact ${cmd.artifactId} not found`)

  // Everything the uploader would refuse by name or size is refused here, so
  // nobody approves a document that cannot be added.
  const extension = kbExtension(artifact.name)
  if (extension === '.pdf') {
    return errorResponse(
      'validation_failed',
      "PDFs can't be read through the API: upload the document's text as a .txt or .md file, or add the PDF in the app",
    )
  }
  if (extension === null) {
    return errorResponse('validation_failed', `"${artifact.name}" is not a knowledge-base file`, {
      supported: ['.md', '.txt', '.docx'],
    })
  }
  const sizeBytes = Number(artifact.size_bytes)
  const maxBytes = extension === '.docx' ? MAX_DOCX_BYTES : MAX_KB_ORIGINAL_BYTES
  if (sizeBytes > maxBytes) {
    return errorResponse('validation_failed', `"${artifact.name}" is over the knowledge-base size limit`, {
      sizeBytes,
      maxBytes,
    })
  }

  return stageAndRespond(db, env, {
    id,
    projectId,
    createdByUserId: String(cred.userId),
    credentialId: cred.credentialId,
    autonomyMode,
    commands: [cmd],
    preconditions: [],
    summary: {
      command: 'AddKnowledgeDocument',
      projectId,
      documentTitle: documentName(cmd.title, extension),
      documentType: cmd.documentType.replace('_', ' '),
      uploadedFile: artifact.name,
      warnings: [],
    },
    plannedIds: { knowledgeDoc: { docId: uuidv7() } },
  })
}

export async function commitKnowledgeDocCommand(
  db: AquillaDb,
  env: ExternalEnv,
  cred: ApiCredentialContext,
  cs: StoredChangeset,
  cmd: AddKnowledgeDocumentCommand,
  channel: ProvenanceChannel,
): Promise<Response> {
  const projectId = cs.projectId
  try {
    await assertCredentialScope(db, cred, projectId)
  } catch (err) {
    return toErrorResponse(err)
  }
  const denied = await roleDenied(db, cred, projectId)
  if (denied) return denied

  // Read the file before the gates spend the approval.
  const artifact = await loadArtifact(db, projectId, cmd.artifactId)
  const object = artifact ? await env.SNAPSHOTS?.get(artifact.r2_key) : null
  const extension = artifact ? kbExtension(artifact.name) : null
  if (!artifact || !object || !extension) {
    return errorResponse('not_found', `the uploaded file (artifact ${cmd.artifactId}) is no longer in storage`)
  }

  const gate = await receiptOnlyGates(db, cs)
  if (gate instanceof Response) return gate

  const docId = cs.plannedIds?.knowledgeDoc?.docId
  const uploaded = await uploadKnowledgeDoc(env, {
    projectId,
    userId: cred.userId,
    docName: documentName(cmd.title, extension),
    bytes: new Uint8Array(await object.arrayBuffer()),
    ...(docId ? { docId } : {}),
    docType: cmd.documentType,
  })
  // The changeset stays `committing`, so confirming again resumes the upload
  // without a second approval.
  if (!uploaded.ok) return errorResponse(uploaded.code, uploaded.message)

  const body = uploaded.body as { doc?: { id?: string; name?: string; indexStatus?: string }; textTruncated?: boolean }
  const receipt: KnowledgeDocReceipt = {
    credentialId: cred.credentialId,
    channel,
    changesetId: cs.id,
    command: 'AddKnowledgeDocument',
    appliedAt: new Date().toISOString(),
    projectId,
    document: {
      id: body.doc?.id ?? docId ?? '',
      name: body.doc?.name ?? documentName(cmd.title, extension),
      type: cmd.documentType,
      indexStatus: body.doc?.indexStatus ?? 'pending',
      ...(body.textTruncated ? { textTruncated: true } : {}),
    },
  }
  await writeCommittedReceipt(db, cs.id, receipt, gate.confirmationId)
  return Response.json({ receipt })
}
