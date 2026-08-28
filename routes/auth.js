import express from "express";
import User from "../models/User.js";
import multer from "multer";
import Message from "../models/message.js";  // ✅ ADD THIS
import Group from "../models/Group.js";
const router = express.Router();

// -----------------------------
// MULTER (Profile Picture Upload)
// -----------------------------
const storage = multer.diskStorage({
  destination: "./public/uploads",
  filename: (req, file, cb) => {
    cb(null, Date.now() + "-" + file.originalname);
  }
});
const upload = multer({ storage });

// -----------------------------
// HELPER: Generate 6-digit OTP
// -----------------------------
function generateOtp() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

// -----------------------------
// 1️⃣ REGISTER — request phone, generate OTP
// -----------------------------
router.get("/register", (req, res) => {
  res.render("register");
});

router.post("/register", async (req, res) => {
  if (!req.body) {
    return res.status(400).send("Request body is missing");
  }
  
  const { phone } = req.body;

  if (!phone) {
    return res.status(400).send("Phone number is required");
  }

  let user = await User.findOne({ phone });
  if (!user) {
    user = new User({ phone });
  }

  // Generate OTP and save to user
  const otp = generateOtp();
  user.otp = otp;
  await user.save();

  // TODO: send OTP via SMS provider like Twilio
  console.log(`OTP for ${phone}: ${otp}`);

  req.session.phone = phone; // store phone in session for verification
  res.render("verifyOtp", { phone });
});

// -----------------------------
// 2️⃣ LOGIN — check user, generate OTP
// -----------------------------
router.get("/login", (req, res) => {
  res.render("login");
});

router.post("/login", async (req, res) => {
  if (!req.body) {
    return res.status(400).send("Request body is missing");
  }
  
  const { phone } = req.body;

  if (!phone) {
    return res.status(400).send("Phone number is required");
  }

  let user = await User.findOne({ phone });
  if (!user) {
    // If user not found → redirect to register
    return res.redirect("/register");
  }

  // Generate OTP
  const otp = generateOtp();
  user.otp = otp;
  await user.save();

  // TODO: send OTP via SMS
  console.log(`OTP for login ${phone}: ${otp}`);

  req.session.phone = phone;
  res.render("verifyOtp", { phone, otp });
});

// -----------------------------
// 3️⃣ VERIFY OTP — login or register
// -----------------------------
router.post("/verify-otp", async (req, res) => {
  const { phone, otp } = req.body;

  const user = await User.findOne({ phone });
  if (!user) return res.redirect("/register");
  if (user.otp !== otp) return res.render("verifyOtp", { phone, error: "Incorrect OTP" });

  user.otp = null; // clear OTP
  await user.save();

  req.session.userId = user._id; // store logged-in user
  req.session.phone = phone;

  if (!user.isProfileCompleted) {
    return res.redirect("/complete-profile-page");
  }

  return res.redirect("/home");
});

// -----------------------------
// 4️⃣ SHOW PROFILE COMPLETION PAGE
// -----------------------------
router.get("/complete-profile-page", (req, res) => {
  if (!req.session.phone) return res.redirect("/login");
  res.render("profile");
});

// -----------------------------
// 5️⃣ SAVE PROFILE — name + avatar
// -----------------------------
router.post("/complete-profile", upload.single("avatar"), async (req, res) => {
  const phone = req.session.phone;
  if (!phone) return res.redirect("/login");

  const user = await User.findOne({ phone });
  if (!user) return res.redirect("/login");
  if (!req.file) return res.send("Please upload a profile picture.");

  user.name = req.body.name;
  user.profilePic = req.file.filename;
  user.isProfileCompleted = true;
  await user.save();

  res.redirect("/home");
});

// -----------------------------
// 6️⃣ HOME PAGE — WhatsApp-style Chat UI
// -----------------------------
router.get("/home", async (req, res) => {
  if (!req.session.userId) return res.redirect("/login");

  const user = await User.findById(req.session.userId);
  if (!user) return res.redirect("/login");

  const myPhone = user.phone;
  const groups = await Group.find({ members: req.session.userId })
    .sort({ updatedAt: -1 })
    .select("name members");
  const groupMembers = await User.find({ _id: { $ne: req.session.userId } })
    .select("name _id profilePic")
    .sort({ name: 1 });

  // 1. Get conversations where user is either sender or receiver
  const rawChats = await Message.aggregate([
    {
      $match: {
        $or: [
          { from: myPhone },
          { to: myPhone }
        ]
      }
    },
    {
      $sort: { createdAt: 1 }
    },
    {
      // Identify the other user in the chat
      $project: {
        otherUser: {
          $cond: [{ $eq: ["$from", myPhone] }, "$to", "$from"]
        },
        text: 1,
        createdAt: 1
      }
    },
    {
      // Group by other user's phone
      $group: {
        _id: "$otherUser",
        lastMessage: { $last: "$text" },
        lastTime: { $last: "$createdAt" }
      }
    },
    { $sort: { lastTime: -1 } } // newest first
  ]);

  // 2. Convert phone → user details and calculate unread counts
  const chats = [];

  for (let c of rawChats) {
    const otherUser = await User.findOne({ phone: c._id });

    if (!otherUser) continue;

    // Count unread messages (messages sent to current user that are not seen)
    const unreadCount = await Message.countDocuments({
      from: c._id,
      to: myPhone,
      status: { $in: ["sent", "delivered"] }
    });

    chats.push({
      id: otherUser._id,            // used for /chat/:id
      name: otherUser.name,
      profilePic: otherUser.profilePic,
      lastMessage: c.lastMessage,
      lastTime: c.lastTime,
      unreadCount: unreadCount,
      phone: otherUser.phone       // used for matching incoming messages
    });
  }

  res.render("home", { user, chats, groups, groupMembers });
});

// -----------------------------
// 7️⃣ NEW CHAT — select users from DB
// -----------------------------
router.get("/new-chat", async (req, res) => {
  if (!req.session.userId) return res.redirect("/login");

  const users = await User.find({ _id: { $ne: req.session.userId } }).select("name _id profilePic");
  res.render("newChat", { users });
});

// Create a WhatsApp-style group conversation.
router.post("/groups", async (req, res) => {
  try {
    if (!req.session.userId) return res.status(401).json({ success: false, error: "Login required" });

    const { name, memberIds = [] } = req.body;
    const members = [...new Set([req.session.userId.toString(), ...[].concat(memberIds)])];
    if (!name || members.length < 2) {
      return res.status(400).json({ success: false, error: "A group name and at least one member are required" });
    }

    const validMembers = await User.countDocuments({ _id: { $in: members } });
    if (validMembers !== members.length) {
      return res.status(400).json({ success: false, error: "One or more selected members are invalid" });
    }

    const group = await Group.create({ name, createdBy: req.session.userId, members });
    res.json({ success: true, group: { id: group._id, name: group.name } });
  } catch (err) {
    console.log("CREATE GROUP ERROR:", err);
    res.status(500).json({ success: false, error: "Could not create group" });
  }
});

// Render chat page with selected user

router.get("/chat/:userId", async (req, res) => {
  try {
    const currentUserId = req.session.userId;
    if (!currentUserId) return res.redirect("/login");

    const receiverId = req.params.userId;

    // User documents
    const user = await User.findById(currentUserId);
    const receiver = await User.findById(receiverId);

    if (!receiver) return res.send("User not found");

    // ----------------------------
    // FETCH CHAT MESSAGES (IMPORTANT)
    // ----------------------------
    const messages = await Message.find({
      $or: [
        { from: user.phone, to: receiver.phone },
        { from: receiver.phone, to: user.phone }
      ]
    }).sort({ createdAt: 1 })||[];

    // SEND messages to chat.ejs
    res.render("chat", {
      user,
      receiver,
      messages   // <-- FIXED
    });
  }
catch (err) {
  console.log("CHAT ROUTE ERROR:", err);
  res.status(500).send(err.message);
}

  
});


router.post("/chat/send", async (req, res) => {
  try {
    const { to, text, media } = req.body;
    const from = req.session.phone; // store phone in session at login

    if (!from) return res.status(401).send("Login required");

    const message = await Message.create({
      from,
      to,
      text,
      media,
      deliveredTo: [], // will fill when Socket delivers
      seenBy: []
    });

    res.json({ success: true, message });

  } catch (err) {
    console.log(err);
    res.status(500).send("Message send failed");
  }
});

router.post("/chat/seen", async (req, res) => {
  try {
    const { from } = req.body; 
    const me = req.session.phone;

    const result = await Message.updateMany(
      { from, to: me, status: { $in: ["sent", "delivered"] } },
      {
        $set: { status: "seen" },
        $addToSet: { seenBy: me, deliveredTo: me }
      }
    );

    res.json({ success: true, updated: result.modifiedCount });
  } catch (err) {
    console.log(err);
    res.status(500).send("Error updating seen");
  }
});

router.post("/chat/delivered", async (req, res) => {
  try {
    const { from } = req.body; // sender phone
    const me = req.session.phone;

    const result = await Message.updateMany(
      { from, to: me, status: "sent" },
      {
        $set: { status: "delivered" },
        $addToSet: { deliveredTo: me }
      }
    );

    res.json({ success: true, updated: result.modifiedCount });
  } catch (err) {
    console.log(err);
    res.status(500).send("Error updating delivered");
  }
});

// -----------------------------
// API: Get unread message counts for all chats
// -----------------------------
router.get("/api/unread-counts", async (req, res) => {
  try {
    const currentUserId = req.session.userId;
    if (!currentUserId) return res.status(401).json({ success: false, error: "Login required" });

    const user = await User.findById(currentUserId);
    if (!user) return res.status(404).json({ success: false, error: "User not found" });

    const myPhone = user.phone;

    // Get all conversations
    const rawChats = await Message.aggregate([
      {
        $match: {
          $or: [
            { from: myPhone },
            { to: myPhone }
          ]
        }
      },
      {
        $project: {
          otherUser: {
            $cond: [{ $eq: ["$from", myPhone] }, "$to", "$from"]
          }
        }
      },
      {
        $group: {
          _id: "$otherUser"
        }
      }
    ]);

    // Calculate unread counts for each conversation
    const unreadCounts = {};

    for (let c of rawChats) {
      const otherUser = await User.findOne({ phone: c._id });
      if (!otherUser) continue;

      const unreadCount = await Message.countDocuments({
        from: c._id,
        to: myPhone,
        status: { $in: ["sent", "delivered"] }
      });

      unreadCounts[otherUser._id.toString()] = unreadCount;
    }

    res.json({ success: true, unreadCounts });
  } catch (err) {
    console.log("API UNREAD COUNTS ERROR:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// -----------------------------
// API: Get messages for a specific chat
// -----------------------------
router.get("/api/messages/:userId", async (req, res) => {
  try {
    const currentUserId = req.session.userId;
    if (!currentUserId) return res.status(401).json({ success: false, error: "Login required" });

    const receiverId = req.params.userId;

    // User documents
    const user = await User.findById(currentUserId);
    const receiver = await User.findById(receiverId);

    if (!receiver) return res.status(404).json({ success: false, error: "User not found" });

    // Fetch chat messages
    const messages = await Message.find({
      $or: [
        { from: user.phone, to: receiver.phone },
        { from: receiver.phone, to: user.phone }
      ]
    }).sort({ createdAt: 1 });

    res.json({ 
      success: true, 
      messages,
      receiverPhone: receiver.phone
    });
  } catch (err) {
    console.log("API MESSAGES ERROR:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// -----------------------------
// UPDATE PROFILE — name, phone, profile pic
// -----------------------------
router.put("/api/update-profile", upload.single("avatar"), async (req, res) => {
  try {
    const currentUserId = req.session.userId;
    if (!currentUserId) return res.status(401).json({ success: false, error: "Login required" });

    const user = await User.findById(currentUserId);
    if (!user) return res.status(404).json({ success: false, error: "User not found" });

    const { name, phone } = req.body;

    // Update name if provided
    if (name) user.name = name;

    // Update phone if provided and not already taken
    if (phone && phone !== user.phone) {
      const existingUser = await User.findOne({ phone });
      if (existingUser) {
        return res.status(400).json({ success: false, error: "Phone number already in use" });
      }
      user.phone = phone;
    }

    // Update profile pic if file uploaded
    if (req.file) {
      user.profilePic = req.file.filename;
    }

    await user.save();

    res.json({ 
      success: true, 
      user: {
        name: user.name,
        phone: user.phone,
        profilePic: user.profilePic
      }
    });
  } catch (err) {
    console.log("UPDATE PROFILE ERROR:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
