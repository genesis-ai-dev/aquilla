'use no memo'
// A line's attached files (the website's attachments drawer): pictures and PDFs, each opening in the phone's viewer,
// with Remove for those who may (Contributors and up, as the server checks). Attach a file is the step's button:
// the phone's own file picker, then the upload (needs a connection) and cell.attachment.add.

import { Button } from 'heroui-native'
import { FileText, Image as ImageIcon } from 'lucide-react-native'
import { useEffect } from 'react'
import type { ProjectStore } from '../../data/store'
import type { Line } from '../../data/types'
import { openFromServer, pathOf, pickFiles } from '../../platform/files'
import { uploadFilePart } from '../../platform/audio'
import { useSession } from '../../state/app'
import { ATTACH_TYPES, useTextWork } from '../../state/textWork'
import { bytes } from '../settings/parts'
import { Group, Hint, Row } from '../rows'
import { notify } from '../toast'

export function LineAttachments({ store, line }: { store: ProjectStore; line: Line }) {
  const tw = useTextWork()
  const session = useSession()
  const projectId = store.project.id
  const fileId = store.chapter(line.chapterId).fileId
  const can = store.can('editTranslation')
  useEffect(() => {
    void tw.loadAttachments(projectId, fileId, line.id)
  }, [tw, projectId, fileId, line.id])
  const list = tw.attachments(projectId, line.id)
  if (!list) return <Hint>{tw.loading.has(`attachments:${projectId}/${line.id}`) ? 'Getting attached files…' : session.canReach ? 'No attached files.' : 'Offline: attached files show when you’re back online.'}</Hint>
  if (!list.length) return <Hint>No files attached to this line. Attach a picture or a PDF, such as a scan of a printed page.</Hint>
  return (
    <Group>
      {list.map((a) => (
        <Row
          key={a.id}
          icon={a.mimeType.startsWith('image/') ? ImageIcon : FileText}
          title={a.name}
          sub={a.sizeBytes ? bytes(a.sizeBytes) : undefined}
          onPress={() =>
            // Opened inside the app from a downloaded copy: the link's token never reaches a browser's history
            void tw.attachmentUrl(projectId, fileId, a).then(
              async (url) => {
                if (!url) return notify('The sample keeps no files.')
                notify(`Opening “${a.name}”…`)
                const why = await openFromServer(url, { id: a.id, name: a.name, mimeType: a.mimeType })
                if (why) notify(why)
              },
              () => notify('Opening a file needs a connection.'),
            )
          }
          trailing={
            can ? (
              <Button size="sm" variant="ghost" onPress={() => notify(tw.removeAttachment(projectId, fileId, line.id, a))}>
                Remove
              </Button>
            ) : undefined
          }
        />
      ))}
    </Group>
  )
}

/** Attach a file: pick, check, send. */
export async function attachToLine(store: ProjectStore, line: Line, tw: ReturnType<typeof useTextWork>) {
  if (!store.can('editTranslation')) return notify(store.whyNot('editTranslation'))
  const picked = await pickFiles(ATTACH_TYPES, false, false)
  if (picked === undefined) return notify('This build can’t open the file picker.')
  const f = picked[0]
  if (!f) return
  notify(`Sending “${f.name}”…`)
  const said = await tw.attach(store.project.id, store.chapter(line.chapterId).fileId, line.id, { name: f.name, size: f.size, mimeType: f.mimeType, path: pathOf(f.uri) }, (url, path, size, type, auth) => uploadFilePart(url, 'PUT', path, 0, size, type, auth))
  notify(said)
}
