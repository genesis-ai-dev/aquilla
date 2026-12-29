/**
 * "This save's own write of the settings row went through."
 *
 * A settings save is one batch, which is one transaction: the version-checked
 * write of `project_settings`, then the statements that belong to it (voice
 * and cast rows, living-memory rows, the validation projection). If the first
 * matches no row, the save is answered as a conflict and the rest must change
 * nothing.
 *
 * The rest used to ask whether the stored row had the version and the JSON the
 * save meant to write. An edit to one voice moves the version and leaves the
 * JSON alone, so when it won the race against a save that changed only voices,
 * that was true of a row the save had not written, and the refused save still
 * overwrote the voices.
 *
 * So the write leaves a mark that only it can leave. `RETURNING` runs for the
 * row it wrote and for no other, and the setting lasts until the transaction
 * ends. The mark is new for every attempt, so two saves in one transaction do
 * not answer for each other. (`xmin` would not do: it holds the savepoint's
 * id when the batch runs inside another transaction.)
 *
 * MARK binds the mark and goes in the write's RETURNING list. GUARD binds the
 * same mark and goes in each following statement's WHERE.
 */
export const SETTINGS_WRITE_MARK = `set_config('app.settings_write', ?, true) AS settings_write`

export const SETTINGS_WRITE_GUARD = `current_setting('app.settings_write', true) = ?`

export const newSettingsWriteMark = (): string => crypto.randomUUID()
