import { initWasm } from "fast-backtranslation/fastbt"
import wasmUrl from "fast-backtranslation/wasm?url"
import type { FastBtReply, FastBtRequest } from "./fastbt"
import { createFastBtModel } from "./fastbt-model"

let model: ReturnType<typeof createFastBtModel> | undefined
let queue = Promise.resolve()
self.onmessage = ({ data }: MessageEvent<FastBtRequest>) => {
  queue = queue.then(async () => {
    const { id, corpus, text, excludeId, review } = data
    try {
      if (corpus) model = createFastBtModel(corpus)
      if (!model) throw new Error("Missing project pairs")
      await initWasm(wasmUrl)
      const reading = await model.predict(text, excludeId, review)
      self.postMessage({ id, reading } satisfies FastBtReply)
    } catch {
      // Do not leak translation content through exception messages.
      model?.dispose()
      self.postMessage({ id, error: true } satisfies FastBtReply)
    }
  })
}
