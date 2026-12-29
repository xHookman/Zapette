// Copies Shaka Player into the interface (desktop/ui/vendor), served by the local server.
const fs = require('fs');
const path = require('path');
const src = require.resolve('shaka-player/dist/shaka-player.compiled.js');
const dest = path.join(__dirname, '..', 'ui', 'vendor');
fs.mkdirSync(dest, { recursive: true });
fs.copyFileSync(src, path.join(dest, 'shaka-player.compiled.js'));
console.log('shaka-player ->', dest);
