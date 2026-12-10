/**
 * The notebooks that are the current file in each Codex study-Bible project.
 *
 * Each repository also keeps the earlier import of the same package. Those
 * stay in Codex. A fresh clone contains them; this migration does not take
 * them. The stems are the notebook names without `.source` / `.codex`, and
 * they are the nine files open in each project.
 */
const CURRENT_STEMS: Readonly<Record<string, readonly string[]>> = {
  // French. https://git.genesisrnd.com/biblica-global-publishing/biblica-study-bible/french-notes/…
  mugq7wjujsqpw3vacai7n: [
    "100BACK_140x210-eb02fb10-a3c2-4cda-a857-ab5dbd6b54",
    "100BACK_140x210_20250710-f4ddb97f-d8aa-4496-9507-c",
    "ACT-REV-9c6567ba-f0e8-4406-aa8a-af967de58caf",
    "GEN-DEU-7b83a2a0-8165-47f4-96f4-9f5243851782",
    "ISA-MAL-6bfc5159-ec0b-49be-a75b-452dcfb97108",
    "JOB-SNG-8020602f-54bf-4ae5-8691-bb41f4752f46",
    "JOS-EST-13781b08-e91e-43ca-93ea-a03565cd5eca",
    "MAT-JOHN-45c21dea-1355-4e44-8aa1-3618dbb9bd02",
    "updated_00FRT_140x210-ec7a0130-2f49-49ac-b07c-c464",
  ],
  // Hindi.
  z7e5avhq4mjqyc32vj2f3q: [
    "100BACK_140x210-855092fa-dd40-4438-a7c1-dcf844a207",
    "100BACK_140x210_20250710-530b3c1c-d8be-48a7-ba92-f",
    "ACT-REV-24674e29-f95c-4d0b-b659-ecb84379c3fb",
    "GEN-DEU-c8a9a517-576a-41cf-bba8-7c81fab8a5af",
    "ISA-MAL-72105a15-ec52-4a14-b302-61b8b11259e2",
    "JOB-SNG-b7c28d76-0502-4fbb-95ad-8c59da99e0a0",
    "JOS-EST-ad330b6d-e0aa-4f6a-931e-70a7ca5e5e66",
    "MAT-JOHN-74ff5c1c-06d0-401a-adee-990c32a1a21d",
    "updated_00FRT_140x210-243dce9a-41ee-49f6-a018-587c",
  ],
  // Arabic.
  sq6yrnf91nokt4fbhlpc3: [
    "100BACK_140x210-c7fc56b2-b1e9-4132-9071-b9acb5bd80",
    "100BACK_140x210_20250710-90bbd245-9a6f-4fa3-8a72-d",
    "ACT-REV_R-L-5b7ac8d3-9fbb-4acf-90a0-6ac9c20f02e5",
    "GEN-DEU_R-L-2cde812e-348b-434f-9485-dce96b2c5d61",
    "ISA-MAL_R-L-63bb8b22-ddc3-4969-ade0-72cac0ae5857",
    "JOB-SNG_R-L-0cf8cadd-70f2-4814-9763-2f2e4c98b94e",
    "JOS-EST_R-L-a17cdfc8-6950-463d-8a7d-866ca89c9a63",
    "MAT-JHN_R-L-6cb8e95e-6762-4094-a506-40164aece009",
    "updated_00FRT_140x210-af6e4329-d010-4280-9ba4-0cdf",
  ],
}

/** The nine current notebooks of a known study-Bible project, or nothing for any other Codex project. */
export function currentBsbStems(legacyProjectId: string): readonly string[] | undefined {
  return CURRENT_STEMS[legacyProjectId]
}
