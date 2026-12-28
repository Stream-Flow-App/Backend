// ============================
// server/index.js (or server/app.js) - UPDATED
// ============================

const express = require("express");
const connectDB = require("./config/db");
const path = require("path");
const cookieParser = require("cookie-parser");
const swaggerUi = require("swagger-ui-express");
const YAML = require("yamljs");
const { marked } = require("marked");
const fs = require("fs");
const cors = require("cors");

// Routes
const adminRoutes = require("./routes/admin.Routes.js");
const userRoutes = require("./routes/user.Routes.js");
const audioRoutes = require("./routes/audio.Routes.js");
const adminAudioRoutes = require("./routes/admin.audio.Routes.js");
const playlistRoutes = require("./routes/playlist.Routes.js");
const adminPlaylistRoutes = require("./routes/admin.playlist.Routes.js");
const moderationRoutes = require("./routes/moderation.Routes.js");
const applicationRoutes = require("./routes/application.Routes.js");
const notificationRoutes = require("./routes/notification.Routes.js");
const contactRoutes = require("./routes/contact.Routes.js");
const albumRoutes = require("./routes/album.Routes.js");

const app = express();
// The server starts to answer once this is done
app.ready = connectDB();
// The host puts one proxy in front. Without this, every visitor shares one address and one rate limit.
app.set("trust proxy", 1);
const swaggerDocument = YAML.load(path.join(__dirname, "swagger.yaml"));

// CORS Configuration - FIXED
const corsOptions = {
  origin: function (origin, callback) {
    // Allow requests with no origin (like mobile apps or curl requests)
    if (!origin) return callback(null, true);

    // Define allowed origins
    const allowedOrigins = [
      "http://localhost:5173",
      "http://localhost:5172",
      "http://localhost:3000",
      "http://localhost:5000",
      "https://stream-flow-ui.vercel.app",
      "https://stream-flow-sand.vercel.app",
      "https://stream-flow-ten.vercel.app",
      // Production
      "https://streamflowonline-rose.vercel.app",
      "https://streamflow-online.vercel.app",
      "https://backend-q3z0.onrender.com",
    ];

    if (allowedOrigins.indexOf(origin) !== -1) {
      callback(null, true);
    } else {
      callback(new Error("Not allowed by CORS"));
    }
  },
  credentials: true, // Allow credentials (cookies, authorization headers)
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "X-Requested-With",
    "x-csrf-token",
    "Refresh-Token",
  ],
};

const helmet = require("helmet");
const rateLimit = require("express-rate-limit");

// Apply CORS middleware with options
app.use(cors(corsOptions));

// Security Middlewares
app.use(helmet());
app.use(helmet.crossOriginResourcePolicy({ policy: "cross-origin" })); // Allow cloudinary images

// Global Rate Limiting to prevent brute-force attacks
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 500, // limit each IP to 500 requests per windowMs
  message: "Too many requests from this IP, please try again after 15 minutes."
});
app.use("/api/", limiter);

// Smaller answers for lists. Audio is already compressed, so it is skipped by type.
app.use(require('compression')());

// Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// Static assets first
app.use(express.static(path.join(__dirname, "public")));
// Songs go through /audios/stream, which checks who is asking. Only pictures are served from here.
app.use("/uploads", (req, res, next) => (/\.(jpe?g|png|webp|gif|avif)$/i.test(req.path) ? next() : res.status(404).end()), express.static(path.join(__dirname, "uploads")));

// Documentation markdown route
app.get("/", (req, res) => {
  try {
    const docsPath = path.join(__dirname, "_docs", "FULL_API_REFERENCE.md");
    const indexPath = path.join(__dirname, "public", "doc.html");

    const docsContent = fs.readFileSync(docsPath, "utf8");
    // Parse markdown (assuming marked.parse or similar, marked() alone might be deprecated depending on version but let's stick to what's there)
    const htmlContent = marked.parse
      ? marked.parse(docsContent)
      : marked(docsContent);
    const template = fs.readFileSync(indexPath, "utf8");

    const finalHtml = template.replace("{{CONTENT}}", htmlContent);
    res.send(finalHtml);
  } catch (error) {
    console.error("Error serving documentation:", error);
    res.status(500).json({
      success: false,
      error: "Failed to load documentation",
      details: error.message,
    });
  }
});

// Swagger UI
app.use(
  "/api-docs",
  swaggerUi.serve,
  swaggerUi.setup(swaggerDocument, {
    customCss: ".swagger-ui .topbar { display: none }",
    customSiteTitle: "StreamFlow API Documentation",
  }),
);

// Health check — used by Render and uptime monitors
app.get("/health", (req, res) => {
  res.status(200).json({
    status: "ok",
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  });
});

// Routes
app.use("/api", adminRoutes);
app.use("/api", adminAudioRoutes);
app.use("/api", adminPlaylistRoutes);
app.use("/api", moderationRoutes);
app.use("/api/users", userRoutes);
app.use("/api/playlists", playlistRoutes);
app.use("/api/albums", albumRoutes);
app.use("/api/applications", applicationRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/contact", contactRoutes);
app.use("/audios", audioRoutes);

// Error handler
app.use((err, req, res, next) => {
  console.error(err.stack);
  if (res.headersSent) return next(err);
  res
    .status(err.status || 500)
    .json({ message: err.message || "Something went wrong!" });
});

module.exports = app;
