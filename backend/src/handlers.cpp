#include "handlers.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <cstdio>
#include <ctime>
#include <chrono>
#include <exception>

#include "fcm.h"
#include "firestore.h"
#include "storage.h"
#include "transcode.h"
#include "zego.h"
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
    if (fs::getString(call, "status") != "ringing") return;
    countStat({"calls"});
    if (!pushNotificationsEnabled()) return;

    const std::string calleeId = fs::getString(call, "calleeId");
    const std::string callerId = fs::getString(call, "callerId");
    std::string callerName = fs::getString(call, "callerName");
    if (callerName.empty()) callerName = "Someone";
    if (calleeId.empty()) return;

    auto user = fs::getDocument("users/" + calleeId);
    if (!user) return;
    const std::string token = fs::getString(*user, "fcmToken");
    if (token.empty()) return;

    const std::string callType = fs::getString(call, "callType");
    const std::string title = callType == "video" ? "Incoming Video Call" : "Incoming Call";

    auto result = fcm::sendToToken(token, title, callerName + " is calling you...",
                                   {
                                       {"type", "call_invite"},
                                       {"callId", callId},
                                       {"chatId", fs::getString(call, "chatId")},
                                       {"callerId", callerId},
                                       {"callType", callType},
                                   });

    if (result == fcm::SendResult::Ok) {
      logInfo("Call notification sent for " + callId);
    } else if (result == fcm::SendResult::Unregistered) {
      // Dead token: clear it so we stop trying (the app re-registers on login).
      fs::updateStringFields("users/" + calleeId, {{"fcmToken", ""}});
      logWarn("Removed stale FCM token of user " + calleeId);
    }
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
int issueZegoToken(const std::string& uid, const std::string& roomId, json& out) {
  // Room ids are Firestore ids / generated ids: restrict the alphabet so the
  // value can be used safely in a document path.
  bool validRoom = !roomId.empty() && roomId.size() <= 128;
  for (char c : roomId) {
    if (!(std::isalnum(static_cast<unsigned char>(c)) || c == '_' || c == '-')) validRoom = false;
  }
  if (!validRoom) {
    out = {{"error", "invalid roomId"}};
    return 400;
  }

  const std::string appIdStr = getEnv("ZEGO_APP_ID");
  const std::string secret = getEnv("ZEGO_SERVER_SECRET");
  if (appIdStr.empty() || secret.empty()) {
    logError("ZEGO_APP_ID / ZEGO_SERVER_SECRET are not configured");
    out = {{"error", "calls are not configured"}};
    return 503;
  }

  try {
    auto user = fs::getDocument("users/" + uid);
    if (user && fs::getString(*user, "status") == "banned") {
      out = {{"error", "forbidden"}};
      return 403;
    }

    // 1) Group calls use the chat id as the room: must be a participant.
    bool allowed = false;
    if (auto chat = fs::getDocument("chats/" + roomId)) {
      allowed = fs::arrayContainsString(*chat, "participants", uid);
    }
    // 2) 1:1 calls: must be caller or callee of a ringing/connected call.
    if (!allowed) {
      for (const auto& call : fs::queryEquals("calls", "zegoRoomId", roomId)) {
        const json& f = call.at("fields");
        const std::string status = fs::getString(f, "status");
        if ((fs::getString(f, "callerId") == uid || fs::getString(f, "calleeId") == uid) &&
            (status == "ringing" || status == "connected")) {
          allowed = true;
          break;
        }
      }
    }
    if (!allowed) {
      logWarn("Denied call token: user " + uid + " is not part of room " + roomId);
      out = {{"error", "forbidden"}};
      return 403;
    }

    const auto nowMs = std::chrono::duration_cast<std::chrono::milliseconds>(
                           std::chrono::system_clock::now().time_since_epoch()).count();
    const std::string zegoUserId = uid + "_" + std::to_string(nowMs);  // unique per session
    const int64_t validFor = 3 * 3600;                                  // 3 hours
    const uint32_t appId = static_cast<uint32_t>(std::stoul(appIdStr));

    out = {
        {"appId", appId},
        {"token", zego::generateToken04(appId, zegoUserId, secret, validFor, zego::roomPrivilegePayload(roomId))},
        {"userId", zegoUserId},
        {"expiresAt", static_cast<int64_t>(std::time(nullptr)) + validFor},
    };
    return 200;
  } catch (const std::exception& e) {
    logError(std::string("issueZegoToken failed: ") + e.what());
    out = {{"error", "internal"}};
    return 500;
  }
}

} // namespace vt::handlers
