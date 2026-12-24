const { userIdFromToken, isId } = require('./middleware/middleware');
const Room = require('./models/Room').Room;
const Message = require('./models/Message').Message;
const Photo = require('./models/Photo').Photo;

// Every connection of a user joins one channel, so all of their open tabs get each event
const channel = (userId) => 'user:' + userId;

const roleIn = (room, userId) => {
    if (String(room.author) === String(userId)) {
        return 'author';
    }
    if (String(room.responder) === String(userId)) {
        return 'responder';
    }
    return null;
};

// Channels of the people who are still in the room
const channelsFor = (room) => {
    const channels = [];
    if (!room.leftByAuthor) {
        channels.push(channel(room.author));
    }
    if (!room.leftByResponder) {
        channels.push(channel(room.responder));
    }
    return channels;
};

// The room, if the user is a current member of it
const findRoomFor = async (roomId, userId) => {
    if (!isId(roomId)) {
        return null;
    }
    return Room.findOne({
        _id: roomId,
        $or: [{ author: userId, leftByAuthor: false }, { responder: userId, leftByResponder: false }]
    });
};

const setup = (io) => {
    io.use((socket, next) => {
        try {
            socket.data.userId = userIdFromToken(socket.handshake.auth.token);
            next();
        }
        catch (err) {
            next(new Error('Invalid Token'));
        }
    });

    io.on('connection', (socket) => {
        const userId = socket.data.userId;
        socket.join(channel(userId));

        // An error thrown in a socket handler would stop the server.
        // If the client asked for an answer, it gets the handler's result, or null.
        const on = (event, handler) => socket.on(event, async (receivable, answer) => {
            let result;
            try {
                result = await handler(receivable || {});
            }
            catch (err) {
                console.error('socket ' + event, err);
            }
            if (typeof answer === 'function') {
                answer(result || null);
            }
        });

        // Tells the author of the post that a new room exists
        on('joinFromPost', async ({ chatId }) => {
            const room = await findRoomFor(chatId, userId);
            if (room) {
                socket.to(channelsFor(room)).emit('message', { message: '', user: userId, roomId: String(room._id) });
            }
        });

        on('message', async (receivable) => {
            const room = await findRoomFor(receivable.roomId, userId);
            if (!room || typeof receivable.message !== 'string' || !receivable.message.trim()) {
                return;
            }

            let photo = null;
            if (receivable.photo) {
                if (!room.profileShareByResponder || !room.profileShareByAuthor || !isId(receivable.photo)) {
                    return;
                }
                photo = await Photo.findOne({ _id: receivable.photo, author: userId });
                if (!photo) {
                    return;
                }
            }

            const message = await Message.create({
                author: userId,
                content: receivable.message,
                room: room._id,
                photo: photo ? photo._id : null,
                photoUrl: photo ? photo.imageUrl : null
            });

            const unseen = roleIn(room, userId) === 'author' ? { seenByResponder: false } : { seenByAuthor: false };
            await Room.updateOne({ _id: room._id }, { ...unseen, postedOn: message.postedOn });

            socket.to(channelsFor(room)).emit('message', {
                _id: message._id,
                message: message.content,
                user: userId,
                roomId: String(room._id),
                photo: message.photo,
                imageUrl: message.photoUrl,
                postedOn: message.postedOn
            });
            return message;
        });

        // Sent when a message arrives in the chat that the user has open
        on('seen', async ({ roomId }) => {
            const room = await findRoomFor(roomId, userId);
            if (room) {
                const seen = roleIn(room, userId) === 'author' ? { seenByAuthor: true } : { seenByResponder: true };
                await Room.updateOne({ _id: room._id }, seen);
            }
        });
    });
};

module.exports = { setup, channelsFor, findRoomFor, roleIn };
