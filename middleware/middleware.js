const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const status = require('http-status');
const { jwtSecret } = require('../config');

// Returns the id of the user the token belongs to. Throws if the token is not valid.
const userIdFromToken = (token) => {
    const decoded = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] });
    if (!decoded.user || !isId(decoded.user._id)) {
        throw new Error('Invalid Token');
    }
    return decoded.user._id;
};

const validateUser = (req, res, next) => {
    const bearerHeader =
        req.body?.token || req.query.token || req.headers["x-access-token"] || req.headers["authorization"];
    const token = typeof bearerHeader === 'string' ? bearerHeader.split(' ')[1] : undefined;
    if (!token) {
        return res.status(status.FORBIDDEN).json({ message: "A token is required for authentication" });
    }
    try {
        req.user = { _id: userIdFromToken(token) };
    } catch (err) {
        return res.status(status.UNAUTHORIZED).json({ message: "Invalid Token" });
    }
    return next();
};

// Only accepts the 24 character form, so query objects such as {"$ne": null} are refused
const isId = (value) => typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value);

// Express 4 does not catch errors from async handlers, and an uncaught one stops the server
const handle = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

module.exports = { validateUser, userIdFromToken, isId, handle };
