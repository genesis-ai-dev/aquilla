// Placeholders shaped like the content they stand for, while a list hasn't come from the server yet (Sam Dec 17:
// "better skeletons"; the same HeroUI Skeleton as progress uses, q308). A page shows these, never an empty-state
// sentence ("Nothing is assigned…", "No projects"), until the server has answered; offline or a failed load is one
// plain line instead (ListStateLine).

import { Card, ListGroup, Separator, Skeleton } from 'heroui-native'
import { Fragment } from 'react'
import { Text, View } from 'react-native'
import type { ListState } from '../state/session'

/** One grey bar. */
export function Bar({ className }: { className: string }) {
  return <Skeleton className={`rounded-md ${className}`} />
}

/** A page title still loading (Home's organization name). */
export function TitleSkeleton() {
  return (
    <View accessible accessibilityLabel="Loading" className="h-7 justify-center">
      <Bar className="h-5 w-48" />
    </View>
  )
}

/** Rows in a card: an icon circle (or not), a title and a line under it. */
export function RowsSkeleton({ rows = 3, icon = true }: { rows?: number; icon?: boolean }) {
  return (
    <ListGroup accessible accessibilityLabel="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <Fragment key={i}>
          {i > 0 ? <Separator className="mx-4" /> : null}
          <View className="flex-row items-center gap-3 px-4 py-3.5">
            {icon ? <Skeleton className="h-10 w-10 rounded-full" /> : null}
            <View className="flex-1 gap-2">
              <Bar className={`h-4 ${i % 2 ? 'w-36' : 'w-48'}`} />
              <Bar className={`h-3 ${i % 2 ? 'w-52' : 'w-40'}`} />
            </View>
          </View>
        </Fragment>
      ))}
    </ListGroup>
  )
}

/** Home's "Pick up where you left off" card. */
export function ContinueSkeleton() {
  return (
    <Card accessible accessibilityLabel="Loading" className="gap-2.5 p-4">
      <Bar className="h-3.5 w-40" />
      <Bar className="h-7 w-32" />
      <Bar className="h-3.5 w-56" />
      <Skeleton className="mt-1 h-1.5 rounded-full" />
      <Skeleton className="mt-2 h-12 rounded-full" />
    </Card>
  )
}

/** A project card: name, the line under it, a progress bar and its words (Home, the organization's projects). */
export function ProjectCardSkeleton({ inset = true }: { inset?: boolean }) {
  return (
    <View accessible accessibilityLabel="Loading" className={`${inset ? 'mx-4 ' : ''}mb-3 gap-2 rounded-3xl bg-surface p-4 shadow-surface`}>
      <Bar className="h-5 w-52" />
      <Bar className="h-3.5 w-40" />
      <Skeleton className="mt-1 h-1.5 rounded-full" />
      <Bar className="h-4 w-36" />
    </View>
  )
}

/** Offline or failed, before the list ever came: one plain line. Nothing while loading or known. */
export function ListStateLine({ state, what, pull = true }: { state: ListState; what: string; pull?: boolean }) {
  if (state === 'offline') return <Text className="px-4 py-2 font-sans text-sm leading-5 text-muted">{`${what} show when you’re back online.`}</Text>
  if (state === 'failed') return <Text className="px-4 py-2 font-sans text-sm leading-5 text-muted">{`${what} didn’t load.${pull ? ' Pull down to try again.' : ''}`}</Text>
  return null
}
