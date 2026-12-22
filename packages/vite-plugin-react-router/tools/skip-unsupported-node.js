import process from 'node:process'

import { satisfies } from 'semver'

import pkg from '../package.json' with { type: 'json' }

/**
 * Decides whether this package's scripts should run on the Node version in use. This package and
 * its build tooling need a newer Node than the oldest one in the monorepo's CI matrix.
 *
 * Exits 0 when they should be *skipped* and non-zero when they should run, for use as
 * `node tools/skip-unsupported-node.js || <command>`. See angular-runtime's copy of this script
 * for why the exit code is inverted.
 */
if (satisfies(process.version, pkg.engines.node)) {
  process.exitCode = 1
} else {
  console.log(`Skipping: ${pkg.name} requires Node ${pkg.engines.node}, but ${process.version} is running.`)
}
