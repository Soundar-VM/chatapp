import mongoose from "mongoose";

const callSchema = new mongoose.Schema(
  {
    from: { type: String, required: true },
    to: { type: String, required: true },
    type: { type: String, enum: ["audio", "video"], required: true },
    status: { type: String, enum: ["ringing", "answered", "missed", "ended"], default: "ringing" },
    startedAt: { type: Date, default: Date.now },
    endedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

callSchema.index({ from: 1, to: 1, createdAt: -1 });

export default mongoose.model("Call", callSchema);
