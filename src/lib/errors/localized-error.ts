// AQU-3025: how a thrown error says what a reader may be shown.
//
// Most of our throws are English sentences written for whoever reads the code.
// `errorText` (user-error.ts) shows those only to someone using Aquilla in
// English; everyone else gets the translated fallback. An error that has better
// words for the reader says so with one of these two classes.
//
// Kept free of runtime imports so parsers and workers can throw them.

import type { MessageKey } from "../i18n/messages/en"

export type MessageVars = Record<string, string | number>

/** Its message is already in the reader's language: it came from `t()`. */
export class LocalizedError extends Error {}

/**
 * Its message is English, for logs, and `messageKey` is the same thing for the
 * reader. For code that cannot call `t()` itself, such as a parser that also
 * runs in a worker.
 */
export class KeyedError extends Error {
  readonly messageKey: MessageKey
  readonly messageVars?: MessageVars

  constructor(message: string, messageKey: MessageKey, messageVars?: MessageVars, options?: ErrorOptions) {
    super(message, options)
    this.name = "KeyedError"
    this.messageKey = messageKey
    this.messageVars = messageVars
  }
}

/** The server's own English sentence, with the status it came with. */
export class ServerMessageError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = "ServerMessageError"
    this.status = status
  }
}
