import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * scripts/zip-extension.mjs makes a whole zip, or fails and leaves none.
 *
 * It used to log a failure and exit 0, and to skip a missing file with a warning, so
 * `npm run pack:prod` could pass with a zip that was missing part of the package. These run the
 * step in a throwaway folder laid out like the repository after the post-build step.
 */

const ZIP = fileURLToPath(new URL('../scripts/zip-extension.mjs', import.meta.url));

const FILES = {
    'package.json': JSON.stringify({ name: 'qvsview-qs', main: 'dist/qvsview-qs.js' }),
    'README.md': '# QvsView.qs\n',
    'qvsview-qs-ext/qvsview-qs.qext': '{}',
    'qvsview-qs-ext/qvsview-qs.js': "define(['./dist/qvsview-qs'], (s) => s);\n",
    'qvsview-qs-ext/dist/qvsview-qs.js': 'const t = "production";\n',
};

/**
 * Preloaded into the step, makes opening the zip slow, as on a busy machine. Node opens a file on a
 * worker thread, and an open under way is carried out even when the process is exiting, so the exit
 * waits for it here too.
 */
const SLOW_OPEN = `
    const fs = require('node:fs');
    const { open } = fs;
    const { exit } = process;
    let opening = false;
    let exitCode;
    fs.open = (file, ...args) => {
        if (!String(file).endsWith('.zip')) return open(file, ...args);
        const done = args.pop();
        opening = true;
        setTimeout(() => open(file, ...args, (...result) => {
            opening = false;
            done(...result);
            if (exitCode !== undefined) exit(exitCode);
        }), 100);
    };
    process.exit = (code) => {
        if (opening) exitCode = code;
        else exit(code);
    };
`;

let dir;

/**
 * Run the zip step in a new throwaway folder.
 *
 * @param {object} files - Each file's content, by its path in the folder.
 * @param {string[]} [nodeArgs] - Arguments for Node itself, before the script.
 *
 * @returns {{status: number|null, output: string}} Its exit code, and what it printed.
 */
function zip(files, nodeArgs = []) {
    dir = mkdtempSync(join(tmpdir(), 'qvsview-qs-zip-'));
    for (const [file, content] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, file)), { recursive: true });
        writeFileSync(join(dir, file), content);
    }
    const result = spawnSync(process.execPath, [...nodeArgs, ZIP], {
        cwd: dir,
        encoding: 'utf8',
    });
    return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

/**
 * The names of the files in the zip, read from its central directory.
 *
 * @returns {string[]} Each file's full name, sorted, folders left out.
 */
function entryNames() {
    const bytes = readFileSync(join(dir, 'qvsview-qs.zip'));
    const names = [];
    for (let at = bytes.indexOf('PK\x01\x02', 0, 'binary'); at !== -1; ) {
        const [name, extra, comment] = [28, 30, 32].map((field) => bytes.readUInt16LE(at + field));
        names.push(bytes.toString('utf8', at + 46, at + 46 + name));
        at = bytes.indexOf('PK\x01\x02', at + 46 + name + extra + comment, 'binary');
    }
    return names.filter((name) => !name.endsWith('/')).sort();
}

/**
 * The files of a whole build, with one left out.
 *
 * @param {string} left - The path of the file to leave out.
 *
 * @returns {object} The other files, as zip() takes them.
 */
const without = (left) =>
    Object.fromEntries(Object.entries(FILES).filter(([file]) => file !== left));

describe('scripts/zip-extension.mjs', () => {
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    test('zips the extension folder with README.md', () => {
        const { status, output } = zip(FILES);
        assert.equal(status, 0, output);
        assert.deepEqual(entryNames(), [
            'README.md',
            'dist/qvsview-qs.js',
            'qvsview-qs.js',
            'qvsview-qs.qext',
        ]);
    });

    test('takes Mermaid along when the air-gapped variant has it', () => {
        const { status, output } = zip({ ...FILES, 'qvsview-qs-ext/mermaid.min.js': 'var m;\n' });
        assert.equal(status, 0, output);
        assert.ok(entryNames().includes('mermaid.min.js'));
    });

    for (const left of Object.keys(FILES)) {
        test(`fails without ${left}, and leaves no zip`, () => {
            const { status, output } = zip(without(left));
            assert.equal(status, 1, output);
            assert.ok(output.includes('Zip: FAILED — '), output);
            assert.ok(output.replaceAll('\\', '/').includes(left), output);
            assert.equal(existsSync(join(dir, 'qvsview-qs.zip')), false);
        });
    }

    test('leaves no empty zip when it fails before the zip is open', () => {
        const slowly = ['--require', './slow-open.cjs'];
        const slowOpen = { 'slow-open.cjs': SLOW_OPEN };
        const failed = zip({ ...without('README.md'), ...slowOpen }, slowly);
        assert.equal(failed.status, 1, failed.output);
        assert.ok(!failed.output.includes('Successfully created'), failed.output);
        assert.equal(existsSync(join(dir, 'qvsview-qs.zip')), false);
        rmSync(dir, { recursive: true, force: true });

        const made = zip({ ...FILES, ...slowOpen }, slowly);
        assert.equal(made.status, 0, made.output);
        assert.equal(entryNames().length, 4);
    });

    test('leaves no zip from an earlier run when it fails', () => {
        const files = without('qvsview-qs-ext/qvsview-qs.qext');
        const { status, output } = zip({ ...files, 'qvsview-qs.zip': 'an earlier zip' });
        assert.equal(status, 1, output);
        assert.equal(existsSync(join(dir, 'qvsview-qs.zip')), false);
    });
});
