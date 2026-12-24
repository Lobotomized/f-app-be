const { status } = require('http-status');

const Story = require('../models/Story').Story;
const { validateUser, isId } = require('../middleware/middleware');
const { channelsFor, findRoomFor, roleIn } = require('../sockets');
const config = require('../config');
const Room = require('../models/Room').Room
const Message = require('../models/Message').Message
const Photo = require('../models/Photo').Photo
const User = require('../models/User').User

const { S3Client } = require('@aws-sdk/client-s3');

const multer = require('multer');
const multerS3 = require('multer-s3');

const s3 = new S3Client({
    endpoint: config.spacesEndpoint,
    // Spaces takes the location from the endpoint, but the SDK needs a value
    region: 'us-east-1',
    credentials: {
        accessKeyId: config.spacesKey,
        secretAccessKey: config.spacesSecret
    },
    // The SDK's newer default checksums are not supported by every S3-compatible service
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED'
});

// supported image file mimetypes
const extensions = { 'image/jpeg': '.jpg', 'image/pjpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif' };

const fileFilter = function (req, file, cb) {
    if (extensions[file.mimetype]) {
        cb(null, true);
    } else {
        const err = new Error('Invalid file type. Only jpg, png and gif image files are allowed.');
        err.code = 'INVALID_FILE_TYPE';
        cb(err);
    }
};

const upload = multer({
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: fileFilter,
    storage: multerS3({
        s3: s3,
        bucket: config.spacesBucket,
        acl: 'public-read',
        contentType: function (request, file, cb) {
            cb(null, file.mimetype);
        },
        key: function (request, file, cb) {
            cb(null, Date.now() + Math.random() + extensions[file.mimetype]);
        }
    })
})

const DAY = 24 * 60 * 60 * 1000;
const MIN_STORY_LENGTH = 50;
const MAX_STORY_LENGTH = 1000;

const toSkip = (value) => Math.max(parseInt(value) || 0, 0);

const roomsOf = (userId) => ({ $or: [{ author: userId, leftByAuthor: false }, { responder: userId, leftByResponder: false }] });

const roomNotFound = (res) => res.status(status.NOT_FOUND).json({ message: "Няма такава стая" });

module.exports = function (app) {

    app.get('/api/test', function (req, res) {
        return res.status(status.OK).json({ bla: 'blabla' })
    });

    app.post('/api/write', validateUser, async function (req, res) {
        const content = typeof req.body.content === 'string' ? req.body.content.trim() : '';
        if (content.length > MAX_STORY_LENGTH) {
            return res.status(status.UNPROCESSABLE_ENTITY).json({ message: "Твърде много символи" })
        }
        if (content.length < MIN_STORY_LENGTH) {
            return res.status(status.UNPROCESSABLE_ENTITY).json({ message: "Недостатъчно символи (минимум " + MIN_STORY_LENGTH + ")" })
        }
        const storiesCount = await Story.countDocuments({ postedOn: { $gt: new Date(Date.now() - DAY) }, user: req.user._id });
        if (storiesCount > 6) {
            return res.status(status.UNPROCESSABLE_ENTITY).json({ message: "Публикувал си твърде много фантазии днес. Пробвай утре." })
        }
        const story = await Story.create({ content, user: req.user._id });
        return res.status(status.OK).json(story)
    });

    app.get('/api/fantasies', validateUser, async function (req, res) {
        const stories = await Story.find({ user: { $ne: req.user._id }, hideFromUser: { $nin: [req.user._id] } }, { content: 1 })
            .sort({ postedOn: -1, _id: -1 }).limit(5).skip(toSkip(req.query.skip))
        return res.status(status.OK).json(stories)
    });

    app.get('/api/newMessagesCount', validateUser, async function (req, res) {
        const count = await Room.countDocuments({
            $or: [
                { author: req.user._id, seenByAuthor: false, leftByAuthor: false },
                { responder: req.user._id, seenByResponder: false, leftByResponder: false }
            ]
        });
        return res.status(status.OK).json({ count });
    });

    app.get('/api/loadRooms', validateUser, async function (req, res) {
        const rooms = await Room.find(roomsOf(req.user._id))
            .populate({ path: 'responder', select: 'avatar', populate: { path: 'avatar' } })
            .populate({ path: 'author', select: 'avatar', populate: { path: 'avatar' } })
            .sort({ postedOn: -1 })
            .lean();

        return res.status(status.OK).json(rooms.map((room) => {
            const isAuthor = String(room.author?._id) === req.user._id;
            // The other person stays anonymous until they share their profile
            const avatarOf = (user, shared) => ({ avatar: shared && user?.avatar ? { imageUrl: user.avatar.imageUrl } : null });
            return {
                _id: room._id,
                name: room.name,
                role: isAuthor ? 'author' : 'responder',
                newMessages: isAuthor ? !room.seenByAuthor : !room.seenByResponder,
                seenByAuthor: room.seenByAuthor,
                seenByResponder: room.seenByResponder,
                profileShareByAuthor: room.profileShareByAuthor,
                profileShareByResponder: room.profileShareByResponder,
                author: avatarOf(room.author, room.profileShareByAuthor),
                responder: avatarOf(room.responder, room.profileShareByResponder)
            };
        }))
    });

    app.get('/api/getMe', validateUser, async function (req, res) {
        const me = await User.find({ _id: req.user._id })
        return res.status(status.OK).json({ me: me })
    });

    app.post('/api/leaveRoom', validateUser, async function (req, res) {
        const room = await findRoomFor(req.body.roomId, req.user._id);
        if (!room) {
            return roomNotFound(res);
        }
        if (roleIn(room, req.user._id) === 'author') {
            await User.updateOne({ _id: req.user._id }, { $pull: { authorRooms: room._id } });
            await Room.updateOne({ _id: room._id }, { leftByAuthor: true });
        }
        else {
            await User.updateOne({ _id: req.user._id }, { $pull: { responderRooms: room._id } });
            await Room.updateOne({ _id: room._id }, { leftByResponder: true });
        }
        return res.status(status.OK).json({ message: "Успешно" })
    });

    app.get('/api/roomSecretInfo/:roomId', validateUser, async function (req, res) {
        const room = await findRoomFor(req.params.roomId, req.user._id);
        if (!room) {
            return roomNotFound(res);
        }
        const isAuthor = roleIn(room, req.user._id) === 'author';
        if (!(isAuthor ? room.profileShareByResponder : room.profileShareByAuthor)) {
            return res.status(status.FORBIDDEN).json({ message: "Нещо не е наред..." })
        }
        const otherGuyData = await User.findOne({ _id: isAuthor ? room.responder : room.author }, { username: 1, avatar: 1 });
        return res.status(status.OK).json(otherGuyData);
    });

    app.get('/api/loadRoom', validateUser, async function (req, res) {
        const room = await Room.findOne(roomsOf(req.user._id), { name: 1, seenByAuthor: 1, seenByResponder: 1, profileShareByAuthor: 1, profileShareByResponder: 1 }).sort({ postedOn: -1 })
        return res.status(status.OK).json(room)
    });

    app.get('/api/loadRoomByPostAndUser/:postId', validateUser, async function (req, res) {
        const room = await Room.findOne({ $or: [{ author: req.user._id }, { responder: req.user._id }], fromPost: req.params.postId }, { name: 1, seenByAuthor: 1, seenByResponder: 1 }).sort({ postedOn: -1 })
        return res.status(status.OK).json(room)
    });

    app.post('/api/setProfileShareToTrue', validateUser, async function (req, res) {
        const room = await findRoomFor(req.body.roomId, req.user._id);
        if (!room) {
            return roomNotFound(res);
        }
        if (roleIn(room, req.user._id) === 'author') {
            room.profileShareByAuthor = true;
        }
        else {
            room.profileShareByResponder = true;
        }
        await room.save();
        // Lets both people see the change without reloading
        req.app.get('io').to(channelsFor(room)).emit('roomUpdated', { roomId: String(room._id) });
        return res.status(status.OK).json({ room: room })
    });

    app.get('/api/loadMessages/:roomId', validateUser, async function (req, res) {
        const room = await findRoomFor(req.params.roomId, req.user._id);
        if (!room) {
            return roomNotFound(res);
        }
        const limit = Math.max(parseInt(req.query.limit) || 50, 1);
        // Marked before the messages are read, so one that arrives in between stays unread
        await Room.updateOne({ _id: room._id }, roleIn(room, req.user._id) === 'author' ? { seenByAuthor: true } : { seenByResponder: true });
        const messages = await Message.find({ room: room._id }).sort({ postedOn: -1 }).limit(limit)
        return res.status(status.OK).json(messages)
    });

    app.post('/api/upload', validateUser, upload.single('upload'), async function (req, res) {
        if (!req.file) {
            return res.status(status.UNPROCESSABLE_ENTITY).json({ message: "Няма избрана снимка" })
        }
        const photo = await Photo.create({
            author: req.user._id,
            imageUrl: req.file.location
        })
        return res.status(status.OK).json({ photo: photo })
    });

    app.get('/api/photosForUser', validateUser, async function (req, res) {
        const photos = await Photo.find({ author: req.user._id }).sort({ postedOn: -1, _id: -1 }).limit(20).skip(toSkip(req.query.skip));
        return res.status(status.OK).json({ photos: photos });
    });

    app.post('/api/setAvatar', validateUser, async function (req, res) {
        const photo = isId(req.body.photoId) && await Photo.findOne({ _id: req.body.photoId, author: req.user._id });
        if (!photo) {
            return res.status(status.FORBIDDEN).json({ message: "Нямате достъп до такава снимка" });
        }
        await User.updateOne({ _id: req.user._id }, { avatar: photo._id });
        return res.status(status.OK).json({ avatar: photo })
    });

    app.delete('/api/photo/:photoId', validateUser, async function (req, res) {
        if (!isId(req.params.photoId)) {
            return res.status(status.NOT_FOUND).json({ message: "Няма такава снимка" });
        }
        await Photo.deleteOne({ _id: req.params.photoId, author: req.user._id });
        await User.updateOne({ _id: req.user._id, avatar: req.params.photoId }, { $unset: { avatar: 1 } });
        return res.status(status.OK).json({ message: "Снимката е изтрита успешно" })
    });

    app.post('/api/createRoomFromPostId', validateUser, async function (req, res) {
        const story = isId(req.body.postId) && await Story.findOne({ _id: req.body.postId });
        if (!story) {
            return res.status(status.NOT_FOUND).json({ message: "Няма такава фантазия" });
        }
        if (String(story.user) === req.user._id) {
            return res.status(status.UNPROCESSABLE_ENTITY).json({ message: "Не можеш да започнеш чат със себе си" });
        }
        if (await User.countDocuments({ _id: { $in: [req.user._id, story.user] } }) !== 2) {
            return res.status(status.NOT_FOUND).json({ message: "Няма такъв потребител" });
        }

        // Reuses the room if this user already started one from the post
        const room = await Room.findOneAndUpdate(
            { fromPost: String(story._id), author: req.user._id },
            {
                $set: { leftByAuthor: false },
                $setOnInsert: {
                    roomType: "fromPost",
                    responder: story.user,
                    name: story.content.split(' ').slice(0, 3).join(' ')
                }
            },
            { upsert: true, returnDocument: 'after' }
        );
        await User.updateOne({ _id: room.author }, { $addToSet: { authorRooms: room._id } });
        if (!room.leftByResponder) {
            await User.updateOne({ _id: room.responder }, { $addToSet: { responderRooms: room._id } });
        }
        await Story.updateOne({ _id: story._id }, { $addToSet: { hideFromUser: req.user._id } });
        return res.status(status.OK).json(room);
    });

}
