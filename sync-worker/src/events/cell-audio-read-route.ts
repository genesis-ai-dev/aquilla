// Per-file cell-audio attachment read.
//
//   GET /api/v1/projects/:projectId/files/:fileId/audio-attachments
//
// Returns every live (non-deleted) audio attachment for the file, grouped by
// cell, plus the selected clip per slot. Mirrors the per-file bulk shape of
// the cells read (the editor / Voice Studio pull all attachments at once)
// rather than the per-cell cell_validators read.
//
// Query:
//   lane=<tag>  — AQU-1591: optional. When present, only the takes that lane
//                 can see come back: its own dubs, plus the shared programme
//                 audio (`role = 'source'`), which is the source side of the
//                 line and belongs to every lane the way source TEXT does.
//                 Absent = every lane's takes, byte-identical to pre-1591 —
//                 which is what the export paths and any older client send.
//
// Auth: sync-token JWT scoped to projectId; viewer (100) and up — same as the
// cells read. AQU-730: when the read wall is on, a requested lane must be one
// the caller was granted, and an unscoped read returns only granted lanes'
// dubs plus the shared programme audio.

import { verifyTokenForProject } from "../auth"

export interface CellAudioReadEnv {
  AQUILLA_PG?: AquillaDb
  SYNC_SECRET_KEY?: string
  /** AQU-730: "1" enforces lane grants on this read. Unset = every lane. */
  LANE_READ_WALL?: string
}

import { cardGroupsNeedingLineage, collapseCellAudioRows, type AudioRowRaw, type CardLineageRow } from "./cell-audio-collapse"
import { audioLaneDualReadBinds, audioLaneDualReadSql } from "./lane-id-sql"
import {
  canReadRequestedLane,
  grantedLaneIds,
  targetVisibilityClause,
  visibleLanesForRead,
} from "./lane-read-wall"

const PATH_RE = /^\/api\/v1\/projects\/([^/]+)\/files\/([^/]+)\/audio-attachments$/



export async function handleCellAudioReadRequest(
  request: Request,
  env: CellAudioReadEnv,
): Promise<Response | null> {
  const url = new URL(request.url)
  const match = url.pathname.match(PATH_RE)
  if (!match) return null
  if (request.method !== "GET") return null

  if (!env.SYNC_SECRET_KEY) {
    return new Response("SYNC_SECRET_KEY not configured", { status: 500 })
  }
  if (!env.AQUILLA_PG) {
    return new Response("AQUILLA_PG binding not configured", { status: 500 })
  }

  const projectId = decodeURIComponent(match[1])
  const fileId = decodeURIComponent(match[2])

  // AQU-1591. `lane` is read with `has`, not truthiness: `?lane=` names the
  // former default target lane (legacy_tag ''), a different request from
  // "every lane". Source audio is not that lane. It is the source lane, and
  // it is returned with every lane request, including when this project has
  // no '' target row (AQU-1594).
  const laneRequested = url.searchParams.has("lane")
  const lane = url.searchParams.get("lane") ?? ""
  const laneFilterSql = laneRequested ? `AND ${audioLaneDualReadSql("a")}` : ""
  const laneFilterBinds = laneRequested ? audioLaneDualReadBinds(projectId, lane) : []

  const authHeader = request.headers.get("Authorization") ?? ""
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null
  if (!token) return new Response("missing Authorization header", { status: 401 })

  const auth = await verifyTokenForProject(token, projectId, env.SYNC_SECRET_KEY)
  if (!auth.ok) return new Response(auth.reason, { status: auth.status })

  const visibleLanes = visibleLanesForRead(env.LANE_READ_WALL, auth.claims)
  if (laneRequested && !(await canReadRequestedLane(env.AQUILLA_PG, projectId, visibleLanes, lane))) {
    // A missing '' target lane is not an empty file. The programme clip lives
    // on the source lane and must still come back; only a real lane the caller
    // was not granted reads as nothing.
    const blankTarget = lane === ""
      ? await env.AQUILLA_PG.prepare(
          `SELECT 1 AS ok FROM lanes
            WHERE project_id = ? AND role = 'target' AND legacy_tag = ''
            LIMIT 1`,
        ).bind(projectId).first<{ ok: number }>()
      : { ok: 1 }
    if (blankTarget) {
      return Response.json({ cells: {} }, { headers: { "Cache-Control": "private, no-store" } })
    }
  }
  // A dub with no lane_id yet is the '' lane's, as in audioLaneDualReadSql.
  // Source clips are not: they carry role = 'source' and the source lane's id,
  // so this COALESCE never has to invent a '' target row for them.
  const wall = targetVisibilityClause({
    laneIds: await grantedLaneIds(env.AQUILLA_PG, projectId, visibleLanes),
    sideExpr: "a.role",
    laneIdExpr: `COALESCE(a.lane_id, (SELECT id FROM public.lanes
                   WHERE project_id = a.project_id AND role = 'target' AND legacy_tag = ''))`,
  })

  // AQU-2733: `auto_validators` — the votes the recorder's app cast by
  // itself on a fresh take (AudioRecordingModal, AQU-490's fresh-take rule).
  // The vote says so itself (`auto: true` on the event) and the projection
  // keeps it in `cell_audio_validators.auto`; a later vote by the same person
  // replaces the row, so a clicked approval clears it. Rows stored before the
  // marker existed read false and count as a person's. A person's approval
  // beats the transcript check; the machine's does not.
  //
  // AQU-490: the votes come back in the SAME statement, aggregated in a
  // lateral rather than joined. A plain join to cell_audio_validators would
  // return one row per (take, validator) and every take with two validators
  // would arrive twice — which the collapse below would quietly tolerate,
  // since it keys attachments by audio_id and the last row would simply win.
  // The bug would surface as nothing at all until somebody read a duration.
  //
  // AQU-2296: WHEN each person voted rides along in the same lateral, as
  // `jsonb_object_agg` keyed by username — a record rather than a second
  // array, so the pairing cannot drift from `names`. Cast to TEXT on purpose:
  // a jsonb column arrives parsed through some drivers and raw through
  // others, and one shape is easier to normalize than two.
  const res = await env.AQUILLA_PG.prepare(
    `SELECT a.cell_id, a.audio_id, a.slot, a.url, a.mime_type, a.voice_id,
            a.reference_audio_id, a.duration_ms, a.label, a.trim_start_ms,
            a.trim_end_ms, a.target_offset_ms, a.recordings_offset_ms, a.gain_db, a.fade_in_ms,
            a.fade_out_ms, a.loudness_lufs, a.true_peak_db, a.loudness_from_ms, a.loudness_to_ms, a.even_target_lufs, a.gain_points_json, a.timings_json, a.selected,
            a.created_ts, a.validator_count, a.role, a.created_by, a.piece_of,
            a.asr_text, a.asr_model, a.transcript_ai, a.transcript_by_person, a.voice_model,
            COALESCE(v.names, ARRAY[]::text[]) AS validators,
            v.decided_ts AS validator_decided_ts,
            COALESCE(v.auto_names, ARRAY[]::text[]) AS auto_validators
       FROM cell_audio a
       LEFT JOIN LATERAL (
         SELECT ARRAY_AGG(cav.username ORDER BY cav.decided_ts DESC) AS names,
                jsonb_object_agg(cav.username, cav.decided_ts)::text AS decided_ts,
                ARRAY_AGG(cav.username) FILTER (WHERE cav.auto) AS auto_names
           FROM cell_audio_validators cav
          WHERE cav.project_id = a.project_id AND cav.file_id = a.file_id
            AND cav.cell_id = a.cell_id AND cav.audio_id = a.audio_id
       ) v ON TRUE
      WHERE a.project_id = ? AND a.file_id = ? AND a.deleted = 0
        ${laneFilterSql}
        ${wall?.sql ?? ""}
      ORDER BY a.created_ts ASC`,
  )
    .bind(projectId, fileId, ...laneFilterBinds, ...(wall?.binds ?? []))
    .all<AudioRowRaw>()

  const rows = res.results ?? []
  // AQU-2266: a LangQuest version with a card cut or replaced since: its
  // removed rows say where that card plays. No other file asks this.
  const versions = cardGroupsNeedingLineage(rows)
  const lineage = versions.length === 0
    ? []
    : (await env.AQUILLA_PG.prepare(
        `SELECT cell_id, audio_id, url, reference_audio_id, piece_of, created_ts
           FROM cell_audio
          WHERE project_id = ? AND file_id = ?
            AND COALESCE(piece_of, audio_id) IN (SELECT jsonb_array_elements_text(?::text::jsonb))`,
      ).bind(projectId, fileId, JSON.stringify(versions)).all<CardLineageRow>()).results ?? []

  const cells = collapseCellAudioRows(rows, lineage)

  return Response.json({ cells })
}
