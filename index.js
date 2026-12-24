const config = require('./config');
const express = require('express');
const app = express();
const server = require('http').createServer(app)
const status = require('http-status');
const bodyParser = require('body-parser');
const mongoose = require('mongoose');
const cors = require('cors');
const multer = require('multer');
const path = require('path');

const io = require("socket.io")(server, {
  cors: {
    origin: "*",
  },
});

require('./sockets').setup(io);
app.set('io', io);

mongoose.connect(config.mongoUri, {
  useNewUrlParser: true,
  useUnifiedTopology: true,
  useCreateIndex: true,
  useFindAndModify: false,
  serverSelectionTimeoutMS: 5000
}).catch(err => console.log(err, '  greshka'));

app.use(cors());
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));
require('./routes/test.js')(app)
require('./routes/auth.js')(app)
app.use('/', express.static(path.join(__dirname, 'public')))

// Change the 404 message modifing the middleware 
app.use(function (req, res, next) {
  res.status(status.NOT_FOUND).send("Sorry, that route doesn't exist. Have a nice day :)");
});

app.use(function (err, req, res, next) {
  if (res.headersSent) {
    return next(err);
  }
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(status.REQUEST_ENTITY_TOO_LARGE).json({ message: "Снимката е твърде голяма (максимум 10MB)" });
  }
  if (err instanceof multer.MulterError || err.code === 'INVALID_FILE_TYPE') {
    return res.status(status.UNPROCESSABLE_ENTITY).json({ message: "Позволени са само jpg, png и gif снимки" });
  }
  // Errors from body-parser, such as malformed JSON
  if (err.expose && err.status < 500) {
    return res.status(err.status).json({ message: "Невалидна заявка" });
  }
  console.error(err);
  return res.status(status.INTERNAL_SERVER_ERROR).json({ message: "Нещо не е наред..." });
});

server.listen(config.port)
