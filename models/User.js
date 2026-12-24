// module.exports =  User;
const mongoose = require('mongoose');
const userSchema = new mongoose.Schema({
    email: { type: String, unique: true, required: true },
    username: { type: String, required: true, unique: false },
    password: { type: String, required: true },
    authorRooms: [{ type: mongoose.Schema.Types.ObjectId, ref: "Room", required: true }],
    responderRooms: [{ type: mongoose.Schema.Types.ObjectId, ref: "Room", required: true }],
    avatar: { type: mongoose.Schema.Types.ObjectId, ref: 'Photo', required: false }
}, {
    // Never send the password hash to a client
    toJSON: {
        transform: (doc, ret) => {
            delete ret.password;
            return ret;
        }
    }
});
const User = mongoose.model('User', userSchema);

module.exports = { User: User }