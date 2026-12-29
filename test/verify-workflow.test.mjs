import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Holds the check on pull requests in place: lint, the format check, the tests and the builds.
 *
 * Each way it breaks is silent. A step that is gone leaves the check green, a paths filter
 * leaves some pull requests without a check, and a renamed job leaves a ruleset waiting for
 * a name that never reports.
 */

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The workflow's lines, without comments and blank lines, each with its indentation. */
const lines = readFileSync(join(REPO_ROOT, '.github/workflows/verify.yaml'), 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'))
    .map((line) => line.replace(/\s+#\s.*$/, ''));

/**
 * The lines indented under a line of the workflow, read as text so that the test needs no
 * YAML parser.
 *
 * @param {string} header - The line, with its indentation.
 * @returns {string[]} The lines below it that are indented deeper, trimmed.
 */
const under = (header) => {
    const start = lines.indexOf(header);
    assert.notEqual(start, -1, `verify.yaml has no line "${header}"`);
    const indent = header.search(/\S/);
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((line) => line.search(/\S/) <= indent);
    return rest.slice(0, end === -1 ? undefined : end).map((line) => line.trim());
};

describe('the verify workflow', () => {
    const job = under('    verify:');

    test('runs on every pull request, with no filter', () => {
        assert.deepEqual(under('    pull_request:'), []);
        // A job that waits for another with needs: is skipped when that one is, and a ruleset
        // counts a skipped job as passed.
        const conditions = job.filter((line) => /^(- )?(if|needs):/.test(line));
        assert.deepEqual(conditions, []);
    });

    test('runs on every push to main', () => {
        assert.deepEqual(under('    push:'), ['branches: [main]']);
    });

    for (const command of [
        'npm run lint',
        'npm run format:check',
        'npm test',
        'npm run pack:prod',
        'unzip -t qvsview-qs.zip qvsview-qs.qext qvsview-qs.js dist/qvsview-qs.js',
        'npm run pack:prod:airgap',
        'unzip -t qvsview-qs.zip qvsview-qs.qext qvsview-qs.js dist/qvsview-qs.js mermaid.min.js',
    ]) {
        test(`runs ${command}, and fails when it fails`, () => {
            assert.ok(job.includes(`run: ${command}`), `no step runs exactly "${command}"`);
            assert.ok(!job.some((line) => /^(- )?continue-on-error:/.test(line)));
        });
    }

    test('runs every command in the default shell, which stops at the first failure', () => {
        assert.deepEqual(
            lines.filter((line) => /^\s*(- )?(shell|defaults):/.test(line)),
            []
        );
    });

    test('keeps the job name that a ruleset can require', () => {
        assert.equal(job[0], 'name: Lint, test and package');
    });

    test("runs on GitHub's own runners, since a pull request can come from any fork", () => {
        assert.ok(job.includes('runs-on: ubuntu-latest'));
    });
});
