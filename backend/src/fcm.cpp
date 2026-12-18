#include "fcm.h"

#include <nlohmann/json.hpp>

#include "google_auth.h"
#include "http_client.h"
#include "util.h"

namespace vt::fcm {

using json = nlohmann::json;

SendResult sendToToken(const std::string& token, const std::string& title, const std::string& body,
                       const std::map<std::string, std::string>& data, int ttlSeconds) {
  json dataObj = json::object();
  for (const auto& [k, v] : data) dataObj[k] = v;  // FCM data values must be strings

  json msg = {
      {"message",
       {
           {"token", token},
           {"notification", {{"title", title}, {"body", body}}},
           {"data", dataObj},
           {"webpush", {{"headers", {{"Urgency", "high"}, {"TTL", std::to_string(ttlSeconds)}}}}},
           {"android", {{"priority", "high"}, {"ttl", std::to_string(ttlSeconds) + "s"}}},
       }},
  };

  const std::string url = "https://fcm.googleapis.com/v1/projects/" + projectId() + "/messages:send";
  auto res = httpRequest("POST", url, {authHeader(), "Content-Type: application/json"}, msg.dump());

  if (res.ok()) return SendResult::Ok;
  if (!res.error.empty()) {
    logError("FCM transport error: " + res.error);
    return SendResult::Error;
  }
  if (res.status == 404 || res.body.find("UNREGISTERED") != std::string::npos) {
    return SendResult::Unregistered;
  }
  logError("FCM send failed: " + std::to_string(res.status) + " " + res.body);
  return SendResult::Error;
}

} // namespace vt::fcm
