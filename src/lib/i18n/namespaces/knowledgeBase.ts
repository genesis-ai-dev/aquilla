import { defineNamespace } from "./types"

/**
 * User-visible contract for the Knowledge Base client surface. The backend is
 * already present; keeping this namespace independent lets the forthcoming
 * Living Memory component consume typed keys from its first rendered line.
 */
export const knowledgeBase = defineNamespace({
  keys: {
    "knowledgeBase.title": "Knowledge base",
    "knowledgeBase.description":
      "Add style guides, cultural background, commentary, and other reference documents for this project.",
    "knowledgeBase.orgDescription":
      "Add reference documents that every project in this organization can use.",
    "knowledgeBase.upload": "Upload document",
    "knowledgeBase.uploading": "Uploading document…",
    "knowledgeBase.uploadSuccess": "Uploaded {name}.",
    "knowledgeBase.uploadTruncated":
      "Uploaded {name}, but it is very long: only its first 2 million characters were read.",
    "knowledgeBase.uploadError": "Could not upload {name}. Try again.",
    // AQU-2836: the upload stalled (nothing moved for 30 s) or ran past 10 minutes.
    "knowledgeBase.uploadTooSlow":
      "The connection is too slow for this file right now. Try again on a better connection.",
    "knowledgeBase.docxTooLarge":
      "This Word file is larger than {limit}, so it can't be added. Split it or save a smaller copy.",
    // AQU-1763: "up to 25 MB" was the only limit shown, but it is just the
    // upload cap (MAX_KB_ORIGINAL_BYTES). A DOCX is additionally capped at
    // MAX_DOCX_BYTES by the server's extractor. AQU-2551: a PDF is read in
    // the browser and has only the upload cap. Both numbers are interpolated
    // from those constants (db/shared/knowledge.ts, shared/docx-limit.ts).
    "knowledgeBase.acceptedFormats":
      "Markdown, TXT, DOCX, or PDF · up to {limit} (DOCX up to {docxLimit})",
    "knowledgeBase.emptyTitle": "No knowledge documents yet",
    "knowledgeBase.emptyDescription":
      "Upload reference material to make it available to this project and its agents.",
    "knowledgeBase.orgEmptyDescription":
      "Upload reference material to make it available to every project in this organization.",
    "knowledgeBase.searchPlaceholder": "Search knowledge documents",
    "knowledgeBase.noMatches": "No knowledge documents match your search.",
    "knowledgeBase.status.pending": "Indexing…",
    "knowledgeBase.status.ready": "Indexed",
    "knowledgeBase.status.failed": "Indexing failed",
    "knowledgeBase.status.stalled": "Indexing stalled",
    // AQU-2002: a document whose structure was indexed but whose summaries the
    // model leg could not produce. It is searchable and navigable — "failed"
    // claimed otherwise, and sent the uploader to a retry button that could
    // only fail again. The row carries the reason, shown verbatim beneath it.
    "knowledgeBase.status.partial": "Indexed without summaries",
    // AQU-1766: the four status words said nothing about WHEN the run that
    // produced them happened, or HOW MUCH it indexed. A failure the uploader
    // cannot date cannot be correlated with anything they changed, and
    // "Indexed" over an empty index is indistinguishable from a good one.
    "knowledgeBase.indexRunAt": "Last indexing run {when}",
    "knowledgeBase.indexLastHeard": "Last heard from {when}",
    "knowledgeBase.indexSections": "Sections indexed: {count}",
    "knowledgeBase.open": "View document",
    "knowledgeBase.openOriginal": "Open original",
    "knowledgeBase.reindex": "Try indexing again",
    "knowledgeBase.reindexing": "Starting indexing…",
    "knowledgeBase.delete": "Delete document",
    "knowledgeBase.deleteTitle": "Delete {name}?",
    "knowledgeBase.deleteDescription":
      "This removes the document and its index. This action cannot be undone.",
    "knowledgeBase.deleteSuccess": "Deleted {name}.",
    "knowledgeBase.deleteError": "Could not delete {name}. Try again.",
    "knowledgeBase.loadError": "Could not load the knowledge base.",
    "knowledgeBase.extractedTextHeading": "Extracted text",
    "knowledgeBase.summaryHeading": "Summary",
    "knowledgeBase.noSummary": "A summary is not available yet.",
    "knowledgeBase.inheritedHelp":
      "This organization document is available to every project in the organization.",
    "knowledgeBase.readOnlyHelp": "Organization documents are managed in organization settings.",
  },
  context: {
    _context: {
      description:
        "Knowledge Base controls, document states, dialogs, and notifications in the Living Memory project-settings surface.",
    },
    keys: {
      "knowledgeBase.acceptedFormats": {
        description:
          "Help text under the knowledge-base upload control. States two "
          + "different limits: the first is the upload cap for every accepted "
          + "format, and the one in parentheses is the lower cap that applies "
          + "to DOCX only, because the server unpacks a DOCX to extract its text.",
        placeholders: {
          limit: "The upload cap for every format, e.g. \"25 MB\".",
          docxLimit: "The lower cap for a DOCX file, e.g. \"1.9 MB\".",
        },
      },
      "knowledgeBase.status.stalled": {
        description:
          "Badge on a document whose indexing job never reported back, so it is "
          + "neither indexed nor formally failed. Distinct from "
          + "knowledgeBase.status.pending (\"Indexing…\", still running) and from "
          + "knowledgeBase.status.failed (the job reported an error). Shown with a "
          + "retry action.",
      },
      "knowledgeBase.indexRunAt": {
        description:
          "Timestamp line under a knowledge document's index state, saying when "
          + "the last indexing run reported back. Shown on a document whose "
          + "indexing failed or finished without summaries, beneath the reason.",
        placeholders: { when: "Formatted date and time of the last indexing run." },
      },
      "knowledgeBase.indexLastHeard": {
        description:
          "Timestamp line on a document whose indexing job never reported back "
          + "at all (knowledgeBase.status.stalled). It says when the document was "
          + "last heard from, not when a run finished — nothing finished.",
        placeholders: { when: "Formatted date and time the document was last heard from." },
      },
      "knowledgeBase.indexSections": {
        description:
          "How much of an indexed document the index covers, shown on its card. "
          + "A section is one node of the document's index — a heading or a block "
          + "of paragraphs. Written as a label and a number so it reads the same "
          + "for one section as for many; 0 is shown, and means the index is empty.",
        placeholders: { count: "Number of indexed sections; may be 0." },
      },
      "knowledgeBase.uploadSuccess": {
        description: "Toast shown after a knowledge document upload succeeds.",
        placeholders: { name: "Uploaded document filename." },
      },
      "knowledgeBase.uploadTruncated": {
        description:
          "Warning toast shown instead of the upload-success toast when a document's text was longer than the 2,000,000 characters the Knowledge Base keeps (AQU-2594): only the beginning was read and indexed.",
        placeholders: { name: "Uploaded document filename." },
      },
      "knowledgeBase.uploadError": {
        description: "Toast shown after a knowledge document upload fails.",
        placeholders: { name: "Document filename that failed to upload." },
      },
      "knowledgeBase.docxTooLarge": {
        description:
          "Shown under the upload-failed toast when a Word (.docx) file is over the size the server can read; the app checks this before uploading. \"Word file\" means a Microsoft Word document. The fix is to split the document or save a smaller copy.",
        placeholders: { limit: "The DOCX size limit with its unit, e.g. \"2 MB\"." },
      },
      "knowledgeBase.deleteTitle": {
        description: "Destructive confirmation-dialog title.",
        placeholders: { name: "Knowledge document filename." },
      },
      "knowledgeBase.deleteSuccess": {
        description: "Toast shown after a knowledge document is deleted.",
        placeholders: { name: "Deleted document filename." },
      },
      "knowledgeBase.deleteError": {
        description: "Toast shown after knowledge-document deletion fails.",
        placeholders: { name: "Document filename that could not be deleted." },
      },
    },
  },
  surfaces: [],
})
