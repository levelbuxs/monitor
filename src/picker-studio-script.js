// The page studio lives in a normal source file instead of a template string so
// it can be read, linted and tested. main.js injects that file's text as-is.
const fs = require('node:fs');
const path = require('node:path');

const PICKER_STUDIO_SCRIPT = fs.readFileSync(path.join(__dirname, 'picker-studio-page.js'), 'utf8');

module.exports = { PICKER_STUDIO_SCRIPT };
