import mongoose from "mongoose";

const connectDB = async () => {
  try {
    await mongoose.connect("mongodb+srv://developer_db_user:A86FAsO2OxVvDt1M@cluster0.zmtfva3.mongodb.net/chatapp1");
    console.log("📦 MongoDB Connected Successfully");
  } catch (err) {
    console.log("❌ MongoDB Connection Error:", err.message);
    process.exit(1);
  }
};

export default connectDB;
