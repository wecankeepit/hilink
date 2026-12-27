/** The shared files are the same in every site: nobody edited a copy here. To change one, change it where it is shared. */
const test = require('node:test');
const assert = require('node:assert');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');

test('no copy of a shared file was edited here', () => {
    for (const [file, mark] of Object.entries(require('./shared.json').files)) {
        const now = createHash('sha256').update(readFileSync(path.join(__dirname, file))).digest('hex').slice(0, 16);
        assert.equal(now, mark, `${file} was edited in this site`);
    }
});
