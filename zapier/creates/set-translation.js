'use strict';

const { stageAndCommit } = require('../lib/api');
const { projectField, fileField, laneField, cellField } = require('../lib/fields');
const { resultSample, resultOutputFields, writeNote } = require('../lib/write-result');

const perform = (z, bundle) => {
  const { projectId, fileId, cellId, laneId, value, overwriteHuman } = bundle.inputData;
  return stageAndCommit(z, projectId, [
    { kind: 'SetTranslation', fileId, cellId, laneId, value, ...(overwriteHuman === true ? { overwriteHuman: true } : {}) },
  ]);
};

module.exports = {
  key: 'set_translation',
  noun: 'Translation',
  display: {
    label: 'Set Translation',
    description: `Saves translated text for one cell. ${writeNote}`,
  },
  operation: {
    inputFields: [
      projectField,
      fileField(true),
      cellField,
      laneField(true, 'The language the translation is in.'),
      { key: 'value', label: 'Translation', required: true, type: 'text' },
      {
        key: 'overwriteHuman',
        label: 'Replace text a person wrote or approved',
        type: 'boolean',
        required: false,
        helpText:
          'If this is off, Aquilla keeps text that a person wrote, approved or cleared, and this step returns the status "skipped". ' +
          'If this is on, every change from this step waits for approval in Aquilla.',
      },
    ],
    perform,
    sample: { ...resultSample, summary: { translationsModified: 1, warnings: [] } },
    outputFields: resultOutputFields,
  },
};
