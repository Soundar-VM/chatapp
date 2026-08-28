import mongoose from "mongoose";

const userSchema = new mongoose.Schema({
  phone: { type: String, required: true, unique: true },
  name: { type: String },
  profilePic: { type: String },
  otp: { type: String, default: null },
  isProfileCompleted: { type: Boolean, default: false }
});

export default mongoose.model("User", userSchema);
