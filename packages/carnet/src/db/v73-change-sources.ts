import type { ChangeSource } from './changes-schema.ts';

// Frozen: schema v73 installs these triggers. The table outlives its session, so workspace is
// stored on the row.
export const V73_DETACHED_SPECS_CHANGE_SOURCE: ChangeSource = {
  table: 'detached_specs',
  entity: 'spec_folder',
  id: '{r}.id',
  session: '{r}.session_id',
  workspace: '{r}.workspace',
  payload: 'NULL',
};
