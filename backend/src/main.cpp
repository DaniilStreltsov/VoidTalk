// VoidTalk backend (C++) — runs on Cloud Run.
//
// One binary, two roles (chosen with the SERVICE_ROLE env var):
//
//   api     Public HTTP API. Firebase Hosting forwards https://<site>/api/**
//           here (see firebase.json "rewrites"). Deployed with
//           --allow-unauthenticated.
//
//   events  Private. Receives Firestore events from Eventarc. Deployed with
//           --no-allow-unauthenticated so only Eventarc can call it.
//
//   all     Both (handy for local testing). Default.

#include <csignal>
#include <exception>
#include <string>

#include <httplib.h>
#include <nlohmann/json.hpp>

#include "firebase_auth.h"
#include "firestore_event.h"
#include "handlers.h"
#include "http_client.h"
#include "util.h"

using json = nlohmann::json;

namespace {

httplib::Server* g_server = nullptr;

void jsonReply(httplib::Response& res, int status, const json& body) {
  res.status = status;
  res.set_content(body.dump(), "application/json");
}

// Wraps an Eventarc handler: decodes the CloudEvent body, runs the handler and
// always acknowledges with 2xx (handlers log their own errors) so Eventarc does
// not redeliver the same event for 24 h.
httplib::Server::Handler eventRoute(void (*handler)(const json&)) {
  return [handler](const httplib::Request& req, httplib::Response& res) {
    // Eventarc sends Firestore events as protobuf (application/protobuf).
    // JSON bodies are accepted too, which is handy for local testing with curl.
    json event;
    const std::string contentType = req.get_header_value("Content-Type");
    try {
      if (contentType.find("protobuf") != std::string::npos) {
        event = vt::firestore_event::decodeDocumentEventData(req.body);
      } else {
        event = json::parse(req.body);
      }
    } catch (const std::exception& e) {
      vt::logError("Bad event body (Content-Type: " + contentType + "): " + e.what());
      jsonReply(res, 204, json::object());  // ack anyway — retrying won't fix it
      return;
    }
    vt::logInfo("Event " + req.get_header_value("ce-type") + " " + req.get_header_value("ce-subject"));
    handler(event);
    jsonReply(res, 200, {{"ok", true}});
  };
}

} // namespace

int main() {
  vt::httpGlobalInit();

  const std::string role = vt::getEnv("SERVICE_ROLE", "all");
  const int port = std::stoi(vt::getEnv("PORT", "8080"));
  const bool serveApi = role == "api" || role == "all";
  const bool serveEvents = role == "events" || role == "all";

  httplib::Server server;
  g_server = &server;
  server.set_payload_max_length(10 * 1024 * 1024);

  // ── Public API (reached through Firebase Hosting at /api/...) ──────────────
  if (serveApi) {
    server.Get("/api/health", [&](const httplib::Request&, httplib::Response& res) {
      jsonReply(res, 200, {{"status", "ok"}, {"service", "voidtalk-backend"}, {"role", role}});
    });

    // Call token for ZEGOCLOUD. Requires a Firebase ID token:
    //   Authorization: Bearer <await auth.currentUser.getIdToken()>
    //   body: {"roomId": "..."}
    server.Post("/api/zego-token", [&](const httplib::Request& req, httplib::Response& res) {
      std::string err;
      auto uid = vt::firebase_auth::verifyIdToken(
          vt::firebase_auth::bearerToken(req.get_header_value("Authorization")), err);
      if (!uid) {
        // Log only the reason (never the token itself).
        vt::logError("zego-token rejected: " + (err.empty() ? std::string("no bearer token") : err));
        jsonReply(res, 401, {{"error", "unauthenticated"}});
        return;
      }
      std::string roomId;
      try {
        roomId = json::parse(req.body).value("roomId", "");
      } catch (...) {
        jsonReply(res, 400, {{"error", "invalid json"}});
        return;
      }
      json out;
      int status = vt::handlers::issueZegoToken(*uid, roomId, out);
      res.set_header("Cache-Control", "no-store");
      jsonReply(res, status, out);
    });

    // Add new HTTP endpoints here, under /api/ so Hosting forwards them.
  }

  // ── Eventarc targets (Firestore triggers) ──────────────────────────────────
  if (serveEvents) {
    server.Post("/events/call-created", eventRoute(&vt::handlers::onCallCreated));
    server.Post("/events/message-created", eventRoute(&vt::handlers::onMessageCreated));
  }

  // Root health check for Cloud Run / load balancers
  server.Get("/", [&](const httplib::Request&, httplib::Response& res) {
    jsonReply(res, 200, {{"status", "ok"}});
  });

  server.set_exception_handler([](const httplib::Request& req, httplib::Response& res, std::exception_ptr ep) {
    std::string what = "unknown";
    try { std::rethrow_exception(ep); } catch (const std::exception& e) { what = e.what(); } catch (...) {}
    vt::logError("Unhandled exception on " + req.path + ": " + what);
    jsonReply(res, 500, {{"error", "internal"}});
  });

  // Cloud Run sends SIGTERM before shutting an instance down
  std::signal(SIGTERM, [](int) { if (g_server) g_server->stop(); });
  std::signal(SIGINT, [](int) { if (g_server) g_server->stop(); });

  vt::logInfo("VoidTalk backend listening on :" + std::to_string(port) + " (role=" + role + ")");
  if (!server.listen("0.0.0.0", port)) {
    vt::logError("Failed to bind port " + std::to_string(port));
    return 1;
  }
  return 0;
}
