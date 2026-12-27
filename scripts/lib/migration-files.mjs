// Which files auto-migrate runs against prod: top-level database/<year>-*.sql, any year (#9836).
// Everything in JS that needs the answer asks here. auto-migrate.yml, feature-registry-check.yml
// and the PowerShell scripts cannot import it; scripts/migration-files.test.mjs holds them to it.

/** Glob for GitHub path filters and `find -name`. */
export const MIGRATION_GLOB = '[0-9][0-9][0-9][0-9]-*.sql';

/** @param {string} name file name without folder */
export const isMigrationName = (name) => /^[0-9]{4}-[^/]*\.sql$/.test(name);

/** @param {string} path repo-relative path with forward slashes */
export const isMigrationPath = (path) => path.startsWith('database/') && isMigrationName(path.slice('database/'.length));
