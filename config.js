const fs = require('fs');
const path = require('path');

const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) {
    process.loadEnvFile(envFile);
}

const required = ['MONGODB_URI', 'JWT_SECRET', 'SPACES_KEY', 'SPACES_SECRET'];
const missing = required.filter((name) => !process.env[name]);
if (missing.length) {
    console.error('Missing environment variables: ' + missing.join(', ') + '. See .env.example.');
    process.exit(1);
}

module.exports = {
    port: process.env.PORT || 8080,
    mongoUri: process.env.MONGODB_URI,
    jwtSecret: process.env.JWT_SECRET,
    spacesKey: process.env.SPACES_KEY,
    spacesSecret: process.env.SPACES_SECRET,
    spacesEndpoint: process.env.SPACES_ENDPOINT || 'https://fra1.digitaloceanspaces.com',
    spacesBucket: process.env.SPACES_BUCKET || 'fappapp'
};
