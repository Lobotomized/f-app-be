const mongoose = require('mongoose');
const roomSchema = new mongoose.Schema({
    roomType: String,
    // Id of the Story. Stored as a string in existing rooms.
    fromPost: { type: String, required: false },
    author: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    postedOn: {
        type: Date,
        default: Date.now
    },
    responder: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    seenByAuthor: { type: Boolean, default: true },
    seenByResponder: { type: Boolean, default: false },
    leftByResponder: {type:Boolean, default: false},
    leftByAuthor: {type:Boolean, default: false},
    name: { type: String, required: true },
    profileShareByResponder: {type:Boolean, default: false},
    profileShareByAuthor: {type:Boolean, default: false}

});
const Room = mongoose.model('Room', roomSchema);
module.exports = {Room:Room}