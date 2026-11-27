// eslint-disable-next-line node/no-unpublished-require
const http = require("http");
// eslint-disable-next-line node/no-unpublished-require
const express = require("express");
// eslint-disable-next-line node/no-unpublished-require
const { createProxyMiddleware } = require("http-proxy-middleware");

const app = express();

// Persistent keep-alive HTTP agent so a frontend pod reuses its TCP connection
// to the assigned backend pod across requests of a live training session.
const backendAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 60000,
  maxSockets: 16,
});

// Frontend
app.use(
  express.static("dist", {
    setHeaders: (res, filePath) => {
      if (filePath.endsWith(".wasm")) {
        res.setHeader("Content-Type", "application/wasm");
      }
    },
  }),
);
// Proxy requests to the backend
app.use(
  "/",
  createProxyMiddleware({
    target:
      "http://" + process.env.BACKEND_HOST + ":" + process.env.BACKEND_PORT,
    changeOrigin: false,
    agent: backendAgent,
    proxyTimeout: 1000 * 60 * 5, // 5 minutes
    timeout: 1000 * 60 * 5, // 5 minutes
  }),
);
// Allow CORS
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header(
    "Access-Control-Allow-Headers",
    "Origin, X-Requested-With, Content-Type, Accept",
  );
  next();
});

app.listen(3000);
