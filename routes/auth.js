const status = require('http-status');
const { check, validationResult } = require('express-validator');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const User = require('../models/User.js').User
const { jwtSecret } = require('../config');
const { handle } = require('../middleware/middleware');

const fieldMessages = {
    username: "Псевдонимът трябва да е поне 5 символа",
    password: "Паролата трябва да е поне 6 символа",
    email: "Невалиден имейл"
};

const sendValidationErrors = (res, errors) => {
    const list = errors.array();
    return res.status(status.UNPROCESSABLE_ENTITY).json({ errors: list, message: fieldMessages[list[0].param] || "Невалидни данни" })
};

const sendEmailTaken = (res) => {
    const message = "Имейлът вече е използван";
    return res.status(status.CONFLICT).json({ errors: { message }, message })
};

module.exports = function (app) {
    app.post('/api/register', [check('username').isString().isLength({ min: 5 }), check('password').isString().isLength({ min: 6 }),
    check('email').isString().isEmail()], handle(async function (req, res) {

        const errors = validationResult(req)
        if (!errors.isEmpty()) {
            return sendValidationErrors(res, errors);
        }

        const oldUser = await User.findOne({ email: req.body.email });

        if (oldUser) {
            return sendEmailTaken(res);
        }

        const user = new User();
        user.email = req.body.email;
        user.username = req.body.username;
        user.password = await bcrypt.hash(req.body.password, 10);

        try {
            const result = await user.save()
            return res.status(status.OK).json(result)
        }
        catch (err) {
            // Two registrations with the same email at the same time
            if (err.code === 11000) {
                return sendEmailTaken(res);
            }
            throw err;
        }
    }))

    app.post('/api/login', [check('email').isString(), check('password').isString().isLength({ min: 6 })], handle(async function (req, res) {
        const errors = validationResult(req)
        if (!errors.isEmpty()) {
            return sendValidationErrors(res, errors);
        }

        const user = await User.findOne({ email: req.body.email });
        if (!user || !(await bcrypt.compare(req.body.password, user.password))) {
            return res.status(status.UNAUTHORIZED).json({ message: "Wrong Username or Password" });
        }

        const token = jwt.sign({ user: { _id: String(user._id) } }, jwtSecret);
        return res.status(status.OK).json({ token, user })
    }))
}
