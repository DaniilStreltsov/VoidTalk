#include "handlers.h"

#include <algorithm>
#include <array>
#include <map>
#include <cctype>
#include <cstdio>
#include <ctime>
#include <chrono>
#include <exception>
#include <sstream>

#include <openssl/evp.h>
#include <openssl/hmac.h>

#include "fcm.h"
#include "firestore.h"
#include "storage.h"
#include "transcode.h"
#include "util.h"

namespace vt::handlers {

using json = nlohmann::json;
namespace fs = vt::firestore;

namespace {

// Returns {relative document path, fields} of the created document.
std::pair<std::string, json> createdDocument(const json& event) {
  const json value = event.value("value", json::object());
  return {fs::relativePath(value.value("name", std::string())), value.value("fields", json::object())};
}

std::string lower(std::string s) {
  std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) { return std::tolower(c); });
  return s;
}

// Today's date in UTC, "YYYY-MM-DD" (statistics are bucketed per UTC day).
std::string utcDay() {
  std::time_t t = std::time(nullptr);
  std::tm tm{};
  gmtime_r(&t, &tm);
  char buf[16];
  std::strftime(buf, sizeof buf, "%Y-%m-%d", &tm);
  return buf;
}

// Anonymous daily totals for the admin dashboard: stats/daily_YYYY-MM-DD.
// Only numbers are stored — never who sent what, never message content.
void countStat(const std::vector<std::string>& counters) {
  try {
    const std::string day = utcDay();
    fs::incrementCounters("stats/daily_" + day, counters, {{"date", day}});
  } catch (const std::exception& e) {
    logError(std::string("countStat failed: ") + e.what());
  }
}

// Admins can switch push notifications off in the admin panel (system/config).
bool pushNotificationsEnabled() {
  try {
    auto cfg = fs::getDocument("system/config");
    if (!cfg || !cfg->contains("pushNotifications")) return true;
    const json& v = cfg->at("pushNotifications");
    return !(v.is_object() && v.contains("booleanValue") && v.at("booleanValue") == false);
  } catch (const std::exception& e) {
    logError(std::string("reading system/config failed: ") + e.what());
    return true;
  }
}

// Removes a temp file when it goes out of scope.
struct TempFile {
  std::string path;
  ~TempFile() { std::remove(path.c_str()); }
};

} // namespace

// ─────────────────────────────────────────────────────────────────────────────
namespace {

// One push to one user. Clears the stored token when FCM says it is dead.
void pushToUser(const std::string& uid, const std::string& title, const std::string& body,
                const std::map<std::string, std::string>& data) {
  auto user = fs::getDocument("users/" + uid);
  if (!user) return;
  const std::string token = fs::getString(*user, "fcmToken");
  if (token.empty()) return;
  auto result = fcm::sendToToken(token, title, body, data);
  if (result == fcm::SendResult::Unregistered) {
    // Dead token: clear it so we stop trying (the app re-registers on login).
    fs::updateStringFields("users/" + uid, {{"fcmToken", ""}});
    logWarn("Removed stale FCM token of user " + uid);
  }
}

} // namespace

// calls/{callId} created. One-to-one calls ring the callee; group calls tell
// every other member that a call started. Only names and ids are sent: the
// call itself (keys, network addresses) is negotiated end-to-end encrypted.
void onCallCreated(const json& event) {
  try {
    auto [docPath, call] = createdDocument(event);
    auto segs = fs::splitPath(docPath);
    if (segs.size() != 2 || segs[0] != "calls") {
      logWarn("onCallCreated: unexpected document " + docPath);
      return;
    }
    const std::string callId = segs[1];
    if (fs::getString(call, "type") != "call") return;

    const bool isGroup = fs::getBool(call, "isGroup");
    const std::string status = fs::getString(call, "status");
    if (status != (isGroup ? "connected" : "ringing")) return;
    countStat({"calls"});
    if (!pushNotificationsEnabled()) return;

    const std::string callerId = fs::getString(call, "callerId");
    std::string callerName = fs::getString(call, "callerName");
    if (callerName.empty()) callerName = "Someone";
    const std::string callType = fs::getString(call, "callType");
    const std::map<std::string, std::string> data = {
        {"type", isGroup ? "group_call" : "call_invite"},
        {"callId", callId},
        {"chatId", fs::getString(call, "chatId")},
        {"callerId", callerId},
        {"callType", callType},
    };

    if (!isGroup) {
      const std::string calleeId = fs::getString(call, "calleeId");
      if (calleeId.empty() || calleeId == callerId) return;
      pushToUser(calleeId, callType == "video" ? "Incoming Video Call" : "Incoming Call",
                 callerName + " is calling you...", data);
      logInfo("Call notification sent for " + callId);
      return;
    }

    std::string groupName = fs::getString(call, "groupName");
    if (groupName.empty()) groupName = "your group";
    const std::string title = callType == "video" ? "Video chat started" : "Voice chat started";
    int sent = 0;
    for (const auto& uid : fs::getStringArray(call, "members")) {
      if (uid == callerId || sent >= 50) continue;  // the rules cap members; this is a second guard
      pushToUser(uid, title, callerName + " started a call in " + groupName, data);
      ++sent;
    }
    logInfo("Group call notifications sent for " + callId + " (" + std::to_string(sent) + ")");
  } catch (const std::exception& e) {
    logError(std::string("onCallCreated failed: ") + e.what());
  }
}

// ─────────────────────────────────────────────────────────────────────────────
void onMessageCreated(const json& event) {
  try {
    auto [docPath, msg] = createdDocument(event);
    auto segs = fs::splitPath(docPath);
    if (segs.size() != 4 || segs[0] != "chats" || segs[2] != "messages") {
      logWarn("onMessageCreated: unexpected document " + docPath);
      return;
    }
    const std::string messageId = segs[3];

    // Statistics: user messages only (call-history entries carry systemType)
    if (!msg.contains("systemType")) {
      const bool isVoice = fs::getString(msg, "fileType").rfind("audio/", 0) == 0;
      countStat(isVoice ? std::vector<std::string>{"messages", "voiceMessages"}
                        : std::vector<std::string>{"messages"});
    }

    const std::string fileUrl = fs::getString(msg, "fileUrl");
    const std::string fileType = lower(fs::getString(msg, "fileType"));
    if (fileUrl.empty() || fileType.rfind("audio/", 0) != 0) return;

    // Already iOS-compatible — nothing to do
    static const std::array<const char*, 5> iosOk = {"audio/mpeg", "audio/mp4", "audio/wav",
                                                     "audio/x-m4a", "audio/aac"};
    if (std::find(iosOk.begin(), iosOk.end(), fileType) != iosOk.end()) return;

    storage::ObjectRef src;
    if (!storage::parseFirebaseDownloadUrl(fileUrl, src)) {
      logError("Cannot parse storage path: " + fileUrl);
      return;
    }

    logInfo("Transcoding " + messageId + " (" + fileType + ")");

    TempFile in{"/tmp/vm_in_" + uuidV4()};
    TempFile out{"/tmp/vm_out_" + uuidV4() + ".mp3"};

    storage::download(src, in.path);
    transcodeToMp3(in.path, out.path);

    storage::ObjectRef dst = src;
    auto dot = dst.path.find_last_of('.');
    auto slash = dst.path.find_last_of('/');
    if (dot != std::string::npos && (slash == std::string::npos || dot > slash)) dst.path.erase(dot);
    dst.path += ".mp3";

    const std::string token = uuidV4();
    storage::upload(dst, out.path, "audio/mpeg", token);

    fs::updateStringFields(docPath, {
                                        {"fileUrl", storage::firebaseDownloadUrl(dst, token)},
                                        {"fileType", "audio/mpeg"},
                                    });
    logInfo("Done: " + src.path + " -> " + dst.path);
  } catch (const std::exception& e) {
    logError(std::string("onMessageCreated failed: ") + e.what());
  }
}

// ─────────────────────────────────────────────────────────────────────────────
namespace {

std::vector<std::string> splitList(const std::string& s) {
  std::vector<std::string> out;
  std::stringstream ss(s);
  std::string item;
  while (std::getline(ss, item, ',')) {
    item.erase(0, item.find_first_not_of(" \t"));
    item.erase(item.find_last_not_of(" \t") + 1);
    if (!item.empty()) out.push_back(item);
  }
  return out;
}

std::string hmacSha1Base64(const std::string& key, const std::string& data) {
  unsigned char mac[EVP_MAX_MD_SIZE];
  unsigned int len = 0;
  HMAC(EVP_sha1(), key.data(), static_cast<int>(key.size()),
       reinterpret_cast<const unsigned char*>(data.data()), data.size(), mac, &len);
  return base64Encode(std::string(reinterpret_cast<char*>(mac), len));
}

} // namespace

int issueIceServers(const std::string& uid, json& out) {
  try {
    auto user = fs::getDocument("users/" + uid);
    if (user && fs::getString(*user, "status") == "banned") {
      out = {{"error", "forbidden"}};
      return 403;
    }
  } catch (const std::exception& e) {
    logError(std::string("issueIceServers: reading user failed: ") + e.what());
    out = {{"error", "internal"}};
    return 500;
  }

  const auto turnUrls = splitList(getEnv("TURN_URLS"));
  const std::string secret = getEnv("TURN_SECRET");
  // Without a relay of our own, fall back to a public STUN server (works on most
  // home networks; calls between two strict NATs then can't connect).
  auto stunUrls = splitList(getEnv("STUN_URLS"));
  if (stunUrls.empty() && turnUrls.empty()) stunUrls = {"stun:stun.l.google.com:19302"};

  long ttl = 6 * 3600;
  try { ttl = std::clamp(std::stol(getEnv("TURN_TTL", "21600")), 600L, 86400L); } catch (...) {}

  json servers = json::array();
  if (!stunUrls.empty()) servers.push_back({{"urls", stunUrls}});
  if (!turnUrls.empty()) {
    if (secret.size() < 16) {
      logError("TURN_URLS is set but TURN_SECRET is missing or too short");
    } else {
      // TURN REST credentials (same scheme as coturn's use-auth-secret):
      // username "<expiry>:<uid>", password base64(HMAC-SHA1(secret, username)).
      const std::string username = std::to_string(static_cast<long>(std::time(nullptr)) + ttl) + ":" + uid;
      servers.push_back({{"urls", turnUrls}, {"username", username}, {"credential", hmacSha1Base64(secret, username)}});
    }
  }
  out = {{"iceServers", servers}, {"ttl", ttl}};
  return 200;
}

} // namespace vt::handlers
