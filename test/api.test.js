// Runs the real server against a real MongoDB. Set TEST_MONGODB_URI to use another
// one than mongodb://127.0.0.1:27017. A throwaway database is created and dropped.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const { io } = require('socket.io-client');

const PORT = 18080;
const S3_PORT = 18081;
const API = `http://127.0.0.1:${PORT}/api`;
const JWT_SECRET = 'test-secret';
const dbUri = (process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017') + '/fapp_test_' + process.pid;
const story = 'A story that is long enough to pass the minimum length check.';

let server;
let s3;
let db;
let output = '';
const uploads = [];
const sockets = [];

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const call = async (method, url, { token, body, form } = {}) => {
    const res = await fetch(API + url, {
        method,
        headers: {
            ...(body !== undefined && { 'Content-Type': 'application/json' }),
            ...(token && { Authorization: 'Bearer ' + token })
        },
        body: form || (body !== undefined ? JSON.stringify(body) : undefined),
        signal: AbortSignal.timeout(4000)
    });
    return { status: res.status, body: await res.json() };
};

let userCount = 0;
const newUser = async () => {
    const email = `user${++userCount}@example.com`;
    const registered = await call('POST', '/register', { body: { email, username: 'user_' + userCount, password: 'secret1' } });
    assert.equal(registered.status, 200);
    const login = await call('POST', '/login', { body: { email, password: 'secret1' } });
    assert.equal(login.status, 200);
    return { email, token: login.body.token, id: login.body.user._id, login, registered };
};

const newRoom = async () => {
    const poster = await newUser();
    const starter = await newUser();
    const post = await call('POST', '/write', { token: poster.token, body: { content: story } });
    const room = await call('POST', '/createRoomFromPostId', { token: starter.token, body: { postId: post.body._id } });
    assert.equal(room.status, 200);
    return { poster, starter, postId: post.body._id, roomId: room.body._id };
};

const connect = async (auth) => {
    const socket = io(`http://127.0.0.1:${PORT}`, { auth, forceNew: true, reconnection: false });
    sockets.push(socket);
    socket.received = [];
    socket.on('message', (message) => socket.received.push(message));
    socket.updates = [];
    socket.on('roomUpdated', (update) => socket.updates.push(update));
    socket.result = await new Promise((resolve) => {
        socket.on('connect', () => resolve('connected'));
        socket.on('connect_error', (err) => resolve(err.message));
    });
    return socket;
};

const messagesIn = async (roomId, user) => (await call('GET', '/loadMessages/' + roomId, { token: user.token })).body.map((m) => m.content);
const unread = async (user) => (await call('GET', '/newMessagesCount', { token: user.token })).body.count;

const upload = (user, type = 'image/png', size = 100) => {
    const form = new FormData();
    form.append('upload', new Blob([Buffer.alloc(size)], { type }), 'photo');
    return call('POST', '/upload', { token: user.token, form });
};

before(async () => {
    s3 = http.createServer((req, res) => {
        uploads.push({ url: req.url, type: req.headers['content-type'] });
        req.resume().on('end', () => res.setHeader('ETag', '"x"').end());
    }).listen(S3_PORT);
    db = await mongoose.createConnection(dbUri, { useNewUrlParser: true, useUnifiedTopology: true });
    server = spawn(process.execPath, ['index.js'], {
        cwd: path.join(__dirname, '..'),
        env: {
            ...process.env, PORT, JWT_SECRET, MONGODB_URI: dbUri, SPACES_KEY: 'key', SPACES_SECRET: 'secret',
            SPACES_BUCKET: '127.0.0.1', SPACES_ENDPOINT: `http://127.0.0.1:${S3_PORT}`
        }
    });
    server.stdout.on('data', (data) => output += data);
    server.stderr.on('data', (data) => output += data);
    for (let i = 0; i < 50; i++) {
        try {
            await call('GET', '/test');
            return;
        }
        catch (err) {
            await wait(100);
        }
    }
    throw new Error('Server did not start: ' + output);
});

after(async () => {
    sockets.forEach((socket) => socket.close());
    server.kill();
    s3.close();
    await db.dropDatabase();
    await db.close();
});

test('register and login never return the password hash', async () => {
    const user = await newUser();
    assert.equal(user.registered.body.password, undefined);
    assert.equal(user.login.body.user.password, undefined);
    assert.deepEqual(jwt.decode(user.token).user, { _id: user.id });
    const me = await call('GET', '/getMe', { token: user.token });
    assert.equal(me.body.me[0].email, user.email);
    assert.equal(me.body.me[0].password, undefined);
});

test('register and login explain what is wrong', async () => {
    const user = await newUser();
    const taken = await call('POST', '/register', { body: { email: user.email, username: 'another', password: 'secret1' } });
    assert.equal(taken.status, 409);
    assert.ok(taken.body.message);
    const short = await call('POST', '/register', { body: { email: 'new@example.com', username: 'another', password: '12345' } });
    assert.equal(short.status, 422);
    assert.match(short.body.message, /Паролата/);
    assert.equal((await call('POST', '/login', { body: { email: user.email, password: 'wrong-password' } })).status, 401);
});

test('login refuses a query object as the email', async () => {
    await newUser();
    assert.equal((await call('POST', '/login', { body: { email: { $ne: null }, password: 'secret1' } })).status, 422);
});

test('routes need a valid token', async () => {
    assert.equal((await call('GET', '/loadRooms')).status, 403);
    assert.equal((await call('GET', '/loadRooms', { token: 'nonsense' })).status, 401);
    const forged = jwt.sign({ user: { _id: '5f5f5f5f5f5f5f5f5f5f5f5f' } }, 'another-secret');
    assert.equal((await call('GET', '/loadRooms', { token: forged })).status, 401);
});

test('stories have a minimum and a maximum length', async () => {
    const { token } = await newUser();
    const write = async (content) => (await call('POST', '/write', { token, body: { content } })).status;
    assert.equal(await write(undefined), 422);
    assert.equal(await write('x'.repeat(49)), 422);
    assert.equal(await write('x'.repeat(50)), 200);
    assert.equal(await write('x'.repeat(1000)), 200);
    assert.equal(await write('x'.repeat(1001)), 422);
});

test('a story disappears from the list once a chat is started, and does not reveal its author', async () => {
    const poster = await newUser();
    const reader = await newUser();
    const post = await call('POST', '/write', { token: poster.token, body: { content: story } });
    const list = async (user) => (await call('GET', '/fantasies', { token: user.token })).body;
    const found = (await list(reader)).find((item) => item._id === post.body._id);
    assert.deepEqual(Object.keys(found).sort(), ['_id', 'content']);
    assert.ok(!(await list(poster)).some((item) => item._id === post.body._id));
    await call('POST', '/createRoomFromPostId', { token: reader.token, body: { postId: post.body._id } });
    assert.ok(!(await list(reader)).some((item) => item._id === post.body._id));
});

test('starting a chat handles repeats, own stories and unknown stories', async () => {
    const { poster, starter, postId, roomId } = await newRoom();
    const start = (user, id) => call('POST', '/createRoomFromPostId', { token: user.token, body: { postId: id } });
    assert.equal((await start(starter, postId)).body._id, roomId);
    assert.equal((await start(poster, postId)).status, 422);
    assert.equal((await start(starter, '5f5f5f5f5f5f5f5f5f5f5f5f')).status, 404);
    assert.equal((await start(starter, 'nonsense')).status, 404);
    const byPost = await call('GET', '/loadRoomByPostAndUser/' + postId, { token: starter.token });
    assert.equal(byPost.body._id, roomId);
});

test('messages reach the other person and only them', async () => {
    const { poster, starter, roomId } = await newRoom();
    const outsider = await newUser();
    const [a, a2, b, c] = await Promise.all([poster, poster, starter, outsider].map((u) => connect({ token: u.token })));

    b.emit('joinFromPost', { chatId: roomId });
    b.emit('message', { message: 'hello', roomId });
    c.emit('message', { message: 'intruder', roomId });
    b.emit('message', { message: '  ', roomId });
    await wait(300);
    assert.equal(await c.timeout(1000).emitWithAck('message', { message: 'intruder', roomId }), null);

    for (const socket of [a, a2]) {
        assert.deepEqual(socket.received.map((m) => [m.message, m.user, m.roomId]), [['', starter.id, roomId], ['hello', starter.id, roomId]]);
    }
    assert.equal(b.received.length, 0);
    assert.equal(c.received.length, 0);
    assert.deepEqual(await messagesIn(roomId, starter), ['hello']);
    const saved = await b.timeout(1000).emitWithAck('message', { message: 'again', roomId });
    assert.equal(saved.content, 'again');
    assert.equal((await call('GET', '/loadMessages/' + roomId, { token: outsider.token })).status, 404);
});

test('the unread count follows messages, reading and leaving', async () => {
    const { poster, starter, roomId } = await newRoom();
    assert.equal(await unread(poster), 1);
    assert.equal(await unread(starter), 0);
    await messagesIn(roomId, poster);
    assert.equal(await unread(poster), 0);

    const a = await connect({ token: poster.token });
    const b = await connect({ token: starter.token });
    b.emit('message', { message: 'one', roomId });
    await wait(200);
    assert.equal(await unread(poster), 1);
    const rooms = await call('GET', '/loadRooms', { token: poster.token });
    assert.deepEqual([rooms.body[0].role, rooms.body[0].newMessages], ['responder', true]);
    a.emit('seen', { roomId });
    await wait(200);
    assert.equal(await unread(poster), 0);

    b.emit('message', { message: 'two', roomId });
    await wait(200);
    assert.equal((await call('POST', '/leaveRoom', { token: poster.token, body: { roomId } })).status, 200);
    assert.equal(await unread(poster), 0);
    assert.deepEqual((await call('GET', '/loadRooms', { token: poster.token })).body, []);
    assert.deepEqual((await call('GET', '/getMe', { token: poster.token })).body.me[0].responderRooms, []);

    a.received.length = 0;
    b.emit('message', { message: 'three', roomId });
    await wait(200);
    assert.equal(a.received.length, 0);
    assert.equal((await call('POST', '/leaveRoom', { token: poster.token, body: { roomId } })).status, 404);
});

test('sockets need a valid token, and bad input does not stop the server', async () => {
    const { starter, roomId } = await newRoom();
    assert.equal((await connect({ userId: starter.id })).result, 'Invalid Token');
    assert.equal((await connect({ userId: 'x' })).result, 'Invalid Token');
    const socket = await connect({ token: starter.token });
    for (const event of ['message', 'joinFromPost', 'seen']) {
        socket.emit(event);
        socket.emit(event, null);
        socket.emit(event, 'text');
        socket.emit(event, { roomId: 'x', chatId: 'x', message: 'x' });
        socket.emit(event, { roomId: '5f5f5f5f5f5f5f5f5f5f5f5f', chatId: '5f5f5f5f5f5f5f5f5f5f5f5f', message: 'x' });
        socket.emit(event, { roomId, message: { a: 1 }, chatId: { $ne: null } });
    }
    await wait(300);
    assert.equal(server.exitCode, null, output);
    assert.deepEqual(await messagesIn(roomId, starter), []);
});

test('profiles and photos are only visible once shared', async () => {
    const { poster, starter, roomId } = await newRoom();
    const photo = (await upload(poster)).body.photo;
    assert.equal((await call('POST', '/setAvatar', { token: poster.token, body: { photoId: photo._id } })).status, 200);
    assert.equal((await call('POST', '/setAvatar', { token: starter.token, body: { photoId: photo._id } })).status, 403);

    const a = await connect({ token: poster.token });
    const b = await connect({ token: starter.token });
    const roomSeenByStarter = async () => (await call('GET', '/loadRooms', { token: starter.token })).body[0];
    const secret = () => call('GET', '/roomSecretInfo/' + roomId, { token: starter.token });
    const share = (user) => call('POST', '/setProfileShareToTrue', { token: user.token, body: { roomId } });
    const sendPhoto = async (socket, id) => {
        socket.emit('message', { message: 'photo', roomId, photo: id, photoUrl: 'http://evil.example/x.png' });
        await wait(200);
    };

    assert.equal((await secret()).status, 403);
    assert.equal((await roomSeenByStarter()).responder.avatar, null);
    await sendPhoto(a, photo._id);
    assert.deepEqual(await messagesIn(roomId, poster), []);

    await share(poster);
    assert.equal((await secret()).body.username.startsWith('user_'), true);
    assert.equal((await roomSeenByStarter()).responder.avatar.imageUrl, photo.imageUrl);
    await share(starter);
    await wait(100);
    assert.deepEqual(b.updates, [{ roomId }, { roomId }]);

    await sendPhoto(b, photo._id);
    assert.equal(a.received.length, 0, "someone else's photo");
    await sendPhoto(a, photo._id);
    assert.equal(b.received[0].imageUrl, photo.imageUrl);

    await call('DELETE', '/photo/' + photo._id, { token: poster.token });
    assert.equal((await call('GET', '/getMe', { token: poster.token })).body.me[0].avatar, undefined);
});

test('uploads keep their type and are refused with a message', async () => {
    const user = await newUser();
    uploads.length = 0;
    const first = await upload(user, 'image/jpeg', 3 * 1024 * 1024);
    assert.equal(first.status, 200);
    assert.equal(uploads[0].type, 'image/jpeg');
    const second = await upload(user, 'image/png');
    const photos = (await call('GET', '/photosForUser', { token: user.token })).body.photos;
    assert.deepEqual(photos.map((p) => p._id), [second.body.photo._id, first.body.photo._id]);
    assert.notEqual(photos[0].postedOn, photos[1].postedOn);

    const text = await upload(user, 'text/plain');
    assert.equal(text.status, 422);
    assert.ok(text.body.message);
    assert.equal((await upload(user, 'image/png', 11 * 1024 * 1024)).status, 413);
    assert.equal((await call('POST', '/upload', { token: user.token, form: new FormData() })).status, 422);
});

test('malformed JSON gets a JSON answer', async () => {
    const res = await fetch(API + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
    assert.equal(res.status, 400);
    assert.ok((await res.json()).message);
});
