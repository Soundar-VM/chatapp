import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import session from 'express-session';
import path from 'path';
const app = express();
const server = http.createServer(app);
const io= new Server(server);
const port = 3000;

app.get('/', (req, res) => {
    res.send('Hello World!');
});

server.listen(port, () => {
    console.log(`Server is running at http://localhost:${port}`);
});