// Historical uploads now use the same validated and reviewed flow as daily reports.
// Retaining this entry point prevents old deployment instructions from silently
// writing or replacing records without a preview and audit history.
console.error('Use HR Dashboard → Import reports. Select the intended work date(s), validate, and confirm. Existing records and mail history are preserved.');
process.exitCode = 1;
