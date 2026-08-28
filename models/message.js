import mongoose from "mongoose";

const messageSchema = new mongoose.Schema(
  {
    from: { type: String, required: true }, 
    to: { type: String, required: true },   
    text: { type: String },
    media: { type: String },

    // NEW: single status field
    status: {
      type: String,
      enum: ["sent", "delivered", "seen"],
      default: "sent"
    },

    

    isDeleted: { type: Boolean, default: false },
  },
  { timestamps: true }
);

export default mongoose.model("Message", messageSchema);
