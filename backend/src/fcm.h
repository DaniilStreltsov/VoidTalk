#pragma once
#include <map>
#include <string>

namespace vt::fcm {

enum class SendResult {
  Ok,
  Unregistered,  // token is dead (app uninstalled / token rotated) — remove it
  Error,
};

// Sends a push via the FCM HTTP v1 API
// (the legacy `sendToDevice` API the old Node function used was shut down by
// Google in 2024).
SendResult sendToToken(const std::string& token, const std::string& title, const std::string& body,
                       const std::map<std::string, std::string>& data, int ttlSeconds = 60);

} // namespace vt::fcm
