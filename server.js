import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import session from "express-session";
import connectDB from "./config/db.js";
import authRoutes from "./routes/auth.js";
import http from "http";
import { Server } from "socket.io";
import Message from "./models/message.js";
import Call from "./models/Call.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
connectDB();

// Middlewares
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, "public")));

// EJS helper for formatting time
app.locals.formatTime = function(timestamp) {
  if (!timestamp) return '';
  
  const date = new Date(timestamp);
  const now = new Date();
  const isToday = date.toDateString() === now.toDateString();
  
  if (isToday) {
    return date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
  } else {
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' ' + 
           date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
  }
};

const sessionMiddleware = session({
  secret: "chatAppSecret",
  resave: false,
  saveUninitialized: true,
  cookie: { maxAge: 1000 * 60 * 60 * 24 }
});
app.use(sessionMiddleware);

// EJS
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

// Routes
app.get("/", (req, res) => res.render("login"));
app.use("/", authRoutes);

// Server + Socket.IO
const server = http.createServer(app);
const io = new Server(server);

io.use((socket, next) => sessionMiddleware(socket.request, {}, next));

const onlineUsers = new Map();
const activeCalls = new Map();

io.on("connection", (socket) => {
  console.log("🟢 USER CONNECTED:", socket.id);

  socket.on("registerUser", (phone) => {
    const authenticatedPhone = socket.request.session?.phone;
    if (!authenticatedPhone || (phone && phone !== authenticatedPhone)) return;
    socket.userPhone = authenticatedPhone;
    onlineUsers.set(authenticatedPhone, socket.id);
    console.log("ONLINE USERS:", [...onlineUsers.keys()]);
  });

  socket.on("sendMessage", async ({ tempId, from, to, text }) => {
    const msg = await Message.create({ from, to, text, status: "sent" });

    const senderSocket = onlineUsers.get(from);
    const receiverSocket = onlineUsers.get(to);

    // Show immediately to sender
    if (senderSocket) {
      io.to(senderSocket).emit("sentMessageSaved", { tempId, _id: msg._id });
      io.to(senderSocket).emit("receiveMessage", msg);
    }

    // If receiver online → mark delivered
    if (receiverSocket) {
      msg.status = "delivered";
      await msg.save();

      io.to(receiverSocket).emit("receiveMessage", msg);

      if (senderSocket) {
        io.to(senderSocket).emit("messageStatusUpdated", { messageId: msg._id, status: "delivered" });
      }
    }
  });

  // Mark single message as seen
  socket.on("messageSeen", async ({ messageId }) => {
    const msg = await Message.findById(messageId);
    if (!msg || msg.status === "seen") return;

    msg.status = "seen";
    await msg.save();

    const senderSocket = onlineUsers.get(msg.from);
    if (senderSocket) {
      io.to(senderSocket).emit("messageStatusUpdated", { messageId: msg._id, status: "seen" });
    }
  });

  // Chat opened → mark all delivered as seen
  socket.on("chatOpened", async ({ user, chattingWith }) => {
    const msgs = await Message.find({
      from: chattingWith,
      to: user,
      status: { $in: ["sent", "delivered"] }
    });

    for (const msg of msgs) {
      if (msg.status === "sent") msg.status = "delivered";
      msg.status = "seen";
      await msg.save();

      const senderSocket = onlineUsers.get(chattingWith);
      if (senderSocket) {
        io.to(senderSocket).emit("messageStatusUpdated", { messageId: msg._id, status: "seen" });
      }

      socket.emit("receiveMessage", msg);
    }

    // Notify the sender that their messages have been seen (for notification count update)
    const senderSocket = onlineUsers.get(chattingWith);
    if (senderSocket) {
      io.to(senderSocket).emit("notificationsCleared", { from: user });
    }
  });

  // Typing indicator
  socket.on("typing", ({ from, to }) => {
    const receiverSocket = onlineUsers.get(to);
    if (receiverSocket) {
      io.to(receiverSocket).emit("userTyping", { from });
    }
  });

  socket.on("stopTyping", ({ from, to }) => {
    const receiverSocket = onlineUsers.get(to);
    if (receiverSocket) {
      io.to(receiverSocket).emit("userStoppedTyping", { from });
    }
  });

  // WebRTC signaling for one-to-one audio and video calls.
  socket.on("callUser", async ({ to, offer, callType }) => {
    const from = socket.userPhone;
    if (!from || !to || !offer || !["audio", "video"].includes(callType)) return;
    const receiverSocket = onlineUsers.get(to);
    if (receiverSocket) {
      const call = await Call.create({ from, to, type: callType });
      activeCalls.set(call._id.toString(), { from, to });
      socket.emit("callCreated", { callId: call._id });
      io.to(receiverSocket).emit("incomingCall", { callId: call._id, from, offer, callType });
    } else {
      await Call.create({ from, to, type: callType, status: "missed", endedAt: new Date() });
      socket.emit("callUnavailable", { to });
    }
  });

  socket.on("answerCall", async ({ callId, to, answer }) => {
    const call = activeCalls.get(callId?.toString());
    if (!call || call.to !== socket.userPhone) return;
    await Call.findByIdAndUpdate(callId, { status: "answered" });
    const callerSocket = onlineUsers.get(call.from);
    if (callerSocket) io.to(callerSocket).emit("callAnswered", { callId, answer });
  });

  socket.on("iceCandidate", ({ callId, to, candidate }) => {
    const call = activeCalls.get(callId?.toString());
    if (!call || ![call.from, call.to].includes(socket.userPhone)) return;
    const peer = socket.userPhone === call.from ? call.to : call.from;
    const receiverSocket = onlineUsers.get(peer);
    if (receiverSocket) io.to(receiverSocket).emit("iceCandidate", { callId, candidate });
  });

  socket.on("endCall", async ({ callId, to }) => {
    const call = activeCalls.get(callId?.toString());
    if (!call || ![call.from, call.to].includes(socket.userPhone)) return;
    await Call.findByIdAndUpdate(callId, { status: "ended", endedAt: new Date() });
    activeCalls.delete(callId.toString());
    const peer = socket.userPhone === call.from ? call.to : call.from;
    const receiverSocket = onlineUsers.get(peer);
    if (receiverSocket) io.to(receiverSocket).emit("callEnded", { callId });
  });

  socket.on("disconnect", () => {
    for (const [callId, call] of activeCalls.entries()) {
      if (![call.from, call.to].includes(socket.userPhone)) continue;
      const peer = socket.userPhone === call.from ? call.to : call.from;
      Call.findByIdAndUpdate(callId, { status: "ended", endedAt: new Date() }).catch(console.error);
      activeCalls.delete(callId);
      const peerSocket = onlineUsers.get(peer);
      if (peerSocket) io.to(peerSocket).emit("callEnded", { callId });
    }
    for (let [phone, id] of onlineUsers.entries()) {
      if (id === socket.id) {
        onlineUsers.delete(phone);
        break;
      }
    }
    console.log("🔴 USER DISCONNECTED:", socket.id);
  });
});

server.listen(5003, () => console.log("🚀 Server running on port 5000"));
