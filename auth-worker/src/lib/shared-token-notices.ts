import { ROLE } from "../types"

// Use actual grants, never platform-wide admin elevation or historical creator
// attribution. Re-evaluate for both the inbox and the scheduled sender.
export const projectRecipients = `
  SELECT g.user_id, max(g.role_level) AS level
  FROM access_grants g
  WHERE (g.scope_type = 'project' AND g.scope_id = p.id)
     OR (g.scope_type = 'org' AND g.scope_id = p.org_id::text AND g.role_level >= ${ROLE.MAINTAINER})
  GROUP BY g.user_id HAVING max(g.role_level) >= ${ROLE.VIEWER}`

// This query is also the privacy boundary for project notifications. The
// credential id stays server-side for delivery deduplication only.
export const sharedNotices = `
  SELECT n.credential_id, p.id AS project_id, p.name AS project_name,
         r.user_id, r.level >= ${ROLE.MAINTAINER} AS manager, c.expires_at,
         ceil(extract(epoch FROM c.expires_at - now()) / 86400)::int AS days
  FROM token_notice_projects n
  JOIN api_credentials c ON c.id = n.credential_id
  JOIN projects p ON p.id = n.project_id AND p.org_id IS NOT DISTINCT FROM n.org_id
  CROSS JOIN LATERAL (${projectRecipients}) r
  WHERE c.revoked_at IS NULL AND c.acknowledged_at IS NULL
    AND c.expires_at > now() AND c.expires_at <= now() + interval '168 hours'
    AND p.archived_at IS NULL AND p.is_active
    AND r.user_id::text <> c.user_id
    AND (r.level >= ${ROLE.MAINTAINER}
      OR (c.expires_at <= now() + interval '48 hours' AND jsonb_exists(n.affected, r.user_id::text)))`
